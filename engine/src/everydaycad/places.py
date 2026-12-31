"""Where sketches and planes lie. The rules are in the file's schema: under `on` for
sketches, and under `PlanePlace`, `AxisPlace`, `PointPlace` and `UcsPlace`."""

from collections.abc import Sequence
from dataclasses import dataclass, field, replace
from functools import cached_property
from itertools import pairwise
from math import atan2, ceil, cos, dist, hypot, log, pi, radians, sin, sqrt, tan, tau
from typing import Self

import numpy as np
from build123d import Axis, Edge, Face, GeomType, Plane, Vector
from nanocct.BRep import BRep_Tool
from nanocct.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from nanocct.Geom import Geom_BezierCurve, Geom_BSplineCurve, Geom_TrimmedCurve
from nanocct.GeomAPI import GeomAPI_ProjectPointOnCurve
from nanocct.GeomConvert import GeomConvert
from nanocct.gp import gp_Pnt, gp_Vec
from nanocct.NCollection import NCollection_Array1
from nanocct.TopAbs import TopAbs_Orientation

from everydaycad.format import LEAST_RHO
from everydaycad.outside import Fixed
from everydaycad.quarters import STANDS_UP, TILTED, ring
from everydaycad.sides import Stretch

PLANES = {"XY": Plane.XY, "XZ": Plane.XZ, "YZ": Plane.YZ}
AXES = {"X": Axis.X, "Y": Axis.Y, "Z": Axis.Z}

LEVEL = 1e-6  # how much an edge may rise, for its size, and still lie flat
SEEN_LEAST = 1e-4  # mm. An edge that looks shorter stands up from the sketch.
SOFTENED = 1e-5  # mm. More than `blending.py` moves the ends of a curve.
ON_CONIC = 1e-6  # mm. As far as an edge can be off a conic, and be one.
PIECES = 64  # in a round edge of an outline

type Spot = tuple[float, float]


@dataclass(frozen=True)
class OutlineEdge:
    """One edge of the face a sketch is on, seen in the sketch."""

    points: list[Spot]
    center: Spot | None
    """Of a circle, or part of one."""


class Around:
    """The outline of a face. A face can have hundreds of holes, so it is only worked
    out when something needs it, and then kept in little space."""

    def __init__(self, plane: Plane, face: Face) -> None:
        self._plane = plane
        self._edges = list(face.edges())
        self.size = len(self._edges)

    @cached_property
    def _seen(self) -> "list[tuple[np.ndarray, Spot | None]]":
        seen = [_seen_in(self._plane, edge) for edge in self._edges]
        self._edges.clear()
        return [(np.array(edge.points), edge.center) for edge in seen]

    def edges(self) -> list[OutlineEdge]:
        return [
            OutlineEdge([(x, y) for x, y in points.tolist()], center)
            for points, center in self._seen
        ]

    def __deepcopy__(self, _: object) -> Self:
        return self  # Nothing in it changes.


@dataclass(frozen=True)
class SketchPlace:
    plane: Plane
    around: Around | None = field(default=None, compare=False)
    """The face. None on a plane."""
    outside: dict[str, Fixed] = field(default_factory=dict)
    """The edges elsewhere that the sketch is tied to, by name, as seen in it."""

    @property
    def outline(self) -> list[OutlineEdge]:
        """Around the face, and around the holes in it. Empty on a plane."""
        return self.around.edges() if self.around else []


def face_plane(face: Face) -> Plane | None:
    """Where a sketch on this face lies, or None if it isn't flat."""
    if face.geom_type != GeomType.PLANE:
        return None
    out = face.normal_at()
    return Plane(out * face.center().dot(out), across(out), out)


def cylinder_axis(face: Face) -> Axis | None:
    """The axis of a face that is part of a cylinder."""
    return face.axis_of_rotation if face.geom_type == GeomType.CYLINDER else None


def _spot_in(plane: Plane, at: Spot) -> Vector:
    return plane.origin + plane.x_dir * at[0] + plane.y_dir * at[1]


