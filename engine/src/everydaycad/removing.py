"""What goes when steps or parts are taken out of a document, and what needs them.

`web/src/state/removing.ts` works it out in the same way, for the list in the app.
Keep this free of the CAD libraries.
"""

from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass

from everydaycad import format
from everydaycad.belonging import belonging_in
from everydaycad.brought import leaning_on, let_names_follow
from everydaycad.format_types import (
    Array,
    Combine,
    EcadDocument,
    EcadFile,
    Insert,
    Joint,
    Mirror,
    Sketch,
    Step,
)
from everydaycad.placing import Placing, in_wholes
from everydaycad.repeating import Repeating, place_parts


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
    back: list[str]
    """The parts that a combine had used up, and that are parts of their own again if
    all of this goes."""


def needing(
    document: EcadDocument, gone: Iterable[str], parts: Collection[str] = ()
) -> set[str]:
    """These steps, and every step that can't be there without them: those that use what
    one of them made, and those that change a part that nothing makes any more. An array
    can do without some of what it repeats, but not without all of it. `parts` are those
    that go."""
    found = set(gone)
    makes = {
        step.part: step.id
        for step in reversed(document.steps)
        if format.makes_part(step)
    }
    uses = {step.id: _uses(step) for step in document.steps}
    combines = [it for it in document.steps if isinstance(it, Combine)]
    leaning = {step.id: leaning_on(document, step) for step in combines}
    before = -1
    while before != len(found):  # Once is enough if they are in a working order.
        before = len(found)
        for step in document.steps:
            own = [step.part or "", *format.combined(step)]
            made_by = {makes.get(id) for id in own} if format.builds(step) else set()
            if (
                made_by & found
                or uses[step.id] & found
                or (isinstance(step, (Array, Mirror)) and _is_empty(step, found, parts))
            ):
                found.add(step.id)
        for id, others in leaning.items():
            if id in found:
                found |= others
    return found


def _uses(step: Step) -> set[str]:
    repeated = step.repeats or [] if isinstance(step, (Array, Mirror)) else []
    return format.uses(step) - {*repeated}


def _is_empty(array: Repeating, gone: Collection[str], parts: Collection[str]) -> bool:
    """Whether nothing is left that it repeats. A mirror of a whole part has all of it,
    and goes along with that."""
    if isinstance(array, Mirror):
        return array.repeats is not None and all(it in gone for it in array.repeats)
    return all(it in gone for it in array.repeats or ()) and all(
        it in parts for it in array.parts or ()
    )


def _with_copies(
    document: EcadDocument, steps: Collection[str], parts: Collection[str]
) -> set[str]:
    """These parts, and the copies of whole parts that go because an array does, or
    because another part of the same copy does."""
    found = {*parts}
    copies = [it for it in document.steps if isinstance(it, Insert) and it.array]
    before = -1
    while copies and before != len(found):
        before = len(found)
        first = {it.id for it in document.steps if it.part in found}
        going = needing(document, {*steps, *first}, found)
        left_out = {
            (it.array, it.number)
            for it in copies
            if it.part in found and it.original not in found
        }
        found |= {
            it.part
            for it in copies
            if it.array in going or (it.array, it.number) in left_out
        }
    return found


def plan(
    document: EcadDocument, steps: Collection[str] = (), parts: Collection[str] = ()
) -> Removal:
    """What goes when these steps and parts are taken out. To take out a copy that an
    array makes is to skip it, so all parts of that copy go."""
    parts = _with_copies(document, steps, parts)
    belonging = belonging_in(document)
    inside = {
        step.id: step
        for step in document.steps
        if (step.part or belonging.get(step.id)) in parts
    }
    first = {id for id, step in inside.items() if format.builds(step)}
    going = needing(document, {*steps, *first}, parts)
    # What is left in those parts goes too, unless something that stays needs it.
    idle = inside.keys() - going
    freed: set[str] = set()
    for step in reversed(document.steps):
        if step.id not in going and (step.id not in idle or step.id in freed):
            freed |= format.uses(step) & idle
    asked = {*steps, *inside} - freed

    def those(ids: set[str]) -> list[str]:
        return [step.id for step in document.steps if step.id in ids]

    return Removal(
        parts=[part.id for part in document.parts if part.id in parts],
        steps=those(asked),
        dependents=those(going - asked),
        freed=those(freed),
        joints=[it.id for it in document.joints if set(it.parts) & set(parts)],
        groups=[
            it.id
            for it in document.rigid_groups or []
            if not {*parts}.isdisjoint(it.parts) and len({*it.parts} - {*parts}) < 2
        ],
        back=[
            it
            for it in format.used_up(document)
            if it not in parts and it not in format.used_up(document, going)
        ],
    )


