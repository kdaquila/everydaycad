"""Checks what a script passes to the Python API, before anything runs.

Python itself only finds a wrong argument deep inside, in words about something else.
Here the types that are written on each method say what fits, so a new method is checked
as well, without doing anything for it. The checks only look at types. Whether a size is
too big, or a name is there, is up to the method.
"""

import inspect
import os
import sys
import types
import typing
from collections.abc import (
    Callable,
    Collection,
    Iterable,
    Iterator,
    Mapping,
    MappingView,
    Sequence,
    Set,
)
from dataclasses import dataclass, is_dataclass
from functools import partial, wraps
from itertools import permutations
from typing import Annotated, Literal, TypeAliasType, TypeVar, Union, cast

from everydaycad.closest import closest, quoted
from everydaycad.format import NotFound
from everydaycad.formulas import FormulaError
from everydaycad.works import refusal

MESH_ROWS = {
    "up_to": "upTo",
    "add_sketch": "sketchOn",
    "project": "project",
    **dict.fromkeys(("add_plane", "add_axis", "add_point", "add_ucs"), "placeOn"),
    **dict.fromkeys(("revolve", "sweep"), "line"),
}
"""Why a part that is a mesh can't be passed there, as `works.json` calls it."""


class ArgumentError(TypeError, ValueError):
    """A method can't use what was passed to it."""


class WrongSize(ArgumentError, FormulaError):
    """Something else in place of a size, which has always been a FormulaError too."""


class WrongName(ArgumentError, NotFound):
    """Something else in place of an id, which has always been a NotFound too."""


# What the types are called. Only those that need more than their name.
SKETCHED = 'the id or name of something in the sketch, such as "l1"'
FLAT = '"XY", "XZ" or "YZ", a flat face, a plane or a UCS'
STRAIGHT = '"X", "Y" or "Z", an edge, a round face, a line of a sketch or an axis'
WORDS = {
    "Size": 'a number, or a formula in text such as "width / 2"',
    "Flat": FLAT,
    "Straight": STRAIGHT,
    "Spotted": 'a corner, an edge, a face, a point that was added, or "origin"',
    "Seated": "a face, an edge, a corner, a point, a plane, a UCS or a JointPlace",
    "Related": "a face, an edge, a corner, a point, a plane, an axis or a UCS",
    "Pair": "two flat things, such as (slot_left, slot_right)",
    "JointPlace": "JointPlace(at, z=..., offset=(0, 0, 5))",
    "Edged": 'an edge, or its name, such as "plate/l1 & plate/top"',
    "Measurable": "a part, face, edge, corner or point",
    "Around": '"X", "Y", "Z" or a direction, such as (1, 1, 0)',
    "Place3": "three numbers, such as (10, 5, 0)",
    "AreaName": 'an area from sketch.area_at((x, y)), or a list such as ["l1", "-l2"]',
    "WidthName": 'one of its widths, or the id of one, such as "w1"',
    "Drawn": 'an id such as "l1", or what a method such as rectangle gave back',
    "Side": '"ours" or "theirs"',
    "Sketch": "the sketch itself, as add_sketch gave it back",
    "Part": "the part itself, as add_part gave it back",
    "Material": 'a material, such as "steel" or one from add_material',
    "CutWords": '{"on": "plate/top"}',
    "Document": 'a document, such as model.documents["id"]',
    "Face": 'a face, such as part.face("plate/top")',
    "Edge": 'an edge, such as part.edge("plate/l1 & plate/top")',
    "Corner": "a corner, from part.corners",
    "Camera": 'a camera, such as model.cameras["id"]',
    "Width": "Width(depth, diameter=...)",
    "Helix": "Helix(around, pitch, turns=...)",
    "LoftSection": 'a sketch, Outline(sketch, areas=...) or a point such as "top/p1"',
    "OutlineSpot": 'a point such as "foot/p1", or a place on a line or circle, such as '
    '("neck/c1", 0.25)',
    "Path": "a path",
    "PathPoint": "PathPoint(x, y, ahead=(0, 10))",
    "str": "text",
    "bool": "True or False",
    "float": "a number",
    "int": "a whole number",
}
LIST_OF = "a list, and each in it"
IN_SKETCH = {"a", "b", "line", "shape", "curve", "id", "ids", "items", "shapes", "item"}
"""What methods of a sketch call the things in it."""

