"""Finds the areas that a sketch's outlines close off, and makes a face for each.

An outline is a circle, or lines that meet end to end. Outlines may sit inside each
other, but can't touch or cross yet.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np
from build123d import Edge, Face, Plane, Vector, Vertex, Wire
from nanocct.BRepBuilderAPI import BRepBuilderAPI_MakeEdge
from numpy.typing import NDArray

from everydaycad.format_types import Circle, Line, Sketch
from everydaycad.solver import CLOSE_ENOUGH, SketchError, SolvedSketch


@dataclass(frozen=True)
class SketchArea:
    around: list[str]
    """The shapes around its outside, written the way the file format names an area."""
    face: Face
    edges: dict[str, Edge]
    """Which line or circle each edge of the face is, holes included."""
    points: dict[str, tuple[str, str]]
    """Which two lines meet at a point."""
    depth: int
    """How many outlines it is inside of, besides its own."""


@dataclass(frozen=True)
class _Outline:
    around: list[str]
    wire: Wire


def find_areas(sketch: Sketch, solved: SolvedSketch, plane: Plane) -> list[SketchArea]:
    """Every area of a sketch: the inside of an outline, less the outlines in it."""
    vertices = _vertices(sketch, solved, plane)
    edges: dict[str, Edge] = {}
    lines: dict[str, Line] = {}
    for shape in sketch.shapes:
        if shape.construction:
            continue
        if isinstance(shape, Circle):
            center = _in_space(plane, solved.points[shape.center])
            around = Plane(center, plane.x_dir, plane.z_dir)
            edges[shape.id] = Edge.make_circle(solved.radii[shape.id], around)
        elif isinstance(shape, Line):
            start, end = vertices[shape.start], vertices[shape.end]
            if start is end:
                raise SketchError(f"Line {shape.id} has no length.")
            # Sharing the corner points keeps each edge the same object in the face,
            # which is how a side gets the name of its line.
            made = BRepBuilderAPI_MakeEdge(start.wrapped, end.wrapped)
            edges[shape.id] = Edge(made.Edge())
            lines[shape.id] = shape
    _refuse_crossings(edges, lines, vertices)

    circles = [[id] for id in edges if id not in lines]
    outlines = [
        _Outline(around, Wire([edges[_plain(id)] for id in around]))
        for around in [*circles, *_loops(lines, vertices, solved)]
    ]
    order = list(edges)
    outlines.sort(key=lambda outline: order.index(_plain(outline.around[0])))

    # Nothing crosses, so one point of an outline says where all of it is.
    near = _near([outline.wire for outline in outlines])
    filled = [Face(outline.wire) for outline in outlines]
    around_it = [
        {
            outer
            for outer in range(len(outlines))
            if outer != inner
            and near[outer, inner]
            and filled[outer].is_inside(outline.wire.position_at(0))
        }
        for inner, outline in enumerate(outlines)
    ]
    points = _meeting_points(lines, vertices)
    areas: list[SketchArea] = []
    for index, outline in enumerate(outlines):
        depth = len(around_it[index])
        holes = [
            other
            for other, outside in zip(outlines, around_it, strict=True)
            if index in outside and len(outside) == depth + 1
        ]
        face = Face(outline.wire, [hole.wire for hole in holes])
        ids = [_plain(id) for one in (outline, *holes) for id in one.around]
        used = {id: edges[id] for id in ids}
        ends = {p: pair for p, pair in points.items() if pair[0] in used}
        areas.append(SketchArea(outline.around, face, used, ends, depth))
    return areas


def _meeting_points(
    lines: dict[str, Line], vertices: dict[str, Vertex]
) -> dict[str, tuple[str, str]]:
    """The two lines at each corner. Of points held together, the first one counts."""
    names: dict[Vertex, str] = {}
    for point, vertex in vertices.items():
        names.setdefault(vertex, point)
    meeting: dict[str, list[str]] = {}
    for line in lines.values():
        for end in (line.start, line.end):
            meeting.setdefault(names[vertices[end]], []).append(line.id)
    return {point: (ids[0], ids[1]) for point, ids in meeting.items()}


def _in_space(plane: Plane, at: tuple[float, float]) -> Vector:
    return plane.origin + plane.x_dir * at[0] + plane.y_dir * at[1]


def _near(shapes: Sequence[Edge | Wire]) -> NDArray[np.bool_]:
    """Whether the boxes around two shapes touch, for every two. Far quicker than an
    exact test, and that is then only needed for these."""
    boxes = [shape.bounding_box() for shape in shapes]
    low = np.array([tuple(box.min) for box in boxes]).reshape(-1, 3)
    high = np.array([tuple(box.max) for box in boxes]).reshape(-1, 3) + CLOSE_ENOUGH
    below = (low[:, None] <= high[None]).all(axis=2)
    return below & below.T


def _plain(id: str) -> str:
    return id.removeprefix("-")


def _loops(
    lines: dict[str, Line], vertices: dict[str, Vertex], solved: SolvedSketch
) -> list[list[str]]:
    """Follow lines from end to end, keeping the inside on the left."""
    meeting: dict[Vertex, list[Line]] = {}
    for line in lines.values():
        for point in (line.start, line.end):
            meeting.setdefault(vertices[point], []).append(line)
    for line in lines.values():
        for point in (line.start, line.end):
            count = len(meeting[vertices[point]])
            if count == 1:
                message = f"Point {point} is a loose end. Close the outline there."
                raise SketchError(message)
            if count > 2:
                message = f"{count} lines meet at {point}, and that can't be built yet."
                raise SketchError(message)

    loops: list[list[str]] = []
    left = dict(lines)
    while left:
        line = next(iter(left.values()))
        point = line.start
        loop: list[str] = []
        area = 0.0
        while line.id in left:
            del left[line.id]
            forward = vertices[line.start] == vertices[point]
            loop.append(line.id if forward else f"-{line.id}")
            end = line.end if forward else line.start
            (ax, ay), (bx, by) = solved.points[point], solved.points[end]
            area += (ax * by - bx * ay) / 2
            point = end
            a, b = meeting[vertices[point]]
            line = b if a is line else a
        if abs(area) < CLOSE_ENOUGH**2:
            raise SketchError(f"The outline {', '.join(loop)} has nothing inside it.")
        if area < 0:
            turned = [_plain(id) if id[0] == "-" else f"-{id}" for id in loop]
            loop = [turned[0], *reversed(turned[1:])]
        loops.append(loop)
    return loops


def _vertices(sketch: Sketch, solved: SolvedSketch, plane: Plane) -> dict[str, Vertex]:
    """One vertex per place, so points held together by a constraint share one."""
    places: list[tuple[tuple[float, float], Vertex]] = []
    vertices: dict[str, Vertex] = {}
    for point in sketch.points:
        at = solved.points[point.id]
        for place, vertex in places:
            if math.dist(at, place) < CLOSE_ENOUGH:
                vertices[point.id] = vertex
                break
        else:
            vertices[point.id] = Vertex(_in_space(plane, at))
            places.append((at, vertices[point.id]))
    return vertices


def _refuse_crossings(
    edges: dict[str, Edge], lines: dict[str, Line], vertices: dict[str, Vertex]
) -> None:
    ends = {
        id: {vertices[line.start], vertices[line.end]} for id, line in lines.items()
    }
    ids = list(edges)
    for one, other in np.argwhere(np.triu(_near(list(edges.values())), 1)):
        a, b = ids[one], ids[other]
        joined = ends.get(a, set()) & ends.get(b, set())
        if not joined and edges[a].distance_to(edges[b]) < CLOSE_ENOUGH:
            message = f"{a} and {b} touch or cross, and that can't be built yet."
            raise SketchError(message)
