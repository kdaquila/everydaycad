"""Turns a solid into the triangles and lines that the page draws.

How they are laid out is under `Shapes` in `schema/messages.schema.json`.
"""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from hashlib import sha256

import numpy as np
from build123d import (
    Axis,
    Compound,
    Edge,
    Face,
    GeomType,
    Plane,
    Shape,
    Solid,
    Vector,
    Vertex,
)
from nanocct.BRep import BRep_Tool
from nanocct.BRepMesh import BRepMesh_IncrementalMesh
from nanocct.BRepTools import BRepTools
from nanocct.IMeshTools import IMeshTools_MeshAlgoType, IMeshTools_Parameters
from nanocct.TopLoc import TopLoc_Location
from numpy.typing import NDArray

from everydaycad import message_types as mt
from everydaycad.loft import MeetingLine
from everydaycad.measure import Exact, Measured, measure, middle, tidy, triple, volume
from everydaycad.meshes import PartMesh
from everydaycad.meshing import read_mesh
from everydaycad.naming import NamedSolid
from everydaycad.places import (
    SketchPlace,
    conic,
    cubic,
    cylinder_axis,
    face_center,
    face_plane,
    is_hollow,
)
from everydaycad.quarters import halves, is_ring
from everydaycad.rebuild import SketchResult
from everydaycad.shapes import Found, NameLost
from everydaycad.sides import turned
from everydaycad.solver import SketchError
from everydaycad.thread_pattern import lay_threads
from everydaycad.threads import Mark, threads_on

type Floats = NDArray[np.float32]
type Mesh = tuple[Floats, Floats, NDArray[np.uint32], Floats | None]

FLATNESS = 1 / 2000  # how far a flat piece may be off a curve, for the part's size
# Radians of a curve that one flat piece may cover, along an edge and inside a face.
# Above 0.15 along the edges, the outline of a fillet gets teeth. A finer inside doesn't
# show, and a spring would take many times longer: see `docs/engine-findings.md`.
SMOOTHNESS, SMOOTHNESS_INSIDE = 0.14, 0.5


@dataclass(frozen=True)
class Drawing:
    """A part, ready to send, and its exact shapes for measuring later."""

    part: mt.PartShape
    numbers: bytes
    solid: Solid | Compound
    measured: Measured
    source: NamedSolid
    """What it was drawn from."""
    marks: tuple[Mark, ...] = ()
    """The threads that it was drawn with."""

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
    marks: tuple[Mark, ...] = ()
    """A mesh has no threads."""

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


def _run(found: Found[Edge], places: Mapping[Face, int]) -> mt.EdgeRun | None:
    if not (run := found.run):
        return None
    start, end = (sorted(places[it] for it in at) for at in (run.start, run.end))
    x, y, z = (round(size, 6) for size in run.way)
    return mt.EdgeRun(start=start, end=end, way=(x, y, z))


def _cut_into_triangles(shape: Shape, flatness: float) -> None:
    """The flat faces go first, in a way that is many times faster if they have many
    holes. It can leave a curved face empty, so those are done in the usual way. That
    keeps what is there, and does any flat face that is still missing."""
    how = IMeshTools_Parameters()
    how.Deflection = how.DeflectionInterior = flatness
    how.Angle, how.AngleInterior = SMOOTHNESS, SMOOTHNESS_INSIDE
    how.InParallel = True
    if flat := [face for face in shape.faces() if face.geom_type == GeomType.PLANE]:
        how.MeshAlgo = IMeshTools_MeshAlgoType.IMeshTools_MeshAlgoType_Delabella
        BRepMesh_IncrementalMesh(Compound(flat).wrapped, how)
    how.MeshAlgo = IMeshTools_MeshAlgoType.IMeshTools_MeshAlgoType_DEFAULT
    BRepMesh_IncrementalMesh(shape.wrapped, how)