# What an argument has to be, where its type says too little.
FOR = {
    ("place", "turned"): 'an angle and what to turn around, such as (30, "Z")',
    ("mirror", "about"): 'the id of a line, such as "l1", "x-axis", "y-axis" or the '
    "name of an edge",
    ("set_rho", "conic"): 'the id of a conic curve, such as "k1"',
}

# What people try, and what it is called here.
ALSO = {
    "depth": "distance",
    "length": "distance",
    "height": "distance",
    "thickness": "distance",
    "amount": "distance",
    "to": "up_to",
    "until": "up_to",
    "draft": "taper",
    "flip": "reverse",
    "reversed": "reverse",
    "center": "at",
    "position": "at",
    "origin": "at",
    "location": "at",
    "plane": "on",
    "face": "on",
    "axis": "around",
    "angle": "toward_x",
    "tilt": "toward_x",
    "label": "name",
    "title": "name",
    "author": "by",
    "message": "note",
    "comment": "description",
    "note": "description",
    "radius": "diameter",
    "size": "value",
    "colour": "color",
    "force": "overwrite",
    "line": "path",
    "rotate": "turn",
    "translate": "move",
    "degrees": "angle",
    "spline": "path",
    "ellipse": "conic",
    "image": "trace",
    "add_picture": "trace",
    "add_image": "trace",
    "rotation": "turn",
}
ABOUT = "It turns about its middle. For another place, use about=."
ACROSS = 'Say what to mirror across: about="l1", or "x-axis" or "y-axis".'
FLAT = 'A part is mirrored across something flat: "YZ", "base/l2" or a plane.'
HIGH = "Give its width, and its height follows."
FADE = "Use fade, which goes the other way: 1 - opacity."
RHO = "Use rho, which is weight / (1 + weight)."
BOTH = "To go the other way as well, say how far: back=5."
NO_WORDS = "A dimension has no description. Give its size a variable that has one."
IN_MATERIAL = (
    "A part has the color of its material. Make one: "
    'material=model.add_material("Red", color="#c0392b").'
)
BASE = 'It comes with the base, such as base="glossy paint" or base="felt".'
HINTS = {
    ("add_part", "color"): IN_MATERIAL,
    ("add_material", "like"): 'Did you mean "base"?',
    ("add_material", "finish"): 'Did you mean "base"?',
    ("add_material", "roughness"): BASE,
    ("add_material", "metallic"): BASE,
    ("add_material", "opacity"): BASE,
    ("add_material", "coat"): BASE,
    ("add_material", "sheen"): BASE,
    ("add_material", "texture"): BASE,
    ("dimension", "note"): NO_WORDS,
    ("dimension", "description"): NO_WORDS,
    ("set_dimension", "note"): NO_WORDS,
    ("set_dimension", "description"): NO_WORDS,
    ("save", "comment"): 'Did you mean "note"?',
    ("save", "description"): 'Did you mean "note"?',
    ("loft", "operation"): "The first step makes the part, and later ones add to it. "
    "To take away, use cut=True.",
    ("loft", "ruled"): "It goes straight unless you pass smooth=True.",
    ("loft", "sketches"): 'Did you mean "sections"?',
    ("loft", "outlines"): 'Did you mean "sections"?',
    ("sweep", "operation"): "The first step makes the part, and later ones add to it. "
    "To take away, use cut=True.",
    ("sweep", "along"): 'Did you mean "path"?',
    ("sweep", "corners"): "For rounded turns, use round_corners=True.",
    ("cut", "through"): "Without a distance it goes all the way through.",
    ("cut", "through_all"): "Without a distance it goes all the way through.",
    ("extrude", "operation"): "The first extrude makes the part, and later ones add to "
    "it. To take away, use cut.",
    ("extrude", "cut"): "To take away, use part.cut.",
    ("hole", "through"): "Without a depth it goes all the way through.",
    ("hole", "radius"): "A hole goes by its diameter, which is twice that.",
    ("turn", "center"): ABOUT,
    ("trace", "opacity"): FADE,
    ("place_picture", "opacity"): FADE,
    ("conic", "weight"): RHO,
    ("set_rho", "weight"): RHO,
    ("trace", "height"): HIGH,
    ("trace", "size"): HIGH,
    ("place_picture", "height"): HIGH,
    ("place_picture", "size"): HIGH,
    ("trace", "angle"): 'Did you mean "turn"?',
    ("place_picture", "angle"): 'Did you mean "turn"?',
    ("mirror", "axis"): ACROSS,
    ("mirror", "line"): ACROSS,
    ("mirror", "across"): ACROSS,
    ("extrude", "both"): BOTH,
    ("extrude", "symmetric"): BOTH,
    ("cut", "both"): BOTH,
    ("cut", "symmetric"): BOTH,
    ("circle", "radius"): "A circle goes by its diameter, which is twice that.",
    ("circle", "r"): "A circle goes by its diameter, which is twice that.",
}
IN_DATA = {
    ("Model", "variable_notes"): 'Did you mean "variable_descriptions"?',
    ("Sketch", "points"): "sketch.data.points has them, each with id and at.",
    ("Sketch", "lines"): "sketch.data.shapes has them, each with id and kind.",
    ("Sketch", "shapes"): "sketch.data.shapes has them, each with id and kind.",
}
"""What people look for and only the data has."""
GONE = {("Part", "color"): IN_MATERIAL}
"""What there was before, to look at and to set."""
CHANGES = {
    "name": ["rename"],
    "on": ["put_on"],
    "at": ["place"],
    "sizes": ["resize"],
    "edges": ["add_edges"],
    "opened": ["open_faces", "close_faces"],
    "thickness": ["resize"],
    "walls": ["set_walls"],
    "areas": ["pick_areas"],
    "axis": ["turn_around", "place"],
    "path": ["follow"],
    "sections": ["go_through"],
    "matches": ["match"],
    "around": ["turn_around"],
    "origin": ["place"],
    "part": ["put_in"],
    "moved": ["place"],
    "picture": ["trace"],
    "turned": ["place"],
    "variables": ["set_variable"],
    "parts": ["use"],
    "dimensions": ["set_dimension"],
}
"""The methods that change what can't be set, if the class has them."""

