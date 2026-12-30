"""Turns a solid into the triangles and lines that the page draws.

How they are laid out is under `Shapes` in `schema/messages.schema.json`.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from hashlib import sha256

import numpy as np
from build123d import Axis, Compound, Face, Plane, Solid, Vector, Vertex
from nanocct.BRep import BRep_Tool
from nanocct.BRepLib import BRepLib_ToolTriangulatedShape
from nanocct.BRepMesh import BRepMesh_IncrementalMesh
from nanocct.BRepTools import BRepTools
from nanocct.TopAbs import TopAbs_Orientation
from nanocct.TopLoc import TopLoc_Location
from numpy.typing import NDArray

from everydaycad import message_types as mt
from everydaycad.loft import MeetingLine
from everydaycad.measure import Exact, Measured, measure, middle, tidy, triple, volume
from everydaycad.meshes import PartMesh
from everydaycad.naming import NamedSolid
from everydaycad.places import (
    SketchPlace,
    conic,
    cubic,
    cylinder_axis,
    face_center,
    face_plane,
)
from everydaycad.rebuild import SketchResult
from everydaycad.shapes import NameLost
from everydaycad.solver import SketchError

type Floats = NDArray[np.float32]
type Mesh = tuple[Floats, Floats, NDArray[np.uint32]]

FLATNESS = 1 / 2000  # how far a flat piece may be off a curve, for the part's size
SMOOTHNESS = 0.25  # radians of a curve that one flat piece may cover


@dataclass(frozen=True)
class Drawing:
    """A part, ready to send, and its exact shapes for measuring later."""

    part: mt.PartShape
    numbers: bytes
    solid: Solid | Compound
    measured: Measured
    source: NamedSolid
    """What it was drawn from."""

    def find(self, thing: mt.Thing) -> Exact:
        """What the page means by a name that it was sent."""
        match thing.kind:
            case "part":
                return self.solid
            case "face":
                things = self.measured.faces
            case "edge":
                things = self.measured.edges
            case "corner":
                things = self.measured.corners
            case "spot":  # Only a mesh has those.
                things = ()
        for each in things:
            if each.name == thing.name:
                return each.exact
        raise NameLost(f'There is no {thing.kind} "{thing.name}".')


@dataclass(frozen=True)
class MeshDrawing:
    """A part that is a mesh, ready to send."""

    part: mt.PartShape
    numbers: bytes
    source: PartMesh

    def find(self, thing: mt.Thing) -> Exact:
        """A spot on it. That is the corner of a triangle, and its name says where."""
        if thing.kind != "spot":
            raise NameLost(f"A mesh has no {thing.kind} to measure.")
        x, y, z = map(float, thing.name.split())
        return Vertex(x, y, z)


def draw_mesh(id: str, made: PartMesh) -> MeshDrawing:
    """All of it is one face to the page, that has no plane, axis or center."""
    mesh = made.mesh
    points, normals, triangles = mesh.smooth
    face = mt.FaceShape(
        name=made.name,
        names=[made.name],
        triangles=len(triangles),
        area=mesh.area,
        beside=[],
    )
    part = mt.PartShape(
        id=id,
        key="",
        volume=mesh.volume if mesh.is_closed else 0,
        middle=mesh.middle,
        points=len(points),
        faces=[face],
        edges=[],
        corners=[],
        mesh=mt.MeshShape(closed=mesh.is_closed, lines=len(mesh.lines)),
    )
    numbers = [
        points.astype(np.float32),
        normals.astype(np.float32),
        triangles.astype(np.uint32),
        mesh.lines.astype(np.float32),
    ]
    data = b"".join(array.tobytes() for array in numbers)
    part.key = sha256(part.model_dump_json().encode() + data).hexdigest()
    return MeshDrawing(part, data, made)


def draw(id: str, solid: NamedSolid) -> Drawing:
    measured = measure(solid)
    shapes = measured.shapes
    size = solid.shape.bounding_box().diagonal
    BRepMesh_IncrementalMesh(
        solid.shape.wrapped, size * FLATNESS, False, SMOOTHNESS, True
    )
    meshes = {face.exact: _mesh(face.exact) for face in measured.faces}
    # An edge takes its points from a face beside it, so that the two always line up.
    lines: dict[object, Floats] = {}
    for face, (points, _, _) in meshes.items():
        for edge in face.edges():
            if edge not in lines:
                where = TopLoc_Location()
                flat = BRep_Tool.Triangulation_s(face.wrapped, where)
                along = BRep_Tool.PolygonOnTriangulation_s(edge.wrapped, flat, where)
                if along:
                    lines[edge] = points[np.asarray(along.Nodes()) - 1]
    nothing = np.zeros((0, 3), np.float32)
    along_edges = [
        _one_line([lines.get(piece, nothing) for piece, _ in found.pieces])
        for found in shapes.edges
    ]

    before = np.cumsum([0, *(len(points) for points, _, _ in meshes.values())])
    triangles = [
        triangles + np.uint32(start)
        for (_, _, triangles), start in zip(meshes.values(), before[:-1], strict=True)
    ]
    part = mt.PartShape(
        id=id,
        key="",
        volume=volume(solid.shape),
        middle=middle(solid.shape),
        points=int(before[-1]),
        faces=[
            mt.FaceShape(
                name=face.name,
                names=face.names,
                triangles=len(mesh[2]),
                area=face.area,
                radius=face.radius,
                plane=_plane(plane) if (plane := face_plane(face.exact)) else None,
                axis=triple(axis.direction)
                if (axis := cylinder_axis(face.exact))
                else None,
                center=triple(center) if (center := face_center(face.exact)) else None,
                beside=found.beside,
            )
            for face, mesh, found in zip(
                measured.faces, meshes.values(), shapes.faces, strict=True
            )
        ],
        edges=[
            mt.EdgeShape(
                name=edge.name,
                points=len(line),
                length=edge.length,
                radius=edge.radius,
                center=edge.center,
                poles=[triple(pole) for pole in poles]
                if not (bow := conic(edge.exact)) and (poles := cubic(edge.exact))
                else None,
                conic=mt.EdgeConic(
                    points=[triple(at) for at in bow.points], rho=bow.rho
                )
                if bow
                else None,
                closed=not edge.ends,
                names=found.points,
                faces=found.faces,
                beside=found.beside,
                pieces=[beside for _, beside in found.pieces]
                if len(found.pieces) > 1
                else None,
            )
            for edge, line, found in zip(
                measured.edges, along_edges, shapes.edges, strict=True
            )
        ],
        corners=[
            mt.CornerShape(
                name=corner.name,
                at=corner.at,
                faces=found.faces,
                beside=found.beside,
                on_seam=found.on_seam or None,
            )
            for corner, found in zip(measured.corners, shapes.corners, strict=True)
        ],
    )
    points = [points for points, _, _ in meshes.values()]
    normals = [normals for _, normals, _ in meshes.values()]
    numbers = [*points, *normals, *triangles, *along_edges]
    data = b"".join(array.tobytes() for array in numbers)
    part.key = sha256(part.model_dump_json().encode() + data).hexdigest()
    # Whoever uses this solid next, such as for a picture, makes a mesh that suits it.
    BRepTools.Clean_s(solid.shape.wrapped)
    return Drawing(part, data, solid.shape, measured, solid)


def draw_sketch(
    id: str, place: SketchPlace, result: SketchResult | None
) -> mt.SketchShape:
    """`result` is None if it couldn't be solved."""
    solved = result.solved if result else None
    return mt.SketchShape(
        id=id,
        plane=_plane(place.plane),
        outline=[
            mt.OutlineEdge(points=edge.points, center=edge.center)
            for edge in place.outline
        ],
        points=solved.points if solved else {},
        radii=solved.radii if solved else {},
        rhos=(solved.rhos if solved else {}) or None,
        areas=_areas(result) if result else None,
        outside={
            name: mt.OutsideShape(
                points=list(fixed.points), radius=fixed.radius, rho=fixed.rho
            )
            for name, fixed in place.outside.items()
        },
    )


