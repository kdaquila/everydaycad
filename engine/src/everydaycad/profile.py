"""Pushes an area of a sketch into a solid that gets wider or narrower on the way.

It is made of sections, one on top of the other. In each, the outline moves out or in
at an even rate, or stays as it is. Every face is made here, on the exact plane,
cylinder or cone that it lies on, so what made it is always known. Only the sides of
curves are splines, which stay within `FINE` of the exact shape. So are those of arcs
that go on straight past their ends.

Heights are along the way the sketch faces, whichever way the extrude goes.
"""

import math
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from itertools import pairwise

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
from nanocct.Geom2d import Geom2d_Curve, Geom2d_Line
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

from everydaycad.areas import SketchAreas
from everydaycad.flat import Bent, Bow, Round, Straight
from everydaycad.format import LEDGE, tagged
from everydaycad.moved import MovingLoop, Plan, Stretch
from everydaycad.naming import NamedSolid

EXACT = 1e-7  # mm, what Open CASCADE takes to be the same place
FINE = 1e-6  # mm, how far splines can be off
SAME = 1e-5  # mm. An outline that moves less than this stays where it is.
MOST = 1024  # pieces of one spline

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

    @property
    def is_straight(self) -> bool:
        return self.out_low == self.out_high

    @property
    def length(self) -> float:
        """Along the side, which is the same all the way round."""
        return math.hypot(self.high - self.low, self.out_high - self.out_low)


def build(
    step: str,
    areas: SketchAreas,
    plan: Plan,
    plane: Plane,
    sections: Sequence[Section],
    called: Mapping[str, str],
) -> NamedSolid:
    """`sections` go up from the lowest. The outline has to fit at each of them."""
    return _Builder(step, areas, plan, plane, sections, called).build()


type _Way = list[tuple[TopoDS.TopoDS_Edge, bool]]
"""Edges in a row, and whether each is gone along the way it points."""


