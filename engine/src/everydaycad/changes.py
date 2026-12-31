"""Says in plain language what changed between two versions of a file.

Things are matched by id, and variables by name. The order of anything but steps
doesn't count as a change.
"""

import json
import re
from collections import Counter
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from difflib import SequenceMatcher
from functools import cached_property
from typing import Any, Literal, override

from everydaycad import format
from everydaycad.format_types import EcadFile
from everydaycad.materials import NUMBERS

# A path of ids and field names, such as ("variables", "length", "value").
type Key = tuple[str, ...]
type Fields = dict[str, Any]

LISTS = {
    "": ["variables", "materials", "documents"],
    "documents": ["parts", "steps", "joints", "rigid_groups", "cameras"],
    "steps": ["points", "shapes", "constraints", "dimensions"],
}

# Fields whose own name doesn't read well in a sentence.
CALLED = {"at": "position", "on": "plane", "about": "mirror line"}

# What a look has for a coat and a sheen that it doesn't say.
WITHOUT: dict[str, Fields] = NUMBERS["without"]


@dataclass(frozen=True)
class Change:
    """One change. `str` gives the sentence."""

    kind: Literal["added", "removed", "changed", "renamed", "moved"]
    where: tuple[str, ...]
    """Every place it covers, such as "variables/length/value"."""
    text: str
    before: object = None
    after: object = None

    def __str__(self) -> str:
        return self.text


class Unordered(list[str]):
    """Names whose order means nothing."""

    @override
    def __eq__(self, other: object) -> bool:
        return isinstance(other, list) and sorted(self) == sorted(other)

    @override
    def __ne__(self, other: object) -> bool:
        return not self == other


class Snapshot:
    """A file as a flat table: the fields of each thing, by the thing's path."""

    def __init__(self, file: EcadFile) -> None:
        self.things: dict[Key, Fields] = {}
        self.orders: dict[Key, list[str]] = {}
        self.unit = file.unit
        self._add(format.reread(file).model_dump(mode="json"), (), "")

    @cached_property
    def _by_id(self) -> dict[Key, list[Key]]:
        found: dict[Key, list[Key]] = {}
        for path in self.things:
            if len(path) == 4:
                found.setdefault(path[2:], []).append(path)
        return found

    def parts_called(self, id: str) -> list[Key]:
        """Where the part with this id is, in whatever document. There is only one,
        unless something is wrong with the file."""
        return self._by_id.get(("parts", id), [])

    def steps_called(self, id: str) -> list[Key]:
        """The same for a step."""
        return self._by_id.get(("steps", id), [])

    def _add(self, fields: Fields, path: Key, kind: str) -> None:
        for name in LISTS.get(kind, []):
            if name not in fields:
                continue  # only a sketch has points
            order: list[str] = []
            self.orders[*path, name] = order
            for item in fields.pop(name) or []:  # a file can leave out rigid groups
                id = item.pop("name" if name == "variables" else "id")
                here = (*path, name, id)
                if here in self.things:
                    where = "/".join(here)
                    message = f"{where} is there twice, so it can't be compared."
                    raise ValueError(f"{message} Give each its own id or name.")
                order.append(id)
                for group in item.get("groups", []):
                    group["edges"] = Unordered(group["edges"])
                if item.get("kind") == "shell":
                    item["open"] = Unordered(item.get("open") or [])
                    for wall in item.get("walls") or []:
                        wall["faces"] = Unordered(wall["faces"])
                if name == "rigid_groups":
                    item["parts"] = Unordered(item["parts"])
                if widths := item.get("widths"):  # what is left out stays out
                    item["widths"] = [
                        {k: v for k, v in width.items() if v is not None}
                        for width in widths
                    ]
                # What is left out stays out.
                for field in ("extent", "place", "path", "realistic", "reach"):
                    if value := item.get(field):
                        item[field] = {k: v for k, v in value.items() if v is not None}
                for field in ("sections", "matches"):  # those of a loft
                    if several := item.get(field):
                        item[field] = [_filled(it) for it in several]
                if name == "joints":
                    if slides := item.get("slides"):
                        item["slides"] = sorted(slides)
                    for field, usual in (("z_is", "z"), ("x_is", "x")):
                        if item.get(field) == usual:
                            del item[field]  # the same as leaving it out
                if places := item.get("places"):  # those of a joint
                    item["places"] = [
                        {k: v for k, v in place.items() if v is not None}
                        for place in places
                    ]
                if sides := item.get("sides"):  # those of a relationship
                    item["sides"] = [
                        {k: v for k, v in side.items() if v is not None}
                        for side in sides
                    ]
                if others := item.get("others"):  # those of a combine
                    item["others"] = [
                        {**it, "place": _tidy_place(it.get("place") or {})}
                        for it in others
                    ]
                place = item.get("place") or {}
                for each in (place, *(item.get("places") or [])):
                    for field in ("at", "offset"):
                        if each.get(field) in ([0, 0], [0, 0, 0]):
                            del each[field]  # the same as leaving it out
                if name == "parts" and place:
                    item["place"] = _tidy_place(place)
                self.things[here] = {}
                self._add(item, here, name)
        if path:
            self.things[path] = fields


def _tidy_place(place: Fields) -> Fields | None:
    """Without what neither moves nor turns the part, which is the same as nothing."""
    moved, turned = place.get("moved"), place.get("turned")
    tidy: Fields = {}
    if moved and any(moved):
        tidy["moved"] = moved
    if turned and turned["angle"]:
        tidy["turned"] = turned
    return tidy or None