def _areas(result: SketchResult) -> list[mt.AreaShape] | None:
    try:
        found = result.areas
    except SketchError:  # The step that uses it says what is wrong.
        return None
    return [
        mt.AreaShape(
            around=area.around,
            size=tidy(area.size),
            outlines=[
                [
                    (tidy(point.real), tidy(point.imag))
                    for run in outline
                    for point in run.points()[:-1]
                ]
                for outline in (area.region.outside, *area.region.holes)
            ],
            is_in_whole=index in found.in_whole,
            problem=area.problem,
        )
        for index, area in enumerate(found.areas)
    ]


def draw_plane(id: str, plane: Plane) -> mt.PlaneShape:
    return mt.PlaneShape(id=id, plane=_plane(plane))


def draw_axis(id: str, axis: Axis) -> mt.AxisShape:
    return mt.AxisShape(id=id, at=(*axis.position,), way=(*axis.direction,))


def draw_point(id: str, at: Vector) -> mt.PointShape:
    return mt.PointShape(id=id, at=(*at,))


def _tidy(along: float | None) -> float | None:
    """So that 0.875 doesn't come out as 0.8749999."""
    return along if along is None else round(along, 6)


def draw_loft(id: str, lines: Iterable[MeetingLine]) -> mt.LoftShape:
    """Which corners meet. The places have the names that a match in the file has."""
    drawn: list[mt.MeetingLine] = []
    for line in lines:
        one, other = (
            mt.MeetingPlace(section=section, item=spot.on, along=_tidy(spot.at))
            for section, spot in zip(line.sections, line.spots, strict=True)
        )
        a, b = line.places
        at = (a.X, a.Y, a.Z), (b.X, b.Y, b.Z)
        pin = line.pin or None
        drawn.append(mt.MeetingLine(places=(one, other), at=at, match=pin))
    return mt.LoftShape(id=id, lines=drawn)


