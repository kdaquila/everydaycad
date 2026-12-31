"""Measures parts, and their faces, edges and corners, from the exact shapes."""

import math
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field, replace
from itertools import pairwise
from typing import TYPE_CHECKING, cast

import build123d as cad
import numpy as np
from build123d import GeomType, Vector
from nanocct import TopoDS
from nanocct.Adaptor3d import Adaptor3d_Surface
from nanocct.BRep import BRep_Builder, BRep_Tool
from nanocct.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from nanocct.BRepBuilderAPI import BRepBuilderAPI_Copy, BRepBuilderAPI_NurbsConvert
from nanocct.BRepGProp import (
    BRepGProp,
    BRepGProp_Domain,
    BRepGProp_Face,
    BRepGProp_Vinert,
)
from nanocct.GCPnts import GCPnts_AbscissaPoint
from nanocct.Geom import Geom_BSplineSurface, Geom_RectangularTrimmedSurface
from nanocct.Geom2dAdaptor import Geom2dAdaptor_Curve
from nanocct.GeomAbs import GeomAbs_CurveType, GeomAbs_SurfaceType
from nanocct.gp import gp_Pnt, gp_Pnt2d, gp_Trsf, gp_Vec, gp_Vec2d
from nanocct.GProp import GProp_GProps
from nanocct.NCollection import NCollection_Array1
from nanocct.TopAbs import TopAbs_Orientation, TopAbs_ShapeEnum
from nanocct.TopExp import TopExp_Explorer
from nanocct.TopLoc import TopLoc_Location

from everydaycad.naming import NamedSolid
from everydaycad.placing import Placing
from everydaycad.shapes import Found, Shapes, find, find_shapes
from everydaycad.threads import Mark, threads_on

if TYPE_CHECKING:
    from everydaycad.api import Part

PRECISE = 1e-7  # how far off an answer may be, for its size
# Open CASCADE needs this for areas and volumes. Asked for 1e-7, some with curved
# outlines were 4e-6 off.
STRICT = 1e-11
SPLINE_SURFACE = GeomAbs_SurfaceType.GeomAbs_BSplineSurface
# How much bigger one weight may be than another in one piece of a spline. Splitting
# takes time, so one that has several pieces already is only split if it is worse.
EVEN = 1.25
EVEN_ENOUGH = 3.0
MOST_SPLITS = 20
# Where to look on a piece of a curve from -1 to 1, and how much each place counts.
GAUSS = [
    (float(at), float(by))
    for at, by in np.transpose(np.polynomial.legendre.leggauss(12))
]
PIECES = 4
STRAIGHT = 1e-8  # how far off the lines on a side may be, for their length
NOT_MEASURED = (
    "One of its curved faces can't be measured exactly, so there is no volume or area. "
    "A slightly different size often helps."
)

type Floats = np.ndarray[tuple[int, ...], np.dtype[np.float64]]
type Place = tuple[float, float, float]
type Exact = cad.Face | cad.Edge | cad.Vertex | cad.Solid | cad.Compound


class NotMeasured(RuntimeError):
    """The volume or area can't be worked out."""


@dataclass(frozen=True)
class FaceThread:
    """A thread that is marked on a round face. The face itself is a plain cylinder."""

    size: str | None
    """A common size, such as "M6". None if it only has a pitch."""
    pitch: float
    """How far one turn goes, in mm."""
    left_handed: bool
    """As it is here. On the other side of a mirror, it is the other way round."""
    length: float
    """How much of the face it covers, along the axis."""
    step: str
    """The id of the step that made it, also on a copy."""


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
    part: "Part | None" = field(default=None, repr=False, compare=False)
    """What it was taken from, to find it again after a change."""
    threads: list[FaceThread] = field(default_factory=list)
    """The threads that are marked on it. Mostly none or one, but a rod can have one at
    each end."""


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


def face_threads(face: cad.Face, marks: Iterable[Mark]) -> list[FaceThread]:
    """The threads on a face, where it was drawn."""
    return [
        FaceThread(it.size, it.pitch, it.is_left, tidy(on.length), it.step)
        for on in threads_on(face, marks)
        for it in [on.mark]
    ]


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
    if is_simple(face):
        return _quick_area(face.wrapped)
    if _is_extruded(face):
        close = PRECISE / 1000 * _quick_area(face.wrapped)
        return abs(_along_outline(face, lambda _, out: out.Magnitude(), close))
    return _area(_in_pieces(face))


