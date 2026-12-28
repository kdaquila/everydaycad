"""Pushes an area of a sketch into a solid that gets wider or narrower on the way.

It is made of sections, one on top of the other. In each, the outline moves out or in
at an even rate, or stays as it is, or all of it gets bigger or smaller around one
place. Every face is made here, on the exact plane, cylinder or cone that it lies on, so
what made it is always known. Only the sides of curves that move out or in are splines,
which stay within `FINE` of the exact shape. Scaled ones are exact too.

Heights are along the way the sketch faces, whichever way the extrude goes.
"""

import cmath
import math
from abc import ABC, abstractmethod
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from itertools import pairwise
from typing import override

from build123d import Edge, Face, Plane, Solid, Vector
from nanocct import TopoDS
from nanocct.BRep import BRep_Builder
from nanocct.Geom import (
    Geom_BSplineCurve,
    Geom_BSplineSurface,
    Geom_Circle,
    Geom_ConicalSurface,
    Geom_Curve,
    Geom_CylindricalSurface,
    Geom_Line,
    Geom_Plane,
    Geom_Surface,
)
from nanocct.Geom2d import Geom2d_BSplineCurve, Geom2d_Curve, Geom2d_Line
from nanocct.Geom2dAPI import Geom2dAPI_Interpolate
from nanocct.GeomAPI import GeomAPI_Interpolate
from nanocct.gp import (
    gp_Ax3,
    gp_Circ,
    gp_Dir,
    gp_Dir2d,
    gp_Pnt,
    gp_Pnt2d,
    gp_Vec,
)
from nanocct.NCollection import (
    NCollection_Array1,
    NCollection_Array2,
    NCollection_HArray1,
)
from nanocct.TopAbs import TopAbs_Orientation
from nanocct.TopLoc import TopLoc_Location

from everydaycad.areas import Outline, Run, SketchAreas
from everydaycad.flat import Bent, Bow, Flat, Round, Straight, dot
from everydaycad.format import LEDGE, TIP, tagged
from everydaycad.moved import Corner, MovingLoop, Plan, Stretch
from everydaycad.naming import NamedSolid

EXACT = 1e-7  # mm, what Open CASCADE takes to be the same place
FINE = 1e-6  # mm, how far splines can be off
SAME = 1e-5  # mm. An outline that moves less than this stays where it is.
MOST = 1024  # pieces of one spline
EVEN = 128  # pieces of one spline. With more, only the hard places get more.

FORWARD = TopAbs_Orientation.TopAbs_FORWARD
REVERSED = TopAbs_Orientation.TopAbs_REVERSED


@dataclass(frozen=True)
class Section:
    """From one height to the next, and how far out the outline is at each."""

    low: float
    high: float
    out_low: float
    out_high: float
    tag: str = ""
    """What tells its faces from those of the others: `l1(w1)` for the tag w1."""
    ledge: str = ""
    """The tag of the flat ring at its high end, if the next one starts elsewhere."""
    size_low: float = 1
    """How big the outline is at each, for what is drawn. A section that changes this
    isn't moved out or in."""
    size_high: float = 1

    @property
    def is_scaled(self) -> bool:
        return self.size_low != 1 or self.size_high != 1

    @property
    def is_straight(self) -> bool:
        return self.out_low == self.out_high

    @property
    def length(self) -> float:
        """Along the side, which is the same all the way round."""
        return math.hypot(self.high - self.low, self.out_high - self.out_low)


@dataclass(frozen=True)
class Scaling:
    """What the scaled sections are made of."""

    outlines: Sequence[Outline]
    about: complex
    """The place that stays where it is."""


def build(
    step: str,
    areas: SketchAreas,
    plan: Plan | None,
    plane: Plane,
    sections: Sequence[Section],
    called: Mapping[str, str],
    scaling: Scaling | None = None,
) -> NamedSolid:
    """`sections` go up from the lowest. The outline has to fit at each of them. It
    needs a `plan` if any of them isn't scaled, and `scaling` if any is."""
    return _Builder(step, areas, plan, plane, sections, called, scaling).build()


type _Way = list[tuple[TopoDS.TopoDS_Edge, bool]]
"""Edges in a row, and whether each is gone along the way it points."""