BRACKETS: tuple[type, ...] = (tuple, list)
UNORDERED: tuple[type, ...] = (str, bytes, Mapping, Set)
ONCE: tuple[type, ...] = (Iterator, MappingView)
"""These have an order, but no places to look at."""
PLAIN = (*BRACKETS, str, int, float, dict)
NOT_GUARDED: tuple[type, ...] = (Exception, Mapping)

type Fits = Callable[[object], bool]


@dataclass(frozen=True)
class Kind:
    """What can be passed for one argument."""

    fits: Fits
    words: str
    names: frozenset[str]
    """The types it can have, by name."""
    count: int = 0
    """How many go in brackets, if they have to be that many."""
    item: "Kind | None" = None
    """What goes in the list."""


@dataclass(frozen=True)
class Later:
    """A type that only exists once the CAD libraries are loaded."""

    name: str

    def __or__(self, other: object) -> "Either":
        return Either((self, other))

    def __ror__(self, other: object) -> "Either":
        return Either((other, self))


@dataclass(frozen=True)
class Either:
    every: tuple[object, ...]

    def __or__(self, other: object) -> "Either":
        return Either((*self.every, other))

    def __ror__(self, other: object) -> "Either":
        return Either((other, *self.every))


KNOWN_LATER = {"Face", "Edge", "Corner"}


class _Names(dict[str, object]):
    """The names of a module, with stand-ins for those that aren't loaded."""

    def __missing__(self, name: str) -> object:
        builtins = vars(sys.modules["builtins"])
        return builtins[name] if name in builtins else Later(name)


ANYTHING = Kind(lambda _: True, "", frozenset())
UNSURE = Kind(lambda _: True, "", frozenset({"?"}))


def _kind(annotation: object, names: _Names) -> Kind:
    match annotation:
        case str():
            return _kind(eval(annotation, {}, names), names)  # our own source
        case typing.ForwardRef():
            return _kind(annotation.__forward_arg__, names)
        case Later(name):
            if name not in KNOWN_LATER:
                return UNSURE
            return Kind(partial(_is_called, name), WORDS[name], frozenset({name}))
        case Either(every):
            return _any_of([_kind(each, names) for each in every])
        case TypeAliasType():
            name = annotation.__name__
            if name == "Size":
                return Kind(_is_size, WORDS[name], frozenset({name}))
            inner = _kind(annotation.__value__, names)
            return Kind(inner.fits, WORDS.get(name, inner.words), inner.names | {name})
        case TypeVar():
            bound = annotation.__bound__
            return ANYTHING if bound is None else _kind(bound, names)
        case _:
            pass
    origin, inside = typing.get_origin(annotation), typing.get_args(annotation)
    if origin in (Annotated, typing.Required):
        return _kind(inside[0], names)
    if origin in (Union, types.UnionType):
        return _any_of([_kind(each, names) for each in inside])
    if origin is Literal:
        options = frozenset(inside)
        fits: Fits = lambda value: isinstance(value, str) and value in options  # noqa: E731
        return Kind(fits, quoted(map(str, inside)), frozenset({"Literal"}))
    if origin is tuple and Ellipsis not in inside:
        return _fixed([_kind(each, names) for each in inside])
    if isinstance(origin, type) and issubclass(origin, Mapping):
        return _mapping(*(_kind(each, names) for each in inside))
    if isinstance(origin, type) and issubclass(origin, Iterable):
        return _several(_kind(inside[0], names))
    if annotation is None or annotation is types.NoneType:
        return Kind(lambda value: value is None, "", frozenset({"None"}))
    if typing.is_typeddict(annotation):
        return _instance(dict, getattr(annotation, "__name__", ""))
    if isinstance(annotation, type) and annotation is not object:
        return _instance(annotation)
    return ANYTHING