def _is_extruded(face: cad.Face) -> bool:
    """From any curve, or moved out from such a face."""
    surface: Adaptor3d_Surface = BRepAdaptor_Surface(face.wrapped)
    is_moved = _is_moved(surface)
    while _is_moved(surface):
        surface = surface.BasisSurface()
    if surface.GetType() == GeomAbs_SurfaceType.GeomAbs_SurfaceOfExtrusion:
        return True
    # Open CASCADE makes some longer before it moves them out, as splines.
    is_spline = is_moved and surface.GetType() == SPLINE_SURFACE
    return is_spline and _is_straight(surface.BSpline())


def _is_straight(surface: Geom_BSplineSurface) -> bool:
    """Whether it is a curve that was moved along a line, from its start to its end."""
    ups = range(2, surface.NbVPoles() + 1)
    first = [gp_Vec(surface.Pole(1, 1), surface.Pole(1, up)) for up in ups]
    size = first[-1].Magnitude()
    if any(first[-1].Crossed(it).Magnitude() > STRAIGHT * size**2 for it in first):
        return False
    for across in range(1, surface.NbUPoles() + 1):
        start, weight = surface.Pole(across, 1), surface.Weight(across, 1)
        for up, way in zip(ups, first, strict=True):
            moved = gp_Vec(start, surface.Pole(across, up)).Subtracted(way)
            if (
                moved.Magnitude() > STRAIGHT * size
                or abs(surface.Weight(across, up) - weight) > STRAIGHT * weight
            ):
                return False
    return True


def _along_outline(
    face: cad.Face, much: Callable[[gp_Pnt, gp_Vec], float], close: float
) -> float:
    """Adds up something over an extruded face that is the same all the way up. Open
    CASCADE takes too few places along a tall curve, so areas were up to 6% off, and
    volumes 25%.

    `much` gets a place, and which way out is there, as long as the area it stands for.
    This goes along the outline: how far each bit of that goes along the curve, times
    how high up it is. What is on the way back is taken away again."""
    surface = BRepAdaptor_Surface(face.wrapped)
    base, up = gp_Pnt(), gp_Vec()
    surface.D1(
        (surface.FirstUParameter() + surface.LastUParameter()) / 2,
        (surface.FirstVParameter() + surface.LastVParameter()) / 2,
        base,
        gp_Vec(),
        up,
    )
    up.Normalize()

    def here(at: gp_Pnt2d) -> float:
        there, across = gp_Pnt(), gp_Vec()
        surface.D1(at.X(), at.Y(), there, across, gp_Vec())
        return gp_Vec(base, there).Dot(up) * much(there, across.Crossed(up))

    def under(line: Geom2dAdaptor_Curve, start: float, end: float) -> float:
        middle, half = (start + end) / 2, (end - start) / 2
        found = 0.0
        for place, weight in GAUSS:
            at, along = gp_Pnt2d(), gp_Vec2d()
            line.D1(middle + half * place, at, along)
            found += weight * along.X() * here(at)
        return found * half

    def closer(
        line: Geom2dAdaptor_Curve, start: float, end: float, rough: float, depth: int
    ) -> float:
        middle = (start + end) / 2
        halves = under(line, start, middle), under(line, middle, end)
        # The second is as close as numbers of this size get.
        enough = max(close, 1e-13 * abs(rough))
        if not depth or abs(sum(halves) - rough) <= enough:
            return sum(halves)
        return closer(line, start, middle, halves[0], depth - 1) + closer(
            line, middle, end, halves[1], depth - 1
        )

    total = 0.0
    starts: list[gp_Pnt2d] = []
    ends: list[gp_Pnt2d] = []
    explorer = TopExp_Explorer(face.wrapped, TopAbs_ShapeEnum.TopAbs_EDGE)
    while explorer.More():
        edge = TopoDS.Edge(explorer.Current())
        flat, start, end = BRep_Tool.CurveOnSurface_s(edge, face.wrapped)
        line = Geom2dAdaptor_Curve(flat, start, end)
        sum_ = closer(line, start, end, under(line, start, end), 30)
        is_back = edge.Orientation() == TopAbs_Orientation.TopAbs_REVERSED
        total += sum_ if is_back else -sum_
        starts.append(line.Value(end if is_back else start))
        ends.append(line.Value(start if is_back else end))
        explorer.Next()
    # The edges don't quite meet. A gap of 0.001 mm counts for much on a high face, so
    # this goes on from the end of each edge to the start that is closest.
    for at in ends:
        next_ = min(starts, key=at.SquareDistance)
        starts.remove(next_)
        total -= (next_.X() - at.X()) * (here(at) + here(next_)) / 2
    return total


