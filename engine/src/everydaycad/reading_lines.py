"""Reads the lines of DXF and SVG files, in a process of its own.

They come from anywhere. A small one can ask for more work than ever ends, and nothing
in Python can stop that. Here it only takes this process along, as in `reading.py`, and
it is started and spoken to in the same way: as a plain file, so it can't import
anything else of ours.

What comes back is what a sketch can hold: points, and the lines, arcs, circles, curves
and conics between them, with the ends that meet joined. Everything is in the file's own
unit, and how near is near goes by the size of the whole drawing. So giving it another
size only takes a multiplication. What a sketch can't hold is counted.
"""

import faulthandler
import io
import json
import math
import os
import re
import sys
from bisect import bisect_left
from collections import Counter, defaultdict
from collections.abc import Callable, Generator, Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from functools import lru_cache
from itertools import accumulate, islice, pairwise
from pathlib import Path
from typing import Any, BinaryIO
from xml.parsers import expat

MOST_SHAPES = 3000
MOST_PIECES = 100_000
"""How much may be looked at before that, counting what is hidden, twice there or too
small."""
DEEPEST_BLOCK = 16
DEEPEST_ELEMENT = 100
MOST_ELEMENTS = 300_000
"""In an SVG, also those that aren't drawn. Each takes memory."""
LONGEST_ENTITY = 200
"""Characters. Illustrator gives short names to long addresses this way."""

JOINED = 1e-4
"""Ends this near to each other are one point. It is part of the drawing's size, as all
of these are."""
EXACT = 1e-5
"""How far something may be from what is in the file."""
ALIKE = 1e-6
SMOOTH = 1e-3  # radians
SAME = 3e-4
"""How much further apart two shapes can be and still be the same one, as part of the
way between their ends. A curve that stands for a quarter of a circle is about this far
off it."""
STEPS = 64  # along a piece, to find how long it is

type Reply = dict[str, Any]


class Failed(Exception):
    def __init__(self, why: str) -> None:
        super().__init__(why)
        self.why = why


# What a drawing is made of. A place is a complex number.


@dataclass(frozen=True)
class Affine:
    """Moves, turns, scales and leans."""

    x: complex = 1
    """Where a step along x goes."""
    y: complex = 1j
    at: complex = 0

    def way(self, way: complex) -> complex:
        return way.real * self.x + way.imag * self.y

    def __call__(self, place: complex) -> complex:
        return self.at + self.way(place)

    def after(self, first: "Affine") -> "Affine":
        return Affine(self.way(first.x), self.way(first.y), self(first.at))


@dataclass(frozen=True)
class Straight:
    a: complex
    b: complex

    def ends(self) -> tuple[complex, complex]:
        return self.a, self.b

    def at(self, t: float) -> complex:
        return self.a + (self.b - self.a) * t

    def moved(self, by: Affine) -> "Straight":
        return Straight(by(self.a), by(self.b))

    def furthest(self) -> Iterator[complex]:
        yield from (self.a, self.b)


@dataclass(frozen=True)
class Bent:
    """A cubic curve."""

    a: complex
    b: complex
    c: complex
    d: complex

    def ends(self) -> tuple[complex, complex]:
        return self.a, self.d

    def at(self, t: float) -> complex:
        s = 1 - t
        return (
            s * s * s * self.a
            + 3 * s * s * t * self.b
            + 3 * s * t * t * self.c
            + t * t * t * self.d
        )

    def moved(self, by: Affine) -> "Bent":
        return Bent(*map(by, (self.a, self.b, self.c, self.d)))

    def halves(self) -> "tuple[Bent, Bent]":
        ab, bc, cd = (
            (p + q) / 2
            for p, q in ((self.a, self.b), (self.b, self.c), (self.c, self.d))
        )
        abc, bcd = (ab + bc) / 2, (bc + cd) / 2
        middle = (abc + bcd) / 2
        return Bent(self.a, ab, abc, middle), Bent(middle, bcd, cd, self.d)

    def furthest(self) -> Iterator[complex]:
        yield from (self.a, self.d)
        # Where it turns back along x or y, its slope there is 0.
        p, q, r = self.b - self.a, self.c - self.b, self.d - self.c
        for axis in ("real", "imag"):
            u, v, w = (float(getattr(it, axis)) for it in (p, q, r))
            for t in _roots(u - 2 * v + w, 2 * (v - u), u):
                if 0 < t < 1:
                    yield self.at(t)


@dataclass(frozen=True)
class Bow:
    """Part of an ellipse, parabola or hyperbola. `rho` is as in the file format."""

    a: complex
    corner: complex
    b: complex
    rho: float

    def ends(self) -> tuple[complex, complex]:
        return self.a, self.b

    def at(self, t: float) -> complex:
        weight = self.rho / (1 - self.rho)
        parts = ((1 - t) ** 2, 2 * t * (1 - t) * weight, t * t)
        total = sum(parts)
        places = (self.a, self.corner, self.b)
        return sum(p * q for p, q in zip(parts, places, strict=True)) / total

    def moved(self, by: Affine) -> "Bow":
        return Bow(by(self.a), by(self.corner), by(self.b), self.rho)

    def furthest(self) -> Iterator[complex]:
        yield from (self.a, self.b)
        weight = self.rho / (1 - self.rho)
        out, back = self.corner - self.a, self.b - self.corner
        for axis in ("real", "imag"):
            p, r = (weight * float(getattr(it, axis)) for it in (out, back))
            q = float(getattr(self.b - self.a, axis))
            for t in _roots(p - q + r, q - 2 * p, p):
                if 0 < t < 1:
                    yield self.at(t)


@dataclass(frozen=True)
class Oval:
    """Some or all of an ellipse: `center + u cos t + v sin t`, from a t to a t."""

    center: complex
    u: complex
    v: complex
    start: float = 0
    end: float = math.tau

    def line(self) -> Straight | None:
        """What is left of it if it is squeezed flat."""
        u, v = self.u, self.v
        size = max(abs(u), abs(v))
        if size == 0 or abs((u.conjugate() * v).imag) > 1e-9 * size * size:
            return None
        way = (u if abs(u) >= abs(v) else v) / size
        flat = self.moved(Affine(way.conjugate(), way.conjugate() * 1j))
        far = sorted(it.real for it in flat.furthest())
        side = (self.center / way).imag * 1j
        return Straight((far[0] + side) * way, (far[-1] + side) * way)

    @property
    def is_whole(self) -> bool:
        return abs(self.end - self.start) > math.tau - 1e-9

    def ends(self) -> tuple[complex, complex]:
        return self.on(self.start), self.on(self.end)

    def on(self, angle: float) -> complex:
        return self.center + self.u * math.cos(angle) + self.v * math.sin(angle)

    def at(self, t: float) -> complex:
        return self.on(self.start + (self.end - self.start) * t)

    def moved(self, by: Affine) -> "Oval":
        u, v = by.way(self.u), by.way(self.v)
        return Oval(by(self.center), u, v, self.start, self.end)

    def furthest(self) -> Iterator[complex]:
        yield from self.ends()
        low, high = sorted((self.start, self.end))
        for axis in ("real", "imag"):
            turn = math.atan2(getattr(self.v, axis), getattr(self.u, axis))
            first = math.ceil((low - turn) / math.pi)
            for n in range(first, first + 5):
                if low < turn + n * math.pi < high:
                    yield self.on(turn + n * math.pi)

    def bows(self) -> Iterator[Bow]:
        """In pieces of a quarter at most. This is exact."""
        turn = self.end - self.start
        count = max(1, math.ceil(abs(turn) / (math.pi / 2) - 1e-9))
        half = turn / count / 2
        for n in range(count):
            middle = self.start + (2 * n + 1) * half
            corner = self.on(middle) - self.center
            corner = self.center + corner / math.cos(half)
            rho = math.cos(half) / (1 + math.cos(half))
            yield Bow(self.on(middle - half), corner, self.on(middle + half), rho)