def _plane(plane: Plane) -> mt.SketchPlane:
    at, x, y = plane.origin, plane.x_dir, plane.y_dir
    return mt.SketchPlane(at=(*at,), x=(*x,), y=(*y,))


def _one_line(pieces: list[Floats]) -> Floats:
    """The points of pieces that go on into each other, each of which can go either
    way."""
    line, *others = [piece for piece in pieces if len(piece)] or pieces
    for index, piece in enumerate(others):

        def gap(end: NDArray[np.float32], piece: Floats = piece) -> float:
            return float(np.linalg.norm(piece[[0, -1]] - end, axis=1).min())

        if index == 0 and gap(line[0]) < gap(line[-1]):
            line = line[::-1]
        if np.linalg.norm(piece[-1] - line[-1]) < np.linalg.norm(piece[0] - line[-1]):
            piece = piece[::-1]
        line = np.concatenate([line, piece[1:]])
    return line


def _mesh(face: Face) -> Mesh:
    """Its points, which way the surface faces at each, and its triangles."""
    where = TopLoc_Location()
    mesh = BRep_Tool.Triangulation_s(face.wrapped, where)
    if not mesh:  # Open CASCADE couldn't. The rest of the part can still be drawn.
        nothing = np.zeros((0, 3), np.float32)
        return nothing, nothing, np.zeros((0, 3), np.uint32)
    BRepLib_ToolTriangulatedShape.ComputeNormals_s(face.wrapped, mesh)
    points = np.asarray(mesh.InternalNodes(), dtype=np.float64)
    normals = np.array(mesh.InternalNormals(), dtype=np.float32)
    triangles = np.array(mesh.InternalTriangles(), dtype=np.uint32) - np.uint32(1)
    if not where.IsIdentity():
        move = where.Transformation()
        moved = np.array([[move.Value(r, c) for c in range(1, 5)] for r in range(1, 4)])
        points = points @ moved[:, :3].T + moved[:, 3]
        normals = (normals @ moved[:, :3].T).astype(np.float32)
    if face.wrapped.Orientation() == TopAbs_Orientation.TopAbs_REVERSED:
        normals = -normals
        triangles = triangles[:, ::-1]
    return points.astype(np.float32), normals, triangles
