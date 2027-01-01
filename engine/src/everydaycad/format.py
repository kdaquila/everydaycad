"""Reads, checks, upgrades and writes `.ecad.json` files.

Keep this free of the CAD libraries. They take seconds to load, and other projects
may want only the format. The types in `format_types.py` are generated from
`schema/ecad.schema.json`.
"""

import hashlib
import json
import math
import os
import re
import sys
import unicodedata
import warnings
from collections import Counter
from collections.abc import Callable, Collection, Iterable, Iterator, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass, field
from functools import cache
from itertools import count, pairwise
from pathlib import Path
from typing import Any, Literal, get_args, override
from uuid import uuid4

from pydantic import ValidationError

from everydaycad import explaining, format_types, materials, repeating, since, works
from everydaycad.closest import closest, instead, quoted
from everydaycad.disk import patiently
from everydaycad.format_types import (
    AlongAxis,
    AlongPath,
    Arc,
    Array,
    AxisStep,
    BasedOn,
    Camera,
    Chamfer,
    Circle,
    CircleArray,
    Combine,
    Constraint,
    Curve,
    CurveArray,
    CustomJoint,
    Dimension,
    EcadDocument,
    EcadFile,
    Extrude,
    FaceExtent,
    Fillet,
    FilletGroup,
    HelixPath,
    Import,
    Insert,
    Joint,
    JointPlace,
    LeanPlace,
    LevelConstraint,
    Limits,
    Line,
    LineArray,
    Loft,
    MeasuredPoint,
    MeetingAxis,
    MeetingPoint,
    Mesh,
    MiddlePlace,
    Mirror,
    OtherJoint,
    OutlinePlace,
    OutlineSection,
    OwnMaterial,
    PairConstraint,
    Part,
    PartPlace,
    PathItem,
    PlaneStep,
    PointRef,
    PointsArray,
    PointSection,
    PointStep,
    PolygonConstraint,
    Relationship,
    RelationshipSide,
    Revolute,
    Revolve,
    RigidGroup,
    Shell,
    Sketch,
    SquareAxis,
    SquarePlace,
    Step,
    Sweep,
    SymmetryConstraint,
    Thread,
    ThroughAxis,
    ThroughPlace,
    TouchingPlace,
    TransformArray,
    UcsPlace,
    UcsStep,
)
from everydaycad.freeing import is_all_free, named
from everydaycad.told import read_quarter

type Json = dict[str, Any]
type Kind = Literal["document", "part", "step", "joint", "group", "camera", "material"]
KINDS: tuple[Kind, ...] = get_args(Kind.__value__)

HERE = str(Path(__file__).parent)
"""So that warnings point at the script, not in here."""

# The first entry turns version 1 into version 2, and so on.
UPGRADES: list[Callable[[Json], Json]] = [materials.without_colors]


@dataclass(frozen=True)
class Choice:
    """A face, edge or corner that a step can use."""

    kind: Literal["face", "edge", "corner"]
    part: str
    name: str


@dataclass(frozen=True)
class Problem:
    """Something to fix. `where` is a path of ids and field names."""

    where: str
    message: str
    choices: tuple[Choice, ...] = ()
    """When the name of a face, edge or corner is lost, what there is to pick from at
    that step. `where` is then the field to put the new name in."""
    place: str = field(default="", compare=False)
    """The same place by its names in the model, such as `Plate, step Holes`. `in_words`
    fills it in."""
    about: str = ""
    """What it is about, if `where` is only the field to change, such as the edge that
    can't be rounded by a size. A path like `where`."""

    @property
    def spot(self) -> str:
        """The place to know it again by. A fillet or chamfer that can't be made says it
        at the size or at an edge, whichever is the way out, and that can change."""
        start, groups, _ = self.where.partition("/groups/")
        is_blend = groups and "/steps/" in start and not self.choices
        return f"{start}/groups" if is_blend else self.where

    def __str__(self) -> str:
        if not self.where:
            return self.message
        at = f"{self.place} ({self.where})" if self.place else self.where
        return f"{at}: {self.message}"


@dataclass(frozen=True)
class Note:
    """Something about a step that is built, and still good to know."""

    where: str
    """The path of the step, as in a problem."""
    message: str
    place: str = field(default="", compare=False)
    """The same place by its names in the model, as in a problem."""

    def __str__(self) -> str:
        return str(Problem(self.where, self.message, place=self.place))


class Stuck(ValueError):
    """Joints don't let a part, or another joint, go somewhere."""


class NotFound(KeyError, ValueError):
    """Nothing, or more than one thing, has this id or name."""

    @override
    def __str__(self) -> str:
        return str(self.args[0])


class FormatError(ValueError):
    """The file can't be opened or saved at all."""

    def __init__(self, *problems: Problem) -> None:
        super().__init__("\n".join(map(str, problems)))
        self.problems = problems


class TooNew(FormatError):
    """A later EverydayCAD made this file, and it has something that this one doesn't
    know. Nothing is wrong with it, so it is never replaced."""

    def __init__(self, needs: str) -> None:
        message = f"This file needs {needs}. Update EverydayCAD to open it."
        super().__init__(Problem("", message))


def read(path: str | Path) -> tuple[EcadFile, list[Problem]]:
    """Open a file. See `parse`. What is left out of it is a warning."""
    data = patiently(Path(path).read_bytes)
    found = parse(data)
    say_left_out(Path(path), data)
    return found


def say_left_out(path: Path, data: bytes) -> None:
    """Warn about what this file has that EverydayCAD doesn't have any more."""
    if text := left_out(data):
        warnings.warn(f"{path.name}: {text}", skip_file_prefixes=(HERE,))


def parse(text: str | bytes) -> tuple[EcadFile, list[Problem]]:
    """Turn a file's text into data, plus the problems `check` finds.

    A file with those problems still opens, so they can be fixed in the app.
    Anything that doesn't fit the schema raises `FormatError`, and a file that needs a
    later release raises `TooNew`.
    """
    file = _read_text(text)
    return file, check(file)


def left_out(text: str | bytes) -> str:
    """What `parse` leaves out of a file, in words for whoever opens it. Empty if it
    takes in everything, or can't read the file, as it says that itself.

    Before release 0.1 there were Motion Links, which tied how one joint moves to how
    another one does, notes that were pinned to a spot on a part, and notes on
    dimensions. Only the file that is opened has them. The next save writes it without
    them. All other notes are descriptions now, so nothing is said about those."""
    try:
        if isinstance(text, bytes):
            text = text.decode(json.detect_encoding(text))
        if not any(f'"{name}"' in text for name in ("links", "notes", "note")):
            return ""  # That is quick, and nearly always so.
        data: object = json.loads(text)
    except (ValueError, RecursionError):
        return ""
    if not isinstance(data, dict):
        return ""
    links, notes = _take_out(data)
    on_dimensions = _describe(data)
    said: list[str] = []
    if links:
        said.append(
            "EverydayCAD has no Motion Links any more, so "
            f"{_are_left_out([_called(it) for it in links])}. All parts stay where "
            "they are, and the joints still work. They just don't move each other by a "
            "set amount."
        )
    if notes:
        short = [_shortened(str(_get(it, "text"))) for it in notes]
        also = "It also has" if links else "EverydayCAD has"
        what = "note" if len(notes) == 1 else "notes"
        said.append(
            f"{also} no notes pinned to a spot any more, so the {what} "
            f"{_are_left_out(short)}."
        )
    if on_dimensions:
        short = [_shortened(words) for _, words in on_dimensions]
        where = list(dict.fromkeys(sketch for sketch, _ in on_dimensions))
        what = "note" if len(short) == 1 else "notes"
        said.append(
            f"Dimensions have no notes any more, so the {what} {_are_left_out(short)}. "
            f"{'It was' if len(short) == 1 else 'They were'} in {_and(where)}. To say "
            "what a size is, give it a variable, which can have a description."
        )
    if said and not links:
        said.append("All else in the file is still there.")
    return " ".join(said)


def _are_left_out(called: Sequence[object]) -> str:
    return f"{_and(called)} {'is' if len(called) == 1 else 'are'} left out"


def _and(called: Sequence[object]) -> str:
    names = [f'"{it}"' for it in called]
    *most, last = names if len(names) < 6 else [*names[:4], f"{len(names) - 4} more"]
    return f"{', '.join(most)} and {last}" if most else last


def _shortened(words: str) -> str:
    text = " ".join(words.split())
    return text if len(text) <= 30 else f"{text[:27]}..."


def reread(file: EcadFile) -> EcadFile:
    """What this data is after saving it and opening it again."""
    return _read_text(to_text(file))


def _read_text(text: str | bytes) -> EcadFile:
    try:
        data: object = json.loads(text, object_pairs_hook=_no_repeats)
    except FormatError:
        raise
    except RecursionError as error:
        raise FormatError(Problem("", "The file is nested too deeply.")) from error
    except ValueError as error:
        raise FormatError(Problem("", explaining.not_json(error))) from error
    if not isinstance(data, dict):
        raise FormatError(Problem("", "The file should be a JSON object, {...}."))
    data = upgrade(data)
    _take_out(data)
    _describe(data)
    materials.without_settings(data)
    file = _fit_schema(data)
    materials.fill_in(file)
    file.needs = None  # Only for opening it. `to_text` works it out again.
    return file


def _take_out(data: Json) -> tuple[list[object], list[object]]:
    """The links and the notes, see `left_out`. Anything else by those names stays, and
    is a mistake that the schema finds."""
    links: list[object] = []
    notes: list[object] = []
    for document in _list(data, "documents"):
        if not isinstance(document, dict):
            continue
        for name, has, found in (("links", "joints", links), ("notes", "spot", notes)):
            there = document.get(name)
            if isinstance(there, list) and all(_get(it, has) for it in there):
                found += document.pop(name)
    return links, notes


def _describe(data: Json) -> list[tuple[object, str]]:
    """Before release 0.1, a description was called a note. This gives it its new name,
    and takes the notes off dimensions, which have no description. It gives those back,
    each with the name of its sketch. A note that isn't text, or that is beside a
    description, stays, and is a mistake that the schema finds."""
    taken: list[tuple[object, str]] = []
    things = _list(data, "variables")[:]
    for document in _list(data, "documents"):
        steps = _list(document, "steps")
        things += steps
        for name in ("parts", "joints", "rigid_groups"):
            things += _list(document, name)
        for step in steps:
            for dimension in _list(step, "dimensions"):
                if isinstance(dimension, dict) and isinstance(
                    dimension.get("note"), str
                ):
                    note = dimension.pop("note")
                    if note.strip():
                        taken.append((_called(step), note))
    for thing in things:
        if (
            isinstance(thing, dict)
            and isinstance(thing.get("note"), str)
            and "description" not in thing
        ):
            thing["description"] = thing.pop("note")
    return taken


def write(
    file: EcadFile, path: str | Path, check_first: Callable[[], None] | None = None
) -> None:
    """Save a file, replacing the old one only once the new one is complete. One that
    needs a later release isn't replaced. That raises `TooNew`.

    `check_first` runs right before the old file is replaced, and can raise to stop it.
    """
    old: object = None
    with suppress(FileNotFoundError, ValueError, RecursionError):
        old = json.loads(patiently(Path(path).read_bytes))
    if isinstance(old, dict):
        _refuse_newer(old)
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
        materials.fill_in(file)
    file = file.model_copy(update={"needs": since.needed_by(file)})
    return _layout(file.model_dump(exclude_defaults=True)) + "\n"


def upgrade(data: Json) -> Json:
    """Bring data from an older version up to the current one."""
    _refuse_newer(data)
    current = len(UPGRADES) + 1
    version = data.get("version")
    if type(version) is not int or version < 1:
        message = f"has to be a whole number, and the current one is {current}."
        raise FormatError(Problem("version", message))
    for step in UPGRADES[version - 1 :]:
        data = step(data)
    return {**data, "version": current}


def _refuse_newer(data: Json) -> None:
    needs, version = data.get("needs"), data.get("version")
    # Anything else in there is a mistake, which the schema finds.
    if (
        isinstance(needs, str)
        and re.fullmatch(r"[0-9]{1,9}(\.[0-9]{1,9})+", needs)
        and since.order(needs) > since.order(since.newest())
    ):
        raise TooNew(f"EverydayCAD {needs} or newer")
    if type(version) is int and version > len(UPGRADES) + 1:
        raise TooNew("a newer EverydayCAD")


# Checking against the schema


def _no_repeats(pairs: list[tuple[str, Any]]) -> Json:
    found = dict(pairs)
    for key, times in Counter(key for key, _ in pairs).items():
        if times > 1:
            named = found.get("id") or found.get("name")
            of = f' of "{named}"' if named and key not in {"id", "name"} else ""
            message = f'"{key}"{of} is written {times} times in one object. Keep one.'
            raise FormatError(Problem("", message))
    return found


def _fit_schema(data: Json) -> EcadFile:
    unusable: list[Problem] = []
    try:
        unusable = list(_unusable(data))
        # Strict, so "10" isn't taken as 10. Only JSON input lets a list be a tuple.
        file = EcadFile.model_validate_json(json.dumps(data), strict=True)
    except RecursionError as error:
        raise FormatError(Problem("", "The file is nested too deeply.")) from error
    except ValidationError as error:
        # What isn't usable at all doesn't have to be the right kind too.
        said = {problem.where for problem in unusable}
        wrong = [it for it in _misfits(error, data) if it.where not in said]
        raise FormatError(*in_words(data, [*unusable, *wrong])) from error
    if unusable:
        raise FormatError(*in_words(data, unusable))
    return file