class _Builder:
    def __init__(
        self,
        step: str,
        areas: SketchAreas,
        plan: Plan | None,
        plane: Plane,
        sections: Sequence[Section],
        called: Mapping[str, str],
        scaling: Scaling | None,
    ) -> None:
        self._step = step
        self._areas = areas
        self._plane = plane
        self._sections = sections
        self._called = called
        self._plan = plan
        self._scaling = scaling
        self._builder = BRep_Builder()
        self._faces: list[tuple[TopoDS.TopoDS_Face, list[str]]] = []
        self._rising: list[tuple[TopoDS.TopoDS_Edge, list[str]]] = []

    def build(self) -> NamedSolid:
        step, sections = self._step, self._sections
        scaled: list[_ScaledLoop] = []
        drawn: list[_Drawn] = []
        if self._scaling:
            outlines, about = self._scaling.outlines, self._scaling.about
            # What moves out has splines of its own there.
            drawn = [_Drawn(2 * FINE if self._plan else 0) for _ in outlines]
            scaled = [
                _ScaledLoop(self._plane, outline, about, shared)
                for outline, shared in zip(outlines, drawn, strict=True)
            ]
        moved = self._moved(self._plan, drawn) if self._plan else None

        def toward(*ends: tuple[float, float]) -> Sequence[_Loop]:
            """What to make this from, by how far out it is and how big."""
            if moved is None or any(size != 1 for _, size in ends):
                return scaled
            return moved(*(out for out, _ in ends))

        def around(height: float, out: float, size: float) -> list[_Way]:
            return [loop.around(height, out, size) for loop in toward((out, size))]

        first, last = sections[0], sections[-1]
        bottom = around(first.low, first.out_low, first.size_low)
        self._flat(first.low, bottom, f"{step}/bottom", faces_up=False)
        for section in sections:
            low = section.out_low, section.size_low
            high = section.out_high, section.size_high
            for loop in toward(low, high):
                self._sides(loop, section)
        for section, after in pairwise(sections):
            if section.out_high == after.out_low:
                continue
            name = f"{step}/{tagged(LEDGE, section.ledge)}"
            faces_up = section.out_high > after.out_low
            outs = sorted((section.out_high, after.out_low))
            for inner, outer in zip(
                *(around(section.high, out, 1) for out in outs), strict=True
            ):
                ring = [outer, _turned_round(inner)]
                self._flat(section.high, ring, name, faces_up=faces_up)
        top = around(last.high, last.out_high, last.size_high)
        self._flat(last.high, top, f"{step}/top", faces_up=True)

        shell, whole = TopoDS.TopoDS_Shell(), TopoDS.TopoDS_Solid()
        self._builder.MakeShell(shell)
        for face, _ in self._faces:
            self._builder.Add(shell, face)
        shell.Closed(True)
        self._builder.MakeSolid(whole)
        self._builder.Add(whole, shell)
        solid = Solid(whole)
        faces = {Face(face): names for face, names in self._faces}
        return NamedSolid(
            solid,
            {face: faces[face] for face in solid.faces()},
            (step,),
            {Edge(edge): names for edge, names in self._rising},
        )

    def _moved(
        self, plan: Plan, drawn: "list[_Drawn]"
    ) -> Callable[..., "Sequence[_Loop]"]:
        """The outlines that move out or in, by how far out they are."""
        outs = sorted(
            {out for it in self._sections for out in (it.out_low, it.out_high)}
        )
        shared = 0 if plan.goes_through else 2 * FINE
        drawn = drawn or [_Drawn(shared) for _ in plan.wider]

        def made(loops: Sequence[MovingLoop], outs: Sequence[float]) -> list[_Loop]:
            return [
                _MovedLoop(self._plane, *it, outs)
                for it in zip(loops, drawn, strict=True)
            ]

        as_drawn = made(plan.drawn, outs if plan.goes_through else [0])
        wider = narrower = as_drawn
        if not plan.goes_through:
            wider = made(plan.wider, [it for it in outs if it > 0] + [0])
            narrower = made(plan.narrower, [it for it in outs if it < 0] + [0])

        def toward(*outs: float) -> list[_Loop]:
            if not any(outs):
                return as_drawn
            return narrower if min(outs) < 0 else wider

        return toward

    def _flat(
        self, height: float, ways: list[_Way], name: str, *, faces_up: bool
    ) -> None:
        plane = self._plane
        surface = Geom_Plane(_axes(plane, 0, height))
        self._face(surface, ways, [name], is_forward=faces_up)

    def _face(
        self,
        surface: Geom_Surface,
        ways: Iterable[_Way],
        names: list[str],
        *,
        is_forward: bool,
    ) -> None:
        face = TopoDS.TopoDS_Face()
        self._builder.MakeFace(face, surface, EXACT)
        for way in ways:
            wire = TopoDS.TopoDS_Wire()
            self._builder.MakeWire(wire)
            for edge, along in way:
                self._builder.Add(wire, edge.Oriented(FORWARD if along else REVERSED))
            wire.Closed(True)
            self._builder.Add(face, wire)
        if not is_forward:
            face = TopoDS.Face(face.Oriented(REVERSED))
        self._faces.append((face, names))

    def _sides(self, loop: "_Loop", section: Section) -> None:
        low = loop.level(section.low, section.out_low, section.size_low)
        high = loop.level(section.high, section.out_high, section.size_high)
        rising = loop.rising(section)
        for index, stretch in enumerate(loop.stretches):
            run = stretch.run
            surface = loop.surface(index, section)
            start, end = rising[index], rising[(index + 1) % len(rising)]
            if run.is_backward:
                start, end = end, start
            for edge, is_high in ((low[index], False), (high[index], True)):
                if edge:
                    there = loop.across(index, section, is_high=is_high)
                    self._lay(edge, surface, there)
            sides = [
                loop.on(it, index, at, section) for at, it in enumerate((start, end))
            ]
            if start.edge.IsSame(end.edge):  # a circle, that closes on itself
                self._lay(start.edge, surface, sides[1], sides[0])
            else:
                self._lay(start.edge, surface, sides[0])
                self._lay(end.edge, surface, sides[1])
            names = [f"{self._step}/{tagged(id, section.tag)}" for id in run.ids]
            if stretch.is_extra:
                names = [
                    f"{self._step}/{tagged(TIP, tagged(id, section.tag))}"
                    for id in run.ids
                ]
            elif not section.tag:
                for at, id in [*enumerate(run.ids)][::-1]:
                    if id in self._called:
                        names.insert(at + 1, f"{self._step}/{self._called[id]}")
            way = [
                (edge, along)
                for edge, along in (
                    (low[index], True),
                    (end.edge, True),
                    (high[index], False),
                    (start.edge, False),
                )
                if edge
            ]
            self._face(surface, [way], names, is_forward=not run.is_backward)

        for corner, made in zip(loop.corners, rising, strict=False):
            if not corner.is_drawn:
                continue
            sides = {*corner.before.run.ids, *corner.after.run.ids}
            for point, ending in self._areas.names.get(corner.after.run.start, ()):
                if ending & sides:
                    name = f"{self._step}/{tagged(point, section.tag)}"
                    self._rising.append((made.edge, [name]))
                    break

    def _lay(
        self,
        edge: TopoDS.TopoDS_Edge,
        surface: Geom_Surface,
        curve: Geom2d_Curve,
        other: Geom2d_Curve | None = None,
    ) -> None:
        """Say where an edge is on a round surface. On a flat one that isn't needed."""
        if isinstance(surface, Geom_Plane):
            return
        here = TopLoc_Location()
        if other:
            self._builder.UpdateEdge(edge, curve, other, surface, here, EXACT)
        else:
            self._builder.UpdateEdge(edge, curve, surface, here, EXACT)


