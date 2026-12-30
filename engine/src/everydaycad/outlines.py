"""The flat outline of a sketch or a flat face, as an SVG or DXF file for cutters.

Everything is in mm and in its real size. Lines, arcs, circles, ellipses and cubic
curves stay what they are. Any other curve becomes cubic curves within `FINE` of it.
"""

import cmath
import math
from collections import defaultdict
from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass
from io import StringIO
from itertools import pairwise
from typing import TYPE_CHECKING

from everydaycad.flat import (
    Bent,
    Bow,
    Flat,
    Round,
    Straight,
    cross,
    dot,
    read_shapes,
)

if TYPE_CHECKING:
    from build123d import Edge, Face, Plane

    from everydaycad.areas import FlatSketch
    from everydaycad.outside import Fixed

FINE = 5e-4  # mm, how far off the places on such a curve may be. Between them it can be
# a bit more, so the docs say 0.001 mm.
LOOKS = 16  # places along a piece that are compared
MOST_HALVINGS = 12
JOINED = 1e-5  # mm. Ends this near to each other are one place.
STROKE = 0.05  # mm. Laser cutters take a thin line without a fill as one to cut.
NEARLY_STRAIGHT = 0.999
"""The weight of a conic from which the ellipse that it is part of gets far too big."""


@dataclass(frozen=True)
class Oval:
    """An ellipse, or part of one, counter-clockwise."""

    center: complex
    long: complex
    """From the center to where it is farthest."""
    ratio: float
    """How much shorter the other way is."""
    angle: float
    """Where it starts, in radians, in a place where it is a circle."""
    turn: float

    @property
    def is_whole(self) -> bool:
        return self.turn == math.tau

    def at(self, t: float) -> complex:
        angle = self.angle + self.turn * t
        return self.center + self.long * complex(
            math.cos(angle), self.ratio * math.sin(angle)
        )


type Piece = Flat | Oval


# What there is


def of_sketch(flat: "FlatSketch") -> "list[Piece]":
    """Everything in a sketch except construction lines. Raises `SketchError` for a
    line without a length."""
    return _ready(read_shapes(flat.source, flat.solved).values())


def _ready(pieces: "Iterable[Piece]") -> "list[Piece]":
    """With conics as ellipses, where they are part of one. Without what lies right on
    top of another one, or it would be cut twice."""
    found: dict[object, Piece] = {}
    for piece in pieces:
        if isinstance(piece, Bow):
            piece = _oval_of(piece) or piece
        # Not only the middle: a curve like an S can cross a straight line there.
        places = [piece.at(number / 8) for number in range(9)]
        along = [(round(at.real, 5) + 0.0, round(at.imag, 5) + 0.0) for at in places]
        found.setdefault(tuple(min(along, along[::-1])), piece)
    return [*found.values()]


def of_face(face: "Face") -> "list[Piece]":
    """The outline of a flat face and its holes, seen from outside the part, in the x
    and y of a sketch on that face."""
    from everydaycad.places import face_plane

    plane = face_plane(face)
    if plane is None:
        raise ValueError("Only a flat face has an outline. Pick a flat one.")
    return _ready(piece for edge in face.edges() for piece in _of_edge(plane, edge))


def _of_edge(plane: "Plane", edge: "Edge") -> "list[Piece]":
    from build123d import GeomType

    from everydaycad.outside import Fixed
    from everydaycad.places import all_of

    if edge.geom_type == GeomType.ELLIPSE:
        return [_ellipse(plane, edge)]
    found = all_of(plane, edge)
    return [_flat(found)] if isinstance(found, Fixed) else _followed(plane, edge)


def _flat(fixed: "Fixed") -> Flat:
    at = [complex(*point) for point in fixed.points]
    if fixed.radius is not None:
        if len(at) == 1:
            return Round(at[0], fixed.radius, 0, math.tau)
        center, start, end = at
        turn = cmath.phase((end - center) / (start - center)) % math.tau
        return Round(center, fixed.radius, cmath.phase(start - center), turn)
    if fixed.rho is not None:
        start, corner, end = at
        return Bow(start, corner, end, fixed.rho / (1 - fixed.rho))
    if len(at) == 2:
        return Straight(*at)
    a, b, c, d = at
    return Bent((a, b, c, d))