def _in_order(value: object) -> Sequence[object] | None:
    """What is in a tuple, or in something that does as one, such as a numpy array or
    a Vector. What can only be gone through once is left alone."""
    if isinstance(value, BRACKETS):
        return value
    if isinstance(value, (*UNORDERED, *ONCE)) or not isinstance(value, Iterable):
        return None
    try:
        return None if iter(value) is value else list(value)
    except TypeError:  # an array of numpy with a single number
        return None


def _is_called(name: str, value: object) -> bool:
    return any(it.__name__ == name for it in type(value).__mro__)


def _is_size(value: object) -> bool:
    # Formulas says what is wrong with other numbers, such as those of numpy.
    return isinstance(value, str) or _is_number(value)


def _is_yes_or_no(value: object) -> bool:
    if type(value).__name__ in ("bool", "bool_"):  # the second one is of numpy
        return True
    return isinstance(value, int) and value in (0, 1)


def _is_number(value: object) -> bool:
    return hasattr(value, "__float__") and not isinstance(value, bool)


def _instance(wanted: type, called: str = "") -> Kind:
    name = called or wanted.__name__
    words = WORDS.get(name) or _a(name)
    fits: Fits = lambda value: isinstance(value, wanted)  # noqa: E731
    if wanted is float:
        fits = _is_number
    elif wanted is bool:
        fits = _is_yes_or_no
    elif issubclass(wanted, os.PathLike):
        fits = lambda value: isinstance(value, os.PathLike)  # noqa: E731
    elif wanted is int:
        fits = lambda value: hasattr(value, "__index__") and not isinstance(value, bool)  # noqa: E731
    return Kind(fits, words, frozenset({name}))


def _any_of(kinds: Sequence[Kind]) -> Kind:
    checks = [kind.fits for kind in kinds]
    every = list(dict.fromkeys(kind.words for kind in kinds if kind.words))
    comma = "," if "," in "".join(every) else ""
    words = f"{comma} or ".join(every)
    for each in every:
        words = words.replace(f"{comma} or {LIST_OF} {each}", ", or a list of those")
        for count in ("two", "three"):
            many = f"{comma} or {count} things in brackets, each {each}"
            words = words.replace(many, f", or {count} of those in brackets")
    return Kind(
        lambda value: any(fits(value) for fits in checks),
        words,
        frozenset().union(*(kind.names for kind in kinds)),
        max(kind.count for kind in kinds),
        next((kind.item for kind in kinds if kind.item), None),
    )


def _fixed(kinds: Sequence[Kind]) -> Kind:
    """That many in brackets. A list will do too."""
    checks = [kind.fits for kind in kinds]

    def fits(value: object) -> bool:
        items = _in_order(value)
        return (
            items is not None
            and len(items) == len(checks)
            and all(check(each) for check, each in zip(checks, items, strict=True))
        )

    count = {2: "two", 3: "three"}.get(len(kinds), str(len(kinds)))
    if kinds[0].names == {"int"}:
        words = f"{count} whole numbers in brackets, such as (10, 5)"
    elif kinds[0].names <= {"Size", "float", "int"}:
        what = "sizes" if "Size" in kinds[0].names else "numbers"
        example = ", ".join(["10", "5", "0"][: len(kinds)])
        words = f"{count} {what} in brackets, such as ({example})"
    else:
        words = f"{count} things in brackets, each {kinds[0].words}"
    return Kind(fits, words, frozenset({"tuple"}), len(kinds))


