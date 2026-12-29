"""Where the parts of a document are, once its joints hold them together.

The file says where each part was left. If the joints fit there, that is where the parts
are. If they don't, such as after a size changed, the parts are put together starting
from there. That is worked out afresh from the file each time, so it always comes out
the same, and never creeps.
"""

import math
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING

import numpy as np

from everydaycad import format
from everydaycad.dragging import Carry, Drag, Goal, Shift, Spot, Trail
from everydaycad.format import Problem, Stuck
from everydaycad.format_types import (
    CustomJoint,
    EcadDocument,
    EcadFile,
    Joint,
    JointPlace,
    MotionLink,
    PartPlace,
    PointRef,
    Relationship,
)
from everydaycad.freeing import WAYS, axes_of, free_in
from everydaycad.joints import (
    FITS,
    Frame,
    Key,
    Kind,
    Link,
    Mechanism,
    Motion,
    Pose,
    Ranges,
    Tie,
    Value,
    cross,
    free_of,
    renumbered,
    values_of,
)
from everydaycad.placing import DRAWN, Placing, moving, turning

if TYPE_CHECKING:
    from build123d import Plane

    from everydaycad.memory import Memory

type Seats = Mapping[str, tuple[Plane, Plane]]
"""Where each joint sits on its two parts, as those were drawn, by the joint's id."""
type Frames = Mapping[str, tuple[Frame, Frame]]
"""The same, without the CAD libraries."""
type Limits = Mapping[str, Ranges]
"""Where joints stop, in degrees and mm, by the joint's id."""
type Rates = Mapping[str, float]
"""How far the second joint of each Motion Link goes, as `ratio` in the file says. Below
0 it goes the other way."""

type Ties = Mapping[str, Tie]
"""What each relationship holds, by its id. One without a place isn't here either."""

LINKS = "links/"
"""In front of the id of a Motion Link, among those of joints."""
WITHOUT_SLIDING = {
    "slider": "rigid",
    "cylindrical": "revolute",
    "pin-slot": "revolute",
    "planar": "revolute",
}
"""What holds the same as a kind of joint, and doesn't let it slide."""


@dataclass(frozen=True)
class Loose:
    """What the joints of a document leave free."""

    count: int = 0
    """In how many ways the parts can move that have joints, each apart from the
    others. A hinge has 1."""
    parts: list[str] = field(default_factory=list)
    """The parts with joints that can move."""
    joints: list[str] = field(default_factory=list)
    """The joints that can move."""
    idle: list[str] = field(default_factory=list)
    """The joints that do nothing, as the others hold everything that they hold. Of two
    that do the same, both are here, and only one of them can go."""
    clashing: list[list[str]] = field(default_factory=list)
    """Joints and Motion Links that can't all be met. The last of each doesn't hold
    anything now."""


class _Bodies:
    """What rigid groups make one. The solver only sees the first part of each body, and
    the others keep to that one. So nothing can ever come between them."""

    def __init__(self, document: EcadDocument, placings: Mapping[str, Placing]) -> None:
        self.first = format.bodies(document)
        """The first part of the body that each part is in."""
        self._rest: dict[str, list[str]] = {}
        self._on_first: dict[str, Placing] = {}
        """What takes something on a part, as that was drawn, to where it is on the
        first one, as that was drawn."""
        for id, on in self.first.items():
            if id != on:
                self._rest.setdefault(on, []).append(id)
                a, b = placings[id], placings[on]
                self._on_first[id] = DRAWN if a == b else a.then(b.undone)

    def all_of(self, part: str) -> list[str]:
        first = self.first[part]
        return [first, *self._rest.get(first, ())]

    def ends(self, joint: Joint) -> tuple[str, str]:
        """The bodies that a joint is between."""
        a, b = joint.parts
        return self.first[a], self.first[b]

    def on_first(self, part: str) -> Placing:
        return self._on_first.get(part, DRAWN)

    def seat(self, part: str, on: "Plane | Frame") -> Frame:
        """A place on a part, as one on the first part of its body."""
        frame, by = frame_of(on), self.on_first(part)
        if by is DRAWN:
            return frame
        ways = np.column_stack([by.way(way) for way in frame.ways.T.tolist()])
        return Frame(np.array(by.point(frame.at.tolist())), ways)

    def whole(
        self, before: Mapping[str, Placing], found: Mapping[str, Placing]
    ) -> dict[str, Placing]:
        """All parts of these bodies, from where the first ones are. What didn't move
        keeps every digit."""
        placed: dict[str, Placing] = {}
        for first, at in found.items():
            placed[first] = at
            for id in self._rest.get(first, ()):
                if at == before[first]:
                    placed[id] = before[id]
                else:
                    placed[id] = Placing.of(self.on_first(id).then(at).written())
        return placed


@dataclass(frozen=True)
class _Group:
    """Parts that hang together. The grounded ones can be in several. Of those that a
    rigid group makes one, only the first is here."""

    parts: list[str]
    joints: list[Joint]
    """Only those that hold."""
    mechanism: Mechanism
    pose: Pose
    clashing: list[list[str]]
    locking: list[str]
    """The Motion Links that were left out, as nothing could move with them."""
    is_afloat: bool
    """Whether nothing grounds it. Then its first part stays, as something has to."""