def _misfits(error: ValidationError, data: Json) -> list[Problem]:
    """What doesn't fit the schema, once for each place."""
    if invalid := [it for it in error.errors() if it["type"] == "json_invalid"]:
        if "recursion" in invalid[0]["msg"]:
            return [Problem("", "The file is nested too deeply.")]
        # With half a character in a text, that is said already.
        half = "The name of a field has half a character in it. Take it out."
        return (
            []
            if any(_has_half(it) for *_, it in _values(data))
            else [Problem("", half)]
        )
    found: dict[str, tuple[explaining.Spot, list[Any]]] = {}
    for detail in error.errors():
        spot = explaining.find(data, EcadFile, detail)
        found.setdefault(spot.where, (spot, []))[1].append(detail)
    # A field that is missing because its name was misspelled is one mistake.
    meant = {
        f"{where.rpartition('/')[0]}/{explaining.meant_field(spot)}"
        for where, (spot, details) in found.items()
        if details[0]["type"] == "extra_forbidden"
    }
    return [
        Problem(where, explaining.explain(spot, details, data))
        for where, (spot, details) in found.items()
        if details[0]["type"] != "missing" or f"{where}" not in meant
    ]


def explain(error: ValidationError, made: Mapping[str, object] | None = None) -> str:
    """What is wrong with one thing that code tried to make, in plain words. `made` is
    what it was to be made from."""
    start = getattr(format_types, error.title)
    found: dict[str, str] = {}
    for detail in error.errors():
        key = str(detail["loc"][0])
        data = {key: detail["input"]} if made is None else dict(made)
        spot = explaining.find(data, start, detail)
        found.setdefault(spot.where, explaining.explain(spot, [detail], data))
    return " ".join(f"{where} {message}" for where, message in found.items())


def _has_half(value: object) -> bool:
    """Whether it is text that can't be saved. JSON can hold half an emoji."""
    return (
        isinstance(value, str)
        and not value.isascii()  # the quickest to ask, and nearly always so
        and bool(re.search("[\ud800-\udfff]", value))
    )


def _is_usable(value: object) -> bool:
    """Whether `_unusable` finds nothing. It is asked for all of a file, many times."""
    if isinstance(value, dict):
        return all(map(_is_usable, value.values()))
    if isinstance(value, (list, tuple)):
        return all(map(_is_usable, value))
    if isinstance(value, (int, float)):
        return abs(value) <= sys.float_info.max
    return value is not None and not _has_half(value)


def _unusable(data: Json) -> Iterator[Problem]:
    """Values that pydantic lets through, but the schema or JSON doesn't."""
    if _is_usable(data):
        return
    for where, _, value in _values(data):
        if value is None:
            message = "can't be null. Give it a value, or leave the field out if it "
            yield Problem(where, f"{message}isn't needed.")
        elif _has_half(value):
            message = "has half a character in it, such as \\ud800. Take it out, or "
            yield Problem(where, f"{message}write the whole one.")
        elif isinstance(value, int | float) and not abs(value) <= sys.float_info.max:
            yield Problem(where, "is too big, or isn't a number.")


# Saying where something is


def notes_in_words(file: object, notes: Iterable[Note]) -> list[Note]:
    """The same notes, with their place by the names in the model."""
    told = in_words(file, [Problem(it.where, it.message) for it in notes])
    return [Note(it.where, it.message, it.place) for it in told]


def in_words(file: object, problems: Iterable[Problem]) -> list[Problem]:
    """The same problems, with their place by the names in the model. `file` can be what
    is in a file that doesn't fit the schema."""
    problems = list(dict.fromkeys(problems))  # an edge can name a lost step twice
    if not problems:
        return problems
    places: dict[tuple[str, ...], str] = {}
    for variable in _list(file, "variables"):
        name = _get(variable, "name")
        places["variables", str(name)] = f"Variable {name}"
    for own in _list(file, "materials"):
        places["materials", str(_get(own, "id"))] = f"Material {_called(own)}"
    documents = _list(file, "documents")
    for document in documents:
        home = str(_get(document, "id"))
        before = f"{_called(document)}, " if len(documents) > 1 else ""
        places["documents", home] = f"Document {_called(document)}"
        parts = {str(_get(it, "id")): _called(it) for it in _list(document, "parts")}
        for id, name in parts.items():
            places["documents", home, "parts", id] = f"{before}part {name}"
            places["parts", id] = f"{before}part {name}"
        for step in _list(document, "steps"):
            part = parts.get(str(_get(step, "part")))
            of = f"{part}, " if part else ""
            where = ("documents", home, "steps", str(_get(step, "id")))
            places[where] = f"{before}{of}step {_called(step)}"
        for joint in _list(document, "joints"):
            where = ("documents", home, "joints", str(_get(joint, "id")))
            kind = "relationship" if _get(joint, "kind") in RELATED else "joint"
            places[where] = f"{before}{kind} {_called(joint)}"
        for group in _list(document, "rigid_groups"):
            where = ("documents", home, "rigid_groups", str(_get(group, "id")))
            places[where] = f"{before}rigid group {_called(group)}"
        for camera in _list(document, "cameras"):
            where = ("documents", home, "cameras", str(_get(camera, "id")))
            places[where] = f"{before}camera {_called(camera)}"

    def place(where: str) -> str:
        path = tuple(where.split("/"))
        found = next((places[path[:n]] for n in (4, 2) if path[:n] in places), "")
        return found[:1].upper() + found[1:]

    return [
        Problem(
            *(_whole(it.where), _whole(it.message), it.choices),
            *(_whole(place(it.where)), _whole(it.about)),
        )
        for it in problems
    ]


def _whole(text: str) -> str:
    """Without half characters, which can't be sent or printed."""
    return text.encode("utf-8", "replace").decode()


def _get(thing: object, name: str) -> object:
    return thing.get(name) if isinstance(thing, dict) else getattr(thing, name, None)


def _list(thing: object, name: str) -> list[object]:
    found = _get(thing, name)
    return found if isinstance(found, list) else []


def _called(thing: object) -> object:
    named = [_get(thing, "name"), _get(thing, "id")]
    return next((it for it in named if it and isinstance(it, str)), "without a name")


# Checking the meaning, and making ids. Both go by field name, so a new kind of step
# that uses the same names is covered.

LEANS = {"toward_x", "toward_y"}
CLOSEST = 0.01
"""How far a camera is from what it looks at, at least, in mm."""
WIDEST = 10
"""How many times as wide as high the picture of a camera can be, or the other way."""
TURNS = {"revolute", "cylindrical", "pin-slot", "planar"}
"""The kinds of joint with one angle, which can have `limits`."""
SLIDES = {"slider", "cylindrical", "pin-slot"}
"""Those with one distance, which can have `slide_limits`."""
RELATED = {"align", "angle", "center", "tangent"}
"""The kinds of joint that are a relationship."""
TURNED_ROUND = "min is more than max. Swap them."
ANGLES = {*LEANS, "angle", "turn", "taper"}
WIDE = {"depth", "out", "diameter"}
COILED = {"pitch", "height"}
PERCENT = {"end_size"}
COUNTS = {"turns", "count", "rho"}
"""Plain numbers, like percents."""
LEAST_RHO = 0.01
"""How near the rho of a conic can get to 0, and to 1."""
SIZES = {
    *("value", "distance", "back", "radius", "min", "max", "at", "offset"),
    "thickness",
    "by",
    *WIDE,
    *COILED,
    *PERCENT,
    *COUNTS,
    *ANGLES,
}
GEOMETRY = {
    "on",
    "across",
    "face",
    "edges",
    "faces",
    "open",
    "items",
    "about",
    "between",
    "through",
    "axis",
    "x",
    "z",
}

UNITS = {"mm", "cm", "m", "in", "deg"}
FUNCTIONS = {"sqrt", "abs", "round", "floor", "ceil", "min", "max", "sin", "cos", "tan"}
RESERVED = UNITS | FUNCTIONS | {"pi"}

# In a face or edge name, whatever stands right before a slash is a step id.
STEP_IN_NAME = re.compile(r"(?<![a-z0-9/-])([a-z0-9-]+)/")
# A copy of a part has its own step in front of the names of the original, such as
# crank-2/crank-bar/top. Only the first one is a step of the same document. These are
# all of them, wherever they are.
ANY_STEP_IN_NAME = re.compile(r"(?<![a-z0-9-])([a-z0-9-]+)/")
MAKER = re.compile(r"(?<![a-z0-9/-])(?:[a-z0-9-]+/)+")
"""All the steps in front of what one of them made: `crank-2/crank-bar/`."""
NAMED = re.compile(
    MAKER.pattern.replace("(?:", "((?:", 1) + r")((?:[a-z]+[0-9]+(?![a-z0-9]))?)"
)
"""The same, with the point or line after them, if that is what the name has."""
ITEM_IN_NAME = re.compile(r"(?<![a-z0-9])[a-z]+[0-9]+(?![a-z0-9])")
# In a face or edge name, a step and what it calls the thing.
NAME_PART = re.compile(
    r"(?<![a-z0-9/-])((?:[a-z0-9-]+/)*[a-z0-9-]+)/([^/&,\[\]]*[^/&,\[\]\s])"
)
# A number with its unit is matched first, so that the unit isn't taken for a variable.
FORMULA_PART = re.compile(
    r"(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?"
    rf"(?:\s*(?:{'|'.join(UNITS)})\b)?|([A-Za-z_]\w*)\b(?!\s*\()"
)

