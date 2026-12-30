"""Copies of a document, and variables with another name: changes that everything else
in the file has to follow.

The same as `duplicateDocument` and `changeVariable` in `web/src/state/edits.ts`, which
`edits.python.test.ts` checks.
"""

import re
from collections.abc import Callable, Iterable

from pydantic import BaseModel

from everydaycad import format, removing
from everydaycad.format_types import EcadDocument, EcadFile, Insert, Variable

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


def _new_ids(
    file: EcadFile, kind: format.Kind, things: Iterable[tuple[str, str]]
) -> dict[str, str]:
    """From each old id to a new one."""
    ids: dict[str, str] = {}
    next_id = format.new_ids(file, kind)
    for id, name in things:
        ids[id] = next_id(name)
    return ids
