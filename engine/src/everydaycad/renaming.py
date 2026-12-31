"""Copies of a document, variables with another name, and points that went into another
one: changes that everything else in the file has to follow.

The same as `duplicateDocument`, `changeVariable` and `followPoint` in
`web/src/state/edits.ts`, which `edits.python.test.ts` checks.
"""

import re
from collections.abc import Callable, Iterable

from pydantic import BaseModel

from everydaycad import format, removing
from everydaycad.format_types import (
    Array,
    Chamfer,
    EcadDocument,
    EcadFile,
    Fillet,
    Insert,
    Joint,
    Loft,
    PointsArray,
    Step,
    Variable,
)

type Change = Callable[[str, str], str]
"""From a text and the name of the field it is in, to what it should be."""


def change_texts(value: object, change: Change, field: str = "") -> object:
    """Change the texts in this, in place where it can."""
    if isinstance(value, str):
        return change(value, field)
    if isinstance(value, BaseModel):
        for name in type(value).model_fields:
            old = getattr(value, name)
            new = change_texts(old, change, name)
            if new is not old:
                setattr(value, name, new)
    elif isinstance(value, list):
        value[:] = [change_texts(each, change, field) for each in value]
    elif isinstance(value, tuple):
        new = tuple(change_texts(each, change, field) for each in value)
        return value if new == value else new
    return value


def _follow(name: str, new: str) -> Change:
    def change(text: str, field: str) -> str:
        if field not in format.SIZES:
            return text
        return format.FORMULA_PART.sub(
            lambda part: new if part[1] == name else part[0], text
        )

    return change


def rename_variable(file: EcadFile, variable: Variable, new: str) -> None:
    """Give a variable another name, also in every formula that uses it."""
    old, variable.name = variable.name, new
    # Formulas keep the old name if it still means something: the number pi, or another
    # variable with that name, which is a problem that renaming one of them solves.
    if old != "pi" and all(each.name != old for each in file.variables):
        change_texts(file, _follow(old, new))


def uses_of(file: EcadFile, variable: str) -> list[str]:
    """What has a formula with this variable in it, for a message."""

    def is_used(thing: BaseModel) -> bool:
        return any(
            field in format.SIZES
            and any(part[1] == variable for part in format.FORMULA_PART.finditer(text))
            for _, field, text in format.strings(thing.model_dump(warnings=False))
        )

    found = [f'variable "{it.name}"' for it in file.variables if is_used(it)]
    for document in file.documents:
        found += [f'step "{step.id}"' for step in document.steps if is_used(step)]
        found += [
            f'{removing.word(it)} "{it.id}"' for it in document.joints if is_used(it)
        ]
    return found


def duplicate(
    file: EcadFile, original: EcadDocument, name: str | None = None
) -> EcadDocument:
    """Put a copy right after a document. It has ids of its own, and only refers to
    itself, also where it has copies of its own parts."""
    copied = {it.id: it.original for it in original.steps if isinstance(it, Insert)}
    copy = original.model_copy(deep=True)
    copy.name = f"{original.name} copy" if name is None else name
    copy.id = format.new_id(file, "document", copy.name)
    groups, cameras = copy.rigid_groups or [], copy.cameras or []
    parts = _new_ids(file, "part", ((it.id, it.name) for it in copy.parts))
    steps = _new_ids(file, "step", ((it.id, it.name) for it in copy.steps))
    joints = _new_ids(file, "joint", ((it.id, it.name) for it in copy.joints))
    grouped = _new_ids(file, "group", ((it.id, it.name) for it in groups))
    seen_by = _new_ids(file, "camera", ((it.id, it.name) for it in cameras))

    def steps_in(match: re.Match[str]) -> str:
        """After the step of a copy come those of its original, which can be from
        here too."""
        names = match[0][:-1].split("/")
        for index, name in enumerate(names):
            names[index] = steps.get(name, name)
            if copied.get(name) not in parts:
                break
        return f"{'/'.join(names)}/"

    def change(text: str, field: str) -> str:
        if field in {"part", "parts", "original"}:
            return parts.get(text, text)
        if field in format.STEPS:
            return steps.get(text, text)
        if field in format.GEOMETRY:
            return format.MAKER.sub(steps_in, text)
        return text

    for thing in (*copy.steps, *copy.joints, *groups):
        change_texts(thing, change)
    for things, ids in (
        *((copy.parts, parts), (copy.steps, steps)),
        *((copy.joints, joints), (groups, grouped), (cameras, seen_by)),
    ):
        for thing in things:
            thing.id = ids[thing.id]
    index = next(n for n, it in enumerate(file.documents) if it is original)
    file.documents.insert(index + 1, copy)
    return copy


