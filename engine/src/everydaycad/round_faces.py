"""Makes round faces fit those on the other side of a mirror.

A round face is measured in angles from a line along it. A mirror image is measured the
other way around and from the other side, and then Open CASCADE leaves a line where the
two halves of a hole meet, or breaks the solid. So all of them are turned the same way
around, and an image is measured from the same line as its original.
"""

from math import floor, tau

from build123d import Edge, Shape
from nanocct import TopoDS
from nanocct.BRep import BRep_Builder, BRep_Tool
from nanocct.BRepTools import BRepTools_Modifier
from nanocct.Geom import Geom_ElementarySurface, Geom_Plane
from nanocct.Geom2d import Geom2d_Curve
from nanocct.gp import gp_Ax3, gp_Vec, gp_Vec2d
from nanocct.ShapeCustom import ShapeCustom_DirectModification
from nanocct.TopAbs import TopAbs_Orientation
from nanocct.TopLoc import TopLoc_Location

NEXT_TO_NOTHING = 1e-9
"""An angle, in radians."""


def same_way_around(shape: TopoDS.TopoDS_Shape) -> BRepTools_Modifier:
    """What makes every round face of it right-handed. The old shape stays as it is."""
    return BRepTools_Modifier(shape, ShapeCustom_DirectModification())


def measure_from(face: TopoDS.TopoDS_Face, original: TopoDS.TopoDS_Face) -> None:
    """Measure a round face from the same line as this one, if they are around the same
    axis, and with angles from 0 up. This changes the face itself."""
    at = TopLoc_Location()
    surface = BRep_Tool.Surface_s(face, at)
    if not isinstance(surface, Geom_ElementarySurface) or isinstance(
        surface, Geom_Plane
    ):
        return
    turn = 0.0
    other = BRep_Tool.Surface_s(original)
    if isinstance(other, Geom_ElementarySurface):
        here = surface.Position().Transformed(at.Transformation())
        turn = _turn_between(here, other.Position())

    curves: list[tuple[TopoDS.TopoDS_Edge, list[Geom2d_Curve], float, float]] = []
    seen: set[Edge] = set()
    lowest = float("inf")
    for edge in Shape(face).edges():
        if edge in seen:
            continue
        seen.add(edge)
        # A line where the face meets itself has two curves, the first one for this way.
        way = TopoDS.Edge(edge.wrapped.Oriented(TopAbs_Orientation.TopAbs_FORWARD))
        ways = [way]
        if BRep_Tool.IsClosed_s(way, surface, at):
            ways.append(TopoDS.Edge(way.Reversed()))
        own: list[Geom2d_Curve] = []
        start = end = 0.0
        for it in ways:
            curve, start, end = BRep_Tool.CurveOnSurface_s(it, surface, at)
            own.append(curve)
            for step in range(9):
                angle = curve.Value(start + (end - start) * step / 8).X()
                lowest = min(lowest, angle)
        curves.append((way, own, start, end))
    if not curves:
        return
    rounds = floor((lowest - turn + NEXT_TO_NOTHING) / tau)
    along = -turn - rounds * tau
    if abs(along) < NEXT_TO_NOTHING:
        return

    turned = surface.Copy()
    assert isinstance(turned, Geom_ElementarySurface)
    position = turned.Position()
    turned.SetPosition(position.Rotated(position.Axis(), turn))
    builder = BRep_Builder()
    for way, own, start, end in curves:
        tolerance = BRep_Tool.Tolerance_s(way)
        first, *more = (_moved(curve, along) for curve in own)
        if more:
            builder.UpdateEdge(way, None, None, surface, at, tolerance)
            builder.UpdateEdge(way, first, more[0], turned, at, tolerance)
        else:
            builder.UpdateEdge(way, None, surface, at, tolerance)
            builder.UpdateEdge(way, first, turned, at, tolerance)
        builder.Range(way, turned, at, start, end)
    builder.UpdateFace(face, turned, at, BRep_Tool.Tolerance_s(face))


def _moved(curve: Geom2d_Curve, along: float) -> Geom2d_Curve:
    copy = curve.Translated(gp_Vec2d(along, 0))
    assert isinstance(copy, Geom2d_Curve)
    return copy


def _turn_between(here: gp_Ax3, there: gp_Ax3) -> float:
    """The angle from the line that one is measured from to that of the other. 0 if they
    aren't around the same axis."""
    way = there.Direction()
    if not here.Direction().IsEqual(way, NEXT_TO_NOTHING):
        return 0
    apart = gp_Vec(there.Location(), here.Location())
    if apart.Magnitude() > 1e-7 and gp_Vec(way).Crossed(apart).Magnitude() > 1e-7:
        return 0
    return here.XDirection().AngleWithRef(there.XDirection(), here.Direction())