@dataclass(frozen=True)
class _Rise:
    """The edge that goes up at a corner, or where a circle closes."""

    edge: TopoDS.TopoDS_Edge
    beside: tuple[Geom2d_Curve, Geom2d_Curve] | None = None
    """Where a bent one is on the surface of the stretch before it, and on that of the
    one after it. The others go straight up both."""


class _Drawn:
    """What an outline has where it is as it is drawn. What gets wider there and what
    gets narrower have these in common."""

    def __init__(self, loose: float) -> None:
        self.loose = loose
        """How far off an edge here can be, as the faces beside it can be splines of
        their own."""
        self.corners: dict[tuple[float, int], TopoDS.TopoDS_Vertex] = {}
        self.edges: dict[tuple[float, int], TopoDS.TopoDS_Edge] = {}


class _Loop(ABC):
    """All the edges that are made from one outline.

    `out` is how far the outline is moved out, and `size` how big it is. Only one of
    them is ever used by each kind.
    """

    def __init__(
        self,
        plane: Plane,
        stretches: Sequence[Stretch],
        corners: Sequence[Corner],
        drawn: _Drawn,
    ) -> None:
        self.stretches = stretches
        self.corners = corners
        self._drawn = drawn
        self._plane = plane
        self._builder = BRep_Builder()

    @abstractmethod
    def level(
        self, height: float, out: float, size: float
    ) -> list[TopoDS.TopoDS_Edge | None]:
        """The outline at one height, each edge going the way its shape does. None for
        the straight bits that have no length there."""

    @abstractmethod
    def rising(self, section: Section) -> list[_Rise]:
        """The edge at the start of each stretch, going up."""

    @abstractmethod
    def surface(self, index: int, section: Section) -> Geom_Surface:
        """What the side of a stretch lies on. Its first direction goes along the shape,
        and its second one up."""

    @abstractmethod
    def across(self, index: int, section: Section, *, is_high: bool) -> Geom2d_Curve:
        """Where the outline at one end of a section is on that surface."""

    @abstractmethod
    def on(self, rise: _Rise, index: int, side: int, section: Section) -> Geom2d_Curve:
        """Where a rising edge is on the surface of the stretch whose shape starts (0)
        or ends (1) there."""

    def around(self, height: float, out: float, size: float) -> _Way:
        edges = self.level(height, out, size)
        return [
            (edge, not stretch.run.is_backward)
            for edge, stretch in zip(edges, self.stretches, strict=True)
            if edge
        ]

    def place(self, at: complex, height: float) -> Vector:
        plane = self._plane
        place = plane.origin + plane.x_dir * at.real + plane.y_dir * at.imag
        return place + plane.z_dir * height

    def _edge(
        self,
        curve: Geom_Curve,
        start: TopoDS.TopoDS_Vertex,
        end: TopoDS.TopoDS_Vertex,
        first: float,
        last: float,
        loose: float = EXACT,
    ) -> TopoDS.TopoDS_Edge:
        edge = TopoDS.TopoDS_Edge()
        self._builder.MakeEdge(edge, curve, loose)
        self._builder.Add(edge, start.Oriented(FORWARD))
        self._builder.Add(edge, end.Oriented(REVERSED))
        self._builder.Range(edge, first, last)
        return edge


