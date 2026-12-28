"""Measures parts, and their faces, edges and corners, from the exact shapes."""

import math
from dataclasses import dataclass, field

import build123d as cad
from build123d import GeomType, Vector
from nanocct import TopoDS
from nanocct.BRepAdaptor import BRepAdaptor_Curve
from nanocct.BRepBuilderAPI import BRepBuilderAPI_NurbsConvert
from nanocct.BRepGProp import BRepGProp
from nanocct.GCPnts import GCPnts_AbscissaPoint
from nanocct.GeomAbs import GeomAbs_CurveType
from nanocct.GProp import GProp_GProps

from everydaycad.naming import NamedSolid
from everydaycad.shapes import Found, Shapes, find, find_shapes

PRECISE = 1e-7  # how far off an answer may be, for its size
# Open CASCADE needs this for areas and volumes. Asked for 1e-7, some with curved
# outlines were 4e-6 off.
STRICT = 1e-11

type Place = tuple[float, float, float]
type Exact = cad.Face | cad.Edge | cad.Vertex | cad.Solid | cad.Compound


@dataclass(frozen=True)
class Face:
    """One face of a part, as measured."""

    name: str
    """The one to use. No other face of the part has it."""
    names: list[str]
    """What the steps called it. Faces that were joined into one keep all their names,
    and every piece of a face that was split has the same."""
    lasting: bool
    """Whether `name` can be looked up. Not if nothing tells the pieces apart."""
    kind: str
    """Such as "plane" or "cylinder"."""
    area: float
    radius: float | None
    """Of a cylinder or sphere."""
    center: Place
    normal: Place
    """Which way it faces, out of the solid. For a round face, at its middle."""
    exact: cad.Face = field(repr=False, compare=False)
    """The build123d face, for anything this doesn't cover."""


@dataclass(frozen=True)
class Edge:
    """One edge of a part, as measured."""

    name: str
    lasting: bool
    kind: str
    """Such as "line" or "circle", which can also be only part of a circle."""
    length: float
    radius: float | None
    """Of a circle."""
    center: Place | None
    """Of a circle."""
    ends: list[Place]
    """Empty when it goes all the way round."""
    exact: cad.Edge = field(repr=False, compare=False)
    """The build123d edge."""


@dataclass(frozen=True)
class Corner:
    """One corner of a part."""

    name: str
    lasting: bool
    at: Place
    exact: cad.Vertex = field(repr=False, compare=False)
    """The build123d vertex."""


@dataclass(frozen=True)
class Measured:
    """All there is on the outside of a part."""

    faces: list[Face]
    edges: list[Edge]
    corners: list[Corner]
    shapes: Shapes

    # The lists are in the same order as those in `shapes`.

    def face(self, name: str) -> Face:
        return self.faces[find("face", name, self.shapes.faces)]

    def edge(self, name: str) -> Edge:
        return self.edges[find("edge", name, self.shapes.edges)]

    def corner(self, name: str) -> Corner:
        return self.corners[find("corner", name, self.shapes.corners)]


def measure(solid: NamedSolid) -> Measured:
    shapes = find_shapes(solid)
    return Measured(
        [_face(found, solid.names[found.shape]) for found in shapes.faces],
        [_edge(found) for found in shapes.edges],
        [_corner(found) for found in shapes.corners],
        shapes,
    )


def _face(found: Found[cad.Face], names: list[str]) -> Face:
    face = found.shape
    kind = face.geom_type
    round = kind in {GeomType.CYLINDER, GeomType.SPHERE}
    return Face(
        name=found.name,
        names=names,
        lasting=found.lasting,
        kind=kind.name.lower(),
        area=tidy(area(face)),
        radius=tidy(face.radius) if round and face.radius else None,
        center=triple(face.center()),
        normal=triple(face.normal_at()),
        exact=face,
    )