class Assembly:
    """The parts and joints of one document."""

    def __init__(
        self,
        document: EcadDocument,
        seats: Seats | Frames,
        limits: Limits,
        memory: "Memory | None" = None,
        hold: str | None = None,
        rates: Rates | None = None,
        ties: Ties | None = None,
    ) -> None:
        """`hold` is the part that stays, if nothing grounds what it hangs together
        with. Only the Motion Links with a rate count, and the relationships with a
        tie."""
        self.document = document
        self._ties = ties or {}
        self._limits = limits
        self._rates = rates or {}
        self._hold = hold
        self._memory = memory
        self.placings = {it.id: Placing.of(it.place) for it in document.parts}
        """Where each part is, seen from where it was drawn."""
        self.problems: list[Problem] = []
        self._bodies = _Bodies(document, self.placings)
        self.staying = format.staying(document)
        """The parts that stay when joints move the others."""
        self._still = {self._bodies.first[id] for id in self.staying}
        self._inside = self._between_one_body(seats)
        """The joints that can't move, as a rigid group holds both of their parts."""
        self._links = self._sound_links(seats)
        self._groups = [
            self._solve(joints, seats) for joints in self._hanging_together(seats)
        ]
        for group in self._groups:
            self.placings |= self.read(group, group.pose)
            self._report(group.clashing)
            self._report_locking(group.locking)
            self._report_past(group)

    def _between_one_body(
        self, seats: Seats | Frames
    ) -> dict[str, tuple[Mechanism, Pose]]:
        """The joints that are inside a rigid group, with their two parts as they are.
        One that doesn't fit there is a problem."""
        found: dict[str, tuple[Mechanism, Pose]] = {}
        for joint in self.document.joints:
            a, b = self._bodies.ends(joint)
            if a != b or not self._is_there(joint, seats):
                continue
            link = self._link(joint, (0, 1), *map(frame_of, seats[joint.id]))
            mechanism = Mechanism(2, [link], {0, 1})
            pose = mechanism.pose([self.placings[id] for id in joint.parts])
            found[joint.id] = mechanism, pose
            called = _called_together(self.document, joint.parts)
            if mechanism.gap(pose) > FITS:
                what = "relationship" if isinstance(joint, Relationship) else "joint"
                message = f"{called} its two parts where this {what} doesn't fit."
                message += " It does nothing until one of them is changed or removed."
                self._add_problem("joints", joint.id, message)
            elif mechanism.past(pose, FITS):
                message = f"{called} this one outside its limits. Change those, or"
                self._add_problem("joints", joint.id, f"{message} remove the group.")
        return found

    def _is_there(self, joint: Joint, seats: Seats | Frames) -> bool:
        """Whether it is known where it sits."""
        is_known = not isinstance(joint, Relationship) or joint.id in self._ties
        return joint.id in seats and is_known

    def _sound_links(self, seats: Seats | Frames) -> list[MotionLink]:
        """The Motion Links between joints that hold, but not one that would have others
        move a joint in two ways at once."""
        kinds = {it.id: it.kind for it in self.document.joints if it.id in seats}
        found: list[MotionLink] = []
        for link in self.document.links or []:
            keys = self._keys_of(link)
            if not self._rates.get(link.id) or keys[0] == keys[1]:
                continue
            if held := next((it for it in link.joints if it in self._inside), None):
                joint = next(it for it in self.document.joints if it.id == held)
                called = _called_together(self.document, joint.parts)
                message = f'{called} both parts of "{joint.name}", so that can\'t move.'
                message += " This link does nothing until the group is changed or"
                self._add_problem("links", link.id, f"{message} removed.")
                continue
            if any(
                id not in kinds or what not in values_of(kinds[id]) for id, what in keys
            ):
                continue
            around = self._around(found, link)
            if around is None:
                found.append(link)
                continue
            names = _listed(f'"{it.name}"' for it in around)
            message = f"Together with {names}, this link would turn or slide a joint in"
            message += (
                " two ways at once. It does nothing until one of them is changed or"
            )
            self._add_problem("links", link.id, f"{message} removed.")
        return found

    def _around(
        self, links: Sequence[MotionLink], new: MotionLink
    ) -> list[MotionLink] | None:
        """The links that tie the same two joints already, one by way of the other, if
        they don't agree with the new one."""
        start, end = self._keys_of(new)
        found: dict[tuple[str, Value], tuple[float, list[MotionLink]]] = {
            start: (1.0, [])
        }
        waiting = [start]
        while waiting:
            at = waiting.pop(0)
            rate, way = found[at]
            for link in links:
                a, b = self._keys_of(link)
                for own, other, by in (
                    (a, b, self._rate_of(link)),
                    (b, a, 1 / self._rate_of(link)),
                ):
                    if own == at and other not in found:
                        found[other] = rate * by, [*way, link]
                        waiting.append(other)
        if end not in found:
            return None
        rate, way = found[end]
        return None if math.isclose(rate, self._rate_of(new), rel_tol=1e-9) else way

    def _keys_of(self, link: MotionLink) -> tuple[tuple[str, Value], tuple[str, Value]]:
        (a, b), (first, second) = link.joints, link.moves
        return (a, format.VALUES[first]), (b, format.VALUES[second])

    def _rate_of(self, link: MotionLink) -> float:
        """In radians and mm."""
        rate = self._rates[link.id]
        match link.moves:
            case "turn", "slide":
                return rate / math.tau
            case "slide", "turn":
                return math.tau / rate
            case _:
                return rate

    def _hanging_together(self, seats: Seats | Frames) -> list[list[Joint]]:
        """The joints, by what hangs together. Nothing goes through a grounded part, as
        that never moves."""
        there = [
            joint
            for joint in self.document.joints
            if self._is_there(joint, seats) and joint.id not in self._inside
        ]
        ends = {joint.id: self._bodies.ends(joint) for joint in there}
        root = {id: id for id in self.placings}

        def find(id: str) -> str:
            while root[id] != id:
                root[id] = id = root[root[id]]
            return id

        for joint in there:
            if self._still.isdisjoint(ends[joint.id]):
                a, b = map(find, ends[joint.id])
                root[a] = b
        names: dict[str, object] = {}
        for joint in there:
            loose = [id for id in ends[joint.id] if id not in self._still]
            names[joint.id] = find(loose[0]) if loose else ends[joint.id]
        for link in self._links:  # What one of them moves, the other moves too.
            a, b = (names[id] for id in link.joints)
            names = {id: a if name == b else name for id, name in names.items()}
        found: dict[object, list[Joint]] = {}
        for joint in there:
            found.setdefault(names[joint.id], []).append(joint)
        return list(found.values())

    def _link(
        self, joint: Joint, between: tuple[int, int], on_a: Frame, on_b: Frame
    ) -> Link:
        """A joint for the solver, between parts that go by these numbers."""
        a, b = between
        if not isinstance(joint, Relationship):
            limits = _in_radians(self._limits.get(joint.id, {}), joint.kind)
            on_a, on_b = seat_of(joint, on_a), seat_of(joint, on_b)
            return Link(joint.id, _kind_of(joint), a, b, on_a, on_b, limits)
        tie = self._ties[joint.id]
        if tie.swaps:
            a, b, on_a, on_b = b, a, on_b, on_a
        return Link(joint.id, tie.kind, a, b, on_a, on_b, {}, tie.lean, tie.away)

    def _solve(self, joints: list[Joint], seats: Seats | Frames) -> _Group:
        bodies = self._bodies
        own = {id for joint in joints for id in bodies.ends(joint)}
        parts = [id for id in self.placings if id in own]
        number = {id: at for at, id in enumerate(parts)}
        still = {number[id] for id in own & self._still}
        is_afloat = not still
        if is_afloat:
            hold = bodies.first.get(self._hold or "", "")
            still = {number.get(hold, 0)}
        links: list[Link] = []
        for joint in joints:
            a, b = (number[id] for id in bodies.ends(joint))
            on_a, on_b = map(bodies.seat, joint.parts, seats[joint.id])
            links.append(self._link(joint, (a, b), on_a, on_b))
        place = {joint.id: at for at, joint in enumerate(joints)}
        motions: list[Motion] = []
        for link in self._links:
            if link.joints[0] in place:
                (a, first), (b, second) = self._keys_of(link)
                keys: tuple[Key, Key] = (place[a], first), (place[b], second)
                motions.append(Motion(f"{LINKS}{link.id}", *keys, self._rate_of(link)))
        mechanism = Mechanism(len(parts), links, still, motions)
        start = mechanism.pose([self.placings[id] for id in parts])
        # They tie how far things go from where the file has them.
        mechanism = mechanism.tied(start)
        solved = self._put_together(mechanism, start)
        pose, holding, clashing, locking = solved
        if len(holding) < len(links) + len(motions):
            mechanism = mechanism.without(holding)
            joints = [joints[it] for it in holding if it < len(joints)]
        return _Group(
            parts, joints, mechanism, pose or start, clashing, locking, is_afloat
        )

    def _put_together(self, mechanism: Mechanism, start: Pose) -> "Solved":
        """The same as last time, if the memory has it."""
        if self._memory is None:
            return _put_together(mechanism, start)
        from everydaycad.memory import key_of

        links = mechanism.links
        key = key_of(
            tuple(sorted(mechanism.still)),
            tuple(
                (
                    *(it.id, it.kind, it.a, it.b, it.lean, it.away),
                    *sorted(it.limits.items()),
                )
                for it in links
            ),
            tuple(
                (it.id, it.first, it.second, it.rate, it.apart)
                for it in mechanism.motions
            ),
            *(on.at.tobytes() + on.ways.tobytes() for it in links for on in _ons(it)),
            start.at.tobytes(),
            start.turn.tobytes(),
        )
        solved = self._memory.assembled.get(key)
        if solved is None:
            solved = _put_together(mechanism, start)
            self._memory.assembled.put(key, solved)
        return solved

    def read(self, group: _Group, pose: Pose) -> dict[str, Placing]:
        """Where parts are in a pose, as the file would have it. A part that didn't move
        keeps every digit."""
        found = _read(self.placings, group.parts, group.mechanism, pose)
        return self._bodies.whole(self.placings, found)

    def _report(self, clashing: list[list[str]]) -> None:
        names = {it.id: it.name for it in self.document.joints}
        names |= {f"{LINKS}{it.id}": it.name for it in self._links}
        related = {it.id for it in self.document.joints if isinstance(it, Relationship)}
        for clash in clashing:
            *others, last = clash
            called = "relationship" if last in related else "joint"
            message = f"The sizes don't fit, so this {called} can't be met."
            if others:
                listed = _listed(f'"{names[id]}"' for id in others)
                message = f"This can't be met together with {listed}."
            message += " It holds nothing until one of them is changed or removed."
            among = "links" if last.startswith(LINKS) else "joints"
            self._add_problem(among, last.removeprefix(LINKS), message)

    def _report_locking(self, links: list[str]) -> None:
        for id in links:
            message = (
                "Its joints can't move at this ratio, as something else holds them."
            )
            message += " So this link does nothing until one of those is changed or"
            self._add_problem("links", id.removeprefix(LINKS), f"{message} removed.")

    def _add_problem(self, among: str, id: str, message: str) -> None:
        where = f"documents/{self.document.id}/{among}/{id}"
        self.problems.append(Problem(where, message))

    def _report_past(self, group: _Group) -> None:
        for number, what in group.mechanism.past(group.pose, FITS):
            joint = group.joints[number]
            unit = "°" if what == "angle" else " mm"
            now = _shown(group.mechanism.value(group.pose, number, what), what)
            message = f"The other joints hold this one at {now:.4g}{unit}, which is"
            message += " outside its limits. Change those, or what holds it."
            self._add_problem("joints", joint.id, message)

    # New and changed joints

    def meeting(self, joint: str, seats: Seats | Frames) -> "Assembly":
        """The parts with the two places of a joint in one spot, also if it could slide.
        That is how a new joint starts, or as near to that as its limits let it. This
        one if it can't slide, or if other joints don't let them meet."""
        document = self.document
        found = next(it for it in document.joints if it.id == joint)
        if isinstance(found, Relationship) or found.kind not in WITHOUT_SLIDING:
            return self
        if len(found.places or ()) != 2:
            return self
        still = found.model_copy(update={"kind": WITHOUT_SLIDING[found.kind]})
        joints = [still if it is found else it for it in document.joints]
        trial = document.model_copy(update={"joints": joints})
        free = {id: ends for id, ends in self._limits.items() if id != joint}
        more = self._rates, self._ties
        made = Assembly(trial, seats, free, self._memory, self._hold, *more)
        if len(made.problems) > len(self.problems):
            return self
        parts = [
            part.model_copy(update={"place": made.placings[part.id].written()})
            for part in document.parts
        ]
        there = document.model_copy(update={"parts": parts})
        return Assembly(there, seats, self._limits, self._memory, self._hold, *more)

    # Moving

    def _with(self, part: str) -> list[_Group]:
        first = self._bodies.first[part]
        return [group for group in self._groups if first in group.parts]

    def put(self, part: str, goal: Placing) -> dict[str, Placing]:
        """Where parts are once one of them is somewhere else, and has taken along what
        hangs on it. Raises `Stuck` if the joints don't let it go there."""
        asked, before = part, self.placings
        on_first = self._bodies.on_first(part)
        part = self._bodies.first[part]
        if on_first is not DRAWN:
            goal = on_first.undone.then(goal)
        found: dict[str, Placing] = {}
        for group in self._with(part):
            mechanism, number = group.mechanism, group.parts.index(part)
            others = mechanism.still - {number}
            if group.is_afloat or (number in mechanism.still and not others):
                by = self.placings[part].undone.then(goal)
                found |= {
                    id: self.placings[id].then(by) for id in self._joined(part, group)
                }
                continue
            if number in mechanism.still:
                placings = {**self.placings, part: goal}
                start = mechanism.pose([placings[id] for id in group.parts], group.pose)
                pose = mechanism.together(start)
                pose = pose and mechanism.inside(pose)
                if pose and mechanism.past(pose, FITS):
                    pose = None
            else:
                pose, off = mechanism.follow(group.pose, number, goal)
                pose = pose if off <= FITS else None
            if pose is None:
                raise Stuck(self._why(asked, group))
            found |= {
                id: Placing.of(placing.written())
                for id, placing in zip(
                    group.parts, mechanism.placings(pose), strict=True
                )
            }
        return self._bodies.whole(before, {**found, part: found.get(part, goal)})

    def _joined(self, part: str, group: _Group) -> set[str]:
        """The parts that joints hold to this one, but not those that only move when it
        does."""
        found, count = {part}, 0
        while count != len(found):
            count = len(found)
            for ends in map(self._bodies.ends, group.joints):
                if not found.isdisjoint(ends):
                    found |= {*ends}
        return found

    def whole(self, found: Mapping[str, Placing]) -> dict[str, Placing]:
        """With all that rigid groups hold to the parts that the solver placed."""
        return self._bodies.whole(self.placings, found)

    def on_first(self, part: str) -> tuple[str, Placing]:
        """The first part of the body that this one is in, and what takes something on
        this part to where it is on that one."""
        return self._bodies.first[part], self._bodies.on_first(part)

    def hold(
        self,
        part: str,
        at: Sequence[float],
        start: Placing | None = None,
        last: "Grip | None" = None,
    ) -> "Grip":
        """Take hold of a part to drag it, at a spot on it as it was drawn. Amounts
        count from `start`, or from where it is. `last` is the drag before this one,
        which still knows which way everything was going."""
        start = self.placings[part] if start is None else start
        return Grip(self, self._with(part), part, at, start, last)

    def why_not(self, part: str, going: str = "there") -> str:
        """Why a part can't go somewhere."""
        return self._why(part, self._with(part)[0], going)

    def _why(self, part: str, group: _Group, going: str = "there") -> str:
        own = self._bodies.first[part]
        holding = [it for it in group.joints if own in self._bodies.ends(it)]
        listed = _listed(f'"{joint.name}" ({joint.kind})' for joint in holding)
        message = f'Part "{part}" can\'t go {going}. It is held by {listed}, and what'
        message += " that leaves free doesn't reach that far."
        return f"{message} Nothing was moved."

    def _joint(self, id: str) -> tuple[_Group, int] | None:
        for group in self._groups:
            for number, joint in enumerate(group.joints):
                if joint.id == id:
                    return group, number
        return None

    def holds(self, joint: str) -> bool:
        """Whether a joint does something, so it isn't left out for a clash."""
        return self._joint(joint) is not None

    def left_between(self, joint: str) -> tuple[int, int] | None:
        """In how many ways the two parts of a joint can still slide and turn against
        each other. None if it holds nothing now."""
        if joint in self._inside:
            return 0, 0
        if not (found := self._joint(joint)):
            return None
        group, number = found
        return group.mechanism.left_between(group.pose, number)

    def value(self, joint: str, what: Value) -> float | None:
        """In degrees or mm. None if the joint holds nothing now."""
        if joint in self._inside:
            mechanism, pose = self._inside[joint]
            if mechanism.gap(pose) > FITS:
                return None
            return _shown(mechanism.value(pose, 0, what), what)
        if not (found := self._joint(joint)):
            return None
        group, number = found
        return _shown(group.mechanism.value(group.pose, number, what), what)

    def counts(self, joint: str) -> bool:
        """Whether full turns of a joint matter, as a Motion Link ties how far it turns
        and nothing stops it within one."""
        low, high = self._limits.get(joint, {}).get("angle", (-math.inf, math.inf))
        if high - low < 360 - 1e-9 or not (found := self._joint(joint)):
            return False
        group, _ = found
        return joint in self._turns(group, group.pose)

    def _turns(self, group: _Group, pose: Pose) -> dict[str, float]:
        """How far joints turned to get there, in degrees. Only those that a Motion Link
        turns."""
        turns = group.mechanism.turns(group.pose, pose)
        return {group.joints[it].id: math.degrees(by) for it, by in turns.items()}

    def moving(self, joint: str) -> tuple[_Group, int]:
        """What moves with a joint, and its number there. Raises if it can't move."""
        if joint in self._inside:
            parts = next(it.parts for it in self.document.joints if it.id == joint)
            called = _called_together(self.document, parts)
            raise Stuck(f'{called} both parts of joint "{joint}", so it can\'t move.')
        if not (found := self._joint(joint)):
            used = format.used_up(self.document)
            parts = next(it.parts for it in self.document.joints if it.id == joint)
            if by := next((used[id] for id in parts if id in used), None):
                message = f'Joint "{joint}" is off, as "{by.id}" used up a part of it.'
                raise Stuck(message)
            raise Stuck(f'Joint "{joint}" has a problem. Fix that first.')
        return found

    def drive(
        self, joint: str, wanted: Mapping[Value, float]
    ) -> tuple[dict[str, Placing], dict[str, float]]:
        """Where parts are once a joint is at an angle, in degrees, or a distance, and
        how far each joint turned that a Motion Link turns."""
        group, number = self.moving(joint)
        values: dict[Value, float] = {}
        for what, value in wanted.items():
            low, high = self._limits.get(joint, {}).get(what, (-math.inf, math.inf))
            if what == "angle" and high - low >= 360 - 1e-9:
                low, high = -math.inf, math.inf  # That never stops.
            elif what == "angle":
                middle = (low + high) / 2  # 270 is where -90 is.
                there = middle + math.remainder(value - middle, 360)
                value = there if low - 1e-9 <= there <= high + 1e-9 else value
            if not low - 1e-9 <= value <= high + 1e-9:
                unit = "°" if what == "angle" else " mm"
                message = f'Joint "{joint}" can\'t go to {value:g}{unit}, as its limits'
                raise Stuck(
                    f"{message} {called_span(low, high, unit)}. Nothing was moved."
                )
            values[what] = math.radians(value) if what == "angle" else value
        pose = group.mechanism.drive(group.pose, number, values)
        if pose is None:
            message = f'Joint "{joint}" can\'t get there, as other joints or their'
            message += " limits hold it."
            raise Stuck(f"{message} Nothing was moved.")
        return self.read(group, pose), self._turns(group, pose)

    # What is free

    def loose(self) -> Loose:
        count = 0
        parts: set[str] = set()
        joints: set[str] = set()
        idle: set[str] = {*self._inside}
        first = self._bodies.first
        jointed = {id for group in self._groups for id in group.parts}
        for id in {*first.values()} - jointed - self._still:
            if len(self._bodies.all_of(id)) > 1:  # A whole group that nothing holds.
                count += 6
                parts.add(id)
        for group in self._groups:
            freedom = group.mechanism.freedom(group.pose)
            count += freedom.count
            parts.update(group.parts[it] for it in freedom.parts)
            joints.update(group.joints[it].id for it in freedom.links)
            idle.update(group.joints[it].id for it in freedom.idle)
            if group.is_afloat:  # All of it can move, as one.
                count += 6
                parts.update(group.parts)

        def those(ids: Collection[str]) -> list[str]:
            return [it.id for it in self.document.joints if it.id in ids]

        return Loose(
            count,
            [id for id in self.placings if first[id] in parts],
            those(joints),
            those(idle),
            [
                [id.removeprefix(LINKS) for id in clash]
                for group in self._groups
                for clash in group.clashing
            ],
        )

    def together_with(self, part: str) -> set[str]:
        """The parts that hang together with this one, and itself."""
        found = {part, *(id for group in self._with(part) for id in group.parts)}
        return {each for id in found for each in self._bodies.all_of(id)}