def compare(before: EcadFile, after: EcadFile) -> list[Change]:
    """What changed, one sentence each."""
    old, new = Snapshot(before), Snapshot(after)
    renamed = list(rename_variables(old, new))
    return [*renamed, *differences(old, new)]


def differences(old: Snapshot, new: Snapshot) -> Iterator[Change]:
    """What changed, with a renamed variable as one removed and one added."""
    words = _Words(old, new)
    if old.unit != new.unit:
        name = {"mm": "millimeters", "in": "inches"}[new.unit]
        text = f"The file is in {name} now. No size changed."
        yield Change("changed", ("unit",), text, old.unit, new.unit)
    for path in old.things:
        if path not in new.things and path[:-2] in {(), *new.things} and len(path) < 6:
            yield words.removed(path)
    for path in new.things:
        if len(path) == 6 or (len(path) == 4 and path[:2] not in old.things):
            continue  # part of a sketch or document that is described as a whole
        if path not in old.things:
            yield words.added(path)
            continue
        yield from words.changed(path)
        if new.things[path].get("kind") == "sketch":
            yield from words.in_sketch(path)
    for path in new.orders:
        if path[-1] == "steps" and path in old.orders:
            yield from words.moved(path)


def rename_variables(old: Snapshot, new: Snapshot) -> Iterator[Change]:
    """Find variables that got another name, and use the new name in `old` too.

    It has to show: every formula that used the old name now uses the new one.
    """
    before, after = set(old.orders["variables",]), set(new.orders["variables",])
    for name in sorted(before - after):
        fits: list[tuple[str, dict[Key, Fields]]] = []
        for other in sorted(after - before):
            swapped = {
                path: _swap(fields, name, other) for path, fields in old.things.items()
            }
            used = [
                (new.things[path].get(field), value)
                for path, fields in swapped.items()
                if path in new.things
                for field, value in fields.items()
                if value != old.things[path][field]
            ]
            if used and all(now == expected for now, expected in used):
                fits.append((other, swapped))
        if len(fits) != 1:
            continue
        [(other, old.things)] = fits
        old.things["variables", other] = old.things.pop(("variables", name))
        text = f"Variable {name} renamed to {other}."
        where = (f"variables/{name}", f"variables/{other}")
        yield Change("renamed", where, text, name, other)


def _swap(value: Any, name: str, other: str, key: str = "") -> Any:
    if isinstance(value, dict):
        return {k: _swap(v, name, other, k) for k, v in value.items()}
    if isinstance(value, list):
        return [_swap(v, name, other, key) for v in value]
    if isinstance(value, str) and key in format.SIZES:

        def swap(part: re.Match[str]) -> str:
            return other if part[1] == name else part[0]

        return format.FORMULA_PART.sub(swap, value)
    return value


def _filled(value: Any) -> Any:
    """Data without the fields that are left out."""
    if isinstance(value, dict):
        return {k: _filled(v) for k, v in value.items() if v is not None}
    return [*map(_filled, value)] if isinstance(value, list) else value


