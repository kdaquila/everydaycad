"""Copies of some parts of a document, together with the joints and groups between them.

A part that is itself a copy of one in another document becomes one more copy of that
one. Any other part gets steps of its own. So nothing here follows a part of the same
document.

The same as `web/src/state/duplicating.ts`, and a test there compares them.
"""

import math
import re
from collections.abc import Callable, Collection, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Literal

from everydaycad import format
from everydaycad.apart import change_texts
from everydaycad.format_types import (
    CustomJoint,
    EcadDocument,
    EcadFile,
    Import,
    Insert,
    Joint,
    JointPlace,
    MotionLink,
    OtherJoint,
    Part,
    PartPlace,
    PointRef,
    Relationship,
    RelationshipSide,
    Revolute,
    RigidGroup,
    Size,
    Sketch,
    Step,
    UcsPlace,
    UcsStep,
)
from everydaycad.freeing import opposite
from everydaycad.placing import Placing, Triple

if TYPE_CHECKING:
    from build123d import Plane

    from everydaycad.joints import Frame, Tie

type Seated = Revolute | OtherJoint | CustomJoint
type Seat = Sequence[Plane | Frame]
"""Where a joint sits on its two parts, as those were drawn."""

LEANS = (
    "It turns around a slanted line in plain numbers, which can't be moved along with"
    " the copy. Give it a place on each part first."
)
HALFWAY = (
    "Both parts share one place halfway between two faces, and those stay behind. Give"
    " it a place on each part first."
)
LOST = "It has a problem. Fix that first."
OFF_FLAT = (
    "It would pull the copy back. It only lets the parts slide along something flat,"
    " and this distance doesn't go along that."
)
OFF_LINE = (
    "It would pull the copy back. It only lets the parts slide along a line, and this"
    " distance doesn't go along that."
)
APART = "It would pull the copy back, as the two don't touch at this distance."
ONE_POINT = "It would pull the copy back, as it holds two points together."

STRAIGHT = 1e-6
"""How far a line may lean and still count as X, Y or Z."""
ALONG = 1e-4
"""How many mm a distance may go aside and still count as along something."""

NUMBERED = re.compile(r"(.*[^ ]) +([0-9]{1,6})", re.DOTALL)


class CantFollow(ValueError):
    """A joint to a part that stays, which can't be made again at the new place."""

    def __init__(self, joint: Joint, why: str) -> None:
        super().__init__(why)
        self.joint = joint


@dataclass(frozen=True)
class Copies:
    """What each thing that was copied became, by its id."""

    parts: dict[str, str] = field(default_factory=dict)
    steps: dict[str, str] = field(default_factory=dict)
    joints: dict[str, str] = field(default_factory=dict)
    links: dict[str, str] = field(default_factory=dict)
    groups: dict[str, str] = field(default_factory=dict)
    """Only those that the copies got for themselves, not those they were put in."""
    spots: dict[str, str] = field(default_factory=dict)
    """The coordinate systems that were added, by the joint whose copy needs them."""


def outside_joints(document: EcadDocument, parts: Collection[str]) -> list[Joint]:
    """The joints that hold one of these parts to another one."""
    return [it for it in _awake(document).joints if parts_in(it, parts) == 1]


def _awake(document: EcadDocument) -> EcadDocument:
    """The document without the joints that rest, as a combine used up one of their
    parts, and with only the parts in rigid groups that are still parts."""
    used = format.used_up(document)
    if not used:
        return document
    groups = [
        it.model_copy(update={"parts": [id for id in it.parts if id not in used]})
        for it in document.rigid_groups or []
    ]
    joints = [it for it in document.joints if used.keys().isdisjoint(it.parts)]
    return document.model_copy(update={"joints": joints, "rigid_groups": groups})


def outside_groups(document: EcadDocument, parts: Collection[str]) -> list[RigidGroup]:
    """The rigid groups that hold some of these parts, and other ones too."""
    return [
        group
        for group in _awake(document).rigid_groups or []
        if 0 < sum(it in parts for it in group.parts) < len(group.parts)
    ]


