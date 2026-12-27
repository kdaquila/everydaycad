"""Reads, checks, upgrades and writes `.ecad.json` files.

Keep this free of the CAD libraries. They take seconds to load, and other projects
may want only the format. The types in `format_types.py` are generated from
`schema/ecad.schema.json`.
"""

import hashlib
import json
import os
import re
import sys
import unicodedata
from collections import Counter
from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass
from itertools import count, pairwise
from pathlib import Path
from typing import Any, Literal
from uuid import uuid4

from pydantic import ValidationError
from pydantic_core import ErrorDetails

from everydaycad.disk import patiently
from everydaycad.format_types import (
    BasedOn,
    Chamfer,
    Constraint,
    Dimension,
    EcadDocument,
    EcadFile,
    Extrude,
    Fillet,
    Joint,
    LevelConstraint,
    Line,
    Note,
    NoteSpot,
    PairConstraint,
    Part,
    PlaneStep,
    PolygonConstraint,
    Sketch,
    Step,
    SymmetryConstraint,
)

type Json = dict[str, Any]
type Kind = Literal["document", "part", "step", "joint", "note"]

# The first entry turns version 1 into version 2, and so on.
UPGRADES: list[Callable[[Json], Json]] = []


@dataclass(frozen=True)
class Choice:
    """A face or edge that a step can use."""

    kind: Literal["face", "edge"]
    part: str
    name: str


@dataclass(frozen=True)
class Problem:
    """Something to fix. `where` is a path of ids and field names."""

    where: str
    message: str
    choices: tuple[Choice, ...] = ()
    """When the name of a face or edge is lost, what there is to pick from at that step.
    `where` is then the field to put the new name in."""

    def __str__(self) -> str:
        return f"{self.where}: {self.message}" if self.where else self.message


class FormatError(ValueError):
    """The file can't be opened or saved at all."""

    def __init__(self, *problems: Problem) -> None:
        super().__init__("\n".join(map(str, problems)))
        self.problems = problems


def read(path: str | Path) -> tuple[EcadFile, list[Problem]]:
    """Open a file. See `parse`."""
    return parse(patiently(Path(path).read_bytes))


def parse(text: str | bytes) -> tuple[EcadFile, list[Problem]]:
    """Turn a file's text into data, plus the problems `check` finds.

    A file with those problems still opens, so they can be fixed in the app.
    Anything that doesn't fit the schema raises `FormatError`.
    """
    try:
        data: object = json.loads(text, object_pairs_hook=_no_repeats)
    except FormatError:
        raise
    except RecursionError as error:
        raise FormatError(Problem("", "The file is nested too deeply.")) from error
    except ValueError as error:
        raise FormatError(Problem("", f"This isn't valid JSON: {error}.")) from error
    if not isinstance(data, dict):
        raise FormatError(Problem("", "The file should be a JSON object, {...}."))
    file = _fit_schema(upgrade(data))
    return file, check(file)


def write(
    file: EcadFile, path: str | Path, check_first: Callable[[], None] | None = None
) -> None:
    """Save a file, replacing the old one only once the new one is complete.

    `check_first` runs right before the old file is replaced, and can raise to stop it.
    """
    write_text(to_text(file), path, check_first)


def write_text(
    text: str, path: str | Path, check_first: Callable[[], None] | None = None
) -> None:
    """Save text from `to_text`. See `write`."""
    write_bytes(text.encode(), path, check_first)