def line_plane(plane: Plane, start: Spot, end: Spot) -> Plane | None:
    """Along a line of a sketch on this plane, or None if the line has no length."""
    at = _spot_in(plane, start)
    along = _spot_in(plane, end) - at
    return Plane(at, along, plane.z_dir) if along.length > 1e-9 else None


def edge_plane(edge: Edge, face: Face) -> Plane | None:
    """Along a straight edge of a flat face, with the face on the left. None if either
    isn't."""
    if edge.geom_type != GeomType.LINE or face.geom_type != GeomType.PLANE:
        return None
    # Open CASCADE turns the edges of a face so that the face is on their left. The same
    # edge goes the other way round in the face on its other side.
    own = next((each for each in face.edges() if each == edge), None)
    if own is None:
        return None
    curve = BRepAdaptor_Curve(own.wrapped)
    ends = [
        Vector(curve.Value(at))
        for at in (curve.FirstParameter(), curve.LastParameter())
    ]
    if own.wrapped.Orientation() == TopAbs_Orientation.TopAbs_REVERSED:
        ends.reverse()
    return Plane(ends[0], ends[1] - ends[0], face.normal_at())


def leaning(
    base: Plane, at: Spot, toward_x: float, toward_y: float, offset: float = 0
) -> Plane:
    """A plane that leans away from another one by these angles, about this point."""
    a, b = radians(toward_x), radians(toward_y)
    if toward_x and toward_y:
        out = Vector(tan(a), tan(b), 1)
    else:  # one of these is 0, and the other can be a right angle or more
        out = Vector(sin(a), sin(b), cos(a) * cos(b))
    along = Vector(cos(a), 0, -sin(a))

    def turned(way: Vector) -> Vector:
        return base.x_dir * way.X + base.y_dir * way.Y + base.z_dir * way.Z

    return Plane(lifted(base, at, offset), turned(along), turned(out))


def place_on(face: Face) -> SketchPlace | None:
    plane = face_plane(face)
    if plane is None:
        return None
    return SketchPlace(plane, Around(plane, face))


def _seen_in(plane: Plane, edge: Edge) -> OutlineEdge:
    # A sketch on a part with many holes needs thousands of points here, so these are
    # plain numbers. Vectors take far longer.
    ox, oy, oz = plane.origin
    ax, ay, az = plane.x_dir
    bx, by, bz = plane.y_dir

    def spot(point: gp_Pnt) -> Spot:
        x, y, z = point.X() - ox, point.Y() - oy, point.Z() - oz
        return _tidy(x * ax + y * ay + z * az), _tidy(x * bx + y * by + z * bz)

    if edge.geom_type == GeomType.CIRCLE:
        # The same as below, but much quicker, and a part can have many holes.
        curve = BRepAdaptor_Curve(edge.wrapped)
        ends = curve.FirstParameter(), curve.LastParameter()
        if edge.wrapped.Orientation() == TopAbs_Orientation.TopAbs_REVERSED:
            ends = ends[1], ends[0]
        step = (ends[1] - ends[0]) / PIECES
        points = [
            spot(curve.Value(ends[0] + piece * step)) for piece in range(PIECES + 1)
        ]
        return OutlineEdge(points, spot(edge.arc_center.to_pnt()))
    pieces = 1 if edge.geom_type == GeomType.LINE else PIECES
    points = [spot((edge @ (it / pieces)).to_pnt()) for it in range(pieces + 1)]
    return OutlineEdge(points, None)


def seen_as_point(plane: Plane, at: Vector) -> Fixed:
    """A point, seen from straight above this plane."""
    way = at - plane.origin
    return Fixed([(_exact(way.dot(plane.x_dir)), _exact(way.dot(plane.y_dir)))])


FAR = 50  # mm. Something endless is seen as a line this far to both sides.

LIES_FLAT = "That plane lies the same way as this sketch, so it isn't a line here."
LEANS = (
    "That plane leans, as seen from this sketch. Only one that stands straight up from "
    "the sketch is a line here."
)


