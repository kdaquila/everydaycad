"""Says in plain words what doesn't fit the schema, and what would.

Pydantic finds what is wrong. Its own words are about types, which nobody who writes a
file knows. So what was expected is looked up in the types, and described from there.
"""

import json
import re
import types
from collections.abc import Iterable, Mapping, Sequence, Set
from dataclasses import dataclass
from typing import Annotated, Any, Literal, TypeAliasType, Union, get_args, get_origin

from pydantic import BaseModel
from pydantic_core import ErrorDetails

from everydaycad.closest import closest, quoted

SIZE = 'a number, or a formula in text such as "width / 2"'
GEOMETRY = 'a face or an edge, such as "plate/top" or "plate/l1 & plate/top"'
CALLED = {
    "Id": 'an id, in small letters, such as "plate-2"',
    "ItemId": 'the id of something in the sketch, such as "p1"',
    "AroundItem": 'the id of a line, such as "l1" or "-l1"',
    "GeometryName": GEOMETRY,
    "SketchReference": 'something in the sketch, such as "p1", or "origin", "x-axis", '
    '"y-axis", or an edge outside it, such as "plate/l1 & plate/top"',
    "FlatName": '"XY", "XZ", "YZ", or something flat that a step made, such as '
    '"plate/top"',
    "StraightName": '"X", "Y", "Z", or something straight that a step made, such as '
    '"plate/l1 & plate/top"',
    "DirectionName": '"XY", "XZ", "YZ", "X", "Y", "Z", or something that a step made, '
    'such as "plate/top"',
    "Size": SIZE,
}
"""What the types that go by a pattern look like."""

FIELDS = {
    "color": 'a # and six digits or small letters, such as "#c0392b"',
    "file": "a file name with no folder",
    "material": 'one built in, such as "steel", or the id of one in "materials"',
    "needs": 'the number of a release in text, such as "0.2"',
    "sha256": "a SHA-256 in small letters",
}
ID_LIKE = {
    "Point": "p1",
    "Line": "l1",
    "Arc": "a1",
    "Circle": "o1",
    "Curve": "s1",
    "Conic": "k1",
    "Width": "w1",
    "PathItem": "s1",
    "OutlineSection": "s1",
    "PointSection": "s1",
    "LoftMatch": "m1",
    "Dimension": "d1",
    "LevelConstraint": "c1",
    "PairConstraint": "c1",
    "SymmetryConstraint": "c1",
    "PolygonConstraint": "c1",
}
"""What the ids in a sketch start with, by what they are for."""
VARIABLE = 'a name with only letters, digits and _, such as "wall_width"'
PICTURE = (
    "the name of a PNG, JPEG or WebP file in the folder called pictures, without any "
    'folder in it, such as "side.png"'
)
IMPORT = (
    "the name of a STEP file in the folder called imports, without any folder in it, "
    'such as "motor-3f9a1c2b.step"'
)
MESH = (
    "the name of an STL or OBJ file in the folder called imports, without any folder "
    'in it, such as "motor-3f9a1c2b.stl"'
)
LIMITS = {
    "greater_than": "more than",
    "greater_than_equal": "at least",
    "less_than": "less than",
    "less_than_equal": "at most",
}


@dataclass(frozen=True)
class Spot:
    """Where something is wrong, and what should be there."""

    where: str
    inside: tuple[type[BaseModel], ...]
    """What the object around it can be."""
    around: object
    """That object itself."""
    field: str
    wanted: tuple[Any, ...]
    """The types it can have."""
    value: object