class _Words:
    """Writes the sentences."""

    def __init__(self, old: Snapshot, new: Snapshot) -> None:
        self.old = old
        self.new = new
        self._units = {**_variable_units(old), **_variable_units(new)}
        self._names = Counter(
            (path[:-1], fields["name"])
            for path, fields in new.things.items()
            if "name" in fields
        )
        self._documents = len(new.orders["documents",])

    # What things and values are called

    def thing(self, path: Key, fields: Fields | None = None) -> str:
        fields = fields or self.new.things.get(path) or self.old.things[path]
        list_name, id = path[-2:]
        kind = fields.get("kind", "")
        match list_name:
            case "variables":
                return f"variable {id}"
            case "points":
                return f"point {id}"
            case "shapes":
                name = fields.get("name")
                return f'{kind} {id} "{name}"' if name else f"{kind} {id}"
            case "constraints":
                return f"{kind} constraint {id}"
            case "dimensions":
                return f"dimension {id} ({kind}, {' to '.join(fields['items'])})"
            case _:
                what = list_name.removesuffix("s")
                if list_name == "steps":
                    called = {**format.CALLED, "insert": "inserted part"}
                    what = called.get(kind, kind)
                if list_name == "rigid_groups":
                    what = "rigid group"
                if list_name == "joints" and kind in format.RELATED:
                    what = "relationship"
                name = f'{what} "{fields["name"]}"'
                if self._names[path[:-1], fields["name"]] > 1:
                    name += f" ({id})"
                if len(path) == 4 and self._documents > 1:
                    name += f" in {self.thing(path[:2])}"
                return name

    def _unit(self, path: Key, field: str) -> str:
        if path[-2] == "variables" and field == "value":
            return self._units.get(path[-1], "")
        fields = self.new.things.get(path) or self.old.things[path]
        return _unit(path, field, fields)

    def _show(self, field: str, value: Any, unit: str = "") -> str:
        match field, value:
            case "areas", None:
                return "the whole sketch"
            case "areas", _:
                return " and ".join(f"({', '.join(a['around'])})" for a in value)
            case "extent", {"kind": "distance", "distance": there, "back": back}:
                far = self._show("distance", there, " mm")
                return f"{far} and {self._show('back', back, ' mm')} the other way"
            case "extent", {"kind": "distance"}:
                return self._show("distance", value["distance"], " mm")
            case "extent", {"kind": "face"}:
                return f"up to {value['face']}"
            case "extent", {"kind": "next"}:
                return "up to the next face"
            case "extent", {"kind": "full"}:
                return "all the way round"
            case "extent", {"kind": "angle"}:
                angle = self._show("angle", value["angle"], " degrees")
                return angle + (", half each way" if value["both_ways"] else "")
            case "extent", _:
                return "all the way through"
            case "place", {"moved": _} | {"turned": _}:
                return self._part_place(value)
            case "place", _:
                return self._place(value)
            case "groups", _:
                return " and ".join(
                    self._show("radius", g.get("radius", g.get("distance")), " mm")
                    + f" on {', '.join(g['edges'])}"
                    for g in value
                )
            case "open", _:
                return _and(value) if value else "nothing"
            case "reach", None:
                return "all of the face"
            case "reach", _:
                far = self._show("distance", value["distance"], " mm")
                return f"for {far} from {value['face']}"
            case "walls", _:
                return " and ".join(
                    f"{self._show('thickness', wall['thickness'], ' mm')} at "
                    f"{', '.join(wall['faces'])}"
                    for wall in value or []
                )
            case "path", {"kind": "helix"}:
                return self._helix(value)
            case "path", _:
                along = ", ".join(item["on"] for item in value["items"])
                turns = ", with rounded turns" if value["corners"] == "round" else ""
                return f"along {along}{turns}"
            case "widths", _:
                return " and ".join(map(self._width, value))
            case "sections", _:
                return " to ".join(map(self._section, value))
            case "matches", _:
                return " and ".join(map(self._match, value or [])) or "nothing"
            case "parts" | "repeats", list():
                return _and(value)
            case "skip", _:
                return _and([f"copy {it}" for it in value]) if value else "none"
            case "shape", dict():
                return self._array_shape(value)
            case "shape", _:  # of the picture of a camera
                wide, high = value
                return f"{wide:g}:{high:g}"
            case "others", _:
                said = [
                    f"{it['part']} ({self._part_place(it['place'])})"
                    if it.get("place")
                    else it["part"]
                    for it in value
                ]
                return f"part{'s' if value[1:] else ''} {_and(said)}"
            case "places", list():
                return " and ".join(map(self._place, value))
            case "sides", list():
                return " with ".join(map(self._side, value))
            case "picture", _:
                size = self._show("size", value["size"], " mm")
                at = self._show("at", value["at"], " mm")
                turned = f", turned {_number(value['turn'])} degrees"
                fade = f"{_number(round(value['fade'] * 100, 1))}% faded"
                where = f"{size} around {at}{turned if value['turn'] else ''}"
                return f"{value['file']}, {where}, {fade}"
            case "limits" | "slide_limits", _:
                low, high = (
                    None
                    if value.get(end) is None
                    else self._show("value", value[end], unit)
                    for end in ("min", "max")
                )
                if low is None or high is None:
                    return f"at most {high}" if low is None else f"{low} or more"
                return self._show("value", [value["min"], value["max"]], unit)
            case _, list():
                return f"({', '.join(self._show(field, v) for v in value)}){unit}"
            case _, bool():
                return "yes" if value else "no"
            case _, int() | float():
                return f"{_number(value)}{unit}"
            case _, str() if field in {*format.SIZES, "description"}:
                return json.dumps(value, ensure_ascii=False)
            case _:
                return str(value)

    def _material(self, file: Snapshot, id: str | None) -> str:
        """The material of a part. Only a copy can have none of its own."""
        if id is None:
            return "that of its original"
        own = file.things.get(("materials", id))
        return f'"{own["name"]}"' if own else id

    def _array_shape(self, shape: Fields) -> str:
        """Where the copies of an array go."""
        shape = {key: value for key, value in shape.items() if value is not None}

        def many(apart: str = "one every") -> str:
            if "count" in shape:
                return f"{self._show('count', shape['count'])} times"
            return f"{apart} {self._show('distance', shape['distance'], ' mm')}"

        def by() -> str:
            return f"by {self._show('by', shape['by'], ' mm')}"

        match shape["kind"]:
            case "line":
                if "by" in shape:
                    far = by()
                else:
                    far = self._show("distance", shape.get("distance", 0), " mm")
                    far += f" along {shape['axis']}"
                each = "to the last one" if shape["to_last"] else "apart"
                text = f"{many()} in a line, {far} {each}"
            case "circle":
                text = f"{many()} around {shape['axis']}"
                if "angle" in shape:
                    angle = self._show("angle", shape["angle"], " degrees")
                    text += f", over {angle}"
            case "curve":
                along = ", ".join(item["on"] for item in shape["path"])
                turned = "" if shape["align"] else ", all facing the same way"
                text = f"{many()} along {along}{turned}"
            case "transform":
                each = [by()] if "by" in shape else []
                if "angle" in shape:
                    angle = self._show("angle", shape["angle"], " degrees")
                    each.append(f"by {angle} around {shape['axis']}")
                text = f"{many()}, each time {_and(each)}"
            case _:
                return f"at the points of {shape['sketch']}, from {shape['first']} on"
        return f"{text}, the opposite way" if shape.get("reverse") else text

    def _helix(self, path: Fields) -> str:
        text = "left-handed " if path["left_handed"] else ""
        text = f"a {text}helix around {path['axis']}"
        if path["reverse"]:
            text += ", the opposite way"
        text += f", with a pitch of {self._show('pitch', path['pitch'], ' mm')}"
        if "turns" in path:
            return f"{text} and {self._show('turns', path['turns'])} turns"
        return (
            f"{text} and a height of {self._show('height', path.get('height'), ' mm')}"
        )

    def _section(self, section: Fields) -> str:
        """One thing that a loft goes through."""
        if section["kind"] == "point":
            return _point(section["at"])
        if "areas" not in section:
            return section["sketch"]
        return f"{section['sketch']}, area {self._show('areas', section['areas'])}"

    def _match(self, match: Fields) -> str:
        places = [
            f"{it['item']} of {it['section']}"
            + (f" at {_number(it['along'])}" if "along" in it else "")
            for it in match["places"]
        ]
        return " with ".join(places)

    def _width(self, width: Fields) -> str:
        """One width of an extrude."""
        if "diameter" in width:
            text = f"diameter {self._show('diameter', width['diameter'], ' mm')}"
        else:
            text = f"{self._show('out', width.get('out', 0), ' mm')} out"
        if "depth" in width:
            text += f" for {self._show('depth', width['depth'], ' mm')}"
        if width.get("taper"):
            text += (
                f" with a taper of {self._show('taper', width['taper'], ' degrees')}"
            )
        return text

    def _side(self, side: Fields) -> str:
        """What a relationship is on, on one of its parts."""
        if "between" in side:
            return f"the middle between {_and(side['between'])}"
        return _point(side["at"]) if "at" in side else side.get("on", "nothing")

    def _related(self, fields: Fields) -> str:
        """What a relationship does."""
        a, b = map(self._side, fields["sides"])
        size = "angle" if fields["kind"] == "angle" else "offset"
        unit = " degrees" if size == "angle" else " mm"
        size = self._show(size, fields[size], unit)
        far = f", {size} apart" if fields["offset"] else ""
        match fields["kind"]:
            case "align":
                text = f"aligns {a} with {b}{far}"
            case "angle":
                text = f"keeps {size} between {a} and {b}"
            case "center":
                text = f"centers {a} on {b}"
            case _:
                text = f"lets {a} touch {b}{far}"
        return f"{text}, the opposite way" if fields["reverse"] else text

    def _place(self, place: Fields) -> str:
        """Where a plane, axis, point or UCS is."""

        def degrees(field: str) -> str:
            return self._show(field, place[field], " degrees")

        match place.get("kind"):
            case "lean":
                lean, base = self._lean(place), self._measured_from(place)
                return f"leaning {lean} from {base}"
            case "middle" if "between" in place:
                return f"halfway between {_and(place['between'])}"
            case "touching":
                return f"touching {place['on']} at {degrees('angle')}"
            case "measured":
                at = self._show("at", place.get("at", [0, 0]), " mm")
                return f"at {at} on {place['on']}{self._out(place)}"
            case "meeting" if "on" in place:
                return f"where {place['on']} meets {place['through']}"
            case "point" | "corner" | "middle" | "center":
                return f"at {_point(place)}"
            case "meeting":
                words = f"where {_and(place['between'])} meet"
            case "through":
                words = f"through {_and([_point(it) for it in place['through']])}"
            case "square":
                through = _point(place["through"])
                words = f"square to {place['on']} through {through}"
            case "along":
                words = f"along {place['on']}"
            case _:  # a UCS
                if "between" in place:  # a joint can sit there
                    words = f"halfway between {_and(place['between'])}"
                else:
                    words = f"at {_point(place['at'])}"
                for axis in "zx":
                    if axis in place:
                        words += f", {axis} along {place[axis]}"
                if place["turn"]:
                    words += f", turned {degrees('turn')}"
                if "offset" in place:
                    words += f", moved {self._show('offset', place['offset'], ' mm')}"
        return f"{words}, turned round" if place.get("reverse") else words

    def _part_place(self, place: Fields) -> str:
        """Where a part is now, seen from where it was drawn."""
        words: list[str] = []
        if turned := place.get("turned"):
            angle = self._show("angle", turned["angle"], " degrees")
            words.append(f"turned {angle} around {self._show('at', turned['around'])}")
        if moved := place.get("moved"):
            words.append(f"moved by {self._show('at', moved, ' mm')}")
        return f"{' and '.join(words)} from where it was drawn"

    def _out(self, place: Fields) -> str:
        out = place["offset"]
        return f", {self._show('offset', out, ' mm')} out" if out else ""

    def _lean(self, place: Fields) -> str:
        leans = [
            f"{self._show('toward_x', place[lean], ' degrees')} toward {axis}"
            for lean, axis in (("toward_x", "x"), ("toward_y", "y"))
            if place[lean]
        ]
        return " and ".join(leans) or "0 degrees"

    def _measured_from(self, place: Fields) -> str:
        text = place["on"]
        if face := place.get("face"):
            text += f" on {face}"
        at = place.get("at")
        text += f" at {self._show('at', at, ' mm')}" if at else ""
        return text + self._out(place)

    def _details(self, path: Key, fields: Fields) -> str:
        """What to say about something that was added or removed."""
        match path[-2]:
            case "variables" | "dimensions":
                value = self._show("value", fields["value"], self._unit(path, "value"))
                return f", {value}"
            case "materials":
                shaded, color = fields.get("shaded"), fields["realistic"]["color"]
                also = f", and {shaded['color']} when shaded" if shaded else ""
                return f", {color}{also}"
            case "joints" if fields["kind"] in format.RELATED:
                parts = " and ".join(fields["parts"])
                return f" between {parts}, which {self._related(fields)}"
            case "joints":
                text = f" between {' and '.join(fields['parts'])}"
                if places := fields.get("places"):
                    text += f", {self._show('places', places)}"
                if fields["kind"] == "custom":
                    free = fields.get("slides"), fields.get("turns_around")
                    text += f", which {_moves(*free)}"
                for field in ("z_is", "x_is"):
                    if way := fields.get(field):
                        text += f", with {way} as its {field[0]}"
                return text
            case "rigid_groups":
                return f", which holds {self._show('parts', fields['parts'])} together"
            case "cameras":
                at, there = (self._show(it, fields[it]) for it in ("at", "look_at"))
                return f" at {at} mm, looking at {there}"
            case "steps" if fields["kind"] == "sketch":
                return f" on {fields['on']}"
            case "steps" if "place" in fields:
                return f", {self._show('place', fields['place'])}"
            case "steps" if "extent" in fields:
                how = {"new": "makes", "add": "adds to", "cut": "cuts"}
                extent = self._show("extent", fields["extent"])
                if "axis" in fields:
                    extent += f" around {fields['axis']}"
                if fields.get("taper"):
                    extent += (
                        f", with a taper of {self._show('taper', fields['taper'])}"
                    )
                    extent += " degrees"
                if fields.get("end_size") is not None:
                    percent = self._show("end_size", fields["end_size"])
                    extent += f", ending at {percent}% of its size"
                    if fields.get("about"):
                        extent += f" about {fields['about']}"
                if fields.get("widths"):
                    extent += f", with widths {self._show('widths', fields['widths'])}"
                verb = how[fields["operation"]]
                return f", which {verb} part {fields['part']}, {extent}"
            case "steps" if fields["kind"] == "sweep":
                how = {"new": "makes", "add": "adds to", "cut": "cuts"}
                verb = f"{how[fields['operation']]} part {fields['part']}"
                return f", which {verb}, {self._show('path', fields['path'])}"
            case "steps" if fields["kind"] == "loft":
                how = {"new": "makes", "add": "adds to", "cut": "cuts"}
                verb = f"{how[fields['operation']]} part {fields['part']}"
                through = self._show("sections", fields["sections"])
                smooth = "smoothly " if fields.get("smooth") else ""
                return f", which {verb}, {smooth}from {through}"
            case "steps" if fields["kind"] == "array":
                what = [*(fields.get("repeats") or []), *(fields.get("parts") or [])]
                skip = fields.get("skip")
                left = f", without {self._show('skip', skip)}" if skip else ""
                shape = self._show("shape", fields["shape"])
                return f", which repeats {_and(what)} {shape}{left}"
            case "steps" if fields["kind"] == "mirror":
                what = _and(fields.get("repeats") or [f"part {fields['part']}"])
                return f", which mirrors {what} across {fields['across']}"
            case "steps" if fields["kind"] == "import":
                part, file = fields["part"], fields["file"]
                return f', which makes part {part} of "{fields["solid"]}" in {file}'
            case "steps" if fields["kind"] == "mesh":
                part, file, unit = fields["part"], fields["file"], fields["unit"]
                return f", which makes part {part} of all in {file}, in {unit}"
            case "steps" if fields["kind"] == "insert":
                part, original = fields["part"], fields["original"]
                if across := fields.get("across"):
                    return (
                        f", which makes part {part}, part {original} mirrored across "
                        f"{across}"
                    )
                return f", which makes part {part}, a copy of part {original}"
            case "steps" if fields["kind"] == "shell":
                walls = self._show("thickness", fields["thickness"], " mm")
                text = f", with walls of {walls}"
                if fields.get("walls"):
                    text += f", and {self._show('walls', fields['walls'])}"
                if fields.get("open"):
                    text += f", open at {self._show('open', fields['open'])}"
                return text + (", outward" if fields.get("outward") else "")
            case "steps" if fields["kind"] == "thread":
                what = fields.get("size") or "a thread"
                if fields.get("pitch") is not None:
                    what += " with a pitch of "
                    what += self._show("pitch", fields["pitch"], " mm")
                hand = ", left-handed" if fields.get("left_handed") else ""
                reach = fields.get("reach")
                far = f", {self._show('reach', reach)}" if reach else ""
                return f", which puts {what} on {fields['face']}{far}{hand}"
            case "steps" if fields["kind"] == "combine":
                others, part = self._show("others", fields["others"]), fields["part"]
                kept = " and keeps those too" if fields.get("keep") else ""
                match fields["operation"]:
                    case "join":
                        what = f"joins {others} to part {part}"
                    case "cut":
                        what = f"cuts {others} out of part {part}"
                    case _:
                        what = f"keeps what part {part} shares with {others}"
                return f", which {what}{kept}"
            case "steps":
                return f", {self._show('groups', fields['groups'])}"
            case "parts" if fields.get("place"):
                return f", {self._show('place', fields['place'])}"
            case _:
                return ""

    # The sentences

    def added(self, path: Key, to: str = "") -> Change:
        fields = self.new.things[path]
        text = f"Added {self.thing(path, fields)}{self._details(path, fields)}{to}."
        return Change("added", ("/".join(path),), text, after=fields)

    def removed(self, path: Key, out_of: str = "") -> Change:
        fields = self.old.things[path]
        text = f"Removed {self.thing(path, fields)}{out_of}."
        return Change("removed", ("/".join(path),), text, before=fields)

    def changed(self, path: Key, inside: str = "") -> Iterator[Change]:
        """The fields of one thing. `inside` says which sketch it is in."""
        before, after = self.old.things[path], self.new.things[path]
        if before.get("kind") != after.get("kind"):
            was, now = self.thing(path, before), self.thing(path, after)
            if path[-2] == "joints":  # which is called the same whatever its kind
                now = f"of the kind {after['kind']}"
            text = f"{_capital(was)}{inside} is now {now}."
            where = ("/".join((*path, "kind")),)
            yield Change("changed", where, text, before["kind"], after["kind"])
        thing = self.thing(path) + inside
        if path[-2] == "cameras":
            before, after = {**before}, {**after}
            seen = [
                {it: fields.pop(it) for it in ("at", "look_at", "turn")}
                for fields in (before, after)
            ]
            if seen[0] != seen[1]:  # one thing to do in the app, so one sentence
                where = tuple("/".join((*path, it)) for it in seen[1])
                at, there = (self._show(it, seen[1][it]) for it in ("at", "look_at"))
                text = f"{_capital(thing)} is now at {at} mm, looking at {there}"
                if turn := seen[1]["turn"]:
                    text += f", turned by {turn:g} degrees"
                text += "."
                yield Change("changed", where, text, *seen)
        for field in {**before, **after}:
            # Another kind of thing can have other fields.
            a, b = before.get(field), after.get(field)
            if a != b and field != "kind" and (a or b or None not in (a, b)):
                kind = "renamed" if field == "name" else "changed"
                subject = thing
                if field == "name" and path[-2] == "shapes":  # only by its id
                    subject = self.thing(path, {**after, "name": None}) + inside
                text = self._field(path, subject, field, a, b)
                yield Change(kind, ("/".join((*path, field)),), text, a, b)

    def _field(self, path: Key, thing: str, field: str, a: Any, b: Any) -> str:
        unit = self._unit(path, field)
        old_unit = unit
        if path[-2] == "dimensions":  # an angle can become a distance
            old_unit = _unit(path, field, self.old.things[path])
        if field == "name" and path[-2] == "shapes":
            if b is None:
                return f'{_capital(thing)} is no longer called "{a}".'
            instead = f' instead of "{a}"' if a else ""
            return f'{_capital(thing)} is now called "{b}"{instead}.'
        if field == "name":
            was = self.thing(path, self.old.things[path])
            return f'{_capital(was)} renamed to "{b}".'
        if field == "material":
            was, now = self._material(self.old, a), self._material(self.new, b)
            return f"Material of {thing} changed from {was} to {now}."
        if field == "shaded":
            was, now = (it["color"] if it else "that of Realistic" for it in (a, b))
            return f"Shaded color of {thing} changed from {was} to {now}."
        if field == "realistic":
            was, now = _settings(a), _settings(b)
            said = [
                f"{it} from {self._show(it, was.get(it, 'none'))} "
                f"to {self._show(it, now.get(it, 'none'))}"
                for it in {**was, **now}
                if was.get(it) != now.get(it)
            ]
            return f"Realistic look of {thing} changed: {_and(said)}."
        if field == "place" and path[-2] == "parts":
            if b is None:
                return f"{_capital(thing)} is back where it was drawn."
            return f"{_capital(thing)} is now {self._part_place(b)}."
        if field == "grounded":
            if b is None:
                again = "can stay" if a is False else "no longer stays"
                return f"{_capital(thing)} {again} in place by itself."
            what = "now stays" if b else "no longer stays"
            return f"{_capital(thing)} {what} in place when joints move others."
        if field == "parts" and path[-2] == "rigid_groups":
            said = [
                f"{does} {self._show('parts', those)}"
                for does, those in (
                    ("now holds", [it for it in b if it not in a]),
                    ("no longer holds", [it for it in a if it not in b]),
                )
                if those
            ]
            return f"{_capital(thing)} {' and '.join(said)}."
        if field == "open":
            where = f"now open at {self._show(field, b)}" if b else "closed now"
            return f"{_capital(thing)} is {where}."
        if field == "outward":
            way = "outward" if b else "inward"
            return f"{_capital(thing)} now puts its walls {way}."
        if field == "walls" and not (a and b):
            if b:
                return f"{_capital(thing)} now has walls of {self._show(field, b)}."
            return f"{_capital(thing)} now has the same walls everywhere."
        if field == "group":
            if b is None:
                return f'{_capital(thing)} is no longer in group "{a}".'
            instead = f' instead of "{a}"' if a else ""
            return f'{_capital(thing)} is now in group "{b}"{instead}.'
        if field == "label":
            return f"Moved the label of {thing}."
        if field == "reverse" and path[-2] == "dimensions":
            return f"{_capital(thing)} now measures the angle beside it."
        if field == "side" and path[-2] == "dimensions":
            if b is None:
                return f"{_capital(thing)} no longer says which side it is on."
            return f'{_capital(thing)} is now on the side "{b}" of what it measures to.'
        if field == "reverse" and path[-2] == "joints":
            way = "the opposite way" if b else "the usual way"
            return f"{_capital(thing)} now holds its parts {way} round."
        if field == "slides":
            now = f"now {_moves(b, None)}" if b else "no longer slides"
            return f"{_capital(thing)} {now}."
        if field == "turns_around":
            now = f"now {_moves(None, b)}" if b else "no longer turns"
            return f"{_capital(thing)} {now}."
        if field in {"z_is", "x_is"}:
            usual = field[0]
            now = f"now has {b or usual} of its places as its {usual}"
            return f"{_capital(thing)} {now}, instead of {a or usual}."
        if field == "reverse":
            return f"{_capital(thing)} now goes the opposite way."
        if field == "construction":
            now = "is now" if b else "is no longer"
            return f"{_capital(thing)} {now} a construction line."
        if field == "across":
            if a and b:
                said = f"Changed what {thing} is mirrored across"
                return f"{said} from {a} to {b}."
            now = f"is now mirrored across {b}" if b else "is no longer mirrored"
            return f"{_capital(thing)} {now}."
        if field == "left_handed":
            now = "left-handed" if b else "right-handed"
            return f"{_capital(thing)} is now {now}."
        if field == "reach":
            if not b:
                return f"{_capital(thing)} now covers all of the face."
            return f"{_capital(thing)} now goes {self._show('reach', b)}."
        if field == "keep":
            now = "now keeps" if b else "no longer keeps"
            return f"{_capital(thing)} {now} the parts that it uses."
        if field == "keep_lines":
            now = "now keeps" if b else "no longer keeps"
            return f"{_capital(thing)} {now} the lines where it meets the part."
        by_distance = field == "extent" and a["kind"] == b["kind"] == "distance"
        if by_distance and a.get("back") == b.get("back"):
            field, a, b, unit = "distance", a["distance"], b["distance"], " mm"
        if field == "place" and a and b and a.get("kind") == b.get("kind") == "lean":
            (lean, base), (new_lean, new_base) = (
                (self._lean(place), self._measured_from(place)) for place in (a, b)
            )
            if lean == new_lean:
                now = f"is now measured from {new_base} instead of {base}"
                return f"{_capital(thing)} {now}."
            if base == new_base:
                other = [
                    axis for axis in "xy" if a[f"toward_{axis}"] != b[f"toward_{axis}"]
                ]
                if len(other) == 1 and lean != "0 degrees" != new_lean:
                    [axis] = other
                    was, now = (
                        self._show("toward_x", place[f"toward_{axis}"], " degrees")
                        for place in (a, b)
                    )
                    said = f"Lean of {thing} toward {axis} changed"
                    return f"{said} from {was} to {now}."
                return f"Lean of {thing} changed from {lean} to {new_lean}."
        what = CALLED.get(field, field.replace("_", " "))
        if field == "about" and path[-2] == "steps":
            what = "point to scale about"
        if field == "rho":
            unit = old_unit = ""
        if field == "radius" and path[-2] == "shapes":
            what = "drawn radius"  # a dimension may say otherwise
        if a is None and field != "areas":
            return f"Added {what} {self._show(field, b, unit)} to {thing}."
        if b is None and field != "areas":
            return f"Removed {what} {self._show(field, a, unit)} from {thing}."
        if type(a) is type(b) and not isinstance(a, str) and unit == old_unit:
            was = self._show(field, a)  # the unit once is enough
        else:
            was = self._show(field, a, old_unit)
        now = self._show(field, b, unit)
        subject = thing if field == "value" else f"{what} of {thing}"
        return f"{_capital(subject)} changed from {was} to {now}."

    def in_sketch(self, sketch: Key) -> Iterator[Change]:
        """More than three points, shapes and constraints are counted. Each size gets a
        sentence of its own."""
        name = self.thing(sketch)
        old = [p for p in self.old.things if len(p) == 6 and p[:4] == sketch]
        new = [p for p in self.new.things if len(p) == 6 and p[:4] == sketch]
        gone = [path for path in old if path not in self.new.things]
        extra = [path for path in new if path not in self.old.things]
        for paths, things, verb in (
            (gone, self.old.things, "Removed"),
            (extra, self.new.things, "Added"),
        ):
            counted = [path for path in paths if path[4] != "dimensions"]
            if counted:
                fields = {path[5]: things[path] for path in counted}
                where = tuple("/".join(path) for path in counted)
                link = "from" if verb == "Removed" else "to"
                what = _count(counted, things)
                if len(counted) < 4:
                    what = _and([self.thing(path, things[path]) for path in counted])
                text = f"{verb} {what} {link} {name}."
                if verb == "Removed":
                    yield Change("removed", where, text, before=fields)
                else:
                    yield Change("added", where, text, after=fields)
        for path in gone:
            if path[4] == "dimensions":
                yield self.removed(path, f" from {name}")
        for path in extra:
            if path[4] == "dimensions":
                yield self.added(path, f", to {name}")

        moved: list[Key] = []
        held: dict[tuple[object, object], list[Key]] = {}
        for path in new:
            if path in self.old.things:
                for change in self.changed(path, f" in {name}"):
                    if path[4] == "points" and change.where[0].endswith("/at"):
                        moved.append(path)
                    elif path[4] == "shapes" and change.where[0].endswith("/drawing"):
                        held.setdefault((change.before, change.after), []).append(path)
                    else:
                        yield change
        for (was, now), paths in held.items():
            where = tuple("/".join((*path, "drawing")) for path in paths)
            what = _count(paths, self.new.things)
            if len(paths) == 1:
                what = self.thing(paths[0])
            verb = "is" if len(paths) == 1 else "are"
            text = f'{verb} no longer held as one piece in drawing "{was}"'
            if now:
                instead = f' instead of "{was}"' if was else ""
                text = f'{verb} now held as one piece in drawing "{now}"{instead}'
            text = f"{_capital(what)} in {name} {text}."
            yield Change("changed", where, text, was, now)
        if moved:
            ids = [path[5] for path in moved]
            what = _and(ids) if len(ids) < 4 else f"{len(ids)} points"
            yield Change(
                "changed",
                tuple("/".join((*path, "at")) for path in moved),
                f"Moved {what} in {name}, as drawn.",
                {path[5]: self.old.things[path]["at"] for path in moved},
                {path[5]: self.new.things[path]["at"] for path in moved},
            )

    def moved(self, steps: Key) -> Iterator[Change]:
        before, after = self.old.orders[steps], self.new.orders[steps]
        a = [id for id in before if id in after]
        b = [id for id in after if id in before]
        if a == b:
            return
        blocks = SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks()
        still = {id for block in blocks for id in a[block.a : block.a + block.size]}
        moves: list[str] = []
        for id in b:
            if id not in still:
                place = after.index(id)
                previous = self.thing((*steps, after[place - 1])) if place else ""
                to = f"after {previous}" if place else "the start"
                moves.append(f"{self.thing((*steps, id))} to {to}")
        where = "/".join((*steps[:-1], "order"))
        yield Change("moved", (where,), f"Moved {_and(moves)}.", before, after)


