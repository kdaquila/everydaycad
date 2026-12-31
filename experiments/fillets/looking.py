"""What can be told about an edge before anything is tried."""

from collections.abc import Iterator, Sequence
from dataclasses import asdict, dataclass
from functools import cached_property
from math import cos, inf, pi, radians, sin, sqrt, tan
from typing import Any

import numpy as np
from asking import Shape, corners_of, edges_of, faces_of
from build123d import Edge, Face, GeomType, Vector, Vertex
from nanocct.BRep import BRep_Tool
from nanocct.BRepFilletAPI import BRepFilletAPI_MakeFillet
from nanocct.GeomAPI import GeomAPI_ProjectPointOnSurf
from nanocct.gp import gp_Pnt

type Limit = tuple[float, str]

SMOOTH = 5.7296  # degrees, or 0.1 rad. Below that, Open CASCADE sees no edge.
PLACES = (0.03, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.97)
"""Where to look along an edge."""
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
    length: float
    ball: float
    """The largest ball that touches both faces, all along the edge."""
    ball_by: str
    """What is in its way: another edge that is "sharp", "smooth" or a "seam", the other
    side of the same run ("itself"), the far end of the edge that it ends at ("end"), a
    bend that is tighter than the ball ("bend"), or an edge that isn't on these faces
    ("other"). Open CASCADE often gets past an "end" and a "bend"."""
    bevel: float
    """How far the faces go, from the edge to the next one."""
    bevel_by: str
    has_seam: bool
    """Whether the seam of a round face comes out at this run."""

    def most(self, kind: str) -> float:
        """The largest size that the geometry should allow, in mm."""
        return self.ball if kind == "fillet" else self.bevel

    def limit(self, kind: str) -> str:
        return self.ball_by if kind == "fillet" else self.bevel_by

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

    def nearest(self, place: tuple[float, float, float]) -> Edge:
        """The sharp edge that is closest to it."""
        return min(
            (self.edges[at] for at in self.sharp), key=lambda it: it.distance_to(place)
        )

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

    def beside(self, at: int) -> list[int]:
        """The other sharp edges at the ends of this one."""
        near = {it for corner in self._ends_of[at] for it in self.at_corner[corner]}
        return [it for it in sorted(near - {at}) if self.is_sharp(it)]

    def run(self, at: int) -> Run | None:
        edges, is_closed = self.follow(at)
        if not edges or not all(self.is_sharp(it) for it in edges):
            return None
        angles = [self.angle(it, t) for it in edges for t in (0.1, 0.5, 0.9)]
        middle = self.angle_at[at] or 180.0
        kinds = sorted(self._kind(it) for it in self.around[at])
        (ball, ball_by), (bevel, bevel_by) = self._room(edges)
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
            sum(self.edges[it].length for it in edges),
            ball,
            ball_by,
            bevel,
            bevel_by,
            any(
                len(self.around[at]) == 1 and self.edges[at].length > 1e-6
                for corner in self._corners(edges)
                for at in self.at_corner[corner]
            ),
        )

    def _kind(self, face: int) -> str:
        return KINDS.get(self.faces[face].geom_type, "free")

    def _ends(self, run: list[int], *, is_outer: bool) -> list[End]:
        used: dict[int, int] = {}
        for at in run:
            for corner in self._ends_of[at]:
                used[corner] = used.get(corner, 0) + 1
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

    @cached_property
    def _ends_of(self) -> list[set[int]]:
        found: list[set[int]] = [set() for _ in self.edges]
        for corner, edges in enumerate(self.at_corner):
            for at in edges:
                found[at].add(corner)
        return found

    def _corners(self, run: list[int]) -> set[int]:
        return {corner for at in run for corner in self._ends_of[at]}

    def _room(self, run: list[int]) -> tuple[Limit, Limit]:
        """The most for a fillet and for a chamfer, and what is in the way."""
        ends = self._corners(run)
        ball: Limit = inf, "nothing"
        bevel: Limit = inf, "nothing"
        for at in run:
            edge = self.edges[at]
            for along in PLACES:
                place, way = edge.position_at(along), edge.tangent_at(along)
                sides = self.sides(at, along)
                half = radians(sides[0].into.get_angle(sides[1].into)) / 2
                fars: list[Limit] = []
                for side in sides:
                    bend = _bend(edge, along, side.into)
                    ball = min(ball, (bend * tan(half), "bend"))
                    bevel = min(bevel, (bend, "bend"))
                    ahead = self._ahead(side, place, way, run, ends)
                    fars.append(min(ahead, default=(inf, "nothing")))
                bevel = min(bevel, *fars)
                if all(self._is_flat(side) for side in sides):
                    ball = min(ball, *((far * tan(half), by) for far, by in fars))
                else:
                    ball = min(ball, self._ball(sides, place, half, fars))
        others = self._others(run, ends)
        return min(ball, (others[0], "other")), min(bevel, (others[1], "other"))

    def _others(self, run: list[int], ends: set[int]) -> tuple[float, float]:
        """The sizes at which the fillet or the chamfer reaches an edge that has nothing
        to do with it, such as that of a pocket behind the face."""
        points = [
            it
            for at, it in enumerate(self._points)
            if it is not None and at not in run and not self._ends_of[at] & ends
        ]
        fillet = chamfer = inf
        if not points:
            return fillet, chamfer
        there = np.concatenate(points)
        for at in run:
            edge = self.edges[at]
            count = max(8, min(60, int(edge.length)))
            for number in range(count):
                along = (number + 0.5) / count
                place, way = edge.position_at(along), edge.tangent_at(along)
                sides = self.sides(at, along)
                half = radians(sides[0].into.get_angle(sides[1].into)) / 2
                lean = np.array(tuple((sides[0].into + sides[1].into).normalized()))
                away = there - np.array(tuple(place))
                off = away @ np.array(tuple(way))
                away = away[np.abs(off) <= edge.length / count / 2]
                deep = away @ lean
                far2 = (away**2).sum(axis=1)
                # Well between the two faces. What is on them, `_ahead` finds.
                inside = (deep > 1e-6) & (deep > np.sqrt(far2) * cos(0.97 * half))
                if not inside.any():
                    continue
                deep, far2 = deep[inside], far2[inside]
                flat = 1 / tan(half) ** 2
                under = np.maximum((deep / sin(half)) ** 2 - far2 * flat, 0)
                fillet = min(
                    fillet, float(((deep / sin(half) + np.sqrt(under)) / flat).min())
                )
                chamfer = min(chamfer, float(deep.min()) / cos(half))
        return fillet, chamfer

    def _is_flat(self, side: Side) -> bool:
        return self.faces[side.face].geom_type == GeomType.PLANE

    def _ball(
        self,
        sides: list[Side],
        place: Vector,
        half: float,
        fars: list[Limit],
    ) -> Limit:
        """The ball that touches both faces beside this place, no farther away than
        these. It gets larger until one of them is reached."""
        surfaces = [BRep_Tool.Surface_s(self.faces[it.face].wrapped) for it in sides]
        to_middle = (sides[0].into + sides[1].into).normalized()
        start, lean = np.array(tuple(place)), np.array(tuple(to_middle))

        def touched(size: float) -> list[float] | None:
            """How far away a ball of this size touches each of the two."""
            middle = start + lean * (size / sin(half))
            for _ in range(30):
                found = [
                    GeomAPI_ProjectPointOnSurf(gp_Pnt(*middle), it) for it in surfaces
                ]
                if not all(it.NbPoints() and it.LowerDistance() for it in found):
                    return None
                at = [_numbers(it.NearestPoint()) for it in found]
                off = [size - it.LowerDistance() for it in found]
                if max(map(abs, off)) < 1e-6 * size:
                    for side, it in zip(sides, at, strict=True):
                        out = self.faces[side.face].normal_at(Vector(*it))
                        if (
                            out.dot(Vector(*(middle - it))) * side.out.dot(to_middle)
                            <= 0
                        ):
                            return None  # It touches this one from behind.
                    return [sqrt((it - start) @ (it - start)) for it in at]
                away = [
                    (middle - it) / sqrt((middle - it) @ (middle - it)) for it in at
                ]
                both = away[0] @ away[1]
                if abs(both) > 1 - 1e-9:
                    return None
                one = (off[0] - both * off[1]) / (1 - both**2)
                two = (off[1] - both * off[0]) / (1 - both**2)
                middle = middle + away[0] * one + away[1] * two
            return None

        nearest = min(fars)
        if nearest[0] == inf:
            return nearest
        low, high, by = 0.0, 4 * nearest[0] * tan(half), nearest[1]
        for _ in range(16):
            size = (low + high) / 2
            reach = touched(size)
            over = [
                name
                for far, (most, name) in zip(reach or [], fars, strict=False)
                if far > most
            ]
            if reach and not over:
                low = size
            else:
                high, by = size, over[0] if over else "bend"
        return low, by

    def _ahead(
        self, side: Side, place: Vector, way: Vector, run: list[int], ends: set[int]
    ) -> Iterator[Limit]:
        """Where the face ends, straight ahead of this place on the edge."""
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
                    yield float(deep[near].min()) / 2, "itself"
                continue
            by = (
                "seam"
                if len(self.around[edge]) == 1
                else "sharp"
                if self.is_sharp(edge)
                else "smooth"
            )
            own = self._ends_of[edge]
            seams = [it for corner in own - ends for it in self.at_corner[corner]]
            if any(len(self.around[it]) == 1 for it in seams):
                by = "seam"
            if not own & ends:
                if near.any():
                    yield float(deep[near].min()), by
            elif len(own) == 2 and ahead.any() and by == "sharp":
                # It ends the fillet, and isn't in its way. But the fillet can't go on
                # past the far end of it.
                yield float(deep[ahead].max()), "end"

    @cached_property
    def _points(self) -> list[Any]:
        steps = [at / 200 for at in range(201)]
        return [
            np.array([tuple(edge.position_at(t)) for t in steps])
            if edge.length > 1e-6
            else None
            for edge in self.edges
        ]

    @cached_property
    def _borders(self) -> list[list[tuple[int, Any]]]:
        """Points along each edge around each face."""
        found: list[list[tuple[int, Any]]] = [[] for _ in self.faces]
        for edge, faces in enumerate(self.around):
            for face in faces:
                found[face].append((edge, self._points[edge]))
        return found


def _numbers(point: gp_Pnt) -> Any:
    return np.array((point.X(), point.Y(), point.Z()))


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
