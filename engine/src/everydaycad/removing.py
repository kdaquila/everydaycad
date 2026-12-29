"""What goes when steps or parts are taken out of a document, and what needs them.

`web/src/state/removing.ts` works it out in the same way, for the list in the app.
Keep this free of the CAD libraries.
"""

from collections import defaultdict
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass

from everydaycad import format
from everydaycad.format_types import (
    Chamfer,
    EcadDocument,
    EcadFile,
    Fillet,
    Joint,
    MotionLink,
    Sketch,
)
from everydaycad.placing import Placing, in_wholes


@dataclass(frozen=True)
class Removal:
    """Ids, in the order of the document."""

    parts: list[str]
    steps: list[str]
    """What was asked to go: steps, and all that is in the parts."""
    dependents: list[str]
    """The other steps that need any of those, straight away or by way of another."""
    freed: list[str]
    """Sketches, planes and so on in the parts that go, which other parts use. They
    stay, and aren't in a part any more."""
    joints: list[str]
    """Those of the parts that go. They go too."""
    groups: list[str]
    """The rigid groups that have fewer than two parts left. They go too. Others only
    lose the parts that go."""
    links: list[str]
    """The Motion Links of the joints that go. They go too."""
    notes: list[str]
    """Those on the parts that go. They go too."""
    back: list[str]
    """The parts that a combine had used up, and that are parts of their own again if
    all of this goes."""


def needing(document: EcadDocument, gone: Iterable[str]) -> set[str]:
    """These steps, and every step that can't be there without them: those that use what
    one of them made, and those that change a part that nothing makes any more."""
    found = set(gone)
    makes = {
        step.part: step.id
        for step in reversed(document.steps)
        if format.makes_part(step)
    }
    uses = {step.id: format.uses(step) for step in document.steps}
    on_part = _on_part(document)
    before = -1
    while before != len(found):  # Once is enough if they are in a working order.
        before = len(found)
        for step in document.steps:
            own = [step.part or "", *format.combined(step)]
            made_by = {makes.get(id) for id in own} if format.builds(step) else set()
            if made_by & found or uses[step.id] & found:
                found.add(step.id)
        if on_part:
            there = _on_part(document, found)
            found |= {
                step.id
                for step in document.steps
                if isinstance(step, (Fillet, Chamfer))
                and uses[step.id] & on_part[step.part] - there[step.part]
            }
    return found


def _on_part(
    document: EcadDocument, gone: Collection[str] = ()
) -> defaultdict[str, set[str]]:
    """The steps whose faces are on each part. Edges of what a combine brought are named
    without it, so this is what tells that a fillet there needs the combine. Empty if
    there is none."""
    found: defaultdict[str, set[str]] = defaultdict(set)
    if not any(map(format.combined, document.steps)):
        return found
    steps: defaultdict[str, set[str]] = defaultdict(set)
    for step in document.steps:
        steps[step.part or ""].add(step.id)
    for part, others in format.within(document, gone).items():
        found[part] = set[str]().union(*(steps[id] for id in others))
    return found


def plan(
    document: EcadDocument, steps: Collection[str] = (), parts: Collection[str] = ()
) -> Removal:
    """What goes when these steps and parts are taken out."""
    inside = {step.id: step for step in document.steps if step.part in parts}
    first = {id for id, step in inside.items() if format.builds(step)}
    going = needing(document, {*steps, *first})
    # What is left in those parts goes too, unless something that stays needs it.
    idle = inside.keys() - going
    freed: set[str] = set()
    for step in reversed(document.steps):
        if step.id not in going and (step.id not in idle or step.id in freed):
            freed |= format.uses(step) & idle
    asked = {*steps, *inside} - freed

    def those(ids: set[str]) -> list[str]:
        return [step.id for step in document.steps if step.id in ids]

    joints = [it.id for it in document.joints if set(it.parts) & set(parts)]
    return Removal(
        parts=[part.id for part in document.parts if part.id in parts],
        steps=those(asked),
        dependents=those(going - asked),
        freed=those(freed),
        joints=joints,
        groups=[
            it.id
            for it in document.rigid_groups or []
            if not {*parts}.isdisjoint(it.parts) and len({*it.parts} - {*parts}) < 2
        ],
        links=[it.id for it in links_of(document, joints)],
        notes=[it.id for it in document.notes or [] if it.spot.part in parts],
        back=[
            it
            for it in format.used_up(document)
            if it not in parts and it not in format.used_up(document, going)
        ],
    )


