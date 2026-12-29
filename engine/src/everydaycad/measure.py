"""Measures parts, and their faces, edges and corners, from the exact shapes."""

import math
from dataclasses import dataclass, field, replace
from typing import cast

import build123d as cad
from build123d import GeomType, Vector
from nanocct import TopoDS
from nanocct.Adaptor3d import Adaptor3d_Surface
from nanocct.BRep import BRep_Builder
from nanocct.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from nanocct.BRepBuilderAPI import BRepBuilderAPI_Copy, BRepBuilderAPI_NurbsConvert
from nanocct.BRepGProp import BRepGProp
from nanocct.GCPnts import GCPnts_AbscissaPoint
from nanocct.GeomAbs import GeomAbs_CurveType, GeomAbs_SurfaceType
from nanocct.gp import gp_Trsf
from nanocct.GProp import GProp_GProps
from nanocct.TopLoc import TopLoc_Location

from everydaycad.naming import NamedSolid
from everydaycad.placing import Placing
from everydaycad.shapes import Found, Shapes, find, find_shapes

PRECISE = 1e-7  # how far off an answer may be, for its size
# Open CASCADE needs this for areas and volumes. Asked for 1e-7, some with curved
# outlines were 4e-6 off.
STRICT = 1e-11
SWEPT = {
    GeomAbs_SurfaceType.GeomAbs_SurfaceOfExtrusion,
    GeomAbs_SurfaceType.GeomAbs_SurfaceOfRevolution,
}
SPLINE = GeomAbs_CurveType.GeomAbs_BSplineCurve
SPLINE_SURFACE = GeomAbs_SurfaceType.GeomAbs_BSplineSurface
NOT_MEASURED = (
    "One of its curved faces can't be measured exactly, so there is no volume or area. "
    "A slightly different size often helps."
)

type Place = tuple[float, float, float]
type Exact = cad.Face | cad.Edge | cad.Vertex | cad.Solid | cad.Compound


class NotMeasured(RuntimeError):
    """The volume or area can't be worked out."""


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


def in_place[T: Exact](shape: T, placing: Placing) -> T:
    """A shape of a part where that part is now. It shares its surfaces with the one
    that was drawn, so nothing is worked out again."""
    return shape if placing.is_drawn else _moved(shape, location_of(placing))


def all_in_place(measured: Measured, placing: Placing) -> Measured:
    """Everything on a part, where the part is now."""
    if placing.is_drawn:
        return measured
    where = location_of(placing)
    faces = [_moved(face.exact, where) for face in measured.faces]
    edges = [_moved(edge.exact, where) for edge in measured.edges]
    corners = [_moved(corner.exact, where) for corner in measured.corners]
    old = measured.shapes
    shapes = Shapes(
        [replace(it, shape=at) for it, at in zip(old.faces, faces, strict=True)],
        [replace(it, shape=at) for it, at in zip(old.edges, edges, strict=True)],
        [replace(it, shape=at) for it, at in zip(old.corners, corners, strict=True)],
    )
    return Measured(
        [
            replace(
                face,
                center=triple(exact.center()),
                normal=triple(exact.normal_at()),
                exact=exact,
            )
            for face, exact in zip(measured.faces, faces, strict=True)
        ],
        [
            replace(
                edge,
                center=triple(exact.arc_center) if edge.center else None,
                ends=[triple(exact @ 0), triple(exact @ 1)] if edge.ends else [],
                exact=exact,
            )
            for edge, exact in zip(measured.edges, edges, strict=True)
        ],
        [
            replace(corner, at=triple(Vector(exact)), exact=exact)
            for corner, exact in zip(measured.corners, corners, strict=True)
        ],
        shapes,
    )


def transformation_of(placing: Placing) -> gp_Trsf:
    x, y, z = zip(placing.matrix, placing.moved, strict=True)
    move = gp_Trsf()
    move.SetValues(*x[0], x[1], *y[0], y[1], *z[0], z[1])
    return move


def location_of(placing: Placing) -> TopLoc_Location:
    """Where Open CASCADE puts a shape. It has no such thing for a mirror image, so that
    needs a shape of its own: see `combining.put`."""
    return TopLoc_Location(transformation_of(placing))