def seen_as_plane(plane: Plane, other: Plane) -> Fixed | str:
    """The line that a plane is if it stands straight up from this one, or why it isn't
    one."""
    rise = other.z_dir.dot(plane.z_dir)
    if abs(rise) > LEVEL:
        is_flat = plane.z_dir.cross(other.z_dir).length <= LEVEL
        return LIES_FLAT if is_flat else LEANS
    return _endless(plane, other.origin, plane.z_dir.cross(other.z_dir))


def seen_as_axis(plane: Plane, axis: Axis) -> Fixed:
    """An axis goes on forever, so it is a line if it runs along this plane, and the
    point where it goes through if not."""
    way, rise = axis.direction, axis.direction.dot(plane.z_dir)
    if abs(rise) <= LEVEL:
        return _endless(plane, axis.position, way)
    height = (axis.position - plane.origin).dot(plane.z_dir)
    return seen_as_point(plane, axis.position - way * (height / rise))


def _endless(plane: Plane, at: Vector, way: Vector) -> Fixed:
    ends = (at + way.normalized() * far - plane.origin for far in (-FAR, FAR))
    a, b = (
        (_exact(end.dot(plane.x_dir)), _exact(end.dot(plane.y_dir))) for end in ends
    )
    return replace(_pointing(a, b), endless=True)


def seen_from(plane: Plane, edge: Edge) -> Fixed | None:
    """What an edge is to a sketch on this plane. A straight one is a line if it runs
    along the plane, or the point where it goes through it. A circle, or part
    of one, is a circle if it lies flat, and a line if it stands straight up. None for
    anything else."""

    def there(point: Vector) -> tuple[float, float, float]:
        way = point - plane.origin
        return way.dot(plane.x_dir), way.dot(plane.y_dir), way.dot(plane.z_dir)

    if edge.geom_type == GeomType.LINE:
        (ax, ay, az), (bx, by, bz) = there(edge @ 0), there(edge @ 1)
        if abs(bz - az) <= LEVEL * edge.length:
            return _pointing((_exact(ax), _exact(ay)), (_exact(bx), _exact(by)))
        t = az / (az - bz)
        if not -LEVEL <= t <= 1 + LEVEL:
            return None  # It ends before it gets there.
        return Fixed([(_exact(ax + t * (bx - ax)), _exact(ay + t * (by - ay)))])
    if edge.geom_type == GeomType.CIRCLE:
        x, y, height = there(edge.arc_center)
        ends = [there(edge @ at)[2] for at in (0, 0.3, 0.7)]
        if all(abs(end - height) <= LEVEL * edge.radius for end in ends):
            return Fixed([(_exact(x), _exact(y))], _exact(edge.radius))
        return from_its_side(plane, edge)
    return None


def from_its_side(plane: Plane, edge: Edge) -> Fixed | None:
    """The line that a circle, or part of one, looks like if it stands straight up from
    this plane. It is as long as the edge looks, which can be more than from one end to
    the other. None if it leans, or if hardly anything of it shows."""
    curve = BRepAdaptor_Curve(edge.wrapped)
    circle = curve.Circle()
    out = Vector(circle.Axis().Direction())
    if abs(out.dot(plane.z_dir)) > LEVEL:
        return None
    way = plane.z_dir.cross(out).normalized()
    across = Vector(circle.XAxis().Direction()).dot(way)
    up = Vector(circle.YAxis().Direction()).dot(way)
    first, last = curve.FirstParameter(), curve.LastParameter()
    # Where it is farthest one way, and half a turn on from there the other way.
    turn = atan2(up, across)
    turn += ceil((first - turn) / pi) * pi
    turns = [first, last]
    while turn < last:
        turns.append(turn)
        turn += pi
    reach = [circle.Radius() * (across * cos(it) + up * sin(it)) for it in turns]
    if max(reach) - min(reach) < SEEN_LEAST:
        return None
    ends = (
        edge.arc_center + way * far - plane.origin for far in (min(reach), max(reach))
    )
    a, b = ((_exact(it.dot(plane.x_dir)), _exact(it.dot(plane.y_dir))) for it in ends)
    return _pointing(a, b)