def find(data: object, start: type[BaseModel], detail: ErrorDetails) -> Spot:
    """Follow pydantic's location through the data, using ids in place of numbers.

    It also contains names of types, which lead nowhere in the data and are skipped.
    A "kind" is one of those, and can look like a field: an extent has the kind
    "distance" and a distance.
    """
    loc = detail["loc"]
    ends_in_field = detail["type"] in {"missing", "extra_forbidden"}
    path: list[str] = []
    wanted: tuple[Any, ...] = (start,)
    around: object = None
    inside: tuple[type[BaseModel], ...] = ()
    field = ""
    kind_seen = False
    for place, key in enumerate(loc):
        is_last = ends_in_field and place == len(loc) - 1
        if isinstance(data, dict):
            if key == data.get("kind") and not kind_seen and not is_last:
                kind_seen = True
                continue
            if key not in data and not is_last:
                continue
            around, inside = data, models(wanted, data)
            field = str(key)
            wanted = tuple(
                model.model_fields[field].annotation
                for model in inside
                if field in model.model_fields
            )
            path.append(field)
            data = data.get(key)
        elif isinstance(data, Sequence) and isinstance(key, int):
            around, field = data, field
            wanted = _items(wanted, key)
            data = data[key] if key < len(data) else None
            path.append(label(data, key))
        else:
            continue
        kind_seen = False
    return Spot("/".join(path), inside, around, field, wanted, data)


def label(item: object, index: int) -> str:
    """What a path calls something in a list."""
    named = isinstance(item, dict) and (item.get("id") or item.get("name"))
    return str(named or f"item {index + 1}")


def options(wanted: Iterable[Any]) -> list[Any]:
    """The types behind aliases and unions. Those that `CALLED` knows stay as they
    are."""
    found: list[Any] = []
    for each in wanted:
        if isinstance(each, TypeAliasType) and each.__name__ not in CALLED:
            found += options([each.__value__])
        elif get_origin(each) is Annotated:
            found += options([get_args(each)[0]])
        elif get_origin(each) in (Union, types.UnionType):
            found += options(get_args(each))
        elif each is not types.NoneType:
            found.append(each)
    return found


def models(wanted: Iterable[Any], data: object = None) -> tuple[type[BaseModel], ...]:
    """What an object here can be, going by its kind if it says one."""
    found = [
        each
        for each in options(wanted)
        if isinstance(each, type) and issubclass(each, BaseModel)
    ]
    kind = data.get("kind") if isinstance(data, dict) else None
    same = [each for each in found if kind in kinds(each)]
    return tuple(same or found)


def kinds(model: type[BaseModel]) -> tuple[str, ...]:
    field = model.model_fields.get("kind")
    return get_args(field.annotation) if field else ()


def _items(wanted: Iterable[Any], index: int) -> tuple[Any, ...]:
    found: list[Any] = []
    for each in options(wanted):
        inner = get_args(each)
        if get_origin(each) is list:
            found.append(inner[0])
        elif get_origin(each) is tuple and index < len(inner):
            found.append(inner[index])
    return tuple(found)


def describe(wanted: Iterable[Any], field: str = "") -> str:
    """What has to be here."""
    if field in FIELDS:
        return FIELDS[field]
    every = options(wanted)
    said: list[str] = []
    if objects := models(every):
        said.append(_object(objects))
    for each in every:
        origin, inner = get_origin(each), get_args(each)
        if isinstance(each, TypeAliasType):
            said.append(CALLED[each.__name__])
        elif origin is Literal:
            said.append(quoted(map(str, inner)))
        elif origin is list:
            said.append(f"a list, [...], and each in it {describe(inner)}")
        elif origin is tuple:
            example = ", ".join(["0"] * (len(inner) - 1) + ["1"])
            is_same = len(set(map(str, inner))) == 1
            what = f"{len(inner)} in a list, and each {describe(inner[:1])}"
            if options(inner[:1]) == [float]:
                what = f"{len(inner)} numbers in a list, such as [{example}]"
            said.append(what if is_same else f"{len(inner)} in a list")
        elif each in PLAIN:
            said.append(PLAIN[each])
    return ", or ".join(dict.fromkeys(said)) or "something else"


FIXED = "XY|XZ|YZ|X|Y|Z|origin|x-axis|y-axis"
"""Names that are always there."""
NESTED: tuple[type, ...] = (dict, list)
PLAIN = {str: "text", float: "a number", int: "a whole number", bool: "true or false"}


EXAMPLES = {
    "Area": '{"around": ["o1"]}',
    "PathItem": '{"id": "s1", "on": "route/l1"}',
    "OwnMaterial": '{"id": "red-felt", "name": "Red felt", "base": "felt", '
    '"color": "#c0392b"}',
    "LoftSection": '{"id": "s1", "kind": "outline", "sketch": "foot"}',
    "OutlinePlace": '{"section": "s1", "item": "p1"}',
    "Variable": '{"name": "width", "value": 60}',
    "Width": '{"id": "w1", "depth": 4, "diameter": 11}',
}


