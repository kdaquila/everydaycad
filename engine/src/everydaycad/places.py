"""Where sketches and planes lie. The rules are in the file's schema: under `on` for
sketches, and under `LeanPlace` for planes."""

from dataclasses import dataclass, field
from math import cos, radians, sin, tan

from build123d import Axis, Edge, Face, GeomType, Plane, Vector
from nanocct.BRepAdaptor import BRepAdaptor_Curve
from nanocct.TopAbs import TopAbs_Orientation

from everydaycad.outside import Fixed

PLANES = {"XY": Plane.XY, "XZ": Plane.XZ, "YZ": Plane.YZ}

LEVEL = 1e-6  # how much an edge may rise, for its size, and still lie flat
PIECES = 64  # in a round edge of an outline

type Spot = tuple[float, float]


@dataclass(frozen=True)
class OutlineEdge:
    """One edge of the face a sketch is on, seen in the sketch."""

    points: list[Spot]
    center: Spot | None
    """Of a circle, or part of one."""


@dataclass(frozen=True)
class SketchPlace:
    plane: Plane
    outline: list[OutlineEdge] = field(default_factory=list)
    """Around the face, and around the holes in it. Empty on a plane."""
    outside: dict[str, Fixed] = field(default_factory=dict)
    """The edges elsewhere that the sketch is tied to, by name, as seen in it."""


def face_plane(face: Face) -> Plane | None:
    """Where a sketch on this face lies, or None if it isn't flat."""
    if face.geom_type != GeomType.PLANE:
        return None
    out = face.normal_at()
    across = Vector(0, 0, 1).cross(out)
    if across.length < 1e-9:
        across = Vector(1, 0, 0)
    return Plane(out * face.center().dot(out), across, out)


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
    own = next(each for each in face.edges() if each == edge)
    curve = BRepAdaptor_Curve(own.wrapped)
    ends = [
        Vector(curve.Value(at))
        for at in (curve.FirstParameter(), curve.LastParameter())
    ]
    if own.wrapped.Orientation() == TopAbs_Orientation.TopAbs_REVERSED:
        ends.reverse()
    return Plane(ends[0], ends[1] - ends[0], face.normal_at())


def leaning(base: Plane, at: Spot, toward_x: float, toward_y: float) -> Plane:
    """A plane that leans away from another one by these angles, about this point."""
    a, b = radians(toward_x), radians(toward_y)
    if toward_x and toward_y:
        out = Vector(tan(a), tan(b), 1)
    else:  # one of these is 0, and the other can be a right angle or more
        out = Vector(sin(a), sin(b), cos(a) * cos(b))
    across = Vector(cos(a), 0, -sin(a))

    def turned(way: Vector) -> Vector:
        return base.x_dir * way.X + base.y_dir * way.Y + base.z_dir * way.Z

    return Plane(_spot_in(base, at), turned(across), turned(out))


def place_on(face: Face) -> SketchPlace | None:
    plane = face_plane(face)
    if plane is None:
        return None
    return SketchPlace(plane, [_seen_in(plane, edge) for edge in face.edges()])


def _seen_in(plane: Plane, edge: Edge) -> OutlineEdge:
    def spot(point: Vector) -> Spot:
        there = point - plane.origin
        return _tidy(there.dot(plane.x_dir)), _tidy(there.dot(plane.y_dir))

    if edge.geom_type == GeomType.CIRCLE:
        # The same as below, but much quicker, and a part can have many holes.
        curve = BRepAdaptor_Curve(edge.wrapped)
        ends = curve.FirstParameter(), curve.LastParameter()
        if edge.wrapped.Orientation() == TopAbs_Orientation.TopAbs_REVERSED:
            ends = ends[1], ends[0]
        step = (ends[1] - ends[0]) / PIECES
        points = [
            spot(Vector(curve.Value(ends[0] + piece * step)))
            for piece in range(PIECES + 1)
        ]
        return OutlineEdge(points, spot(edge.arc_center))
    pieces = 1 if edge.geom_type == GeomType.LINE else PIECES
    return OutlineEdge([spot(edge @ (it / pieces)) for it in range(pieces + 1)], None)


def seen_from(plane: Plane, edge: Edge) -> Fixed | None:
    """What an edge is to a sketch on this plane. A straight one is a line if it runs
    along the plane, or the point where it goes through it. A circle, or part
    of one, is a circle if it lies flat. None for anything else."""

    def there(point: Vector) -> tuple[float, float, float]:
        way = point - plane.origin
        return way.dot(plane.x_dir), way.dot(plane.y_dir), way.dot(plane.z_dir)

    if edge.geom_type == GeomType.LINE:
        (ax, ay, az), (bx, by, bz) = there(edge @ 0), there(edge @ 1)
        if abs(bz - az) <= LEVEL * edge.length:
            return _pointing((_tidy(ax), _tidy(ay)), (_tidy(bx), _tidy(by)))
        t = az / (az - bz)
        if not -LEVEL <= t <= 1 + LEVEL:
            return None  # It ends before it gets there.
        return Fixed([(_tidy(ax + t * (bx - ax)), _tidy(ay + t * (by - ay)))])
    if edge.geom_type == GeomType.CIRCLE:
        x, y, height = there(edge.arc_center)
        ends = [there(edge @ at)[2] for at in (0, 0.3, 0.7)]
        if all(abs(end - height) <= LEVEL * edge.radius for end in ends):
            return Fixed([(_tidy(x), _tidy(y))], _tidy(edge.radius))
    return None


def seen_as_face(plane: Plane, face: Face) -> Fixed | None:
    """What a face is to a sketch on this plane, if it stands straight up from it: a
    line for a flat one, and a circle for a round one. None for anything else."""
    if axis := cylinder_axis(face):
        if 1 - abs(axis.direction.dot(plane.z_dir)) > LEVEL**2:
            return None
        way = axis.position - plane.origin
        center = _tidy(way.dot(plane.x_dir)), _tidy(way.dot(plane.y_dir))
        return Fixed([center], _tidy(face.radius or 0))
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
        (_tidy(a.dot(plane.x_dir)), _tidy(a.dot(plane.y_dir))),
        (_tidy(b.dot(plane.x_dir)), _tidy(b.dot(plane.y_dir))),
    )


def _pointing(a: Spot, b: Spot) -> Fixed:
    """A line that points to the right, or straight up. An angle needs to know which way
    it goes, and Open CASCADE can turn an edge round when something else changes."""
    across, up = b[0] - a[0], b[1] - a[1]
    is_upright = abs(across) <= LEVEL * abs(up)
    return Fixed([b, a] if (up if is_upright else across) < 0 else [a, b])


def _tidy(value: float) -> float:
    """Without rounding error, as new points snap to these."""
    return round(value, 6) + 0.0