@dataclass(frozen=True)
class ConicEdge:
    points: tuple[Vector, Vector, Vector]
    """Its start, corner and end."""
    rho: float


CONICS = {GeomType.CIRCLE, GeomType.ELLIPSE, GeomType.HYPERBOLA, GeomType.PARABOLA}


def conic(edge: Edge) -> ConicEdge | None:
    """An edge as a conic of a sketch, if it is one: along such a conic, or part of an
    ellipse, circle, parabola or hyperbola. Half an ellipse or more is too much for
    one. A curve of a sketch stays a curve, also if it happens to be a parabola.

    Where a step cuts across a wall along a conic, Open CASCADE makes another kind of
    spline, which comes within about 1e-7 mm. So places along it say what it is."""
    kind = edge.geom_type
    if kind not in {*CONICS, GeomType.BEZIER, GeomType.BSPLINE} or edge.is_closed:
        return None
    curve = BRepAdaptor_Curve(edge.wrapped)
    is_exact = kind in CONICS or curve.IsRational() or curve.Degree() == 2
    if not is_exact and cubic(edge):
        return None
    first, last = curve.FirstParameter(), curve.LastParameter()
    ends = list[Vector]()
    ways = list[Vector]()
    for at in (first, last):
        spot, way = gp_Pnt(), gp_Vec()
        curve.D1(at, spot, way)
        if way.Magnitude() < 1e-12:
            return None
        ends.append(Vector(spot))
        ways.append(Vector(way).normalized())
    # Both ends leave towards the corner.
    (start, end), (out, back) = ends, ways
    square, gap = out.cross(back), end - start
    size = square.dot(square)
    if size < 1e-14:  # They run the same way, as at the ends of half a circle.
        return None
    along = gap.cross(back).dot(square) / size
    corner = start + out * along
    whole = (corner - start).cross(gap)
    flat = whole.dot(whole)
    if along <= 0 or not flat:
        return None
    # A place on it is a mix of the three points, and how much there is of each says
    # what the weight of the corner is. That is the same all along a conic.
    found = list[tuple[float, float, float]]()
    for part in range(1, 8):
        spot = Vector(curve.Value(first + (last - first) * part / 8))
        there = spot - start
        b = there.cross(gap).dot(whole) / flat
        c = (corner - start).cross(there).dot(whole) / flat
        a = 1 - b - c
        mixed = start * a + corner * b + end * c
        if min(a, b, c) <= 0 or (mixed - spot).length > ON_CONIC:
            return None
        found.append((a, b, c))
    # Near an end, the least bit off says something else.
    a, b, c = min(found, key=lambda it: abs(log(it[0] / it[2])))
    weight = b / (2 * sqrt(a * c))
    rho = weight / (1 + weight)
    if not LEAST_RHO <= rho <= 1 - LEAST_RHO:
        return None
    # On that conic b² is 4 w² a c. How far off a place is, is how far off that is, by
    # how fast it changes there.
    more_b, more_c = gap.cross(whole) / flat, whole.cross(corner - start) / flat
    more_a = -(more_b + more_c)
    times = 4 * weight**2
    for a, b, c in found:
        change = more_b * (2 * b) - (more_a * c + more_c * a) * times
        if abs(b * b - times * a * c) > ON_CONIC * change.length:
            return None
    return ConicEdge((start, corner, end), round(rho, 12))