def _object(objects: Sequence[type[BaseModel]]) -> str:
    named = [kind for each in objects for kind in kinds(each)]
    if len(objects) > 1:
        return f'an object, {{...}}, with a "kind": {quoted(named)}'
    needed = [
        f'"kind" ({quoted(named)})' if name == "kind" else f'"{name}"'
        for name, field in objects[0].model_fields.items()
        if field.is_required()
    ]
    if not needed:
        there = quoted(objects[0].model_fields)
        return f"an object, {{...}}, which can have {there}"
    such = EXAMPLES.get(objects[0].__name__)
    example = f", such as {such}" if such else ""
    return f"an object, {{...}}, with {', '.join(needed)}{example}"


def shown(value: object) -> str:
    """A value as the file has it, unless it is long. A script can pass anything."""
    if isinstance(value, dict):
        return "an object, {...}"
    if isinstance(value, list) and value and isinstance(value[0], NESTED):
        return "a list, [...]"
    try:
        text = json.dumps(value, ensure_ascii=False)
    except (TypeError, ValueError):
        return f"this {type(value).__name__}"
    return text if len(text) <= 60 else f"{text[:57]}..."


def explain(spot: Spot, details: Sequence[ErrorDetails], data: object) -> str:
    """What is wrong at one place, and what to do. `data` is the whole file."""
    detail = details[0]
    around = spot.around if isinstance(spot.around, dict) else {}
    match detail["type"]:
        case "missing":
            if _can_be_empty(spot):
                return "is missing. Without any, it is an empty list: []."
            return f"is missing. It has to be {_wanted(spot)}."
        case "extra_forbidden":
            return f"isn't a field here. {_field(spot, around)}"
        case "union_tag_not_found":
            return f'needs a "kind". {_kind_of(spot)}'
        case "union_tag_invalid":
            given = _given_kind(spot.value)
            there = [kind for each in models(spot.wanted) for kind in kinds(each)]
            if given is None:
                return f'needs a "kind" in text. It is {quoted(there)}.'
            near = closest(given, there)
            meant = f' Did you mean "{near}"?' if near else ""
            return f'"{given}" should be one of these kinds: {quoted(there)}.{meant}'
        case "too_short" | "too_long" | "string_too_short" if spot.value in ("", []):
            return f"can't be empty. It has to be {_wanted(spot)}."
        case "json_invalid":
            return "is nested too deeply."
        case "string_too_long":
            most = detail.get("ctx", {}).get("max_length")
            return (
                f"has {len(str(spot.value))} characters, and can have at most {most}."
            )
        case kind if kind in LIMITS:
            limit = next(iter(detail.get("ctx", {}).values()), 0)
            most = f"{LIMITS[kind]} {limit:g}"
            return f"has to be {most}, not {shown(spot.value)}."
        case _:
            pass
    wanted = _wanted(spot)
    if detail["type"] in {"too_short", "too_long"} and "ctx" in detail:
        context = detail["ctx"]
        limit = context.get("min_length", context.get("max_length"))
        most = "least" if "min_length" in context else "most"
        count = context["actual_length"]
        return f"has {count}, and has to have at {most} {limit}: {wanted}."
    message = f"has to be {wanted}, not {shown(spot.value)}."
    return f"{message} {_meant(spot, data)}".rstrip()


def _given_kind(value: object) -> str | None:
    kind = value.get("kind") if isinstance(value, dict) else None
    return kind if isinstance(kind, str) else None


def _wanted(spot: Spot) -> str:
    around = {each.__name__ for each in spot.inside}
    if spot.field == "name" and "Variable" in around:
        return VARIABLE
    if spot.field == "file" and "Picture" in around:
        return PICTURE
    if spot.field == "file" and "Import" in around:
        return IMPORT
    if spot.field == "file" and "Mesh" in around:
        return MESH
    is_pair = any(get_origin(it) is tuple for it in options(spot.wanted))
    if spot.field == "size" and "Picture" in around and is_pair:
        return "how wide and how high it is, in mm, such as [120, 60]"
    if spot.field == "on" and "Sketch" in around:
        return CALLED["FlatName"]
    if spot.field == "id" and (
        short := {ID_LIKE.get(name) for name in around} - {None}
    ):
        return f'letters and a number, such as "{min(map(str, short))}"'
    return describe(spot.wanted, spot.field)