def _area(shape: TopoDS.TopoDS_Shape, exact: float = STRICT) -> float:
    result = GProp_GProps()
    BRepGProp.SurfaceProperties_s(shape, result, exact)
    return result.Mass()


def _quick_area(shape: TopoDS.TopoDS_Shape) -> float:
    result = GProp_GProps()
    BRepGProp.SurfaceProperties_s(shape, result)
    return result.Mass()


def volume(shape: cad.Solid | cad.Compound) -> float:
    # One piece at a time. Open CASCADE is far less exact with several at once.
    return sum(map(_volume, shape.solids()))


def middle(
    shape: cad.Solid | cad.Compound, box: cad.BoundBox | None = None
) -> Place:
    """The middle of the box around a part, which it turns around. That box takes long
    to measure on a part with many round faces, so it can be given."""
    return triple((box or shape.bounding_box()).center())


def _volume(solid: cad.Solid) -> float:
    result = GProp_GProps()
    if is_simple(solid):
        BRepGProp.VolumeProperties_s(solid.wrapped, result)
        return result.Mass()
    if any(
        _is_moved(BRepAdaptor_Surface(face.wrapped)) and _is_extruded(face)
        for face in solid.faces()
    ):
        return _volume_by_face(solid)
    BRepGProp.VolumeProperties_s(_in_pieces(solid), result, STRICT)
    return result.Mass()


def _volume_by_face(solid: cad.Solid) -> float:
    """What is between one place and each face, added up. A face that looks at the place
    counts as less than nothing. Only this way can some be measured in their own way."""
    rough = GProp_GProps()
    BRepGProp.VolumeProperties_s(solid.wrapped, rough)
    close = PRECISE / 1000 * abs(rough.Mass())
    seen_from = BRep_Tool.Pnt_s(solid.vertices()[0].wrapped)

    def much(there: gp_Pnt, out: gp_Vec) -> float:
        return gp_Vec(seen_from, there).Dot(out) / 3

    total = 0.0
    for face in solid.faces():
        if _is_extruded(face):
            total += _along_outline(face, much, close)
        else:
            ready = TopoDS.Face(_ready(face))  # Held on to, as the outline doesn't.
            surface, outline = BRepGProp_Face(ready), BRepGProp_Domain(ready)
            total += BRepGProp_Vinert(surface, outline, seen_from, STRICT).Mass()
    return total


def _in_pieces(shape: cad.Face | cad.Solid) -> TopoDS.TopoDS_Shape:
    """The shape to measure. Open CASCADE is far off with some faces made from splines
    and conics, so those are swapped for others just like them that it measures right.

    The rest stay as they are. They are right without it, and up to 6e-7 off with it.
    One can also go a hair over a full turn, which the converter refuses."""
    faces = shape.faces()
    ready = [_ready(face) for face in faces]
    if all(it is face.wrapped for it, face in zip(ready, faces, strict=True)):
        return shape.wrapped
    # All in one, as a face by itself is measured from another point.
    pieces, builder = TopoDS.TopoDS_Compound(), BRep_Builder()
    builder.MakeCompound(pieces)
    for it in ready:
        builder.Add(pieces, it)
    return pieces


def _ready(face: cad.Face) -> TopoDS.TopoDS_Shape:
    if _hides_pieces(face):
        found = _as_spline(face)
    elif _is_uneven(face):
        found = cad.Face(TopoDS.Face(_bare(face)))
    else:
        return face.wrapped
    if _is_uneven(found):
        _even_out(found)
    return found.wrapped


def _bare(face: cad.Face) -> TopoDS.TopoDS_Shape:
    """A copy without the triangles that it was drawn with. Those of a coil crash the
    converter."""
    return BRepBuilderAPI_Copy(face.wrapped, True, False).Shape()


def _hides_pieces(face: cad.Face) -> bool:
    """Whether it was extruded or moved out from something with pieces. A spline or
    conic is made of several, and Open CASCADE only goes by those in a face of its own
    kind. The edges don't tell, as a cut can swap them for others close to them.

    A Bézier curve is one piece, so that is right as it is. The converter even gets it
    wrong where a cut left only a part of it. A face that was turned is right too."""
    surface: Adaptor3d_Surface = BRepAdaptor_Surface(face.wrapped)
    is_moved = _is_moved(surface)
    while _is_moved(surface):
        surface = surface.BasisSurface()
    if surface.GetType() == GeomAbs_SurfaceType.GeomAbs_SurfaceOfExtrusion:
        return surface.BasisCurve().GetType() == GeomAbs_CurveType.GeomAbs_BSplineCurve
    return is_moved and surface.GetType() == SPLINE_SURFACE