type Mark = tuple[Pose, dict[Value, float]]


class Swing:
    """A joint that is turned or slid with a slider, and all that hangs together with
    it. Nothing is written down."""

    def __init__(self, assembly: Assembly, joint: str) -> None:
        self._assembly = assembly
        self._group, self._number = assembly.moving(joint)
        link = self._group.mechanism.links[self._number]
        self._limits = link.limits
        pose = self._group.pose
        now = {
            what: self._group.mechanism.value(pose, self._number, what)
            for what in values_of(link.kind)
        }
        self._kept: Mark = (pose, now)
        self._now = self._kept
        """Where it is, with full turns counted."""

    def to(self, wanted: Mapping[Value, float], is_play: bool = False) -> bool:
        """Bring it to an angle in degrees, or a distance, or as far as it goes. What
        is only played is forgotten by the next one that isn't. Whether it got there."""
        if not is_play:
            self._now = self._kept
        pose, now = self._now
        goal: dict[Value, float] = {}
        for what, value in wanted.items():
            if what not in now:
                continue
            value = math.radians(value) if what == "angle" else value
            low, high = self._limits.get(what, (-math.inf, math.inf))
            if what == "angle" and high - low >= math.tau - 1e-9:
                low, high = -math.inf, math.inf
            goal[what] = min(max(value, low), high)
        if not goal:
            return True
        mechanism = self._group.mechanism
        if mechanism.is_tied(self._number):
            # A screw goes on when it turns. So only what is new counts, and that first.
            fresh = [what for what in goal if abs(goal[what] - now[what]) > 1e-9]
            goal = {what: goal[what] for what in fresh[:1]}
            if not goal:
                return True
        there, share = mechanism.reach(pose, self._number, goal, now)
        by = {what: share * (value - now[what]) for what, value in goal.items()}
        if mechanism.is_tied(self._number):
            by |= mechanism.gone(pose, there, self._number, by)
        pose = there
        self._now = pose, {what: at + by.get(what, 0) for what, at in now.items()}
        if not is_play:
            self._kept = self._now
        return share == 1

    @property
    def at(self) -> dict[Value, float]:
        """In degrees and mm."""
        return {what: _shown(value, what) for what, value in self._now[1].items()}

    @property
    def placings(self) -> dict[str, Placing]:
        """Where all parts are that hang together with it."""
        group, before = self._group, self._assembly.placings
        found = _read(before, group.parts, group.mechanism, self._now[0])
        return self._assembly.whole(found)

    @property
    def places(self) -> dict[str, PartPlace | None]:
        """The same, as the file would have it."""
        return _places(self._assembly.document, self.placings)

    def mark(self) -> "Mark":
        """Where it is now, to come back to."""
        return self._now

    def back_to(self, mark: "Mark") -> None:
        self._now = mark

    def most_turned(self, since: "Mark") -> float:
        """The farthest that a joint turned that a Motion Link turns, in degrees and
        with full turns."""
        turns = self._group.mechanism.turns(since[0], self._now[0])
        return math.degrees(max(map(abs, turns.values()), default=0))