def draw(id: str, solid: NamedSolid, marks: tuple[Mark, ...] = ()) -> Drawing:
    measured = measure(solid)
    shapes = measured.shapes
    places = {face.shape: place for place, face in enumerate(shapes.faces)}
    box = solid.shape.bounding_box()
    _cut_into_triangles(solid.shape, box.diagonal * FLATNESS)
    meshes = {face.exact: _mesh(face.exact, marks) for face in measured.faces}
    # An edge takes its points from a face beside it, so that the two always line up.
    lines: dict[object, Floats] = {}
    for face, (points, *_) in meshes.items():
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

    before = np.cumsum([0, *(len(points) for points, *_ in meshes.values())])
    triangles = [
        triangles + np.uint32(start)
        for (_, _, triangles, _), start in zip(
            meshes.values(), before[:-1], strict=True
        )
    ]
    part = mt.PartShape(
        id=id,
        key="",
        volume=volume(solid.shape),
        middle=middle(solid.shape, box),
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
                hollow=(axis is not None and is_hollow(face.exact)) or None,
                cone=_cone(face.exact),
                threads=[it.mark.step for it in threads_on(face.exact, marks)] or None,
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
                ring=_ring(edge.exact),
                closed=not edge.ends,
                names=found.points,
                faces=found.faces,
                beside=found.beside,
                pieces=[beside for _, beside in found.pieces]
                if len(found.pieces) > 1
                else None,
                run=_run(found, places),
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
    points, normals, _, patterns = zip(*meshes.values(), strict=True)
    numbers = [*points, *normals, *triangles, *along_edges]
    if any(it is not None for it in patterns):
        part.threaded = True
        numbers += [
            np.zeros((len(at), 2), np.float32) if it is None else it
            for at, it in zip(points, patterns, strict=True)
        ]
    data = b"".join(array.tobytes() for array in numbers)
    part.key = sha256(part.model_dump_json().encode() + data).hexdigest()
    # Whoever uses this solid next, such as for a picture, makes a mesh that suits it.
    BRepTools.Clean_s(solid.shape.wrapped)
    return Drawing(part, data, solid.shape, measured, solid, marks)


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
                points=list(fixed.points),
                radius=fixed.radius,
                rho=fixed.rho,
                endless=fixed.endless or None,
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


def _ring(edge: Edge) -> mt.EdgeRing | None:
    """Exactly, as which way an ellipse is longest can hang on very little."""
    if not is_ring(edge):
        return None
    center, long, short = ((it.X + 0.0, it.Y + 0.0, it.Z + 0.0) for it in halves(edge))
    return mt.EdgeRing(center=center, long=long, short=short)


def _cone(face: Face) -> mt.FaceCone | None:
    thing = turned(face) if face.geom_type == GeomType.CONE else None
    if thing is None:
        return None
    far = thing.halfway(face)
    return mt.FaceCone(
        at=triple(thing.at + thing.axis * far),
        axis=tuple(thing.axis),
        radius=thing.radius + thing.slope * far,
        slope=thing.slope,
    )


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


def _mesh(face: Face, marks: tuple[Mark, ...]) -> Mesh:
    """Its points, which way the surface faces at each, its triangles, and
    where each point is on the pattern of a thread, if it has one."""
    mesh = read_mesh(face)
    if not mesh:  # Open CASCADE couldn't. The rest of the part can still be drawn.
        nothing = np.zeros((0, 3), np.float32)
        return nothing, nothing, np.zeros((0, 3), np.uint32), None
    values = np.hstack((mesh.points, mesh.normals))
    pattern = lay_threads(face, mesh, values, marks) if marks else None
    if pattern:
        values = pattern.values
        values[:, 3:6] /= np.linalg.norm(values[:, 3:6], axis=1, keepdims=True)
    points, normals = np.split(values.astype(np.float32), 2, axis=1)
    return (
        points,
        normals,
        (pattern.triangles if pattern else mesh.triangles).astype(np.uint32),
        pattern.places.astype(np.float32) if pattern else None,
    )