def _ellipse(plane: "Plane", edge: "Edge") -> Oval:
    from nanocct.BRepAdaptor import BRepAdaptor_Curve

    curve = BRepAdaptor_Curve(edge.wrapped)
    ellipse = curve.Ellipse()
    way = ellipse.XAxis().Direction()
    x, y = plane.x_dir, plane.y_dir
    along = complex(
        way.X() * x.X + way.Y() * x.Y + way.Z() * x.Z,
        way.X() * y.X + way.Y() * y.Y + way.Z() * y.Z,
    )
    out, up = ellipse.Axis().Direction(), plane.z_dir
    first, last = curve.FirstParameter(), curve.LastParameter()
    if out.X() * up.X + out.Y() * up.Y + out.Z() * up.Z < 0:  # seen from behind
        first, last = -last, -first
    return Oval(
        _spot(plane, ellipse.Location()),
        along * ellipse.MajorRadius(),
        ellipse.MinorRadius() / ellipse.MajorRadius(),
        first,
        math.tau if edge.is_closed else last - first,
    )


def _spot(plane: "Plane", point: object) -> complex:
    from build123d import Vector

    way = Vector(point) - plane.origin  # pyrefly: ignore
    return complex(way.dot(plane.x_dir), way.dot(plane.y_dir))


def _followed(plane: "Plane", edge: "Edge") -> "list[Piece]":
    """Cubic curves along any other curve. A spline of degree 3 or less without weights
    is made of those, so it stays exact."""
    from nanocct.BRepAdaptor import BRepAdaptor_Curve
    from nanocct.GeomAbs import GeomAbs_Shape
    from nanocct.gp import gp_Pnt, gp_Vec
    from nanocct.NCollection import NCollection_Array1

    curve = BRepAdaptor_Curve(edge.wrapped)
    smooth = GeomAbs_Shape.GeomAbs_CN
    count = curve.NbIntervals(smooth)
    knots = NCollection_Array1[float](1, count + 1)
    curve.Intervals(knots, smooth)

    def at(t: float) -> tuple[complex, complex]:
        spot, way = gp_Pnt(), gp_Vec()
        curve.D1(t, spot, way)
        x, y = plane.x_dir, plane.y_dir
        return _spot(plane, spot), complex(
            way.X() * x.X + way.Y() * x.Y + way.Z() * x.Z,
            way.X() * y.X + way.Y() * y.Y + way.Z() * y.Z,
        )

    def follow(low: float, high: float, halvings: int) -> "Iterator[Piece]":
        # From just inside, as the way can jump at a knot.
        inside = (high - low) * 1e-9
        (a, _), (d, _) = at(low), at(high)
        out, back = at(low + inside)[1], at(high - inside)[1]
        third = (high - low) / 3
        piece = Bent((a, a + out * third, d - back * third, d))
        is_near = all(
            abs(piece.at(n / LOOKS) - at(low + (high - low) * n / LOOKS)[0]) <= FINE
            for n in range(1, LOOKS)
        )
        if is_near or halvings == MOST_HALVINGS:
            yield piece
            return
        middle = (low + high) / 2
        yield from follow(low, middle, halvings + 1)
        yield from follow(middle, high, halvings + 1)

    places = [knots.Value(number) for number in range(1, count + 2)]
    found = (it for low, high in pairwise(places) for it in follow(low, high, 0))
    return [it for it in found if not _is_nothing(it)]


def _is_nothing(piece: "Piece") -> bool:
    start = piece.at(0)
    return max(abs(piece.at(t) - start) for t in (0.5, 1)) <= JOINED


def _oval_of(bow: Bow) -> Oval | None:
    """The part of an ellipse that a conic is, if it is one of a sensible size."""
    weight = bow.weight
    if weight > NEARLY_STRAIGHT:
        return None
    # Seen in a place where the ellipse is a circle, half of it takes this much.
    half, side = math.acos(weight), math.sqrt(1 - weight**2)
    middle = (bow.start + bow.end) / 2
    u = (bow.corner - middle) * weight / side**2
    v = (bow.end - bow.start) / (2 * side)
    center = middle - u * weight
    # Those two aren't square to each other yet.
    lean = math.atan2(2 * dot(u, v), abs(u) ** 2 - abs(v) ** 2) / 2
    long = u * math.cos(lean) + v * math.sin(lean)
    short = v * math.cos(lean) - u * math.sin(lean)
    start = -half - lean
    if cross(long, short) < 0:
        start = lean - half
    return Oval(center, long, abs(short) / abs(long), start, 2 * half)


# How big it is


@dataclass(frozen=True)
class Box:
    low: complex
    high: complex

    @property
    def size(self) -> tuple[float, float]:
        way = self.high - self.low
        return way.real, way.imag