# What a constraint or dimension can hold, by the first letters below. Order only
# matters for a midpoint.
LETTERS = {
    **{"point": "p", "line": "l", "arc": "a"},
    **{"circle": "c", "curve": "s", "conic": "k"},
}
NAMES = {letter: f"a {name}" for name, letter in LETTERS.items()} | {"a": "an arc"}
FITS = {
    "horizontal": "l pp",
    "vertical": "l pp",
    "coincident": "pp pl pa pc ps pk ll",
    "midpoint": "pl",
    "tangent": "la lc ls lk aa ac as ak cc cs ck ss sk kk",
    "equal": "ll aa ac cc",
    "parallel": "ll",
    "perpendicular": "ll",
    "symmetric": "pp ll aa cc ss kk",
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
        for kind in KINDS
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
    problems += _check_materials(file)
    data = file.model_dump(warnings=False)
    problems += [
        Problem(where, no_variable(name, variables))
        for where, key, text in strings(data)
        if key in SIZES
        for name in FORMULA_PART.findall(text)
        if name and name != "pi" and name not in variables
    ]
    for document, its_data in zip(file.documents, data["documents"], strict=True):
        problems += _check_document(document, its_data)
    problems += _check_copies(file)
    problems += _check_meshes(file)
    return in_words(file, problems)


def _check_materials(file: EcadFile) -> Iterator[Problem]:
    own = file.materials or []
    for it in own:
        if it.id in materials.KNOWN:
            message = "A material that is built in has this id. Give it another one."
            yield Problem(f"materials/{it.id}", message)
    there = materials.materials_in(file)
    for document in file.documents:
        for part in document.parts:
            if part.material is not None and part.material not in there:
                where = f"documents/{document.id}/parts/{part.id}/material"
                yield Problem(where, no_material(part.material, own))


def no_material(name: str, own: Iterable[OwnMaterial]) -> str:
    there = {it.id: it.name for it in own}
    message = f'There is no material called "{name}".'
    if ids := [id for id, called in there.items() if called == name]:
        return f"{message} That is a name. Use the id: {quoted(ids)}."
    return f"{message} {instead(name, [*materials.BUILT_IN, *there])}"


def no_variable(name: str, there: Collection[str]) -> str:
    message = f'There is no variable called "{name}".'
    if not there:
        return f"{message} There are none yet, so add it, or give a number."
    near = closest(name, there)
    return f"{message} {instead(name, there)}{'' if near else ' Add it, or use one.'}"


def _things(
    file: EcadFile, kind: Kind
) -> Iterator[EcadDocument | Part | Step | Joint | RigidGroup | Camera | OwnMaterial]:
    if kind == "material":
        yield from file.materials or []
        return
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
            case "group":
                yield from document.rigid_groups or []
            case "camera":
                yield from document.cameras or []


STEPS = {"sketch", "repeats", "array"}
"""The fields with the id of a step, and nothing else."""


def steps_used(key: str, text: str) -> list[str]:
    """The ids of the steps that a field called `key` mentions."""
    if key in STEPS:
        return [text]
    return STEP_IN_NAME.findall(text) if key in GEOMETRY else []


def uses(step: Step | Joint) -> set[str]:
    """The ids of the steps that a step or a joint mentions: its sketch, and those in
    names."""
    texts = strings(step.model_dump(warnings=False))
    return {id for _, key, text in texts for id in steps_used(key, text)}


def leans_on(step: Step, line: str) -> bool:
    """Whether this plane leans from this line, and so counts from its start."""
    if not isinstance(step, PlaneStep) or not isinstance(step.place, LeanPlace):
        return False
    return step.place.on == line


def goes_by_middle(step: Step, line: str) -> bool:
    """Whether a plane, axis, point or UCS uses the middle of this line."""
    if not isinstance(step, MARKERS):
        return False
    place = step.place
    match place:
        case ThroughPlace() | ThroughAxis():
            points = place.through
        case SquarePlace() | SquareAxis():
            points = [place.through]
        case UcsPlace():
            points = [place.at]
        case PointRef():
            points = [place]
        case _:
            return False
    return any(it.kind == "middle" and it.on == line for it in points)


WHOLE = "|whole"
"""After the name of an edge, all of it. No name in a file has a |."""


def goes_outside(rule: Constraint | Dimension) -> set[str]:
    """The names of what a constraint or dimension is tied to outside its sketch. What
    is projected is all of an edge, and not just the line it is on."""
    if rule.kind == "projected":
        return {f"{item}{WHOLE}" for item in rule.items if "/" in item}
    items: set[str] = set(rule.items)
    if isinstance(rule, SymmetryConstraint):
        items.add(rule.about)
    return {item for item in items if "/" in item}


def is_corner(name: str) -> bool:
    """Whether this names a corner of a part: all the faces that meet there. Where only
    two do, it is the name of the edge between them, so that is what it means here."""
    return name.partition("[")[0].count(" & ") >= 2


SUCH_A_LINE = "round-top/o1"
NOT_A_POINT = "Only lines, circles, arcs and curves can be projected."


def outside_fields(sketch: Sketch, path: str) -> set[str]:
    """Where a sketch at this path names something outside it, as `check` says it. The
    sketch can still be built if that is gone."""
    texts = strings(sketch.model_dump(warnings=False), path)
    return {
        where for where, key, text in texts if key in {"items", "about"} and "/" in text
    }


ORIGIN_PLANES = {"XY", "XZ", "YZ"}
SKETCH_AXES = {"x-axis", "y-axis"}
"""The lines through a sketch's 0, 0 along its x and y. They have no ends, and nothing
can move them. An id ends in a number, so none can be the same."""


AXES = {"X", "Y", "Z"}

type Marker = PlaneStep | AxisStep | PointStep | UcsStep
MARKERS = (PlaneStep, AxisStep, PointStep, UcsStep)
"""Reference geometry: steps that make something to build on or measure from, and
nothing solid. Each is named after its kind, such as `pin-plane/plane` and
`hinge/axis`."""


type FromSketch = Extrude | Revolve | Sweep
FROM_SKETCH = (Extrude, Revolve, Sweep)
"""Steps that make something solid out of the areas of a sketch. The sides they make are
named after its lines, and the edges between those after its points."""

type MakesSolid = FromSketch | Loft
MAKES_SOLID = (*FROM_SKETCH, Loft)
"""The same, with those that go by several sketches. In what those call things is the
outline that it is named after: `vase/l1(s2)` is at line l1 of the sketch of s2."""


def outlines_of(loft: Loft) -> list[OutlineSection]:
    return [it for it in loft.sections if isinstance(it, OutlineSection)]


def sketches_of(step: Step) -> list[str]:
    """The sketches that a step makes something solid from."""
    if isinstance(step, Loft):
        return [it.sketch for it in outlines_of(step)]
    return [step.sketch] if isinstance(step, FROM_SKETCH) else []


def drawn_in(step: Step, item: str) -> str | None:
    """The sketch with what `item` is named after: `l1`, or `l1(s2)` on a loft. For a
    sketch that is itself."""
    if isinstance(step, Sketch):
        return step.id
    if isinstance(step, Loft):
        tag = item.rpartition("(")[2].removesuffix(")").partition("-")[0]
        found = (it.sketch for it in outlines_of(step) if it.id == tag)
        return next(found, None)
    if isinstance(step, Array):  # `row/p4(peg/top)` is on the copy at a point.
        return repeating.sketch_of(step)
    return step.sketch if isinstance(step, FROM_SKETCH) else None


def sketch_named(step: Step | None, found: re.Match[str]) -> str:
    """The sketch that something in a name is drawn in. `step` made it, and the second
    group of `found` is the point or line, such as the `l1` of `vase/l1(s2)`."""
    tag = re.match(r"\([^()]*\)", found.string[found.end() :])
    item = f"{found[2]}{tag[0] if tag else ''}"
    return (drawn_in(step, item) if step else None) or ""


def loft_mentions(loft: Loft, sketch: str) -> Iterator[str]:
    """The points and lines of a sketch that a loft has in its areas and matches."""
    ours = {it.id: it for it in outlines_of(loft) if it.sketch == sketch}
    for section in ours.values():
        for area in section.areas or ():
            for name in area.around:
                yield name.removeprefix("-")
    for match in loft.matches or ():
        for place in match.places:
            if place.section in ours:
                yield place.item


ENDS = {
    "extrude": {"top", "bottom"},
    "revolve": {"start", "end"},
    "sweep": {"start", "end"},
    "loft": set[str](),  # Those say which outline, as in `end(s1)`.
}
"""What each of those calls the faces that no line made. Nothing in a sketch can have
one of these names."""
ALWAYS = {"extrude"}
"""Files could have lines called `start` or `end` before there were revolves. They stay
as they are, as long as no revolve uses them."""


BACK = "back"
"""What stands in place of a width's id on the side that an extrude goes back to."""
LEDGE = "ledge"
"""The flat ring where one width ends and another starts, as in `ledge(w1)`."""
END = "end"
"""The flat end of a loft at an outline, as in `end(s1)`."""
SIDES = ("start", "middle", "end", "left", "right", "above", "below")
"""Which side of the axis a revolve made something on, if one line crosses that and so
makes a side on each: where the line starts, where it ends, or between two crossings. A
circle has no ends, so those are where its halves lie in the sketch. So are those of the
flat ends of the revolve."""
TAGGED = re.compile(
    rf"([a-z]+[0-9]+|{LEDGE}|start|{END})"
    rf"\(([a-z]+[0-9]+(?:-[a-z]+[0-9]+)?|{BACK}|{'|'.join(SIDES)})\)"
)
"""What an extrude calls something on one of its widths, such as `l1(w1)`, and a sweep
what is on a piece of its path, such as `l1(s1)`, or goes round the turn between two, as
in `l1(s1-s2)`. A loft calls the side at a line of one outline `l1(s1)`, and the one
that goes from there to another outline `l1(s1-s2)`. A revolve has one of `SIDES`."""


TIP = "tip"
"""The flat bit that a curve goes on with up to a corner that opens, as in `tip(s1)`, or
`tip(s1(w1))` on a width."""
TIP_OF = re.compile(rf"{TIP}\(([a-z]+[0-9]+(?:\((?:[a-z]+[0-9]+|{BACK})\))?)\)")


def tagged(item: str, tag: str) -> str:
    return f"{item}({tag})" if tag else item


def untagged(item: str) -> tuple[str, str]:
    """`l1(w1)` is l1, on w1."""
    found = TAGGED.fullmatch(item)
    return (found[1], found[2]) if found else (item, "")


def width_ids(file: EcadFile, document: EcadDocument) -> set[str]:
    """Those in use, and those that a name still mentions after they were deleted. A new
    width can't have one of these, or that name would come to mean another face. Another
    document can only mention them on copies of parts. The pieces of paths are in here
    too, as names have them in the same place."""
    texts = [
        text
        for home in file.documents
        for thing in _with_mentions(home)
        for _, key, text in strings(thing.model_dump(warnings=False))
        if key in GEOMETRY and (home is document or is_on_copy(text))
    ]
    mentioned = {
        id
        for text in texts
        for found in TAGGED.finditer(text)
        for id in found[2].split("-")
    }
    return mentioned.union(*(tags_of(step) for step in document.steps))


def tags_of(step: Step) -> list[str]:
    """The ids of its widths, of the pieces of its path, or of what it goes through."""
    if isinstance(step, Extrude):
        return [width.id for width in step.widths or []]
    if isinstance(step, Sweep) and isinstance(step.path, AlongPath):
        return [item.id for item in step.path.items]
    if isinstance(step, Array) and isinstance(step.shape, CurveArray):
        return [item.id for item in step.shape.path]
    if isinstance(step, Loft):
        return [section.id for section in step.sections]
    return []


def is_plane(on: str) -> bool:
    """Whether a sketch on this is on a plane, and not on a face."""
    return on in ORIGIN_PLANES or on.endswith(("/plane", "/ucs"))


def builds(step: Step) -> bool:
    """Whether a step changes a solid. An array of whole parts doesn't, as each copy
    has a step of its own."""
    return not isinstance(step, (Sketch, *MARKERS)) and not repeating.is_of_parts(step)


def is_on_copy(name: str) -> bool:
    """Whether a name has something on a copy of a part in it."""
    return any(found[0].count("/") > 1 for found in MAKER.finditer(name))


def on_copy(step: str, name: str) -> str:
    """What the copy that this step makes calls something on the original:
    `crank-2/bar/l1 & crank-2/bar/top` for `bar/l1 & bar/top`."""
    return MAKER.sub(lambda found: f"{step}/{found[0]}", name)


def from_other(step: str, name: str) -> str:
    """What a combine calls something on a part that is also kept, as there are two of
    it then: `combine-1/from(peg/top)` for `peg/top`."""
    return f"{step}/from({name})"


FROM_OTHER = re.compile(r"from\((.+)\)")


CALLED_COMBINING = {"join": "Join", "cut": "Cut", "intersect": "Intersect"}


def combined(step: Step) -> list[str]:
    """The parts that a step uses on its own one."""
    return [it.part for it in step.others] if isinstance(step, Combine) else []


def used_up(document: EcadDocument, gone: Collection[str] = ()) -> dict[str, Combine]:
    """The parts that a combine has made part of another one, with that step. They are
    only there for the steps before it, and all that is about them rests. `gone` are
    steps that don't count."""
    found: dict[str, Combine] = {}
    for step in document.steps:
        if isinstance(step, Combine) and not step.keep and step.id not in gone:
            for part in combined(step):
                found.setdefault(part, step)
    return found


def whole_of(part: str, used: Mapping[str, Combine]) -> str:
    """The part that this one is a piece of by now, which is itself if nothing used it
    up. `used` is what `used_up` gives."""
    seen: set[str] = set()  # A file by hand could go around in a circle.
    while part in used and part not in seen:
        seen.add(part)
        part = used[part].part
    return part


def within(document: EcadDocument) -> dict[str, set[str]]:
    """For each part, the parts whose faces can be on it by their own names: itself, and
    all that combines have used up for it."""
    found = {part.id: {part.id} for part in document.parts}
    for step in document.steps:
        if isinstance(step, Combine) and not step.keep and step.part in found:
            for part in combined(step):
                found[step.part] |= found.get(part, set())
    return found


def makes_part(step: Step) -> bool:
    """Whether this is what a part starts with."""
    return isinstance(step, (Import, Insert, Mesh)) or (
        isinstance(step, MAKES_SOLID) and step.operation == "new"
    )


def not_an_axis(item: str) -> str:
    """Why a step can't go by the axis of a sketch, as it has no ends to draw."""
    return (
        f"Only what is drawn in the sketch can use its {item}. Draw a construction "
        "line along it and use that, or X, Y or Z if one of those runs the same way."
    )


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
    if isinstance(made, (Fillet, Chamfer)):
        return "face"
    if isinstance(made, Shell):
        # The other side of a wall is what the first side is, a face or an edge.
        behind = BEHIND.fullmatch(name.partition("[")[0].partition("/")[2])
        return kind_of(document, behind[1]) if behind else "face"
    if isinstance(made, Combine):
        found = FROM_OTHER.fullmatch(item)
        return kind_of(document, found[1]) if found else None
    if isinstance(made, (Array, Mirror)):
        copy = repeating.COPY.fullmatch(item)
        return kind_of(document, copy[2]) if copy else None
    if isinstance(made, Insert):
        # What the original calls it. That can be in another document, so this goes by
        # what points are called everywhere.
        own = item[found.end() :] if (found := MAKER.match(item)) else item
        while behind := (
            BEHIND.fullmatch(own)
            or FROM_OTHER.fullmatch(own)
            or repeating.COPY.fullmatch(own)
        ):
            own = MAKER.sub("", behind[behind.re.groups], count=1)
        is_edge = own.startswith("edge ") or re.fullmatch("p[0-9]+", untagged(own)[0])
        return "edge" if is_edge else "face"
    if isinstance(made, Import):
        return "edge" if item.startswith("edge ") else "face"
    sketch = steps.get(drawn_in(made, item) or "") if made else None
    if not isinstance(made, MAKES_SOLID) or not isinstance(sketch, Sketch):
        return None
    if isinstance(made, Loft):
        item, tag = untagged(item)
        if not tag or not {*tag.split("-")} <= {*tags_of(made)}:
            return None
        if item == END:
            return "face"
    tip = TIP_OF.fullmatch(item) if isinstance(made, Extrude) else None
    if tip:
        item = tip[1]
    if isinstance(made, Extrude) and (part := TAGGED.fullmatch(item)):
        if part[2] not in {BACK, *(width.id for width in made.widths or [])}:
            return None
        item = part[1]
        if item == LEDGE:
            return None if tip else "face"
    if isinstance(made, Sweep) and item not in ENDS["sweep"]:
        # Along a path every side is on a piece of it, and along a helix none is.
        item, tag = untagged(item)
        is_along = isinstance(made.path, AlongPath)
        if is_along != bool(tag) or not {*tag.split("-")} <= {"", *tags_of(made)}:
            return None
    if isinstance(made, Revolve):
        item, tag = untagged(item)
        if tag:
            shapes = {shape.id: shape for shape in sketch.shapes}
            by_place = item in ENDS["revolve"] or isinstance(shapes.get(item), Circle)
            fitting = SIDES[3:] if by_place else SIDES[:3]
            is_known = item in shapes or item in ENDS["revolve"]
            return "face" if is_known and tag in fitting else None
    if not tip and any(point.id == item for point in sketch.points):
        return "edge"
    faces = (set() if tip else ENDS[made.kind]) | {shape.id for shape in sketch.shapes}
    return "face" if item in faces else None


BEHIND = re.compile(r"(?:inside|outside)\((.+)\)")
"""What a shell calls the other side of a wall, such as `inside(plate/l1)`."""


WITH_PLACE = re.compile(r".+ at( -?[0-9.]+){3} size [0-9.]+")
"""A name that an import gives a face when its surface alone isn't enough, such as
`flat z 4 at 10 20 4 size 25`."""


type Age = tuple[int, bool, str, bool, str]
OF_SIDE = re.compile(rf"\((?:{'|'.join(SIDES)})\)")
WITH_SIDE = re.compile(
    rf"((?:[a-z0-9-]+/)+(?:[a-z]+[0-9]+|start|end)){OF_SIDE.pattern}"
)
"""Something that says its side of an axis, such as the `knob/l1(start)` in
`round/side(knob/l1(start)+knob/l2)`."""


def without_sides(name: str, every: Iterable[Iterable[str]]) -> str:
    """The name without the sides of an axis that nothing says any more, given the names
    of all faces of a part. A line that no longer crosses the axis has only one side, so
    `knob/l1(start)` is just `knob/l1` then."""
    if not OF_SIDE.search(name):
        return name
    with_side = {
        found[1]
        for names in every
        for one in names
        for found in WITH_SIDE.finditer(one)
    }
    return WITH_SIDE.sub(
        lambda found: found[0] if found[1] in with_side else found[1], name
    )


def is_of_axis(name: str, step: str) -> bool:
    """Whether a face is called this by a step, after a line of its sketch, or after the
    side of an axis that it has of one."""
    plain = re.escape(step) + rf"/(?:[a-z]+[0-9]+|start|end)(?:{OF_SIDE.pattern})?"
    return re.fullmatch(plain, name) is not None


def age(name: str, steps: Sequence[str]) -> Age:
    """Sorts the names of faces and edges by the step that made them, given all steps in
    order, and those with an id before those that people gave. The longest name that an
    import gave comes first, as it only gives one where the others don't do. So does one
    that says the side of the axis: it stays right when a turn gets smaller, and one
    face comes apart into two."""
    step, _, own = name.partition("/")
    if nested := MAKER.match(own):  # on a copy, which knows the steps of the original
        inner, own = f"{step}/{nested[0][:-1]}", own[nested.end() :]
        step = inner if inner in steps else step
    place = steps.index(step) if step in steps else -1
    while other := FROM_OTHER.fullmatch(own):
        own = other[1].partition("/")[2]
    if tip := TIP_OF.fullmatch(own):
        own = tip[1]
    has_id = re.fullmatch("top|bottom|start|end|[a-z]+[0-9]+", own)
    is_best = has_id or TAGGED.fullmatch(own) or WITH_PLACE.fullmatch(own)
    plain = OF_SIDE.sub("", name)
    return place, not is_best, plain, plain == name, name


def in_order(text: str, steps: Sequence[str]) -> str:
    """A name with what is inside `side(...)` and `corner(...)` from old to new again,
    after something in there got another id. See `all_steps` for `steps`."""
    start = re.search(r"/(side|corner)[(]", text)
    if not start:
        return text
    inside, depth, at = [""], 1, start.end()
    while at < len(text):
        sign = text[at]
        depth += (sign == "(") - (sign == ")")
        if not depth:
            break
        if sign == "+" and depth == 1:
            inside.append("")
        else:
            inside[-1] += sign
        at += 1
    names = [in_order(name, steps) for name in inside]
    sorted_names = sorted(names, key=lambda name: age(name, steps))
    return text[: start.end()] + "+".join(sorted_names) + in_order(text[at:], steps)


def lean_problem(toward_x: float, toward_y: float) -> str | None:
    """Why a plane can't lean this far, if it can't."""
    furthest = max(abs(toward_x), abs(toward_y))
    if toward_x and toward_y and furthest >= 90:
        return "To lean both ways, each angle has to be between -90 and 90 degrees."
    return "This has to be from -180 to 180 degrees." if furthest > 180 else None


CALLED = {"plane": "plane", "axis": "axis", "point": "point", "ucs": "UCS"}


class _Checker:
    """Checks the names that say where a sketch, plane, axis, point or UCS is."""

    def __init__(self, document: EcadDocument) -> None:
        self._document = document
        self._steps = {step.id: step for step in document.steps}

    def _maker(self, on: str) -> tuple[Step | None, str]:
        id, _, item = on.partition("/")
        return self._steps.get(id), item

    def _wrong_kind(self, on: str, where: str, *fine: str) -> Iterator[Problem]:
        """Only a plane has a /plane, and so on. `fine` is what would do here."""
        step, item = self._maker(on)
        if isinstance(step, MARKERS) and item != step.kind:
            message = f"is {_a(CALLED[step.kind])}, so write"
            yield Problem(where, f'"{step.id}" {message} "{step.id}/{step.kind}".')
        elif isinstance(step, MARKERS) and step.kind not in fine:
            message = f"{_a(CALLED[step.kind]).capitalize()} doesn't fit here."
            yield Problem(where, f"{message} Pick another.")
        elif isinstance(step, Insert) and item.rpartition("/")[2] in CALLED:
            message = (
                "Planes, axes, points and coordinate systems don't come along with"
            )
            yield Problem(where, f"{message} a copy of a part. Pick something on it.")
        elif item in CALLED and step and not isinstance(step, MARKERS):
            yield Problem(
                where, f'"{step.id}" isn\'t {_a(CALLED[item])}. Pick another.'
            )

    def sketch_on(self, on: str, where: str) -> Iterator[Problem]:
        yield from self._wrong_kind(on, where, "plane", "ucs")

    def flat(self, on: str, where: str) -> Iterator[Problem]:
        yield from self._wrong_kind(on, where, "plane", "ucs")
        if isinstance(self._maker(on)[0], Sketch) or self._is_edge(on):
            yield Problem(where, f'"{on}" isn\'t flat. Pick a plane or a flat face.')

    def straight(self, on: str, where: str) -> Iterator[Problem]:
        yield from self._wrong_kind(on, where, "axis", "ucs")
        yield from self._drawn(on, where, Line, Arc, Circle)

    def path(self, on: str, where: str) -> Iterator[Problem]:
        """Something that a sweep can go along."""
        yield from self._wrong_kind(on, where)
        step, item = self._maker(on)
        if isinstance(step, Sketch):
            there = [shape.id for shape in step.shapes]
            if item in SKETCH_AXES:
                yield Problem(where, not_an_axis(item))
            elif item not in there:
                message = f'Sketch "{step.id}" has no line or curve "{item}".'
                yield Problem(where, f"{message} {instead(item, there)}")
        elif kind_of(self._document, on) == "face":
            message = f'"{on}" is a face. Pick an edge, or a line of a sketch.'
            yield Problem(where, message)

    def direction(self, on: str, where: str) -> Iterator[Problem]:
        yield from self._wrong_kind(on, where, "plane", "axis", "ucs")
        yield from self._drawn(on, where, Line, Arc, Circle)

    def point(self, ref: PointRef, where: str) -> Iterator[Problem]:
        on, where = ref.on, f"{where}/on"
        step, item = self._maker(on)
        if on == "origin":
            if ref.kind != "point":
                yield Problem(where, "The origin is a point, so its kind is point.")
            return
        if ref.kind == "point":
            yield from self._wrong_kind(on, where, "plane", "point", "ucs")
            if isinstance(step, Sketch):
                points = [point.id for point in step.points]
                if item not in points:
                    message = f'Sketch "{step.id}" has no point "{item}".'
                    yield Problem(where, f"{message} {instead(item, points)}")
            elif isinstance(step, (*MAKES_SOLID, Insert)):
                message = "To use something on a part, say which kind it is: corner, "
                yield Problem(where, message + "middle or center.")
            return
        if isinstance(step, MARKERS):
            message = "Only something on a part or in a sketch has a"
            yield Problem(where, f'{message} {ref.kind}. For "{on}", use point.')
        elif isinstance(step, Sketch):
            if ref.kind == "corner":
                message = "Only parts have corners. In a sketch, use a point."
                yield Problem(where, message)
            fine = {"middle": (Line,), "center": (Arc, Circle)}.get(ref.kind, ())
            if fine:
                yield from self._drawn(on, where, *fine)
        elif step and ref.kind == "corner" and " & " not in on:
            message = "A corner is named by all the faces that meet there."
            yield Problem(where, message)
        elif step and ref.kind == "middle" and not self._is_edge(on, missing=True):
            yield Problem(where, "Only a straight edge or line has a middle here.")

    def _is_edge(self, on: str, missing: bool = False) -> bool:
        kind = kind_of(self._document, on)
        return kind == "edge" or (missing and kind is None)

    def _drawn(
        self, on: str, where: str, *fine: type[Line | Arc | Circle]
    ) -> Iterator[Problem]:
        """Whether a name of something in a sketch is there, and of the right kind."""
        step, item = self._maker(on)
        if not isinstance(step, Sketch):
            return
        if item in SKETCH_AXES:
            yield Problem(where, not_an_axis(item))
            return
        there = [shape.id for shape in step.shapes if isinstance(shape, fine)]
        if item not in there:
            names = {Line: "straight line", Arc: "arc", Circle: "circle"}
            what = quoted(names[kind] for kind in fine).replace('"', "")
            message = f'Sketch "{step.id}" has no {what} "{item}".'
            other = next((shape for shape in step.shapes if shape.id == item), None)
            if isinstance(other, Curve):
                ways = ["Make it straight again"] if Line in fine else []
                ways += [f"use {quoted(there)}"] if there else []
                hint = f" {', or '.join(ways)}." if ways else ""
                message = f'"{item}" in sketch "{step.id}" is a curve now, and this'
                yield Problem(where, f"{message} needs {_a(what)}.{hint}")
                return
            yield Problem(where, f"{message} {instead(item, there)}")

    def marker(self, step: Marker, path: str) -> Iterator[Problem]:
        here = f"{path}/place"
        place = step.place
        if isinstance(place, LeanPlace):
            yield from self._lean(place, here)
            return
        if isinstance(place, PointRef):
            yield from self.point(place, here)
            return
        if isinstance(place, UcsPlace):
            yield from self.ucs(place, here)
            return
        match place:
            case MiddlePlace() | MeetingAxis():
                yield from self._pair(place.between, here)
            case ThroughPlace() | ThroughAxis():
                for index, ref in enumerate(place.through, 1):
                    yield from self.point(ref, f"{here}/through/item {index}")
            case SquarePlace():
                yield from self.straight(place.on, f"{here}/on")
                yield from self.point(place.through, f"{here}/through")
            case SquareAxis():
                yield from self.flat(place.on, f"{here}/on")
                yield from self.point(place.through, f"{here}/through")
            case AlongAxis():
                yield from self.straight(place.on, f"{here}/on")
            case MeasuredPoint():
                yield from self.flat(place.on, f"{here}/on")
            case MeetingPoint():
                yield from self.straight(place.on, f"{here}/on")
                yield from self.direction(place.through, f"{here}/through")
            case TouchingPlace():
                source, _ = self._maker(place.on)
                if isinstance(source, (Sketch, *MARKERS)) or self._is_edge(place.on):
                    message = f'"{place.on}" isn\'t a round face. Pick another.'
                    yield Problem(f"{here}/on", message)

    def ucs(self, place: UcsPlace, here: str) -> Iterator[Problem]:
        yield from self.point(place.at, f"{here}/at")
        yield from self._ways(place, here)

    def _ways(self, place: UcsPlace | JointPlace, here: str) -> Iterator[Problem]:
        for name, on in (("z", place.z), ("x", place.x)):
            if on is not None:
                yield from self.direction(on, f"{here}/{name}")

    def _pair(self, between: Sequence[str], here: str) -> Iterator[Problem]:
        for index, on in enumerate(between, 1):
            yield from self.flat(on, f"{here}/between/item {index}")
        if between[0] == between[1]:
            yield Problem(f"{here}/between", "This needs two different ones.")

    def seat(self, place: JointPlace, here: str) -> Iterator[Problem]:
        """One place of a joint."""
        if (place.at is None) == (place.between is None):
            yield Problem(here, "Say where this is with either at or between.")
        if place.at is not None:
            yield from self.point(place.at, f"{here}/at")
        if place.between is not None:
            yield from self._pair(place.between, here)
        yield from self._ways(place, here)

    def side(self, side: RelationshipSide, here: str) -> Iterator[Problem]:
        if side.on is not None:
            yield from self.direction(side.on, f"{here}/on")
        if side.at is not None:
            yield from self.point(side.at, f"{here}/at")
        if side.between is not None:
            yield from self._pair(side.between, here)

    def _lean(self, place: LeanPlace, here: str) -> Iterator[Problem]:
        yield from self._wrong_kind(place.on, f"{here}/on", "plane", "ucs")
        yield from self._drawn(place.on, f"{here}/on", Line)
        source, _ = self._maker(place.on)
        kind = "face" if is_plane(place.on) or isinstance(source, Sketch) else None
        kind = kind or kind_of(self._document, place.on)
        if kind == "edge" and place.face is None:
            message = "An edge lies between two faces. Say which one to measure from."
            yield Problem(f"{here}/face", message)
        elif kind == "face" and place.face is not None:
            yield Problem(f"{here}/face", "Only an edge needs this. Leave it out.")
        # What a formula gives is only known later.
        x, y = (
            0 if isinstance(it, str) else it for it in (place.toward_x, place.toward_y)
        )
        if wrong := lean_problem(x, y):
            yield Problem(here, wrong)


def _a(name: str) -> str:
    return f"{'an' if name[0] in 'aeio' else 'a'} {name}"


def check_document(document: EcadDocument) -> list[Problem]:
    """What `check` finds in one document, apart from ids that are there twice."""
    data = document.model_dump(warnings=False)
    return [*_check_document(document, data)]


def _check_document(document: EcadDocument, data: Json) -> Iterator[Problem]:
    """`data` is what `model_dump` gives for it, as making that takes a while."""
    path = f"documents/{document.id}"
    parts = {part.id for part in document.parts}
    steps = {step.id: step for step in document.steps}
    checker = _Checker(document)
    earlier: set[str] = set()
    made: set[str] = set()
    used: dict[str, Combine] = {}
    # Steps that make a part which isn't there. The others in it are fine.
    lost = {
        step.part
        for step in document.steps
        if isinstance(step, MAKES_SOLID) and step.operation == "new"
    } - parts

    for step, its_data in zip(document.steps, data["steps"], strict=True):
        here = f"{path}/steps/{step.id}"
        texts = [*strings(its_data, here)]
        for where, key, text in texts:
            if key in GEOMETRY:
                yield from _check_name(document, text, where)
            for id in steps_used(key, text):
                if id not in steps:
                    message = f'There is no step "{id}". {instead(id, sorted(earlier))}'
                    yield Problem(where, message)
                elif id not in earlier:
                    yield Problem(where, _too_late(id, step.id, steps))
        earlier.add(step.id)

        if step.part is not None and step.part not in parts:
            message = f'There is no part "{step.part}". {_no_part(step.part, document)}'
            yield Problem(f"{here}/part", message)
        elif isinstance(step, MAKES_SOLID) and step.operation == "new":
            if step.part in made:
                message = f'Part "{step.part}" is already made. Use "add" instead.'
                yield Problem(f"{here}/operation", message)
            made.add(step.part)
        elif isinstance(step, (Import, Mesh)):
            if step.part in made:
                message = f'Part "{step.part}" is already made, and an import makes a '
                yield Problem(f"{here}/part", f"{message}part of its own.")
            made.add(step.part)
        elif isinstance(step, Insert):
            if step.part in made:
                message = f'Part "{step.part}" is already made, and an inserted part '
                yield Problem(f"{here}/part", f"{message}is one of its own.")
            made.add(step.part)
        elif builds(step) and step.part not in made and not lost:
            yield Problem(f"{here}/part", _not_made(step, document))
        if builds(step) and step.part in used:
            by = used[step.part]
            message = f'Part "{step.part}" is used up by "{by.id}" before this. Build '
            yield Problem(f"{here}/part", f'{message}on part "{by.part}" instead.')
        if isinstance(step, Combine):
            yield from _check_combine(document, step, made, lost, used, here)
            if not step.keep:
                used |= {it: step for it in combined(step) if it not in used}

        if isinstance(step, Sketch):
            yield from checker.sketch_on(step.on, f"{here}/on")
            used_by = {it.kind for it in document.steps if _is_from(it, step.id)}
            before = {id: steps[id] for id in earlier}
            yield from _check_sketch(step, here, used_by | ALWAYS, texts, before)
        elif isinstance(step, MARKERS):
            yield from checker.marker(step, here)
        elif isinstance(step, FROM_SKETCH):
            if isinstance(step, Revolve):
                yield from checker.straight(step.axis, f"{here}/axis")
            elif isinstance(step, Sweep):
                yield from _check_path(step, checker, f"{here}/path")
            else:
                yield from _check_widths(step, here)
                yield from _check_end_size(step, here)
            sketch = steps.get(step.sketch)
            if (
                isinstance(step, Extrude)
                and isinstance(sketch, Sketch)
                and step.about is not None
                and (problem := about_problem(step.about, sketch))
            ):
                yield Problem(f"{here}/about", problem)
            yield from _check_drawn(step, steps, here)
        elif isinstance(step, Loft):
            yield from _check_loft(step, steps, checker, here)
        elif isinstance(step, (Fillet, Chamfer)):
            yield from _check_blend(document, step, here)
        elif isinstance(step, Shell):
            yield from _check_shell(document, step, here)
        elif isinstance(step, Thread):
            yield from _check_thread(document, step, here)
        elif isinstance(step, Array):
            yield from _check_array(document, step, steps, checker, here)
        elif isinstance(step, Mirror):
            yield from _check_repeats(step, steps, here)
            yield from checker.flat(step.across, f"{here}/across")
        elif isinstance(step, Insert):
            yield from _check_array_copy(document, step, steps, here)
            if step.across is not None:
                yield from checker.flat(step.across, f"{here}/across")
            if step.across is not None and step.array is not None:
                message = "A copy in an array can't be mirrored too. Mirror the "
                message += "original, or take one of the two out."
                yield Problem(f"{here}/across", message)

    for part in document.parts:
        if wrong := place_problem(part, f"{path}/parts/{part.id}/place"):
            yield wrong

    inside = within(document) if document.joints else {}
    for joint in document.joints:
        there = f"{path}/joints/{joint.id}"
        yield from _check_joint(document, checker, joint, inside, there)
    for group in document.rigid_groups or []:
        yield from _check_group(document, group, f"{path}/rigid_groups/{group.id}")
    for camera in document.cameras or []:
        for name, message in camera_problems(camera):
            yield Problem(f"{path}/cameras/{camera.id}/{name}", message)


def camera_problems(camera: Camera) -> Iterator[tuple[str, str]]:
    """The fields of a camera that can't be right, with what is wrong."""
    if math.dist(camera.at, camera.look_at) < CLOSEST:
        message = "A camera has to look at another place than where it is"
        yield "look_at", f"{message}, at least {CLOSEST} mm away."
    if max(camera.shape) > WIDEST * min(camera.shape):
        message = f"A camera's picture can't be more than {WIDEST} times as wide as "
        yield "shape", f"{message}high, or as high as wide."


# Copies of parts


def homes_of(file: EcadFile) -> dict[str, EcadDocument]:
    """The document that each part is in."""
    return {part.id: home for home in file.documents for part in home.parts}


def inserts_in(file: EcadFile) -> list[tuple[EcadDocument, Insert]]:
    """Every step that makes a copy of a part, with its document."""
    return [
        (document, step)
        for document in file.documents
        for step in document.steps
        if isinstance(step, Insert)
    ]


def mesh_parts(file: EcadFile) -> set[str]:
    """The parts that are a mesh, from an STL or OBJ file, and the copies of those."""
    found = {
        step.part
        for document in file.documents
        for step in document.steps
        if isinstance(step, Mesh)
    }
    waiting = [step for _, step in inserts_in(file)] if found else []
    while new := {step.part for step in waiting if step.original in found} - found:
        found |= new
    return found


def _check_meshes(file: EcadFile) -> Iterator[Problem]:
    """Whatever is done with a mesh that only works on an exact part. `works.json` says
    what that is, and why."""
    meshes = mesh_parts(file)
    if not meshes:
        return
    called = {part.id: part.name for home in file.documents for part in home.parts}

    def refused(part: str, row: str) -> str:
        return works.refusal(called.get(part, part), row)

    for document in file.documents:
        path = f"documents/{document.id}"
        # The part of each step that makes a mesh, as names on it start with that step.
        makers = {
            step.id: step.part
            for step in document.steps
            if isinstance(step, (Mesh, Insert)) and step.part in meshes
        }
        for step in document.steps:
            here = f"{path}/steps/{step.id}"
            if step.part in meshes and builds(step) and step.id not in makers:
                row = works.row_of("steps", step.kind)
                yield Problem(f"{here}/part", refused(step.part, row))
            if isinstance(step, Insert):
                if step.across is not None and step.original in meshes:
                    row = works.row_of("steps", "insert/across")
                    yield Problem(f"{here}/across", refused(step.original, row))
            elif isinstance(step, Combine):
                for number, id in enumerate(combined(step), 1):
                    if id in meshes:
                        where = f"{here}/others/item {number}/part"
                        yield Problem(where, refused(id, "combine"))
            elif isinstance(step, Array):
                for number, id in enumerate(step.parts or (), 1):
                    if id in meshes:
                        where = f"{here}/parts/item {number}"
                        yield Problem(where, refused(id, "array"))
            for where, key, text in strings(step.model_dump(warnings=False), here):
                for id in steps_used(key, text):
                    if id in makers and id != step.id:
                        field = where.removeprefix(f"{here}/").partition("/")[0]
                        row = works.row_of_field(step.kind, field)
                        yield Problem(where, refused(makers[id], row))
        for joint in document.joints:
            for id in joint.parts:
                if id in meshes:
                    row = works.row_of("joints", joint.kind)
                    where = f"{path}/joints/{joint.id}/parts"
                    yield Problem(where, refused(id, row))


def all_steps(document: EcadDocument, homes: Mapping[str, EcadDocument]) -> list[str]:
    """Every step that made something in a document, in order and as it is called there:
    after the step of a copy come those of the original, such as `crank-2/crank-bar`.
    `homes` has the document of each part."""
    pieces: dict[int, dict[str, set[str]]] = {}
    known: dict[str, list[str]] = {}

    def behind(original: str, copied: tuple[str, ...]) -> list[str]:
        """The steps that made a part, as they are called there."""
        home = homes.get(original)
        if home is None or original in copied:
            return []
        if original not in known:
            if id(home) not in pieces:
                pieces[id(home)] = within(home)
            parts = pieces[id(home)].get(original, set())
            own = [it for it in home.steps if it.part in parts and builds(it)]
            known[original] = named(own, (*copied, original))
        return known[original]

    def named(steps: Iterable[Step], copied: tuple[str, ...]) -> list[str]:
        found: list[str] = []
        for step in steps:
            found.append(step.id)
            if isinstance(step, Insert):
                found += [f"{step.id}/{id}" for id in behind(step.original, copied)]
        return found

    return named(document.steps, ())


def free_part_name(document: EcadDocument, name: str) -> str:
    """This name, or the next one after it if a part of the document has it already:
    Bar 2 for Bar, and Bar 3 for Bar 2."""
    taken = {part.name for part in document.parts}
    if name not in taken:
        return name
    stem, number = split_name(name)
    names = (f"{stem} {n}" for n in count(number + 1))
    return next(it for it in names if it not in taken)


def split_name(name: str) -> tuple[str, int]:
    """Bar and 2 for "Bar 2", and Bar and 1 for "Bar"."""
    found = NUMBERED.fullmatch(name)
    return (found[1], int(found[2])) if found else (name, 1)


NUMBERED = re.compile(r"(.*[^ ]) +([0-9]{1,6})", re.DOTALL)


def called_on_copies(
    file: EcadFile, part: str, step: str
) -> Iterator[tuple[EcadDocument, str]]:
    """What every copy of a part has in front of what this step of the original made,
    such as `crank-2/crank-bar`, with the document that the copy is in."""
    waiting, done = [(part, step)], {part}
    while waiting:
        original, called = waiting.pop()
        for document in file.documents:
            for by in document.steps:  # That part has those faces from there on.
                if original in combined(by) and by.part and by.part not in done:
                    done.add(by.part)
                    waiting.append((by.part, called))
        for document in file.documents:
            for it in document.steps:
                if not isinstance(it, Insert) or it.original != original:
                    continue
                yield document, f"{it.id}/{called}"
                if it.part not in done:
                    done.add(it.part)
                    waiting.append((it.part, f"{it.id}/{called}"))


def _check_copies(file: EcadFile) -> Iterator[Problem]:
    from everydaycad.order import circles  # That goes by what is in here.

    inserts = inserts_in(file)
    if not inserts:
        return
    homes, wrong = homes_of(file), circles(file)
    for document, step in inserts:
        where = f"documents/{document.id}/steps/{step.id}/original"
        if step.original not in homes:
            message = f'The part that this is a copy of, "{step.original}", isn\'t in '
            message += "this file any more. Pick another one, or take this one out."
            yield Problem(where, message)
        elif message := wrong.get((document.id, step.id)):
            yield Problem(where, message)


def _check_joint(
    document: EcadDocument,
    checker: _Checker,
    joint: Joint,
    inside: Mapping[str, Collection[str]],
    here: str,
) -> Iterator[Problem]:
    """`inside` is what `within` gives."""
    parts = {part.id for part in document.parts}
    for part in joint.parts:
        if part not in parts:
            message = f'There is no part "{part}". {_no_part(part, document)}'
            yield Problem(f"{here}/parts", message)
    if joint.parts[0] == joint.parts[1]:
        message = f"{'This' if isinstance(joint, Relationship) else 'A joint'} needs"
        yield Problem(f"{here}/parts", f"{message} two different parts.")

    steps = {step.id: step for step in document.steps}
    is_related = isinstance(joint, Relationship)
    places = (joint.sides if is_related else joint.places) or []
    called = "relationship" if is_related else "joint"
    for number, place in enumerate(places, 1):
        there = f"{here}/{'sides' if is_related else 'places'}/item {number}"
        own = joint.parts if len(places) == 1 else (joint.parts[number - 1],)
        on_own = {it for part in own for it in inside.get(part, ())}
        for where, key, text in strings(place.model_dump(warnings=False), there):
            if key not in GEOMETRY:
                continue
            yield from _check_name(document, text, where)
            # What is inside of `from(...)` is on another part.
            outer = steps_used(key, re.sub(r"/from\(.*?(?= & |$)", "/from", text))
            for id in steps_used(key, text):
                step = steps.get(id)
                if step is None:
                    near = instead(id, [it for it in steps if steps[it].part in own])
                    yield Problem(where, f'There is no step "{id}". {near}')
                elif builds(step) and id in outer and step.part not in on_own:
                    message = f'"{text}" is on part "{step.part}". This side of the'
                    names = '" or "'.join(own)
                    message += f' {called} is part "{names}". Pick something on that.'
                    yield Problem(where, message)
        if isinstance(place, RelationshipSide):
            yield from checker.side(place, there)
        else:
            yield from checker.seat(place, there)
    if is_related:
        yield from _check_relationship(joint, here)
        return

    if isinstance(joint, CustomJoint):
        yield from _check_custom(joint, here)
        return
    yield from _check_limits(joint, here)
    yield from _check_ways(joint, here)
    if not isinstance(joint, Revolute):
        return
    is_plain = joint.at is not None and joint.direction is not None
    is_mixed = joint.at is not None or joint.direction is not None
    if places and is_mixed:
        message = "Give its places, or a line with at and direction, but not both."
        yield Problem(here, message)
    elif not places and not is_plain:
        message = "This joint is nowhere. Give it places, or both at and direction."
        yield Problem(here, message)
    if joint.direction is not None and not any(joint.direction):
        message = "This points nowhere. At least one number can't be 0."
        yield Problem(f"{here}/direction", message)


def _check_custom(joint: CustomJoint, here: str) -> Iterator[Problem]:
    """There is one way to write each joint, so this can't be one that has a name."""
    slides = joint.slides or ()
    for way in _repeated(slides):
        yield Problem(f"{here}/slides", f"{way} is in it twice. Keep one.")
    if is_all_free(slides, joint.turns_around):
        yield Problem(here, "This leaves everything free, so it holds nothing.")
    elif it := named(slides, joint.turns_around):
        more = [f'kind "{it.kind}"']
        more += [f'z_is "{it.z_is}"'] if it.z_is != "z" else []
        more += [f'x_is "{it.x_is}"'] if it.x_is != "x" else []
        message = f"This has a name: {it.kind}. Write it with {' and '.join(more)},"
        yield Problem(here, f"{message} and without slides and turns_around.")


def _check_ways(joint: Revolute | OtherJoint, here: str) -> Iterator[Problem]:
    if joint.z_is != "z":
        if joint.kind in {"rigid", "ball"}:
            message = f"A {joint.kind} joint is the same all ways round. Leave it out."
            yield Problem(f"{here}/z_is", message)
        elif isinstance(joint, Revolute) and joint.at is not None:
            message = "This turns around its direction. Leave it out."
            yield Problem(f"{here}/z_is", message)
    if isinstance(joint, Revolute):
        return
    if joint.kind != "pin-slot":
        if joint.x_is != "x":
            yield Problem(f"{here}/x_is", "Only a pin-slot has this. Leave it out.")
    elif joint.x_is == joint.z_is:
        message = "It can't slide along the line that it turns around. Set x_is to"
        yield Problem(f"{here}/x_is", f"{message} another direction than z_is.")


def _check_relationship(joint: Relationship, here: str) -> Iterator[Problem]:
    """What shows without looking at the parts. `relating.py` says the rest."""
    for number, side in enumerate(joint.sides, 1):
        where = f"{here}/sides/item {number}"
        if [side.on, side.at, side.between].count(None) != 2:
            yield Problem(where, "Say what this is with one of on, at or between.")
        elif side.between is not None and joint.kind != "center":
            yield Problem(f"{where}/between", "Only center has something in between.")
        elif side.at is not None and joint.kind in {"angle", "tangent"}:
            message = "A point has no direction, and is never round. Use on."
            yield Problem(f"{where}/at", message)
    if joint.kind == "angle" and joint.angle is None:
        yield Problem(here, "Say how big the angle is, with angle.")
    if joint.kind != "angle" and joint.angle is not None:
        yield Problem(f"{here}/angle", "Only a relationship of kind angle has one.")
    if joint.kind in {"angle", "center"} and joint.offset != 0:
        yield Problem(f"{here}/offset", "Only align and tangent have an offset.")


def _check_group(
    document: EcadDocument, group: RigidGroup, here: str
) -> Iterator[Problem]:
    there = {part.id for part in document.parts}
    for id in dict.fromkeys(group.parts):
        if id not in there:
            yield Problem(f"{here}/parts", _no_part(id, document))
    if len({*group.parts}) < 2:
        yield Problem(f"{here}/parts", "It needs at least two parts to hold together.")
    for id in _repeated(group.parts):
        yield Problem(f"{here}/parts", f'Part "{id}" is in it twice. Keep one.')


def limits_of(joint: Joint) -> dict[str, Limits]:
    """What the file says about where it stops, by the name of the field."""
    if isinstance(joint, (CustomJoint, Relationship)):
        return {}
    slides = None if isinstance(joint, Revolute) else joint.slide_limits
    both = {"limits": joint.limits, "slide_limits": slides}
    return {field: limits for field, limits in both.items() if limits is not None}


def _check_limits(joint: Joint, here: str) -> Iterator[Problem]:
    for name, limits in limits_of(joint).items():
        where, low, high = f"{here}/{name}", limits.min, limits.max
        if joint.kind not in (TURNS if name == "limits" else SLIDES):
            does = "turn around one line" if name == "limits" else "slide one way"
            message = f"A {joint.kind} joint doesn't {does}, so it can't have these."
            yield Problem(where, message)
        elif low is None and high is None:
            yield Problem(where, "Say where it stops, with min and max.")
        elif name == "limits" and (low is None or high is None):
            message = "Give both min and max. A turn that only stops one way would"
            yield Problem(where, f"{message} come round to the other side.")
        elif not (isinstance(low, str) or isinstance(high, str)) and (
            low is not None and high is not None and low > high
        ):
            yield Problem(where, TURNED_ROUND)


def grounded(document: EcadDocument) -> list[str]:
    """The parts that stay where they are when joints move the others."""
    parts = document.parts
    chosen = [part.id for part in parts if part.grounded]
    if not chosen and parts and parts[0].grounded is not False:
        chosen = [parts[0].id]
    used = used_up(document)
    if not used:
        return chosen
    # What a combine used up holds the part that it is in now, unless that says no.
    no = {part.id for part in parts if part.grounded is False}
    found = {
        whole_of(id, used)
        for id in chosen
        if whole_of(id, used) == id or whole_of(id, used) not in no
    }
    return [part.id for part in parts if part.id in found]


def bodies(document: EcadDocument) -> dict[str, str]:
    """For every part, the first one of all that rigid groups hold together with it,
    which is itself if none does. Groups that share a part hold together as one."""
    order = [part.id for part in document.parts]
    first = {id: id for id in order}
    used = used_up(document)
    for group in document.rigid_groups or []:
        held = {first[id] for id in group.parts if id in first and id not in used}
        if len(held) > 1:
            least = min(held, key=order.index)
            first = {id: least if on in held else on for id, on in first.items()}
    return first


def staying(document: EcadDocument) -> set[str]:
    """The parts that stay where they are when joints move the others: the grounded
    ones, and all that rigid groups hold together with one of those."""
    first = bodies(document)
    held = {first[id] for id in grounded(document)}
    return {id for id, on in first.items() if on in held}


def groups_with(document: EcadDocument, parts: Collection[str]) -> list[RigidGroup]:
    """The rigid groups that hold these parts together: the one that has them all, or
    all those that do it by sharing parts. Empty if nothing does."""
    first = bodies(document)
    if len({first.get(id, id) for id in parts}) > 1:
        return []
    groups = document.rigid_groups or []
    if one := next((it for it in groups if {*parts} <= {*it.parts}), None):
        return [one]
    held = {first[id] for id in parts if id in first}
    return [it for it in groups if any(first.get(id) in held for id in it.parts)]


def _no_part(id: str, document: EcadDocument) -> str:
    called = [part.id for part in document.parts if part.name == id]
    if called:
        return f"That is a name. Use the id: {', '.join(called)}."
    there = [part.id for part in document.parts]
    return f"{instead(id, there)} Or add it to the parts."


def _too_late(id: str, user: str, steps: Mapping[str, Step]) -> str:
    """Why a step can't use one that comes later, or itself."""
    if id == user:
        return "A step can't use itself. Use something that was made before it."
    # What the later one needs, and so on, until it gets back to this one.
    came_from = {id: user}
    waiting = [id]
    while waiting:
        at = waiting.pop(0)
        for need in sorted(uses(steps[at])) if at in steps else ():
            if need == user:
                way = [at]
                while way[-1] != id:
                    way.append(came_from[way[-1]])
                circle = " needs ".join([user, *reversed(way), user])
                message = f"Going in circles: {circle}. Build this on something else"
                return f"{message} that comes first, such as XY."
            if need not in came_from:
                came_from[need] = at
                waiting.append(need)
    message = f'Step "{id}" has to come before the step that uses it. Move it up in'
    return f"{message} the list, or use something that comes earlier."


def _not_made(step: Step, document: EcadDocument) -> str:
    """Why a step has nothing to add to or cut."""
    message = f'No earlier step makes part "{step.part}".'
    later = [
        it.id
        for it in document.steps
        if (isinstance(it, (Import, Insert, Mesh)) and it.part == step.part)
        or (
            isinstance(it, MAKES_SOLID)
            and (it.operation, it.part) == ("new", step.part)
        )
    ]
    if later:
        return f'{message} "{later[0]}" does, so move that one up.'
    if isinstance(step, MAKES_SOLID) and step.operation == "add":
        return f'{message} Use "new" as the operation to make it here.'
    return f'{message} The first one needs the operation "new".'


def place_problem(part: Part, where: str) -> Problem | None:
    """What is wrong with where a part is, if anything."""
    return _turned_wrong(part.place, where)


def _turned_wrong(place: PartPlace | None, where: str) -> Problem | None:
    turned = place.turned if place else None
    if turned and not any(turned.around):
        message = "This points nowhere, as x, y and z are all 0. To turn it around z, "
        message += "give [0, 0, 1]."
        return Problem(f"{where}/turned/around", message)
    return None


STEEPEST = 89  # degrees


def taper_problem(angle: float) -> str | None:
    if abs(angle) > STEEPEST:
        return f"A taper has to be from -{STEEPEST} to {STEEPEST} degrees."
    return None


MOST_SIZE = 1000  # percent


def end_size_problem(percent: float) -> str | None:
    if not 1 <= percent <= MOST_SIZE:
        return f"An end size has to be from 1 to {MOST_SIZE} percent."
    return None


def about_problem(about: str, sketch: Sketch) -> str | None:
    """What an extrude scales about has to be a point of its own sketch."""
    points = [f"{sketch.id}/{point.id}" for point in sketch.points]
    if about in points:
        return None
    message = f'It can only scale about a point of its own sketch, not "{about}". '
    return message + instead(about, points)


def _check_end_size(step: Extrude, here: str) -> Iterator[Problem]:
    if step.end_size is None:
        if step.about is not None:
            message = "Only an extrude with an end size scales about a point. Give it "
            yield Problem(f"{here}/about", message + "one, or take this out.")
        return
    if step.taper:
        message = "An extrude has a taper or an end size, but not both. Take one out."
        yield Problem(f"{here}/end_size", message)
    if not isinstance(step.end_size, str) and (
        wrong := end_size_problem(step.end_size)
    ):
        yield Problem(f"{here}/end_size", wrong)


def _check_widths(step: Extrude, here: str) -> Iterator[Problem]:
    if not isinstance(step.taper, str) and (wrong := taper_problem(step.taper or 0)):
        yield Problem(f"{here}/taper", wrong)
    widths = step.widths or []
    for id in _repeated(width.id for width in widths):
        yield Problem(f"{here}/widths", f'Two widths have the id "{id}". Change one.')
    for width in widths:
        there = f"{here}/widths/{width.id}"
        if width.out is not None and width.diameter is not None:
            message = "Give how far out it is, or its diameter, but not both."
            yield Problem(there, message)
        for name in ("depth", "diameter"):
            size = getattr(width, name)
            if size is not None:
                yield from _above_zero(size, f"{there}/{name}")
        if width.depth is None and not width.taper:
            message = "Give this a depth, or a taper that gets it to the next width."
            yield Problem(f"{there}/depth", message)
        lean = 0 if isinstance(width.taper, str) else width.taper or 0
        if wrong := taper_problem(lean):
            yield Problem(f"{there}/taper", wrong)


def _check_path(step: Sweep, checker: _Checker, here: str) -> Iterator[Problem]:
    path = step.path
    if isinstance(path, HelixPath):
        yield from checker.straight(path.axis, f"{here}/axis")
        if (path.turns is None) == (path.height is None):
            message = "Say how far it goes with either turns or height"
            both = ", but not both" if path.turns is not None else ""
            yield Problem(here, f"{message}{both}.")
        for name in ("pitch", "turns", "height"):
            size = getattr(path, name)
            if size is not None:
                yield from _above_zero(size, f"{here}/{name}")
        return
    yield from _check_pieces(path.items, checker, f"{here}/items")


def _check_pieces(
    pieces: Sequence[PathItem], checker: _Checker, here: str
) -> Iterator[Problem]:
    for id in _repeated(item.id for item in pieces):
        message = f'Two pieces of the path have the id "{id}". Change one.'
        yield Problem(here, message)
    seen: set[str] = set()
    for item in pieces:
        where = f"{here}/{item.id}/on"
        yield from checker.path(item.on, where)
        if item.on in seen:
            yield Problem(where, f'"{item.on}" is in the path twice. Take one out.')
        seen.add(item.on)


def _check_drawn(
    it: FromSketch | OutlineSection, steps: Mapping[str, Step], here: str
) -> Iterator[Problem]:
    """The sketch that something is made from, and the areas of it."""
    sketch = steps.get(it.sketch)
    if isinstance(sketch, Sketch):
        shapes = {shape.id for shape in sketch.shapes}
        for shape in {
            name.removeprefix("-") for area in it.areas or [] for name in area.around
        }:
            if shape not in shapes:
                message = f'Sketch "{sketch.id}" has no shape "{shape}".'
                message = f"{message} {instead(shape, sorted(shapes))}"
                yield Problem(f"{here}/areas", message)
    elif sketch:
        sketches = [it.id for it in steps.values() if isinstance(it, Sketch)]
        message = f'"{sketch.id}" isn\'t a sketch. '
        message += instead(next(iter(sketches_of(sketch)), ""), sketches)
        yield Problem(f"{here}/sketch", message)


def _check_loft(
    step: Loft, steps: Mapping[str, Step], checker: _Checker, here: str
) -> Iterator[Problem]:
    for id in _repeated(section.id for section in step.sections):
        message = f'Two outlines of this loft have the id "{id}". Change one.'
        yield Problem(f"{here}/sections", message)
    if not outlines_of(step):
        message = "A loft needs an outline, and not only points."
        yield Problem(f"{here}/sections", message)
    seen: set[str] = set()
    for place, section in enumerate(step.sections):
        where = f"{here}/sections/{section.id}"
        if isinstance(section, PointSection):
            if 0 < place < len(step.sections) - 1:
                message = "A loft can only start or end in a point, and not go through "
                yield Problem(where, f"{message}one.")
            yield from checker.point(section.at, f"{where}/at")
            continue
        yield from _check_drawn(section, steps, where)
        if section.sketch in seen:
            message = f'Sketch "{section.sketch}" is in this loft twice. Take one out.'
            yield Problem(f"{where}/sketch", message)
        seen.add(section.sketch)

    for id in _repeated(match.id for match in step.matches or []):
        message = f'Two matches have the id "{id}". Change one.'
        yield Problem(f"{here}/matches", message)
    sections = {section.id: section for section in step.sections}
    for match in step.matches or []:
        where = f"{here}/matches/{match.id}"
        if match.places[0].section == match.places[1].section:
            yield Problem(where, "This needs places on two different outlines.")
        for number, place in enumerate(match.places, 1):
            there = f"{where}/places/item {number}"
            section = sections.get(place.section)
            if section is None:
                message = f'This loft has no outline "{place.section}".'
                outlines = [it.id for it in outlines_of(step)]
                message = f"{message} {instead(place.section, outlines)}"
                yield Problem(f"{there}/section", message)
            elif isinstance(section, PointSection):
                message = "All corners meet in a point, so this does nothing. Take it "
                yield Problem(f"{there}/section", f"{message}out.")
            elif isinstance(sketch := steps.get(section.sketch), Sketch):
                yield from _check_outline_place(place, sketch, there)


def _check_outline_place(
    place: OutlinePlace, sketch: Sketch, here: str
) -> Iterator[Problem]:
    points = [point.id for point in sketch.points]
    shapes = [shape.id for shape in sketch.shapes]
    if place.item not in (*points, *shapes):
        message = f'Sketch "{sketch.id}" has no point or line "{place.item}".'
        message = f"{message} {instead(place.item, [*points, *shapes])}"
        yield Problem(f"{here}/item", message)
    elif place.item in points and place.along is not None:
        message = "A point has nothing to go along. Leave this out."
        yield Problem(f"{here}/along", message)
    elif place.item in shapes and place.along is None:
        message = "Say how far along it this is, from 0 to 1, or pick a point."
        yield Problem(f"{here}/along", message)


def _check_combine(
    document: EcadDocument,
    step: Combine,
    made: Collection[str],
    lost: Collection[str],
    used: Mapping[str, Combine],
    here: str,
) -> Iterator[Problem]:
    """`made` and `used` are the parts that are there before it, and that aren't any
    more. `lost` is what `_check_document` found."""
    there = {part.id: part for part in document.parts}
    others = combined(step)
    for number, (id, other) in enumerate(zip(others, step.others, strict=True), 1):
        where = f"{here}/others/item {number}"
        if id not in there:
            message = f'There is no part "{id}". {_no_part(id, document)}'
            yield Problem(f"{where}/part", message)
        elif id == step.part:
            message = "A part can't be combined with itself. Pick another one."
            yield Problem(f"{where}/part", message)
        elif id in others[: number - 1]:
            yield Problem(f"{where}/part", f'"{id}" is in this twice. Take one out.')
        elif id in used:
            by = used[id]
            message = f'Part "{id}" is used up by "{by.id}" before this. Use part '
            yield Problem(f"{where}/part", f'{message}"{by.part}", or keep it there.')
        elif id not in made and not lost:
            message = f'No earlier step makes part "{id}". Move the one that does up.'
            yield Problem(f"{where}/part", message)
        if wrong := _turned_wrong(other.place, f"{where}/place"):
            yield wrong


def _check_blend(
    document: EcadDocument, step: Fillet | Chamfer, here: str
) -> Iterator[Problem]:
    seen: set[str] = set()
    for number, group in enumerate(step.groups, 1):
        there = f"{here}/groups/item {number}"
        if isinstance(group, FilletGroup):
            yield from _above_zero(group.radius, f"{there}/radius")
        else:
            yield from _above_zero(group.distance, f"{there}/distance")
        for place, name in enumerate(group.edges, 1):
            where = f"{there}/edges/item {place}"
            if name in seen:
                yield Problem(where, f'"{name}" is in this step twice. Take one out.')
            elif is_plane(name) or kind_of(document, name) == "face":
                yield Problem(where, f'"{name}" isn\'t an edge. Pick an edge.')
            seen.add(name)


def _check_shell(document: EcadDocument, step: Shell, here: str) -> Iterator[Problem]:
    yield from _above_zero(step.thickness, f"{here}/thickness")
    picked = [(f"{here}/open", step.open or [])]
    for number, wall in enumerate(step.walls or [], 1):
        there = f"{here}/walls/item {number}"
        yield from _above_zero(wall.thickness, f"{there}/thickness")
        picked.append((f"{there}/faces", wall.faces))
    seen: set[str] = set()
    for there, names in picked:
        for place, name in enumerate(names, 1):
            where = f"{there}/item {place}"
            if name in seen:
                yield Problem(where, f'"{name}" is in this step twice. Take one out.')
            elif is_plane(name) or kind_of(document, name) == "edge":
                yield Problem(where, f'"{name}" isn\'t a face. Pick a face.')
            seen.add(name)


def _check_thread(document: EcadDocument, step: Thread, here: str) -> Iterator[Problem]:
    if step.size is not None and step.pitch is not None:
        message = "A common size has its own pitch. Take out the size or the pitch."
        yield Problem(f"{here}/pitch", message)
    elif step.size is None and step.pitch is None:
        yield Problem(here, "Give this thread a size, such as M6, or a pitch.")
    if step.pitch is not None:
        yield from _above_zero(step.pitch, f"{here}/pitch")
    picked = [(f"{here}/face", step.face)]
    if step.reach:
        yield from _above_zero(step.reach.distance, f"{here}/reach/distance")
        picked.append((f"{here}/reach/face", step.reach.face))
    for where, name in picked:
        if is_plane(name) or kind_of(document, name) == "edge":
            yield Problem(where, f'"{name}" isn\'t a face. Pick a face.')


def _check_array(
    document: EcadDocument,
    step: Array,
    steps: Mapping[str, Step],
    checker: _Checker,
    here: str,
) -> Iterator[Problem]:
    repeats, parts = step.repeats or [], step.parts or []
    if step.part is not None:
        if parts:
            message = "This repeats steps of a part, so whole parts don't fit in here. "
            yield Problem(f"{here}/parts", f"{message}Leave out part to repeat those.")
        if not repeats:
            yield Problem(here, "Say which steps this repeats, in repeats.")
    elif not (repeats or parts):
        yield Problem(here, "Say which parts this repeats, in parts.")
    for id in _repeated(parts):
        yield Problem(f"{here}/parts", f'"{id}" is in here twice. Take one out.')
    there = {part.id for part in document.parts}
    for number, id in enumerate(parts, 1):
        if id not in there:
            message = f'There is no part "{id}". {_no_part(id, document)}'
            yield Problem(f"{here}/parts/item {number}", message)
    yield from _check_repeats(step, steps, here)
    yield from _check_array_shape(step.shape, steps, checker, f"{here}/shape")


def _check_repeats(
    step: repeating.Repeating, steps: Mapping[str, Step], here: str
) -> Iterator[Problem]:
    """The steps that an array or a mirror repeats."""
    repeats = step.repeats or []
    for id in _repeated(repeats):
        yield Problem(f"{here}/repeats", f'"{id}" is in here twice. Take one out.')
    for number, id in enumerate(repeats, 1):
        where = f"{here}/repeats/item {number}"
        if (other := steps.get(id)) is None:
            continue
        if why := why_not_repeated(step, other):
            yield Problem(where, why)
        elif holder := next(
            (
                it
                for it in repeats
                if it != id
                and isinstance(outer := steps.get(it), (Array, Mirror))
                and id in repeating.closure(steps, outer)
            ),
            None,
        ):
            message = f'"{holder}" brings "{id}" along already. Take this one out.'
            yield Problem(where, message)


def why_not_repeated(array: repeating.Repeating, other: Step) -> str | None:
    """Why an array or a mirror can't repeat a step."""
    called = f'"{other.name}"'
    is_mirror = isinstance(array, Mirror)
    if isinstance(other, (Fillet, Chamfer)):
        if is_mirror:
            return (
                f"{called} is a {other.kind}, and those can't be mirrored. Take it "
                "out. One on the original goes on the other side by itself, also if it "
                "is added after the mirror."
            )
        return (
            f"{called} is a {other.kind}, and those can't be repeated. Take it out. "
            "One on the original goes on every copy by itself, also if it is added "
            "after the array."
        )
    if isinstance(other, Thread):
        its = "the other side" if is_mirror else "every copy"
        return (
            f"{called} is a thread, and those can't be "
            f"{'mirrored' if is_mirror else 'repeated'}. Take it out. One on the "
            f"original goes on {its} by itself, also if it is added after the "
            f"{'mirror' if is_mirror else 'array'}."
        )
    if array.part is None:
        if repeating.is_of_parts(other):
            return None
        return f"{called} is a step of a part, and this repeats whole parts."
    if repeating.is_of_parts(other):
        does = "mirrors" if is_mirror else "repeats"
        return f"{called} repeats whole parts, and this {does} steps of one part."
    if repeating.is_of_whole(other):
        return (
            f"{called} makes the other half of the whole part, so it isn't something "
            f"to {'mirror' if is_mirror else 'repeat'} by itself."
        )
    if not isinstance(other, repeating.REPEATABLE):
        return (
            f"{called} is a {other.kind}, and {'a mirror' if is_mirror else 'an array'}"
            " only repeats steps that add to a part or cut it, and arrays and mirrors "
            "of those."
        )
    if other.part != array.part:
        its = "a mirror" if is_mirror else "an array"
        return f"{called} is a step of another part. Give that {its} of its own."
    if isinstance(other, MAKES_SOLID) and other.operation == "new":
        return (
            f"{called} makes the part itself. {'Mirror' if is_mirror else 'Repeat'} "
            "the whole part, or make this a "
            "step that adds to a part."
        )
    return None


def _check_array_shape(
    shape: LineArray | CircleArray | CurveArray | TransformArray | PointsArray,
    steps: Mapping[str, Step],
    checker: _Checker,
    here: str,
) -> Iterator[Problem]:
    if isinstance(shape, LineArray):
        if (shape.axis is None) == (shape.by is None):
            both = ", but not both" if shape.by is not None else ""
            message = f"Say where it goes with either axis and distance or by{both}."
            yield Problem(here, message)
        elif shape.axis is not None and shape.distance is None:
            yield Problem(here, "Say how far it goes along the axis, with distance.")
        elif shape.by is not None and shape.distance is not None:
            message = "This goes with axis. With by, leave it out."
            yield Problem(f"{here}/distance", message)
    elif isinstance(shape, (CircleArray, CurveArray)):
        if (shape.count is None) == (shape.distance is None):
            both = ", but not both" if shape.count is not None else ""
            message = f"Say how many there are with either count or distance{both}."
            yield Problem(here, message)
        if isinstance(shape, CircleArray) and shape.both_ways and shape.angle is None:
            message = "Going both ways needs an angle, as all the way around has no "
            yield Problem(f"{here}/both_ways", f"{message}ends.")
    elif isinstance(shape, TransformArray):
        if (shape.axis is None) != (shape.angle is None):
            message = "To turn each copy, give both axis and angle."
            yield Problem(here, message)
        elif shape.axis is None and shape.by is None:
            message = "Say how each copy goes on from the one before it: by, or axis "
            yield Problem(here, f"{message}and angle, or all three.")
    if isinstance(shape, PointsArray):
        sketch = steps.get(shape.sketch)
        if isinstance(sketch, Sketch):
            points = [point.id for point in sketch.points]
            if shape.first not in points:
                message = f'Sketch "{sketch.id}" has no point "{shape.first}".'
                message = f"{message} {instead(shape.first, points)}"
                yield Problem(f"{here}/first", message)
        elif sketch:
            sketches = [it.id for it in steps.values() if isinstance(it, Sketch)]
            message = f'"{sketch.id}" isn\'t a sketch. {instead("", sketches)}'
            yield Problem(f"{here}/sketch", message)
    elif isinstance(shape, CurveArray):
        yield from _check_pieces(shape.path, checker, f"{here}/path")
    elif shape.axis is not None:
        yield from checker.straight(shape.axis, f"{here}/axis")


def _check_array_copy(
    document: EcadDocument, step: Insert, steps: Mapping[str, Step], here: str
) -> Iterator[Problem]:
    """What a copy of a part says about the array that it belongs to."""
    if (step.array is None) != (step.number is None):
        message = "array and number go together. Give both, or neither."
        yield Problem(here, message)
        return
    if step.array is None or (array := steps.get(step.array)) is None:
        return
    if not isinstance(array, Array) or not repeating.is_of_parts(array):
        message = f'"{array.id}" isn\'t an array of whole parts.'
        yield Problem(f"{here}/array", message)
        return
    if step.original not in repeating.originals(document, array):
        message = f'"{array.id}" doesn\'t repeat part "{step.original}" any more. '
        message += "Delete this part, or put the original back into the array."
        yield Problem(f"{here}/original", message)
    for other in document.steps:
        if other is step:
            break
        if isinstance(other, Insert) and (
            (other.array, other.number, other.original)
            == (step.array, step.number, step.original)
        ):
            message = f'"{other.id}" is this copy already. Delete one of them.'
            yield Problem(f"{here}/number", message)
            break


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


def shape_name_problem(name: str, kinds: Collection[str] = tuple(ENDS)) -> str | None:
    """Why a line, arc, circle or curve can't have this name, if it can't. `kinds` are
    the steps that can name a side after it. A new name has to do for all of them."""
    if not name or name != " ".join(name.split()):
        return "A name needs some text, with single spaces and only between words."
    if re.search(r"[/&,\[\]]", name):
        return (
            f'"{name}" can\'t be a name, because / & , [ and ] mean something in one.'
        )
    for kind, ends in ENDS.items():
        if kind in kinds and name.casefold() in ends:
            message = f'"{name}" is what the ends of {_a(kind)} are called.'
            return f"{message} Pick another."
    if TAGGED.fullmatch(name) or TIP_OF.fullmatch(name):
        message = f'"{name}" is what a step calls one of its faces.'
        return f"{message} Pick another."
    if re.fullmatch("[a-z]+[0-9]+", name):
        return f'"{name}" looks like an id. Put a space in it, or pick another.'
    return None


def with_ids(document: EcadDocument, text: str) -> str:
    """A face or edge name with ids in place of the names of lines, as the file has it:
    `plate/felt seat` becomes `plate/l1`. A line of a sketch itself can go by its name
    too. A name that several share is refused."""
    if all(shape_name_problem(part[2], ALWAYS) for part in NAME_PART.finditer(text)):
        return text  # as in nearly every file, and a big one has many of these
    steps = {step.id: step for step in document.steps}

    def swap(part: re.Match[str]) -> str:
        step = steps.get(part[1])
        sketch = steps.get(drawn_in(step, part[2]) or "") if step else None
        kinds = {*ALWAYS, step.kind} if step else ALWAYS
        name, tag = part[2], ""
        if isinstance(step, Loft):  # On that, all names say which outline they are of.
            name, _, tag = name.rpartition("(")
        if not isinstance(sketch, Sketch) or shape_name_problem(name, kinds):
            return part[0]
        ids = [shape.id for shape in sketch.shapes if shape.name == name]
        if len(ids) > 1:
            message = f'Sketch "{sketch.id}" has more than one "{name}". '
            raise ValueError(f"{message}Use an id: {', '.join(ids)}.")
        return f"{part[1]}/{ids[0]}{'(' if tag else ''}{tag}" if ids else part[0]

    return NAME_PART.sub(swap, text)


def _above_zero(size: float | str, where: str) -> Iterator[Problem]:
    if not isinstance(size, str) and size <= 0:
        yield Problem(where, "This has to be more than 0.")


def _is_from(step: Step, sketch: str) -> bool:
    return sketch in sketches_of(step)


def _check_sketch(
    sketch: Sketch,
    path: str,
    used_by: Collection[str],
    texts: Iterable[tuple[str, str, str]],
    earlier: Mapping[str, Step],
) -> Iterator[Problem]:
    """`texts` is what `strings` finds in it. `earlier` are the steps before it."""
    kinds = {"origin": "p"} | dict.fromkeys(SKETCH_AXES, "l")
    kinds |= {point.id: "p" for point in sketch.points}
    kinds |= {shape.id: LETTERS[shape.kind] for shape in sketch.shapes}
    own = [point.id for point in sketch.points]
    points = {*own}
    items = [*sketch.points, *sketch.shapes, *sketch.constraints, *sketch.dimensions]
    for id in _repeated(item.id for item in items):
        message = "This id is used more than once in the sketch. Give each its own."
        yield Problem(f"{path}/{id}", message)
    for where, key, text in texts:
        if key in {"start", "end", "center", "corner"} and text not in points:
            message = f'There is no point "{text}" in this sketch.'
            yield Problem(where, f"{message} {instead(text, own)}")
        elif key in {"items", "about"} and "/" not in text and text not in kinds:
            message = f'There is no point or shape "{text}" in this sketch.'
            shapes = [shape.id for shape in sketch.shapes]
            near = instead(text, [*own, *shapes, "origin", "x-axis", "y-axis"])
            outside = "For something outside it, use the name of an edge, such as"
            message = f'{message} {near} {outside} "plate/l1 & plate/top", or of'
            yield Problem(where, f'{message} something in a sketch: "{SUCH_A_LINE}".')
        elif key in {"items", "about"} and "/" in text:
            id, _, item = text.removesuffix(WHOLE).partition("/")
            other = earlier.get(id)
            if isinstance(other, Sketch) and (part := read_quarter(item)):
                item = part.edge
            if is_corner(text):
                kinds[text] = "p"
            if wrong := _wrong_marker(other, item):
                yield Problem(where, wrong)
                continue
            if isinstance(other, MARKERS):
                # Where an axis goes through the sketch, it is a point.
                kinds[text] = {"plane": "l", "axis": ""}.get(other.kind, "p")
            if not isinstance(other, Sketch):
                continue
            there = [it.id for it in (*other.points, *other.shapes)]
            if item in SKETCH_AXES:
                message = "Only what is drawn in a sketch can use its axes. Draw a "
                yield Problem(where, f"{message}construction line there, and use that.")
            elif item not in there:
                message = f'Sketch "{id}" has no point or shape "{item}".'
                yield Problem(where, f"{message} {instead(item, there)}")
            elif any(item == point.id for point in other.points):
                kinds[text] = "p"

    for shape in sketch.shapes:
        here = f"{path}/shapes/{shape.id}"
        if shape.name is not None and (
            wrong := shape_name_problem(shape.name, used_by)
        ):
            yield Problem(f"{here}/name", wrong)
        if isinstance(shape, Line) and shape.start == shape.end:
            yield Problem(here, "This line starts and ends at the same point.")
        elif shape.kind == "circle":
            yield from _above_zero(shape.radius, f"{here}/radius")
        elif (
            shape.kind == "conic"
            and not isinstance(shape.rho, str)
            and not LEAST_RHO <= shape.rho <= 1 - LEAST_RHO
        ):
            message = f"rho has to be from 0.01 to 0.99, not {shape.rho}."
            yield Problem(f"{here}/rho", message)
    projected = (it.items[0] for it in sketch.constraints if it.kind == "projected")
    twice = set(_repeated(projected))
    for constraint in sketch.constraints:
        if constraint.kind == "projected" and constraint.items[0] in twice:
            message = f"{constraint.items[0]} is projected twice. Keep one."
            yield Problem(f"{path}/constraints/{constraint.id}", message)
        if isinstance(constraint, PolygonConstraint):
            yield from _check_polygon(constraint, sketch, f"{path}/constraints")
        else:
            yield from _check_items(constraint, kinds, f"{path}/constraints")
    for dimension in sketch.dimensions:
        yield from _check_items(dimension, kinds, f"{path}/dimensions")
        if dimension.kind in {"radius", "diameter"}:
            where = f"{path}/dimensions/{dimension.id}/value"
            yield from _above_zero(dimension.value, where)


def _wrong_marker(step: Step | None, item: str) -> str | None:
    """Why a sketch can't be tied to this plane, axis, point or UCS, if it can't."""
    if isinstance(step, MARKERS):
        if item == step.kind:
            return None
        message = f"is {_a(CALLED[step.kind])}, so write"
        return f'"{step.id}" {message} "{step.id}/{step.kind}".'
    if isinstance(step, Insert):
        if item.rpartition("/")[2] not in CALLED:
            return None
        message = "Planes, axes, points and coordinate systems don't come along with"
        return f"{message} a copy of a part. Pick something on it."
    if step is None or item not in CALLED:
        return (
            None  # One that isn't there is said where the names of steps are checked.
        )
    return f'"{step.id}" isn\'t {_a(CALLED[item])}. Pick another.'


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
    """Something that isn't in `kinds` is taken to fit: what is missing, and what is
    outside the sketch, other than the points of earlier ones."""
    here = f"{path}/{rule.id}"
    found = [kinds.get(item, "") for item in rule.items]
    if rule.kind == "projected":
        shape, edge = rule.items
        if kinds.get(shape, "l") == "p" or shape in SKETCH_AXES or "/" in shape:
            message = '"projected" needs a line, arc, circle, curve or conic of the '
            message += "sketch, and then the edge or line it comes from."
            yield Problem(f"{here}/items", message)
        elif "/" not in edge:
            message = '"projected" needs an edge that an earlier step made, or a line '
            yield Problem(f"{here}/items", f"{message}of an earlier sketch.")
        elif kinds.get(edge) == "p":
            message = f"{edge} is a point. {NOT_A_POINT}"
            yield Problem(f"{here}/items", message)
        return
    options = FITS[rule.kind].split()
    orders = [found] if rule.kind == "midpoint" else [found, found[::-1]]
    if not any(_fits(order, option) for order in orders for option in options):
        wanted = ", or ".join(" and ".join(NAMES[x] for x in o) for o in options)
        yield Problem(f"{here}/items", f'"{rule.kind}" needs {wanted}.')
    if isinstance(rule, SymmetryConstraint) and kinds.get(rule.about, "l") not in {
        "l",
        "",
    }:
        yield Problem(f"{here}/about", "This has to be a line.")
    if message := _wrong_axis(rule):
        yield Problem(f"{here}/items", message)


def _wrong_axis(
    rule: LevelConstraint | PairConstraint | SymmetryConstraint | Dimension,
) -> str | None:
    """Why this can't be about an axis of the sketch, if it is and can't. An axis fits
    wherever a line does, but it has no ends and never moves."""
    about = {rule.about} if isinstance(rule, SymmetryConstraint) else set[str]()
    if not SKETCH_AXES & {*rule.items, *about}:
        return None
    if all(it in {"origin", *SKETCH_AXES} or "/" in it for it in rule.items):
        return "Nothing can move any of these. One has to be something in the sketch."
    if SKETCH_AXES.isdisjoint(rule.items):
        return None
    match rule.kind:
        case "equal":
            return "An axis goes on forever, so nothing can be as long."
        case "midpoint":
            return "An axis goes on forever, so it has no middle."
        case "symmetric":
            return "An axis can only be the line to mirror across."
        case _:
            return None


def _fits(found: Sequence[str], option: str) -> bool:
    return len(found) == len(option) and all(
        letter in {"", wanted} for letter, wanted in zip(found, option, strict=True)
    )


def new_id(file: EcadFile, kind: Kind, name: str) -> str:
    """Make a permanent id from a name."""
    return new_ids(file, kind)(name)


def new_copy_id(file: EcadFile, name: str) -> str:
    """One permanent id for both a copy of a part and the step that makes it, as the
    names of its faces start with it."""
    return new_copy_ids(file)(name)


def name_copy(file: EcadFile, document: EcadDocument, original: str) -> tuple[str, str]:
    """What to call another copy of a part with this name, and its id. They have the
    same number if that is free."""
    name = free_part_name(document, original)
    id = new_copy_id(file, name)
    if id != slug(name):  # bar-3, and not bar-2-2
        id = new_copy_id(file, split_name(original)[0])
    return name, id


def new_copy_ids(file: EcadFile) -> Callable[[str], str]:
    """The same for many at a time."""
    return _handing_out(_taken_ids(file, "part") | _taken_ids(file, "step"))


def new_ids(file: EcadFile, kind: Kind) -> Callable[[str], str]:
    """Hands out permanent ids for things with these names. It looks through the file
    only once, so use it for many at a time, while nothing else changes."""
    return _handing_out(_taken_ids(file, kind))


def _handing_out(taken: set[str]) -> Callable[[str], str]:

    def next_id(name: str) -> str:
        id = _next_id(taken, name)
        taken.add(id)
        return id

    return next_id


def _taken_ids(file: EcadFile, kind: Kind) -> set[str]:
    taken = {thing.id for thing in _things(file, kind)}
    # Something can still mention one that was deleted.
    if kind in {"part", "step"}:
        for document in file.documents:
            for thing in _with_mentions(document):
                for key, text in mentions(thing):
                    if kind == "step":
                        taken.update(steps_used(key, text))
                        if key in GEOMETRY:
                            taken.update(ANY_STEP_IN_NAME.findall(text))
                    elif key in {"part", "parts", "original"}:
                        taken.add(text)
    if kind == "material":
        taken |= {slug(name) for name in materials.BUILT_IN}
        parts = (part for document in file.documents for part in document.parts)
        taken |= {part.material for part in parts if part.material}
    return taken


def slug(name: str) -> str:
    """The id that something with this name has, if that is free."""
    folded = unicodedata.normalize("NFKD", name.casefold())
    plain = folded.encode("ascii", "ignore").decode()
    return "-".join(re.findall("[a-z0-9]+", plain)) or "item"


def _next_id(taken: set[str], name: str) -> str:
    plain = slug(name)
    names = (plain if n == 1 else f"{plain}-{n}" for n in count(1))
    return next(id for id in names if id not in taken)


def new_item_id(
    file: EcadFile, sketch: Sketch, prefix: str, also: Iterable[str] = ()
) -> str:
    """Make an id for something in a sketch, such as p1 for the prefix "p". `also` are
    more ids to stay clear of."""
    return item_ids(file, sketch, also)(prefix)


def item_ids(
    file: EcadFile, sketch: Sketch, also: Iterable[str] = ()
) -> Callable[[str], str]:
    """Hands out ids for things in a sketch. It looks through the file only once, so use
    it for many at a time, while nothing else changes."""
    taken = {*also}
    for _, key, text in strings(sketch.model_dump(warnings=False)):
        if key not in {"name", "description", "drawing"}:
            taken.update(ITEM_IN_NAME.findall(text))
    # Areas and face names elsewhere can still mention a line that was deleted.
    for document in file.documents:
        for item in _with_mentions(document):
            is_ours = isinstance(item, FROM_SKETCH) and item.sketch == sketch.id
            for key, text in mentions(item):
                if ("/" in text and key in GEOMETRY) or (is_ours and key == "around"):
                    taken.update(ITEM_IN_NAME.findall(text))
            if isinstance(item, Loft):
                taken.update(loft_mentions(item, sketch.id))
        taken.update(_copies_at(document, sketch.id))

    numbers: dict[str, count[int]] = {}

    def next_id(prefix: str) -> str:
        after = numbers.setdefault(prefix, count(1))
        return next(id for n in after if (id := f"{prefix}{n}") not in taken)

    return next_id


def _copies_at(document: EcadDocument, sketch: str) -> Iterator[str]:
    """The points of a sketch that arrays and their copies go by."""
    arrays: set[str] = set()
    for step in document.steps:
        if isinstance(step, Array) and repeating.sketch_of(step) == sketch:
            assert isinstance(step.shape, PointsArray)
            arrays.add(step.id)
            yield step.shape.first
            yield from (it for it in step.skip or () if isinstance(it, str))
        elif isinstance(step, Insert) and step.array in arrays:
            yield str(step.number)


def _with_mentions(
    document: EcadDocument,
) -> Iterator[Step | Joint | RigidGroup]:
    yield from document.steps
    yield from document.joints
    yield from document.rigid_groups or []


def mentions(thing: Step | Joint | RigidGroup) -> Iterator[tuple[str, str]]:
    """Every text in it that can hold the id of something else, with its field.

    Making an id goes through the whole file, and a script makes hundreds. Sketches and
    extrudes are most of a file, and only a few of their fields can mention anything.
    """
    if isinstance(thing, Extrude):
        yield "part", thing.part
        yield "sketch", thing.sketch
        if isinstance(thing.extent, FaceExtent):
            yield "face", thing.extent.face
        if thing.about is not None:
            yield "about", thing.about
        for area in thing.areas or ():
            for shape in area.around:
                yield "around", shape
        return
    if not isinstance(thing, Sketch):
        for _, key, text in strings(thing.model_dump(warnings=False)):
            yield key, text
        return
    yield "on", thing.on
    if thing.part is not None:
        yield "part", thing.part
    for rule in (*thing.constraints, *thing.dimensions):
        for item in rule.items:
            yield "items", item
        if isinstance(rule, SymmetryConstraint):
            yield "about", rule.about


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
        start = path.lstrip("/")
        for name, inner in value.items():
            if isinstance(inner, (str, dict, list, tuple)):
                where = f"{start}/{name}" if start else name.lstrip("/")
                if isinstance(inner, str):
                    found.append((where, name, inner))
                else:
                    _gather(inner, where, name, found)
    elif isinstance(value, (list, tuple)):
        for index, inner in enumerate(value):
            if isinstance(inner, str):
                found.append((f"{path}/item {index + 1}", key, inner))
            elif isinstance(inner, (dict, list, tuple)):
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

OPENED = {"", "documents", "steps", "joints", "rigid_groups"}
_name = cache(json.dumps)  # There are only as many as the format has fields.
_single = json.JSONEncoder(ensure_ascii=False).encode


def _layout(value: object, key: str = "", indent: str = "") -> str:
    inner = indent + "  "
    if isinstance(value, dict):
        fields = [f"{_name(k)}: {_layout(v, k, inner)}" for k, v in value.items()]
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
    return _single(value)
