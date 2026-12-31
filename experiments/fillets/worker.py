"""Tries fillets and chamfers just as the app does, in a process that may crash.

`trials.py` starts it. It uses the app's own `blending.py`, and adds what that doesn't
tell: where Open CASCADE says it went wrong, and how clean the new corners are.
"""

import importlib.util
import sys
from itertools import pairwise
from math import cos, degrees, radians, sin
from pathlib import Path
from time import perf_counter
from typing import Any

from nanocct import TopoDS
from nanocct.BinTools import BinTools
from nanocct.BRepAdaptor import BRepAdaptor_Curve
from nanocct.BRepFilletAPI import BRepFilletAPI_MakeChamfer, BRepFilletAPI_MakeFillet
from nanocct.BRepTools import BRepTools_WireExplorer
from nanocct.gp import gp_Pnt, gp_Vec
from nanocct.TopAbs import TopAbs_Orientation, TopAbs_ShapeEnum
from nanocct.TopoDS import TopoDS_Edge, TopoDS_Face, TopoDS_Shape

APP = Path(__file__).parents[2] / "engine/src/everydaycad/blending.py"
spec = importlib.util.spec_from_file_location("blending", APP)
assert spec and spec.loader
app = importlib.util.module_from_spec(spec)
sys.modules["blending"] = app
spec.loader.exec_module(app)

SLIVER = 0.1
"""Of the size. A new edge this short is a sliver."""
SLANTS = 8, 60  # degrees
STEP = 0.02
"""Of the size. How far off its line the border of a face has to end, to be a step."""


def answer(job: dict[str, Any], data: bytes) -> tuple[dict[str, Any], bytes]:
    if job["kind"] == "check":
        return {"is_sound": is_sound(app._read(data))}, b""
    start = perf_counter()
    try:
        reply, result = app.carry_out(job, data)
    except app.Failed as failure:
        reply, result = failure.reply, None
    except Exception as error:  # Any of Open CASCADE's
        reply, result = {"why": "failed", "error": str(error)}, None
    ms = (perf_counter() - start) * 1000
    if result is None:
        found = {"why": reply["why"], "edge": reply.get("edge")}
        if reply["why"] == "failed" and not job.get("is_otherwise"):
            found |= {"told": told(job, data)}
        return {**found, "soft": reply.get("can_be_soft", False), "ms": ms}, b""
    before = app._read(data)
    size = min(_wide(before, job["kind"], group) for group in job["groups"])
    near = gp_Pnt(0, 0, 0)
    return {
        "why": None,
        "ms": ms,
        "was": app._volume(before, near),
        "is": app._volume(result, near),
        **corners(before, result, reply, size),
        "corners": reply.get("corners"),
        "became": reply["edges"],
    }, BinTools.Write_s(result)


def _wide(solid: TopoDS_Shape, kind: str, group: dict[str, Any]) -> float:
    """The size, or how wide the new face gets if that is less. Between two faces that
    are nearly flush, a fillet with a large radius is narrow."""
    edges, wide = app.number(solid, app.EDGE), group["size"]
    for index in group["edges"]:
        edge = TopoDS.Edge(edges.FindKey(index + 1))
        middle = gp_Pnt(*_middle(edge))
        beside = [
            TopoDS.Face(face)
            for face in app.each(app.number(solid, app.FACE))
            if app.number(face, app.EDGE).Contains(edge)
        ]
        outs = [app._way_out_at(face, middle) for face in beside]
        if len(outs) == 2 and all(outs):
            half = outs[0].Angle(outs[1]) / 2
            part = sin(half) if kind == "fillet" else cos(half)
            wide = min(wide, 2 * group["size"] * part)
    return wide


def is_sound(shape: TopoDS_Shape) -> bool:
    faces = [*app.each(app.number(shape, app.FACE))]
    try:
        app._check(shape, faces, faces)
    except Exception:  # `Failed`, or any of Open CASCADE's
        return False
    return True


def told(job: dict[str, Any], data: bytes) -> dict[str, Any]:
    """What Open CASCADE knows about its own failure, which the app doesn't ask yet."""
    solid = app._read(data)
    edges = app.number(solid, app.EDGE)
    vertices = app.number(solid, app.VERTEX)
    is_fillet = job["kind"] == "fillet"
    work = (BRepFilletAPI_MakeFillet if is_fillet else BRepFilletAPI_MakeChamfer)(solid)
    start = perf_counter()
    try:
        for group in job["groups"]:
            for index in group["edges"]:
                edge = TopoDS.Edge(edges.FindKey(index + 1))
                if not work.Contour(edge):
                    work.Add(group["size"], edge)
    except Exception:  # Any of Open CASCADE's
        return {"at": "add"}
    try:
        work.Build()
    except Exception as error:  # Any of Open CASCADE's
        return {"at": "thrown", "error": str(error)[:120]}
    ms = (perf_counter() - start) * 1000
    if not is_fillet:  # A chamfer has no such questions.
        return {"at": "done" if work.IsDone() else "chamfer", "ms": ms}
    contours = [work.FaultyContour(at + 1) for at in range(work.NbFaultyContours())]
    return {
        "at": "done"
        if work.IsDone()
        else "corner"
        if work.NbFaultyVertices()
        else "along"
        if contours
        else "nowhere",
        "status": [work.StripeStatus(at).name for at in contours],
        "contours": [
            [
                edges.FindIndex(work.Edge(at, place)) - 1
                for place in range(1, work.NbEdges(at) + 1)
            ]
            for at in contours
        ],
        "vertices": [
            vertices.FindIndex(work.FaultyVertex(at + 1)) - 1
            for at in range(work.NbFaultyVertices())
        ],
        "partly": work.HasResult(),
        "ms": ms,
    }