def box_around(pieces: "Sequence[Piece]") -> Box:
    """Exactly around them, and not around their handles."""
    far = [at for piece in pieces for at in _farthest(piece)]
    return Box(
        complex(min(it.real for it in far), min(it.imag for it in far)),
        complex(max(it.real for it in far), max(it.imag for it in far)),
    )


def _farthest(piece: "Piece") -> Iterator[complex]:
    yield piece.at(0)
    yield piece.at(1)
    for turn in _level(piece):
        if 0 < turn < 1:
            yield piece.at(turn)


def _level(piece: "Piece") -> list[float]:
    """Where it runs along x or along y."""
    match piece:
        case Straight():
            return []
        case Round(angle=angle, turn=turn):
            tops = [number * math.pi / 2 for number in range(4)]
        case Oval(long=long, ratio=ratio, angle=angle, turn=turn):
            tops = [
                math.atan2(ratio * short, wide) + half
                for wide, short in ((long.real, -long.imag), (long.imag, long.real))
                for half in (0, math.pi)
            ]
        case Bent() | Bow():
            return [*piece.turns(1), *piece.turns(1j)]
    return [((top - angle) % math.tau) / turn for top in tops]


# What runs on into what


def chains(pieces: "Sequence[Piece]") -> "list[list[tuple[Piece, bool]]]":
    """The pieces in rows, and whether each goes from its start to its end. A row stops
    where more than two of them meet, as nothing says which way it goes on."""
    corners: list[complex] = []
    cells: dict[tuple[int, int], list[int]] = defaultdict(list)

    def number(place: complex) -> int:
        x, y = (math.floor(it / JOINED) for it in (place.real, place.imag))
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for near in cells.get((x + dx, y + dy), ()):
                    if abs(corners[near] - place) <= JOINED:
                        return near
        corners.append(place)
        cells[x, y].append(len(corners) - 1)
        return len(corners) - 1

    ends = [(number(piece.at(0)), number(piece.at(1))) for piece in pieces]
    meeting: dict[int, list[int]] = defaultdict(list)
    for index, pair in enumerate(ends):
        for corner in pair:
            meeting[corner].append(index)
    left = dict.fromkeys(range(len(pieces)))
    found: list[list[tuple[Piece, bool]]] = []

    def walk(index: int, corner: int) -> None:
        row: list[tuple[Piece, bool]] = []
        while True:
            del left[index]
            start, end = ends[index]
            row.append((pieces[index], start == corner))
            corner = end if start == corner else start
            after = [it for it in meeting[corner] if it in left]
            if len(meeting[corner]) != 2 or not after:
                break
            [index] = after
        found.append(row)

    # First what has an end somewhere, and then what goes all the way round.
    for corner, there in meeting.items():
        if len(there) != 2:
            for index in there:
                if index in left:
                    walk(index, corner)
    while left:
        index = next(iter(left))
        walk(index, ends[index][0])
    return found


def _is_closed(row: "Sequence[tuple[Piece, bool]]") -> bool:
    (first, along), (last, goes_on) = row[0], row[-1]
    start, end = first.at(0 if along else 1), last.at(1 if goes_on else 0)
    return abs(end - start) <= 2 * JOINED


# SVG


def to_svg(pieces: "Sequence[Piece]", title: str) -> bytes:
    """One path with all of it, so that holes stay where they are when a program moves
    things around. One unit is 1 mm, and the top left corner is at 0, 0."""
    from xml.sax.saxutils import escape

    box = box_around(pieces)
    corner = complex(box.low.real, box.high.imag)
    # A single level line has no height, and then a program would show nothing.
    wide, high = (_number(max(it, STROKE)) for it in box.size)
    rows = [_row(row, corner) for row in chains(pieces)]
    name = "".join(it for it in title if it.isprintable())
    text = f"""<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="{wide}mm" height="{high}mm" \
viewBox="0 0 {wide} {high}">
<title>{escape(name)}</title>
<desc>Made with EverydayCAD. One unit is 1 mm.</desc>
<path fill="none" stroke="#000000" stroke-width="{STROKE}" d="{" ".join(rows)}"/>
</svg>
"""
    return text.encode()


def _number(value: float) -> str:
    return f"{round(value, 6) + 0.0:.6f}".rstrip("0").rstrip(".")


def _row(row: "Sequence[tuple[Piece, bool]]", corner: complex) -> str:
    def place(at: complex) -> str:
        # In an SVG, y goes down.
        return f"{_number(at.real - corner.real)} {_number(corner.imag - at.imag)}"

    first, along = row[0]
    start = place(first.at(0 if along else 1))
    parts = [f"M {start}"]
    is_closed = _is_closed(row)
    for number, (piece, goes_on) in enumerate(row, 1):
        end = start if is_closed and number == len(row) else None
        parts += _drawn(piece, goes_on, place, end)
    return " ".join([*parts, "Z"] if is_closed else parts)