def _several(kind: Kind) -> Kind:
    def fits(value: object) -> bool:
        if isinstance(value, str | bytes) or not isinstance(value, Iterable):
            return False
        # Anything else could only be gone through once.
        return not isinstance(value, BRACKETS) or all(map(kind.fits, value))

    words = f"{LIST_OF} {kind.words}" if kind.words else "a list"
    return Kind(
        fits, words, frozenset({"list"} | (kind.names & {"Part", "Sketch"})), item=kind
    )


def _mapping(key: Kind, item: Kind) -> Kind:
    def fits(value: object) -> bool:
        return isinstance(value, Mapping) and all(
            key.fits(name) and item.fits(each) for name, each in value.items()
        )

    words = f"{{name: value}}, and each value {item.words}"
    if "Size" in item.names:
        words = 'such as {"y": 20}'
    if item.words == WORDS["Side"]:
        words = 'such as {"variables/length/value": "theirs"}, with "ours" or "theirs"'
    return Kind(fits, words, frozenset({"dict"}))


class _Rules:
    """What one method takes."""

    def __init__(self, method: Callable[..., object], owner: str) -> None:
        self.owner, self.name = owner, method.__name__
        names = _Names(vars(sys.modules[method.__module__]))
        self.kinds: dict[str, Kind] = {}
        self.places: list[str] = []
        self.needed: list[str] = []
        self.rest: Kind | None = None
        self.rest_name = ""
        self.takes_any = False
        shown: list[str] = []
        for each in inspect.signature(method).parameters.values():
            if each.annotation is inspect.Parameter.empty:
                kind = ANYTHING
            elif each.kind is each.VAR_KEYWORD:
                self._add_words(each.annotation, names, shown)
                continue
            else:
                kind = _kind(each.annotation, names)
            if kind.names == {"bool"} and each.default is not each.empty:
                # A script may pass on what it didn't get itself.
                kind = _any_of([kind, _kind(None, names)])
            if each.kind is each.VAR_POSITIONAL:
                self.rest, self.rest_name = kind, each.name
                shown.append(f"*{each.name}")
                continue
            if each.kind is each.KEYWORD_ONLY:
                shown.append(f"{each.name}=")
            else:
                self.places.append(each.name)
                if each.name != "self":
                    shown.append(each.name)
            self.kinds[each.name] = kind
            if each.default is each.empty:
                self.needed.append(each.name)
        called = owner if self.name == "__init__" else self.name
        self.called = called
        self.how = f"{called}({', '.join(shown)})"

    def _add_words(self, annotation: object, names: _Names, shown: list[str]) -> None:
        """The names in a TypedDict that `Unpack` spreads out."""
        if isinstance(annotation, str):
            annotation = eval(annotation, {}, names)
        inside = typing.get_args(annotation)
        if not inside or not hasattr(inside[0], "__annotations__"):
            self.takes_any = True
            return
        for name, each in inside[0].__annotations__.items():
            each = each.__forward_arg__ if isinstance(each, typing.ForwardRef) else each
            # A script may pass on what it didn't get itself.
            self.kinds[name] = _any_of([_kind(each, names), _kind(None, names)])
            shown.append(f"{name}=")

    def check(self, args: tuple[object, ...], named: dict[str, object]) -> None:
        """This runs for every call, so it is quick as long as all is well."""
        places, kinds = self.places, self.kinds
        for name, value in zip(places, args, strict=False):
            if not kinds[name].fits(value):
                raise self._wrong(name, value, args, named)
        if len(args) > len(places):
            for value in args[len(places) :]:
                if self.rest is None:
                    raise self._too_many(args)
                if not self.rest.fits(value):
                    raise self._misfit(self.rest_name, self.rest, value)
        for name, value in named.items():
            if name not in kinds:
                if not self.takes_any:
                    raise self._unknown(name)
            elif name in places[: len(args)]:
                message = f"{self.called} got {name} twice. It goes {self.how}."
                raise ArgumentError(message)
            elif not kinds[name].fits(value):
                raise self._wrong(name, value, args, named)
        for name in self.needed:
            if name not in named and name not in places[: len(args)]:
                message = f"{self.called} also needs {name}"
                words = self._words(name)
                message += f", which is {words}" if words else ""
                raise ArgumentError(f"{message}. It goes {self.how}.")

    def settled(
        self, args: tuple[object, ...], named: dict[str, object]
    ) -> tuple[tuple[object, ...], dict[str, object]] | None:
        """The same, with a tuple for each place that comes as something to go through,
        such as `map(float, words)`. None if there is no such thing."""

        def settle(name: str, value: object) -> object:
            kind = self.kinds.get(name, ANYTHING)
            is_place = "tuple" in kind.names and "list" not in kind.names
            if is_place and isinstance(value, ONCE):
                return tuple(value)
            of_places = kind.item and "tuple" in kind.item.names
            if not of_places or not isinstance(value, BRACKETS):
                return value
            is_once = any(isinstance(it, ONCE) for it in value)
            each = (tuple(it) if isinstance(it, ONCE) else it for it in value)
            return list(each) if is_once else value

        places = zip(self.places, args, strict=False)
        found = tuple(settle(name, value) for name, value in places)
        by_name = {name: settle(name, value) for name, value in named.items()}
        both = zip((*args, *named.values()), (*found, *by_name.values()), strict=False)
        if len(args) > len(self.places) or all(old is new for old, new in both):
            return None
        return found, by_name

    def _wrong(
        self,
        name: str,
        value: object,
        args: tuple[object, ...],
        named: dict[str, object],
    ) -> ArgumentError:
        message = self._other_order(args) if name in self.places[: len(args)] else ""
        if message:
            return ArgumentError(f"{message}. It goes {self.how}.")
        return self._misfit(name, self.kinds[name], value)

    def _other_order(self, args: tuple[object, ...]) -> str:
        """What to say if all of it fits in another order."""
        start = 1 if self.places[:1] == ["self"] else 0
        places = self.places[start : len(args)]
        if len(args) > len(self.places) or not 2 <= len(places) <= 5:
            return ""
        given = zip(places, args[start:], strict=False)
        if any(it is None and not self.kinds[place].fits(it) for place, it in given):
            return ""  # It was to be something, and isn't.
        orders = permutations(range(len(places)))
        fitting = [
            order
            for order in orders
            if all(
                self.kinds[place].fits(args[start + at])
                for place, at in zip(places, order, strict=True)
            )
        ]
        moved = (
            [places[at] for at, now in enumerate(fitting[0]) if at != now]
            if fitting
            else []
        )
        if len(fitting) == 1 and len(moved) == 2:
            return f"{moved[0]} and {moved[1]} are the wrong way round"
        # With more than one, only the script's author knows which was meant.
        return "These are in the wrong order" if fitting else ""

    def _misfit(self, name: str, kind: Kind, value: object) -> ArgumentError:
        words = self._words(name) or kind.words or "something else"
        row = MESH_ROWS.get(name) or MESH_ROWS.get(self.called)
        is_part = type(value).__name__ == "Part"
        if row and is_part and getattr(value, "is_mesh", False):
            return ArgumentError(refusal(str(getattr(value, "name", "")), row))
        message = f"{name} has to be {words}, not {shown(value)}."
        hint = self._hint(name, kind, value)
        kinds = {"Size": WrongSize, "str": WrongName}
        wrong = next(
            (error for name, error in kinds.items() if kind.names <= {name, "None"}),
            ArgumentError,
        )
        return wrong(f"{message} {hint}".rstrip())

    def _words(self, name: str) -> str:
        if words := FOR.get((self.called, name)):
            return words
        kind = self.kinds.get(name, self.rest or ANYTHING)
        if self.owner == "Sketch" and name in IN_SKETCH and kind.names <= {"str"}:
            return SKETCHED
        return kind.words

    def _hint(self, name: str, kind: Kind, value: object) -> str:
        """What to pass in place of this one."""
        if isinstance(value, str) and "Literal" in kind.names:
            way = AXES.get(value[1:].upper()) if value.startswith("-") else None
            if way and "tuple" in kind.names:
                return f"For the other way, that is {tuple(-each for each in way)}."
            near = closest(value, [it for it in kind.words.split('"')[1::2]])
            return f'Did you mean "{near}"?' if near else ""
        if name == "direction" and isinstance(value, str) and value.upper() in AXES:
            return f'For "{value}" that is {AXES[value.upper()]}.'
        if type(value).__name__ == "Screw" and hasattr(value, name) and name != "name":
            return f"Pass its .{name}."
        if type(value).__name__ == "Screw" and "Size" in kind.names:
            return "Pick one of its sizes, such as its .normal."
        is_place = "tuple" in kind.names and "str" not in kind.names
        if is_place and type(value).__name__ == "Point":
            return "To use where it is, pass its .at."
        if is_place and _is_number(value) and name == "limits":
            return "Give the lowest and the highest, such as (-90, 90)."
        if "str" in kind.names and kind.names <= {"str"}:
            if self.owner == "Sketch" and _is_number(value) and "value" in self.kinds:
                return f"Give a size by its name: value={value}."
            if name == "about":
                return ""
            if self.owner == "Sketch" and isinstance(value, tuple):
                return 'For 0, 0 use "origin". Elsewhere, add sketch.point(...).'
            if type(value).__name__ in KNOWN_LATER:
                return "Pass its .name."
            if ids := _ids_of(value):
                return f"Pass one id of it: .{', .'.join(ids)}."
            is_step = type(value).__module__ == "everydaycad.api"
            if self.owner == "Sketch" and is_step:
                return ""  # Only what is in the sketch has an id there.
            if isinstance(getattr(value, "id", None), str):
                return "Pass its .id."
        several = list(_in_order(value) or [])
        if "Spotted" in kind.names and any(map(_is_number, several)):
            return (
                'Add a point there first, and pass that: add_point("Tip", (1, 2, 3)).'
            )
        if self.name == "__init__" and name == "x" and len(several) == 2:
            x, y = several
            return f"Pass x and y by themselves: {self.called}({x}, {y})."
        nested = [it for it in several if _in_order(it) is not None]
        if kind.item and "tuple" in kind.item.names and nested:
            odd = next((it for it in several if not kind.item.fits(it)), None)
            return f"What doesn't fit is {shown(odd)}."
        if several and kind.count and len(several) != kind.count:
            return f"It takes {kind.count}, not {len(several)}."
        if any(map(kind.fits, several)) and not {"list", "tuple"} & kind.names:
            return "Pass one, not a list."
        if "list" in kind.names:
            value = next((it for it in several if isinstance(it, str)), value)
        if isinstance(value, str) and "/" in value and "Measurable" in kind.names:
            ways = (f'part.{it}("{value}")' for it in ("face", "edge", "corner"))
            face, edge, corner = ways
            which = (f"{face} or {edge}", edge, corner)[min(value.count(" & "), 2)]
            return f"That is only its name. Get it from its part: {which}."
        if isinstance(value, str) and "str" not in kind.names:
            if "/" in value and "Face" in kind.names:
                way = f'part.face("{value}")'
                return f"That is only its name. Get it from its part: {way}."
            # In a list there may be fewer kinds of things than by themselves.
            names = kind.item.names if several and kind.item else kind.names
            for one, many in (("Sketch", "sketches"), ("Part", "parts")):
                if one in names:
                    return f'By its id or name, that is model.{many}["{value}"].'
        if kind.item and "tuple" not in kind.names and kind.item.fits(value):
            return f"Give a list, even for one: {name}=[...]."
        return ""

    def _unknown(self, name: str) -> ArgumentError:
        message = f'{self.called} has no "{name}".'
        hint = HINTS.get((self.called, name))
        if hint is ACROSS and self.owner != "Sketch":
            hint = FLAT
        if hint is None:
            near = closest(name, [it for it in self.kinds if it != "self"])
            also = ALSO.get(name)
            near = near or (also if also in self.kinds else None)
            hint = f'Did you mean "{near}"?' if near else ""
        return ArgumentError(f"{message} {hint}".rstrip() + f" It goes {self.how}.")

    def _too_many(self, args: tuple[object, ...]) -> ArgumentError:
        extra = args[len(self.places)]
        message = f"{self.called} doesn't take {shown(extra)} there"
        if any(it not in self.places for it in self.kinds):
            message += ". The ones with = go by name"
        return ArgumentError(f"{message}. It goes {self.how}.")