def cubic(edge: Edge) -> list[Vector] | None:
    """The ends of an edge with its handles in between, if it is a curve that a sketch
    could have. `conic` comes first."""
    if edge.geom_type not in {GeomType.BEZIER, GeomType.BSPLINE} or edge.is_closed:
        return None
    curve, first, last = BRep_Tool.Curve_s(edge.wrapped)
    try:
        spline = GeomConvert.CurveToBSplineCurve_s(
            Geom_TrimmedCurve(curve, first, last)
        )
        if spline.IsRational() or spline.Degree() > 3:
            return None
        if spline.NbKnots() != 2:
            whole = _without_tiny_ends(spline)
            if not whole:
                return None
            spline = whole
        spline.IncreaseDegree(3)
    except RuntimeError:  # Open CASCADE's
        return None
    poles = [spline.Pole(number) for number in range(1, 5)]
    found = [Vector(pole.X(), pole.Y(), pole.Z()) for pole in poles]
    return found


def _without_tiny_ends(spline: Geom_BSplineCurve) -> Geom_BSplineCurve | None:
    """The curve that this was before `blending.py` gave its ends another bend, or None
    if it is another kind of curve in pieces."""
    if spline.NbKnots() > 4 or spline.Degree() != 3:
        return None
    knots = [spline.Knot(number) for number in range(1, spline.NbKnots() + 1)]
    low, high = max(pairwise(knots), key=lambda it: it[1] - it[0])
    main = spline.Copy()
    assert isinstance(main, Geom_BSplineCurve)
    main.Segment(low, high)
    poles = [main.Pole(number) for number in range(1, 5)]
    # The same curve, but from where the whole one starts to where it ends.
    ends = [(it - low) / (high - low) for it in (knots[0], knots[-1])]
    longer = NCollection_Array1[gp_Pnt](1, 4)
    for number in range(4):
        left = [(it.X(), it.Y(), it.Z()) for it in poles]
        for part in [ends[0]] * (3 - number) + [ends[1]] * number:
            left = [
                (a + (d - a) * part, b + (e - b) * part, c + (f - c) * part)
                for (a, b, c), (d, e, f) in pairwise(left)
            ]
        longer.SetValue(number + 1, gp_Pnt(*left[0]))
    whole = GeomConvert.CurveToBSplineCurve_s(Geom_BezierCurve(longer))
    # In the main bit they are the same. In the others only the way along differs.
    for start, end in ((knots[0], low), (knots[-1], high)):
        for step in range(9 if start != end else 0):
            at = spline.Value(start + (end - start) * step / 8)
            nearest = GeomAPI_ProjectPointOnCurve(at, whole)
            places = [whole.StartPoint(), whole.EndPoint()]
            if nearest.NbPoints():
                places.append(nearest.NearestPoint())
            if min(at.Distance(it) for it in places) > SOFTENED:
                return None
    return whole


def _as_conic(plane: Plane, edge: Edge) -> Fixed | None:
    """All of an edge that is a conic, seen from straight above this plane. However it
    leans, it is one with the same rho."""
    if not (bow := conic(edge)):
        return None
    ways = [point - plane.origin for point in bow.points]
    a, c, b = ((way.dot(plane.x_dir), way.dot(plane.y_dir)) for way in ways)
    across, up = b[0] - a[0], b[1] - a[1]
    beside = abs(across * (c[1] - a[1]) - up * (c[0] - a[0]))
    if beside <= LEVEL * (across**2 + up**2):
        return None  # It is seen from its side.
    return Fixed([(_exact(x), _exact(y)) for x, y in (a, c, b)], rho=bow.rho)