class _MovedLoop(_Loop):
    """One that moves out or in."""

    def __init__(
        self, plane: Plane, moving: MovingLoop, drawn: _Drawn, outs: Sequence[float]
    ) -> None:
        super().__init__(plane, moving.stretches, moving.corners, drawn)
        self.moving = moving
        self._corners: dict[tuple[float, float], list[TopoDS.TopoDS_Vertex]] = {}
        self._levels: dict[tuple[float, float], list[TopoDS.TopoDS_Edge | None]] = {}
        self._splines: dict[tuple[int, float], Geom_BSplineCurve] = {}
        self._knots = {
            index: self._spread(index, outs)
            for index, stretch in enumerate(moving.stretches)
            if isinstance(stretch.run.shape, Bent | Bow)
        }

    def along(self, index: int, t: float) -> float:
        """The same place on an edge or surface that Open CASCADE has."""
        match shape := self.moving.stretches[index].run.shape:
            case Straight():
                return abs(shape.end - shape.start) * t
            case Round():
                return shape.angle + shape.turn * t
            case Bent() | Bow():
                return t

    @override
    def level(
        self, height: float, out: float, size: float = 1
    ) -> list[TopoDS.TopoDS_Edge | None]:
        key = height, out
        if key not in self._levels:
            corners = self._corners_at(height, out)
            count = len(self.moving.stretches)
            edges: list[TopoDS.TopoDS_Edge | None] = []
            for index, stretch in enumerate(self.moving.stretches):
                if stretch.is_extra and not out:
                    edges.append(None)
                    continue
                shared = height, stretch.number
                if not out and shared in self._drawn.edges:
                    edges.append(self._drawn.edges[shared])
                    continue
                ends = corners[index], corners[(index + 1) % count]
                if stretch.run.is_backward:
                    ends = ends[::-1]
                t0, t1 = self.moving.ends(out)[index]
                span = self.along(index, t0), self.along(index, t1)
                loose = EXACT
                if not out and not isinstance(stretch.run.shape, Straight):
                    loose = max(loose, self._drawn.loose)
                curve = self._curve(index, height, out)
                if any(stretch.bare) and isinstance(curve, Geom_BSplineCurve):
                    # What folds over right beside the corner isn't part of it. Other
                    # programs could take a place there for the corner.
                    curve.Segment(*span)
                edge = self._edge(curve, *ends, *span, loose)
                if not out:
                    self._drawn.edges[shared] = edge
                edges.append(edge)
            self._levels[key] = edges
        return self._levels[key]

    def _curve(self, index: int, height: float, out: float) -> Geom_Curve:
        stretch = self.moving.stretches[index]
        match shape := stretch.run.shape:
            case Straight():
                start, end = (
                    self.place(stretch.at(t, out), height) for t in (0.0, 1.0)
                )
                return Geom_Line(_point(start), gp_Dir(*(end - start)))
            case Round():
                axes = _axes(self._plane, shape.center, height).Ax2()
                radius = shape.radius + out * stretch.side
                return Geom_Circle(gp_Circ(axes, radius))
            case Bent() | Bow():
                curve = Geom_BSplineCurve(self._spline(index, out))
                curve.Translate(gp_Vec(*self._plane.z_dir * height))
                return curve

    def _corners_at(self, height: float, out: float) -> list[TopoDS.TopoDS_Vertex]:
        """Where each stretch of the outline comes in."""
        key = height, out
        if key not in self._corners:
            found: list[TopoDS.TopoDS_Vertex] = []
            for index, stretch in enumerate(self.moving.stretches):
                drawn = height, stretch.run.start
                if not out and drawn in self._drawn.corners:
                    found.append(self._drawn.corners[drawn])
                    continue
                places = [stretch.at(self._end(index, out, first=True), out)]
                if not self.moving.is_circle:
                    before = self.moving.stretches[index - 1]
                    t = self._end(index - 1, out, first=False)
                    places.append(before.at(t, out))
                at = sum(places) / len(places)
                vertex = TopoDS.TopoDS_Vertex()
                reach = max(abs(place - at) for place in places) * 1.01 + EXACT
                if any(
                    isinstance(it.run.shape, Bent | Bow) for it in self._beside(index)
                ):
                    reach += FINE
                if not out:
                    reach += self._drawn.loose
                self._builder.MakeVertex(vertex, _point(self.place(at, height)), reach)
                if not out:
                    self._drawn.corners[drawn] = vertex
                found.append(vertex)
            self._corners[key] = found
        return self._corners[key]

    def _beside(self, index: int) -> tuple[Stretch, Stretch]:
        return self.moving.stretches[index - 1], self.moving.stretches[index]

    def _end(self, index: int, out: float, *, first: bool) -> float:
        """Where the outline comes into a stretch, or leaves it."""
        backward = self.moving.stretches[index].run.is_backward
        return self.moving.ends(out)[index][0 if first != backward else 1]

    @override
    def rising(self, section: Section) -> list[_Rise]:
        low = self._corners_at(section.low, section.out_low)
        high = self._corners_at(section.high, section.out_high)
        found: list[_Rise] = []
        for index, stretch in enumerate(self.moving.stretches):
            if self.moving.is_circle:
                t = self.moving.ends(section.out_low)[index][0]
                goes_straight = True
            else:
                t = self._end(index, section.out_low, first=True)
                corner = self.moving.corners[index]
                goes_straight = corner.is_smooth or section.is_straight
            start = self.place(stretch.at(t, section.out_low), section.low)
            if goes_straight:
                end = self.place(stretch.at(t, section.out_high), section.high)
            else:
                t = self._end(index, section.out_high, first=True)
                end = self.place(stretch.at(t, section.out_high), section.high)
            if goes_straight or all(
                isinstance(it.run.shape, Straight) for it in self._beside(index)
            ):
                line = Geom_Line(_point(start), gp_Dir(*(end - start)))
                size = (end - start).length
                found.append(_Rise(self._edge(line, low[index], high[index], 0, size)))
            else:
                curve, beside = self._bent_rise(index, section)
                size = section.length
                edge = self._edge(curve, low[index], high[index], 0, size, 2 * FINE)
                found.append(_Rise(edge, beside))
        return found

    def _bent_rise(
        self, index: int, section: Section
    ) -> tuple[Geom_BSplineCurve, tuple[Geom2d_Curve, Geom2d_Curve]]:
        """Where two sides cross that aren't both flat."""
        before, after = self._beside(index)
        length = section.length
        starts_bare = self.moving.corners[index].starts_bare

        def at(part: float) -> tuple[Vector, float, float]:
            """The place itself, and where it is along the stretches beside it."""
            out = _between(section.out_low, section.out_high, part)
            s = self._end(index - 1, out, first=False)
            t = self._end(index, out, first=True)
            height = _between(section.low, section.high, part)
            return self.place(after.at(t, out), height), s, t

        def off(curve: Geom_Curve, sides: Sequence[Geom2d_Curve], part: float) -> float:
            """How far between two knots all of these are from there."""
            out = _between(section.out_low, section.out_high, part)
            place, *ends = at(part)
            found = [(Vector(curve.Value(part * length)) - place).length]
            for side, stretch, here, t in zip(
                sides, (before, after), (index - 1, index), ends, strict=True
            ):
                slip = side.Value(part * length).X() - self.along(here, t)
                per = self.along(here, 1) - self.along(here, 0)
                found.append(abs(slip / per * stretch.way(t, out)))
            return max(found)

        steps = [n / 8 for n in range(9)]
        while True:
            parts = _closer_to_0(section, steps) if starts_bare else steps
            knots = [part * length for part in parts]
            places, *ends = zip(*map(at, parts), strict=True)
            curve = _spline(places, knots)
            beside = (
                _flat_spline([self.along(index - 1, t) for t in ends[0]], knots),
                _flat_spline([self.along(index, t) for t in ends[1]], knots),
            )
            halves = [(a + b) / 2 for a, b in pairwise(steps)]
            middles = _closer_to_0(section, halves) if starts_bare else halves
            offs = [off(curve, beside, it) for it in middles]
            if len(steps) > MOST or max(offs) < FINE / 2:
                return curve, beside
            if starts_bare or len(steps) > EVEN:
                halves = _hard(halves, offs)
            steps = sorted([*steps, *halves])

    @override
    def across(self, index: int, section: Section, *, is_high: bool) -> Geom2d_Curve:
        return _level(section.length if is_high else 0)

    @override
    def on(self, rise: _Rise, index: int, side: int, section: Section) -> Geom2d_Curve:
        if not rise.beside:
            t = self.moving.ends(section.out_low)[index][side]
            return _upright(self.along(index, t))
        comes_in = (side == 0) != self.moving.stretches[index].run.is_backward
        return rise.beside[1 if comes_in else 0]

    @override
    def surface(self, index: int, section: Section) -> Geom_Surface:
        stretch, plane = self.moving.stretches[index], self._plane
        rise = section.high - section.low
        spread = section.out_high - section.out_low
        match shape := stretch.run.shape:
            case Straight():
                way, out = shape.way(0) / abs(shape.way(0)), stretch.out(0)
                facing = out * stretch.side * rise
                normal = self.place(facing, -spread * stretch.side) - plane.origin
                along = self.place(way, 0) - plane.origin
                at = self.place(stretch.at(0, section.out_low), section.low)
                return Geom_Plane(gp_Ax3(_point(at), gp_Dir(*normal), gp_Dir(*along)))
            case Round():
                axes = _axes(plane, shape.center, section.low)
                radius = shape.radius + section.out_low * stretch.side
                if section.is_straight:
                    return Geom_CylindricalSurface(axes, radius)
                angle = math.atan2(spread * stretch.side, rise)
                return Geom_ConicalSurface(axes, angle, radius)
            case Bent() | Bow():
                return _ruled(
                    self._curve(index, section.low, section.out_low),
                    self._curve(index, section.high, section.out_high),
                    section.length,
                )

    # Curves that are moved aren't curves of the same kind any more

    def _spread(self, index: int, outs: Sequence[float]) -> list[float]:
        """Places along a curve that are close enough together, at any of these outs."""
        stretch = self.moving.stretches[index]
        ends = [self.moving.ends(out)[index] for out in outs]
        low, high = min(it[0] for it in ends), max(it[1] for it in ends)
        knots = [_between(low, high, n / 8) for n in range(9)]
        while True:
            middles = [(a + b) / 2 for a, b in pairwise(knots)]
            offs = [0.0 for _ in middles]
            for out in (min(outs), max(outs)):
                curve = self._through(index, knots, out)
                for number, t in enumerate(middles):
                    place = self.place(stretch.at(t, out), 0)
                    off = (Vector(curve.Value(t)) - place).length
                    offs[number] = max(offs[number], off)
            if max(offs) < FINE / 2 or len(knots) > MOST:
                return knots
            if len(knots) > EVEN:
                middles = _hard(middles, offs)
            knots = sorted([*knots, *middles])

    def _spline(self, index: int, out: float) -> Geom_BSplineCurve:
        key = index, out
        if key not in self._splines:
            self._splines[key] = self._through(index, self._knots[index], out)
        return self._splines[key]

    def _through(self, index: int, knots: list[float], out: float) -> Geom_BSplineCurve:
        stretch = self.moving.stretches[index]
        if not out and any(stretch.bare):
            # It stands still at that end, which can't be given. But every place on it
            # moves along a line, so this one is right between two others.
            curve, other = (self._through(index, knots, it) for it in (1, -1))
            for number in range(1, curve.NbPoles() + 1):
                middle = (Vector(curve.Pole(number)) + Vector(other.Pole(number))) / 2
                curve.SetPole(number, _point(middle))
            return curve
        zero = self.place(0, 0)
        ways = [self.place(stretch.way(knots[at], out), 0) - zero for at in (0, -1)]
        return _spline([self.place(stretch.at(t, out), 0) for t in knots], knots, ways)