type Piece = Straight | Bent | Bow | Oval


def _roots(a: float, b: float, c: float) -> list[float]:
    """Of a t² + b t + c."""
    if abs(a) <= 1e-12 * (abs(b) + abs(c)):
        return [-c / b] if b else []
    under = b * b - 4 * a * c
    if under < 0:
        return []
    return [(-b + sign * math.sqrt(under)) / (2 * a) for sign in (1, -1)]


@dataclass
class Drawing:
    """What was found in a file so far."""

    pieces: list[Piece] = field(default_factory=list[Piece])
    left: Counter[str] = field(default_factory=Counter[str])
    """What a sketch can't hold, and how many of each."""
    unit: str = ""
    """What a length of 1 is. Empty if the file doesn't say."""
    _looked: int = 0

    def look(self) -> None:
        """Call this for everything that is looked at, or a small file could go on for
        ever."""
        self._looked += 1
        if self._looked > MOST_PIECES:
            raise Failed("many")

    def add(self, *pieces: Piece) -> None:
        for piece in pieces:
            self.look()
            if all(abs(it) < 1e12 for it in piece.furthest()):
                self.pieces.append(piece)
            else:  # Also what isn't a number.
                self.left["broken"] += 1


# Splines


@dataclass(frozen=True)
class Spline:
    """A curve in pieces, as nearly every program has them."""

    degree: int
    controls: Sequence[complex]
    knots: Sequence[float]
    weights: Sequence[float]

    def pieces(self, slack: float) -> Iterator[Piece]:
        p, knots = self.degree, self.knots
        fits = len(self.controls) == len(self.weights) == len(knots) - p - 1
        if not fits or not 1 <= p <= 25 or min(self.weights) <= 0:
            raise ValueError("Not a spline.")
        for span in range(p, len(self.controls)):
            if knots[span + 1] - knots[span] > 1e-12 * (knots[-1] - knots[0]):
                yield from self._piece(span, slack)

    def _piece(self, span: int, slack: float) -> Iterator[Piece]:
        """What lies between two knots, first as a Bézier curve of the same degree."""
        p, low, high = self.degree, self.knots[span], self.knots[span + 1]
        places: list[complex] = []
        weights: list[float] = []
        for many in range(p + 1):
            place, weight = self._blend(span, [low] * (p - many) + [high] * many)
            places.append(place)
            weights.append(weight)
        if max(weights) - min(weights) > 1e-9 * max(weights):
            yield from _followed(places, weights, slack)
            return
        places = [it / weights[0] for it in places]
        match places:
            case [a, b]:
                yield Straight(a, b)
            case [a, b, c]:
                yield quadratic(a, b, c)
            case [a, b, c, d]:
                yield Bent(a, b, c, d)
            case _:
                yield from _followed(places, [1.0] * (p + 1), slack)

    def _blend(self, span: int, at: Sequence[float]) -> tuple[complex, float]:
        """The blossom of the spline: its place at `t` is this with `t` every time."""
        p, knots = self.degree, self.knots
        first = span - p
        weights = list(self.weights[first : span + 1])
        places = [w * it for w, it in zip(weights, self.controls[first:], strict=False)]
        for level, t in enumerate(at, 1):
            for n in range(p, level - 1, -1):
                low, high = knots[first + n], knots[first + n + p - level + 1]
                part = (t - low) / (high - low)
                places[n] = (1 - part) * places[n - 1] + part * places[n]
                weights[n] = (1 - part) * weights[n - 1] + part * weights[n]
        return places[p], weights[p]


def quadratic(a: complex, b: complex, c: complex) -> Bent:
    """The same curve as a cubic one."""
    return Bent(a, a + (b - a) * 2 / 3, c + (b - c) * 2 / 3, c)


def _followed(
    places: list[complex], weights: list[float], slack: float, depth: int = 0
) -> Iterator[Piece]:
    """Cubic curves that stay as near as `slack` to a Bézier curve. Its places are
    already times its weights."""
    p = len(places) - 1
    a, d = places[0] / weights[0], places[-1] / weights[-1]
    if p == 2:  # This is exactly a conic.
        weight = weights[1] / math.sqrt(weights[0] * weights[2])
        rho = weight / (1 + weight)
        if 0.01 < rho < 0.99:
            yield Bow(a, places[1] / weights[1], d, rho)
            return
    out = weights[1] / weights[0] * (places[1] / weights[1] - a) * p / 3
    back = weights[-2] / weights[-1] * (places[-2] / weights[-2] - d) * p / 3
    curve = Bent(a, a + out, d + back, d)
    ways = [_cut(places, weights, t) for t in (0.25, 0.5, 0.75)]
    off = max(
        abs(way[0][-1] / way[1][-1] - curve.at(t))
        for way, t in zip(ways, (0.25, 0.5, 0.75), strict=True)
    )
    if off <= slack or depth > 10:
        yield curve
        return
    left, left_weights, right, right_weights = ways[1]
    yield from _followed(left, left_weights, slack, depth + 1)
    yield from _followed(right, right_weights, slack, depth + 1)


def _cut(
    places: list[complex], weights: list[float], t: float
) -> tuple[list[complex], list[float], list[complex], list[float]]:
    """Both halves of a Bézier curve that is cut in two."""
    left, left_weights = [places[0]], [weights[0]]
    right, right_weights = [places[-1]], [weights[-1]]
    while len(places) > 1:
        places = [(1 - t) * a + t * b for a, b in pairwise(places)]
        weights = [(1 - t) * a + t * b for a, b in pairwise(weights)]
        left.append(places[0])
        left_weights.append(weights[0])
        right.append(places[-1])
        right_weights.append(weights[-1])
    return left, left_weights, right[::-1], right_weights[::-1]


# SVG


@dataclass
class Element:
    name: str
    has: dict[str, str]
    inside: "list[Element]" = field(default_factory=list["Element"])
    text: str = ""