def _is_moved(surface: Adaptor3d_Surface) -> bool:
    return surface.GetType() == GeomAbs_SurfaceType.GeomAbs_OffsetSurface


def _as_spline(face: cad.Face) -> cad.Face:
    """Made into splines, or as it is if that is right already."""
    is_moved = _is_moved(BRepAdaptor_Surface(face.wrapped))
    # The inside of a bowl is right as it is, and then two ways of measuring agree. That
    # of a cup is not, and they are as far apart as it is off.
    quick = _quick_area(face.wrapped) if is_moved else 0.0
    # The rough one first, as the strict one is slow where it is far off.
    if is_moved and all(
        math.isclose(_area(face.wrapped, exact), quick, rel_tol=near)
        for exact, near in ((1e-3, 1e-3), (STRICT, PRECISE))
    ):
        return face
    try:
        shape = BRepBuilderAPI_NurbsConvert(_bare(face), True).Shape()
    except RuntimeError as error:  # What Open CASCADE says here is of no use.
        raise NotMeasured(NOT_MEASURED) from error
    found = cad.Face(TopoDS.Face(shape))
    if not is_moved or found.is_valid:
        return found
    # The converter can lose its way there, but not each time that it isn't valid.
    for each in (found, face):
        if math.isclose(_area(each.wrapped), quick, rel_tol=1e-4):
            return each
    raise NotMeasured(NOT_MEASURED)


def _even_out(face: cad.Face) -> None:
    """Split a sharp conic in a spline face where it hardly keeps one pace. The shape
    stays the same. In one piece, Open CASCADE takes too few places on it, and the
    volume was up to 40% off."""
    surface = BRep_Tool.Surface_s(face.wrapped, TopLoc_Location())
    while isinstance(surface, Geom_RectangularTrimmedSurface):
        surface = surface.BasisSurface()
    assert isinstance(surface, Geom_BSplineSurface)
    for _ in range(MOST_SPLITS):
        along_u, along_v = _uneven_places(surface, EVEN)
        for place in along_u:
            surface.InsertUKnot(place, 1, 0.0)
        for place in along_v:
            surface.InsertVKnot(place, 1, 0.0)
        if not along_u and not along_v:
            break


def _is_uneven(face: cad.Face) -> bool:
    surface = BRepAdaptor_Surface(face.wrapped)
    return surface.GetType() == SPLINE_SURFACE and any(
        _uneven_places(surface.BSpline(), EVEN_ENOUGH)
    )


def _uneven_places(
    surface: Geom_BSplineSurface, most: float
) -> tuple[list[float], list[float]]:
    """Where to split it, along both ways: in the middles of the pieces where some
    weights are more than `most` times others."""
    held = surface.Weights()  # None if they are all the same
    size = surface.NbUPoles(), surface.NbVPoles()
    weights = np.ones(size) if held is None else np.asarray(held)
    degrees = surface.UDegree(), surface.VDegree()
    along_u: list[float] = []
    along_v: list[float] = []
    # All the way round it is a circle, which is even enough.
    if not surface.IsUPeriodic():
        along_u = _uneven(weights, surface.UKnotSequence(), degrees, most)
    if not surface.IsVPeriodic():
        along_v = _uneven(weights.T, surface.VKnotSequence(), degrees[::-1], most)
    return along_u, along_v


def _uneven(
    weights: Floats,
    knots: NCollection_Array1[float],
    degrees: tuple[int, int],
    most: float,
) -> list[float]:
    """Along one way of a surface. `degrees` has that of this way first."""
    degree, across = degrees
    places = np.asarray(knots).tolist()
    if degree > 1 and len(places) == 2 * (degree + 1):  # in one piece
        # With straight lines across, its area can be 0.2% off even with even weights.
        if across == 1:
            start, end = places[0], places[-1]
            return [start + (end - start) * n / PIECES for n in range(1, PIECES)]
        most = EVEN
    if weights.max() <= most * weights.min():
        return []
    found: list[float] = []
    for number, (start, end) in enumerate(pairwise(places)):
        if end > start:
            here = weights[number - degree : number + 1]
            if (here.max(0) / here.min(0)).max() > most:
                found.append((start + end) / 2)
    return found


def is_simple(shape: cad.Face | cad.Solid | cad.Compound) -> bool:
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
