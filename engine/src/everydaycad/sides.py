"""The side lines of cylinders and cones: where they curve out of sight, as a sketch
sees them. There is no edge there, but a sketch always has the same direction to look
in, so they can be worked out exactly.

The name of one is that of the face, and which side of its axis it is on, by the axes of
the document: `head/o1[side x]`. The page does the same in `web/src/sketch/sides.ts`,
and `sides.python.test.ts` compares them.
"""

from collections.abc import Iterator
from dataclasses import dataclass
from itertools import pairwise
from math import atan2, cos, sqrt, tan, tau

from build123d import Face, GeomType, Plane, Vector
from nanocct.BRep import BRep_Tool
from nanocct.BRepAdaptor import BRepAdaptor_Surface
from nanocct.BRepTopAdaptor import BRepTopAdaptor_FClass2d
from nanocct.Geom2d import Geom2d_Line, Geom2d_TrimmedCurve
from nanocct.Geom2dAPI import Geom2dAPI_InterCurveCurve
from nanocct.gp import gp_Ax3, gp_Dir2d, gp_Pnt2d
from nanocct.TopAbs import TopAbs_State

from everydaycad.placing import Triple
from everydaycad.told import OnSide, along

LOOKS_ALONG = 1e-6  # radians. The axis points straight at the sketch.
APART = 1e-3
"""How far the two side lines of a cone are apart at least, for how wide it is. Any
closer, and it leans so much that its sides are about to go."""
ON_RIM = 1e-6  # how near the end of a face still counts as on it
SHORTEST = 1e-6  # mm

IN_PIECES = (
    "This side line is in several pieces, so Project can't tell which one is meant. A "
    "constraint or a dimension to it does work."
)

type Stretch = tuple[Vector, Vector]


class NoSide(ValueError):
    """Why there is no such line, in plain words."""


@dataclass(frozen=True)
class Turned:
    """A cylinder or a cone."""

    at: Vector
    """On its axis."""
    axis: Vector
    radius: float
    """There."""
    slope: float
    """How much wider it gets for each mm along its axis."""
    frame: gp_Ax3
    lean: float
    """The angle of a cone to its axis, as Open CASCADE has it."""

    def point(self, out: Vector, far: float) -> Vector:
        """So far along the axis, and on the surface."""
        return self.at + self.axis * far + out * (self.radius + self.slope * far)

    def halfway(self, face: Face) -> float:
        """How far along the axis the middle of a face of it is."""
        surface = BRepAdaptor_Surface(face.wrapped)
        ends = surface.FirstVParameter() + surface.LastVParameter()
        return ends / 2 * cos(self.lean)


@dataclass(frozen=True)
class SideLine:
    toward: Vector
    """From the axis to this side, square to the axis and to the way the sketch looks.
    The lines of a leaning cone are not that way from the axis themselves, but the two
    sides are always opposite each other."""
    stretches: list[Stretch]
    """What there is of it. Several if something was cut out of it."""


def turned(face: Face) -> Turned | None:
    """None for all but cylinders and cones."""
    surface = BRepAdaptor_Surface(face.wrapped)
    if face.geom_type == GeomType.CYLINDER:
        cylinder = surface.Cylinder()
        radius, lean, frame = cylinder.Radius(), 0.0, cylinder.Position()
    elif face.geom_type == GeomType.CONE:
        cone = surface.Cone()
        radius, lean, frame = cone.RefRadius(), cone.SemiAngle(), cone.Position()
    else:
        return None
    axis = Vector(frame.Direction())
    return Turned(Vector(frame.Location()), axis, radius, tan(lean), frame, lean)


def _toward(thing: Turned, plane: Plane) -> list[tuple[Vector, Vector]]:
    """Both sides, and which way from the axis the line on each is. Empty if the sketch
    looks along it, or a cone leans so much that all or nothing of it shows."""
    look = plane.z_dir
    ahead = thing.axis.dot(look)
    flat = look - thing.axis * ahead
    if flat.length <= LOOKS_ALONG:
        return []
    # On those lines the surface faces square to the way that the sketch looks.
    part = thing.slope * ahead / flat.length
    if part**2 >= 1 - APART**2:
        return []
    toward = thing.axis.cross(flat.normalized())
    if min(_triple(toward), key=lambda it: -abs(it)) < 0:
        toward = toward * -1  # The same one is first whichever way the axis points.
    middle, aside = flat.normalized() * part, sqrt(1 - part**2)
    return [(it, middle + it * aside) for it in (toward, toward * -1)]


