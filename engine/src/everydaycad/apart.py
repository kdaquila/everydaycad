"""Tells new things apart that both sides gave the same id, such as two new holes.

The one of "ours" gets a new id, and whatever uses it follows. Not the other way round:
"theirs" is in the file already, so others may know it by its id.
"""

import re
from collections.abc import Callable, Iterator, Mapping, Sequence
from itertools import count

from pydantic import BaseModel

from everydaycad import format
from everydaycad import format_types as ft

type Path = tuple[str, ...]
type Renames = dict[Path, str]
"""New ids, by paths such as ("documents", "lid", "steps", "hole")."""
type Item = ft.Part | ft.Step | ft.Joint

NUMBER = re.compile(r"-[0-9]+$")
# With the same of these, two steps do the same job, and one of them is a choice.
JOB = {"part", "parts", "sketch", "around", "edges"}


def set_apart(
    bases: Sequence[ft.EcadFile], ours: ft.EcadFile, theirs: ft.EcadFile
) -> tuple[ft.EcadFile, Renames]:
    """Our file with new ids where they are needed, and which those are."""
    old = [{document.id: document for document in file.documents} for file in bases]
    other = {document.id: document for document in theirs.documents}
    taken = {id for file in (*bases, ours, theirs) for id in _ids(file)}
    homes: dict[tuple[str, str], str] = {
        (kind, item.id): document.id
        for document in theirs.documents
        for kind, item in _items(document)
    }
    renames: Renames = {}
    for document in ours.documents:
        id = document.id
        before = [documents[id] for documents in old if id in documents]
        known = {(kind, item.id) for d in before for kind, item in _items(d)}
        new = [
            (kind, item.id)
            for kind, item in _items(document)
            if (kind, item.id) not in known
        ]
        found: set[Path] = set()
        is_apart = id in other and not before and document != other[id]
        if is_apart:
            renames["documents", id] = _free(id, taken)
        elif id in other:
            found = _different(known, document, other[id])
        # An id is only there once in the whole file, whatever document it is in.
        for path in new:
            home = homes.get(path)
            if path in found or (home and (is_apart or home != id)):
                renames["documents", id, *path] = _free(path[-1], taken)
    if renames:
        ours = ours.model_copy(deep=True)
        rename(ours, renames)
    return ours, renames


def rename(file: ft.EcadFile, renames: Mapping[Path, str]) -> None:
    """Give things in a file other ids, everywhere they are used."""
    for document in file.documents:
        here = ("documents", document.id)
        parts, steps = (
            {
                path[-1]: new
                for path, new in renames.items()
                if path[:-1] == (*here, kind)
            }
            for kind in ("parts", "steps")
        )
        other_name = _renamer(parts, steps)
        for kind, item in _items(document):
            if steps or parts:
                _replace(item, other_name)
            item.id = renames.get((*here, kind, item.id), item.id)
        document.id = renames.get(here, document.id)


def _renamer(
    parts: Mapping[str, str], steps: Mapping[str, str]
) -> Callable[[str, str], str]:
    def other_name(key: str, text: str) -> str:
        if key in {"part", "parts"}:
            return parts.get(text, text)
        if key == "sketch":
            return steps.get(text, text)
        if key in format.GEOMETRY:
            return format.STEP_IN_NAME.sub(
                lambda found: f"{steps.get(found[1], found[1])}/", text
            )
        return text

    return other_name


def in_words(renames: Renames) -> list[str]:
    return [
        f'Someone else added "{path[-1]}" to {path[-2]} too. Both are in it, and '
        f'yours has the id "{new}" now.'
        for path, new in renames.items()
    ]


def _items(document: ft.EcadDocument) -> Iterator[tuple[str, Item]]:
    yield from (("parts", part) for part in document.parts)
    yield from (("steps", step) for step in document.steps)
    yield from (("joints", joint) for joint in document.joints)


def _ids(file: ft.EcadFile) -> Iterator[str]:
    for document in file.documents:
        yield document.id
        for _, item in _items(document):
            yield item.id
            # Something can still mention a step that was deleted.
            yield from (id for _, id in _uses(item))


def _free(id: str, taken: set[str]) -> str:
    stem = NUMBER.sub("", id)
    new = next(new for n in count(2) if (new := f"{stem}-{n}") not in taken)
    taken.add(new)
    return new


def _different(
    known: set[tuple[str, str]], ours: ft.EcadDocument, theirs: ft.EcadDocument
) -> set[Path]:
    """What both added under one id, though it isn't the same thing."""
    mine, others = (
        {
            (kind, item.id): item
            for kind, item in _items(document)
            if (kind, item.id) not in known
        }
        for document in (ours, theirs)
    )
    shared = mine.keys() & others.keys()
    found: set[Path] = set()
    for path in shared:
        kind, id = path
        if kind == "parts":
            is_same = mine[path] == others[path] and _steps(ours, id) == _steps(
                theirs, id
            )
        elif isinstance(mine[path], ft.Sketch):
            is_same = mine[path] == others[path]
        else:
            is_same = _job(mine[path]) == _job(others[path])
        if not is_same:
            found.add(path)
    while True:  # What looks the same, but uses something that isn't, isn't either.
        more = {
            path
            for path in shared - found
            if any(use in found for use in _uses(mine[path]))
        }
        if not more:
            return found
        found |= more


def _steps(document: ft.EcadDocument, part: str) -> list[ft.Step]:
    return [step for step in document.steps if step.part == part]


def _job(item: Item) -> tuple[object, ...]:
    texts = format.strings(item.model_dump(mode="json"))
    return getattr(item, "kind", ""), sorted(
        (key, text) for _, key, text in texts if key in JOB
    )


def _uses(item: Item) -> Iterator[Path]:
    for _, key, text in format.strings(item.model_dump(mode="json")):
        if key in {"part", "parts"}:
            yield "parts", text
        yield from (("steps", step) for step in format.steps_used(key, text))


def _replace(model: BaseModel, change: Callable[[str, str], str]) -> None:
    """Change the texts in some data, in place."""
    for name in type(model).model_fields:
        value = getattr(model, name)
        if isinstance(value, str):
            if (new := change(name, value)) != value:
                setattr(model, name, new)
        elif isinstance(value, BaseModel):
            _replace(value, change)
        elif isinstance(value, list):
            for index, item in enumerate(value):
                if isinstance(item, str):
                    value[index] = change(name, item)
                elif isinstance(item, BaseModel):
                    _replace(item, change)
