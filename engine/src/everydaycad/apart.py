"""Tells new things apart that both sides gave the same id, such as two new holes.

The one of "ours" gets a new id, and whatever uses it follows. Not the other way round:
"theirs" is in the file already, so others may know it by its id.
"""

import re
from collections.abc import Callable, Iterator, Mapping, Sequence, Set
from itertools import count

from pydantic import BaseModel

from everydaycad import format
from everydaycad import format_types as ft
from everydaycad.copying import free_name

type Path = tuple[str, ...]
type Renames = dict[Path, str]
"""New ids, by paths such as ("documents", "lid", "steps", "hole"). Those of points and
lines go on with the likes of "points", "p1"."""
type Item = ft.Part | ft.Step | ft.Joint | ft.RigidGroup | ft.Camera
type InSketch = ft.Point | ft.Shape | ft.Constraint | ft.Dimension

NUMBER = re.compile(r"-[0-9]+$")
# In a face or edge name: base/l2 is the side that line l2 made.
ITEM_NAME = re.compile(r"(?<![a-z0-9/-])([a-z0-9-]+)/([a-z]+[0-9]+)(?![a-z0-9])")
# In a sketch, these fields hold the ids of points and lines. A size can look like one.
DRAWN_ON = {"start", "end", "center", "corner", "items", "about"}
# With the same of these, two steps do the same job, and one of them is a choice.
JOB = {
    *("part", "parts", "original", "sketch", "around", "edges"),
    *("repeats", "array", "first"),
    *("faces", "open", "across"),
}


def set_apart(
    bases: Sequence[ft.EcadFile], ours: ft.EcadFile, theirs: ft.EcadFile
) -> tuple[ft.EcadFile, Renames]:
    """Our file with new ids where they are needed, and which those are."""
    apart: set[str] = set()
    while True:
        renames = _renames(bases, ours, theirs, apart)
        parts = {path[3] for path in renames if len(path) == 4 and path[2] == "parts"}
        if parts <= apart:
            break
        # Copies of two parts that aren't the same aren't the same either.
        apart |= parts
    if renames:
        ours = ours.model_copy(deep=True)
        rename(ours, renames)
    return ours, renames


def _renames(
    bases: Sequence[ft.EcadFile],
    ours: ft.EcadFile,
    theirs: ft.EcadFile,
    apart: Set[str],
) -> Renames:
    """`apart` are the parts of ours that are known to get another id."""
    old = [{document.id: document for document in file.documents} for file in bases]
    other = {document.id: document for document in theirs.documents}
    taken = {id for file in (*bases, ours, theirs) for id in _ids(file)}
    homes: dict[tuple[str, str], str] = {
        (kind, item.id): document.id
        for document in theirs.documents
        for kind, item in _items(document)
    }
    renames: Renames = {
        ("materials", id): _free(id, taken) for id in _other_looks(bases, ours, theirs)
    }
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
            drawn = _drawn_apart(before, document, other[id])
            renames |= {("documents", id, *path): new for path, new in drawn.items()}
            moved = {(path[1], path[-1]) for path in drawn}
            found = _different(known, document, other[id], moved, apart)
        # An id is only there once in the whole file, whatever document it is in.
        for path in new:
            home = homes.get(path)
            if path in found or (home and (is_apart or home != id)):
                renames["documents", id, *path] = _free(path[-1], taken)
    return renames


def _other_looks(
    bases: Sequence[ft.EcadFile], ours: ft.EcadFile, theirs: ft.EcadFile
) -> Iterator[str]:
    """The new materials of ours that share an id with another one of theirs."""
    old = {it.id for file in bases for it in file.materials or []}
    other = {it.id: it for it in theirs.materials or []}
    for it in ours.materials or []:
        if it.id not in old and it != other.get(it.id, it):
            yield it.id


def rename(file: ft.EcadFile, renames: Mapping[Path, str]) -> None:
    """Give things in a file other ids, everywhere they are used."""
    looks = {path[1]: new for path, new in renames.items() if path[0] == "materials"}
    if looks:
        for own in file.materials or []:
            own.id = looks.get(own.id, own.id)
        for part in (it for home in file.documents for it in home.parts):
            if part.material is not None:
                part.material = looks.get(part.material, part.material)
    ordered = _rename_on_copies(file, renames)
    for document, steps_there in zip(file.documents, ordered, strict=True):
        here = ("documents", document.id)
        parts, steps = (
            {
                path[-1]: new
                for path, new in renames.items()
                if path[:-1] == (*here, kind)
            }
            for kind in ("parts", "steps")
        )
        _rename_drawn(
            document,
            {path[2:]: new for path, new in renames.items() if len(path) == 6},
            steps_there,
        )
        other_name = _renamer(parts, steps)
        for kind, item in _items(document):
            if steps or parts:
                change_texts(item, other_name)
            item.id = renames.get((*here, kind, item.id), item.id)
        document.id = renames.get(here, document.id)