def _edge(found: Found[cad.Edge]) -> Edge:
    edge = found.shape
    circle = edge.geom_type == GeomType.CIRCLE
    return Edge(
        name=found.name,
        lasting=found.lasting,
        kind=edge.geom_type.name.lower(),
        length=tidy(length(edge)),
        radius=tidy(edge.radius) if circle else None,
        center=triple(edge.arc_center) if circle else None,
        ends=[] if edge.is_closed else [triple(edge @ 0), triple(edge @ 1)],
        exact=edge,
    )


def _corner(found: Found[cad.Vertex]) -> Corner:
    at = triple(Vector(found.shape))
    return Corner(found.name, found.lasting, at, found.shape)


def length(edge: cad.Edge) -> float:
    # Open CASCADE's quick way can be 1% off where a slanted face cuts a round one.
    return GCPnts_AbscissaPoint.Length_s(BRepAdaptor_Curve(edge.wrapped), PRECISE)


def area(face: cad.Face) -> float:
    result = GProp_GProps()
    if _is_simple(face):
        BRepGProp.SurfaceProperties_s(face.wrapped, result)
    else:
        BRepGProp.SurfaceProperties_s(_in_pieces(face), result, STRICT)
    return result.Mass()


def volume(shape: cad.Solid | cad.Compound) -> float:
    # One piece at a time. Open CASCADE is far less exact with several at once.
    return sum(map(_volume, shape.solids()))


def _volume(solid: cad.Solid) -> float:
    result = GProp_GProps()
    if _is_simple(solid):
        BRepGProp.VolumeProperties_s(solid.wrapped, result)
    else:
        BRepGProp.VolumeProperties_s(_in_pieces(solid), result, STRICT)
    return result.Mass()


def _in_pieces(shape: cad.Face | cad.Solid) -> TopoDS.TopoDS_Shape:
    """The shape to measure. A conic is made of several pieces, and Open CASCADE only
    goes by those in a face of its own kind. Otherwise it can be far off."""
    curves = (BRepAdaptor_Curve(edge.wrapped) for edge in shape.edges())
    if not any(
        curve.GetType() == GeomAbs_CurveType.GeomAbs_BSplineCurve and curve.IsRational()
        for curve in curves
    ):
        return shape.wrapped
    return BRepBuilderAPI_NurbsConvert(shape.wrapped, True).Shape()


def _is_simple(shape: cad.Face | cad.Solid | cad.Compound) -> bool:
    """Whether the quick way is exact, which it is without any freely curved edges."""
    simple = {GeomType.LINE, GeomType.CIRCLE}
    return all(edge.geom_type in simple for edge in shape.edges())


def distance(a: Exact, b: Exact) -> float:
    """The shortest way from one to the other. 0 when they touch."""
    return tidy(a.distance_to(b))


def closest_points(a: Exact, b: Exact) -> tuple[Place, Place]:
    """Where the shortest way between them starts and ends."""
    _, start, end = a.distance_to_with_closest_points(b)
    return triple(start), triple(end)


def angle(a: Exact, b: Exact) -> float | None:
    """Between two straight edges or flat faces, from 0 to 90 degrees."""
    ways = [_way(thing) for thing in (a, b)]
    if ways[0] is None or ways[1] is None:
        return None
    straight = math.degrees(math.acos(min(abs(ways[0].dot(ways[1])), 1)))
    # A face is measured by the line that stands straight up from it.
    mixed = isinstance(a, cad.Face) != isinstance(b, cad.Face)
    return tidy(90 - straight if mixed else straight)


def _way(thing: Exact) -> Vector | None:
    if isinstance(thing, cad.Face) and thing.geom_type == GeomType.PLANE:
        return thing.normal_at()
    if isinstance(thing, cad.Edge) and thing.geom_type == GeomType.LINE:
        return thing.tangent_at(0)
    return None


def tidy(value: float) -> float:
    """Drop what is only rounding error, so that 8 doesn't show as 7.999999999."""
    return round(value, 6) + 0.0


def triple(vector: Vector) -> Place:
    return tidy(vector.X), tidy(vector.Y), tidy(vector.Z)