def write_bytes(
    data: bytes, path: str | Path, check_first: Callable[[], None] | None = None
) -> None:
    """Save any file the same safe way. See `write`."""
    path = Path(path)
    partial = path.with_name(f".{path.name}.{uuid4().hex}.partial")

    def replace() -> None:
        if check_first:
            check_first()
        os.replace(partial, path)

    try:
        with partial.open("xb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        patiently(replace)
    finally:
        partial.unlink(missing_ok=True)


def based_on(path: str | Path) -> BasedOn:
    """The `based_on` entry for a copy of this file."""
    path = Path(path)
    data = patiently(path.read_bytes)
    return BasedOn(file=path.name, sha256=hashlib.sha256(data).hexdigest())


def to_text(file: EcadFile, *, just_parsed: bool = False) -> str:
    """The one way to write this data. Anything left at its default is left out.

    A file that comes straight from `parse` doesn't need checking again.
    """
    if not just_parsed:
        # This also turns every size into the number it is read back as.
        file = _fit_schema(file.model_dump(exclude_defaults=True, warnings=False))
    return _layout(file.model_dump(exclude_defaults=True)) + "\n"


def upgrade(data: Json) -> Json:
    """Bring data from an older version up to the current one."""
    current = len(UPGRADES) + 1
    version = data.get("version")
    if type(version) is not int or version < 1:
        message = f"should be a whole number, and the current one is {current}."
        raise FormatError(Problem("version", message))
    if version > current:
        message = (
            f"This file is version {version}, but this EverydayCAD only knows up to "
            f"version {current}. Update EverydayCAD to open it."
        )
        raise FormatError(Problem("", message))
    for step in UPGRADES[version - 1 :]:
        data = step(data)
    return {**data, "version": current}


# Checking against the schema


def _no_repeats(pairs: list[tuple[str, Any]]) -> Json:
    for key, times in Counter(key for key, _ in pairs).items():
        if times > 1:
            message = f'"{key}" is written {times} times in one object. Keep one.'
            raise FormatError(Problem("", message))
    return dict(pairs)


def _fit_schema(data: Json) -> EcadFile:
    try:
        unusable = list(_unusable(data))
        text = "" if unusable else json.dumps(data)
    except RecursionError as error:
        raise FormatError(Problem("", "The file is nested too deeply.")) from error
    if unusable:
        raise FormatError(*unusable)
    try:
        # Strict, so "10" isn't taken as 10. Only JSON input lets a list be a tuple.
        return EcadFile.model_validate_json(text, strict=True)
    except ValidationError as error:
        found: dict[str, list[str]] = {}
        for detail in error.errors():
            found.setdefault(_path(data, detail), []).append(_plain(detail))
        raise FormatError(
            *(Problem(where, f"{', or '.join(m)}.") for where, m in found.items())
        ) from error


def explain(error: ValidationError) -> str:
    """What is wrong with one thing that code tried to make, in plain words."""
    found: dict[str, list[str]] = {}
    for detail in error.errors():
        found.setdefault(str(detail["loc"][0]), []).append(_plain(detail))
    return " ".join(f"{field} {', or '.join(m)}." for field, m in found.items())


def _unusable(data: Json) -> Iterator[Problem]:
    """Values that pydantic lets through, but the schema or JSON doesn't."""
    for where, _, value in _values(data):
        if value is None:
            yield Problem(where, "can't be null. Give it a value, or leave it out.")
        elif isinstance(value, int | float) and not abs(value) <= sys.float_info.max:
            yield Problem(where, "is too big, or isn't a number.")


def _path(data: object, detail: ErrorDetails) -> str:
    """Follow pydantic's location through the data, using ids in place of numbers.

    It also contains names of types, which lead nowhere in the data and are skipped.
    A "kind" is one of those, and can look like a field: an extent has the kind
    "distance" and a distance.
    """
    loc = detail["loc"]
    ends_in_field = detail["type"] in {"missing", "extra_forbidden"}
    path: list[str] = []
    kind_seen = False
    for key in loc[:-1] if ends_in_field else loc:
        if isinstance(data, dict) and key == data.get("kind") and not kind_seen:
            kind_seen = True
            continue
        if isinstance(data, dict) and key in data:
            data = data[key]
            path.append(str(key))
        elif isinstance(data, list) and isinstance(key, int):
            data = data[key]
            path.append(_label(data, key))
        else:
            continue
        kind_seen = False
    if ends_in_field:
        path.append(_label(None, loc[-1]) if isinstance(loc[-1], int) else loc[-1])
    return "/".join(path)


def _plain(detail: ErrorDetails) -> str:
    match detail["type"]:
        case "missing":
            return "is missing"
        case "extra_forbidden":
            return "isn't a field this version knows. Check the spelling, or remove it"
        case "union_tag_not_found":
            return 'needs a "kind"'
        case "union_tag_invalid":
            context = detail.get("ctx", {})
            return f'"{context["tag"]}" should be one of {context["expected_tags"]}'
        case "json_invalid" if "recursion" in detail["msg"]:
            return "The file is nested too deeply"
        case "string_pattern_mismatch" if detail["loc"][0] == "based_on":
            return "should be a file name with no folder, or a SHA-256 in small letters"
        case "string_pattern_mismatch" if detail["loc"][-1] == "color":
            return 'should be a # and six digits or small letters, such as "#c0392b"'
        case "string_pattern_mismatch":
            return (
                f'"{detail["input"]}" isn\'t written the right way. Ids look like '
                '"plate-2", things in a sketch like "p1", faces and edges like '
                '"plate/top", and variables like "wall_width"'
            )
        case _:
            message = detail["msg"].replace(" after validation", "")
            return re.sub("^(Input|List|Tuple|String) should", "should", message)


# Checking the meaning, and making ids. Both go by field name, so a new kind of step
# that uses the same names is covered.

LEANS = {"toward_x", "toward_y"}
SIZES = {"value", "distance", "back", "radius", "min", "max", "at", *LEANS}
GEOMETRY = {"on", "face", "edges", "items", "about", "measured_from"}

UNITS = {"mm", "cm", "m", "in", "deg"}
FUNCTIONS = {"sqrt", "abs", "round", "floor", "ceil", "min", "max", "sin", "cos", "tan"}
RESERVED = UNITS | FUNCTIONS | {"pi"}

# In a face or edge name, whatever stands right before a slash is a step id.
STEP_IN_NAME = re.compile(r"(?<![a-z0-9/-])([a-z0-9-]+)/")
ITEM_IN_NAME = re.compile(r"(?<![a-z0-9])[a-z]+[0-9]+(?![a-z0-9])")
# In a face or edge name, a step and what it calls the thing.
NAME_PART = re.compile(r"(?<![a-z0-9/-])([a-z0-9-]+)/([^/&,\[\]]*[^/&,\[\]\s])")
# A number with its unit is matched first, so that the unit isn't taken for a variable.
FORMULA_PART = re.compile(
    r"(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?"
    rf"(?:\s*(?:{'|'.join(UNITS)})\b)?|([A-Za-z_]\w*)\b(?!\s*\()"
)

# What a constraint or dimension can hold, by the first letters below. Order only
# matters for a midpoint.
LETTERS = {"point": "p", "line": "l", "arc": "a", "circle": "c", "curve": "s"}
NAMES = {letter: f"a {name}" for name, letter in LETTERS.items()} | {"a": "an arc"}
FITS = {
    "horizontal": "l pp",
    "vertical": "l pp",
    "coincident": "pp pl pa pc ps ll",
    "midpoint": "pl",
    "tangent": "la lc ls aa ac as cc cs ss",
    "equal": "ll aa ac cc",
    "parallel": "ll",
    "perpendicular": "ll",
    "symmetric": "pp ll aa cc ss",
    "distance": "l pp pl ll",
    "radius": "a c",
    "diameter": "a c pl ll",
    "angle": "ll",
}


def check(file: EcadFile) -> list[Problem]:
    """Find what fits the schema but doesn't make sense, such as a missing sketch."""
    variables = [variable.name for variable in file.variables]
    problems = [
        Problem(id, f"More than one {kind} has this id. Give each its own.")
        for kind in ("document", "part", "step", "joint", "note")
        for id in _repeated(thing.id for thing in _things(file, kind))
    ]
    problems += [
        Problem(f"variables/{name}", "Two variables have this name. Rename one.")
        for name in _repeated(variables)
    ]
    problems += [
        Problem(f"variables/{name}", "Formulas already use this name. Pick another.")
        for name in variables
        if name in RESERVED
    ]
    problems += [
        Problem(where, f'There is no variable called "{name}". Add it, or change this.')
        for where, key, text in strings(file.model_dump(warnings=False))
        if key in SIZES
        for name in FORMULA_PART.findall(text)
        if name and name != "pi" and name not in variables
    ]
    for document in file.documents:
        problems += _check_document(document)
    return problems


def _things(
    file: EcadFile, kind: Kind
) -> Iterator[EcadDocument | Part | Step | Joint | Note]:
    for document in file.documents:
        match kind:
            case "document":
                yield document
            case "part":
                yield from document.parts
            case "step":
                yield from document.steps
            case "joint":
                yield from document.joints
            case "note":
                yield from document.notes or []


def steps_used(key: str, text: str) -> list[str]:
    """The ids of the steps that a field called `key` mentions."""
    if key == "sketch":
        return [text]
    return STEP_IN_NAME.findall(text) if key in GEOMETRY else []


def uses(step: Step) -> set[str]:
    """The ids of the steps that this one mentions: its sketch, and those in names."""
    texts = strings(step.model_dump(warnings=False))
    return {id for _, key, text in texts for id in steps_used(key, text)}


def goes_outside(rule: Constraint | Dimension) -> set[str]:
    """The names of what a constraint or dimension is tied to outside its sketch."""
    items: set[str] = set(rule.items)
    if isinstance(rule, SymmetryConstraint):
        items.add(rule.about)
    return {item for item in items if "/" in item}


def outside_fields(sketch: Sketch, path: str) -> set[str]:
    """Where a sketch at this path names something outside it, as `check` says it. The
    sketch can still be built if that is gone."""
    texts = strings(sketch.model_dump(warnings=False), path)
    return {
        where for where, key, text in texts if key in {"items", "about"} and "/" in text
    }


ORIGIN_PLANES = {"XY", "XZ", "YZ"}


def is_plane(on: str) -> bool:
    """Whether a sketch on this is on a plane, and not on a face."""
    return on in ORIGIN_PLANES or on.endswith("/plane")


def kind_of(document: EcadDocument, name: str) -> Literal["face", "edge"] | None:
    """Whether this names a face or an edge, or None if what it is named after is gone.

    An edge is named by its two faces, or by a point of a sketch.
    """
    base = name.partition("[")[0]
    id, _, item = base.partition("/")
    if " & " in base:
        return "edge"
    steps = {step.id: step for step in document.steps}
    made = steps.get(id)
    sketch = steps.get(made.sketch) if isinstance(made, Extrude) else None
    if not isinstance(sketch, Sketch):
        return None
    if any(point.id == item for point in sketch.points):
        return "edge"
    ends = {"top", "bottom"}
    return "face" if item in ends | {shape.id for shape in sketch.shapes} else None


def lean_problem(toward_x: float, toward_y: float) -> str | None:
    """Why a plane can't lean this far, if it can't."""
    furthest = max(abs(toward_x), abs(toward_y))
    if toward_x and toward_y and furthest >= 90:
        return "To lean both ways, each angle has to be between -90 and 90 degrees."
    return "This has to be from -180 to 180 degrees." if furthest > 180 else None


def _check_on(document: EcadDocument, on: str, where: str) -> Iterator[Problem]:
    """Planes are the steps that hold sketches, and only those have a /plane."""
    id, _, item = on.partition("/")
    step = next((step for step in document.steps if step.id == id), None)
    if isinstance(step, PlaneStep) and item != "plane":
        yield Problem(where, f'"{id}" is a plane, so write "{id}/plane".')
    elif step and item == "plane" and not isinstance(step, PlaneStep):
        yield Problem(where, f'"{id}" isn\'t a plane. Pick another.')


def _check_plane(
    document: EcadDocument, step: PlaneStep, path: str
) -> Iterator[Problem]:
    here = f"{path}/place"
    place = step.place
    yield from _check_on(document, place.on, f"{here}/on")
    id, _, item = place.on.partition("/")
    source = next((step for step in document.steps if step.id == id), None)
    if isinstance(source, Sketch):
        lines = [shape.id for shape in source.shapes if isinstance(shape, Line)]
        if item not in lines:
            message = f'Sketch "{id}" has no straight line "{item}". There is: '
            yield Problem(f"{here}/on", f"{message}{', '.join(lines) or 'none'}.")
    kind = "face" if is_plane(place.on) or isinstance(source, Sketch) else None
    kind = kind or kind_of(document, place.on)
    if kind == "edge" and place.face is None:
        message = "An edge lies between two faces. Say which one to measure from."
        yield Problem(f"{here}/face", message)
    elif kind == "face" and place.face is not None:
        yield Problem(f"{here}/face", "Only an edge needs this. Leave it out.")
    # What a formula gives is only known later.
    x, y = (0 if isinstance(it, str) else it for it in (place.toward_x, place.toward_y))
    if wrong := lean_problem(x, y):
        yield Problem(here, wrong)


def _check_document(document: EcadDocument) -> Iterator[Problem]:
    path = f"documents/{document.id}"
    parts = {part.id for part in document.parts}
    steps = {step.id: step for step in document.steps}
    earlier: set[str] = set()
    made: set[str] = set()

    for step in document.steps:
        here = f"{path}/steps/{step.id}"
        for where, key, text in strings(step.model_dump(warnings=False), here):
            if key in GEOMETRY:
                yield from _check_name(document, text, where)
            for id in steps_used(key, text):
                if id not in steps:
                    yield Problem(where, f'There is no step "{id}". Pick another.')
                elif id not in earlier:
                    message = f'Step "{id}" has to come before the step that uses it.'
                    yield Problem(where, message)
        earlier.add(step.id)

        if step.part is not None and step.part not in parts:
            message = f'There is no part "{step.part}". Add it, or pick another.'
            yield Problem(f"{here}/part", message)
        elif isinstance(step, Extrude) and step.operation == "new":
            if step.part in made:
                message = f'Part "{step.part}" is already made. Use "add" instead.'
                yield Problem(f"{here}/operation", message)
            made.add(step.part)
        elif not isinstance(step, Sketch | PlaneStep) and step.part not in made:
            message = f'No earlier step makes part "{step.part}".'
            yield Problem(f"{here}/part", message)

        if isinstance(step, Sketch):
            yield from _check_on(document, step.on, f"{here}/on")
            yield from _check_sketch(step, here)
        elif isinstance(step, PlaneStep):
            yield from _check_plane(document, step, here)
        elif isinstance(step, Extrude):
            sketch = steps.get(step.sketch)
            if isinstance(sketch, Sketch):
                shapes = {shape.id for shape in sketch.shapes}
                for shape in {
                    name.removeprefix("-")
                    for area in step.areas or []
                    for name in area.around
                }:
                    if shape not in shapes:
                        message = f'Sketch "{sketch.id}" has no shape "{shape}".'
                        yield Problem(f"{here}/areas", message)
            elif sketch:
                yield Problem(f"{here}/sketch", f'"{sketch.id}" isn\'t a sketch.')
        elif isinstance(step, Fillet):
            for number, group in enumerate(step.groups, 1):
                yield from _above_zero(
                    group.radius, f"{here}/groups/item {number}/radius"
                )
        elif isinstance(step, Chamfer):
            for number, group in enumerate(step.groups, 1):
                yield from _above_zero(
                    group.distance, f"{here}/groups/item {number}/distance"
                )

    for note in document.notes or []:
        yield from _check_note(document, note, path)

    for joint in document.joints:
        here = f"{path}/joints/{joint.id}"
        for part in joint.parts:
            if part not in parts:
                message = f'There is no part "{part}". Add it, or pick another.'
                yield Problem(f"{here}/parts", message)
        if joint.parts[0] == joint.parts[1]:
            yield Problem(f"{here}/parts", "A joint needs two different parts.")
        if not any(joint.direction):
            message = "This points nowhere. At least one number can't be 0."
            yield Problem(f"{here}/direction", message)
        if joint.limits:
            low, high = joint.limits.min, joint.limits.max
            if not isinstance(low, str) and not isinstance(high, str) and low > high:
                yield Problem(f"{here}/limits", "min is more than max. Swap them.")


def wrong_spot(spot: NoteSpot) -> str | None:
    """What is wrong with how a spot is written down, if anything."""
    given = [
        name
        for name in ("measured_from", "offset", "facing")
        if getattr(spot, name) is not None
    ]
    if not given:
        return None  # All of it is meant.
    if spot.kind == "corner":
        return f"A corner is a spot by itself. Leave out {', '.join(given)}."
    needed = ["measured_from", "offset"] + ["facing"] * (spot.kind == "face")
    if given != needed:
        return f"On {spot.kind}s, {', '.join(needed)} only work together."
    count = 3 if spot.kind == "face" else 1
    if len(spot.offset or []) != count:
        return f"On {spot.kind}s, offset takes {count} number{'s' * (count > 1)}."
    return None


def _check_note(document: EcadDocument, note: Note, path: str) -> Iterator[Problem]:
    """Not whether its spot is still there. That only makes it a note without a place,
    and never something that two sides have to choose about."""
    here = f"{path}/notes/{note.id}/spot"
    spot = note.spot
    for where, key, text in strings(spot.model_dump(warnings=False), here):
        if key in GEOMETRY:
            yield from _check_name(document, text, where)
    if message := wrong_spot(spot):
        yield Problem(here, message)


def _check_name(document: EcadDocument, text: str, where: str) -> Iterator[Problem]:
    """The file only refers to lines by their ids."""
    try:
        by_id = with_ids(document, text)
    except ValueError as error:
        yield Problem(where, str(error))
    else:
        if by_id != text:
            message = f'write "{by_id}" instead of "{text}".'
            yield Problem(where, f"Names can change, so {message}")


def shape_name_problem(name: str) -> str | None:
    """Why a line, arc, circle or curve can't have this name, if it can't."""
    if not name or name != " ".join(name.split()):
        return "A name needs some text, with single spaces and only between words."
    if re.search(r"[/&,\[\]]", name):
        return (
            f'"{name}" can\'t be a name, because / & , [ and ] mean something in one.'
        )
    if name.casefold() in {"top", "bottom"}:
        return f'"{name}" is what the ends of an extrude are called. Pick another.'
    if re.fullmatch("[a-z]+[0-9]+", name):
        return f'"{name}" looks like an id. Put a space in it, or pick another.'
    return None


def with_ids(document: EcadDocument, text: str) -> str:
    """A face or edge name with ids in place of the names of lines, as the file has it:
    `plate/felt seat` becomes `plate/l1`. A line of a sketch itself can go by its name
    too. A name that several share is refused."""
    if all(shape_name_problem(part[2]) for part in NAME_PART.finditer(text)):
        return text  # as in nearly every file, and a big one has many of these
    steps = {step.id: step for step in document.steps}

    def swap(part: re.Match[str]) -> str:
        step = steps.get(part[1])
        sketch = steps.get(step.sketch) if isinstance(step, Extrude) else step
        if not isinstance(sketch, Sketch) or shape_name_problem(part[2]):
            return part[0]
        ids = [shape.id for shape in sketch.shapes if shape.name == part[2]]
        if len(ids) > 1:
            message = f'Sketch "{sketch.id}" has more than one "{part[2]}". '
            raise ValueError(f"{message}Use an id: {', '.join(ids)}.")
        return f"{part[1]}/{ids[0]}" if ids else part[0]

    return NAME_PART.sub(swap, text)


def _above_zero(size: float | str, where: str) -> Iterator[Problem]:
    if not isinstance(size, str) and size <= 0:
        yield Problem(where, "This has to be more than 0.")


def _check_sketch(sketch: Sketch, path: str) -> Iterator[Problem]:
    kinds = {"origin": "p"} | {point.id: "p" for point in sketch.points}
    kinds |= {shape.id: LETTERS[shape.kind] for shape in sketch.shapes}
    points = {point.id for point in sketch.points}
    items = [*sketch.points, *sketch.shapes, *sketch.constraints, *sketch.dimensions]
    for id in _repeated(item.id for item in items):
        message = "This id is used more than once in the sketch. Give each its own."
        yield Problem(f"{path}/{id}", message)
    for where, key, text in strings(sketch.model_dump(warnings=False), path):
        if key in {"start", "end", "center"} and text not in points:
            yield Problem(where, f'There is no point "{text}" in this sketch.')
        elif key in {"items", "about"} and "/" not in text and text not in kinds:
            yield Problem(where, f'There is no point or shape "{text}" in this sketch.')

    for shape in sketch.shapes:
        here = f"{path}/shapes/{shape.id}"
        if shape.name is not None and (wrong := shape_name_problem(shape.name)):
            yield Problem(f"{here}/name", wrong)
        if isinstance(shape, Line) and shape.start == shape.end:
            yield Problem(here, "This line starts and ends at the same point.")
        elif shape.kind == "circle":
            yield from _above_zero(shape.radius, f"{here}/radius")
    for constraint in sketch.constraints:
        if isinstance(constraint, PolygonConstraint):
            yield from _check_polygon(constraint, sketch, f"{path}/constraints")
        else:
            yield from _check_items(constraint, kinds, f"{path}/constraints")
    for dimension in sketch.dimensions:
        yield from _check_items(dimension, kinds, f"{path}/dimensions")
        if dimension.kind in {"radius", "diameter"}:
            where = f"{path}/dimensions/{dimension.id}/value"
            yield from _above_zero(dimension.value, where)


def _check_polygon(
    rule: PolygonConstraint, sketch: Sketch, path: str
) -> Iterator[Problem]:
    """Its sides have to be lines that go around once. A lost one is said already."""
    here = f"{path}/{rule.id}"
    shapes = {shape.id: shape for shape in sketch.shapes}
    found = [shapes[id] for id in rule.items if id in shapes]
    sides = [{side.start, side.end} for side in found if isinstance(side, Line)]
    points = {point.id for point in sketch.points}
    if len(sides) < len(found) or points & set(rule.items):
        yield Problem(f"{here}/items", '"polygon" needs lines.')
    elif len(sides) == len(rule.items):
        corners = [a & b for a, b in pairwise([*sides, sides[0]])]
        once = all(len(corner) == 1 for corner in corners)
        if not once or len(set[str]().union(*corners)) < len(sides):
            message = "These lines have to go around a closed shape, in order."
            yield Problem(f"{here}/items", message)
    if rule.center and any(rule.center in side for side in sides):
        yield Problem(f"{here}/center", "A corner can't be the center.")


def _check_items(
    rule: LevelConstraint | PairConstraint | SymmetryConstraint | Dimension,
    kinds: dict[str, str],
    path: str,
) -> Iterator[Problem]:
    """Something outside the sketch, or missing from it, is taken to fit."""
    here = f"{path}/{rule.id}"
    found = [kinds.get(item, "") for item in rule.items]
    options = FITS[rule.kind].split()
    orders = [found] if rule.kind == "midpoint" else [found, found[::-1]]
    if not any(_fits(order, option) for order in orders for option in options):
        wanted = ", or ".join(" and ".join(NAMES[x] for x in o) for o in options)
        yield Problem(f"{here}/items", f'"{rule.kind}" needs {wanted}.')
    if isinstance(rule, SymmetryConstraint) and kinds.get(rule.about, "l") != "l":
        yield Problem(f"{here}/about", "This has to be a line.")


def _fits(found: Sequence[str], option: str) -> bool:
    return len(found) == len(option) and all(
        letter in {"", wanted} for letter, wanted in zip(found, option, strict=True)
    )


def new_id(file: EcadFile, kind: Kind, name: str) -> str:
    """Make a permanent id from a name, for a new document, part, step or joint, or from
    the first words of a note."""
    plain = (
        unicodedata.normalize("NFKD", name.casefold())
        .encode("ascii", "ignore")
        .decode()
    )
    words = re.findall("[a-z0-9]+", plain)
    slug = "-".join(words[:4] if kind == "note" else words) or "item"
    taken = {thing.id for thing in _things(file, kind)}
    for _, key, text in strings(file.model_dump(warnings=False)):
        if kind == "part" and key in {"part", "parts"}:
            taken.add(text)
        elif kind == "step":
            taken.update(steps_used(key, text))
    names = (slug if n == 1 else f"{slug}-{n}" for n in count(1))
    return next(id for id in names if id not in taken)


def new_item_id(file: EcadFile, sketch: Sketch, prefix: str) -> str:
    """Make an id for something in a sketch, such as p1 for the prefix "p"."""
    taken: set[str] = set()
    for _, key, text in strings(sketch.model_dump(warnings=False)):
        if key not in {"name", "note"}:
            taken.update(ITEM_IN_NAME.findall(text))
    # Areas, notes and face names elsewhere can still mention a line that was deleted.
    for document in file.documents:
        for item in (*document.steps, *(document.notes or [])):
            for _, key, text in strings(item.model_dump(warnings=False)):
                if (key in GEOMETRY and "/" in text) or (
                    key == "around"
                    and isinstance(item, Extrude)
                    and item.sketch == sketch.id
                ):
                    taken.update(ITEM_IN_NAME.findall(text))
    return next(id for n in count(1) if (id := f"{prefix}{n}") not in taken)


def strings(value: object, path: str = "") -> Iterator[tuple[str, str, str]]:
    """Every text in the data, with its path and the name of the field it is in."""
    found: list[tuple[str, str, str]] = []
    _gather(value, path, "", found)
    return iter(found)


def _gather(
    value: object, path: str, key: str, found: list[tuple[str, str, str]]
) -> None:
    # Big files go through this a few times per rebuild, so it skips all that can't
    # hold any text, and doesn't use `_values`.
    if isinstance(value, str):
        found.append((path, key, value))
    elif isinstance(value, dict):
        for name, inner in value.items():
            if isinstance(inner, (str, dict, list, tuple)):
                _gather(inner, f"{path}/{name}".lstrip("/"), name, found)
    elif isinstance(value, (list, tuple)):
        for index, inner in enumerate(value):
            if isinstance(inner, (str, dict, list, tuple)):
                _gather(inner, f"{path}/{_label(inner, index)}", key, found)


def _values(
    value: object, path: str = "", key: str = ""
) -> Iterator[tuple[str, str, object]]:
    """Every single value, with its path and the name of the field it is in."""
    if isinstance(value, dict):
        for name, inner in value.items():
            yield from _values(inner, f"{path}/{name}".lstrip("/"), name)
    elif isinstance(value, (list, tuple)):
        for index, inner in enumerate(value):
            yield from _values(inner, f"{path}/{_label(inner, index)}", key)
    else:
        yield path, key, value


def _label(item: object, index: int) -> str:
    named = isinstance(item, dict) and (item.get("id") or item.get("name"))
    return str(named or f"item {index + 1}")


def _repeated(names: Iterable[str]) -> list[str]:
    return [name for name, times in Counter(names).items() if times > 1]


# Layout. Points, lines, constraints and so on get one line each.

OPENED = {"", "documents", "steps", "joints"}


def _layout(value: object, key: str = "", indent: str = "") -> str:
    inner = indent + "  "
    if isinstance(value, dict):
        fields = [f"{json.dumps(k)}: {_layout(v, k, inner)}" for k, v in value.items()]
        if key not in OPENED:
            return "{ " + ", ".join(fields) + " }"
        return "{\n" + ",\n".join(inner + f for f in fields) + f"\n{indent}}}"
    if isinstance(value, (list, tuple)):
        items = [_layout(item, key, inner) for item in value]
        if not any(isinstance(item, dict) for item in value):
            return "[" + ", ".join(items) + "]"
        return "[\n" + ",\n".join(inner + i for i in items) + f"\n{indent}]"
    if isinstance(value, float) and value.is_integer() and abs(value) < 1e15:
        value = int(value)  # 10.0 and 10 are the same size, and so are -0.0 and 0
    return json.dumps(value, ensure_ascii=False)
