"""Circles and ellipses that a sketch sees at a slant. Such a one is an ellipse there,
and a conic of a sketch is less than half of one. So it comes in as four, which meet
where the ellipse is widest and narrowest, and go on smoothly there.

The name of one is that of the edge, and which way from the middle it is, by the axes of
the document: `peg/o1 & peg/top[quarter x and z]`. That way is halfway between the long
and the short axis, so all four are square to each other, however flat the ellipse is.
The page does the same in `web/src/sketch/quarters.ts`, and `quarters.python.test.ts`
compares them.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from math import atan2, cos, sin, sqrt

from build123d import Edge, GeomType, Plane, Vector
from nanocct.BRepAdaptor import BRepAdaptor_Curve

from everydaycad.outside import Fixed
from everydaycad.told import OnQuarter, along, which_ways

RHO = sqrt(2) - 1
"""Of a conic that is a quarter of an ellipse, from one axis to the other."""
LOOKS_ROUND = 1e-8
"""How much longer than wide an ellipse can be, for its size, and still count as a
circle. Less than that, and which way it is longest is only rounding error."""
UPRIGHT = 1e-6  # how narrow it looks, for its length, when it stands straight up
NARROWEST = 1e-4  # mm

TILTED = (
    "Seen from this sketch, that circle or ellipse is tilted, so it has to come in as "
    "four conics."
)
"""What `places.all_of` says to one that this is for."""
STANDS_UP = "That stands straight up from this sketch, so nothing of it is round."


class NoQuarter(ValueError):
    """Why there is no such quarter, in plain words."""


@dataclass(frozen=True)
class Ring:
    """All of a circle or an ellipse, as a sketch sees it: an ellipse again."""

    center: complex
    long: complex
    """From the center to where it is farthest away."""
    short: complex
    """To where it is nearest, a quarter turn to the left of that."""

    @property
    def is_round(self) -> bool:
        return abs(self.long) - abs(self.short) <= LOOKS_ROUND * abs(self.long)

    @property
    def is_upright(self) -> bool:
        return abs(self.short) <= max(UPRIGHT * abs(self.long), NARROWEST)


@dataclass(frozen=True)
class Quarter:
    toward: Vector
    """From the middle to it, in the document, with a length of 1."""
    seen: Fixed


@dataclass(frozen=True)
class Among:
    """A quarter that a sketch has, with all that it has of the same circle."""

    edge: str
    towards: tuple[str, ...]
    at: int
    """Which of those it is."""


def is_ring(edge: Edge) -> bool:
    return edge.is_closed and edge.geom_type in {GeomType.CIRCLE, GeomType.ELLIPSE}


def ring(plane: Plane, edge: Edge) -> Ring | None:
    """None for all but whole circles and ellipses."""
    if not is_ring(edge):
        return None

    def flat(way: Vector) -> complex:
        return complex(way.dot(plane.x_dir), way.dot(plane.y_dir))

    middle, one, other = halves(edge)
    center = flat(middle - plane.origin)
    if edge.geom_type == GeomType.CIRCLE:
        # It looks as wide as it is along the line where the two planes meet. That is
        # exact, also where it is hardly tilted and looks nearly round.
        out = one.cross(other).normalized()
        across = flat(plane.z_dir.cross(out))
        if not abs(across):
            return Ring(center, flat(one), flat(one) * 1j)
        across /= abs(across)
        narrow = abs(out.dot(plane.z_dir))
        return Ring(center, across * one.length, across * 1j * one.length * narrow)
    a, b = flat(one), flat(other)
    turn = atan2(2 * (a * b.conjugate()).real, abs(a) ** 2 - abs(b) ** 2) / 2
    long = a * cos(turn) + b * sin(turn)
    short = b * cos(turn) - a * sin(turn)
    if not abs(long):
        return None
    # They are square to each other, but a short one has less to say about its way.
    return Ring(center, long, long / abs(long) * 1j * abs(short))


def halves(edge: Edge) -> tuple[Vector, Vector, Vector]:
    """The center of a circle or ellipse, and from there to it, two ways that are square
    to each other. On an ellipse, the long one comes first."""
    curve = BRepAdaptor_Curve(edge.wrapped)
    if edge.geom_type == GeomType.CIRCLE:
        shape = curve.Circle()
        first = second = shape.Radius()
    else:
        shape = curve.Ellipse()
        first, second = shape.MajorRadius(), shape.MinorRadius()
    return (
        Vector(shape.Location()),
        Vector(shape.XAxis().Direction()) * first,
        Vector(shape.YAxis().Direction()) * second,
    )


def quarters(plane: Plane, edge: Edge) -> list[Quarter]:
    """The four of a tilted one, going round. `places.all_of` says if it is tilted."""
    seen = ring(plane, edge)
    if seen is None:
        return []
    found: list[Quarter] = []
    for number in range(4):
        # Every other one goes from the short axis to the long one.
        ends = [seen.long, seen.short, -seen.long, -seen.short, seen.long]
        start, end = ends[number], ends[number + 1]
        way = start / abs(start) + end / abs(end)
        way /= abs(way)
        spots = [seen.center + it for it in (start, start + end, end)]
        found.append(
            Quarter(
                plane.x_dir * way.real + plane.y_dir * way.imag,
                Fixed([(_exact(it.real), _exact(it.imag)) for it in spots], rho=RHO),
            )
        )
    return found


def quarter_names(plane: Plane, edge: Edge, name: str) -> list[str]:
    return [
        str(OnQuarter(name, along((it.toward.X, it.toward.Y, it.toward.Z))))
        for it in quarters(plane, edge)
    ]


def which_quarters(found: list[Quarter], towards: Sequence[str]) -> list[int | None]:
    """The ones that names of one circle say. None if the ellipse has turned so much
    that others could be meant as well."""
    ways = [(it.toward.X, it.toward.Y, it.toward.Z) for it in found]
    return which_ways(towards, ways)


def quarter(plane: Plane, edge: Edge, whole: Fixed | str, among: Among) -> Fixed:
    """The one that a name says. `whole` is what `places.all_of` says to the edge.
    Raises `NoQuarter` if there is none."""
    if whole != TILTED:
        if not edge.is_closed:
            why = "isn't a whole circle or ellipse any more"
        elif isinstance(whole, Fixed) and whole.radius is not None:
            why = "looks like a circle from this sketch now"
        elif whole == STANDS_UP or isinstance(whole, Fixed):
            why = "stands straight up from this sketch now"
        else:
            why = "has another shape now"
        raise NoQuarter(f"The tilted circle that this was projected from {why}.")
    found = quarters(plane, edge)
    at = which_quarters(found, among.towards)[among.at]
    if at is None:
        raise NoQuarter(TURNED)
    return found[at].seen


TURNED = (
    "The tilted circle that this was projected from has turned so much that it isn't "
    "clear any more which part of it this was."
)


def _exact(value: float) -> float:
    """As in `places.py`."""
    return round(value, 12) + 0.0
