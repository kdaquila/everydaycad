"""Where sketches lie. The rules are under `on` in the file's schema."""

from dataclasses import dataclass, field

from build123d import Edge, Face, GeomType, Plane, Vector

PLANES = {"XY": Plane.XY, "XZ": Plane.XZ, "YZ": Plane.YZ}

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
    """Around the face, and around the holes in it. Empty on XY, XZ and YZ."""


def face_plane(face: Face) -> Plane | None:
    """Where a sketch on this face lies, or None if it isn't flat."""
    if face.geom_type != GeomType.PLANE:
        return None
    out = face.normal_at()
    across = Vector(0, 0, 1).cross(out)
    if across.length < 1e-9:
        across = Vector(1, 0, 0)
    return Plane(out * face.center().dot(out), across, out)


def place_on(face: Face) -> SketchPlace | None:
    plane = face_plane(face)
    if plane is None:
        return None
    return SketchPlace(plane, [_seen_in(plane, edge) for edge in face.edges()])


def _seen_in(plane: Plane, edge: Edge) -> OutlineEdge:
    def spot(point: Vector) -> Spot:
        there = point - plane.origin
        return _tidy(there.dot(plane.x_dir)), _tidy(there.dot(plane.y_dir))

    pieces = 1 if edge.geom_type == GeomType.LINE else PIECES
    round = edge.geom_type == GeomType.CIRCLE
    return OutlineEdge(
        [spot(edge @ (piece / pieces)) for piece in range(pieces + 1)],
        spot(edge.arc_center) if round else None,
    )


def _tidy(value: float) -> float:
    """Without rounding error, as new points snap to these."""
    return round(value, 6) + 0.0