def _drawn(
    piece: "Piece", goes_on: bool, place: Callable[[complex], str], end: str | None
) -> Iterator[str]:
    """`end` is where it has to end exactly, if that is known."""
    last = end or place(piece.at(1 if goes_on else 0))
    match piece:
        case Straight():
            yield f"L {last}"
        case Round() | Oval():
            if isinstance(piece, Round):
                sizes = f"{_number(piece.radius)} {_number(piece.radius)} 0"
            else:
                long = abs(piece.long)
                lean = -math.degrees(cmath.phase(piece.long))
                sizes = f"{_number(long)} {_number(long * piece.ratio)} {_number(lean)}"
            # Of half a circle, the least rounding in its ends moves the middle a lot.
            # So none of these is more than a quarter.
            count = max(1, math.ceil(piece.turn / (math.pi / 2) - 1e-6))
            for number in range(1, count + 1):
                part = number / count
                at = place(piece.at(part if goes_on else 1 - part))
                sweep = 0 if goes_on else 1
                yield f"A {sizes} 0 {sweep} {last if number == count else at}"
        case Bent():
            _, b, c, _ = piece.poles if goes_on else piece.poles[::-1]
            yield f"C {place(b)} {place(c)} {last}"
        case Bow():
            curves = [*_bent_along(piece)]
            for number, curve in enumerate(curves if goes_on else curves[::-1], 1):
                _, b, c, d = curve.poles if goes_on else curve.poles[::-1]
                at = last if number == len(curves) else place(d)
                yield f"C {place(b)} {place(c)} {at}"


def _bent_along(bow: Bow, halvings: int = 0) -> Iterator[Bent]:
    """Cubic curves along a conic. For a parabola that is exact."""
    reach = 4 * bow.weight / (3 * (1 + bow.weight))
    start, corner, end = bow.start, bow.corner, bow.end
    b, c = start + (corner - start) * reach, end + (corner - end) * reach
    curve = Bent((start, b, c, end))
    places = [curve.at(number / LOOKS) for number in range(1, LOOKS)]
    if halvings == MOST_HALVINGS or all(
        abs(bow.at(bow.nearest(at)) - at) <= FINE for at in places
    ):
        yield curve
        return
    yield from _bent_along(bow.part(0, 0.5), halvings + 1)
    yield from _bent_along(bow.part(0.5, 1), halvings + 1)


# DXF


def _within_a_turn(piece: Round | Oval) -> tuple[float, float]:
    """Where it starts and ends, for programs that take nothing outside of one turn."""
    return piece.angle % math.tau, (piece.angle + piece.turn) % math.tau


def to_dxf(pieces: "Sequence[Piece]") -> bytes:
    """Each piece by itself, where it is in the sketch or on the face."""
    import ezdxf

    document = ezdxf.new("R2010", units=4)  # mm
    space = document.modelspace()

    def spot(at: complex) -> tuple[float, float]:
        return at.real, at.imag

    for piece in pieces:
        match piece:
            case Straight():
                space.add_line(spot(piece.start), spot(piece.end))
            case Round():
                if piece.is_whole:
                    space.add_circle(spot(piece.center), piece.radius)
                    continue
                start, end = _within_a_turn(piece)
                ends = math.degrees(start), math.degrees(end)
                space.add_arc(spot(piece.center), piece.radius, *ends)
            case Oval():
                start, end = (0, math.tau) if piece.is_whole else _within_a_turn(piece)
                long = spot(piece.long)
                space.add_ellipse(spot(piece.center), long, piece.ratio, start, end)
            case Bent():
                space.add_open_spline([*map(spot, piece.poles)], degree=3)
            case Bow():
                if abs(piece.weight - 1) < 1e-9:
                    [curve] = _bent_along(piece)
                    space.add_open_spline([*map(spot, curve.poles)], degree=3)
                    continue
                places = [*map(spot, (piece.start, piece.corner, piece.end))]
                space.add_rational_spline(places, [1, piece.weight, 1], degree=2)
    box = box_around(pieces)
    ends = (*spot(box.low), 0), (*spot(box.high), 0)
    space.reset_extents(*ends)
    document.header["$EXTMIN"], document.header["$EXTMAX"] = ends
    text = StringIO()
    document.write(text)
    return text.getvalue().encode()