def copies(
    file: EcadFile,
    parts: Collection[str],
    home: EcadDocument | None = None,
    steps: Collection[str] = (),
) -> list[tuple[EcadDocument, Removal]]:
    """What goes along when these parts do: the copies of them, and copies of those,
    with all that is in them or needs them. For their own document `home`, that is what
    goes on top of what `plan` says for these steps and parts."""
    gone = set(parts)
    before = -1
    while before != len(gone):
        before = len(gone)
        gone |= {it.part for _, it in format.inserts_in(file) if it.original in gone}
    found: list[tuple[EcadDocument, Removal]] = []
    for document in file.documents:
        there = [part.id for part in document.parts if part.id in gone - {*parts}]
        if there and document is home:
            found.append((document, _more(document, steps, parts, there)))
        elif there:
            found.append((document, plan(document, parts=there)))
    return found


def _more(
    document: EcadDocument,
    steps: Collection[str],
    parts: Collection[str],
    copied: Collection[str],
) -> Removal:
    """What else goes when these copies in the same document go too. A sketch that only
    they still needed isn't freed then, and goes as well."""
    first, both = plan(document, steps, parts), plan(document, steps, {*parts, *copied})
    gone = {*first.steps, *first.dependents}
    return Removal(
        parts=[it for it in both.parts if it not in first.parts],
        steps=[it for it in both.steps if it not in gone],
        dependents=[it for it in both.dependents if it not in gone],
        freed=[it for it in both.freed if it not in first.freed],
        joints=[it for it in both.joints if it not in first.joints],
        groups=[it for it in both.groups if it not in first.groups],
        back=[it for it in both.back if it not in first.back],
    )


def named_copies(
    found: Collection[tuple[EcadDocument, Removal]], home: EcadDocument | None = None
) -> list[str]:
    """The copies among those, for a message about something in `home`."""
    return [
        f'part "{part}"' + ("" if document is home else f' in document "{document.id}"')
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
    for step in document.steps:
        if step.id in gone and isinstance(step, Combine):
            let_names_follow(document, step, None)
    _leave_out(document, gone, removal.parts)
    document.steps[:] = [step for step in document.steps if step.id not in gone]
    parts, joints = set(removal.parts), set(removal.joints)
    document.parts[:] = [part for part in document.parts if part.id not in parts]
    document.joints[:] = [joint for joint in document.joints if joint.id not in joints]
    if document.rigid_groups:
        groups = [it for it in document.rigid_groups if it.id not in removal.groups]
        for group in groups:
            group.parts = [id for id in group.parts if id not in parts]
        document.rigid_groups = groups or None
    bring_back(document, were)


def _leave_out(
    document: EcadDocument, gone: Collection[str], parts: Collection[str]
) -> None:
    """Let the arrays that stay do without what goes. A copy that goes is skipped,
    unless it goes because its original does, which can be gone already."""
    stay = {part.id for part in document.parts} - {*parts}
    for array in document.steps:
        if isinstance(array, Mirror) and array.repeats and array.id not in gone:
            array.repeats = [it for it in array.repeats if it not in gone]
        if not isinstance(array, Array) or array.id in gone:
            continue
        if not _is_empty(array, gone, parts):
            array.repeats = [it for it in array.repeats or () if it not in gone] or None
            array.parts = [it for it in array.parts or () if it not in parts] or None
        skipped = {
            it.number
            for it in document.steps
            if isinstance(it, Insert)
            and it.id in gone
            and it.array == array.id
            and it.number is not None
            and it.original in stay
        }
        if skipped:
            array.skip = in_order({*(array.skip or ()), *skipped})


def in_order(copies: Iterable[int | str]) -> list[int | str]:
    """Numbers of copies from low to high, and those at points by their ids."""
    copies = [*copies]
    numbers = sorted(it for it in copies if isinstance(it, int))
    return [*numbers, *sorted(it for it in copies if isinstance(it, str))]


def whereabouts(document: EcadDocument) -> dict[str, Placing]:
    """Where the parts are that are used up. The places in the file have to be where the
    parts are."""
    placings = {part.id: Placing.of(part.place) for part in document.parts}
    return in_wholes(document, placings)


def bring_back(document: EcadDocument, were: Mapping[str, Placing]) -> None:
    """Put the parts that aren't used up any more where they are on the whole, which can
    have moved since. `were` is from before that changed."""
    used = format.used_up(document)
    place_parts(document, {id: it for id, it in were.items() if id not in used})


def named(document: EcadDocument, removal: Removal) -> list[str]:
    """What else is affected, for a message, such as `step "hole"`."""
    joints = [it for it in document.joints if it.id in removal.joints]
    groups = [it for it in document.rigid_groups or [] if it.id in removal.groups]
    return [
        *(f'step "{id}"' for id in removal.dependents),
        *(f'{word(joint)} "{joint.id}"' for joint in joints),
        *(f'rigid group "{group.id}"' for group in groups),
    ]


def word(joint: Joint) -> str:
    """What to call it."""
    return "relationship" if joint.kind in format.RELATED else "joint"