def corners(
    before: TopoDS_Shape, result: TopoDS_Shape, reply: dict[str, Any], size: float
) -> dict[str, Any]:
    """What is poor about the new edges, though the solid is valid.

    A sliver is a very short one. A step is a short piece in the new border of an old
    face, that goes off at a slant from the line before or after it. What is left of an
    old edge doesn't count, however short.
    """
    known = app.number(before, app.EDGE)
    edges, faces = app.number(result, app.EDGE), app.number(result, app.FACE)
    old = {at for became in reply["faces"] for at in became}
    left = {at + 1 for became in reply["edges"] for at in became}
    slivers: dict[int, float] = {}
    steps: dict[int, float] = {}
    for number, shape in enumerate(app.each(faces)):
        face = TopoDS.Face(shape)
        for loop in _loops(face):
            for place, (edge, way) in enumerate(loop):
                length, at = _length(edge), edges.FindIndex(edge)
                if known.Contains(edge) or at in left or length >= size / 2:
                    continue
                if length < SLIVER * size:
                    slivers[at] = length
                if len(loop) < 3 or number not in old:
                    continue
                before_it, after = loop[place - 1], loop[(place + 1) % len(loop)]
                for one, two in ((before_it, (edge, way)), ((edge, way), after)):
                    turn = abs(_turn(face, one, two))
                    if SLANTS[0] < turn < SLANTS[1]:
                        off = length * sin(radians(turn))
                        if off > STEP * size:
                            steps[at] = max(steps.get(at, 0), off)
    return {
        "slivers": sorted(round(it, 5) for it in slivers.values()),
        "steps": sorted(round(it, 5) for it in steps.values()),
        "where": [_middle(edges.FindKey(at)) for at in {**slivers, **steps}],
    }


type Way = tuple[TopoDS_Edge, bool]
"""An edge, and whether a loop follows it from its first end."""


def _loops(face: TopoDS_Face) -> list[list[Way]]:
    """The edges around a face, in order, with the face on the left."""
    face = TopoDS.Face(face.Oriented(TopAbs_Orientation.TopAbs_FORWARD))
    found = []
    wires = app.number(face, TopAbs_ShapeEnum.TopAbs_WIRE)
    for wire in app.each(wires):
        loop = []
        walk = BRepTools_WireExplorer(TopoDS.Wire(wire), face)
        while walk.More():
            edge = walk.Current()
            if not app.BRep_Tool.Degenerated_s(edge) and _length(edge) > 1e-6:
                forward = walk.Orientation() == TopAbs_Orientation.TopAbs_FORWARD
                loop.append((edge, forward))
            walk.Next()
        found.append(loop)
    return found


def _turn(face: TopoDS_Face, one: Way, two: Way) -> float:
    """By how many degrees the border turns from one edge to the next, to the left."""
    came, _ = _way(one[0], not one[1])
    goes, place = _way(two[0], two[1])
    came.Reverse()
    if came.Magnitude() < 1e-12 or goes.Magnitude() < 1e-12:
        return 0
    out = app._way_out_at(face, place)
    if out is None:
        return 0
    turn = degrees(came.Angle(goes))
    return turn if came.Crossed(goes).Dot(out) > 0 else -turn


def _middle(edge: TopoDS_Shape) -> list[float]:
    curve = BRepAdaptor_Curve(TopoDS.Edge(edge))
    at = curve.Value((curve.FirstParameter() + curve.LastParameter()) / 2)
    return [round(it, 4) for it in (at.X(), at.Y(), at.Z())]


def _length(edge: TopoDS_Shape) -> float:
    curve = BRepAdaptor_Curve(TopoDS.Edge(edge))
    start, end = curve.FirstParameter(), curve.LastParameter()
    places = [curve.Value(start + (end - start) * at / 8) for at in range(9)]
    return sum(a.Distance(b) for a, b in pairwise(places))


def _way(edge: TopoDS_Shape, is_first: bool) -> tuple[gp_Vec, gp_Pnt]:
    """The way it leaves one of its ends, and that end."""
    curve = BRepAdaptor_Curve(TopoDS.Edge(edge))
    start, end = curve.FirstParameter(), curve.LastParameter()
    if not is_first:
        start, end = end, start
    at = curve.Value(start)
    return gp_Vec(at, curve.Value(start + (end - start) * 0.02)), at


if __name__ == "__main__":
    app._answer = answer
    app.main()