def _reached(document: EcadDocument, parts: Collection[str]) -> list[str]:
    """What stays, and all that hangs on that without these parts."""
    document = _awake(document)
    order = [part.id for part in document.parts]
    staying = format.staying(document)
    reached = [it for it in order if it in staying and it not in parts]
    for id in reached:  # It gets longer on the way.
        for joint in document.joints:
            if id in joint.parts and not parts_in(joint, parts):
                reached += [it for it in joint.parts if it not in reached]
        for group in document.rigid_groups or []:
            if id in group.parts:
                others = [it for it in group.parts if it not in parts]
                reached += [it for it in others if it not in reached]
    return reached


def _hanging_together(
    document: EcadDocument, parts: Collection[str]
) -> tuple[dict[str, str], dict[str, str]]:
    """For each of these parts, what is the same for all that rigid groups make one
    with it, and what is the same for all that hang together by joints as well."""
    first = format.bodies(document)
    body = {part.id: first[part.id] for part in document.parts if part.id in parts}
    linked = body
    for joint in document.joints:
        if parts_in(joint, parts) == 2:
            a, b = (linked[id] for id in joint.parts)
            linked = {id: a if on == b else on for id, on in linked.items()}
    return body, linked


def grouped_with_ground(
    document: EcadDocument, parts: Collection[str]
) -> list[RigidGroup]:
    """Those of them by which these parts hang on what is grounded, in the end. Copies
    that hang together go with only one thing that moves, and with none if they go with
    something that stays. They would keep it from moving otherwise."""
    reached = _reached(document, parts)
    staying = format.staying(document)
    body, linked = _hanging_together(document, parts)
    groups = [
        (group, next(id for id in group.parts if id in parts))
        for group in outside_groups(document, parts)
        if any(id in reached for id in group.parts)
    ]
    goes_with: dict[str, str] = {}
    for _, id in sorted(groups, key=lambda it: it[1] not in staying):
        goes_with.setdefault(linked[id], body[id])
    return [
        group
        for group, id in groups
        if id in staying or goes_with[linked[id]] == body[id]
    ]


def held_by_ground(
    document: EcadDocument, parts: Collection[str], groups: Collection[str] = ()
) -> list[Joint]:
    """The outside joints by which these parts hang on what is grounded, in the end.
    What only hangs on these parts would hang on two of them, if the copies had it too.
    Copies that are put in `groups` are held by those. The same joint somewhere else
    would only keep the group from moving, and so would one on what hangs on them."""
    reached = _reached(document, parts)
    staying = format.staying(document)
    body, linked = _hanging_together(document, parts)
    into = {
        id
        for it in outside_groups(document, parts)
        if it.id in groups
        for id in it.parts
        if id in parts
    }
    held = {body[id] for id in into}
    moving = {linked[id] for id in into if id not in staying}
    return [
        joint
        for joint in outside_joints(document, parts)
        if any(it in reached for it in joint.parts)
        and not any(
            body[it] in held or linked[it] in moving
            for it in joint.parts
            if it in parts
        )
    ]


def _own_groups(
    document: EcadDocument, parts: Collection[str], into: Collection[str]
) -> list[tuple[RigidGroup, list[str]]]:
    """The groups that the copies get for themselves, with which of these parts each is
    for. What was one stays one, also if only something that isn't copied made it so."""
    body, _ = _hanging_together(document, parts)
    groups = _awake(document).rigid_groups or []
    joined = [it for it in outside_groups(document, parts) if it.id in into]
    others = [it for it in groups if it not in joined]
    chosen = {it.id: [id for id in it.parts if id in parts] for it in groups}
    found = {it.id: chosen[it.id] for it in others if len(chosen[it.id]) > 1}
    for one in dict.fromkeys(body.values()):
        own = [id for id, on in body.items() if on == one]
        # What goes in groups with parts that stay is one there.
        there = [id for it in joined for id in chosen[it.id] if body[id] == one]
        sets = [
            it
            for it in (there, *(chosen[it.id] for it in others))
            if it and body[it[0]] == one
        ]
        hosts = [it for it in others if chosen[it.id] and chosen[it.id][0] in own]
        if not hosts:
            continue
        host = next((it for it in hosts if it.id in found), hosts[0])
        with_host = {*chosen[host.id]}
        while more := [
            it for it in sets if with_host & {*it} and not with_host >= {*it}
        ]:
            with_host.update(*more)
        if apart := [id for id in own if id not in with_host]:
            found[host.id] = [*chosen[host.id], *apart]
    return [(it, found[it.id]) for it in others if it.id in found]