AXES = {"X": (1, 0, 0), "Y": (0, 1, 0), "Z": (0, 0, 1)}


def shown(value: object) -> str:
    """A value in a message."""
    if value is None or isinstance(value, PLAIN):
        text = f'"{value}"' if isinstance(value, str) else repr(value)
        return text if len(text) <= 60 else f"{text[:57]}..."
    name = type(value).__name__
    id = getattr(value, "id", None)
    return f'{name} "{id}"' if isinstance(id, str) else _a(name)


def _a(name: str) -> str:
    return f"an {name}" if name[0] in "AEIOU" else f"a {name}"


def _ids_of(value: object) -> list[str]:
    """The ids that a method such as `rectangle` gave back."""
    if not is_dataclass(value) or hasattr(value, "id"):
        return []
    return [name for name, each in vars(value).items() if isinstance(each, str)]


def guarded[**P, R](method: Callable[P, R], owner: str = "") -> Callable[P, R]:
    """The same function, which checks what it gets first."""
    rules: _Rules | None = None

    @wraps(method)
    def checked(*args: P.args, **named: P.kwargs) -> R:
        nonlocal rules
        if rules is None:  # The types can name what comes further down in a module.
            rules = _Rules(inspect.unwrap(method), owner)
        try:
            rules.check(args, named)
        except ArgumentError:
            settled = rules.settled(args, named)
            if settled is None:
                raise
        else:
            return method(*args, **named)
        rules.check(*settled)
        return cast("Callable[..., R]", method)(*settled[0], **settled[1])

    return checked