def all_of(plane: Plane, edge: Edge) -> Fixed | str:
    """All of an edge, as it is seen from straight above this plane, or why a sketch
    can't have it."""

    def spot(point: Vector) -> Spot:
        way = point - plane.origin
        return _exact(way.dot(plane.x_dir)), _exact(way.dot(plane.y_dir))

    if edge.geom_type == GeomType.CIRCLE:
        flat = seen_from(plane, edge)
        if flat is None and (leaning := _as_conic(plane, edge)):
            return leaning
        if flat is None and (whole := ring(plane, edge)):
            return STANDS_UP if whole.is_upright else TILTED
        if flat is None:
            return "Seen from this sketch, that isn't round."
        if edge.is_closed or flat.radius is None:
            return flat
        ((x, y),) = flat.points
        start, middle, end = (spot(edge @ at) for at in (0, 0.5, 1))
        turns = [atan2(b - y, a - x) for a, b in (start, middle, end)]
        to_middle, to_end = ((turn - turns[0]) % tau for turn in turns[1:])
        if to_middle > to_end:  # The other way round.
            start, end = end, start
        return Fixed([(x, y), start, end], flat.radius)
    if whole := ring(plane, edge):
        if abs(whole.short) <= LEVEL * abs(whole.long):
            ends = [whole.center + it for it in (whole.long, -whole.long)]
            a, b = ((_exact(it.real), _exact(it.imag)) for it in ends)
            return _pointing(a, b)
        if whole.is_upright:
            return STANDS_UP
        if not whole.is_round:
            return TILTED
        center = _exact(whole.center.real), _exact(whole.center.imag)
        return Fixed([center], _exact(abs(whole.long + whole.short) / sqrt(2)))
    along = [spot(edge @ (part / 8)) for part in range(9)]
    size = max(dist(along[0], at) for at in along)
    if size < SEEN_LEAST:
        return "That stands straight up from this sketch, so it is only a point."
    across, up = along[-1][0] - along[0][0], along[-1][1] - along[0][1]
    off = [abs(across * (y - along[0][1]) - up * (x - along[0][0])) for x, y in along]
    if hypot(across, up) > SEEN_LEAST and max(off) <= LEVEL * hypot(across, up) * size:
        return _pointing(along[0], along[-1])
    if bow := _as_conic(plane, edge):
        return bow
    if poles := cubic(edge):
        return Fixed([spot(pole) for pole in poles])
    return "That is a kind of curve that a sketch can't have."


def seen_as_face(plane: Plane, face: Face) -> Fixed | None:
    """What a face is to a sketch on this plane, if it stands straight up from it: a
    line for a flat one, and a circle for a round one. None for anything else."""
    if axis := cylinder_axis(face):
        if 1 - abs(axis.direction.dot(plane.z_dir)) > LEVEL**2:
            return None
        way = axis.position - plane.origin
        center = _exact(way.dot(plane.x_dir)), _exact(way.dot(plane.y_dir))
        return Fixed([center], _exact(face.radius or 0))
    if face.geom_type != GeomType.PLANE:
        return None
    out = face.normal_at()
    if abs(out.dot(plane.z_dir)) > LEVEL:
        return None
    along = plane.z_dir.cross(out)
    foot = plane.origin + out * (face.center() - plane.origin).dot(out)
    reach = [
        (edge @ (part / 8) - foot).dot(along)
        for edge in face.edges()
        for part in range(9)
    ]
    a, b = (foot + along * far - plane.origin for far in (min(reach), max(reach)))
    return _pointing(
        (_exact(a.dot(plane.x_dir)), _exact(a.dot(plane.y_dir))),
        (_exact(b.dot(plane.x_dir)), _exact(b.dot(plane.y_dir))),
    )


def seen_as_side(plane: Plane, stretches: Sequence[Stretch]) -> Fixed:
    """A side line, from where it starts to where it ends. All of its pieces are on that
    one line."""
    ends = (stretches[0][0] - plane.origin, stretches[-1][1] - plane.origin)
    a, b = (
        (_exact(way.dot(plane.x_dir)), _exact(way.dot(plane.y_dir))) for way in ends
    )
    return _pointing(a, b)


def _pointing(a: Spot, b: Spot) -> Fixed:
    """A line that points to the right, or straight up. An angle needs to know which way
    it goes, and Open CASCADE can turn an edge round when something else changes."""
    across, up = b[0] - a[0], b[1] - a[1]
    is_upright = abs(across) <= LEVEL * abs(up)
    return Fixed([b, a] if (up if is_upright else across) < 0 else [a, b])