def _shown(value: float, what: Value) -> float:
    """In degrees or mm."""
    return math.degrees(value) if what == "angle" else value


def _in_radians(limits: Ranges, kind: str) -> Ranges:
    return {
        what: (math.radians(low), math.radians(high))
        if what == "angle"
        else (low, high)
        for what, (low, high) in limits.items()
        if what in values_of(kind)
    }


def called_span(low: float, high: float, unit: str) -> str:
    if math.isinf(low):
        return f"end at {high:g}{unit}"
    if math.isinf(high):
        return f"start at {low:g}{unit}"
    return f"go from {low:g}{unit} to {high:g}{unit}"


def carried(
    document: EcadDocument,
    joint: Joint,
    was: tuple[Frame, Frame],
    now: tuple[Frame, Frame],
) -> EcadDocument:
    """The document with the places of a joint as far apart, and turned as much, as they
    were before the joint was changed. So a drawer stays as far open as it was. The
    second part goes along, unless that one is grounded. Whatever a rigid group holds to
    it comes too."""
    still = format.staying(document)
    at = {it.id: Placing.of(it.place) for it in document.parts}
    first, second = joint.parts
    bodies = format.bodies(document)
    if (second in still and first in still) or bodies[first] == bodies[second]:
        return document
    (a, b), (new_a, new_b) = map(_spots, (was, now))
    apart = b.then(at[second]).then(a.then(at[first]).undone)
    if second in still:
        moved = first
        place = new_a.undone.then(apart.undone).then(new_b).then(at[second])
    else:
        moved = second
        place = new_b.undone.then(apart).then(new_a).then(at[first])
    by = at[moved].undone.then(place)
    found = {id: at[id].then(by) for id in at if bodies[id] == bodies[moved]}
    found[moved] = place
    parts = [
        it.model_copy(update={"place": found[it.id].written()})
        if it.id in found
        else it
        for it in document.parts
    ]
    return document.model_copy(update={"parts": parts})