class _ScaledLoop(_Loop):
    """One that gets bigger or smaller around one place. Every shape stays what it is,
    and every place on it goes up in a straight line."""

    def __init__(
        self, plane: Plane, outline: Outline, about: complex, drawn: _Drawn
    ) -> None:
        stretches = [Stretch(run, at) for at, run in enumerate(outline)]
        is_circle = len(stretches) == 1 and stretches[0].is_whole
        corners = [
            Corner(before, after, 0)
            for before, after in pairwise([stretches[-1], *stretches])
        ]
        super().__init__(plane, stretches, [] if is_circle else corners, drawn)
        self._about = about
        self._corners: dict[tuple[float, float], list[TopoDS.TopoDS_Vertex]] = {}
        self._levels: dict[tuple[float, float], list[TopoDS.TopoDS_Edge | None]] = {}

    def _scaled(self, at: complex, size: float) -> complex:
        return self._about + (at - self._about) * size

    @override
    def level(
        self, height: float, out: float, size: float
    ) -> list[TopoDS.TopoDS_Edge | None]:
        key = height, size
        if key not in self._levels:
            corners = self._corners_at(height, size)
            edges: list[TopoDS.TopoDS_Edge | None] = []
            for index, stretch in enumerate(self.stretches):
                shared = height, index
                if size == 1 and shared in self._drawn.edges:
                    edges.append(self._drawn.edges[shared])
                    continue
                run = stretch.run
                ends = corners[index], corners[(index + 1) % len(corners)]
                if run.is_backward:
                    ends = ends[::-1]
                shape = run.shape
                span = [
                    shape.angle + shape.turn * t
                    if isinstance(shape, Round)
                    else abs(shape.end - shape.start) * size * t
                    if isinstance(shape, Straight)
                    else t
                    for t in (run.t0, run.t1)
                ]
                # Where a circle is on the side of a slanted cone is only this exact.
                loose = 2 * FINE if self._is_slanted(shape) else EXACT
                if size == 1 and not isinstance(shape, Straight):
                    loose = max(loose, self._drawn.loose)
                curve = self._curve(shape, height, size)
                edge = self._edge(curve, *ends, span[0], span[1], loose)
                if size == 1:
                    self._drawn.edges[shared] = edge
                edges.append(edge)
            self._levels[key] = edges
        return self._levels[key]

    def _is_slanted(self, shape: Flat) -> bool:
        """Whether a circle or an arc isn't scaled around its own center."""
        return isinstance(shape, Round) and abs(shape.center - self._about) > EXACT

    def _curve(self, shape: Flat, height: float, size: float) -> Geom_Curve:
        def place(at: complex) -> Vector:
            return self.place(self._scaled(at, size), height)

        match shape:
            case Straight():
                start, end = place(shape.start), place(shape.end)
                return Geom_Line(_point(start), gp_Dir(*(end - start)))
            case Round():
                center = self._scaled(shape.center, size)
                axes = _axes(self._plane, center, height).Ax2()
                return Geom_Circle(gp_Circ(axes, shape.radius * size))
            case Bent():
                return _bezier([place(it) for it in shape.poles])
            case Bow():
                corners = shape.start, shape.corner, shape.end
                return _bezier([place(it) for it in corners], [1, shape.weight, 1])

    def _corners_at(self, height: float, size: float) -> list[TopoDS.TopoDS_Vertex]:
        """Where each stretch of the outline comes in."""
        key = height, size
        if key not in self._corners:
            found: list[TopoDS.TopoDS_Vertex] = []
            for index, stretch in enumerate(self.stretches):
                drawn = height, stretch.run.start
                if size == 1 and drawn in self._drawn.corners:
                    found.append(self._drawn.corners[drawn])
                    continue
                before = self.stretches[index - 1].run
                run = stretch.run
                places = [
                    self._scaled(shape.at(t), size)
                    for shape, t in (
                        (before.shape, before.t0 if before.is_backward else before.t1),
                        (run.shape, run.t1 if run.is_backward else run.t0),
                    )
                ]
                at = sum(places) / 2
                reach = abs(places[0] - at) * 1.01 + 2 * EXACT
                if size == 1:
                    reach += self._drawn.loose
                if any(map(self._is_slanted, (before.shape, run.shape))):
                    reach += 2 * FINE
                vertex = TopoDS.TopoDS_Vertex()
                self._builder.MakeVertex(vertex, _point(self.place(at, height)), reach)
                if size == 1:
                    self._drawn.corners[drawn] = vertex
                found.append(vertex)
            self._corners[key] = found
        return self._corners[key]

    def _start(self, index: int, section: Section) -> tuple[Vector, Vector]:
        """Where a stretch comes in, at both ends of a section."""
        run = self.stretches[index].run
        at = run.shape.at(run.t1 if run.is_backward else run.t0)
        return (
            self.place(self._scaled(at, section.size_low), section.low),
            self.place(self._scaled(at, section.size_high), section.high),
        )

    @override
    def rising(self, section: Section) -> list[_Rise]:
        low = self._corners_at(section.low, section.size_low)
        high = self._corners_at(section.high, section.size_high)
        found: list[_Rise] = []
        for index in range(len(self.stretches)):
            start, end = self._start(index, section)
            line = Geom_Line(_point(start), gp_Dir(*(end - start)))
            size = (end - start).length
            found.append(_Rise(self._edge(line, low[index], high[index], 0, size)))
        return found

    @override
    def surface(self, index: int, section: Section) -> Geom_Surface:
        stretch = self.stretches[index]
        shape = stretch.run.shape
        rise = section.high - section.low
        grows = section.size_high - section.size_low
        if isinstance(shape, Straight):
            way = shape.way(0) / abs(shape.way(0))
            out = way * -1j
            spread = dot(shape.start - self._about, out) * grows
            normal = self.place(out * rise, -spread) - self._plane.origin
            along = self.place(way, 0) - self._plane.origin
            at = self.place(self._scaled(shape.start, section.size_low), section.low)
            return Geom_Plane(gp_Ax3(_point(at), gp_Dir(*normal), gp_Dir(*along)))
        if isinstance(shape, Round) and not self._is_slanted(shape):
            axes = _axes(self._plane, shape.center, section.low)
            radius = shape.radius * section.size_low
            if not grows:
                return Geom_CylindricalSurface(axes, radius)
            angle = math.atan2(shape.radius * grows, rise)
            return Geom_ConicalSurface(axes, angle, radius)

        def curve(height: float, size: float) -> Geom_Curve:
            if not isinstance(shape, Round):
                return self._curve(shape, height, size)
            pole = [
                self.place(self._scaled(at, size), height)
                for at in _Arcs.of(stretch.run).poles
            ]
            return _Arcs.of(stretch.run).spline(pole)

        return _ruled(
            curve(section.low, section.size_low),
            curve(section.high, section.size_high),
            self._tall(shape, section),
        )

    def _tall(self, shape: Flat, section: Section) -> float:
        """How far up the surface of a side goes."""
        rise = section.high - section.low
        if isinstance(shape, Round) and not self._is_slanted(shape):
            grows = section.size_high - section.size_low
            return math.hypot(rise, shape.radius * grows)
        return rise

    @override
    def across(self, index: int, section: Section, *, is_high: bool) -> Geom2d_Curve:
        run = self.stretches[index].run
        height = self._tall(run.shape, section) if is_high else 0.0
        if not isinstance(run.shape, Round) or not self._is_slanted(run.shape):
            return _level(height)
        most = max(section.size_low, section.size_high)
        return _Arcs.of(run).across(height, FINE / (run.shape.radius * most))

    @override
    def on(self, rise: _Rise, index: int, side: int, section: Section) -> Geom2d_Curve:
        run = self.stretches[index].run
        shape, t = run.shape, (run.t0, run.t1)[side]
        if isinstance(shape, Round):
            angle = shape.angle + shape.turn * t
            if not self._is_slanted(shape):
                return _upright(angle)
            t = _Arcs.of(run).place(angle)
        # The edge is longer than the surface is tall, so it goes up more slowly there.
        at = index if (side == 0) != run.is_backward else index + 1
        start, end = self._start(at % len(self.stretches), section)
        poles = NCollection_Array1[gp_Pnt2d](1, 2)
        poles.SetValue(1, gp_Pnt2d(t, 0))
        poles.SetValue(2, gp_Pnt2d(t, self._tall(shape, section)))
        knots, twice = _simple_knots(1, (end - start).length)
        return Geom2d_BSplineCurve(poles, knots, twice, 1)