def _tidy(value: float) -> float:
    """Without rounding error, as new points snap to these."""
    return round(value, 6) + 0.0


def _exact(value: float) -> float:
    """Without rounding error, but far finer than what solving has to meet (`MET` in
    `solver.py`). Nothing can move these, so an arc whose ends are rounded off its
    circle can't be solved."""
    return round(value, 12) + 0.0


# Reference geometry: the planes, axes and points that steps make. The schema says the
# rules in words, and the page follows the same ones in `web/src/plane/maths.ts` for
# its preview.

PARALLEL = 1e-6  # how far apart two directions may be, in radians, and count as one


class NoPlace(ValueError):
    """Things that don't give a plane, axis or point, with the reason in plain words."""


def across(out: Vector) -> Vector:
    """The x of something flat that faces this way, unless it says otherwise."""
    along = Vector(0, 0, 1).cross(out)
    return Vector(1, 0, 0) if along.length < 1e-9 else along.normalized()


def _upward(way: Vector) -> Vector:
    """Of the two ways a line can point, the one for a line without a start."""
    way = way.normalized()
    for size in (way.Z, way.X, way.Y):
        if abs(size) > PARALLEL:
            return way if size > 0 else way * -1
    return way


def edge_axis(edge: Edge) -> Axis | None:
    """Along a straight edge, or through the center of a round one. None for others."""
    if edge.geom_type == GeomType.LINE:
        return Axis(edge @ 0.5, _upward((edge @ 1) - (edge @ 0)))
    if edge.geom_type == GeomType.CIRCLE:
        return Axis(edge.arc_center, _upward(edge.normal()))
    return None


def is_hollow(face: Face) -> bool:
    """Whether part of a cylinder faces its own axis, as the wall of a hole does."""
    surface = BRepAdaptor_Surface(face.wrapped)
    u = (surface.FirstUParameter() + surface.LastUParameter()) / 2
    v = (surface.FirstVParameter() + surface.LastVParameter()) / 2
    at, axis = Vector(surface.Value(u, v)), surface.Cylinder().Axis()
    way = Vector(axis.Direction())
    out = at - Vector(axis.Location())
    out -= way * out.dot(way)
    return face.normal_at(at).dot(out) < 0


def round_axis(face: Face) -> Axis | None:
    """The axis of part of a cylinder, from halfway along the face."""
    if face.geom_type != GeomType.CYLINDER:
        return None
    surface = BRepAdaptor_Surface(face.wrapped)
    along = surface.Cylinder().Axis()
    way = Vector(along.Direction())
    middle = (surface.FirstVParameter() + surface.LastVParameter()) / 2
    return Axis(Vector(along.Location()) + way * middle, _upward(way))


def face_center(face: Face) -> Vector | None:
    """The middle of a flat face, or of the axis of a round one."""
    if face.geom_type == GeomType.PLANE:
        return face.center()
    axis = round_axis(face)
    return axis.position if axis else None


def edge_center(edge: Edge) -> Vector | None:
    return edge.arc_center if edge.geom_type == GeomType.CIRCLE else None


def edge_middle(edge: Edge) -> Vector | None:
    return edge @ 0.5 if edge.geom_type == GeomType.LINE else None


def _onto(plane: Plane, point: Vector) -> Vector:
    return point - plane.z_dir * (point - plane.origin).dot(plane.z_dir)


def _laid(way: Vector, out: Vector) -> Vector | None:
    """A direction, made square to another. None if they are the same."""
    laid = way - out * way.dot(out)
    return laid.normalized() if laid.length > PARALLEL else None


def meeting(a: Plane, b: Plane) -> Axis:
    """Where two planes meet."""
    way = a.z_dir.cross(b.z_dir)
    if way.length < PARALLEL:
        raise NoPlace("These two are parallel, so they never meet.")
    # From the 0, 0 of the first, straight towards the line within that plane.
    toward = way.normalized().cross(a.z_dir)
    gap = (b.origin - a.origin).dot(b.z_dir) / toward.dot(b.z_dir)
    return Axis(a.origin + toward * gap, way)