def duplicate(
    file: EcadFile,
    document: EcadDocument,
    parts: Collection[str],
    by: Triple,
    outside: Collection[str],
    seats: Mapping[str, Seat],
    ties: Mapping[str, "Tie"],
    into: Collection[str] = (),
) -> Copies:
    """Add copies of these parts, so far from the originals. All joints between them
    come along, and of those to other parts the ones in `outside`. Rigid groups hold
    the copies as they do the originals. The copies are put in those of `into`, along
    with the parts there that aren't copied, and otherwise get groups of their own. The
    places in the file have to be where the parts are. Raises `CantFollow` before
    anything changes."""
    every = _with_used(document, parts)
    originals = [part for part in document.parts if part.id in every]
    joints = [
        joint
        for joint in document.joints
        if parts_in(joint, parts) == 2
        or (parts_in(joint, parts) == 1 and joint.id in outside)
    ]
    own = {joint.id for joint in joints}
    links = [link for link in document.links or [] if own.issuperset(link.joints)]
    owners = _steps_to_copy(document, every, joints)
    steps = [step for step in document.steps if step.id in owners]

    partly = {it.id for it in outside_groups(document, parts)}
    joined = [it for it in document.rigid_groups or [] if it.id in partly & {*into}]
    groups = _own_groups(document, parts, into)
    own_groups = [group for group, _ in groups]

    names = _new_names(document, originals, joints, links, own_groups)
    away: list[Seated] = []
    for joint in joints:
        if not any(by) or parts_in(joint, parts) == 2:
            continue
        if not isinstance(joint, Relationship):
            away.append(joint)
        elif why := pulls_back(document, joint, parts, by, seats, ties):
            raise CantFollow(joint, why)
    spots = [joint for joint in away if _needs_spot(document, joint)]
    for joint in spots:
        if any(place.between for place in joint.places or ()):
            raise CantFollow(joint, HALFWAY)
    copies = _new_ids(file, names, originals, steps, joints, links, own_groups, spots)
    leaning = _leaning(document, every)
    places = {
        joint.id: _places_there(
            document, joint, parts, by, seats.get(joint.id), copies.spots.get(joint.id)
        )
        for joint in away
    }

    follow = _follower(copies)
    lean = {id: copy for id, copy in copies.steps.items() if id in leaning}
    follow_leaning = _follower(Copies(steps=lean))
    held = {id for joint in joints if parts_in(joint, parts) == 2 for id in joint.parts}
    held |= {id for _, own in groups for id in own}
    # A relationship fits where the copy is, so that can stay there all the same.
    tied = {
        id
        for joint in joints
        if parts_in(joint, parts) == 1 and not isinstance(joint, Relationship)
        for id in joint.parts
    }
    said = {part.id for part in originals if part.grounded}
    # What holds one part of a group holds all of it.
    body, _ = _hanging_together(document, parts)
    tied |= {id for group in joined for id in group.parts}
    hanging = {body[id] for id in tied if id in parts}
    grounded = {
        it
        for it in format.grounded(document)
        if it in parts and it in held | said and body[it] not in hanging
    }
    new_parts: list[Part] = []
    for part in originals:
        copy = part.model_copy(deep=True)
        copy.id, copy.name = copies.parts[part.id], names["part"][part.id]
        copy.place = _moved(part.place, by)
        copy.grounded = part.id in grounded or None
        new_parts.append(copy)
    new_steps: list[Step] = []
    for step in steps:
        copy = step.model_copy(deep=True)
        change_texts(copy, follow)
        copy.id = copies.steps[step.id]
        if isinstance(step, (Insert, Import)):
            was = next((it.name for it in originals if it.id == step.part), None)
            if step.name == was:  # It goes by the name of its part.
                copy.name = names["part"][step.part]
        elif step.part is not None and step.part not in every:
            copy.part = copies.parts[owners[step.id]]
        new_steps.append(copy)
    for joint in spots:
        place = (joint.places or [])[0].model_dump(exclude={"between"})
        spot = UcsStep(
            id=copies.spots[joint.id],
            name=f"{names['joint'][joint.id]} spot",
            kind="ucs",
            part=next(copies.parts[id] for id in joint.parts if id in parts),
            place=UcsPlace.model_validate(place),
        )
        change_texts(spot, follow)
        new_steps.append(spot)
    new_joints: list[Joint] = []
    for joint in joints:
        copy = joint.model_copy(deep=True)
        if joint.id in places and not isinstance(copy, Relationship):
            copy.places = places[joint.id]
            if copy.kind == "revolute":
                copy.at = copy.direction = None
        sits = _sits_on(copy)
        for number, place in enumerate(sits):
            on = joint.parts[number] if len(sits) == 2 else None
            is_own = on is None or on in parts
            change_texts(place, follow if is_own else follow_leaning)
        first, second = (copies.parts.get(id, id) for id in joint.parts)
        copy.parts = first, second
        copy.id, copy.name = copies.joints[joint.id], names["joint"][joint.id]
        new_joints.append(copy)
    new_links: list[MotionLink] = []
    for link in links:
        copy = link.model_copy(deep=True)
        change_texts(copy, follow)
        copy.id, copy.name = copies.links[link.id], names["link"][link.id]
        new_links.append(copy)

    if grounded and not any(part.grounded for part in document.parts):
        # The first part only is without saying so while no other part is.
        document.parts[0].grounded = True
    document.parts += new_parts
    document.steps += new_steps
    document.joints += new_joints
    if new_links:
        document.links = [*(document.links or []), *new_links]
    new_groups: list[RigidGroup] = []
    for group, own_parts in groups:
        copy = group.model_copy(deep=True)
        copy.parts = [copies.parts[it] for it in own_parts]
        copy.id, copy.name = copies.groups[group.id], names["group"][group.id]
        new_groups.append(copy)
    for group in joined:
        group.parts += [copies.parts[it] for it in group.parts if it in parts]
    if new_groups:
        document.rigid_groups = [*(document.rigid_groups or []), *new_groups]
    _sort_names(file, document, [*new_steps, *new_joints])
    return copies