def _count(paths: Iterable[Key], things: dict[Key, Fields]) -> str:
    kinds = Counter(
        things[path]["kind"] if path[4] == "shapes" else path[4].removesuffix("s")
        for path in paths
    )
    return _and([f"{n} {kind}{'s' if n > 1 else ''}" for kind, n in kinds.items()])


def _point(ref: Fields) -> str:
    of = "" if ref["kind"] == "point" else f"the {ref['kind']} of "
    return of + ("the origin" if ref["on"] == "origin" else ref["on"])


def _and(words: list[str]) -> str:
    return " and ".join([", ".join(words[:-1]), words[-1]] if words[1:] else words)


def _moves(slides: list[str] | None, turns: str | None) -> str:
    """What a custom joint leaves free."""
    words = [f"slides along {_and(slides)}"] if slides else []
    if turns:
        words.append("turns every way" if turns == "free" else f"turns around {turns}")
    return " and ".join(words)


def _capital(text: str) -> str:
    return text[0].upper() + text[1:]


def _number(value: float) -> str:
    whole = float(value).is_integer() and abs(value) < 1e15
    return str(int(value) if whole else value)


def _unit(path: Key, field: str, fields: Fields) -> str:
    if field == "limits" or (field == "value" and fields.get("kind") == "angle"):
        return " degrees"
    if field == "taper" or (path[-2] == "joints" and field == "angle"):
        return " degrees"
    if path[-2] == "joints" and field == "offset":
        return " mm"
    if field == "end_size":
        return "%"
    return (
        " mm" if field in {"value", "radius", "thickness", "at", "slide_limits"} else ""
    )


