"""Makes flat faces out of areas, for the steps that push them into solids.

Each edge lies exactly on the line, circle or curve it is a part of. So a side is one
smooth face, and the sides that two steps make from one line are in the same plane.
"""

from collections.abc import Callable
from dataclasses import dataclass, replace
from itertools import pairwise
from typing import Protocol

from build123d import Edge, Face, Plane, Vector, Vertex
from nanocct import TopoDS
from nanocct.BRep import BRep_Builder
from nanocct.BRepBuilderAPI import (
    BRepBuilderAPI_MakeEdge,
    BRepBuilderAPI_MakeFace,
    BRepBuilderAPI_MakeVertex,
)
from nanocct.Geom import (
    Geom_BezierCurve,
    Geom_Circle,
    Geom_Curve,
    Geom_Line,
    Geom_TrimmedCurve,
)
from nanocct.GeomConvert import GeomConvert
from nanocct.gp import gp_Ax2, gp_Circ, gp_Dir, gp_Lin, gp_Pln, gp_Pnt
from nanocct.NCollection import NCollection_Array1
from nanocct.TopAbs import TopAbs_Orientation

from everydaycad.areas import AreaLost, Outline, Region, Run, SketchAreas
from everydaycad.flat import Bent, Bow, Flat, Round, Straight

EXACT = 1e-7  # mm, what Open CASCADE takes to be the same place


@dataclass(frozen=True)
class FlatFace:
    face: Face
    edges: list[tuple[str, Edge]]
    """Which line, arc, circle or curve each edge of the face is a part of. An edge can
    be of several that lie on top of each other, and one can have several edges."""
    points: dict[str, Vertex]
    """The sketch points where two sides meet. Of several at one place, the first."""


class Border(Protocol):
    """Points in a file are rounded, so an outline that is meant to end at a border can
    end a tiny bit off it, or past it."""

    def settle(self, place: complex) -> complex:
        """Where a corner is, or the place on the border if it is all but there."""
        ...

    def fit(self, shape: Flat, t0: float, t1: float) -> tuple[Flat, float, float]:
        """A stretch of a shape, with its ends on the border if they are all but
        there."""
        ...

    def cuts(self, shape: Flat, t0: float, t1: float) -> list[float]:
        """Where a stretch of a shape has to be cut in two, in order."""
        ...

    def wants_spline(self, shape: Round, t0: float, t1: float) -> bool:
        """Whether a stretch of a circle has to be written down as an exact spline."""
        ...


def make_face(
    areas: SketchAreas,
    region: Region,
    plane: Plane,
    border: Border | None = None,
) -> FlatFace:
    """`border` is something that the outline may touch, and can't go past."""
    return _Maker(areas, plane, border).make(region)