def at_zero(was: tuple[Frame, Frame], parts: Sequence[Placing]) -> list[Placing]:
    """Two parts as they would be with their joint at 0, without moving the first."""
    a, b = _spots(was)
    return [parts[0], b.undone.then(a).then(parts[0])]


def _spots(on: tuple[Frame, Frame]) -> tuple[Placing, Placing]:
    """What brings the origin to each of these places."""
    a, b = (Placing(_quaternion(it.ways), tuple(it.at.tolist())) for it in on)
    return a, b


def _quaternion(ways: np.ndarray) -> tuple[float, float, float, float]:
    """A turn, from its x, y and z as columns."""
    (a, b, c), (d, e, f), (g, h, i) = ways.tolist()
    # All four rows are the same up to their length. The longest one is the most exact.
    rows = (
        (1 + a + e + i, h - f, c - g, d - b),
        (h - f, 1 + a - e - i, b + d, c + g),
        (c - g, b + d, 1 - a + e - i, f + h),
        (d - b, c + g, f + h, 1 - a - e + i),
    )
    best = max(rows, key=lambda row: math.hypot(*row))
    w, x, y, z = (it / math.hypot(*best) for it in best)
    return w, x, y, z


def seat_of(joint: Joint, on: "Plane | Frame") -> Frame:
    """A place of a joint, turned the way that its kind goes by: around z, and along z
    or x. Everywhere else, places are as they were picked."""
    frame = frame_of(on)
    if isinstance(joint, Relationship) or (axes := axes_of(joint)) == WAYS:
        return frame
    x, _, z = (frame.ways[:, WAYS.index(way)] for way in axes)
    return Frame(frame.at, np.column_stack([x, cross(z, x), z]))