def _variable_units(file: Snapshot) -> dict[str, str]:
    """The unit of each variable, as far as formulas show it.

    In `length - 10`, length has the unit of the whole. Anything harder is left out:
    in `width / holes`, holes is only a number.
    """
    found: dict[str, set[str]] = {}
    pairs: list[tuple[str, str]] = []  # these two have the same unit
    for path, fields in file.things.items():
        for field, value in fields.items():
            for _, key, text in format.strings({field: value}):
                if key not in format.SIZES or "(" in text:
                    continue
                if key in format.PERCENT | format.COUNTS:  # which are only numbers
                    continue
                for term in re.split("[+-]", text):
                    name = term.strip()
                    if ("variables", name) not in file.things:
                        continue
                    if path[-2] == "variables":
                        pairs.append((name, path[-1]))
                    else:
                        inner = field not in {"limits", "value"}
                        unit = " mm" if inner else _unit(path, field, fields)
                        if key in format.ANGLES:
                            unit = " degrees"
                        found.setdefault(name, set()).add(unit)
    for _ in pairs:
        for a, b in pairs:
            both = found.get(a, set()) | found.get(b, set())
            if both:
                found[a], found[b] = both, both
    return {name: next(iter(units)) for name, units in found.items() if len(units) == 1}


def overlaps(change: Change, places: Iterable[Key]) -> bool:
    """Whether a change is in, or around, one of these places."""
    keys = [tuple(where.split("/")) for where in change.where]
    return any(a[: len(b)] == b[: len(a)] for a in keys for b in places)


def _settings(realistic: Fields) -> Fields:
    """Each setting of a look by itself, also of a coat or sheen it doesn't have."""
    flat = {key: it for key, it in realistic.items() if key not in WITHOUT}
    for layer, none in WITHOUT.items():
        for key, value in (realistic.get(layer) or none).items():
            flat[f"{layer} {key}"] = value
    return flat