def _rename_on_copies(
    file: ft.EcadFile, renames: Mapping[Path, str]
) -> list[list[str]]:
    """Let copies of parts follow what gets another id in the document of the original.
    The steps of the copy's own document are still called what they were after this.

    Gives back all steps of each document, in order and as they are called now."""
    inserts = format.inserts_in(file)
    if not inserts:
        return [[step.id for step in document.steps] for document in file.documents]
    homes = format.homes_of(file)
    copies = {(home.id, step.id): step.original for home, step in inserts}
    by_id = {home.id: {it.id: it for it in home.steps} for home in file.documents}
    drawn = {
        ("documents", *path[1:4], path[5]): new
        for path, new in renames.items()
        if len(path) == 6 and path[4] != "drawings"
    }

    def renamed(home: ft.EcadDocument, name: re.Match[str]) -> str:
        first, *others = name[1][:-1].split("/")
        said, step = [first], first
        for other in others:
            original = homes.get(copies.get((home.id, step), ""))
            if original is None:
                return name[0]
            home, step = original, other
            said.append(renames.get(("documents", home.id, "steps", step), step))
        if not others:  # It is about something of this document itself.
            return name[0]
        sketch = format.sketch_named(by_id[home.id].get(step), name)
        item = drawn.get(("documents", home.id, "steps", sketch, name[2]), name[2])
        return f"{'/'.join(said)}/{item}"

    ordered = [
        [
            format.NAMED.sub(lambda found, at=home: renamed(at, found), f"{step}/")[:-1]
            for step in format.all_steps(home, homes)
        ]
        for home in file.documents
    ]

    def change(home: ft.EcadDocument, steps: list[str]) -> Callable[[str, str], str]:
        def other_name(key: str, text: str) -> str:
            if key not in format.GEOMETRY or not format.is_on_copy(text):
                return text
            now = format.NAMED.sub(lambda found: renamed(home, found), text)
            return format.in_order(now, steps)

        return other_name

    changes = [
        (item, change(document, steps))
        for document, steps in zip(file.documents, ordered, strict=True)
        if any(home is document for home, _ in inserts)
        for _, item in _items(document)
    ]
    for item, other_name in changes:
        change_texts(item, other_name)
    for _, step in inserts:
        if home := homes.get(step.original):
            path = ("documents", home.id, "parts", step.original)
            step.original = renames.get(path, step.original)
    return ordered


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
    said: list[str] = []
    imported: list[str] = []
    drawn: dict[str, list[tuple[str, str]]] = {}
    for path, new in renames.items():
        if len(path) < 6:
            said.append(
                f'Someone else added "{path[-1]}" to {path[-2]} too. Both are in it, '
                f'and yours has the id "{new}" now.'
            )
        elif path[4] == "drawings":
            imported.append(
                f'Someone else imported "{path[-1]}" into sketch "{path[3]}" too. Both '
                f'are in it, and yours is called "{new}" now.'
            )
        else:
            drawn.setdefault(path[3], []).append((path[-1], new))
    for sketch, ids in drawn.items():
        changed = ", ".join(f"{old} is {new}" for old, new in ids)
        said.append(
            f'Someone else drew in sketch "{sketch}" too, with the same ids. Both are '
            f"in it, and yours changed: {changed}."
        )
    return said + imported


# Inside a sketch


def _in_sketch(sketch: ft.Sketch) -> Iterator[tuple[str, InSketch]]:
    yield from (("points", point) for point in sketch.points)
    yield from (("shapes", shape) for shape in sketch.shapes)
    yield from (("constraints", rule) for rule in sketch.constraints)
    yield from (("dimensions", size) for size in sketch.dimensions)


def _sketches(document: ft.EcadDocument) -> dict[str, ft.Sketch]:
    return {step.id: step for step in document.steps if isinstance(step, ft.Sketch)}