def _kind_of(joint: Joint) -> Kind:
    """What it is to the solver, with its places as `seat_of` has them."""
    if not isinstance(joint, CustomJoint):
        return joint.kind
    called = dict(zip(axes_of(joint), WAYS, strict=True))
    slides = "".join(sorted(called[way] for way in joint.slides or ()))
    if joint.turns_around is None:
        return free_of(slides, "held")
    return free_of(slides, "free" if joint.turns_around == "free" else "around z")


def sharing(
    joint: Joint,
    seats: "tuple[Plane, Plane] | tuple[Frame, Frame]",
    parts: Sequence[Placing],
) -> list[JointPlace] | None:
    """The places of a joint that leaves its two parts where they are: `parts` says
    where. It sits on its first place. The second one is put in the same spot, measured
    from what the joint has there, or from the origin. If the parts are to each other as
    they were drawn, one place is enough. The joint is at 0 there if it can be, and only
    along the line that it turns around if not. None if nothing on the second part
    points the same way."""
    if isinstance(joint, Relationship) or not joint.places:
        return None
    own, *others = joint.places
    first, second = parts
    if first.then(second.undone).is_drawn and own.between is None:
        # A copy that goes elsewhere can only go by one place if that has a point.
        return [own]
    on_a, on_b = map(frame_of, seats)
    there = shared(on_a, parts)
    at, ways = there.at, there.ways
    bases = [(it, on_b) for it in others]
    for number, z in enumerate("XYZ"):
        x = (number + 1) % 3
        place = JointPlace(at=PointRef(kind="point", on="origin"), z=z, x="XYZ"[x])
        frame = np.eye(3)[:, [x, (number + 2) % 3, number]]
        bases.append((place, Frame(np.zeros(3), frame)))
    _, turns = free_in(joint)
    if turns == "free":
        # It only slides along its first place, so no way has to be the same.
        place, base = bases[0]
        offset = [round(float(it), 10) + 0 for it in (at - base.at) @ base.ways]
        apart = tuple(offset) if any(offset) else None
        return [own, place.model_copy(update={"offset": apart})]
    fitting = [
        (place, base, ways)
        for place, base in bases
        if np.linalg.norm(cross(base.ways[:, 2], ways[:, 2])) <= SQUARE
    ]
    if turns in {"x", "y"}:
        # Only the line that it turns around has to be the same.
        line = ways[:, WAYS.index(turns)]
        for place, base in bases:
            z = base.ways[:, 2]
            if abs(z @ line) > SQUARE:
                continue
            z = z if z @ ways[:, 2] >= 0 else -z
            x = line if turns == "x" else cross(line, z)
            fitting.append((place, base, np.column_stack([x, cross(z, x), z])))
    for place, base, wanted in fitting:
        x, y, z = base.ways.T
        if turns_over := bool(z @ wanted[:, 2] < 0):
            y = -y  # x stays, and z goes the other way too.
        turn = math.degrees(math.atan2(wanted[:, 0] @ y, wanted[:, 0] @ x))
        offset = [round(float(it), 10) + 0 for it in (at - base.at) @ wanted]
        return [
            own,
            place.model_copy(
                update={
                    "reverse": place.reverse != turns_over,
                    "turn": round(turn, 9) + 0,
                    "offset": tuple(offset) if any(offset) else None,
                }
            ),
        ]
    return None


def is_nearer_reversed(
    seats: "tuple[Plane, Plane] | tuple[Frame, Frame]",
    tie: Tie,
    parts: Sequence[Placing],
) -> bool:
    """Whether a relationship turns its parts less with its second place turned over,
    from where they are now. If both are as far, two flat things face each other. An
    angle between two of those says itself which way round they are."""
    if tie.faces or tie.kind not in {"flush", "in-line", "parallel", "leaning"}:
        return False
    a, b = (
        np.array(part.way(frame_of(seat).ways[:, 2].tolist()))
        for part, seat in zip(parts, seats, strict=True)
    )
    angle = math.acos(min(1.0, max(-1.0, float(a @ b))))
    wanted = tie.lean or 0
    if tie.kind == "leaning":  # Without a reason, it is measured as it was said.
        return abs(math.pi - angle - wanted) < abs(angle - wanted) - 1e-6
    return angle > math.pi / 2 - 1e-6