@dataclass(frozen=True)
class _Arcs:
    """An arc as an exact spline, for the side of a slanted cone. It is made of short
    arcs, which don't go along at an even pace."""

    shape: Round
    start: float
    """In radians, as `each`."""
    each: float
    count: int

    @staticmethod
    def of(run: Run) -> "_Arcs":
        shape = run.shape
        assert isinstance(shape, Round)
        turn = shape.turn * (run.t1 - run.t0)
        count = math.ceil(turn / (math.pi / 2) - 1e-9)
        start = shape.angle + shape.turn * run.t0
        return _Arcs(shape, start, turn / count, count)

    @property
    def poles(self) -> list[complex]:
        half, shape = self.each / 2, self.shape
        return [
            shape.center
            + cmath.rect(
                shape.radius / (math.cos(half) if number % 2 else 1),
                self.start + half * number,
            )
            for number in range(2 * self.count + 1)
        ]

    def spline(self, places: Sequence[Vector]) -> Geom_BSplineCurve:
        weights = [
            math.cos(self.each / 2) if number % 2 else 1.0
            for number in range(len(places))
        ]
        knots = NCollection_Array1[float](1, self.count + 1)
        times = NCollection_Array1[int](1, self.count + 1)
        for number in range(self.count + 1):
            knots.SetValue(number + 1, float(number))
            times.SetValue(number + 1, 2 if 0 < number < self.count else 3)
        return Geom_BSplineCurve(_row(places), _numbers(weights), knots, times, 2)

    def place(self, angle: float) -> float:
        """Where on the spline this angle is."""
        number = min(max(int((angle - self.start) / self.each), 0), self.count - 1)
        past = angle - self.start - self.each * (number + 0.5)
        return number + (1 + math.tan(past / 2) / math.tan(self.each / 4)) / 2

    def across(self, height: float, off: float) -> Geom2d_Curve:
        """The same for all angles, to within `off` radians."""
        angles = [self.start + self.each * n / 4 for n in range(4 * self.count + 1)]
        while True:
            curve = _flat_spline([self.place(it) for it in angles], angles, height)
            middles = [(a + b) / 2 for a, b in pairwise(angles)]
            # On the spline, one arc is 1 long.
            offs = [
                abs(curve.Value(it).X() - self.place(it)) * self.each for it in middles
            ]
            if max(offs) < off / 2 or len(angles) > MOST:
                return curve
            hard = [it for it, by in zip(middles, offs, strict=True) if by > off / 4]
            angles = sorted([*angles, *hard])