def _can_be_empty(spot: Spot) -> bool:
    fields = [each.model_fields.get(spot.field) for each in spot.inside]
    return bool(fields) and all(
        field and not field.metadata and get_origin(field.annotation) is list
        for field in fields
    )


RENAMED = {("OwnMaterial", "finish"): "base"}
"""What fields are called now, by the type and the name that they had."""


def _name_now(spot: Spot) -> str | None:
    """What an old field is called now."""
    there = (RENAMED.get((each.__name__, spot.field)) for each in spot.inside)
    return next(filter(None, there), None)


def meant_field(spot: Spot) -> str | None:
    """The field that a misspelled one was meant to be, if that isn't there yet."""
    there = spot.around if isinstance(spot.around, dict) else {}
    if (now := _name_now(spot)) and now not in there:
        return now
    free = [
        name for each in spot.inside for name in each.model_fields if name not in there
    ]
    return closest(spot.field, free)


def _field(spot: Spot, around: Mapping[str, object]) -> str:
    if spot.field == "note" and any(
        "description" in it.model_fields for it in spot.inside
    ):
        once = ", and there can be only one" if "description" in around else ""
        return f'That is called "description" now{once}.'
    if spot.field == "color" and any(
        "material" in it.model_fields for it in spot.inside
    ):
        return (
            'The material of a part has its color. Add one to the "materials" of the '
            "file, and give the part its id."
        )
    if now := _name_now(spot):
        once = ", and it has that already" if now in around else ""
        return f'That is called "{now}" now{once}.'
    if near := meant_field(spot):
        return f'Did you mean "{near}"?'
    fields = {
        name: field.annotation
        for each in spot.inside
        for name, field in each.model_fields.items()
    }
    for name, annotation in fields.items():
        within = models([annotation], around.get(name))
        if any(spot.field in each.model_fields for each in within):
            has = [each for each in within if spot.field in each.model_fields]
            example = json.dumps(
                {
                    **({"kind": kinds(has[0])[0]} if kinds(has[0]) else {}),
                    spot.field: spot.value,
                },
                ensure_ascii=False,
            )
            return f'It goes inside "{name}": "{name}": {example}.'
    return f"There is: {', '.join(fields) or 'none'}."


def _kind_of(spot: Spot) -> str:
    """The kind that has these fields, if only one does."""
    every = models(spot.wanted)
    given = spot.value.keys() if isinstance(spot.value, dict) else set[str]()
    fitting = [each for each in every if given and given <= each.model_fields.keys()]
    named = [kind for each in every for kind in kinds(each)]
    fits = [kind for each in fitting for kind in kinds(each)]
    if len(fits) == 1:
        return f'With these fields, that is "{fits[0]}".'
    return f"It is {quoted(fits or named)}."


def _meant(spot: Spot, data: object) -> str:
    """Something in the file, or a word that fits, that was most likely meant."""
    value = spot.value
    every = options(spot.wanted)
    if isinstance(value, dict) and any(get_origin(it) is list for it in every):
        return "Put it in a list, with an object for each."
    if not isinstance(value, str) or not value:
        return ""
    words: list[str] = []
    for each in every:
        if isinstance(each, TypeAliasType):
            words += re.findall(f'"({FIXED})"', describe([each]))
        elif get_origin(each) is Literal:
            words += get_args(each)
    if near := closest(value, words):
        return f'Did you mean "{near}"?'
    names = {it.__name__ for it in every if isinstance(it, TypeAliasType)}
    if "Id" in names and (ids := _ids_called(value, data)):
        return f"That is a name. Use the id: {quoted(ids)}."
    if "Id" in names and (slug := "-".join(re.findall("[a-z0-9]+", value.lower()))):
        return f'It could be "{slug}".'
    flat_or_so = {"FlatName", "StraightName", "DirectionName", "GeometryName"}
    # None of what a step makes by itself is an edge to round off.
    if names & flat_or_so and "/edges/" not in f"{spot.where}/":
        for step in _objects(data, ("steps",)):
            if value in (step.get("id"), step.get("name")):
                own = _own(step, names)
                hint = f'Say what of that step you mean: "{step["id"]}/{own}".'
                return hint if own else ""
    if float in every and re.fullmatch(r"-?\d+(\.\d+)?", value):
        return "Leave out the quotes."
    if bool in every and value in ("true", "false"):
        return "Leave out the quotes."
    return ""