def is_nearer_over(
    joint: Joint,
    seats: "tuple[Plane, Plane] | tuple[Frame, Frame]",
    parts: Sequence[Placing],
) -> bool:
    """The same for a joint: whether it turns its parts less with `over` on its second
    place, from where they are now."""
    _, turns = free_in(joint)
    if turns == "free":
        return False
    a, b = (
        np.column_stack([part.way(way) for way in frame_of(seat).ways.T.tolist()])
        for part, seat in zip(parts, seats, strict=True)
    )
    if turns is not None:
        number = WAYS.index(turns)
        return float(a[:, number] @ b[:, number]) < 1e-6
    # The more of all three point the same way, the less there is to turn.
    alike = (a * b).sum(0)
    return float(alike @ OVER) >= float(alike.sum()) - 1e-6


OVER = np.array([1.0, -1, -1])
"""What turning a place over does to its x, y and z."""


def over(joint: Joint, frame: Frame) -> Frame:
    """A second place that is turned over. For what turns around x, that has to change
    which way x points."""
    ways = np.array([-1.0, -1, 1]) if free_in(joint)[1] == "x" else OVER
    return Frame(frame.at, frame.ways * ways)


def is_half_round(
    joint: Joint,
    seats: "tuple[Plane, Plane] | tuple[Frame, Frame]",
    parts: Sequence[Placing],
) -> bool:
    """Whether a joint that turns around x or y is nearer to 0 with `half` on its second
    place. Two faces that lie against each other are at 0 then, as for a turn around z,
    and not at 180."""
    if free_in(joint)[1] not in {"x", "y"}:
        return False
    a, b = (
        np.array(part.way(frame_of(seat).ways[:, 2].tolist()))
        for part, seat in zip(parts, seats, strict=True)
    )
    return float(a @ b) < -1e-6


def half(joint: Joint, frame: Frame) -> Frame:
    """A second place that is half a turn further around x or y."""
    ways = np.array([-1.0, 1, -1]) if free_in(joint)[1] == "y" else OVER
    return Frame(frame.at, frame.ways * ways)


CANT_STAY = (
    "Nothing on the second part points the same way as the first place, so these parts"
    " can't stay as they are. Pick another place, or let them move."
)
SQUARE = 1e-6
"""How far two directions of length 1 can be apart and still count as the same. A joint
lets its parts be off by more than that."""


class Grip:
    """A part that is held, to drag it with all that hangs together with it. Nothing
    is written down."""

    def __init__(
        self,
        assembly: Assembly,
        groups: list[_Group],
        part: str,
        at: Sequence[float],
        start: Placing,
        last: "Grip | None",
    ) -> None:
        # It is the first part of its body that is held, at the same spot.
        part, on_first = assembly.on_first(part)
        if on_first is not DRAWN:
            at, start = on_first.point(at), on_first.undone.then(start)
        self.part = part
        """The first of all that a rigid group makes one with the part that is held."""
        self._assembly, self._groups = assembly, groups
        self._start, self._at = start, np.array(at, dtype=float)
        self._past = last.past if last else None
        self._off = 0.0
        self._spot: Spot | None = None
        self._shift: Shift | None = None
        self._drag: Drag | None = None
        """If joints decide where it goes."""
        self.is_grounded = part in assembly.staying
        self._now = assembly.placings[part]
        """Where it is, if nothing holds it but the ground."""
        # What hangs on nothing else goes along in one piece. What other grounded parts
        # hold as well is solved together, as all of it has to be able to go on.
        tied = [it for it in groups if it.mechanism.still != {it.parts.index(part)}]
        self._tied: list[str] = []
        self._carry: Carry | None = None
        if self.is_grounded and tied:
            self._tied, mechanism = _joined(tied)
            pose = mechanism.pose([assembly.placings[id] for id in self._tied])
            mechanism = mechanism.tied(pose)
            self._carry = Carry(mechanism, pose, self._tied.index(part))

    def _held(self, goal: Goal) -> Drag:
        """The drag that goes to this goal, from where the parts are now."""
        if self._drag and self._drag.goal is goal:
            return self._drag
        mechanism, pose = self._free()
        trail = None
        if self._drag:
            pose, trail = self._drag.pose, self._drag.trail
        elif self._past and self._past[0] == self._groups[0].parts:
            trail = self._past[1]
        number = self._groups[0].parts.index(self.part)
        self._drag = Drag(mechanism, pose, number, goal, trail)
        return self._drag

    def _free(self) -> tuple[Mechanism, Pose]:
        """If nothing is grounded, the others may move as well."""
        group = self._groups[0]
        if not group.is_afloat:
            return group.mechanism, group.pose
        return group.mechanism.afloat(), group.pose

    @property
    def past(self) -> tuple[list[str], Trail] | None:
        """Which way these parts were going, for the drag after this one."""
        return (self._groups[0].parts, self._drag.trail) if self._drag else self._past

    def _middle(self) -> np.ndarray:
        group = self._groups[0]
        return group.mechanism.middle(group.parts.index(self.part))

    def pull(
        self,
        to: Sequence[float],
        way: Sequence[float] | None = None,
        budget: float = math.inf,
    ) -> bool:
        """Bring the held spot to a place, or as near as it goes. With a `way`, to the
        line through it that goes that way. Whether it is as near as it gets."""
        goal = np.array(to, dtype=float)
        along = None if way is None else np.array(way, dtype=float)
        if self._is_free:
            by = goal - self._start.point(self._at.tolist())
            if along is not None:
                by -= along * (by @ along) / (along @ along)
            return self._move(self._start.then(moving(by.tolist())), budget)
        self._spot = self._spot or Spot(self._at - self._middle())
        self._spot.towards(goal, along)
        return self._go(self._spot, budget)

    def shift(
        self,
        along: Sequence[float | None],
        around: Sequence[float] | None = None,
        angle: float = 0,
        budget: float = math.inf,
    ) -> bool:
        """Move the held spot from where it was by so much, and turn the part, in
        degrees. What is None goes wherever the joints take it."""
        if self._is_free:
            about = self._start.point(self._at.tolist())
            turn = turning(angle, around, about) if around else DRAWN
            by = moving([each or 0 for each in along])
            return self._move(self._start.then(turn).then(by), budget)
        self._shift = self._shift or Shift(self._start, self._at, self._middle())
        way = None if around is None else np.array(around, dtype=float)
        self._shift.by(along, way, math.radians(angle))
        return self._go(self._shift, budget)

    def _go(self, goal: Goal, budget: float) -> bool:
        drag = self._held(goal)
        is_there = drag.pull(budget)
        self._off = drag.left()
        return is_there

    @property
    def _is_free(self) -> bool:
        return self.is_grounded or not self._groups

    def _move(self, goal: Placing, budget: float) -> bool:
        if not self._carry:
            self._now = goal
            return True
        is_there = self._carry.to(goal, budget)
        self._off = self._carry.off(goal)
        self._now = self._carried(self._carry)[self.part]
        return is_there

    def _carried(self, carry: Carry) -> dict[str, Placing]:
        before = self._assembly.placings
        return _read(before, self._tied, carry.mechanism, carry.pose)

    @property
    def off(self) -> float:
        """How far it still is from where it should go, in mm."""
        return self._off

    @property
    def placings(self) -> dict[str, Placing]:
        """Where all parts are that hang together with it."""
        before = self._assembly.placings
        if self._is_free:
            own = {id for group in self._groups for id in group.parts}
            by = before[self.part].undone.then(self._now)
            is_still = self._now == before[self.part]
            found = {id: before[id] if is_still else before[id].then(by) for id in own}
            if self._carry:
                found |= self._carried(self._carry)
            return self._assembly.whole({**found, self.part: self._now})
        [group] = self._groups
        pose = self._drag.pose if self._drag else group.pose
        return self._assembly.read(group, pose)

    @property
    def turns(self) -> dict[str, float]:
        """How far each joint turned that a Motion Link turns, in degrees."""
        if self._is_free or not self._drag:
            return {}
        return self._assembly._turns(self._groups[0], self._drag.pose)

    @property
    def places(self) -> dict[str, PartPlace | None]:
        """The same, as the file would have it."""
        return _places(self._assembly.document, self.placings)