def _simple_knots(
    degree: int, end: float = 1
) -> tuple[NCollection_Array1[float], NCollection_Array1[int]]:
    """Those of a spline in one piece, from 0 to `end`."""
    knots, times = NCollection_Array1[float](1, 2), NCollection_Array1[int](1, 2)
    for number, knot in ((1, 0.0), (2, end)):
        knots.SetValue(number, knot)
        times.SetValue(number, degree + 1)
    return knots, times


def _row(places: Sequence[Vector]) -> NCollection_Array1[gp_Pnt]:
    found = NCollection_Array1[gp_Pnt](1, len(places))
    for number, place in enumerate(places, 1):
        found.SetValue(number, _point(place))
    return found


def _numbers(values: Sequence[float]) -> NCollection_Array1[float]:
    found = NCollection_Array1[float](1, len(values))
    for number, value in enumerate(values, 1):
        found.SetValue(number, value)
    return found


def _bezier(
    poles: Sequence[Vector], weights: Sequence[float] = ()
) -> Geom_BSplineCurve:
    """One exact curve, going from 0 to 1."""
    degree = len(poles) - 1
    knots, times = _simple_knots(degree)
    if weights:
        return Geom_BSplineCurve(_row(poles), _numbers(weights), knots, times, degree)
    return Geom_BSplineCurve(_row(poles), knots, times, degree)