NUMBER = re.compile(r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")
LENGTH = re.compile(rf"\s*({NUMBER.pattern})\s*([a-zA-Z%]*)\s*")
PX = 25.4 / 96  # mm
IN_PX = {
    "": 1.0,
    "px": 1.0,
    "mm": 1 / PX,
    "cm": 10 / PX,
    "q": 0.25 / PX,
    "in": 96.0,
    "pt": 96 / 72,
    "pc": 16.0,
}
SHAPES = {"path", "rect", "circle", "ellipse", "line", "polyline", "polygon"}
UNSEEN = {"defs", "symbol", "clippath", "mask", "marker", "pattern", "metadata"}
UNSEEN |= {"title", "desc", "style", "script", "lineargradient", "radialgradient"}
UNSEEN |= {"filter", "font", "view", "animate", "animatetransform", "animatemotion"}
UNSEEN |= {"set", "namedview", "cursor", "solidcolor", "meshgradient"}
LEFT_OUT = {"text": "text", "image": "picture", "foreignobject": "other"}
PASSED_ON = ("fill", "stroke", "visibility")


def read_svg(data: bytes) -> Drawing:
    root, styles = _parse_svg(data)
    if root.name != "svg":
        raise Failed("not_svg")
    reader = _Svg(styles)
    reader.whole(root)
    return reader.drawing


def _parse_svg(data: bytes) -> tuple[Element, str]:
    parser = expat.ParserCreate(namespace_separator="}")
    top = Element("", {})
    stack = [top]
    styles: list[str] = []
    count = 0

    def start(name: str, has: dict[str, str]) -> None:
        nonlocal count
        count += 1
        if count > MOST_ELEMENTS:
            raise Failed("many")
        if len(stack) > DEEPEST_ELEMENT:
            raise Failed("deep")
        where, _, plain = name.rpartition("}")
        # Editors put things of their own in the file, which aren't part of the picture.
        is_ours = where in {"", "http://www.w3.org/2000/svg"}
        called = plain.lower() if is_ours else "metadata"
        element = Element(called, {id.rpartition("}")[2]: it for id, it in has.items()})
        stack[-1].inside.append(element)
        stack.append(element)

    def end(_: str) -> None:
        element = stack.pop()
        if element.name == "style":
            styles.append(element.text)

    def write(text: str) -> None:
        if stack[-1].name == "style":
            stack[-1].text += text

    def entity(
        _name: str,
        _is_parameter: int,
        value: str | None,
        _base: str | None,
        _system: str | None,
        _public: str | None,
        _notation: str | None,
    ) -> None:
        # One that means another one can grow without end, and one that is elsewhere is
        # none of our business.
        if value is None or "&" in value or len(value) > LONGEST_ENTITY:
            raise Failed("entities")

    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = write
    parser.EntityDeclHandler = entity
    parser.SetParamEntityParsing(expat.XML_PARAM_ENTITY_PARSING_NEVER)
    try:
        parser.Parse(data, True)
    except expat.ExpatError:
        raise Failed("unreadable") from None
    return top.inside[0], "\n".join(styles)


def _length(text: str | None, whole: float = 0) -> float:
    """In px. A part of something else, such as 50%, is part of `whole`."""
    found = LENGTH.fullmatch(text or "")
    if not found:
        return 0
    size, unit = float(found[1]), found[2].lower()
    if unit == "%":
        return whole * size / 100
    if unit in {"em", "rem"}:
        return size * 16
    return size * IN_PX.get(unit, 1)


IN_DEGREES = {"": 1.0, "deg": 1.0, "rad": math.degrees(1), "turn": 360.0, "grad": 0.9}


def _transform(text: str) -> tuple[Affine, bool]:
    """Also as styles write it, such as `translateX(2mm)`. And whether all of it was
    understood."""
    all = Affine()
    is_sure = True
    for name, inside in re.findall(r"([a-zA-Z0-9]+)\s*\(([^)]*)\)", text):
        numbers: list[float] = []
        for size, unit in re.findall(rf"({NUMBER.pattern})([a-zA-Z%]*)", inside):
            one = {**IN_PX, **IN_DEGREES}.get(unit.lower())
            is_sure = is_sure and one is not None
            numbers.append(float(size) * (one or 0))
        n = [*numbers, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
        match name.lower():
            case "matrix" if len(numbers) == 6:
                one = Affine(complex(n[0], n[1]), complex(n[2], n[3]), complex(*n[4:6]))
            case "translate":
                one = Affine(at=complex(n[0], n[1]))
            case "translatex":
                one = Affine(at=n[0])
            case "translatey":
                one = Affine(at=n[0] * 1j)
            case "scalex" if numbers:
                one = Affine(n[0])
            case "scaley" if numbers:
                one = Affine(1, n[0] * 1j)
            case "scale" if numbers:
                y = numbers[1] if len(numbers) > 1 else n[0]
                one = Affine(n[0], y * 1j)
            case "rotate":
                way = complex(
                    math.cos(math.radians(n[0])), math.sin(math.radians(n[0]))
                )
                about = complex(n[1], n[2])
                one = Affine(way, way * 1j, about - about * way)
            case "skewx":
                one = Affine(1, complex(math.tan(math.radians(n[0])), 1))
            case "skewy":
                one = Affine(complex(1, math.tan(math.radians(n[0]))))
            case _:
                is_sure = False
                continue
        all = all.after(one)
    return all, is_sure


PLAIN = re.compile(r"([a-z]*)((?:[.#][\w-]+)*)", re.IGNORECASE)
"""A kind of style rule that is understood, such as `path.cls-1`."""
SPECIAL = re.compile(r"@[^{};]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}")
"""Styles that only sometimes count, such as for printing."""
MATTERS = re.compile(
    r"(display|visibility|transform|clip-path|mask)\s*:"
    r"|(fill|stroke)\s*:\s*(none|transparent)"
)


def _without_notes(styles: str) -> str:
    return re.sub(r"/\*.*?\*/", "", styles, flags=re.DOTALL)


def _rules(styles: str) -> list[tuple[str, dict[str, str]]]:
    """Which things have which style, in plain rules such as `.cls-1 { fill: none }`."""
    styles = SPECIAL.sub("", _without_notes(styles))
    return [
        (one.strip(), _declared(inside))
        for names, inside in re.findall(r"([^{}]+)\{([^{}]*)\}", styles)
        for one in names.split(",")
    ]


def _declared(text: str) -> dict[str, str]:
    pairs = (it.split(":", 1) for it in text.split(";") if ":" in it)
    return {
        name.strip().lower(): value.replace("!important", "").strip()
        for name, value in pairs
    }


class _Svg:
    def __init__(self, styles: str) -> None:
        self.drawing = Drawing()
        self._rules: dict[str, dict[str, str]] = {}
        self._mixed: dict[str, list[tuple[set[str], dict[str, str]]]] = defaultdict(
            list
        )
        """Those with more than one thing in front, by the last of these."""
        special = " ".join(SPECIAL.findall(_without_notes(styles)))
        self.drawing.left["styles"] += len(MATTERS.findall(special))
        for name, says in _rules(styles):
            found = PLAIN.fullmatch(name)
            if not found:
                text = ";".join(f"{key}:{value}" for key, value in says.items())
                self.drawing.left["styles"] += bool(MATTERS.search(text))
                continue
            names = re.findall(r"[.#][\w-]+", found[2]) + [found[1]] * bool(found[1])
            if len(names) > 1:
                self._mixed[names[0]].append((set(names), says))
            else:
                self._rules.setdefault(name, {}).update(says)
        self._ids: dict[str, Element] = {}

    def whole(self, root: Element) -> None:
        queue = [root]
        for element in queue:
            if id := element.has.get("id"):
                self._ids.setdefault(id, element)
            queue += element.inside
        view = _view_box(root)
        sizes = [LENGTH.fullmatch(root.has.get(it, "")) for it in ("width", "height")]
        units = [it[2].lower() for it in sizes if it and float(it[1]) > 0]
        wide, high = (
            _length(root.has.get(it)) if size and size[2] != "%" else 0
            for it, size in zip(("width", "height"), sizes, strict=True)
        )
        if view and not wide and not high:
            wide, high = view[2], view[3]
        elif view:
            wide = wide or high * view[2] / view[3]
            high = high or wide * view[3] / view[2]
        place = _fit(root, view, wide, high)
        if any(unit in IN_PX and unit not in {"", "px"} for unit in units):
            self.drawing.unit = "mm"
            place = Affine(PX, PX * 1j).after(place)
        # In an SVG, y goes down.
        place = Affine(1, -1j).after(place)
        style = self._style(root, {})
        if style.get("display") == "none":
            self.drawing.left["hidden"] += self._count(root)
            return
        if text := style.get("transform"):
            place = place.after(self._turned(text, style))
        self._inside(root, place, style, view or (0, 0, wide, high), 0)

    def _turned(self, text: str, style: Mapping[str, str]) -> Affine:
        by, is_sure = _transform(text)
        if text.strip() != "none" and (style.get("transform-origin") or not is_sure):
            self.drawing.left["pivot"] += 1
        return by

    def _inside(
        self,
        element: Element,
        place: Affine,
        style: Mapping[str, str],
        view: tuple[float, float, float, float],
        depth: int,
    ) -> None:
        for each in element.inside:
            self._element(each, place, style, view, depth + 1)
            if element.name == "switch" and each.name not in UNSEEN:
                return  # Only the first one counts.

    def _style(self, element: Element, above: Mapping[str, str]) -> dict[str, str]:
        style = {name: above[name] for name in PASSED_ON if name in above}
        style |= element.has
        names = [
            element.name,
            *(f".{it}" for it in element.has.get("class", "").split()),
        ]
        names.append(f"#{element.has.get('id', '')}")
        for name in names:
            style |= self._rules.get(name, {})
        if self._mixed:
            for name in names:
                for needs, says in self._mixed.get(name, ()):
                    if needs <= set(names):
                        style |= says
        return style | _declared(element.has.get("style", ""))

    def _element(
        self,
        element: Element,
        place: Affine,
        above: Mapping[str, str],
        view: tuple[float, float, float, float],
        depth: int,
    ) -> None:
        drawing = self.drawing
        drawing.look()
        name, has = element.name, element.has
        if name in UNSEEN:
            return
        if depth > DEEPEST_ELEMENT:
            raise Failed("deep")
        style = self._style(element, above)
        if style.get("display") == "none":
            drawing.left["hidden"] += self._count(element)
            return
        if text := style.get("transform"):
            place = place.after(self._turned(text, style))
        if any(style.get(it, "none") != "none" for it in ("clip-path", "mask")):
            drawing.left["clipped"] += 1
        if name in {"g", "a", "switch"}:
            self._inside(element, place, style, view, depth)
        elif name == "svg":
            wide = _length(has.get("width", "100%"), view[2])
            high = _length(has.get("height", "100%"), view[3])
            inner = _view_box(element)
            corner = complex(
                _length(has.get("x"), view[2]), _length(has.get("y"), view[3])
            )
            place = place.after(Affine(at=corner))
            whole = place
            place = place.after(_fit(element, inner, wide, high))
            before = len(drawing.pieces)
            self._inside(element, place, style, inner or (0, 0, wide, high), depth)
            if style.get("overflow") not in {"visible", "auto"}:
                self._cut_off(before, whole, wide, high)
        elif name == "use":
            self._use(element, place, style, view, depth)
        elif name in SHAPES:
            is_hidden = style.get("visibility") in {"hidden", "collapse"}
            is_clear = style.get("fill") in {"none", "transparent"} and style.get(
                "stroke", "none"
            ) in {"none", "transparent"}
            if is_hidden or is_clear:
                drawing.left["hidden"] += 1
                return
            if any(
                style.get(it, "none") != "none"
                for it in ("marker", "marker-start", "marker-mid", "marker-end")
            ):
                drawing.left["marker"] += 1
            pieces, is_broken = _svg_shape(element, view)
            drawing.left["broken"] += is_broken
            drawing.add(*(it.moved(place) for it in pieces))
        else:
            drawing.left[LEFT_OUT.get(name, "other")] += 1

    def _cut_off(self, before: int, place: Affine, wide: float, high: float) -> None:
        """Says so if what came in after `before` sticks out of this box."""
        area = (place.x.conjugate() * place.y).imag
        if not area or wide <= 0 or high <= 0:
            return
        slack = 1e-6 * max(wide, high)
        for piece in self.drawing.pieces[before:]:
            for at in piece.furthest():
                off = at - place.at
                x = (off.conjugate() * place.y).imag / area
                y = (place.x.conjugate() * off).imag / area
                if not (-slack <= x <= wide + slack and -slack <= y <= high + slack):
                    self.drawing.left["clipped"] += 1
                    return

    def _count(self, element: Element) -> int:
        """How many shapes there are inside, but at least one."""
        queue = [element]
        for each in queue:
            queue += each.inside
        return max(1, sum(each.name in SHAPES for each in queue))

    def _use(
        self,
        element: Element,
        place: Affine,
        style: Mapping[str, str],
        view: tuple[float, float, float, float],
        depth: int,
    ) -> None:
        has = element.has
        link = has.get("href", "").strip()
        target = self._ids.get(link[1:]) if link.startswith("#") else None
        if target is None:
            self.drawing.left["link"] += 1
            return
        corner = complex(_length(has.get("x"), view[2]), _length(has.get("y"), view[3]))
        place = place.after(Affine(at=corner))
        if target.name != "symbol":
            self._element(target, place, style, view, depth + 1)
            return
        inner = _view_box(target)
        wide = _length(has.get("width", "100%"), view[2])
        high = _length(has.get("height", "100%"), view[3])
        whole = place
        place = place.after(_fit(target, inner, wide, high))
        style = self._style(target, style)
        before = len(self.drawing.pieces)
        self._inside(target, place, style, inner or view, depth + 1)
        if inner and style.get("overflow") not in {"visible", "auto"}:
            self._cut_off(before, whole, wide, high)


def _view_box(element: Element) -> tuple[float, float, float, float] | None:
    numbers = [float(it) for it in NUMBER.findall(element.has.get("viewBox", ""))]
    if len(numbers) != 4 or min(numbers[2:]) <= 0:
        return None
    x, y, wide, high = numbers
    return x, y, wide, high


def _fit(
    element: Element,
    view: tuple[float, float, float, float] | None,
    wide: float,
    high: float,
) -> Affine:
    """Puts what is in the view box into the width and height."""
    if not view or wide <= 0 or high <= 0:
        return Affine()
    x, y = wide / view[2], high / view[3]
    says = element.has.get("preserveAspectRatio", "")
    left = top = 0.0
    if "none" not in says:
        x = y = max(x, y) if "slice" in says else min(x, y)
        parts = {"min": 0.0, "mid": 0.5, "max": 1.0}
        found = re.search(r"x(Min|Mid|Max)Y(Min|Mid|Max)", says)
        across, down = (
            (parts[found[1].lower()], parts[found[2].lower()]) if found else (0.5, 0.5)
        )
        left = (wide - view[2] * x) * across
        top = (high - view[3] * y) * down
    return Affine(x, y * 1j, complex(left - view[0] * x, top - view[1] * y))


def _svg_shape(
    element: Element, view: tuple[float, float, float, float]
) -> tuple[list[Piece], bool]:
    """What it is made of, and whether some of it can't be read."""
    has = element.has
    middle = math.hypot(view[2], view[3]) / math.sqrt(2)

    def size(name: str, whole: float) -> float:
        return _length(has.get(name), whole)

    def place(x: str, y: str) -> complex:
        return complex(size(x, view[2]), size(y, view[3]))

    match element.name:
        case "path":
            return _path(has.get("d", ""))
        case "line":
            return [Straight(place("x1", "y1"), place("x2", "y2"))], False
        case "polyline" | "polygon":
            found = NUMBER.finditer(has.get("points", ""))
            numbers = [float(it[0]) for it in islice(found, 2 * MOST_PIECES + 2)]
            at = [complex(*it) for it in zip(numbers[::2], numbers[1::2], strict=False)]
            if element.name == "polygon" and len(at) > 2:
                at.append(at[0])
            return [Straight(*it) for it in pairwise(at)], len(numbers) % 2 == 1
        case "circle":
            radius = size("r", middle)
            if radius <= 0:
                return [], False
            return [Oval(place("cx", "cy"), radius, radius * 1j)], False
        case "ellipse":
            rx, ry = size("rx", view[2]), size("ry", view[3])
            rx, ry = rx if "rx" in has else ry, ry if "ry" in has else rx
            if min(rx, ry) <= 0:
                return [], False
            return [Oval(place("cx", "cy"), rx, ry * 1j)], False
        case _:
            wide, high = size("width", view[2]), size("height", view[3])
            if min(wide, high) <= 0:
                return [], False
            rx, ry = size("rx", view[2]), size("ry", view[3])
            rx, ry = rx if "rx" in has else ry, ry if "ry" in has else rx
            return _rectangle(place("x", "y"), wide, high, rx, ry), False


def _rectangle(
    at: complex, wide: float, high: float, rx: float, ry: float
) -> list[Piece]:
    rx, ry = min(max(rx, 0), wide / 2), min(max(ry, 0), high / 2)
    if not rx or not ry:
        rx = ry = 0
    pieces: list[Piece] = []
    ways = (1 + 0j, 1j, -1 + 0j, -1j)
    corners = (at + wide, at + complex(wide, high), at + high * 1j, at)
    last = at + rx
    for n, (way, corner) in enumerate(zip(ways, corners, strict=True)):
        next = ways[(n + 1) % 4]

        def scaled(it: complex) -> complex:
            return complex(it.real * rx, it.imag * ry)

        before, after = corner - scaled(way), corner + scaled(next)
        if abs(before - last) > 1e-12 * (wide + high):
            pieces.append(Straight(last, before))
        if rx:
            quarter = (n - 1) * math.pi / 2
            center = corner - scaled(way) + scaled(next)
            pieces.append(Oval(center, rx, ry * 1j, quarter, quarter + math.pi / 2))
        last = after
    return pieces


COMMAND = re.compile(r"\s*,?\s*([MmZzLlHhVvCcSsQqTtAa])")
NEXT_NUMBER = re.compile(rf"\s*,?\s*({NUMBER.pattern})")
FLAG = re.compile(r"\s*,?\s*([01])")
REST = re.compile(r"[\s,]*\Z")
TAKES = {"m": 2, "l": 2, "h": 1, "v": 1, "c": 6, "s": 4, "q": 4, "t": 2, "a": 7, "z": 0}


def _path(text: str) -> tuple[list[Piece], bool]:
    """Like a browser, it keeps what comes before the first mistake."""
    pieces: list[Piece] = []
    here = start = 0j
    handle: tuple[str, complex] = ("", 0)
    """What the last curve came in with, as the next one can go on from it."""
    position = 0
    command = ""
    while not REST.match(text, position):
        if len(pieces) > MOST_PIECES:
            raise Failed("many")
        if found := COMMAND.match(text, position):
            if not command and found[1] not in "mM":
                return pieces, True
            command, position = found[1], found.end()
        elif command in {"", "z", "Z"}:
            return pieces, True
        kind, is_relative = command.lower(), command.islower()
        numbers: list[float] = []
        for n in range(TAKES[kind]):
            is_flag = kind == "a" and n in {3, 4}
            found = (FLAG if is_flag else NEXT_NUMBER).match(text, position)
            if not found:
                return pieces, True
            numbers.append(float(found[1]))
            position = found.end()
        origin = here if is_relative else 0j
        before, came = handle
        handle = ("", 0)
        at = [
            origin + complex(*it)
            for it in zip(numbers[::2], numbers[1::2], strict=False)
        ]
        match kind:
            case "m":
                here = start = at[0]
                command = "l" if is_relative else "L"
                continue
            case "z":
                if here != start:
                    pieces.append(Straight(here, start))
                here = start
                continue
            case "l":
                end = at[0]
            case "h":
                end = complex(origin.real + numbers[0], here.imag)
            case "v":
                end = complex(here.real, origin.imag + numbers[0])
            case "c" | "s":
                if kind == "s":
                    at.insert(0, 2 * here - came if before == "c" else here)
                b, c, end = at
                pieces.append(Bent(here, b, c, end))
                handle = ("c", c)
            case "q" | "t":
                if kind == "t":
                    at.insert(0, 2 * here - came if before == "q" else here)
                b, end = at
                pieces.append(quadratic(here, b, end))
                handle = ("q", b)
            case _:
                end = origin + complex(numbers[5], numbers[6])
                rx, ry, turn, far, sweep = numbers[:5]
                pieces += _svg_arc(here, end, rx, ry, turn, bool(far), bool(sweep))
        if kind in "lhv":
            pieces.append(Straight(here, end))
        here = end
    return pieces, False


def _svg_arc(
    a: complex, b: complex, rx: float, ry: float, turn: float, far: bool, sweep: bool
) -> list[Piece]:
    rx, ry = abs(rx), abs(ry)
    if a == b:
        return []
    if not rx or not ry:
        return [Straight(a, b)]
    way = complex(math.cos(math.radians(turn)), math.sin(math.radians(turn)))

    def round(it: complex) -> complex:
        """In a place where the ellipse is a circle with a radius of 1."""
        flat = it / way
        return complex(flat.real / rx, flat.imag / ry)

    p, q = round(a), round(b)
    half = abs(q - p) / 2
    if half > 1:  # Too far apart for this size, so it grows.
        rx, ry, p, q, half = rx * half, ry * half, p / half, q / half, 1.0
    side = math.sqrt(max(0.0, 1 - half * half)) * (-1 if far == sweep else 1)
    center = (p + q) / 2 + (q - p) / abs(q - p) * 1j * side
    start = math.atan2((p - center).imag, (p - center).real)
    end = math.atan2((q - center).imag, (q - center).real)
    if sweep and end <= start:
        end += math.tau
    if not sweep and end >= start:
        end -= math.tau
    middle = complex(center.real * rx, center.imag * ry) * way
    return [Oval(middle, rx * way, ry * 1j * way, start, end)]


# DXF

UNITS = {1: "in", 2: "ft", 4: "mm", 5: "cm", 6: "m"}
IN_MM = {3: 1609344.0, 7: 1e6, 8: 25.4e-6, 9: 0.0254, 10: 914.4, 11: 1e-7, 12: 1e-6}
IN_MM |= {13: 1e-3, 14: 100.0, 15: 1e4, 16: 1e5, 21: 1200e3 / 3937}
SORTS = {
    "TEXT": "text",
    "MTEXT": "text",
    "ATTRIB": "text",
    "ATTDEF": "text",
    "ARCALIGNEDTEXT": "text",
    "ACAD_TABLE": "table",
    "DIMENSION": "dimension",
    "ARC_DIMENSION": "dimension",
    "LARGE_RADIAL_DIMENSION": "dimension",
    "TOLERANCE": "dimension",
    "LEADER": "leader",
    "MLEADER": "leader",
    "MULTILEADER": "leader",
    "HATCH": "hatch",
    "MPOLYGON": "hatch",
    "SOLID": "hatch",
    "TRACE": "hatch",
    "IMAGE": "picture",
    "WIPEOUT": "picture",
    "OLE2FRAME": "picture",
    "OLEFRAME": "picture",
    "POINT": "point",
    "XLINE": "endless",
    "RAY": "endless",
    "MLINE": "double",
    "PDFUNDERLAY": "link",
    "DWFUNDERLAY": "link",
    "DGNUNDERLAY": "link",
    "3DFACE": "solid",
    "3DSOLID": "solid",
    "BODY": "solid",
    "REGION": "solid",
    "MESH": "solid",
    "SURFACE": "solid",
    "EXTRUDEDSURFACE": "solid",
    "LOFTEDSURFACE": "solid",
    "REVOLVEDSURFACE": "solid",
    "SWEPTSURFACE": "solid",
    "PLANESURFACE": "solid",
    "NURBSSURFACE": "solid",
    "HELIX": "slanted",
}
UNSEEN_IN_DXF = {"VIEWPORT", "SEQEND", "VERTEX", "SUN", "LIGHT", "CAMERA"}


class _Slanted(Exception):
    """It doesn't lie flat, seen from above."""


def read_dxf(data: bytes) -> Drawing:
    if data.startswith(b"AC10"):
        raise Failed("dwg")
    # It would take settings from the folder that it is started in.
    os.chdir(Path(__file__).parent)
    from ezdxf import recover
    from ezdxf.document import Drawing as Document
    from ezdxf.lldxf.tagger import binary_tags_loader

    lost: list[str] = []
    is_binary = data.startswith(b"AutoCAD Binary DXF")
    if not is_binary:
        start = data[:2000].lstrip(b"\xef\xbb\xbf \t\r\n")
        if not re.match(rb"(999|0)\s*[\r\n]", start):
            raise Failed("not_dxf")
        if not re.search(rb"(^|[\r\n])\s*EOF\s*$", data[-1000:]):
            raise Failed("unreadable")
    try:
        if is_binary:
            document = Document.load(binary_tags_loader(data))
        else:
            with _trashed() as lost:
                document, _ = recover.read(io.BytesIO(data))
        reader = _Dxf(document)
        reader.drawing.left.update(lost)
        reader.whole()
    except Failed:
        raise
    except Exception:
        raise Failed("unreadable") from None
    return reader.drawing


@contextmanager
def _trashed() -> Generator[list[str]]:
    """What ezdxf takes out of a file by itself, because something is wrong with it."""
    from ezdxf.audit import Auditor
    from ezdxf.entities import DXFGraphic

    found: dict[int, str] = {}
    plain = Auditor.trash

    def trash(self: Any, entity: Any) -> None:
        if isinstance(entity, DXFGraphic) and entity.is_alive:
            found[id(entity)] = "link" if entity.dxftype() == "INSERT" else "broken"
        plain(self, entity)

    lost: list[str] = []
    Auditor.trash = trash  # pyrefly: ignore
    try:
        yield lost
    finally:
        Auditor.trash = plain  # pyrefly: ignore
        lost += found.values()


class _Dxf:
    def __init__(self, document: Any) -> None:
        self.drawing = Drawing()
        self._document = document
        self._hidden = {
            layer.dxf.name.lower()
            for layer in document.layers
            if layer.is_off() or layer.is_frozen()
        }

    def whole(self) -> None:
        drawing = self.drawing
        code = int(self._document.header.get("$INSUNITS", 0))
        drawing.unit = UNITS.get(code, "")
        for entity in self._document.modelspace():
            self._entity(entity, 0)
        if code in IN_MM:
            drawing.unit = "mm"
            size = Affine(IN_MM[code], IN_MM[code] * 1j)
            drawing.pieces = [it.moved(size) for it in drawing.pieces]
        for layout in self._document.layouts:
            if not layout.is_modelspace:
                drawing.left["paper"] += sum(
                    entity.dxftype() not in UNSEEN_IN_DXF for entity in layout
                )

    def _entity(self, entity: Any, depth: int) -> None:
        drawing = self.drawing
        drawing.look()
        kind = entity.dxftype()
        if kind in UNSEEN_IN_DXF:
            return
        layer = str(entity.dxf.get("layer", "0")).lower()
        if layer in self._hidden or entity.dxf.get("invisible", 0):
            drawing.left["hidden"] += 1
            return
        if kind == "INSERT":
            self._block(entity, depth)
            return
        if kind in SORTS:
            drawing.left[SORTS[kind]] += 1
            return
        shape = SHAPE_IN_DXF.get(kind)
        if not shape:
            drawing.left["other"] += 1
            return
        try:
            drawing.add(*shape(entity))
        except _Slanted:
            drawing.left["slanted"] += 1
        except (ValueError, ZeroDivisionError, OverflowError, IndexError):
            drawing.left["broken"] += 1

    def _block(self, insert: Any, depth: int) -> None:
        left = self.drawing.left
        left["text"] += len(insert.attribs)
        block = insert.block()
        if block is None or block.block.is_xref or block.block.is_xref_overlay:
            left["link"] += 1
            return
        if depth >= DEEPEST_BLOCK:
            left["deep"] += 1
            return
        copies = [insert]
        if insert.mcount > 1:
            if insert.mcount > MOST_PIECES:
                raise Failed("many")
            copies = insert.multi_insert()

        def skipped(entity: Any, _why: str) -> None:
            left[SORTS.get(entity.dxftype(), "other")] += 1

        for copy in copies:
            for entity in copy.virtual_entities(skipped_entity_callback=skipped):
                self._entity(entity, depth + 1)


def _plane(entity: Any) -> Affine:
    """How the entity's own x and y lie in the drawing, seen from above."""
    ocs = entity.ocs()
    x, y, z = (ocs.to_wcs(it) for it in ((1, 0, 0), (0, 1, 0), (0, 0, 1)))
    if abs(z[0]) > 1e-9 or abs(z[1]) > 1e-9:
        raise _Slanted
    return Affine(complex(x[0], x[1]), complex(y[0], y[1]))


def _level(places: Iterable[Any]) -> list[complex]:
    """Seen from above, if they are all equally high."""
    found = [(float(it[0]), float(it[1]), float(it[2])) for it in places]
    heights = [z for *_, z in found]
    wide = max((abs(x) + abs(y) for x, y, _ in found), default=0)
    if max(heights) - min(heights) > ALIKE * max(wide, 1e-9):
        raise _Slanted
    return [complex(x, y) for x, y, _ in found]


def _dxf_line(entity: Any) -> Iterator[Piece]:
    a, b = _level((entity.dxf.start, entity.dxf.end))
    yield Straight(a, b)


def _turn(start: float, end: float) -> float:
    """How far it goes round. A file that rounds its numbers can go a little further
    than all the way, which isn't a tiny piece."""
    turn = (end - start) % math.tau
    is_whole = turn < 1e-9 or abs(abs(end - start) - math.tau) < 1e-4
    return math.tau if is_whole else turn


def _dxf_round(entity: Any) -> Iterator[Piece]:
    plane = _plane(entity)
    center = complex(entity.dxf.center[0], entity.dxf.center[1])
    radius = abs(float(entity.dxf.radius))
    start, end = 0.0, math.tau
    if entity.dxftype() == "ARC":
        start = math.radians(entity.dxf.start_angle)
        end = start + _turn(start, math.radians(entity.dxf.end_angle))
    yield Oval(center, radius, radius * 1j, start, end).moved(plane)


def _dxf_ellipse(entity: Any) -> Iterator[Piece]:
    way = entity.dxf.extrusion
    if abs(way[0]) > 1e-9 or abs(way[1]) > 1e-9:
        raise _Slanted
    major = entity.dxf.major_axis
    center, u = entity.dxf.center, complex(major[0], major[1])
    v = u * (1j if way[2] > 0 else -1j) * abs(float(entity.dxf.ratio))
    start = float(entity.dxf.start_param)
    end = start + _turn(start, float(entity.dxf.end_param))
    yield Oval(complex(center[0], center[1]), u, v, start, end)


def _dxf_flat_polyline(entity: Any) -> Iterator[Piece]:
    plane = _plane(entity)
    corners = [(complex(x, y), b) for x, y, b in entity.get_points("xyb")]
    yield from (it.moved(plane) for it in _polyline(corners, entity.closed))


def _dxf_polyline(entity: Any) -> Iterator[Piece]:
    if entity.is_poly_face_mesh or entity.is_polygon_mesh:
        raise _Slanted
    # Those with 16 only say what a smoothed one was made from.
    corners = [it for it in entity.vertices if not it.dxf.get("flags", 0) & 16]
    if entity.is_3d_polyline:
        at = _level(it.dxf.location for it in corners) if corners else []
        yield from _polyline([(it, 0) for it in at], entity.is_closed)
        return
    plane = _plane(entity)
    flat = [
        (complex(it.dxf.location[0], it.dxf.location[1]), it.dxf.get("bulge", 0))
        for it in corners
    ]
    yield from (it.moved(plane) for it in _polyline(flat, entity.is_closed))


def _polyline(
    corners: Sequence[tuple[complex, float]], is_closed: bool
) -> Iterator[Piece]:
    """The number of a corner says how round the way to the next one is."""
    around = [*corners, corners[0]] if is_closed and len(corners) > 1 else corners
    for (a, bulge), (b, _) in pairwise(around):
        if abs(bulge) < 1e-9 or a == b:
            yield Straight(a, b)
            continue
        center = (a + b) / 2 + (b - a) * 1j * (1 - bulge * bulge) / (4 * bulge)
        out = a - center
        yield Oval(center, out, out * 1j, 0, 4 * math.atan(bulge))


def _dxf_spline(entity: Any) -> Iterator[Piece]:
    tool = entity.construction_tool()
    controls = _level(tool.control_points)
    weights = [float(it) for it in tool.weights()] or [1.0] * len(controls)
    spline = Spline(tool.degree, controls, [float(it) for it in tool.knots()], weights)
    size = max(abs(it - controls[0]) for it in controls)
    yield from spline.pieces(size * EXACT)


SHAPE_IN_DXF: dict[str, Callable[[Any], Iterator[Piece]]] = {
    "LINE": _dxf_line,
    "CIRCLE": _dxf_round,
    "ARC": _dxf_round,
    "ELLIPSE": _dxf_ellipse,
    "LWPOLYLINE": _dxf_flat_polyline,
    "POLYLINE": _dxf_polyline,
    "SPLINE": _dxf_spline,
}


# Making a sketch of it


@lru_cache(maxsize=MOST_SHAPES + 10)  # so that none of those kept drops out
def _places_along(piece: Piece) -> list[complex]:
    """Nine places that split it into equal lengths. So they are the same ones for an
    arc and for a curve along it, though those don't run equally fast."""
    path = [piece.at(n / STEPS) for n in range(STEPS + 1)]
    gone = [0.0, *accumulate(abs(b - a) for a, b in pairwise(path))]
    places = [path[0]]
    for part in range(1, 8):
        far = gone[-1] * part / 8
        n = bisect_left(gone, far)
        past = (far - gone[n - 1]) / (gone[n] - gone[n - 1])
        places.append(piece.at((n - 1 + past) / STEPS))
    return [*places, path[-1]]


def _is_same(one: Piece, other: Piece, near: float) -> bool:
    """Whichever way round they go. Not only the middle counts: a curve like an S can
    cross a straight line there."""
    a, b = _places_along(one), _places_along(other)
    # Ends that are joined can each be `near` away from their corner, on both sides.
    slack = 2 * near + abs(a[-1] - a[0]) * SAME
    return any(
        all(abs(p - q) <= slack for p, q in zip(a, way, strict=True))
        for way in (b, b[::-1])
    )


class _Places:
    """Gives every place a number, and places near to each other the same one."""

    def __init__(self, near: float) -> None:
        self._near = near
        self._cells: dict[tuple[int, int], list[int]] = defaultdict(list)
        self.at: list[complex] = []

    def number(self, place: complex) -> int:
        x, y = (math.floor(it / self._near) for it in (place.real, place.imag))
        found = [
            (abs(self.at[n] - place), n)
            for dx in (-1, 0, 1)
            for dy in (-1, 0, 1)
            for n in self._cells.get((x + dx, y + dy), ())
        ]
        if found and min(found)[0] <= self._near:
            return min(found)[1]
        self.at.append(place)
        self._cells[x, y].append(len(self.at) - 1)
        return len(self.at) - 1


@dataclass(frozen=True)
class Shape:
    """One shape of the sketch. The numbers are places in the list of points."""

    kind: str
    ends: tuple[int, int] | None
    middle: complex
    """Halfway along it, which tells most others with the same ends apart from it."""
    center: complex = 0
    radius: float = 0
    handles: tuple[complex, complex] = (0, 0)
    rho: float = 0


class _Sketcher:
    def __init__(self, drawing: Drawing) -> None:
        if not drawing.pieces:
            raise Failed("nothing")
        far = [at for piece in drawing.pieces for at in piece.furthest()]
        self.low = complex(min(it.real for it in far), min(it.imag for it in far))
        self.high = complex(max(it.real for it in far), max(it.imag for it in far))
        span = self.high - self.low
        self._size = max(span.real, span.imag)
        # Nothing is left of the last digits when everything is at one far away place.
        if self._size <= 1e-9 * max(abs(self.low), abs(self.high)):
            raise Failed("nothing")
        self._near = self._size * JOINED
        self._corners = _Places(self._near)
        self._middles = _Places(self._near)
        self._seen: dict[tuple[object, ...], list[tuple[Shape, Piece]]] = {}
        self._tiny: list[int] = []
        self.shapes: list[Shape] = []
        self.left = drawing.left
        for piece in drawing.pieces:
            self._add(piece)
            if len(self.shapes) > MOST_SHAPES:
                raise Failed("many")
        # A line of no length between others, such as one that closes a loop that was
        # closed already, leaves nothing out.
        meeting = self._meeting()
        self.left["tiny"] += sum(corner not in meeting for corner in self._tiny)
        if not self.shapes:
            raise Failed("nothing")

    def _add(self, piece: Piece) -> None:
        match piece:
            case Straight(a, b):
                self._line(a, b)
            case Bent():
                self._curve(piece)
            case Bow():
                self._conic(piece)
            case Oval():
                self._oval(piece)

    def _ends(self, a: complex, b: complex) -> tuple[int, int] | None:
        """None if it is too small to be anything."""
        start, end = self._corners.number(a), self._corners.number(b)
        if start == end:
            self._tiny.append(start)
            return None
        return start, end

    def _keep(self, shape: Shape, piece: Piece) -> None:
        """Only once, whichever way round it goes."""
        ends = tuple(sorted(shape.ends)) if shape.ends else ()
        key = (ends, self._middles.number(shape.middle))
        seen = self._seen.setdefault(key, [])
        for other, there in seen:
            if (
                _is_same(piece, there, self._near)
                if shape.ends
                else abs(other.radius - shape.radius) <= self._near
            ):
                self.left["twice"] += 1
                return
        seen.append((shape, piece))
        self.shapes.append(shape)

    def _line(self, a: complex, b: complex) -> None:
        if ends := self._ends(a, b):
            self._keep(Shape("line", ends, (a + b) / 2), Straight(a, b))

    def _curve(self, curve: Bent) -> None:
        slack = self._size * EXACT
        a, d = curve.ends()
        way = d - a
        if abs(way) > self._near:
            across = [((it - a) / way) for it in (curve.b, curve.c)]
            # Along the line but beyond an end, it would go further than the line.
            if all(
                abs(it.imag) * abs(way) <= slack and -EXACT <= it.real <= 1 + EXACT
                for it in across
            ):
                self._line(a, d)
                return
        elif max(abs(curve.b - a), abs(curve.c - a)) > self._near:
            # It comes back to where it started, and a curve needs two ends.
            for half in curve.halves():
                self._curve(half)
            return
        if ends := self._ends(a, d):
            handles = curve.b - a, curve.c - d
            self._keep(Shape("curve", ends, curve.at(0.5), handles=handles), curve)

    def _conic(self, bow: Bow) -> None:
        if abs(bow.at(0.5) - (bow.a + bow.b) / 2) <= self._size * EXACT:
            self._line(bow.a, bow.b)
        elif ends := self._ends(bow.a, bow.b):
            self._keep(
                Shape("conic", ends, bow.at(0.5), center=bow.corner, rho=bow.rho), bow
            )

    def _oval(self, oval: Oval) -> None:
        if flat := oval.line():
            self._line(flat.a, flat.b)
            return
        u, v = abs(oval.u), abs(oval.v)
        lean = (oval.u.conjugate() * oval.v).real
        if abs(u - v) > ALIKE * max(u, v) or abs(lean) > ALIKE * u * v:
            for bow in oval.bows():
                self._conic(bow)
            return
        if u <= self._near:
            self.left["tiny"] += 1
            return
        a, b = oval.ends()
        # An arc that all but closes is a circle.
        if oval.is_whole or (
            abs(oval.end - oval.start) > math.pi and abs(b - a) <= self._near
        ):
            middle = oval.center
            self._keep(Shape("circle", None, middle, center=middle, radius=u), oval)
            return
        middle = oval.at(0.5)
        if abs(middle - (a + b) / 2) <= self._size * EXACT:
            self._line(a, b)
            return
        ends = self._ends(a, b)
        if not ends:
            return
        # Arcs go counter-clockwise.
        turn = (oval.u.conjugate() * oval.v).imag * (oval.end - oval.start)
        if turn < 0:
            ends = ends[1], ends[0]
        # Joining can move the ends a little, and the center has to be as far from both.
        start, end = (self._corners.at[it] for it in ends)
        way = (end - start) / abs(end - start) * 1j
        off = ((oval.center - (start + end) / 2) / way).real
        center = (start + end) / 2 + way * off
        self._keep(Shape("arc", ends, middle, center=center), oval)

    def reply(self) -> Reply:
        points: list[complex] = []
        number: dict[int, int] = {}

        def add(place: complex) -> int:
            points.append(place)
            return len(points) - 1

        def corner(at: int) -> int:
            if at not in number:
                number[at] = add(self._corners.at[at])
            return number[at]

        shapes: list[Reply] = []
        for it in self.shapes:
            one: Reply = {"kind": it.kind}
            if it.ends:
                one["start"], one["end"] = map(corner, it.ends)
            if it.kind in {"arc", "circle"}:
                one["center"] = add(it.center)
            if it.kind == "circle":
                one["radius"] = it.radius
            if it.kind == "conic":
                one["corner"], one["rho"] = add(it.center), it.rho
            if it.kind == "curve":
                one["start_handle"], one["end_handle"] = map(_pair, it.handles)
            shapes.append(one)
        return {
            "points": [_pair(it) for it in points],
            "smooth": sorted(number[it] for it in self._smooth()),
            "shapes": shapes,
            "box": [*_pair(self.low), *_pair(self.high)],
            "open_ends": self._count_open(),
            "left": {name: count for name, count in self.left.items() if count},
        }

    def _meeting(self) -> dict[int, list[tuple[Shape, int]]]:
        """What ends at each corner, and with which of its ends."""
        meeting: dict[int, list[tuple[Shape, int]]] = defaultdict(list)
        for shape in self.shapes:
            for side, end in enumerate(shape.ends or ()):
                meeting[end].append((shape, side))
        return meeting

    def _count_open(self) -> int:
        return sum(len(it) == 1 for it in self._meeting().values())

    def _smooth(self) -> Iterator[int]:
        """Where one curve goes on into another in the same direction."""
        for corner, met in self._meeting().items():
            if len(met) != 2 or any(shape.kind != "curve" for shape, _ in met):
                continue
            a, b = (shape.handles[side] for shape, side in met)
            if abs(a) > self._near and abs(b) > self._near:
                turn = -a / b
                if abs(math.atan2(turn.imag, turn.real)) < SMOOTH:
                    yield corner


def _pair(place: complex) -> list[float]:
    return [place.real, place.imag]


# Talking to `linework.py`

READERS = {"dxf": read_dxf, "svg": read_svg}


def read(kind: str, data: bytes) -> Reply:
    drawing = READERS[kind](data)
    try:
        reply = _Sketcher(drawing).reply()
    except Failed as failure:
        if failure.why == "nothing":
            left = {name: count for name, count in drawing.left.items() if count}
            return {"why": "nothing", "left": left}
        raise
    return {**reply, "unit": drawing.unit}


def _answer(kind: str, data: bytes) -> Reply:
    try:
        return read(kind, data)
    except Failed as failure:
        return {"why": failure.why}
    except Exception as error:
        return {"why": "unreadable", "error": str(error)}


def main() -> None:
    jobs = sys.stdin.buffer
    # Whatever a library prints mustn't get between the replies.
    replies = os.fdopen(os.dup(1), "wb")
    os.dup2(os.open(os.devnull, os.O_WRONLY), 1)
    _send(replies, {"pid": os.getpid()}, b"")  # ready
    with open(os.devnull, "w") as silent:
        while line := jobs.readline():
            job = json.loads(line)
            data = jobs.read(job["size"])
            # `helper.py` stops it when it has worked for too long. This is for when
            # nobody waits for it any more, and stops it from outside Python.
            faulthandler.dump_traceback_later(job["seconds"], exit=True, file=silent)
            reply = json.dumps(_answer(job["kind"], data)).encode()
            faulthandler.cancel_dump_traceback_later()
            _send(replies, {}, reply)


def _send(stream: BinaryIO, header: Reply, data: bytes) -> None:
    stream.write(json.dumps({**header, "size": len(data)}).encode() + b"\n" + data)
    stream.flush()


if __name__ == "__main__":
    main()