def _with_used(document: EcadDocument, parts: Collection[str]) -> set[str]:
    """These parts, and those that combines have used up for them. Those are copied as
    well, without anything that rests, as the copies are made of steps of their own."""
    found = set(parts)
    for id, step in reversed(format.used_up(document).items()):
        if step.part in found:
            found.add(id)
    return found


def _is_to_build_on(step: Step) -> bool:
    """Whether it makes nothing solid."""
    return isinstance(step, (Sketch, *format.MARKERS))


def _leaning(document: EcadDocument, parts: Collection[str]) -> set[str]:
    """The steps of these parts, and the sketches, planes and so on of other parts that
    go by one of them."""
    found: set[str] = set()
    for step in document.steps:
        if step.part in parts or (
            _is_to_build_on(step) and any(id in found for id in _steps_in(step))
        ):
            found.add(step.id)
    return found


def _sits_on(joint: Joint) -> Sequence[JointPlace | RelationshipSide]:
    """What it is on: one for each of its parts, or one for both."""
    return joint.sides if isinstance(joint, Relationship) else joint.places or ()


def parts_in(joint: Joint, parts: Collection[str]) -> int:
    return sum(part in parts for part in joint.parts)


def _steps_to_copy(
    document: EcadDocument, parts: Collection[str], joints: Iterable[Joint]
) -> dict[str, str]:
    """The steps of these parts, and the sketches, planes and so on that they or their
    joints use, whatever part those are in. Each with the part that it is for."""
    steps = {step.id: step for step in document.steps}
    leaning = _leaning(document, parts)
    found: dict[str, str] = {}
    waiting = [(it.id, it.part) for it in document.steps if it.part in parts]
    for joint in joints:
        places = _sits_on(joint)
        for number, place in enumerate(places):
            on = joint.parts[number] if len(places) == 2 else None
            is_own = on is None or on in parts
            # The part that stays can have its place on something of a copied one.
            part = on if on in parts else next(it for it in joint.parts if it in parts)
            waiting += [
                (id, part) for id in _steps_in(place) if is_own or id in leaning
            ]
    while waiting:
        id, part = waiting.pop(0)
        step = steps.get(id)
        if step is None or part is None or id in found:
            continue
        # A face of a part that stays is still that face.
        if step.part not in parts and not _is_to_build_on(step):
            continue
        found[id] = part
        waiting += [(it, part) for it in _steps_in(step)]
    return found


