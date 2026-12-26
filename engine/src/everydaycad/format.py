"""Reads, checks, upgrades and writes `.ecad.json` files.

Keep this free of the CAD libraries. They take seconds to load, and other projects
may want only the format. The types in `format_types.py` are generated from
`schema/ecad.schema.json`.
"""

import json
import os
import re
import unicodedata
from collections import Counter
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from itertools import count
from pathlib import Path
from typing import Any

from pydantic import ValidationError
from pydantic_core import ErrorDetails

from everydaycad.format_types import EcadDocument, EcadFile, Extrude, Sketch

type Json = dict[str, Any]
type Found = tuple[str, str, str]

# The first entry turns version 1 into version 2, and so on.
UPGRADES: list[Callable[[Json], Json]] = []


@dataclass(frozen=True)
class Problem:
    """Something to fix. `where` is a path of ids and field names."""

    where: str
    message: str

    def __str__(self) -> str:
        return f"{self.where}: {self.message}" if self.where else self.message


class FormatError(ValueError):
    """The file can't be opened or saved at all."""

    def __init__(self, *problems: Problem) -> None:
        super().__init__("\n".join(map(str, problems)))
        self.problems = problems


def read(path: str | Path) -> tuple[EcadFile, list[Problem]]:
    """Open a file. See `parse`."""
    return parse(Path(path).read_bytes())


def parse(text: str | bytes) -> tuple[EcadFile, list[Problem]]:
    """Turn a file's text into data, plus the problems `check` finds.

    A file with those problems still opens, so they can be fixed in the app.
    Anything that doesn't fit the schema raises `FormatError`.
    """
    try:
        data: object = json.loads(text, object_pairs_hook=_no_repeats)
    except (json.JSONDecodeError, UnicodeDecodeError) as error:
        raise FormatError(Problem("", f"This isn't valid JSON: {error}.")) from error
    if not isinstance(data, dict):
        raise FormatError(Problem("", "The file should be a JSON object, {...}."))
    file = _fit_schema(upgrade(data))
    return file, check(file)


def write(file: EcadFile, path: str | Path) -> None:
    """Save a file, replacing the old one only once the new one is complete."""
    path = Path(path)
    text = to_text(file)
    partial = path.with_name(path.name + ".partial")
    partial.write_text(text, encoding="utf-8", newline="\n")
    os.replace(partial, path)


def to_text(file: EcadFile) -> str:
    """The one way to write this data. Anything left at its default is left out."""
    data = file.model_dump(exclude_defaults=True, warnings=False)
    _fit_schema(data)
    return _layout(data) + "\n"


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
        text = json.dumps(data, allow_nan=False)
    except ValueError as error:
        message = "A number is infinite, or isn't a number."
        raise FormatError(Problem("", message)) from error
    try:
        # Strict, so "10" isn't taken as 10. Only JSON input lets a list be a tuple.
        return EcadFile.model_validate_json(text, strict=True)
    except ValidationError as error:
        found: dict[str, list[str]] = {}
        for detail in error.errors():
            missing = detail["type"] == "missing"
            where = _path(data, detail["loc"], missing)
            found.setdefault(where, []).append(_plain(detail))
        raise FormatError(
            *(Problem(where, f"{', or '.join(m)}.") for where, m in found.items())
        ) from error


def _path(data: object, loc: tuple[int | str, ...], missing: bool) -> str:
    """Follow pydantic's location through the data, using ids in place of numbers.

    It also contains names of types, which lead nowhere in the data and are skipped.
    """
    path: list[str] = []
    for key in loc:
        if isinstance(data, dict) and key in data:
            data = data[key]
            path.append(str(key))
        elif isinstance(data, (list, tuple)) and isinstance(key, int):
            data = data[key]
            path.append(_label(data, key))
    return "/".join([*path, str(loc[-1])] if missing else path)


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
        case "string_pattern_mismatch":
            return (
                f'"{detail["input"]}" isn\'t written the right way. Ids look like '
                '"plate-2", things in a sketch like "p1", faces and edges like '
                '"plate/top", and variables like "wall_width"'
            )
        case _:
            return detail["msg"].replace("Input should", "should")


# Checking the meaning, and making ids. Both go by field name, so a new kind of step
# that uses the same names is covered.

SIZES = {"value", "distance", "radius", "min", "max", "at"}
GEOMETRY = {"on", "face", "edges", "items", "about"}
IDS = {"id", "part", "parts", "sketch"}

# In a face or edge name, whatever stands right before a slash is a step id.
STEP_IN_NAME = re.compile(r"(?<![a-z0-9/-])([a-z0-9-]+)/")
ITEM_IN_NAME = re.compile(r"(?<![a-z0-9])[a-z]+[0-9]+(?![a-z0-9])")
# A number with its unit is matched first, so that the unit isn't taken for a variable.
FORMULA_PART = re.compile(
    r"(?:\d+\.?\d*|\.\d+)(?:\s*(?:mm|cm|m|in|deg)\b)?|([A-Za-z_]\w*)\b(?!\s*\()"
)