def guard(cls: type, *, makes: bool = False) -> None:
    """Let the methods of a class check what they get, and let it know its attributes.
    `makes` is whether scripts make one of these themselves."""
    for name, each in list(vars(cls).items()):
        if isinstance(each, types.FunctionType) and not name.startswith("_"):
            setattr(cls, name, guarded(each, cls.__name__))
        elif isinstance(each, property) and each.fset:
            setattr(cls, name, each.setter(guarded(each.fset, cls.__name__)))
    if makes:
        setattr(cls, "__init__", guarded(cls.__init__, cls.__name__))  # noqa: B010
    if not is_dataclass(cls):
        setattr(cls, "__setattr__", _set)  # noqa: B010
        setattr(cls, "__getattr__", _missing)  # noqa: B010


def _set(self: object, name: str, value: object) -> None:
    if name[0] != "_" and name not in self.__dict__:
        cls = type(self)
        there = getattr(cls, name, None)
        if isinstance(there, property):
            if there.fset is None:
                raise AttributeError(_read_only(self, name))
        elif not cls.__module__.startswith("everydaycad."):
            pass  # someone's own kind of it
        elif sys._getframe(1).f_code.co_name != "__init__":
            raise AttributeError(_no_attribute(self, name, can_set=True))
    object.__setattr__(self, name, value)