class _Maker:
    def __init__(
        self,
        areas: SketchAreas,
        plane: Plane,
        border: Border | None,
    ) -> None:
        self._border = border
        self._areas = areas
        self._plane = plane
        self._builder = BRep_Builder()
        self._corners: dict[int, TopoDS.TopoDS_Vertex] = {}
        self._between: dict[int, complex] = {}
        """Where the corners are that only cutting made. They count down from -1."""
        self._edges: list[tuple[str, Edge]] = []
        self._points: dict[str, Vertex] = {}

    def make(self, region: Region) -> FlatFace:
        plane = self._plane
        flat = gp_Pln(_point(plane.origin), gp_Dir(*plane.z_dir))
        made = BRepBuilderAPI_MakeFace(flat, self._wire(region.outside), True)
        for hole in region.holes:
            made.Add(self._wire(hole))
        face = Face(made.Face())
        if not made.IsDone() or not face.is_valid:
            raise AreaLost(
                "Open CASCADE can't make a flat face of this outline. Shapes in it may "
                "almost touch. Move or resize something a little."
            )
        return FlatFace(face, self._edges, self._points)

    def _wire(self, outline: Outline) -> TopoDS.TopoDS_Wire:
        wire = TopoDS.TopoDS_Wire()
        self._builder.MakeWire(wire)
        outline = [part for run in outline for part in self._cut(run)]
        for before, run in zip([outline[-1], *outline], outline, strict=False):
            edge = self._edge(run)
            self._edges += [(id, Edge(edge)) for id in run.ids]
            way = (
                TopAbs_Orientation.TopAbs_REVERSED
                if run.is_backward
                else TopAbs_Orientation.TopAbs_FORWARD
            )
            self._builder.Add(wire, edge.Oriented(way))
            sides = {*before.ids, *run.ids}
            for point, ending in self._areas.names.get(run.start, ()):
                if ending & sides:
                    self._points[point] = Vertex(self._corners[run.start])
                    break
        wire.Closed(True)
        return wire

    def _cut(self, run: Run) -> list[Run]:
        """The pieces of a stretch. The corners between those have no name."""
        if not self._border:
            return [run]
        shape, t0, t1 = self._border.fit(run.shape, run.t0, run.t1)
        cuts = self._border.cuts(shape, t0, t1)
        if not cuts:
            return [run]
        run = replace(run, shape=shape, t0=t0, t1=t1)
        corners = [run.end, run.start] if run.is_backward else [run.start, run.end]
        corners[1:1] = [self._new_corner(run.shape.at(t)) for t in cuts]
        pieces = [
            replace(run, t0=t0, t1=t1, start=b, end=a)
            if run.is_backward
            else replace(run, t0=t0, t1=t1, start=a, end=b)
            for (t0, t1), (a, b) in zip(
                pairwise([run.t0, *cuts, run.t1]), pairwise(corners), strict=True
            )
        ]
        return pieces[::-1] if run.is_backward else pieces

    def _new_corner(self, place: complex) -> int:
        corner = -1 - len(self._between)
        self._between[corner] = place
        return corner

    def _edge(self, run: Run) -> TopoDS.TopoDS_Edge:
        shape, plane, t0, t1 = run.shape, self._plane, run.t0, run.t1
        if self._border:
            shape, t0, t1 = self._border.fit(shape, t0, t1)
        first, last = (run.end, run.start) if run.is_backward else (run.start, run.end)
        start = self._corner(first, shape.at(t0))
        end = self._corner(last, shape.at(t1))
        if isinstance(shape, Bent) and first == last:
            # As a part of a longer curve, Open CASCADE can lose a loop when it cuts
            # with it, and says nothing. So it gets a curve of its own.
            a, b, c, d = shape.hull(t0, t1)
            shape, t0, t1 = Bent((a, b, c, d)), 0.0, 1.0
        curve, along = curve_in_space(shape, plane)
        if (
            self._border
            and isinstance(shape, Round)
            and self._border.wants_spline(shape, t0, t1)
        ):
            curve = GeomConvert.CurveToBSplineCurve_s(
                Geom_TrimmedCurve(curve, along(t0), along(t1))
            )
            made = BRepBuilderAPI_MakeEdge(curve, start, end)
        else:
            made = BRepBuilderAPI_MakeEdge(curve, start, end, along(t0), along(t1))
        if not made.IsDone():
            raise RuntimeError(f"{run.ids[0]} makes no edge")
        return made.Edge()

    def _corner(self, corner: int, end: complex) -> TopoDS.TopoDS_Vertex:
        """The vertex of a corner, wide enough to reach where a shape ends there."""
        place = self._between.get(corner)
        if place is None:
            place = self._areas.corners[corner]
            if self._border:
                place = self._border.settle(place)
        if corner not in self._corners:
            made = BRepBuilderAPI_MakeVertex(_point(self._place(place)))
            self._corners[corner] = made.Vertex()
        vertex = self._corners[corner]
        self._builder.UpdateVertex(vertex, abs(end - place) * 1.01 + EXACT)
        return vertex

    def _place(self, at: complex) -> Vector:
        return place_in_space(at, self._plane)


def place_in_space(at: complex, plane: Plane) -> Vector:
    return plane.origin + plane.x_dir * at.real + plane.y_dir * at.imag


def curve_in_space(
    shape: Flat, plane: Plane
) -> tuple[Geom_Curve, Callable[[float], float]]:
    """The exact line, circle or curve that a shape in a plane is on, and where on that
    each place along the shape is."""
    match shape:
        case Straight():
            start, end = (place_in_space(at, plane) for at in (shape.start, shape.end))
            way = end - start
            line = Geom_Line(gp_Lin(_point(start), gp_Dir(*way)))
            return line, lambda t: t * way.length
        case Round():
            axes = gp_Ax2(
                _point(place_in_space(shape.center, plane)),
                gp_Dir(*plane.z_dir),
                gp_Dir(*plane.x_dir),
            )
            circle = Geom_Circle(gp_Circ(axes, shape.radius))
            return circle, lambda t: shape.angle + shape.turn * t
        case Bent():
            placed = NCollection_Array1[gp_Pnt](1, 4)
            for number, pole in enumerate(shape.poles, 1):
                placed.SetValue(number, _point(place_in_space(pole, plane)))
            return Geom_BezierCurve(placed), lambda t: t
        case Bow():
            placed = NCollection_Array1[gp_Pnt](1, 3)
            weights = NCollection_Array1[float](1, 3)
            pulls = (1.0, shape.weight, 1.0)
            poles = shape.start, shape.corner, shape.end
            for number, (pole, pull) in enumerate(zip(poles, pulls, strict=True), 1):
                placed.SetValue(number, _point(place_in_space(pole, plane)))
                weights.SetValue(number, pull)
            curve = GeomConvert.CurveToBSplineCurve_s(Geom_BezierCurve(placed, weights))
            # The same curve in more pieces. Open CASCADE measures each by itself, and
            # would be far off with one that hardly keeps one pace.
            for t in shape.steady():
                curve.InsertKnot(t)
            return curve, lambda t: t


def edge_in_space(shape: Flat, plane: Plane) -> Edge:
    """All of a shape in a plane, exactly."""
    curve, along = curve_in_space(shape, plane)
    return Edge(BRepBuilderAPI_MakeEdge(curve, along(0), along(1)).Edge())


def _point(at: Vector) -> gp_Pnt:
    return gp_Pnt(at.X, at.Y, at.Z)