def _drawn_apart(
    before: Sequence[ft.EcadDocument], ours: ft.EcadDocument, theirs: ft.EcadDocument
) -> dict[Path, str]:
    """New ids for what we drew in a sketch where they drew something else."""
    old = [_sketches(document) for document in before]
    others = _sketches(theirs)
    renames: dict[Path, str] = {}
    for id, sketch in _sketches(ours).items():
        known = {
            (kind, item.id)
            for sketches in old
            if id in sketches
            for kind, item in _in_sketch(sketches[id])
        }
        if id not in others or not any(id in sketches for sketches in old):
            continue
        mine, other = (
            {
                (kind, item.id): item
                for kind, item in _in_sketch(each)
                if (kind, item.id) not in known
            }
            for each in (sketch, others[id])
        )
        shared = mine.keys() & other.keys()
        found = {path for path in shared if _drawn(mine[path]) != _drawn(other[path])}
        size = -1
        while size != len(found):  # A line between points that differ isn't the same.
            size = len(found)
            moved = {name for _, name in found}
            found |= {path for path in shared if moved & _drawn_on(mine[path])}
            if size == len(found):
                found |= _met_by_chance(sketch, others[id], shared, found)
        for old_name, new in _other_drawings(
            [sketches[id] for sketches in old if id in sketches],
            sketch,
            others[id],
            shared - found,
        ).items():
            renames["steps", id, "drawings", old_name] = new
        if not found:
            continue
        taken = {
            name
            for document in (*before, ours, theirs)
            for item in document.steps
            for _, key, text in format.strings(item.model_dump(mode="json"))
            if key not in {"name", "description", "drawing"}
            for name in format.ITEM_IN_NAME.findall(text)
        }
        for path in mine:
            if path in found:
                stem = path[-1].rstrip("0123456789")
                new = next(n for i in count(1) if (n := f"{stem}{i}") not in taken)
                taken.add(new)
                renames["steps", id, *path] = new
    return renames


def _other_drawings(
    before: Sequence[ft.Sketch],
    ours: ft.Sketch,
    theirs: ft.Sketch,
    same: set[tuple[str, str]],
) -> dict[str, str]:
    """New names for the drawings we imported, where they imported another one with the
    same name. As one drawing, neither could be moved without the other."""
    known, mine, other = (
        {shape.drawing for sketch in sketches for shape in sketch.shapes} - {None}
        for sketches in (before, [ours], [theirs])
    )
    drawn = {
        shape.id: shape.drawing
        for shape in theirs.shapes
        if ("shapes", shape.id) in same
    }
    taken = {*known, *mine, *other}
    found: dict[str, str] = {}
    for name in sorted(it for it in (mine & other) - known if it):
        shapes = [shape for shape in ours.shapes if shape.drawing == name]
        if any(drawn.get(shape.id) == name for shape in shapes):
            continue  # Both imported the same thing.
        found[name] = free_name(taken, name)
        taken.add(found[name])
    return found


def _met_by_chance(
    ours: ft.Sketch,
    theirs: ft.Sketch,
    shared: set[tuple[str, str]],
    found: set[tuple[str, str]],
) -> set[tuple[str, str]]:
    """New points in one place that each side uses for something else.

    As one point they would tie the two drawings together, and then neither could be
    taken back without the other. If the same line is on it too, it is one drawing.
    `found` is what isn't the same, though it can look like it.
    """
    mine, other = (
        {(kind, item.id): item for kind, item in _in_sketch(sketch)}
        for sketch in (ours, theirs)
    )
    same = {
        name
        for path in mine.keys() & other.keys() - found
        if _drawn(mine[path]) == _drawn(other[path])
        for name in _drawn_on(mine[path])
    }
    used = {
        name for item in (*mine.values(), *other.values()) for name in _drawn_on(item)
    }
    return {path for path in shared if path[0] == "points" and path[1] in used - same}


def _drawn(item: InSketch) -> dict[str, object]:
    """What makes it the same thing. One line has one name, and one size."""
    aside = {"id", "name", "construction", "drawing", "value"}
    return item.model_dump(exclude=aside)


def _drawn_on(item: InSketch) -> set[str]:
    texts = format.strings(item.model_dump(mode="json"))
    return {text for _, key, text in texts if key in DRAWN_ON}


def _rename_drawn(
    document: ft.EcadDocument, renames: Mapping[Path, str], steps: Sequence[str]
) -> None:
    ids: dict[str, dict[str, str]] = {}
    drawings: dict[str, dict[str, str]] = {}
    for (_, sketch, kind, item), new in renames.items():
        # What a drawing is called can look like an id.
        there = drawings if kind == "drawings" else ids
        there.setdefault(sketch, {})[item] = new
    for id, sketch in _sketches(document).items():
        names = drawings.get(id, {})
        for shape in sketch.shapes:
            if shape.drawing in names:
                shape.drawing = names[shape.drawing]
    if not ids:
        return
    by_id = {step.id: step for step in document.steps}

    def in_name(found: re.Match[str]) -> str:
        there = ids.get(format.sketch_named(by_id.get(found[1]), found), {})
        return f"{found[1]}/{there.get(found[2], found[2])}"

    for _, thing in _items(document):
        own = ids.get(thing.sketch, {}) if isinstance(thing, format.FROM_SKETCH) else {}
        if isinstance(thing, ft.Loft):
            _change_loft(thing, ids)

        def other_name(key: str, text: str, own: Mapping[str, str] = own) -> str:
            if key == "around":
                plain = text.lstrip("-")
                return text[: -len(plain)] + own.get(plain, plain)
            if key not in format.GEOMETRY:
                return text
            return format.in_order(ITEM_NAME.sub(in_name, text), steps)

        change_texts(thing, other_name)
        if isinstance(thing, ft.Sketch) and (here := ids.get(thing.id)):
            for _, item in _in_sketch(thing):
                item.id = here.get(item.id, item.id)
                change_texts(
                    item,
                    lambda key, text, here=here: (
                        here.get(text, text) if key in DRAWN_ON else text
                    ),
                )