def _missing(self: object, name: str) -> object:
    """Only for what isn't there, or for a property that itself ran into this."""
    if name.startswith("_"):
        raise AttributeError(name)
    if hasattr(type(self), name):
        return object.__getattribute__(self, name)
    # With an object here, Python adds a guess of its own, such as a private name.
    raise AttributeError(_no_attribute(self, name), name=name, obj=None)


def _read_only(self: object, name: str) -> str:
    ways = [it for it in CHANGES.get(name, []) if hasattr(type(self), it)]
    hint = f"Use {ways[0]}(...)." if ways else "It follows from the rest of the model."
    if name == "id":
        hint = "An id never changes."
    return f"{name} of a {type(self).__name__} can't be set. {hint}"


def _no_attribute(self: object, name: str, can_set: bool = False) -> str:
    cls = type(self)
    there = [it for it in dir(cls) if not it.startswith("_")]
    there += [it for it in vars(self) if not it.startswith("_")]
    if can_set:
        there = [
            it
            for it in there
            if not callable(getattr(cls, it, None))
            and getattr(getattr(cls, it, None), "fset", True)
        ]
    one = _a(cls.__name__)
    message = f'{one[0].upper()}{one[1:]} has no "{name}"'
    message += " to set." if can_set else "."
    what = cls.__name__, name
    if hint := GONE.get(what) or (None if can_set else IN_DATA.get(what)):
        return f"{message} {hint}"
    also = ALSO.get(name)
    # Such as `move`, which is far from `remove`.
    alike = [it for it in there if it[0] == name[0].lower()]
    if near := closest(name, alike) or (also if also in there else None):
        return f'{message} Did you mean "{near}"?'
    return f"{message} There is: {', '.join(sorted(there))}."


def guard_all(module: str, made: Collection[type] = ()) -> None:
    """Check everything public that a module of the API defines. Of classes that only
    hold data, just those in `made`, which scripts make themselves."""
    there = vars(sys.modules[module])
    for name, each in list(there.items()):
        if getattr(each, "__module__", "") != module:
            continue
        if isinstance(each, types.FunctionType):
            if not name.startswith("_"):
                there[name] = guarded(each)
        elif isinstance(each, type) and not issubclass(each, NOT_GUARDED):
            guard(each, makes=each in made)