def _named_after(document: EcadDocument, sketch: str, point: str) -> re.Pattern[str]:
    """Finds a point of a sketch in names: `outline/p1`, and the edge that it makes,
    such as `plate/p1`, or `vase/p1(s2)` on a loft. Copies have
    another step in front: `plate-2/plate/p1`."""
    makers, lofted = [re.escape(sketch)], list[str]()
    for step in document.steps:
        if isinstance(step, Loft):
            for section in format.outlines_of(step):
                if section.sketch == sketch:
                    lofted.append(rf"{step.id}/{point}(?=\({section.id}[-)])")
        elif isinstance(step, format.FROM_SKETCH) and step.sketch == sketch:
            makers.append(re.escape(step.id))
    names = [rf"(?:{'|'.join(makers)})/{point}(?![a-z0-9-])", *lofted]
    return re.compile(rf"(?<![a-z0-9-])(?:{'|'.join(names)})")


def uses_point(file: EcadFile, document: EcadDocument, sketch: str, point: str) -> bool:
    """Whether something outside of a sketch goes by one of its points."""
    name = _named_after(document, sketch, point)
    return any(
        (field in format.GEOMETRY and name.search(text))
        for each in file.documents
        for _, field, text in format.strings(each.model_dump(warnings=False))
    ) or any(
        point in format.loft_mentions(step, sketch)
        if isinstance(step, Loft)
        else _starts_at(step, sketch, point)
        for step in document.steps
    )


def _starts_at(step: object, sketch: str, point: str) -> bool:
    return (
        isinstance(step, Array)
        and isinstance(step.shape, PointsArray)
        and (step.shape.sketch, step.shape.first) == (sketch, point)
    )


def follow_point(
    file: EcadFile, document: EcadDocument, sketch: str, gone: str, kept: str
) -> None:
    """Let everything that goes by one point of a sketch go by another, as the two are
    one now."""
    name = _named_after(document, sketch, gone)
    homes = format.homes_of(file)
    for each in file.documents:
        steps = format.all_steps(each, homes)
        for thing in (*each.steps, *each.joints):
            has_it = _follow_in(thing, name, gone, kept, steps)
            if has_it and isinstance(thing, Fillet | Chamfer):
                _once(thing)
    for step in document.steps:
        if _starts_at(step, sketch, gone):
            assert isinstance(step, Array)
            assert isinstance(step.shape, PointsArray)
            step.shape.first = kept
        elif isinstance(step, Loft):
            ours = {it.id for it in format.outlines_of(step) if it.sketch == sketch}
            for match in step.matches or []:
                for place in match.places:
                    if place.section in ours and place.item == gone:
                        place.item = kept


def _follow_in(
    thing: Step | Joint, name: re.Pattern[str], gone: str, kept: str, steps: list[str]
) -> bool:
    """Says whether anything in it had that name."""
    found: list[str] = []

    def change(text: str, field: str) -> str:
        if field not in format.GEOMETRY or not name.search(text):
            return text
        found.append(text)
        now = name.sub(lambda it: f"{it[0].removesuffix(gone)}{kept}", text)
        return format.in_order(now, steps)

    change_texts(thing, change)
    return bool(found)


def _once(blend: Fillet | Chamfer) -> None:
    """Without an edge that is in it twice. The first one says the size."""
    seen: set[str] = set()
    for group in blend.groups:
        group.edges = [it for it in group.edges if not (it in seen or seen.add(it))]
    if not all(group.edges for group in blend.groups):
        # A list of its own kind, for the type checker.
        if isinstance(blend, Fillet):
            blend.groups = [group for group in blend.groups if group.edges]
        else:
            blend.groups = [group for group in blend.groups if group.edges]


def _new_ids(
    file: EcadFile, kind: format.Kind, things: Iterable[tuple[str, str]]
) -> dict[str, str]:
    """From each old id to a new one."""
    ids: dict[str, str] = {}
    next_id = format.new_ids(file, kind)
    for id, name in things:
        ids[id] = next_id(name)
    return ids