def side_lines(plane: Plane, face: Face) -> list[SideLine]:
    """Those of a face that a sketch on this plane sees, for as far as the face is."""
    thing = turned(face)
    if thing is None:
        return []
    lines = [
        SideLine(toward, _stretches(face, thing, out))
        for toward, out in _toward(thing, plane)
    ]
    return [line for line in lines if line.stretches]


def side_names(plane: Plane, face: Face, name: str) -> list[str]:
    return [
        str(OnSide(name, along(_triple(line.toward))))
        for line in side_lines(plane, face)
    ]


def side_line(plane: Plane, face: Face, side: OnSide) -> list[Stretch]:
    """The line that a name says, in the document. Raises `NoSide` if there is none."""
    thing = turned(face)
    if thing is None:
        raise NoSide(f'Only a cylinder or a cone has side lines, not "{side.face}".')
    both = _toward(thing, plane)
    if not both:
        raise NoSide(f'Seen from this sketch, "{side.face}" has no side lines.')
    # They are opposite each other, so never two of them.
    found = [out for toward, out in both if side.is_way(_triple(toward))]
    if not found:
        there = " and ".join(along(_triple(toward)) for toward, _ in both)
        message = f'Seen from this sketch, the side lines of "{side.face}" are toward '
        raise NoSide(f"{message}{there}, not {side.toward}.")
    stretches = _stretches(face, thing, found[0])
    if not stretches:
        message = f'The side of "{side.face}" toward {side.toward} was cut away.'
        raise NoSide(message)
    return stretches


def _stretches(face: Face, thing: Turned, out: Vector) -> list[Stretch]:
    """Where the face is, along the straight line of the surface on this side."""
    frame = thing.frame
    right, up = Vector(frame.XDirection()), Vector(frame.YDirection())
    turn = atan2(out.dot(up), out.dot(right)) % tau
    meets = sorted(_crossings(face, turn))
    inside = BRepTopAdaptor_FClass2d(face.wrapped, ON_RIM)
    # A cone counts along its slanted side.
    scale = cos(thing.lean)
    found: list[list[float]] = []
    for low, high in pairwise(meets):
        if high - low <= SHORTEST:
            continue
        state = inside.Perform(gp_Pnt2d(turn, (low + high) / 2))
        # With nothing but the end of a face there, it is still on the face.
        if state not in {TopAbs_State.TopAbs_IN, TopAbs_State.TopAbs_ON}:
            continue
        if found and low - found[-1][1] <= SHORTEST:
            found[-1][1] = high
        else:
            found.append([low, high])
    return [
        (thing.point(out, low * scale), thing.point(out, high * scale))
        for low, high in found
    ]


def _crossings(face: Face, turn: float) -> Iterator[float]:
    """How far along the surface the ends of a face can be on this line. Some more
    places do no harm."""
    # A cone can end in its point, where build123d leaves out the edge.
    surface = BRepAdaptor_Surface(face.wrapped)
    yield from (surface.FirstVParameter(), surface.LastVParameter())
    for edge in face.edges():
        curve, first, last = BRep_Tool.CurveOnSurface_s(edge.wrapped, face.wrapped)
        if curve is None:
            continue
        ends = [curve.Value(at) for at in (first, last)]
        trimmed = Geom2d_TrimmedCurve(curve, first, last)
        reach = [curve.Value(first + (last - first) * it / 32).X() for it in range(33)]
        low, high = min(reach) - 1, max(reach) + 1
        at = turn + tau * ((low - turn) // tau)
        while at <= high:
            yield from (end.Y() for end in ends if abs(end.X() - at) <= ON_RIM)
            line = Geom2d_Line(gp_Pnt2d(at, 0), gp_Dir2d(0, 1))
            met = Geom2dAPI_InterCurveCurve(trimmed, line, 1e-9)
            yield from (met.Point(n).Y() for n in range(1, met.NbPoints() + 1))
            at += tau


def _triple(way: Vector) -> Triple:
    return way.X, way.Y, way.Z