def links_of(document: EcadDocument, joints: Collection[str]) -> list[MotionLink]:
    """The Motion Links that can't be there without these joints."""
    return [it for it in document.links or [] if not {*it.joints}.isdisjoint(joints)]


def copies(
    file: EcadFile, parts: Collection[str]
) -> list[tuple[EcadDocument, Removal]]:
    """What goes from other documents when these parts do: the copies of them, and
    copies of those, with all that is in them or needs them."""
    gone = set(parts)
    before = -1
    while before != len(gone):
        before = len(gone)
        gone |= {it.part for _, it in format.inserts_in(file) if it.original in gone}
    found: list[tuple[EcadDocument, Removal]] = []
    for document in file.documents:
        there = [part.id for part in document.parts if part.id in gone - {*parts}]
        if there:
            found.append((document, plan(document, parts=there)))
    return found


def named_copies(found: Collection[tuple[EcadDocument, Removal]]) -> list[str]:
    """The copies among those, for a message."""
    return [
        f'part "{part}" in document "{document.id}"'
        for document, removal in found
        for part in removal.parts
    ]


def carry_out(
    document: EcadDocument, removal: Removal, *, with_dependents: bool
) -> None:
    """Take it all out. Without the dependents, those stay, with a problem to fix."""
    were = whereabouts(document)
    gone = {*removal.steps, *(removal.dependents if with_dependents else ())}
    for step in document.steps:
        if step.id in removal.freed and isinstance(step, (Sketch, *format.MARKERS)):
            step.part = None
    document.steps[:] = [step for step in document.steps if step.id not in gone]
    parts, joints = set(removal.parts), set(removal.joints)
    document.parts[:] = [part for part in document.parts if part.id not in parts]
    document.joints[:] = [joint for joint in document.joints if joint.id not in joints]
    if document.rigid_groups:
        groups = [it for it in document.rigid_groups if it.id not in removal.groups]
        for group in groups:
            group.parts = [id for id in group.parts if id not in parts]
        document.rigid_groups = groups or None
    if document.links:
        links = set(removal.links)
        document.links = [it for it in document.links if it.id not in links] or None
    if document.notes:
        notes = set(removal.notes)
        document.notes = [it for it in document.notes if it.id not in notes] or None
    bring_back(document, were)


def whereabouts(document: EcadDocument) -> dict[str, Placing]:
    """Where the parts are that are used up. The places in the file have to be where the
    parts are."""
    placings = {part.id: Placing.of(part.place) for part in document.parts}
    return in_wholes(document, placings)


def bring_back(document: EcadDocument, were: Mapping[str, Placing]) -> None:
    """Put the parts that aren't used up any more where they are on the whole, which can
    have moved since. `were` is from before that changed."""
    used = format.used_up(document)
    for part in document.parts:
        if part.id in were and part.id not in used:
            part.place = were[part.id].written()


def named(document: EcadDocument, removal: Removal) -> list[str]:
    """What else is affected, for a message, such as `step "hole"`."""
    joints = [it for it in document.joints if it.id in removal.joints]
    groups = [it for it in document.rigid_groups or [] if it.id in removal.groups]
    links = [it for it in document.links or [] if it.id in removal.links]
    notes = [it for it in document.notes or [] if it.id in removal.notes]
    return [
        *(f'step "{id}"' for id in removal.dependents),
        *(f'{word(joint)} "{joint.id}"' for joint in joints),
        *(f'rigid group "{group.id}"' for group in groups),
        *(f'link "{link.id}"' for link in links),
        *(f'note "{note.id}"' for note in notes),
    ]


def word(joint: Joint) -> str:
    """What to call it."""
    return "relationship" if joint.kind in format.RELATED else "joint"