def middle_plane(a: Plane, b: Plane) -> Plane:
    """Halfway between two planes, or halfway in the smaller angle between them."""
    if a.z_dir.cross(b.z_dir).length < PARALLEL:
        gap = (b.origin - a.origin).dot(a.z_dir)
        return Plane(a.origin + a.z_dir * (gap / 2), a.x_dir, a.z_dir)
    # At a right angle, both ways to halve it are as good. This one goes through the
    # solid between two faces.
    is_same_way = a.z_dir.dot(b.z_dir) > PARALLEL
    out = (a.z_dir + b.z_dir * (1 if is_same_way else -1)).normalized()
    flat = Plane(meeting(a, b).position, across(out), out)
    along = _laid(a.x_dir, out) or across(out)
    return Plane(_onto(flat, a.origin), along, out)


def plane_through(a: Vector, b: Vector, c: Vector) -> Plane:
    out = (b - a).cross(c - a)
    longest = max((b - a).length, (c - a).length, (c - b).length)
    if longest < 1e-6 or out.length <= PARALLEL * longest**2:
        raise NoPlace("These three points are in one line, so any plane would do.")
    return Plane(a, b - a, out)


def square_plane(axis: Axis, at: Vector) -> Plane:
    return Plane(at, across(axis.direction), axis.direction)


def touching_plane(axis: Axis, radius: float, angle: float) -> Plane:
    """Touches a cylinder this many degrees around its axis."""
    along, start = axis.direction, across(axis.direction)
    turned = radians(angle)
    out = start * cos(turned) + along.cross(start) * sin(turned)
    return Plane(axis.position + out * radius, along.cross(out), out)


def axis_through(a: Vector, b: Vector) -> Axis:
    if (b - a).length < 1e-6:
        raise NoPlace("These two points are in the same place, so they give no line.")
    return Axis(a, b - a)


def lifted(plane: Plane, at: Spot, offset: float) -> Vector:
    return _spot_in(plane, at) + plane.z_dir * offset


def crossing(axis: Axis, other: Plane | Axis) -> Vector:
    """Where a line goes through a plane, or another line."""
    way, start = axis.direction, axis.position
    if isinstance(other, Plane):
        slope = way.dot(other.z_dir)
        if abs(slope) < PARALLEL:
            raise NoPlace("This runs along it, so it never goes through.")
        return start + way * ((other.origin - start).dot(other.z_dir) / slope)
    square = way.cross(other.direction)
    if square.length < PARALLEL:
        raise NoPlace("These two are parallel, so they never meet.")
    gap = other.position - start
    size = square.dot(square)
    here = start + way * (gap.cross(other.direction).dot(square) / size)
    there = other.position + other.direction * (gap.cross(way).dot(square) / size)
    apart = (there - here).length
    if apart > 1e-5:
        raise NoPlace(f"These two pass {apart:.4g} mm apart, so they never meet.")
    return (here + there) * 0.5


def coordinate_system(
    at: Vector,
    z: Plane | Axis | None,
    x: Plane | Axis | None,
    reverse: bool,
    turn: float,
    offset: tuple[float, float, float],
) -> Plane:
    """A point with its own directions, as the plane of its x and y."""
    out = _way(z) if z else Vector(0, 0, 1)
    along = z.x_dir if isinstance(z, Plane) else across(out)
    if x:
        laid = _laid(_way(x), out)
        if laid is None:
            raise NoPlace("x goes the same way as z here. Pick something else for one.")
        along = laid
    if reverse:
        out = out * -1
    turned = radians(turn)
    along = along * cos(turned) + out.cross(along) * sin(turned)
    side = out.cross(along)
    return Plane(
        at + along * offset[0] + side * offset[1] + out * offset[2], along, out
    )


def _way(thing: Plane | Axis) -> Vector:
    return thing.z_dir if isinstance(thing, Plane) else thing.direction