class _Builder:
    def __init__(
        self,
        step: str,
        areas: SketchAreas,
        plan: Plan,
        plane: Plane,
        sections: Sequence[Section],
        called: Mapping[str, str],
    ) -> None:
        self._step = step
        self._areas = areas
        self._plane = plane
        self._sections = sections
        self._called = called
        self._plan = plan
        self._builder = BRep_Builder()
        self._faces: list[tuple[TopoDS.TopoDS_Face, list[str]]] = []
        self._rising: list[tuple[TopoDS.TopoDS_Edge, list[str]]] = []

    def build(self) -> NamedSolid:
        step, sections = self._step, self._sections
        outs = sorted({out for it in sections for out in (it.out_low, it.out_high)})
        plan = self._plan
        drawn = [_Drawn() for _ in plan.wider]

        def made(loops: Sequence[MovingLoop], outs: Sequence[float]) -> list[_Loop]:
            return [
                _Loop(self._plane, *it, outs) for it in zip(loops, drawn, strict=True)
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

        def around(height: float, out: float) -> list[_Way]:
            return [loop.around(height, out) for loop in toward(out)]

        first, last = sections[0], sections[-1]
        bottom = around(first.low, first.out_low)
        self._flat(first.low, bottom, f"{step}/bottom", faces_up=False)
        for section in sections:
            for loop in toward(section.out_low, section.out_high):
                self._sides(loop, section)
        for section, after in pairwise(sections):
            if section.out_high == after.out_low:
                continue
            name = f"{step}/{tagged(LEDGE, section.ledge)}"
            faces_up = section.out_high > after.out_low
            outs = sorted((section.out_high, after.out_low))
            for inner, outer in zip(
                *(around(section.high, out) for out in outs), strict=True
            ):
                ring = [outer, _turned_round(inner)]
                self._flat(section.high, ring, name, faces_up=faces_up)
        top = around(last.high, last.out_high)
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
        low = loop.level(section.low, section.out_low)
        high = loop.level(section.high, section.out_high)
        rising = loop.rising(section)
        for index, stretch in enumerate(loop.moving.stretches):
            run = stretch.run
            surface = loop.surface(index, section)
            start, end = rising[index], rising[(index + 1) % len(rising)]
            if run.is_backward:
                start, end = end, start
            ways: list[_Way] = []
            for edges, height, at, out in (
                (low, 0.0, section.low, section.out_low),
                (high, section.length, section.high, section.out_high),
            ):
                way: _Way = []
                if edge := edges[index]:
                    line = Geom2d_Line(gp_Pnt2d(0, height), gp_Dir2d(1, 0))
                    self._lay(edge, surface, line)
                    before, after = loop.points(index, height, at, out, surface)
                    way = [(it, True) for it in (*before, edge, *after)]
                ways.append(way)
            sides = [
                loop.on(it, index, at, section) for at, it in enumerate((start, end))
            ]
            if start.edge.IsSame(end.edge):  # a circle, that closes on itself
                self._lay(start.edge, surface, sides[1], sides[0])
            else:
                self._lay(start.edge, surface, sides[0])
                self._lay(end.edge, surface, sides[1])
            names = [f"{self._step}/{tagged(id, section.tag)}" for id in run.ids]
            if not section.tag:
                for at, id in [*enumerate(run.ids)][::-1]:
                    if id in self._called:
                        names.insert(at + 1, f"{self._step}/{self._called[id]}")
            way = [
                *ways[0],
                (end.edge, True),
                *_turned_round(ways[1]),
                (start.edge, False),
            ]
            self._face(surface, [way], names, is_forward=not run.is_backward)

        for corner, made in zip(loop.moving.corners, rising, strict=False):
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

    def __init__(self) -> None:
        self.corners: dict[tuple[float, int], TopoDS.TopoDS_Vertex] = {}
        self.edges: dict[tuple[float, int], TopoDS.TopoDS_Edge] = {}


class _Loop:
    """All the edges that are made from one outline."""

    def __init__(
        self, plane: Plane, moving: MovingLoop, drawn: _Drawn, outs: Sequence[float]
    ) -> None:
        self.moving = moving
        self._drawn = drawn
        self._plane = plane
        self._builder = BRep_Builder()
        self._corners: dict[tuple[float, float], list[TopoDS.TopoDS_Vertex]] = {}
        self._levels: dict[tuple[float, float], list[TopoDS.TopoDS_Edge | None]] = {}
        self._splines: dict[tuple[int, float], Geom_BSplineCurve] = {}
        self._reach: dict[int, tuple[float, float]] = {}
        """How far each spline has to go, also where that is straight."""
        self._knots = {
            index: self._spread(index, outs)
            for index, stretch in enumerate(moving.stretches)
            if _is_spline(stretch)
        }

    def place(self, at: complex, height: float) -> Vector:
        plane = self._plane
        place = plane.origin + plane.x_dir * at.real + plane.y_dir * at.imag
        return place + plane.z_dir * height

    def along(self, index: int, t: float) -> float:
        """The same place on an edge or surface that Open CASCADE has."""
        match shape := self.moving.stretches[index].run.shape:
            case Straight():
                return abs(shape.end - shape.start) * t
            case Round():
                return shape.angle + shape.turn * t
            case Bent() | Bow():
                return t

    def around(self, height: float, out: float) -> _Way:
        edges = self.level(height, out)
        runs = self.moving.runs
        return [
            (edge, not run.is_backward)
            for edge, run in zip(edges, runs, strict=True)
            if edge
        ]

    def level(self, height: float, out: float) -> list[TopoDS.TopoDS_Edge | None]:
        """The outline at one height, each edge going the way its shape does. None for
        the straight bits that have no length there."""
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
                if not out:  # What it goes on for has no length there.
                    t0, t1 = stretch.within(t0), stretch.within(t1)
                span = self.along(index, t0), self.along(index, t1)
                loose = EXACT
                if self.moving.only and not out and _is_spline(stretch):
                    # The faces on both sides of it can be splines of their own.
                    loose = 2 * FINE
                curve = self._curve(index, height, out)
                edge = self._edge(curve, *ends, *span, loose)
                if not out:
                    self._drawn.edges[shared] = edge
                edges.append(edge)
            self._levels[key] = edges
        return self._levels[key]

    def points(
        self, index: int, height: float, level: float, out: float, surface: Geom_Surface
    ) -> tuple[list[TopoDS.TopoDS_Edge], list[TopoDS.TopoDS_Edge]]:
        """What the edge at one end of a side needs before it, and after it. Where a
        curve without a handle goes on straight, that starts in one point, as the tip of
        a cone does. `height` is the one on the surface, and
        `level` the one of the outline."""
        stretch = self.moving.stretches[index]
        if out or not any(stretch.goes_on):
            return [], []
        ends = self.moving.ends(out)[index]
        corners = stretch.run.start, stretch.run.end
        found: tuple[list[TopoDS.TopoDS_Edge], ...] = [], []
        for side, end in enumerate(ends):
            inner = stretch.within(end)
            if inner == end:
                continue
            at = corners[1 - side if stretch.run.is_backward else side]
            vertex = self._drawn.corners[level, at]
            edge = TopoDS.TopoDS_Edge()
            self._builder.MakeEdge(edge)
            self._builder.Add(edge, vertex.Oriented(FORWARD))
            self._builder.Add(edge, vertex.Oriented(REVERSED))
            line = Geom2d_Line(gp_Pnt2d(0, height), gp_Dir2d(1, 0))
            here = TopLoc_Location()
            self._builder.UpdateEdge(edge, line, surface, here, EXACT)
            low, high = sorted((self.along(index, end), self.along(index, inner)))
            self._builder.Range(edge, surface, here, low, high)
            self._builder.Degenerated(edge, True)
            found[side].append(edge)
        return found[0], found[1]

    def _curve(self, index: int, height: float, out: float) -> Geom_Curve:
        stretch = self.moving.stretches[index]
        if out and any(stretch.goes_on):
            return self._lifted(index, height, out)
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
                return self._lifted(index, height, out)

    def _lifted(self, index: int, height: float, out: float) -> Geom_BSplineCurve:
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
                if any(map(_is_spline, self._beside(index))):
                    reach += FINE if out or not self.moving.only else 2 * FINE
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

    def rising(self, section: Section) -> list[_Rise]:
        """The edge at the start of each stretch, going up."""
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
                curve, beside, size = self._bent_rise(index, section)
                edge = self._edge(curve, low[index], high[index], 0, size, 2 * FINE)
                found.append(_Rise(edge, beside))
        return found

    def _bent_rise(
        self, index: int, section: Section
    ) -> tuple[Geom_Curve, tuple[Geom2d_Curve, Geom2d_Curve], float]:
        """Where two sides cross that aren't both flat, and how long that is, as it
        counts it."""
        before, after = self._beside(index)
        length = section.length

        corner = self.moving.corners[index]
        line: Geom_Line | None = None
        size = length
        if corner.goes_straight:  # Then both are flat at the corner itself.
            start, end = (
                self.place(after.at(self._end(index, out, first=True), out), height)
                for out, height in (
                    (section.out_low, section.low),
                    (section.out_high, section.high),
                )
            )
            line, size = (
                Geom_Line(_point(start), gp_Dir(*(end - start))),
                (end - start).length,
            )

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
            found = [(Vector(curve.Value(part * size)) - place).length]
            for side, stretch, here, t in zip(
                sides, (before, after), (index - 1, index), ends, strict=True
            ):
                slip = side.Value(part * size).X() - self.along(here, t)
                per = self.along(here, 1) - self.along(here, 0)
                found.append(abs(slip / per * stretch.way(t, out)))
            return max(found)

        steps = [n / 8 for n in range(9)]
        while True:
            parts = _closer_to_0(section, steps) if corner.starts_bare else steps
            knots = [part * size for part in parts]
            ups = [part * length for part in parts]
            places, *ends = zip(*map(at, parts), strict=True)
            curve = line or _spline(places, knots)
            beside = (
                _flat_spline([self.along(index - 1, t) for t in ends[0]], ups, knots),
                _flat_spline([self.along(index, t) for t in ends[1]], ups, knots),
            )
            halves = [(a + b) / 2 for a, b in pairwise(steps)]
            middles = _closer_to_0(section, halves) if corner.starts_bare else halves
            offs = [off(curve, beside, it) for it in middles]
            if len(steps) > MOST or max(offs) < FINE / 2:
                return curve, beside, size
            if corner.starts_bare:  # Most of it is easy, so only where it isn't.
                halves = [
                    half
                    for half, far in zip(halves, offs, strict=True)
                    if far > FINE / 4
                ]
            steps = sorted([*steps, *halves])

    def on(self, rise: _Rise, index: int, side: int, section: Section) -> Geom2d_Curve:
        """Where a rising edge is on the surface of the stretch whose shape starts (0)
        or ends (1) there."""
        if not rise.beside:
            t = self.moving.ends(section.out_low)[index][side]
            return _upright(self.along(index, t))
        comes_in = (side == 0) != self.moving.stretches[index].run.is_backward
        return rise.beside[1 if comes_in else 0]

    def surface(self, index: int, section: Section) -> Geom_Surface:
        """What the side of a stretch lies on. Its first direction goes along the shape,
        and its second one up."""
        stretch, plane = self.moving.stretches[index], self._plane
        rise = section.high - section.low
        spread = section.out_high - section.out_low
        if _is_spline(stretch):
            return self._ruled(
                self._lifted(index, section.low, section.out_low),
                self._lifted(index, section.high, section.out_high),
                section.length,
            )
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
            case _:
                raise AssertionError("every curve is a spline")

    def _ruled(
        self, low: Geom_BSplineCurve, high: Geom_BSplineCurve, length: float
    ) -> Geom_Surface:
        count = low.NbPoles()
        poles = NCollection_Array2[gp_Pnt](1, count, 1, 2)
        for number in range(1, count + 1):
            poles.SetValue(number, 1, low.Pole(number))
            poles.SetValue(number, 2, high.Pole(number))
        knots, ups = low.Knots(), NCollection_Array1[float](1, 2)
        ups.SetValue(1, 0.0)
        ups.SetValue(2, length)
        twice = NCollection_Array1[int](1, 2)
        twice.SetValue(1, 2)
        twice.SetValue(2, 2)
        return Geom_BSplineSurface(
            poles, knots, ups, low.Multiplicities(), twice, low.Degree(), 1
        )

    # Curves that are moved aren't curves of the same kind any more

    def _spread(self, index: int, outs: Sequence[float]) -> list[float]:
        """Places along a curve that are close enough together, at any of these outs."""
        stretch = self.moving.stretches[index]
        ends = [self.moving.ends(out)[index] for out in outs]
        self._reach[index] = min(it[0] for it in ends), max(it[1] for it in ends)
        low, high = map(stretch.within, self._reach[index])
        count = 8
        while True:
            knots = [_between(low, high, n / count) for n in range(count + 1)]
            middles = [(a + b) / 2 for a, b in pairwise(knots)]
            off = 0.0
            for out in (min(outs), max(outs)):
                curve = self._through(index, knots, out)
                off = max(
                    off,
                    *(
                        (
                            Vector(curve.Value(self.along(index, t)))
                            - self.place(stretch.at(t, out), 0)
                        ).length
                        for t in middles
                    ),
                )
            if off < FINE / 2 or count >= MOST:
                return knots
            count *= 2

    def _spline(self, index: int, out: float) -> Geom_BSplineCurve:
        key = index, out
        if key not in self._splines:
            curve = self._through(index, self._knots[index], out)
            low, high = (self.along(index, t) for t in self._reach[index])
            self._splines[key] = _longer(curve, low, high)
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
        per = self.along(index, 1) - self.along(index, 0)
        ways = [
            self.place(stretch.way(knots[at], out) / per, 0) - zero for at in (0, -1)
        ]
        return _spline(
            [self.place(stretch.at(t, out), 0) for t in knots],
            [self.along(index, t) for t in knots],
            ways,
        )


def _is_spline(stretch: Stretch) -> bool:
    return isinstance(stretch.run.shape, Bent | Bow) or any(stretch.goes_on)


def _closer_to_0(section: Section, steps: Sequence[float]) -> list[float]:
    """The same steps, but closer together where the outline is nearly as it is drawn. A
    corner at the end of a curve without a handle moves the fastest there."""
    low, high = (math.cbrt(it) for it in (section.out_low, section.out_high))
    spread = section.out_high - section.out_low
    return [
        it if it in (0, 1) else ((low + (high - low) * it) ** 3 - low**3) / spread
        for it in steps
    ]


def _longer(curve: Geom_BSplineCurve, low: float, high: float) -> Geom_BSplineCurve:
    """The same curve, that goes on straight from its ends until it is at these."""
    poles = [Vector(curve.Pole(it + 1)) for it in range(curve.NbPoles())]
    knots = [curve.Knot(it + 1) for it in range(curve.NbKnots())]
    counts = [curve.Multiplicity(it + 1) for it in range(curve.NbKnots())]
    if low < knots[0]:
        way = (poles[1] - poles[0]) * ((knots[0] - low) / (knots[1] - knots[0]))
        poles[:1] = [poles[0] - way * part for part in (3, 2, 1)]
        knots, counts = [low, *knots], [4, 2, *counts[1:]]
    if high > knots[-1]:
        way = (poles[-1] - poles[-2]) * ((high - knots[-1]) / (knots[-1] - knots[-2]))
        poles[-1:] = [poles[-1] + way * part for part in (1, 2, 3)]
        knots, counts = [*knots, high], [*counts[:-1], 2, 4]
    if len(knots) == curve.NbKnots():
        return curve
    places = NCollection_Array1[gp_Pnt](1, len(poles))
    for number, pole in enumerate(poles, 1):
        places.SetValue(number, _point(pole))
    when = NCollection_Array1[float](1, len(knots))
    times = NCollection_Array1[int](1, len(knots))
    for number, (knot, count) in enumerate(zip(knots, counts, strict=True), 1):
        when.SetValue(number, knot)
        times.SetValue(number, count)
    return Geom_BSplineCurve(places, when, times, 3)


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
    across: Sequence[float], ups: Sequence[float], knots: Sequence[float]
) -> Geom2d_Curve:
    there = NCollection_HArray1[gp_Pnt2d](1, len(knots))
    when = NCollection_HArray1[float](1, len(knots))
    for number, (at, up, knot) in enumerate(zip(across, ups, knots, strict=True), 1):
        there.SetValue(number, gp_Pnt2d(at, up))
        when.SetValue(number, knot)
    work = Geom2dAPI_Interpolate(there, when, False, 1e-12)
    work.Perform()
    return work.Curve()


def _turned_round(way: _Way) -> _Way:
    return [(edge, not along) for edge, along in reversed(way)]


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