def check(file: EcadFile) -> list[Problem]:
    """Find ids used twice, and references to things that aren't there (yet)."""
    variables = [variable.name for variable in file.variables]
    ids = [
        item.id
        for document in file.documents
        for item in (document, *document.parts, *document.steps, *document.joints)
    ]
    problems = [
        Problem(id, "This id is used more than once. Give each thing its own.")
        for id in _repeated(ids)
    ]
    problems += [
        Problem(f"variables/{name}", "Two variables have this name. Rename one.")
        for name in _repeated(variables)
    ]
    problems += [
        Problem(where, f'There is no variable called "{name}". Add it, or change this.')
        for where, key, text in _strings(file.model_dump())
        if key in SIZES
        for name in FORMULA_PART.findall(text)
        if name and name != "pi" and name not in variables
    ]
    for document in file.documents:
        problems += _check_document(document)
    return problems


def _check_document(document: EcadDocument) -> Iterator[Problem]:
    path = f"documents/{document.id}"
    parts = {part.id for part in document.parts}
    steps = {step.id: step for step in document.steps}
    earlier: set[str] = set()
    made: set[str] = set()

    for step in document.steps:
        here = f"{path}/steps/{step.id}"
        for where, key, text in _strings(step.model_dump(), here):
            if key == "sketch":
                used = [text]
            elif key in GEOMETRY:
                used = STEP_IN_NAME.findall(text)
            else:
                continue
            for id in used:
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
        elif not isinstance(step, Sketch) and step.part not in made:
            message = f'No earlier step makes part "{step.part}".'
            yield Problem(f"{here}/part", message)

        if isinstance(step, Sketch):
            yield from _check_sketch(step, here)
        elif isinstance(step, Extrude):
            sketch = steps.get(step.sketch)
            if isinstance(sketch, Sketch):
                shapes = {shape.id for shape in sketch.shapes}
                for shape in {s.removeprefix("-") for a in step.areas or [] for s in a}:
                    if shape not in shapes:
                        message = f'Sketch "{sketch.id}" has no shape "{shape}".'
                        yield Problem(f"{here}/areas", message)
            elif sketch:
                yield Problem(f"{here}/sketch", f'"{sketch.id}" isn\'t a sketch.')

    for joint in document.joints:
        for part in joint.parts:
            if part not in parts:
                message = f'There is no part "{part}". Add it, or pick another.'
                yield Problem(f"{path}/joints/{joint.id}/parts", message)


def _check_sketch(sketch: Sketch, path: str) -> Iterator[Problem]:
    points = {point.id for point in sketch.points}
    drawn = points | {shape.id for shape in sketch.shapes}
    items = [*sketch.points, *sketch.shapes, *sketch.constraints, *sketch.dimensions]
    for id in _repeated(item.id for item in items):
        message = "This id is used more than once in the sketch. Give each its own."
        yield Problem(f"{path}/{id}", message)
    for where, key, text in _strings(sketch.model_dump(), path):
        if key in {"start", "end", "center"} and text not in points:
            yield Problem(where, f'There is no point "{text}" in this sketch.')
        elif (
            key in {"items", "about"}
            and "/" not in text
            and text not in drawn | {"origin"}
        ):
            yield Problem(where, f'There is no point or shape "{text}" in this sketch.')


def new_id(file: EcadFile, name: str) -> str:
    """Make a permanent id from a name, for a document, part, step or joint."""
    plain = (
        unicodedata.normalize("NFKD", name.casefold())
        .encode("ascii", "ignore")
        .decode()
    )
    slug = "-".join(re.findall("[a-z0-9]+", plain)) or "item"
    taken: set[str] = set()
    for _, key, text in _strings(file.model_dump()):
        if key in IDS:
            taken.add(text)
        elif key in GEOMETRY:
            taken.update(STEP_IN_NAME.findall(text))
    names = (slug if n == 1 else f"{slug}-{n}" for n in count(1))
    return next(id for id in names if id not in taken)


def new_item_id(file: EcadFile, sketch: Sketch, prefix: str) -> str:
    """Make an id for something in a sketch, such as p1 for the prefix "p"."""
    taken: set[str] = set()
    for _, key, text in _strings(sketch.model_dump()):
        if key not in {"name", "note"}:
            taken.update(ITEM_IN_NAME.findall(text))
    # Areas and face names elsewhere can still mention a line that was deleted.
    for document in file.documents:
        for step in document.steps:
            for _, key, text in _strings(step.model_dump()):
                if (key in GEOMETRY and "/" in text) or (
                    key == "areas"
                    and isinstance(step, Extrude)
                    and step.sketch == sketch.id
                ):
                    taken.update(ITEM_IN_NAME.findall(text))
    return next(id for n in count(1) if (id := f"{prefix}{n}") not in taken)


def _strings(value: object, path: str = "", key: str = "") -> Iterator[Found]:
    """Every piece of text, with its path and the name of the field it is in."""
    if isinstance(value, dict):
        for name, inner in value.items():
            yield from _strings(inner, f"{path}/{name}".lstrip("/"), name)
    elif isinstance(value, (list, tuple)):
        for index, inner in enumerate(value):
            yield from _strings(inner, f"{path}/{_label(inner, index)}", key)
    elif isinstance(value, str):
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
