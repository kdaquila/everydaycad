"""What can be told about an edge before anything is tried."""

from collections.abc import Sequence
from dataclasses import asdict, dataclass
from functools import cached_property
from math import inf, pi, radians, sin, tan
from typing import Any

import numpy as np
from asking import Shape, corners_of, edges_of, faces_of
from build123d import Edge, Face, GeomType, Vector, Vertex
from nanocct.BRepFilletAPI import BRepFilletAPI_MakeFillet

SMOOTH = (
    0.6  # degrees. Open CASCADE takes less than that as running on into each other.
)
KINDS = {
    GeomType.PLANE: "flat",
    GeomType.CYLINDER: "cylinder",
    GeomType.CONE: "cone",
    GeomType.SPHERE: "ball",
    GeomType.TORUS: "ring",
}


@dataclass(frozen=True)
class Side:
    """One face beside an edge, at a place on that edge."""

    face: int
    out: Vector
    """The way out of the solid."""
    into: Vector
    """Along the face, away from the edge."""


@dataclass
class End:
    """The corner where a run of edges ends."""

    sharp: int
    """How many edges meet there, without those between faces that run on smoothly."""
    smooth: int
    others: str
    """Whether the other edges there go the same way: "same", "mixed" or "other"."""
    face: str
    """The face across the end, if there is only one."""


@dataclass
class Run:
    """An edge, with all that it runs on into. That is what gets rounded together."""

    edges: list[int]
    is_closed: bool
    is_outer: bool
    beside: str
    """Such as "cylinder+flat"."""
    angle: float
    """Between the two faces, inside the solid, in degrees."""
    angles: tuple[float, float]
    line: str
    ends: list[End]
    room: float
    """How far the faces go, from the edge to the next one, in mm."""
    bend: float
    """How tightly the edge is bent towards one of its faces, in mm."""
    length: float

    def most(self, kind: str) -> float:
        """The largest size that the geometry should allow."""
        far = min(self.room, self.bend)
        return far * (tan(radians(self.angle) / 2) if kind == "fillet" else 1)

    def takes(self, kind: str, size: float) -> float:
        """About how much volume goes away, or comes in if it isn't an outer edge."""
        half = radians(self.angle) / 2
        if kind == "fillet":
            section = size**2 * (1 / tan(half) - (pi / 2 - half))
        else:
            section = size**2 * sin(2 * half) / 2
        return section * self.length * (1 if self.is_outer else -1)

    def told(self) -> dict[str, Any]:
        return {**asdict(self), "edges": len(self.edges)}