def _places(
    document: EcadDocument, placings: Mapping[str, Placing]
) -> dict[str, PartPlace | None]:
    """As the file would have them. For a part that didn't move, that is what the file
    has."""
    said = {it.id: it.place for it in document.parts}
    return {
        id: said[id] if at == Placing.of(said[id]) else at.written()
        for id, at in placings.items()
    }


def _read(
    before: Mapping[str, Placing], parts: list[str], mechanism: Mechanism, pose: Pose
) -> dict[str, Placing]:
    old = mechanism.pose([before[id] for id in parts])
    found: dict[str, Placing] = {}
    for at, (id, placing) in enumerate(
        zip(parts, mechanism.placings(pose), strict=True)
    ):
        is_same = (old.at[at] == pose.at[at]).all()
        if is_same and (old.turn[at] == pose.turn[at]).all():
            found[id] = before[id]
        else:
            found[id] = Placing.of(placing.written())
    return found


def _joined(groups: list[_Group]) -> tuple[list[str], Mechanism]:
    """The parts of several groups, and one mechanism for all of them."""
    parts = list(dict.fromkeys(id for group in groups for id in group.parts))
    motions: list[Motion] = []
    count = 0
    for group in groups:
        own = range(len(group.mechanism.links))
        place = {it: count + it for it in own}
        motions += [renumbered(it, place) for it in group.mechanism.motions]
        count += len(own)
    number = {id: at for at, id in enumerate(parts)}
    links = [
        replace(it, a=number[group.parts[it.a]], b=number[group.parts[it.b]])
        for group in groups
        for it in group.mechanism.links
    ]
    still = {
        number[group.parts[it]] for group in groups for it in group.mechanism.still
    }
    return parts, Mechanism(len(parts), links, still, motions)


type Solved = tuple[Pose | None, list[int], list[list[str]], list[str]]
"""Where the parts go, or None if they stay, which joints and Motion Links hold, by
their number, what clashes, and which links would lock their joints."""


def _put_together(mechanism: Mechanism, start: Pose) -> Solved:
    holding = list(range(len(mechanism.links) + len(mechanism.motions)))
    ids = [it.id for it in (*mechanism.links, *mechanism.motions)]
    whole = mechanism
    ties = {
        at: {it.first[0], it.second[0]}
        for at, it in enumerate(mechanism.motions, len(mechanism.links))
    }
    clashing: list[list[str]] = []
    while (pose := mechanism.together(start)) is None:
        numbers = mechanism.clashing(start)
        clashing.append([ids[holding[it]] for it in numbers])
        gone = holding[numbers[-1]]
        holding = [it for it in holding if it != gone]
        # A link of a joint that holds nothing doesn't either.
        holding = [it for it in holding if ties.get(it, set()) <= {*holding}]
        mechanism = whole.without(holding)
    count = len(mechanism.links)
    locking = [holding[count + it] for it in mechanism.locking(pose)]
    if locking:
        holding = [it for it in holding if it not in locking]
        mechanism = whole.without(holding)
    pose = mechanism.inside(pose)
    return (
        None if pose is start else pose,
        holding,
        clashing,
        [ids[it] for it in locking],
    )


def shared(on: Frame, parts: Sequence[Placing]) -> Frame:
    """Where a place on the first part is on the second one, with the parts where they
    are now."""
    first, second = parts
    by = first.then(second.undone)
    ways = np.column_stack([by.way(each) for each in on.ways.T.tolist()])
    return Frame(np.array(by.point(on.at.tolist())), ways)


def _ons(link: Link) -> tuple[Frame, Frame]:
    return link.on_a, link.on_b


def frame_of(plane: "Plane | Frame") -> Frame:
    if isinstance(plane, Frame):
        return plane
    at, x, y, z = (
        np.array(tuple(it), dtype=float)
        for it in (plane.origin, plane.x_dir, plane.y_dir, plane.z_dir)
    )
    return Frame(at, np.column_stack([x, y, z]))


def _listed(names: Iterable[str]) -> str:
    *most, last = names
    return f"{', '.join(most)} and {last}" if most else last


def _called_together(document: EcadDocument, parts: Collection[str]) -> str:
    """The start of a sentence about what holds these parts together."""
    names = [f'"{it.name}"' for it in format.groups_with(document, parts)]
    if len(names) == 1:
        return f"The rigid group {names[0]} holds"
    return f"The rigid groups {_listed(names)} together hold"


def assemblies(
    file: EcadFile,
    seats: Seats,
    limits: Limits,
    rates: Rates,
    ties: Ties,
    memory: "Memory | None" = None,
) -> dict[str, Assembly]:
    """That of each document, by the document's id."""
    return {
        it.id: Assembly(it, seats, limits, memory, rates=rates, ties=ties)
        for it in file.documents
    }