def _steps_in(thing: Step | JointPlace | RelationshipSide) -> Iterator[str]:
    """The steps that this one names, in the order in which they are in it."""
    for _, key, text in format.strings(thing.model_dump(warnings=False)):
        yield from format.steps_used(key, text)


# Names and ids

type Named = Literal["part", "joint", "link", "group"]
type Names = dict[Named, dict[str, str]]


def _new_names(
    document: EcadDocument,
    parts: Iterable[Part],
    joints: Iterable[Joint],
    links: Iterable[MotionLink],
    groups: Iterable[RigidGroup],
) -> Names:
    """What the copies are called. All get the same number, so that Hammer 2 is on
    Shank 2, also if there was a Hammer 2 already. Those whose names only differ in
    their number, such as Pin 1 and Pin 2, each get the next free one."""
    taken: dict[Named, set[str]] = {
        "part": {it.name for it in document.parts},
        "joint": {it.name for it in document.joints},
        "link": {it.name for it in document.links or []},
        "group": {it.name for it in document.rigid_groups or []},
    }
    copied: list[tuple[Named, Iterable[Part | Joint | MotionLink | RigidGroup]]] = [
        *(("part", parts), ("joint", joints), ("link", links), ("group", groups))
    ]
    split = [
        (kind, thing.id, *_split(thing.name))
        for kind, things in copied
        for thing in things
    ]
    alike = [(kind, base) for kind, _, base, _ in split]
    alone = [it for it in split if alike.count((it[0], it[2])) == 1]
    number = max((it[3] for it in alone), default=1) + 1
    while any(f"{base} {number}" in taken[kind] for kind, _, base, _ in alone):
        number += 1
    names: Names = {"part": {}, "joint": {}, "link": {}, "group": {}}
    for kind, id, base, _ in alone:
        names[kind][id] = f"{base} {number}"
        taken[kind].add(names[kind][id])
    for kind, id, base, own in split:
        if id in names[kind]:
            continue
        free = own + 1
        while f"{base} {free}" in taken[kind]:
            free += 1
        names[kind][id] = f"{base} {free}"
        taken[kind].add(names[kind][id])
    return names


def _split(name: str) -> tuple[str, int]:
    found = NUMBERED.fullmatch(name)
    return (found[1], int(found[2])) if found else (name, 1)