def _ruled(low: Geom_Curve, high: Geom_Curve, length: float) -> Geom_Surface:
    """Straight from each place on one to the same on the other. They have the same
    knots and weights."""
    assert isinstance(low, Geom_BSplineCurve) and isinstance(high, Geom_BSplineCurve)
    count = low.NbPoles()
    poles = NCollection_Array2[gp_Pnt](1, count, 1, 2)
    weights = NCollection_Array2[float](1, count, 1, 2)
    for number in range(1, count + 1):
        for row, curve in ((1, low), (2, high)):
            poles.SetValue(number, row, curve.Pole(number))
            weights.SetValue(number, row, low.Weight(number))
    ups, twice = _simple_knots(1, length)
    knots, times = low.Knots(), low.Multiplicities()
    if low.IsRational():
        return Geom_BSplineSurface(
            poles, weights, knots, ups, times, twice, low.Degree(), 1
        )
    return Geom_BSplineSurface(poles, knots, ups, times, twice, low.Degree(), 1)


def _hard(places: Sequence[float], offs: Sequence[float]) -> list[float]:
    """The ones where a spline is still too far off, or nearly."""
    return [it for it, off in zip(places, offs, strict=True) if off > FINE / 4]


def _closer_to_0(section: Section, steps: Sequence[float]) -> list[float]:
    """The same steps, but closer together where the outline is nearly as it is drawn. A
    corner at the end of a curve without a handle moves the fastest there."""
    low, high = (math.cbrt(it) for it in (section.out_low, section.out_high))
    spread = section.out_high - section.out_low
    return [
        it if it in (0, 1) else ((low + (high - low) * it) ** 3 - low**3) / spread
        for it in steps
    ]


def _spline(
    places: Sequence[Vector], knots: Sequence[float], ways: Sequence[Vector] = ()
) -> Geom_BSplineCurve:
    """A smooth curve that is at each place when it gets to that knot. `ways` is how
    fast it goes at both ends."""
    there = NCollection_HArray1[gp_Pnt](1, len(places))
    when = NCollection_HArray1[float](1, len(places))
    for number, (place, knot) in enumerate(zip(places, knots, strict=True), 1):
        there.SetValue(number, _point(place))
        when.SetValue(number, knot)
    work = GeomAPI_Interpolate(there, when, False, 1e-12)
    if ways:
        work.Load(gp_Vec(*ways[0]), gp_Vec(*ways[1]), False)
    work.Perform()
    return work.Curve()


def _flat_spline(
    across: Sequence[float], knots: Sequence[float], height: float | None = None
) -> Geom2d_Curve:
    """Going up as fast as its knots, or all at one height."""
    there = NCollection_HArray1[gp_Pnt2d](1, len(knots))
    when = NCollection_HArray1[float](1, len(knots))
    for number, (at, knot) in enumerate(zip(across, knots, strict=True), 1):
        there.SetValue(number, gp_Pnt2d(at, knot if height is None else height))
        when.SetValue(number, knot)
    work = Geom2dAPI_Interpolate(there, when, False, 1e-12)
    work.Perform()
    return work.Curve()


def _turned_round(way: _Way) -> _Way:
    return [(edge, not along) for edge, along in reversed(way)]


def _level(height: float) -> Geom2d_Line:
    return Geom2d_Line(gp_Pnt2d(0, height), gp_Dir2d(1, 0))


def _upright(at: float) -> Geom2d_Line:
    return Geom2d_Line(gp_Pnt2d(at, 0), gp_Dir2d(0, 1))


def _between(low: float, high: float, part: float) -> float:
    return high if part == 1 else low + (high - low) * part


def _axes(plane: Plane, at: complex, height: float) -> gp_Ax3:
    place = plane.origin + plane.x_dir * at.real + plane.y_dir * at.imag
    place += plane.z_dir * height
    return gp_Ax3(_point(place), gp_Dir(*plane.z_dir), gp_Dir(*plane.x_dir))


def _point(at: Vector) -> gp_Pnt:
    return gp_Pnt(at.X, at.Y, at.Z)