def _own(step: Mapping[str, object], wanted: Set[str]) -> str:
    """One thing that such a step makes, and that can go here, if that is sure."""
    kind = str(step.get("kind"))
    flat = {"extrude": "top", "plane": "plane", "ucs": "ucs"}
    if kind in flat and wanted & {"FlatName", "GeometryName", "DirectionName"}:
        return flat[kind]
    if not wanted & {"StraightName", "DirectionName"}:
        return ""
    shapes = step.get("shapes")
    for shape in shapes if isinstance(shapes, list) else []:
        if isinstance(shape, dict) and shape.get("kind") == "line":
            return str(shape.get("id", ""))
    return "axis" if kind == "axis" else ""


def _objects(
    data: object,
    among: Sequence[str] = ("parts", "steps", "joints", "rigid_groups", "cameras"),
) -> list[dict[str, Any]]:
    """Every part, step, joint and so on of a file that may not fit the schema."""
    documents = data.get("documents") if isinstance(data, dict) else None
    return [
        thing
        for document in (documents if isinstance(documents, list) else [])
        if isinstance(document, dict)
        for key in among
        if isinstance(things := document.get(key), list)
        for thing in things
        if isinstance(thing, dict) and "id" in thing
    ]


def _ids_called(name: str, data: object) -> list[str]:
    ids = [str(it["id"]) for it in _objects(data) if it.get("name") == name]
    return list(dict.fromkeys(ids))


# Text that isn't JSON

SYNTAX = {
    "Expecting ',' delimiter": "a comma is missing before this",
    "Expecting ':' delimiter": "a colon is missing after the name of the field",
    "Expecting property name": "the name of a field has to be here, in double quotes",
    "Expecting value": "a value is missing here",
    "Unterminated string": "this text has no closing quote",
    "Invalid control character": "text has to stay on one line, with \\n for a new one",
    "Invalid \\": "a backslash in text has to be written as \\\\",
    "Illegal trailing comma": "there is a comma after the last one. Take it out",
    "Extra data": "the file goes on after its end. Take out what is extra, or a "
    "bracket that closes too early",
}


def not_json(error: ValueError) -> str:
    """Where the text stops being JSON, and what to do."""
    if isinstance(error, UnicodeDecodeError):
        return "This isn't valid JSON: the file isn't saved as UTF-8 text."
    if not isinstance(error, json.JSONDecodeError):
        return "This isn't valid JSON: a number in it has far too many digits."
    if not error.doc.strip():
        return "This isn't valid JSON: the file is empty."
    rest = error.doc[error.pos :].lstrip()
    why = next(
        (said for start, said in SYNTAX.items() if error.msg.startswith(start)),
        error.msg[:1].lower() + error.msg[1:],
    )
    if not error.msg.startswith(("Expecting", "Extra data")):
        pass  # That is inside a text, where any of these can be.
    elif rest.startswith(("//", "/*", "#")):
        why = 'JSON has no comments. Take it out, or put it in a "description" field'
    elif rest.startswith("'"):
        why = "text goes in double quotes, not single ones"
    elif found := re.match(r"(True|False|None)\b", rest):
        right = {"True": "it is true", "False": "it is false", "None": "leave it out"}
        why = f"{found[1]} is Python. In JSON, {right[found[1]]}"
    elif not rest:
        why = "it stops too early. A closing bracket is missing"
    line = error.doc.split("\n")[error.lineno - 1 : error.lineno]
    text = f" That line is: {line[0].strip()[:80]}" if line and line[0].strip() else ""
    place = f"line {error.lineno}, column {error.colno}"
    return f"This isn't valid JSON. At {place}, {why}.{text}"