def _new_ids(
    file: EcadFile,
    names: Names,
    parts: Iterable[Part],
    steps: Sequence[Step],
    joints: Iterable[Joint],
    links: Iterable[MotionLink],
    groups: Iterable[RigidGroup],
    spots: Iterable[Joint],
) -> Copies:
    copies = Copies()
    inserted = {step.part for step in steps if isinstance(step, Insert)}
    next_part, next_step = format.new_ids(file, "part"), format.new_ids(file, "step")
    both = format.new_copy_ids(file)
    # Its faces are named after it, so the part and its step have the same one.
    shared = {it.id: both(names["part"][it.id]) for it in parts if it.id in inserted}
    # What has an id of its own can't have one of those.
    used = {*shared.values()}
    for part in parts:
        name = names["part"][part.id]
        copies.parts[part.id] = shared.get(part.id) or _unused(next_part, name, used)
    for step in steps:
        id = shared.get(step.part or "") if isinstance(step, Insert) else None
        copies.steps[step.id] = id or _unused(next_step, step.name, used)
    for joint in spots:
        name = f"{names['joint'][joint.id]} spot"
        copies.spots[joint.id] = _unused(next_step, name, used)
    next_joint, next_link = format.new_ids(file, "joint"), format.new_ids(file, "link")
    copies.joints.update({it.id: next_joint(names["joint"][it.id]) for it in joints})
    copies.links.update({it.id: next_link(names["link"][it.id]) for it in links})
    next_group = format.new_ids(file, "group")
    copies.groups.update({it.id: next_group(names["group"][it.id]) for it in groups})
    return copies


def _unused(next_id: Callable[[str], str], name: str, used: Collection[str]) -> str:
    while (id := next_id(name)) in used:
        pass
    return id


def _follower(copies: Copies) -> Callable[[str, str], str]:
    """Lets what names something that was copied name the copy."""

    def change(key: str, text: str) -> str:
        if key in {"part", "parts"}:
            return copies.parts.get(text, text)
        if key == "joints":
            return copies.joints.get(text, text)
        if key == "sketch":
            return copies.steps.get(text, text)
        if key in format.GEOMETRY:
            return format.STEP_IN_NAME.sub(
                lambda found: f"{copies.steps.get(found[1], found[1])}/", text
            )
        return text

    return change


def _sort_names(
    file: EcadFile, document: EcadDocument, things: Iterable[Step | Joint]
) -> None:
    """Names such as `side(a+b)` go from old to new, and the copies are the newest."""
    order = format.all_steps(document, format.homes_of(file))

    def change(key: str, text: str) -> str:
        return format.in_order(text, order) if key in format.GEOMETRY else text

    for thing in things:
        change_texts(thing, change)


# Places


def _moved(place: PartPlace | None, by: Triple) -> PartPlace | None:
    x, y, z = place.moved if place and place.moved else (0, 0, 0)
    a, b, c = by
    moved = round(x + a, 10) + 0, round(y + b, 10) + 0, round(z + c, 10) + 0
    turned = place.turned if place else None
    if turned is None and not any(moved):
        return None
    return PartPlace(moved=moved if any(moved) else None, turned=turned)


def pulls_back(
    document: EcadDocument,
    joint: Relationship,
    parts: Collection[str],
    by: Triple,
    seats: Mapping[str, Seat],
    ties: Mapping[str, "Tie"],
) -> str | None:
    """Why a copy that is so far away can't have this relationship to a part that stays.
    It is the same one, so it has to leave the parts free to go there. None if it does.
    The places in the file have to be where the parts are."""
    from everydaycad.assembling import frame_of

    if not any(by):
        return None
    seat, tie = seats.get(joint.id), ties.get(joint.id)
    if seat is None or tie is None:
        return LOST
    if tie.kind in {"parallel", "leaning"}:
        return None
    if tie.kind == "point":
        return ONE_POINT
    base = 1 if tie.swaps else 0  # what is flat or straight
    places = {part.id: Placing.of(part.place) for part in document.parts}
    placings = [places[id] for id in joint.parts]
    frames = [frame_of(each) for each in seat]
    x, y, z = (float(it) for it in frames[base].ways[:, 2])
    way = placings[base].way((x, y, z))
    along = sum(a * b for a, b in zip(by, way, strict=True))
    if tie.kind in {"flush", "point-on-flat", "line-on-flat"}:
        return OFF_FLAT if abs(along) > ALONG else None
    if tie.away is not None:  # The second line can go around the first one.
        a, b = (
            it.point([float(x) for x in on.at])
            for it, on in zip(placings, frames, strict=True)
        )
        side = 1 if joint.parts[1] in parts else -1
        apart = [q - p + side * far for p, q, far in zip(a, b, by, strict=True)]
        along = sum(a * b for a, b in zip(apart, way, strict=True))
        far = math.hypot(*(a - along * b for a, b in zip(apart, way, strict=True)))
        return APART if abs(far - tie.away) > ALONG else None
    aside = math.hypot(*(a - along * b for a, b in zip(by, way, strict=True)))
    return OFF_LINE if aside > ALONG else None