class Look:
    def __init__(self, shape: Shape) -> None:
        self.shape = shape
        self.edges = edges_of(shape)
        self.faces = faces_of(shape)
        self.corners = corners_of(shape)

    @cached_property
    def around(self) -> list[list[int]]:
        """The faces beside each edge. A seam has one."""
        found: list[list[int]] = [[] for _ in self.edges]
        for at, face in enumerate(self.faces):
            for edge in edges_of(face):  # type: ignore[arg-type]
                found[self.place(edge)].append(at)
        return found

    @cached_property
    def at_corner(self) -> list[list[int]]:
        found: list[list[int]] = [[] for _ in self.corners]
        for at, edge in enumerate(self.edges):
            for vertex in corners_of(edge):  # type: ignore[arg-type]
                found[self._corner(vertex)].append(at)
        return found

    def place(self, edge: Edge) -> int:
        return next(at for at, it in enumerate(self.edges) if it.is_same(edge))

    def _corner(self, vertex: Vertex) -> int:
        return next(at for at, it in enumerate(self.corners) if it.is_same(vertex))

    def sides(self, at: int, along: float = 0.5) -> list[Side]:
        edge = self.edges[at]
        place, way = edge.position_at(along), edge.tangent_at(along)
        small = min(0.01, edge.length / 100)
        found = []
        for number in self.around[at]:
            face = self.faces[number]
            out = face.normal_at(place)
            into = out.cross(way).normalized()
            if _far(face, place + into * small) > _far(face, place - into * small):
                into = -into
            found.append(Side(number, out, into))
        return found

    def angle(self, at: int, along: float = 0.5) -> float:
        """Inside the solid: below 180 for an outer edge."""
        one, two = self.sides(at, along)
        between = one.into.get_angle(two.into)
        return between if one.out.dot(two.into) < 0 else 360 - between

    @cached_property
    def angle_at(self) -> list[float | None]:
        return [
            None if len(faces) != 2 or edge.length < 1e-6 else round(self.angle(at), 3)
            for at, (edge, faces) in enumerate(
                zip(self.edges, self.around, strict=True)
            )
        ]

    def is_sharp(self, at: int) -> bool:
        angle = self.angle_at[at]
        return angle is not None and abs(angle - 180) > SMOOTH

    @cached_property
    def sharp(self) -> list[int]:
        return [at for at in range(len(self.edges)) if self.is_sharp(at)]

    def follow(self, at: int) -> tuple[list[int], bool]:
        """All edges that get rounded with this one, as Open CASCADE sees it."""
        work = BRepFilletAPI_MakeFillet(self.shape.wrapped)
        work.Add(1.0, self.edges[at].wrapped)
        if not work.NbContours():
            return [], False
        found = [self.place(Edge(work.Edge(1, n + 1))) for n in range(work.NbEdges(1))]
        return found, work.Closed(1)

    def run(self, at: int) -> Run | None:
        edges, is_closed = self.follow(at)
        if not edges or not all(self.is_sharp(it) for it in edges):
            return None
        angles = [self.angle(it, t) for it in edges for t in (0.1, 0.5, 0.9)]
        middle = self.angle_at[at] or 180.0
        kinds = sorted(self._kind(it) for it in self.around[at])
        room, bend = self._room(edges)
        inside = middle if middle < 180 else 360 - middle
        return Run(
            edges,
            is_closed,
            middle < 180,
            "+".join(kinds),
            inside,
            (min(angles), max(angles)),
            self.edges[at].geom_type.name.lower(),
            [] if is_closed else self._ends(edges, is_outer=middle < 180),
            room,
            bend,
            sum(self.edges[it].length for it in edges),
        )

    def _kind(self, face: int) -> str:
        return KINDS.get(self.faces[face].geom_type, "free")

    def _ends(self, run: list[int], *, is_outer: bool) -> list[End]:
        used: dict[int, int] = {}
        for at in run:
            for vertex in corners_of(self.edges[at]):  # type: ignore[arg-type]
                used[self._corner(vertex)] = used.get(self._corner(vertex), 0) + 1
        found = []
        for corner, count in used.items():
            if count > 1:
                continue
            here = set(self.at_corner[corner])
            others = [at for at in here - {*run} if self.is_sharp(at)]
            same = [(self.angle_at[at] or 0) < 180 for at in others]
            ways = {it == is_outer for it in same}
            word = "same" if ways == {True} else "other" if ways == {False} else "mixed"
            beside = {face for at in run for face in self.around[at]}
            across = {face for at in here for face in self.around[at]} - beside
            smooth = [
                at
                for at in here - {*run}
                if len(self.around[at]) == 2 and not self.is_sharp(at)
            ]
            face = self._kind(next(iter(across))) if len(across) == 1 else "several"
            found.append(End(len(others) + 1, len(smooth), word, face))
        return found

    def _room(self, run: list[int]) -> tuple[float, float]:
        """How far a fillet can go on both faces, and how tightly the edge is bent."""
        ends = {
            self._corner(vertex)
            for at in run
            for vertex in corners_of(self.edges[at])  # type: ignore[arg-type]
        }
        room = bend = inf
        for at in run:
            edge = self.edges[at]
            for along in (0.03, 0.15, 0.3, 0.5, 0.7, 0.85, 0.97):
                place, way = edge.position_at(along), edge.tangent_at(along)
                for side in self.sides(at, along):
                    room = min(room, self._width(side, place, way, run, ends))
                    bend = min(bend, _bend(edge, along, side.into))
        return room, bend

    def _width(
        self, side: Side, place: Vector, way: Vector, run: list[int], ends: set[int]
    ) -> float:
        width = inf
        p, t, d = (np.array(tuple(it)) for it in (place, way, side.into))
        for edge, points in self._borders[side.face]:
            if points is None:
                continue
            away = points - p
            along = away @ t
            apart = np.linalg.norm(points[1] - points[0])
            deep = np.sqrt(np.maximum((away**2).sum(axis=1) - along**2, 0))
            ahead = away @ d > 1e-6
            near = ahead & (np.abs(along) <= apart)
            if edge in run:
                near &= deep > 1e-3 + 3 * np.abs(along)
                if near.any():
                    width = min(width, deep[near].min() / 2)
                continue
            own = {self._corner(it) for it in corners_of(self.edges[edge])}  # type: ignore[arg-type]
            if own & ends:
                # It ends the fillet, and isn't in its way. But the fillet can't go on
                # past the far end of it.
                if len(own) == 2 and len(self.around[edge]) == 2 and ahead.any():
                    if not self.is_sharp(edge):
                        continue
                    width = min(width, deep[ahead].max())
            elif near.any():
                width = min(width, deep[near].min())
        return width

    @cached_property
    def _borders(self) -> list[list[tuple[int, Any]]]:
        """Points along each edge around each face."""
        steps = [at / 200 for at in range(201)]
        points = [
            np.array([tuple(edge.position_at(t)) for t in steps])
            if edge.length > 1e-6
            else None
            for edge in self.edges
        ]
        return [
            [(self.place(edge), points[self.place(edge)]) for edge in edges_of(face)]  # type: ignore[arg-type]
            for face in self.faces
        ]


def _far(face: Face, place: Vector) -> float:
    return face.distance_to(Vertex(*place))


def _bend(edge: Edge, along: float, into: Vector) -> float:
    """The radius of the edge, as seen on the face, if it bends towards that."""
    if edge.geom_type == GeomType.LINE:
        return inf
    step = 0.01
    a, b, c = (edge.position_at(along + it) for it in (-step, 0, step))
    second = (a - b) + (c - b)
    speed = (c - a).length / 2
    bent = second.dot(into) / speed**2
    return 1 / bent if bent > 1e-6 else inf


def picked_apart(look: Look, picks: Sequence[int]) -> list[Run]:
    """The runs that these edges are in, each once."""
    runs: list[Run] = []
    for at in picks:
        if any(at in run.edges for run in runs):
            continue
        run = look.run(at)
        if run:
            runs.append(run)
    return runs