def _moved[T: Exact](shape: T, where: TopLoc_Location) -> T:
    # build123d's own way copies the whole solid for every face of it.
    moved = shape.wrapped.Moved(where)
    made: Exact
    match shape:
        case cad.Face():
            made = cad.Face(TopoDS.Face(moved))
        case cad.Edge():
            made = cad.Edge(TopoDS.Edge(moved))
        case cad.Vertex():
            made = cad.Vertex(TopoDS.Vertex(moved))
        case cad.Solid():
            made = cad.Solid(TopoDS.Solid(moved))
        case _:
            made = cad.Compound(TopoDS.Compound(moved))
    return cast("T", made)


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


def middle(shape: cad.Solid | cad.Compound) -> Place:
    """The middle of the box around a part, which it turns around."""
    return triple(shape.bounding_box().center())


def _volume(solid: cad.Solid) -> float:
    result = GProp_GProps()
    if _is_simple(solid):
        BRepGProp.VolumeProperties_s(solid.wrapped, result)
    else:
        BRepGProp.VolumeProperties_s(_in_pieces(solid), result, STRICT)
    return result.Mass()


def _in_pieces(shape: cad.Face | cad.Solid) -> TopoDS.TopoDS_Shape:
    """The shape to measure. A spline or conic is made of several pieces, and Open
    CASCADE only goes by those in a face of its own kind. Otherwise it can be far off,
    unless the face is turned into splines first.

    The others stay as they are. They are right without it, and up to 6e-7 off with it.
    One can also go a hair over a full turn, which the converter refuses."""
    faces = shape.faces()
    if not any(map(_hides_pieces, faces)):
        return shape.wrapped
    # All in one, as a face by itself is measured from another point.
    pieces, builder = TopoDS.TopoDS_Compound(), BRep_Builder()
    builder.MakeCompound(pieces)
    for face in faces:
        builder.Add(pieces, _as_spline(face) if _hides_pieces(face) else face.wrapped)
    return pieces


def _hides_pieces(face: cad.Face) -> bool:
    """Whether it was extruded, turned or moved out from something with pieces.
    Its edges don't tell, as a cut can swap them for others that are close to them.

    A Bézier curve is one piece, so that is right as it is. The converter even gets it
    wrong where a cut left only a part of it."""
    surface: Adaptor3d_Surface = BRepAdaptor_Surface(face.wrapped)
    is_moved = surface.GetType() == GeomAbs_SurfaceType.GeomAbs_OffsetSurface
    while surface.GetType() == GeomAbs_SurfaceType.GeomAbs_OffsetSurface:
        surface = surface.BasisSurface()
    if surface.GetType() in SWEPT:
        curve = surface.BasisCurve()
        # Turned from a plain spline, it is right as it is, and 3e-7 off otherwise.
        is_turned = surface.GetType() == GeomAbs_SurfaceType.GeomAbs_SurfaceOfRevolution
        return curve.GetType() == SPLINE and (curve.IsRational() or not is_turned)
    return is_moved and surface.GetType() == SPLINE_SURFACE


def _as_spline(face: cad.Face) -> TopoDS.TopoDS_Shape:
    # Without the triangles that it was drawn with. Those of a coil crash the converter.
    bare = BRepBuilderAPI_Copy(face.wrapped, True, False).Shape()
    try:
        return BRepBuilderAPI_NurbsConvert(bare, True).Shape()
    except RuntimeError as error:  # What Open CASCADE says here is of no use.
        raise NotMeasured(NOT_MEASURED) from error


def _is_simple(shape: cad.Face | cad.Solid | cad.Compound) -> bool:
    """Whether the quick way is exact, which it is without any freely curved edges or
    faces. A scaled arc is a curved face between circles."""
    simple = {GeomType.LINE, GeomType.CIRCLE}
    return all(edge.geom_type in simple for edge in shape.edges()) and not any(
        face.geom_type == GeomType.BSPLINE for face in shape.faces()
    )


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