def _places_there(
    document: EcadDocument,
    joint: Seated,
    parts: Collection[str],
    by: Triple,
    seat: Seat | None,
    spot: str | None,
) -> list[JointPlace]:
    """The places of a joint between a copy that is so far away and a part that stays.
    On the copy, it sits where it did on the original. On the other part, it is as much
    farther as the copy is, so the joint is where it was seen from the copy. Its limits
    and its angle then mean the same. `spot` is the coordinate system for a place that
    only one of the two can name."""
    from everydaycad.assembling import frame_of

    if seat is None:
        raise CantFollow(joint, LOST)
    stays = 0 if joint.parts[1] in parts else 1
    part = next(it for it in document.parts if it.id == joint.parts[stays])
    way = Placing.of(part.place).undone.way(by)
    if not joint.places:
        ways = [(0.0, 0.0, 0.0)] * 2
        ways[stays] = (float(way[0]), float(way[1]), float(way[2]))
        found = [place for it in ways if (place := _in_numbers(joint, it))]
        if len(found) < 2:
            raise CantFollow(joint, LEANS)
        return found
    if spot:
        at = PointRef(kind="point", on=f"{spot}/ucs")
        own = [JointPlace(at=at, z=at.on)]
    else:
        own = joint.places
    both = [own[0], own[-1]]
    apart = [float(it) for it in way @ frame_of(seat[stays]).ways]
    offset = _farther(both[stays].offset or (0, 0, 0), apart)
    both[stays] = both[stays].model_copy(update={"offset": offset})
    return [place.model_copy(deep=True) for place in both]


def _needs_spot(document: EcadDocument, joint: Seated) -> bool:
    """Whether its one place is on something solid. That is on only one of its parts, so
    a copy that is elsewhere can't have the same place on both."""
    solid = {step.id for step in document.steps if not _is_to_build_on(step)}
    places = joint.places or ()
    return len(places) == 1 and any(id in solid for id in _steps_in(places[0]))


def _in_numbers(joint: Seated, way: Triple) -> JointPlace | None:
    """The line of a hinge in plain numbers, so much farther, as a place. None if it is
    slanted, as only X, Y and Z are there to go by."""
    if not isinstance(joint, Revolute) or not joint.at or not joint.direction:
        return None
    at, direction = joint.at, joint.direction
    for number, z in enumerate("XYZ"):
        one, two = (number + 1) % 3, (number + 2) % 3
        aside = math.hypot(direction[one], direction[two])
        if aside > STRAIGHT * math.hypot(*direction):
            continue
        is_over = direction[number] < 0
        offset = [_plus(at[it], way[it]) for it in (one, two, number)]
        if is_over:  # x stays, and y and z point the opposite way.
            offset[1:] = map(opposite, offset[1:])
        return JointPlace(
            at=PointRef(kind="point", on="origin"),
            z=z,
            x="XYZ"[one],
            reverse=is_over,
            offset=(offset[0], offset[1], offset[2]) if any(offset) else None,
        )
    return None


def _farther(
    offset: tuple[Size, Size, Size], by: Sequence[float]
) -> tuple[Size, Size, Size] | None:
    x, y, z = (_plus(size, more) for size, more in zip(offset, by, strict=True))
    return (x, y, z) if any((x, y, z)) else None


def _plus(size: Size, more: float) -> Size:
    """The sum. A formula goes on being one."""
    if not isinstance(size, str):
        return round(size + more, 10) + 0
    number = f"{abs(more):.10f}".rstrip("0").rstrip(".")
    if number == "0":
        return size
    return f"{size} {'-' if more < 0 else '+'} {number}"