def _change_loft(loft: ft.Loft, ids: Mapping[str, Mapping[str, str]]) -> None:
    """New ids for the lines and points in the areas and matches of a loft. `ids` are
    those of each sketch."""
    drawn = {it.id: ids.get(it.sketch, {}) for it in format.outlines_of(loft)}
    for section in format.outlines_of(loft):
        for area in section.areas or []:
            area.around = [
                name[: -len(plain)] + drawn[section.id].get(plain, plain)
                for name in area.around
                for plain in [name.lstrip("-")]
            ]
    for match in loft.matches or []:
        for place in match.places:
            place.item = drawn.get(place.section, {}).get(place.item, place.item)


def _items(document: ft.EcadDocument) -> Iterator[tuple[str, Item]]:
    yield from (("parts", part) for part in document.parts)
    yield from (("steps", step) for step in document.steps)
    yield from (("joints", joint) for joint in document.joints)
    yield from (("rigid_groups", group) for group in document.rigid_groups or [])
    yield from (("cameras", camera) for camera in document.cameras or [])


def _ids(file: ft.EcadFile) -> Iterator[str]:
    yield from (own.id for own in file.materials or [])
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
    known: set[tuple[str, str]],
    ours: ft.EcadDocument,
    theirs: ft.EcadDocument,
    moved: set[tuple[str, str]],
    apart: Set[str],
) -> set[Path]:
    """What both added under one id, though it isn't the same thing.

    `moved` is what got another id inside sketches, and `apart` the parts of any
    document that got one.
    """
    steps = {step.id: step for step in ours.steps}
    mine, others = (
        {
            (kind, item.id): item
            for kind, item in _items(document)
            if (kind, item.id) not in known
        }
        for document in (ours, theirs)
    )
    shared = mine.keys() & others.keys()
    found: set[Path] = {
        path
        for step in ours.steps
        if isinstance(step, ft.Insert) and step.original in apart
        for path in (("steps", step.id), ("parts", step.part))
        if path in shared
    }
    for path in shared:
        kind, id = path
        if kind == "parts":
            is_same = mine[path] == others[path] and _steps(ours, id) == _steps(
                theirs, id
            )
        elif isinstance(mine[path], (ft.Sketch, ft.Camera, *format.MARKERS)):
            is_same = mine[path] == others[path]
        else:
            is_same = _job(mine[path]) == _job(others[path])
        if not is_same or moved & set(_drawn_used(mine[path], steps)):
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


def _drawn_used(item: Item, steps: Mapping[str, ft.Step]) -> Iterator[tuple[str, str]]:
    """The points and lines that a step uses, with their sketches. `steps` are all of
    its document, by id."""
    if isinstance(item, ft.Loft):
        for sketch in format.sketches_of(item):
            yield from ((sketch, name) for name in format.loft_mentions(item, sketch))
    for _, key, text in format.strings(item.model_dump(mode="json")):
        if key == "around" and isinstance(item, format.FROM_SKETCH):
            yield item.sketch, text.lstrip("-")
        elif key in format.GEOMETRY:
            for found in ITEM_NAME.finditer(text):
                yield format.sketch_named(steps.get(found[1]), found), found[2]


def change_texts(model: BaseModel, change: Callable[[str, str], str]) -> None:
    """Change the texts in some data, in place."""

    def changed(name: str, value: object) -> object:
        if isinstance(value, str):
            return change(name, value)
        if isinstance(value, BaseModel):
            change_texts(value, change)
        elif isinstance(value, list):
            value[:] = [changed(name, item) for item in value]
        elif isinstance(value, tuple):  # What always comes in twos, such as `parts`.
            return tuple(changed(name, item) for item in value)
        return value

    for name in type(model).model_fields:
        value = getattr(model, name)
        if (new := changed(name, value)) != value:
            setattr(model, name, new)
