"""Rounds and bevels edges, hollows solids out, and checks the result, in a process of
its own.

Open CASCADE can crash or never finish on ordinary shapes when it does this, and nothing
in Python can stop that. Here it only takes this process along, and `blend.py` or
`shell.py` can say where it was.

It is started as a plain file, so it can't import anything else of ours, and it loads
only the few libraries it needs. Each job is one line of JSON and a solid, and so is
each reply. Faces, edges and corners are numbered as `TopExp` finds them, from 0.
"""

import faulthandler
import io
import json
import os
import sys
from collections.abc import Collection, Iterable, Iterator
from dataclasses import dataclass
from functools import cached_property
from itertools import combinations
from math import dist, hypot, sqrt, sumprod
from typing import Any, BinaryIO

from nanocct import TopoDS
from nanocct.BinTools import BinTools
from nanocct.Bnd import Bnd_Box
from nanocct.BRep import BRep_Builder, BRep_Tool
from nanocct.BRepAdaptor import (
    BRepAdaptor_Curve,
    BRepAdaptor_Curve2d,
    BRepAdaptor_Surface,
)
from nanocct.BRepBndLib import BRepBndLib
from nanocct.BRepBuilderAPI import BRepBuilderAPI_MakeVertex
from nanocct.BRepCheck import BRepCheck_Analyzer
from nanocct.BRepClass import BRepClass_FaceClassifier
from nanocct.BRepClass3d import BRepClass3d_SolidClassifier
from nanocct.BRepExtrema import BRepExtrema_DistShapeShape, BRepExtrema_SupportType
from nanocct.BRepFilletAPI import BRepFilletAPI_MakeChamfer, BRepFilletAPI_MakeFillet
from nanocct.BRepGProp import BRepGProp
from nanocct.BRepLProp import BRepLProp_SLProps
from nanocct.BRepOffset import BRepOffset_MakeOffset, BRepOffset_Mode
from nanocct.BRepTools import BRepTools
from nanocct.ChFi3d import ChFi3d
from nanocct.ChFiDS import ChFiDS_TypeOfConcavity as Bend
from nanocct.Geom import (
    Geom_BezierCurve,
    Geom_BSplineCurve,
    Geom_BSplineSurface,
    Geom_Curve,
    Geom_OffsetSurface,
    Geom_Plane,
    Geom_RectangularTrimmedSurface,
    Geom_Surface,
    Geom_SurfaceOfLinearExtrusion,
    Geom_SurfaceOfRevolution,
    Geom_ToroidalSurface,
    Geom_TrimmedCurve,
)
from nanocct.Geom2d import (
    Geom2d_BezierCurve,
    Geom2d_BSplineCurve,
    Geom2d_Curve,
    Geom2d_Line,
    Geom2d_TrimmedCurve,
)
from nanocct.Geom2dConvert import Geom2dConvert
from nanocct.GeomAbs import GeomAbs_CurveType, GeomAbs_JoinType, GeomAbs_SurfaceType
from nanocct.GeomAPI import GeomAPI, GeomAPI_ProjectPointOnSurf
from nanocct.GeomConvert import GeomConvert
from nanocct.gp import gp_Dir, gp_Dir2d, gp_Lin, gp_Pnt, gp_Pnt2d, gp_Vec
from nanocct.GProp import GProp_GProps
from nanocct.IntCurvesFace import IntCurvesFace_ShapeIntersector
from nanocct.Message import Message
from nanocct.NCollection import (
    NCollection_IndexedMap__TopoDS_Shape__TopTools_ShapeMapHasher as Numbered,
)
from nanocct.STEPControl import (
    STEPControl_Reader,
    STEPControl_StepModelType,
    STEPControl_Writer,
)
from nanocct.TopAbs import TopAbs_Orientation, TopAbs_ShapeEnum, TopAbs_State
from nanocct.TopExp import TopExp
from nanocct.TopLoc import TopLoc_Location
from nanocct.TopoDS import (
    TopoDS_Edge,
    TopoDS_Face,
    TopoDS_Shape,
    TopoDS_Shell,
    TopoDS_Solid,
    TopoDS_Vertex,
)

FACE = TopAbs_ShapeEnum.TopAbs_FACE
EDGE = TopAbs_ShapeEnum.TopAbs_EDGE
VERTEX = TopAbs_ShapeEnum.TopAbs_VERTEX
SHELL = TopAbs_ShapeEnum.TopAbs_SHELL
SOLID = TopAbs_ShapeEnum.TopAbs_SOLID

LOOSE = 1e-3
"""mm. How far apart things that should meet can be. Good results are below 1e-4, and
the ones that Open CASCADE wrongly calls valid were above 4e-3."""
UNEVEN = 0.01
"""How much of its size a bevel can get wider or narrower along the edge."""
MOVED = 1e-4
"""mm. How far saving and reopening may move the faces, on average."""

type Reply = dict[str, Any]


class Failed(Exception):
    def __init__(self, why: str, edge: int | None = None, **more: Any) -> None:
        super().__init__(why)
        self.reply: Reply = {"why": why, "edge": edge, **more}


def number(shape: TopoDS_Shape, kind: TopAbs_ShapeEnum) -> Numbered:
    found = Numbered()
    TopExp.MapShapes_s(shape, kind, found)
    return found


def each(numbered: Numbered) -> Iterator[TopoDS_Shape]:
    return (numbered.FindKey(at) for at in range(1, numbered.Extent() + 1))


def carry_out(job: dict[str, Any], data: bytes) -> tuple[Reply, TopoDS_Shape]:
    if job["kind"] == "shell":
        return hollow(job, _read(data))
    if job["kind"] == "check":
        return _look_over(job, _read(data))
    if job.get("is_only_runs"):
        solid = _read(data)
        return {"runs": _all_runs(job, solid)}, TopoDS_Shape()
    reply, result = _carry_out(job, data)
    return {**reply, "runs": _all_runs(job, _read(data))}, result


def _all_runs(job: dict[str, Any], solid: TopoDS_Shape) -> list[list[list[int]]]:
    """All edges that each group goes along, as they run on into each other. Each run
    is in the order in which it goes. Nothing is made for this, only looked up."""
    owner: dict[int, int] = {}
    edges = number(solid, EDGE)
    is_fillet = job["kind"] == "fillet"
    work = (BRepFilletAPI_MakeFillet if is_fillet else BRepFilletAPI_MakeChamfer)(solid)
    found: list[list[list[int]]] = []
    for place, group in enumerate(job["groups"]):
        runs: list[list[int]] = []
        for index in group["edges"]:
            edge = TopoDS.Edge(edges.FindKey(index + 1))
            if contour := work.Contour(edge):
                if owner.get(contour) != place:
                    raise Failed("clash", index)
                continue
            try:
                work.Add(group["size"], edge)
            except Exception:  # Any of Open CASCADE's, as beside a curve that stands
                runs.append([index])  # still at its end. Then it is on its own.
                continue
            if contour := work.Contour(edge):
                owner[contour] = place
                count = work.NbEdges(contour)
                along = [work.Edge(contour, at) for at in range(1, count + 1)]
                runs.append([edges.FindIndex(it) - 1 for it in along])
        found.append(runs)
    return found


def _look_over(job: dict[str, Any], solid: TopoDS_Shape) -> tuple[Reply, TopoDS_Shape]:
    """The checks of a blend, for a solid that booleans put together from some."""
    faces = list(each(number(solid, FACE)))
    touched = [faces[at] for at in job["touched"]]
    _check(solid, touched, [faces[at] for at in job["made"]])
    return {}, TopoDS_Shape()


def _carry_out(job: dict[str, Any], data: bytes) -> tuple[Reply, TopoDS_Shape]:
    if job.get("is_soft"):
        return _blend_soft(job, data)
    if job.get("is_otherwise"):
        return _blend_otherwise(job, data)
    try:
        return blend(job, _read(data))
    except Failed as failure:
        failure.reply["can_be_soft"] = _can_be_soft(data)
        raise


def _can_be_soft(data: bytes) -> bool:
    try:
        # What the smallest one can't do, the others can't either.
        solid = _read(data)
        _give_back(solid)
        return _soften(solid, min(HAIRS)) is not None
    except Exception:  # Any of Open CASCADE's
        return False


def _blend_soft(job: dict[str, Any], data: bytes) -> tuple[Reply, TopoDS_Shape]:
    """On a copy whose curves without a handle end a tiny bit differently."""
    reason = Failed("failed")
    for hair in HAIRS:
        try:
            solid = _read(data)
            _give_back(solid)
            changed = _soften(solid, hair)
            if changed is not None:
                return blend(job, solid, changed)
        except Failed as failure:
            if failure.reply["why"] == "uneven":
                reason = failure
        except Exception:  # Any of Open CASCADE's. Another amount may do.
            continue
    raise reason


def _read(data: bytes) -> TopoDS_Shape:
    solid = TopoDS_Shape()
    BinTools.Read_s(solid, io.BytesIO(data))
    return solid


def blend(
    job: dict[str, Any], solid: TopoDS_Shape, changed: Numbered | None = None
) -> tuple[Reply, TopoDS_Shape]:
    """`changed` are the faces that `_soften` changed, if it did."""
    edges = number(solid, EDGE)
    if edges.Extent() != job["edges"]:
        raise RuntimeError("the solid came through differently")
    picked = {edge for group in job["groups"] for edge in group["edges"]}
    if (cusp := _cusp(solid, edges, picked)) is not None:
        raise Failed("touching", cusp)

    is_fillet = job["kind"] == "fillet"
    make = BRepFilletAPI_MakeFillet if is_fillet else BRepFilletAPI_MakeChamfer
    work = make(solid)
    owner: dict[int, int] = {}  # which group each contour is of
    owner_before: dict[int, int] = {}  # and each edge that was picked
    for place, group in enumerate(job["groups"]):
        for index in group["edges"]:
            edge = TopoDS.Edge(edges.FindKey(index + 1))
            if owner_before.setdefault(index, place) != place:
                raise Failed("twice", index)
            if contour := work.Contour(edge):  # It goes on from one before it.
                if owner[contour] != place:
                    raise Failed("clash", index)
                continue
            try:
                work.Add(group["size"], edge)
            except Exception as error:  # Any of Open CASCADE's
                raise Failed("failed") from error
            if not work.Contour(edge):
                raise Failed("smooth", index)
            owner[work.NbContours()] = place
    try:
        work.Build()
    except Exception as error:  # Any of Open CASCADE's
        raise Failed("failed") from error
    if not work.IsDone():
        raise Failed("failed")

    result = work.Shape()
    faces, news = number(solid, FACE), number(result, FACE)
    new_edges = number(result, EDGE)
    reply: Reply = {
        "faces": [_became(work, face, news) for face in each(faces)],
        "edges": [_became(work, edge, new_edges) for edge in each(edges)],
        "by_edge": _made(work, edges, news),
        "by_corner": _made(work, number(solid, VERTEX), news),
    }
    if _swallows(work, faces, reply["faces"]):
        raise Failed("swallows")
    if changed is not None:
        for face in each(news):
            if _make_free(TopoDS.Face(face)):
                changed.Add(face)
    kept = {
        news.FindIndex(face)
        for face in each(faces)
        if changed is None or not changed.Contains(face)
    }
    touched = [face for at, face in enumerate(each(news), 1) if at not in kept]
    old = {at for became in reply["faces"] for at in became}
    made = [face for at, face in enumerate(each(news)) if at not in old]
    _check(result, touched, made)
    if not is_fillet and _uneven(edges, faces, reply, news):
        raise Failed("uneven")
    return reply, result


def _became(work: Any, old: TopoDS_Shape, news: Numbered) -> list[int]:
    # `IsDeleted` can't be asked: it says yes for what was left alone.
    pieces = list(work.Modified(old)) or [old]
    return sorted({at - 1 for it in pieces if (at := news.FindIndex(it))})


def _made(work: Any, olds: Numbered, news: Numbered) -> list[tuple[int, list[int]]]:
    found: list[tuple[int, list[int]]] = []
    for place, old in enumerate(each(olds)):
        made = {at - 1 for it in work.Generated(old) if (at := news.FindIndex(it))}
        if made:
            found.append((place, sorted(made)))
    return found


def _swallows(work: Any, faces: Numbered, became: list[list[int]]) -> bool:
    """Whether a face is gone that isn't at any of the edges.

    A large blend can run over a whole boss. Open CASCADE then leaves the boss out, as
    if it had never been there.
    """
    if all(became):
        return False
    beside = Numbered()
    for contour in range(1, work.NbContours() + 1):
        for place in range(1, work.NbEdges(contour) + 1):
            TopExp.MapShapes_s(work.Edge(contour, place), VERTEX, beside)
    return any(
        not pieces
        and not any(beside.Contains(corner) for corner in each(number(face, VERTEX)))
        for face, pieces in zip(each(faces), became, strict=True)
    )


def _uneven(edges: Numbered, faces: Numbered, reply: Reply, news: Numbered) -> bool:
    """Whether a bevel gets wider along its edge.

    On what was turned by most of a turn, between two cones, Open CASCADE makes one that
    drifts, by up to a quarter of its size. Next to a straight edge it doesn't.
    """
    for place, made in reply["by_edge"]:
        edge = TopoDS.Edge(edges.FindKey(place + 1))
        if BRepAdaptor_Curve(edge).GetType() == GeomAbs_CurveType.GeomAbs_Line:
            continue
        beside = Numbered()
        for face, became in zip(each(faces), reply["faces"], strict=True):
            if number(face, EDGE).Contains(edge):
                for at in became:
                    TopExp.MapShapes_s(news.FindKey(at + 1), EDGE, beside)
        for at in made:
            for border in each(number(news.FindKey(at + 1), EDGE)):
                if not beside.Contains(border):
                    continue
                far = _how_far(TopoDS.Edge(border), edge)
                if far and max(far) - min(far) > max(LOOSE, max(far) * UNEVEN):
                    return True
    return False


def _how_far(border: TopoDS_Edge, edge: TopoDS_Edge) -> list[float]:
    """From places along a border to the edge, wherever they are beside it."""
    curve = BRepAdaptor_Curve(border)
    start, end = curve.FirstParameter(), curve.LastParameter()
    far: list[float] = []
    for step in range(9):
        place = curve.Value(start + (end - start) * step / 8)
        apart = BRepExtrema_DistShapeShape(
            BRepBuilderAPI_MakeVertex(place).Vertex(), edge
        )
        if not apart.IsDone():
            continue
        if apart.SupportTypeShape2(1) == BRepExtrema_SupportType.BRepExtrema_IsOnEdge:
            far.append(apart.Value())
    return far


def _cusp(solid: TopoDS_Shape, edges: Numbered, picked: set[int]) -> int | None:
    """A picked edge with an end where two edges leave in the same direction.

    Two walls only just touch there, so there is nothing to round. Open CASCADE doesn't
    notice, and may never finish.

    An inner and an outer edge are no such walls. They are where an earlier fillet ends,
    which Open CASCADE can go on from.
    """
    ends: dict[int, int] = {}
    corners = number(solid, VERTEX)
    for index in picked:
        for vertex in each(number(edges.FindKey(index + 1), VERTEX)):
            ends[corners.FindIndex(vertex)] = index
    leaving: dict[int, list[tuple[gp_Vec, TopoDS_Edge]]] = {}
    for shape in each(edges):
        edge = TopoDS.Edge(shape)
        if BRep_Tool.Degenerated_s(edge):
            continue
        first, last = TopExp.FirstVertex_s(edge), TopExp.LastVertex_s(edge)
        for vertex, sign in ((first, 1), (last, -1)):
            at = corners.FindIndex(vertex)
            if at in ends:
                leaving.setdefault(at, []).append((_way(edge, sign), edge))
    faces = number(solid, FACE)
    for at, ways in leaving.items():
        for (way, edge), (other_way, other) in combinations(ways, 2):
            if way.Dot(other_way) > 1 - 1e-8:
                kinds = {_bend(edge, faces), _bend(other, faces)}
                if kinds != {Bend.ChFiDS_Concave, Bend.ChFiDS_Convex}:
                    return ends[at]
    return None


def _bend(edge: TopoDS_Edge, faces: Numbered) -> Bend:
    """Whether it is an inner edge or an outer one, if either."""
    beside = [it for it in each(faces) if number(it, EDGE).Contains(edge)]
    if len(beside) != 2:
        return Bend.ChFiDS_Other
    one, other = map(TopoDS.Face, beside)
    return ChFi3d.DefineConnectType_s(edge, one, other, 1e-3, True)


def _way(edge: TopoDS_Edge, sign: int) -> gp_Vec:
    curve = BRepAdaptor_Curve(edge)
    at, way = gp_Pnt(), gp_Vec()
    curve.D1(curve.FirstParameter() if sign > 0 else curve.LastParameter(), at, way)
    size = way.Magnitude()
    return way.Multiplied(sign / size) if size > 1e-12 else way


# Another way to the same result. Open CASCADE follows edges that run on into each other
# from the one it is given, in the direction of that one. It can fail in one direction
# and do the same edges in the other. Where several of those meet, it can depend on
# which one it is given first. It can also fail at edges that are apart from each other,
# although it can do them one after another.


@dataclass(frozen=True)
class _Run:
    """Edges that run on into each other, and get the same size."""

    size: float
    edges: tuple[int, ...]
    """In the order that Open CASCADE follows them."""
    is_closed: bool
    start: int
    """The one that Open CASCADE is given."""
    other_start: int | None
    """One that makes it go the other way along them, if there is one."""


def _blend_otherwise(job: dict[str, Any], data: bytes) -> tuple[Reply, TopoDS_Shape]:
    """After `blend` failed. The reply is as if it had been done at once.

    Whether it works doesn't depend on the order in which the edges were picked."""
    solid = _read(data)
    runs = _runs(job, solid)
    apart = _apart_from_each_other(solid, runs)
    try:
        failed = [(run, run.start) for run in runs]
        return _blend_at_once(job["kind"], data, apart, failed)
    except Failed:
        if len(apart) == 1:
            raise
        reply, result = _in_halves(job["kind"], data, apart)
    # With hardly any room between them, the first one can be in the way of the next.
    other_reply, other = _in_turn(job["kind"], data, apart[::-1])
    if not _is_alike(reply, result, other_reply, other):
        raise Failed("crosses")
    return reply, result


def _runs(job: dict[str, Any], solid: TopoDS_Shape) -> list[_Run]:
    edges = number(solid, EDGE)
    is_fillet = job["kind"] == "fillet"
    work = (BRepFilletAPI_MakeFillet if is_fillet else BRepFilletAPI_MakeChamfer)(solid)
    runs: list[_Run] = []
    for group in job["groups"]:
        for start in group["edges"]:
            edge = TopoDS.Edge(edges.FindKey(start + 1))
            if work.Contour(edge):
                continue
            work.Add(group["size"], edge)
            contour = work.Contour(edge)
            if not contour:
                raise Failed("failed")
            ways: dict[int, TopAbs_Orientation] = {}
            for place in range(1, work.NbEdges(contour) + 1):
                one = work.Edge(contour, place)
                ways[edges.FindIndex(one) - 1] = one.Orientation()
            others = [at for at, way in ways.items() if way != ways[start]]
            other = others[0] if others else None
            closed = work.Closed(contour)
            runs.append(_Run(group["size"], (*ways,), closed, start, other))
    return runs


def _apart_from_each_other(solid: TopoDS_Shape, runs: list[_Run]) -> list[list[_Run]]:
    """Those that share a corner stay together, as it matters which of them is first."""
    edges, corners = number(solid, EDGE), number(solid, VERTEX)
    sets: list[tuple[list[_Run], set[int]]] = []
    for run in runs:
        together, touched = [run], set[int]()
        for at in run.edges:
            for corner in each(number(edges.FindKey(at + 1), VERTEX)):
                touched.add(corners.FindIndex(corner))
        for other in [it for it in sets if it[1] & touched]:
            sets.remove(other)
            together = other[0] + together
            touched |= other[1]
        sets.append((together, touched))
    found = [sorted(together, key=lambda run: min(run.edges)) for together, _ in sets]
    return sorted(found, key=lambda together: min(together[0].edges))


def _in_turn(
    kind: str, data: bytes, sets: list[list[_Run]]
) -> tuple[Reply, TopoDS_Shape]:
    """All at once if that works, and otherwise one half after the other."""
    try:
        return _blend_at_once(kind, data, sets)
    except Failed:
        if len(sets) == 1:
            raise
    return _in_halves(kind, data, sets)


def _blend_at_once(
    kind: str,
    data: bytes,
    sets: list[list[_Run]],
    failed: list[tuple[_Run, int]] | None = None,
) -> tuple[Reply, TopoDS_Shape]:
    """`failed` is the way that is known not to work."""
    way: list[tuple[_Run, int]] = []
    back: list[tuple[_Run, int]] = []
    for run in (run for together in sets for run in together):
        starts = run.start, run.start if run.other_start is None else run.other_start
        # In the same direction, whichever edge of it was picked.
        first, other = starts if run.edges[0] <= run.edges[-1] else starts[::-1]
        way.append((run, first))
        back.append((run, other))
    ways = [way]
    if len(sets) == 1:
        ways += [it for it in (back, way[::-1], back[::-1]) if it not in ways]
    for it in ways:
        if it == failed:
            continue
        try:
            return _blend_runs(kind, _read(data), it)
        except Exception:  # Any of Open CASCADE's too
            continue
    raise Failed("failed")


def _in_halves(
    kind: str, data: bytes, sets: list[list[_Run]]
) -> tuple[Reply, TopoDS_Shape]:
    half = len(sets) // 2
    first, between = _in_turn(kind, data, sets[:half])
    became = first["edges"]
    later: list[list[_Run]] = []
    for together in sets[half:]:
        if any(len(became[at]) != 1 for run in together for at in run.edges):
            raise Failed("failed")
        later.append(
            [
                _Run(
                    run.size,
                    tuple(became[at][0] for at in run.edges),
                    run.is_closed,
                    became[run.start][0],
                    None if run.other_start is None else became[run.other_start][0],
                )
                for run in together
            ]
        )
    second, result = _in_turn(kind, BinTools.Write_s(between), later)
    return _as_one(first, second), result


def _is_alike(
    reply: Reply, result: TopoDS_Shape, other_reply: Reply, other: TopoDS_Shape
) -> bool:
    """Whether the same edges and corners became the same faces."""
    faces, others = number(result, FACE), number(other, FACE)
    if faces.Extent() != others.Extent():
        return False

    def sizes(found: Numbered, made: list[int]) -> list[float]:
        return sorted(_area(found.FindKey(at + 1))[1] for at in made)

    for what in ("by_edge", "by_corner"):
        here, there = dict(reply[what]), dict(other_reply[what])
        if here.keys() != there.keys():
            return False
        for at, made in here.items():
            own, its = sizes(faces, made), sizes(others, there[at])
            if len(own) != len(its) or any(
                abs(a - b) > ALIKE * max(a, b) for a, b in zip(own, its, strict=True)
            ):
                return False
    return True


def _blend_runs(
    kind: str, solid: TopoDS_Shape, way: list[tuple[_Run, int]]
) -> tuple[Reply, TopoDS_Shape]:
    """In this order, and each from that edge of it."""
    job = {
        "kind": kind,
        "groups": [{"size": run.size, "edges": [start]} for run, start in way],
        "edges": number(solid, EDGE).Extent(),
    }
    # What was done before mustn't make one of them run on any further.
    if [{*it.edges} for it in _runs(job, solid)] != [{*it.edges} for it, _ in way]:
        raise Failed("failed")
    reply, result = blend(job, solid)
    for run, start in way:
        if start != run.start:
            _credit_as_usual(run, reply, solid, result)
    corners = number(result, VERTEX)
    reply["corners"] = [
        corners.FindIndex(corner) - 1 for corner in each(number(solid, VERTEX))
    ]
    return reply, result


EXACT = {
    GeomAbs_SurfaceType.GeomAbs_Plane,
    GeomAbs_SurfaceType.GeomAbs_Cylinder,
    GeomAbs_SurfaceType.GeomAbs_Cone,
    GeomAbs_SurfaceType.GeomAbs_Sphere,
    GeomAbs_SurfaceType.GeomAbs_Torus,
}
ALIKE = 1e-3
"""How much of its size a face can differ, as Open CASCADE only comes close to some."""
CUT_BACK = 1e-4
"""mm. What Open CASCADE takes for the same place along the edges."""


def _credit_as_usual(
    run: _Run, reply: Reply, solid: TopoDS_Shape, result: TopoDS_Shape
) -> None:
    """Make `by_edge` say what it would if these edges had been followed the usual way,
    as names come from that.

    Where a new face is exact, such as a cylinder, Open CASCADE makes it for one edge.
    What is in between, it does in one stretch, which can begin and end a bit inside of
    those edges. It then says that what belongs to the last edge of a stretch came from
    the one before that. The other way, the last one is the first one.
    """
    made: dict[int, list[int]] = dict(reply["by_edge"])
    faces, edges = number(result, FACE), number(solid, EDGE)

    def face(at: int) -> TopoDS_Face:
        return TopoDS.Face(faces.FindKey(at + 1))

    def edge(at: int) -> TopoDS_Edge:
        return TopoDS.Edge(edges.FindKey(at + 1))

    exact: dict[int, list[int]] = {}
    free: dict[int, list[int]] = {}
    for at in run.edges:
        for new in made.pop(at, []):
            is_exact = BRepAdaptor_Surface(face(new)).GetType() in EXACT
            (exact if is_exact else free).setdefault(at, []).append(new)
    usual = {at: set(own) for at, own in exact.items()}
    # A closed one is cut somewhere, and that depends on where it starts.
    if free and run.is_closed:
        raise Failed("failed")

    def between(at: int, beside: int) -> gp_Pnt:
        corner = TopoDS_Vertex()
        if not TopExp.CommonVertex_s(edge(at), edge(beside), corner):
            raise Failed("failed")
        return BRep_Tool.Pnt_s(corner)

    def is_cut_back(at: int, beside: int) -> bool:
        """Whether the exact faces of this edge end before it meets the next one."""
        corner = between(at, beside)
        ends = [
            _along([edge(at)], place)[1].Distance(corner)
            for new in exact[at]
            for place in _corners(face(new))
        ]
        return min(ends) > CUT_BACK

    stretches: list[list[int]] = [[]]
    for before, at, after in zip(
        (None, *run.edges), run.edges, (*run.edges[1:], None), strict=False
    ):
        if at not in exact:
            stretches[-1].append(at)
            continue
        if before is not None and is_cut_back(at, before):
            stretches[-1].append(at)
        stretches.append([])
        if after is not None and is_cut_back(at, after):
            stretches[-1].append(at)

    for stretch in stretches:
        if len(stretch) == 1:
            [at] = stretch
            usual.setdefault(at, set()).update(free.pop(at, []))
        for place, at in enumerate(stretch[1:], 1):
            for new in free.pop(at, []):
                own = {place}
                if place == 1:  # It can be of the first one, or of both.
                    two = [edge(stretch[0]), edge(at)]
                    corner = between(stretch[0], at)
                    feet = [_along(two, it) for it in _corners(face(new))]
                    own = {
                        which for which, it in feet if it.Distance(corner) > CUT_BACK
                    }
                if not own:
                    raise Failed("failed")
                for which in own:
                    said = stretch[min(which, len(stretch) - 2)]
                    usual.setdefault(said, set()).add(new)
    if free:  # So it isn't as said above.
        raise Failed("failed")
    made |= {at: sorted(own) for at, own in usual.items() if own}
    reply["by_edge"] = sorted(made.items())


def _corners(face: TopoDS_Face) -> list[gp_Pnt]:
    return [BRep_Tool.Pnt_s(TopoDS.Vertex(it)) for it in each(number(face, VERTEX))]


def _along(edges: list[TopoDS_Edge], place: gp_Pnt) -> tuple[int, gp_Pnt]:
    """Which of these edges is nearest to a place, and where on it that is."""
    corner = BRepBuilderAPI_MakeVertex(place).Vertex()
    found = [BRepExtrema_DistShapeShape(corner, edge) for edge in edges]
    far = [it.Value() for it in found]
    nearest = far.index(min(far))
    return nearest, found[nearest].PointOnShape2(1)


def _as_one(first: Reply, second: Reply) -> Reply:
    """What the second one did to what came of the first one, told as one."""

    def through(places: list[int], became: list[list[int]]) -> list[int]:
        return sorted({after for at in places for after in became[at]})

    def before(what: str, olds: list[list[int]]) -> list[tuple[int, list[int]]]:
        """What the second one made, by the numbers from before the first one."""
        was = {at: place for place, news in enumerate(olds) for at in news}
        if any(at not in was for at, _ in second[what]):
            raise Failed("failed")
        return [(was[at], made) for at, made in second[what]]

    def both(what: str, olds: list[list[int]]) -> list[tuple[int, list[int]]]:
        made = [(at, through(news, second["faces"])) for at, news in first[what]]
        if not all(news for _, news in made):
            raise Failed("swallows")
        return sorted(made + before(what, olds))

    corners = [[at] if at >= 0 else [] for at in first["corners"]]
    return {
        "faces": [through(news, second["faces"]) for news in first["faces"]],
        "edges": [through(news, second["edges"]) for news in first["edges"]],
        "by_edge": both("by_edge", first["edges"]),
        "by_corner": both("by_corner", corners),
        "corners": [
            second["corners"][at] if at >= 0 else -1 for at in first["corners"]
        ],
    }


# Curves that end without a handle. Those are infinitely bent there, and stand still, so
# Open CASCADE can't round or bevel anything beside such an end. If it failed, they
# get an end that is a tiny bit different, and it is tried again.

HAIRS = 1e-4, 3e-5, 1e-5, 1e-6
"""mm. How far from a straight line the last bit of a curve gets that is given an even
bend. Which one works is a matter of luck. On 120 rims of random outlines, each of these
did about 95, and one of them did 116."""
NUDGE = 1e-6  # mm. For a curve that can't have that, such as one beside a slanted side.
CHANGED = 1e-5
"""mm. How far apart an edge and a face can be where one was changed. An even bend moves
a curve by less than a tenth of the first of `HAIRS`."""
STILL = 1e-9  # mm
SLANT = 1e-6  # mm

type Place = tuple[float, ...]
type Curve = Geom_BSplineCurve | Geom2d_BSplineCurve


@dataclass(frozen=True)
class _Ending:
    """What to change about a curve, so that it doesn't stand still at one end."""

    is_last: bool
    knot: float | None
    """Where its last bit starts. That gets an even bend, or without it only a nudge."""


def _soften(solid: TopoDS_Shape, hair: float) -> Numbered | None:
    """Changes the curves of this solid that end without a handle, and what is on them.
    Gives the faces with such a curve, or None, without changing anything, if there are
    none, or if it can't be done."""
    edges, faces = number(solid, EDGE), number(solid, FACE)
    stiff = _stiff(edges, faces)
    axes = _axes(edges, faces)
    kept: dict[int, set[bool]] = {}  # the ends of each that stay as they are
    found: dict[int, tuple[Geom_BSplineCurve, TopLoc_Location]] = {}
    for at, shape in enumerate(each(edges)):
        edge = TopoDS.Edge(shape)
        if BRep_Tool.Degenerated_s(edge):
            continue
        place = TopLoc_Location()
        curve, start, end = BRep_Tool.Curve_s(edge, place)
        spline = _as_spline(curve)
        if not spline:
            continue
        kept[at] = _ends_on(spline, axes.get(at, []), place)
        if endings := _endings(spline, 0 if at in stiff else hair, kept[at]):
            if any(it.knot and _is_cut_in(it, spline, (start, end)) for it in endings):
                return None
            found[at] = spline, place
    if not found:
        return None
    changed_faces = Numbered()
    sides: dict[int, tuple[Geom_Surface, TopLoc_Location]] = {}
    lines: list[tuple[TopoDS_Edge, Geom2d_BSplineCurve, TopoDS_Face]] = []
    for at, shape in enumerate(each(faces)):
        face = TopoDS.Face(shape)
        beside = [TopoDS.Edge(it) for it in each(number(face, EDGE))]
        bare = [it for it in beside if edges.FindIndex(it) - 1 in found]
        if bare:
            changed_faces.Add(face)
        place = TopLoc_Location()
        surface = BRep_Tool.Surface_s(face, place)
        if isinstance(surface, Geom_Plane):
            for edge in bare:
                flat, *_ = BRep_Tool.CurveOnSurface_s(edge, face)
                line = _as_flat_spline(flat)
                number_of = edges.FindIndex(edge) - 1
                own = 0 if number_of in stiff else hair
                if not line or not (endings := _endings(line, own, kept[number_of])):
                    return None
                for ending in endings:
                    _change(line, ending)
                lines.append((edge, line, face))
        elif changed := _soft_side(
            surface, 0 if any(edges.FindIndex(it) - 1 in stiff for it in bare) else hair
        ):
            sides[at] = changed, place
            changed_faces.Add(face)
        elif bare:
            return None
    builder = BRep_Builder()
    for at, (spline, place) in found.items():
        for ending in _endings(spline, 0 if at in stiff else hair, kept[at]):
            _change(spline, ending)
        builder.UpdateEdge(TopoDS.Edge(edges.FindKey(at + 1)), spline, place, CHANGED)
    for edge, line, face in lines:
        builder.UpdateEdge(edge, line, face, CHANGED)
    for at, (surface, place) in sides.items():
        face = TopoDS.Face(faces.FindKey(at + 1))
        _put_on(face, surface, place, CHANGED)
        for vertex in each(number(face, VERTEX)):
            builder.UpdateVertex(TopoDS.Vertex(vertex), CHANGED)
    return changed_faces


def _give_back(solid: TopoDS_Shape) -> None:
    """Where a cut went on past a flat face, Open CASCADE works out the edge there
    again, as another curve that is close to the one of the side. This gives it that of
    the side, so that both can be changed in the same way."""
    edges, faces = number(solid, EDGE), number(solid, FACE)
    flat: dict[int, tuple[TopoDS_Face, Geom_Plane, TopLoc_Location]] = {}
    sides: list[tuple[TopoDS_Face, Geom_SurfaceOfLinearExtrusion, TopLoc_Location]] = []
    for shape in each(faces):
        face, place = TopoDS.Face(shape), TopLoc_Location()
        surface = BRep_Tool.Surface_s(face, place)
        if isinstance(surface, Geom_RectangularTrimmedSurface):
            surface = surface.BasisSurface()
        if isinstance(surface, Geom_SurfaceOfLinearExtrusion):
            sides.append((face, surface, place))
        elif isinstance(surface, Geom_Plane):
            for edge in each(number(face, EDGE)):
                flat[edges.FindIndex(edge)] = face, surface, place
    builder = BRep_Builder()
    for face, surface, place in sides:
        curve = _as_spline(surface.BasisCurve())
        if not curve or not _endings(curve, 0):
            continue
        for shape in each(number(face, EDGE)):
            edge = TopoDS.Edge(shape.Oriented(TopAbs_Orientation.TopAbs_FORWARD))
            own = _as_spline(BRep_Tool.Curve_s(edge, TopLoc_Location())[0])
            if not own or _endings(own, 0) or edges.FindIndex(shape) not in flat:
                continue
            line, start, end = BRep_Tool.CurveOnSurface_s(edge, face)
            a, b = line.Value(start), line.Value(end)
            if abs(a.Y() - b.Y()) > SLANT:
                continue  # It isn't straight across the side.
            first, last = curve.FirstParameter(), curve.LastParameter()
            new, way, low, high = curve, 1, a.X(), b.X()
            if low > high:
                new, way = curve.Reversed(), -1
                low, high = first + last - low, first + last - high
            assert isinstance(new, Geom_Curve)
            # Right at the end, and not a hair past it.
            low = first if abs(low - first) < 1e-6 * (last - first) else low
            high = last if abs(high - last) < 1e-6 * (last - first) else high
            up = gp_Vec(surface.Direction()).Multiplied(a.Y())
            there = new.Translated(up)
            assert isinstance(there, Geom_Curve)
            old = BRepAdaptor_Curve(edge)
            if any(
                there.Value(it).Transformed(place.Transformation()).Distance(place_at)
                > CHANGED
                for it, place_at in ((low, old.Value(start)), (high, old.Value(end)))
            ):
                continue
            level, plane, plane_at = flat[edges.FindIndex(shape)]
            seen = there.Transformed(
                plane_at.Transformation().Inverted().Multiplied(place.Transformation())
            )
            assert isinstance(seen, Geom_Curve)
            across = Geom2d_Line(
                gp_Pnt2d(0 if way > 0 else first + last, a.Y()), gp_Dir2d(way, 0)
            )
            builder.UpdateEdge(edge, there, place, CHANGED)
            builder.UpdateEdge(edge, across, face, CHANGED)
            builder.UpdateEdge(edge, GeomAPI.To2d_s(seen, plane.Pln()), level, CHANGED)
            builder.Range(edge, low, high)
            for vertex in each(number(edge, VERTEX)):
                builder.UpdateVertex(TopoDS.Vertex(vertex), CHANGED)


def _stiff(edges: Numbered, faces: Numbered) -> set[int]:
    """The edges that can only have a nudge: those of a slanted side, and of an upright
    one that has such an edge too. Otherwise the two wouldn't fit any more."""
    slanted: list[set[int]] = []
    upright: list[set[int]] = []
    for face in each(faces):
        own = {edges.FindIndex(edge) - 1 for edge in each(number(face, EDGE))}
        surface = BRep_Tool.Surface_s(TopoDS.Face(face))
        if isinstance(surface, Geom_BSplineSurface):
            slanted.append(own)
        elif isinstance(
            surface, Geom_SurfaceOfLinearExtrusion | Geom_SurfaceOfRevolution
        ):
            upright.append(own)
    stiff = set[int]().union(*slanted)
    while more := [own for own in upright if own & stiff and not own <= stiff]:
        stiff.update(*more)
    return stiff


def _axes(edges: Numbered, faces: Numbered) -> dict[int, list[gp_Lin]]:
    """What the sides beside each edge were turned about."""
    found: dict[int, list[gp_Lin]] = {}
    for shape in each(faces):
        place = TopLoc_Location()
        surface = BRep_Tool.Surface_s(TopoDS.Face(shape), place)
        if isinstance(surface, Geom_SurfaceOfRevolution):
            axis = gp_Lin(surface.Axis()).Transformed(place.Transformation())
            for edge in each(number(shape, EDGE)):
                found.setdefault(edges.FindIndex(edge) - 1, []).append(axis)
    return found


def _ends_on(
    curve: Geom_BSplineCurve, axes: list[gp_Lin], place: TopLoc_Location
) -> set[bool]:
    """Which ends of a curve, the last or the first, are on the axis it was turned
    about. There is no edge to round there, and with another end, Open CASCADE calls the
    tip of the side broken."""
    ends = {False: curve.StartPoint(), True: curve.EndPoint()}
    return {
        is_last
        for is_last, end in ends.items()
        if any(
            it.Distance(end.Transformed(place.Transformation())) < 1e-7 for it in axes
        )
    }


def _as_spline(curve: Geom_Curve | None) -> Geom_BSplineCurve | None:
    """A copy, if it is one that can end without a handle."""
    if isinstance(curve, Geom_TrimmedCurve):
        curve = curve.BasisCurve()
    if not isinstance(curve, Geom_BezierCurve | Geom_BSplineCurve):
        return None
    copy = curve.Copy()
    assert isinstance(copy, Geom_Curve)
    return GeomConvert.CurveToBSplineCurve_s(copy)


def _as_flat_spline(curve: Geom2d_Curve | None) -> Geom2d_BSplineCurve | None:
    if isinstance(curve, Geom2d_TrimmedCurve):
        curve = curve.BasisCurve()
    if not isinstance(curve, Geom2d_BezierCurve | Geom2d_BSplineCurve):
        return None
    copy = curve.Copy()
    assert isinstance(copy, Geom2d_Curve)
    return Geom2dConvert.CurveToBSplineCurve_s(copy)


def _endings(curve: Curve, hair: float, kept: Collection[bool] = ()) -> list[_Ending]:
    """`kept` says which ends stay as they are: the last, or the first."""
    count, found = curve.NbPoles(), list[_Ending]()
    if curve.IsPeriodic() or curve.IsRational() or count < 4:
        return found
    for is_last in (False, True):
        a, b, c, d = (
            _place(curve.Pole(count + 1 - at if is_last else at)) for at in range(1, 5)
        )
        if is_last in kept or dist(a, b) > STILL or dist(a, c) <= STILL:
            continue
        knot = None
        if count == 4 and curve.Degree() == 3 and hair:
            # It leaves the line that it starts along with the third power of how far it
            # is on its way.
            way, there = _unit(_less(c, a)), _less(d, a)
            along = sumprod(way, there)
            away = sqrt(max(sumprod(there, there) - along**2, 0))
            if away > CHANGED:
                part = min((hair / away) ** (1 / 3), 0.1)
                low, high = curve.FirstParameter(), curve.LastParameter()
                part = 1 - part if is_last else part
                knot = low + (high - low) * part
        found.append(_Ending(is_last, knot))
    return found


def _is_cut_in(ending: _Ending, curve: Curve, ends: tuple[float, float]) -> bool:
    """Whether an edge starts or ends within the last bit of its curve. Its end would
    move then."""
    assert ending.knot is not None
    end = curve.LastParameter() if ending.is_last else curve.FirstParameter()
    low, high = sorted((ending.knot, end))
    slip = 1e-9 * (curve.LastParameter() - curve.FirstParameter())
    return any(low + slip < it < high - slip for it in ends)


def _change(curve: Curve, ending: _Ending) -> None:
    if ending.knot is not None:
        curve.InsertKnot(ending.knot, 2)
    count = curve.NbPoles()

    def at(number: int) -> int:
        return count + 1 - number if ending.is_last else number

    a, c, d = (_place(curve.Pole(at(number))) for number in (1, 3, 4))
    if ending.knot is None:
        # Never past the next pole, which can be just as close.
        part = min(0.5, NUDGE / dist(a, c))
        new = tuple(x + (y - x) * part for x, y in zip(a, c, strict=True))
    else:
        low, high = curve.FirstParameter(), curve.LastParameter()
        part = abs(ending.knot - (high if ending.is_last else low)) / (high - low)
        joint = tuple(x + (y - x) * part for x, y in zip(c, d, strict=True))
        # It ends to one side of the straight way there, so it starts as far to the
        # other side.
        chord, end = _less(joint, a), _unit(_less(joint, c))
        way = _unit(chord)
        turned = 2 * sumprod(end, way)
        third = dist(joint, a) / 3
        new = tuple(
            x + third * (turned * y - z) for x, y, z in zip(a, way, end, strict=True)
        )
    if isinstance(curve, Geom_BSplineCurve):
        curve.SetPole(at(2), gp_Pnt(*new))
    else:
        curve.SetPole(at(2), gp_Pnt2d(*new))


def _soft_side(surface: Geom_Surface, hair: float) -> Geom_Surface | None:
    """What a side becomes with such curves changed, or None if it has none."""
    if isinstance(surface, Geom_RectangularTrimmedSurface):
        surface = surface.BasisSurface()
    if isinstance(surface, Geom_SurfaceOfLinearExtrusion | Geom_SurfaceOfRevolution):
        curve = _as_spline(surface.BasisCurve())
        kept = set[bool]()
        if curve and isinstance(surface, Geom_SurfaceOfRevolution):
            kept = _ends_on(curve, [gp_Lin(surface.Axis())], TopLoc_Location())
        if not curve or not (endings := _endings(curve, hair, kept)):
            return None
        for ending in endings:
            _change(curve, ending)
        if isinstance(surface, Geom_SurfaceOfRevolution):
            return Geom_SurfaceOfRevolution(curve, surface.Axis())
        return Geom_SurfaceOfLinearExtrusion(curve, surface.Direction())
    if not isinstance(surface, Geom_BSplineSurface) or surface.IsURational():
        return None
    changed = surface.Copy()
    assert isinstance(changed, Geom_BSplineSurface)
    is_changed = False
    for row in range(1, surface.NbVPoles() + 1):
        curve = surface.VIso(surface.VKnot(1)) if row == 1 else None
        if row == surface.NbVPoles():
            curve = surface.VIso(surface.VKnot(surface.NbVKnots()))
        # Only at its edges, as the side of what gets wider is straight in between.
        if not isinstance(curve, Geom_BSplineCurve):
            continue
        for ending in _endings(curve, 0):
            _change(curve, ending)
            number = curve.NbPoles() - 1 if ending.is_last else 2
            changed.SetPole(number, row, curve.Pole(number))
            is_changed = True
    return changed if is_changed else None


def _place(at: gp_Pnt | gp_Pnt2d) -> Place:
    if isinstance(at, gp_Pnt):
        return at.X(), at.Y(), at.Z()
    return at.X(), at.Y()


def _less(a: Place, b: Place) -> Place:
    return tuple(x - y for x, y in zip(a, b, strict=True))


def _unit(way: Place) -> Place:
    size = hypot(*way)
    return tuple(it / size for it in way)


def _make_free(face: TopoDS_Face) -> bool:
    """Makes a side of an extrude into a free surface, if its curve has several pieces.
    Open CASCADE only measures those one by one in a surface like that. Gives whether it
    did."""
    place = TopLoc_Location()
    surface = BRep_Tool.Surface_s(face, place)
    if not isinstance(surface, Geom_SurfaceOfLinearExtrusion):
        return False
    curve = surface.BasisCurve()
    if not isinstance(curve, Geom_BSplineCurve) or curve.NbKnots() < 3:
        return False
    _, _, low, high = BRepTools.UVBounds_s(face)
    start, end = curve.FirstParameter(), curve.LastParameter()
    whole = Geom_RectangularTrimmedSurface(surface, start, end, low, high)
    free = GeomConvert.SurfaceToBSplineSurface_s(whole)
    _put_on(face, free, place, BRep_Tool.Tolerance_s(face))
    return True


# Checking. "Valid" only says that everything meets within what each corner and edge
# says about itself, and that can be millimetres.


def _check(
    result: TopoDS_Shape,
    touched: list[TopoDS_Shape],
    made: list[TopoDS_Shape],
    *,
    is_measured: bool = False,
) -> None:
    """`is_measured` is for new faces that are compared with all others anyway."""
    if not BRepCheck_Analyzer(result).IsValid():
        raise Failed("broken")
    if _is_open(result):
        raise Failed("open")
    if _widest_gap(touched) > LOOSE:
        raise Failed("loose")
    if _crosses(result, made, unsure=not is_measured):
        raise Failed("crosses")
    if not _survives_saving(touched):
        raise Failed("unsaved")


def _crosses(result: TopoDS_Shape, made: list[TopoDS_Shape], *, unsure: bool) -> bool:
    """Whether a new face runs into one that it doesn't share a corner with, such as the
    inside of a hollow box. Open CASCADE doesn't cut the two, and calls that valid.
    `unsure` is what to say if it can't tell how far apart two are, as with some balls.
    """
    boxes = [(face, _box(face)) for face in each(number(result, FACE))]
    for face in made:
        box, corners = _box(face), number(face, VERTEX)
        for other, around in boxes:
            if box.IsOut(around) or face.IsSame(other):
                continue
            if any(corners.Contains(it) for it in each(number(other, VERTEX))):
                continue
            apart = _apart(face, other)
            if unsure if apart is None else apart < LOOSE:
                return True
    return False


def _apart(one: TopoDS_Shape, other: TopoDS_Shape) -> float | None:
    for pair in ((one, other), (other, one)):
        try:
            work = BRepExtrema_DistShapeShape(*pair)
        except Exception:  # Any of Open CASCADE's
            continue
        if work.IsDone():
            return work.Value()
    return None


def _box(face: TopoDS_Shape) -> Bnd_Box:
    box = Bnd_Box()
    BRepBndLib.Add_s(face, box, useTriangulation=False)
    return box


def _is_open(result: TopoDS_Shape) -> bool:
    beside: dict[int, int] = {}
    edges = number(result, EDGE)
    for shape in each(number(result, FACE)):
        face = TopoDS.Face(shape)
        for each_edge in each(number(face, EDGE)):
            edge = TopoDS.Edge(each_edge)
            closes = BRep_Tool.Degenerated_s(edge) or BRep_Tool.IsClosed_s(edge, face)
            at = edges.FindIndex(edge)
            beside[at] = beside.get(at, 0) + (2 if closes else 1)
    return any(count < 2 for count in beside.values())


def _widest_gap(faces: list[TopoDS_Shape]) -> float:
    """Between each edge and the faces it is on, and each corner and where its edges
    end."""
    widest = 0.0
    for shape in faces:
        face = TopoDS.Face(shape)
        surface = BRepAdaptor_Surface(face)
        for each_edge in each(number(face, EDGE)):
            edge = TopoDS.Edge(each_edge)
            if BRep_Tool.Degenerated_s(edge):
                continue
            curve, flat = BRepAdaptor_Curve(edge), BRepAdaptor_Curve2d(edge, face)
            start, end = flat.FirstParameter(), flat.LastParameter()
            for step in range(17):
                along = start + (end - start) * step / 16
                at = flat.Value(along)
                there = surface.Value(at.X(), at.Y())
                widest = max(widest, there.Distance(curve.Value(along)))
            ends = [
                (TopExp.FirstVertex_s(edge), start),
                (TopExp.LastVertex_s(edge), end),
            ]
            for vertex, along in ends:
                corner = BRep_Tool.Pnt_s(vertex)
                widest = max(widest, corner.Distance(curve.Value(along)))
    return widest


def _survives_saving(faces: list[TopoDS_Shape]) -> bool:
    """Whether what changed is still the same after saving it as STEP and opening it.

    The other faces were in the solid before. So it is enough to compare how much volume
    these ones close off, and far quicker in a big part.
    """
    shell = TopoDS_Shell()
    builder = BRep_Builder()
    builder.MakeShell(shell)
    for face in faces:
        builder.Add(shell, face)
    writer = STEPControl_Writer()
    writer.Transfer(shell, STEPControl_StepModelType.STEPControl_AsIs)
    _, text = writer.WriteStream(precision_hint=16)
    reader = STEPControl_Reader()
    reader.ReadStream("blend", io.StringIO(text))
    reader.TransferRoots()
    if not reader.NbShapes():
        return False
    back = reader.OneShape()
    found = number(back, FACE)
    if found.Extent() != len(faces) or not BRepCheck_Analyzer(back).IsValid():
        return False
    if _widest_gap(list(each(found))) > LOOSE:
        return False
    middle, area = _area(shell)
    _, area_back = _area(back)
    moved = abs(_volume(shell, middle) - _volume(back, middle)) / area
    return moved < MOVED and abs(area - area_back) < 1e-4 * area


def _area(shape: TopoDS_Shape) -> tuple[gp_Pnt, float]:
    found = GProp_GProps()
    BRepGProp.SurfaceProperties_s(shape, found)
    return found.CentreOfMass(), found.Mass()


def _volume(shape: TopoDS_Shape, seen_from: gp_Pnt) -> float:
    found = GProp_GProps(seen_from)
    BRepGProp.VolumeProperties_s(shape, found)
    return found.Mass()


# Hollowing out. Open CASCADE makes walls of any thickness right, if they fit. If
# they don't, it often gives back the whole block, or something with a wall missing, and
# calls that valid. So every wall is measured.

SMOOTH = 0.02  # degrees. Below that, one face runs on into the next.
ONTO = 0.02  # of a wall. How far past it, or into it, to look what is there.


@dataclass(frozen=True)
class Spot:
    """A place on a face, and the way out of the solid there."""

    at: gp_Pnt
    out: gp_Vec
    u: float
    v: float

    def moved(self, far: float) -> gp_Pnt:
        return self.at.Translated(self.out.Multiplied(far))


@dataclass(frozen=True)
class _Near:
    """How near a place is to a face."""

    far: float
    at: gp_Pnt
    on: int
    """The edge or corner that this is on, as a number, or 0 inside the face."""


def hollow(job: dict[str, Any], solid: TopoDS_Shape) -> tuple[Reply, TopoDS_Shape]:
    """`job` has how thick the wall at each face is, and 0 for one to leave open. Its
    `joins` say which ways around a corner to try, in order."""
    ways = {
        "sharp": GeomAbs_JoinType.GeomAbs_Intersection,
        "arc": GeomAbs_JoinType.GeomAbs_Arc,
    }
    walls = _Walls(solid, job["walls"], is_outward=job["outward"])
    walls.check_neighbors()
    failure: Failed | None = None
    # Walls that go round the outside of a corner meet in a corner too, if that works.
    # If not, they go round it as an arc.
    for join in job["joins"]:
        try:
            return walls.build(ways[join])
        except Failed as error:
            failure = failure or error
    assert failure
    raise walls.explain(failure)


class _Walls:
    def __init__(
        self, solid: TopoDS_Shape, walls: list[float], *, is_outward: bool
    ) -> None:
        self._solid = solid
        self._numbered = number(solid, FACE)
        if self._numbered.Extent() != len(walls):
            raise RuntimeError("the solid came through differently")
        self._faces = [TopoDS.Face(it) for it in each(self._numbered)]
        self._walls = walls
        self._is_outward = is_outward
        self._way = 1.0 if is_outward else -1.0
        """Which way the walls go from the faces, along what points out of the solid."""
        self._corners: dict[tuple[int, int], bool | None] = {}
        """What `_is_inside` found."""

    @cached_property
    def _spots(self) -> list[list[Spot]]:
        """Places all over each face."""
        across = 7 if len(self._faces) <= 12 else 5 if len(self._faces) <= 40 else 3
        return [_spots_on(face, across) for face in self._faces]

    @cached_property
    def _boxes(self) -> list[Bnd_Box]:
        """Around everything that can be in the wall of each face."""
        boxes = [_box(face) for face in self._faces]
        for box, wall in zip(boxes, self._walls, strict=True):
            box.Enlarge(3 * wall)  # as walls meet farther out at a sharp corner
        return boxes

    @cached_property
    def _around(self) -> dict[int, list[int]]:
        """The faces beside each edge, both as numbers. A seam has only one."""
        edges = number(self._solid, EDGE)
        around: dict[int, list[int]] = {}
        for place, face in enumerate(self._faces):
            for edge in each(number(face, EDGE)):
                if not BRep_Tool.Degenerated_s(TopoDS.Edge(edge)):
                    around.setdefault(edges.FindIndex(edge), []).append(place)
        return around

    @cached_property
    def _borders(self) -> Numbered:
        found = number(self._solid, EDGE)
        TopExp.MapShapes_s(self._solid, VERTEX, found)
        return found

    @cached_property
    def _meeting(self) -> dict[int, list[int]]:
        """The faces with a wall that meet at each edge and corner."""
        meeting: dict[int, list[int]] = {}
        for place, face in enumerate(self._faces):
            if self._walls[place]:
                for kind in (EDGE, VERTEX):
                    for border in each(number(face, kind)):
                        at = self._borders.FindIndex(border)
                        meeting.setdefault(at, []).append(place)
        return meeting

    def check_neighbors(self) -> None:
        """Whether the faces can have these walls at all."""
        if number(self._solid, SHELL).Extent() > 1:
            raise Failed("hollow")
        self._check_together()
        self._check_smooth()

    def _check_together(self) -> None:
        """The walls have to hang together without the faces that are opened."""
        links: dict[int, set[int]] = {}
        for beside in self._around.values():
            for place in beside:
                links.setdefault(place, set()).update(beside)
        groups: list[set[int]] = []
        for start, wall in enumerate(self._walls):
            if not wall or any(start in group for group in groups):
                continue
            group, waiting = {start}, [start]
            while waiting:
                more = {it for it in links[waiting.pop()] if self._walls[it]} - group
                group |= more
                waiting += more
            groups.append(group)
        if not groups:
            raise Failed("nothing")
        if len(groups) > 1:
            raise Failed("pieces", face=min(min(groups, key=len)))

    def _check_smooth(self) -> None:
        """Where a face runs on smoothly into the next, both need the same wall. There
        is no corner in which one thickness could change to another."""
        edges = number(self._solid, EDGE)
        for at, beside in self._around.items():
            if len(beside) != 2 or self._walls[beside[0]] == self._walls[beside[1]]:
                continue
            curve = BRepAdaptor_Curve(TopoDS.Edge(edges.FindKey(at)))
            start, end = curve.FirstParameter(), curve.LastParameter()
            for part in (0.25, 0.5, 0.75):
                place = curve.Value(start + (end - start) * part)
                one, other = (_way_out_at(self._faces[it], place) for it in beside)
                if one and other and one.Angle(other) < SMOOTH * 3.15 / 180:
                    raise Failed("clash", face=beside[0], other=beside[1])

    # Building

    def build(self, join: GeomAbs_JoinType) -> tuple[Reply, TopoDS_Shape]:
        work = BRepOffset_MakeOffset()
        usual = max(self._walls)
        work.Initialize(
            self._solid,
            self._way * usual,
            1e-5,
            BRepOffset_Mode.BRepOffset_Skin,
            True,  # Finds every crossing. Without that, less works.
            False,
            join,
        )
        for face, wall in zip(self._faces, self._walls, strict=True):
            if not wall:
                work.AddFace(face)
            elif wall != usual:
                work.SetOffsetOnFace(face, self._way * wall)
        is_closed = all(self._walls)
        try:
            (work.MakeOffsetShape if is_closed else work.MakeThickSolid)()
        except Exception as error:  # Any of Open CASCADE's
            raise Failed("failed") from error
        if not work.IsDone():
            bad = work.GetBadShape()
            at = 0 if bad.IsNull() else self._numbered.FindIndex(bad)
            raise Failed("failed", face=at - 1 if at else None)
        result = self._around_hollow(work.Shape()) if is_closed else work.Shape()
        if result.ShapeType() != SOLID:
            raise Failed("broken")
        result = _upright(result)
        for face in each(number(result, FACE)):
            _make_plain(TopoDS.Face(face))
        # With a hole in it for the hollow, or without one if that is open.
        shells = number(self._solid, SHELL).Extent()
        if number(result, SHELL).Extent() != shells + is_closed:
            raise Failed("broken")

        news = number(result, FACE)
        kept = [_became(work, face, news) for face in self._faces]
        made = [
            sorted(
                {at - 1 for it in work.Generated(face) if (at := news.FindIndex(it))}
            )
            for face in self._faces
        ]
        self._give_back(made, news)
        edges = number(self._solid, EDGE)
        arcs = _made(work, edges, news)
        balls = _made(work, number(self._solid, VERTEX), news)
        round_ones = [some for _, some in (*arcs, *balls)]
        known = [at for some in (*kept, *made, *round_ones) for at in some]
        if not any(made) or len(known) != len(set(known)):
            raise Failed("broken")
        if len(known) != news.Extent():
            raise Failed("broken")
        new = [news.FindKey(at + 1) for some in (*made, *round_ones) for at in some]
        try:
            _check(result, list(each(news)), new, is_measured=True)
        except Failed as failure:
            raise Failed(failure.reply["why"], face=_bad_one(made, news)) from failure
        self._check_old(kept, news)
        self._check_new([*made, *round_ones], news)
        self._check_folds(made, news)
        self._check_walls(result)
        new_edges = number(result, EDGE)
        reply: Reply = {
            "faces": kept,
            "edges": [_became(work, edge, new_edges) for edge in each(edges)],
            "by_face": [(face, made[face]) for face in range(len(made)) if made[face]],
            "by_edge": arcs,
            "by_corner": balls,
        }
        return reply, result

    def _give_back(self, made: list[list[int]], news: Numbered) -> None:
        """Of two faces that lie flush, Open CASCADE can say that one made what is
        behind the other."""
        for place, places in enumerate(made):
            if len(places) < 2:
                continue
            for at in [*places]:
                spots = _spots_on(TopoDS.Face(news.FindKey(at + 1)), 3)
                near = self._near(spots[0].at) if spots else {}
                right = [
                    other
                    for other, it in near.items()
                    if not it.on and abs(it.far - self._walls[other]) < LOOSE
                ]
                if place not in right and len(right) == 1 and not made[right[0]]:
                    places.remove(at)
                    made[right[0]].append(at)

    def _around_hollow(self, other: TopoDS_Shape) -> TopoDS_Shape:
        """The solid between two closed skins. Open CASCADE only gives the new one."""
        skins = [list(each(number(it, SHELL))) for it in (self._solid, other)]
        if [len(it) for it in skins] != [1, 1]:
            raise Failed("broken")
        [old], [new] = skins
        inner, outer = (old, new) if self._is_outward else (new, old)
        if _volume(inner, gp_Pnt()) <= 0 or _volume(outer, gp_Pnt()) <= 0:
            raise Failed("broken")
        result = TopoDS_Solid()
        builder = BRep_Builder()
        builder.MakeSolid(result)
        builder.Add(result, outer)
        builder.Add(result, inner.Reversed())
        return result

    @cached_property
    def _beside(self) -> list[set[int]]:
        """The faces with a wall that meet each face, also in just a corner."""
        beside: list[set[int]] = [set() for _ in self._faces]
        for places in self._meeting.values():
            for place in places:
                beside[place] |= {it for it in places if it != place}
        return beside

    # Checking

    def _check_old(self, kept: list[list[int]], news: Numbered) -> None:
        """What isn't opened has to stay as it is."""
        for place, (face, wall) in enumerate(
            zip(self._faces, self._walls, strict=True)
        ):
            if wall:
                left = sum(_area(news.FindKey(at + 1))[1] for at in kept[place])
                if abs(left - _area(face)[1]) > 1e-6 * left + 1e-9:
                    raise Failed("wall", face=place)

    def _check_new(self, made: list[list[int]], news: Numbered) -> None:
        """Nothing of the new faces may be too near to any face, and all of it has to
        be at the right distance from its own."""
        for own, places in enumerate(made):
            for at in places:
                face = TopoDS.Face(news.FindKey(at + 1))
                spots = [it.at for it in _spots_on(face, 5)]
                for spot in [*spots, *_border(face)]:
                    near = self._near(spot)
                    thin = self._wall_at(spot, near, -LOOSE)
                    if thin is not None and not self._is_past(thin, spot):
                        raise Failed("wall", face=thin)
                    mine = near.get(own)
                    if mine and not mine.on and mine.far > self._walls[own] + LOOSE:
                        raise Failed("wall", face=own)

    def _check_folds(self, made: list[list[int]], news: Numbered) -> None:
        """Each new face has to look the way that its own does, or the other way if the
        walls go inward. Between flush faces, Open CASCADE can fold a bit over."""
        for own, places in enumerate(made):
            for at in places:
                for spot in _spots_on(TopoDS.Face(news.FindKey(at + 1)), 3):
                    near = self._near(spot.at, [own]).get(own)
                    out = near and _way_out_at(self._faces[own], near.at)
                    if out and self._way * out.Dot(spot.out) < -0.5:
                        raise Failed("broken", face=own)

    def _check_walls(self, result: TopoDS_Shape) -> None:
        """There has to be something in the middle of each wall, and nothing behind it,
        unless that is in another wall."""
        whole = self._whole
        now = BRepClass3d_SolidClassifier(result)
        thinnest = min(it for it in self._walls if it)
        for place, spots in enumerate(self._spots):
            wall = self._walls[place]
            for spot in spots:
                past = spot.moved(self._way * (wall + ONTO * (wall or thinnest)))
                if _is_in(now, past) and self._wall_at(past, None, LOOSE) is None:
                    near = self._near(past, [place, *self._beside[place]])
                    if not any(
                        it.on and self._goes_on(at, near, past, LOOSE)
                        for at, it in near.items()
                    ):
                        raise Failed("wall", face=place)
                if self._is_outward and _is_in(
                    now, spot.moved(-min(ONTO * thinnest, 0.01))
                ):
                    raise Failed("wall", face=place)
                if not wall:
                    continue
                middle = spot.moved(self._way * wall / 2)
                is_there = self._is_outward or _is_in(whole, middle)
                if (
                    is_there
                    and not _is_in(now, middle)
                    and not self._is_past(place, middle)
                ):
                    raise Failed("wall", face=place)

    def _near(
        self, spot: gp_Pnt, places: Iterable[int] | None = None
    ) -> "dict[int, _Near]":
        """The faces with a wall that this can be in, or just these."""
        vertex = BRepBuilderAPI_MakeVertex(spot).Vertex()
        found: dict[int, _Near] = {}
        if places is None:
            boxes = enumerate(self._boxes)
            places = [at for at, box in boxes if not box.IsOut(spot)]
        for place in places:
            if self._walls[place]:
                apart = BRepExtrema_DistShapeShape(vertex, self._faces[place])
                if apart.IsDone():
                    inside = BRepExtrema_SupportType.BRepExtrema_IsInFace
                    found[place] = _Near(
                        apart.Value(),
                        apart.PointOnShape2(1),
                        0
                        if apart.SupportTypeShape2(1) == inside
                        else self._borders.FindIndex(apart.SupportOnShape2(1)),
                    )
        return found

    def _wall_at(
        self, spot: gp_Pnt, near: "dict[int, _Near] | None", more: float
    ) -> int | None:
        """The face whose wall this is in, if that is `more` thick than it should be.

        Walls that go round the outside of a corner meet in a corner too. So beside an
        edge, a place is in them if it is in all of those that meet there, as far as
        each would go if its face went on."""
        near = self._near(spot) if near is None else near
        for place, it in near.items():
            off = gp_Vec(it.at, spot)
            if not it.on:
                if it.far <= self._walls[place] + more:
                    out = _way_out_at(self._faces[place], it.at)
                    if not out or self._way * off.Dot(out) > -LOOSE:  # not behind it
                        return place
                continue
            if self._goes_on(place, near, spot, more):
                return place
            is_behind = True
            for other in self._meeting[it.on]:
                that = near.get(other)
                if that is None or that.at.Distance(it.at) > LOOSE:
                    break  # That one is nearer somewhere else, so it tells there.
                out = _way_out_at(self._faces[other], it.at)
                much = self._way * off.Dot(out) if out else it.far
                if much > self._walls[other] + more:
                    break
                is_behind = is_behind and much < -LOOSE
            else:
                # One that goes round the corner as an arc is only that thick.
                is_far = more < 0 and it.far >= self._walls[place] + more
                if not is_behind and not is_far:
                    return place
        return None

    def _goes_on(
        self, place: int, near: "dict[int, _Near]", spot: gp_Pnt, more: float
    ) -> bool:
        """Whether this is in the wall of a face past its edge. In the inside of a
        corner a wall goes on until it meets the next one, which can be thinner."""
        it = near[place]
        much = self._height(place, it.at, spot)
        if much is None or not -LOOSE < much <= self._walls[place] + more:
            return False
        inside = [at for at in self._meeting[it.on] if self._is_inside(place, at)]
        # It only goes on over what is about as near.
        far = 2 * self._walls[place]
        if not any(at in near and near[at].far <= far for at in inside):
            return False
        # Neither it nor one that it goes on over may have ended before this.
        for at in (place, *inside):
            if (end := near.get(at)) is None or not end.on:
                continue
            for other in self._meeting[end.on]:
                if other in (place, *inside) or self._is_inside(at, other):
                    continue
                high = self._height(other, end.at, spot)
                if high is None or high > self._walls[other] + more:
                    return False
        return True

    def _is_past(self, place: int, spot: gp_Pnt) -> bool:
        """Whether this is outside a thinner wall that goes on over this face. On the
        outside of a corner, a wall ends where that of the next face meets it."""
        for other, it in self._near(spot, self._beside[place]).items():
            if not it.on or self._walls[other] >= self._walls[place]:
                continue
            if place not in self._meeting[it.on]:
                continue
            if self._is_inside(place, other) is not False:
                continue
            much = self._height(other, it.at, spot)
            if much is not None and much > self._walls[other] - LOOSE:
                return True
        return False

    def _height(self, place: int, at: gp_Pnt, spot: gp_Pnt) -> float | None:
        """How far this is from a face that goes on straight past its edge."""
        out = _way_out_at(self._faces[place], at)
        return self._way * gp_Vec(at, spot).Dot(out) if out else None

    def _is_inside(self, one: int, other: int) -> bool | None:
        """Whether the walls of two faces meet on the inside of a corner. Nothing if
        they don't share an edge, or if it differs from edge to edge."""
        if one == other:
            return False
        pair = (min(one, other), max(one, other))
        if pair not in self._corners:
            edges = number(self._solid, EDGE)
            found: set[bool | None] = set()
            for at, places in self._around.items():
                if {*places} == {*pair}:
                    found.add(self._is_inside_at(TopoDS.Edge(edges.FindKey(at)), pair))
            self._corners[pair] = found.pop() if len(found) == 1 else None
        return self._corners[pair]

    def _is_inside_at(self, edge: TopoDS_Edge, pair: tuple[int, int]) -> bool | None:
        curve = BRepAdaptor_Curve(edge)
        at = curve.Value((curve.FirstParameter() + curve.LastParameter()) / 2)
        outs = [_way_out_at(self._faces[it], at) for it in pair]
        if not outs[0] or not outs[1]:
            return None
        # Away from one and toward the other is in the solid only if that is hollow
        # there, as in the corner of a room.
        way = outs[0].Subtracted(outs[1])
        if way.Magnitude() < 1e-4:
            return None
        spot = at.Translated(way.Normalized().Multiplied(0.01))
        return _is_in(self._whole, spot) == self._is_outward

    @cached_property
    def _whole(self) -> BRepClass3d_SolidClassifier:
        return BRepClass3d_SolidClassifier(self._solid)

    # Finding out why

    def explain(self, failure: Failed) -> Failed:
        """Where there isn't enough room, if that is why."""
        tightest: tuple[float, Failed] | None = None
        rays = IntCurvesFace_ShapeIntersector()
        rays.Load(self._solid, 1e-6)
        for place, spots in enumerate(self._spots):
            wall = self._walls[place]
            if not wall:
                continue
            for spot in spots[:: max(1, len(spots) // 9)]:
                way = spot.out.Multiplied(self._way)
                rays.Perform(gp_Lin(spot.at, gp_Dir(way)), 1e-5, 1e9)
                if not rays.IsDone() or not rays.NbPnt():
                    continue
                hit = min(range(1, rays.NbPnt() + 1), key=rays.WParameter)
                far = rays.WParameter(hit)
                other = self._numbered.FindIndex(rays.Face(hit)) - 1
                facing = _way_out_at(self._faces[other], rays.Pnt(hit))
                if facing is None or facing.Dot(spot.out) > -0.9:
                    continue  # It meets that one at an angle, which says little.
                left = far - wall - self._walls[other]
                if left <= LOOSE and (tightest is None or left < tightest[0] - LOOSE):
                    room = Failed("room", face=place, other=other, far=far)
                    tightest = left, room
        if tightest:
            return tightest[1]
        for place, face in enumerate(self._faces):
            if self._walls[place] and _has_dead_end(face):
                return Failed("end", face=place)
        if stands := self._standing():
            return Failed("stands", face=stands[0], other=stands[1])
        # A rounding that is as big as the wall leaves a corner there. With exactly the
        # same size, or nearly, Open CASCADE often fails.
        rounds: list[tuple[float, int, float]] = []
        for place in range(len(self._faces)):
            wall, radius = self._walls[place], self._radius(place)
            if wall and radius and radius <= wall + 0.01:
                rounds.append((wall - radius, place, radius))
        if rounds:
            _, place, radius = min(rounds)
            return Failed("round", face=place, far=radius)
        if failure.reply["why"] != "wall":
            tight = [
                (bend / self._walls[place], place)
                for place in range(len(self._faces))
                if self._walls[place] and (bend := self._tightest(place))
            ]
            if tight and min(tight)[0] < 1.05:
                return Failed("bend", face=min(tight)[1])
        return failure

    def _standing(self) -> tuple[int, int] | None:
        """A wall that stands on an open face, and that face. The rim would look up on
        one side of that corner and down on the other, which Open CASCADE can't do."""
        edges = number(self._solid, EDGE)
        for at, beside in self._around.items():
            if len(beside) != 2 or all(self._walls[it] for it in beside):
                continue
            shut, opened = sorted(beside, key=lambda it: -self._walls[it])
            is_inside = self._is_inside_at(
                TopoDS.Edge(edges.FindKey(at)), (shut, opened)
            )
            if self._walls[shut] and is_inside == self._is_outward:
                return shut, opened
        return None

    def _tightest(self, place: int) -> float | None:
        """About the smallest radius of a curved face, on the side where its wall is."""
        surface = BRepAdaptor_Surface(self._faces[place])
        if surface.GetType() == GeomAbs_SurfaceType.GeomAbs_Plane:
            return None
        found: list[float] = []
        for spot in _spots_on(self._faces[place], 25):
            bend = BRepLProp_SLProps(surface, spot.u, spot.v, 2, 1e-9)
            if not bend.IsCurvatureDefined():
                continue
            # Those are seen from the normal of the surface, which can point inward.
            sign = self._way * (1 if bend.Normal().Dot(gp_Dir(spot.out)) > 0 else -1)
            most = max(sign * bend.MaxCurvature(), sign * bend.MinCurvature())
            if most > 1e-9:
                found.append(1 / most)
        return min(found, default=None)

    def _radius(self, place: int) -> float | None:
        """Of a round face that gets smaller with its wall."""
        surface = BRepAdaptor_Surface(self._faces[place])
        match surface.GetType():
            case GeomAbs_SurfaceType.GeomAbs_Cylinder:
                radius = surface.Cylinder().Radius()
            case GeomAbs_SurfaceType.GeomAbs_Sphere:
                radius = surface.Sphere().Radius()
            case GeomAbs_SurfaceType.GeomAbs_Torus:
                radius = surface.Torus().MinorRadius()
            case _:
                return None
        for spot in self._spots[place][:1]:
            # What is round goes away from itself on the side that it bends to.
            step = min(radius / 100, 0.01)
            vertex = BRepBuilderAPI_MakeVertex(
                spot.moved(self._way * (radius + step))
            ).Vertex()
            apart = BRepExtrema_DistShapeShape(vertex, self._faces[place])
            if apart.IsDone() and apart.Value() < radius + step / 2:
                return radius
        return None


def _bad_one(made: list[list[int]], news: Numbered) -> int | None:
    """The face whose wall has something wrong with it by itself, if there is one."""
    for own, places in enumerate(made):
        for at in places:
            face = news.FindKey(at + 1)
            if not BRepCheck_Analyzer(face).IsValid() or _widest_gap([face]) > LOOSE:
                return own
    return None


def _upright(solid: TopoDS_Shape) -> TopoDS_Shape:
    """The same solid without being marked as reversed as a whole. Open CASCADE does
    that with outward walls and an open face, and then can't round the edges."""
    if solid.Orientation() != TopAbs_Orientation.TopAbs_REVERSED:
        return solid
    result = TopoDS_Solid()
    builder = BRep_Builder()
    builder.MakeSolid(result)
    for shell in each(number(solid, SHELL)):  # each as it is in the solid
        builder.Add(result, shell)
    return result


def _make_plain(face: TopoDS_Face) -> None:
    """Makes a torus of one that Open CASCADE only describes as so far from another one.
    It does that if the two radii of that were the same, as where the bottom rounding is
    half as big as that of the corners. A STEP file can't hold that."""
    place = TopLoc_Location()
    surface = BRep_Tool.Surface_s(face, place)
    if not isinstance(surface, Geom_OffsetSurface):
        return
    basis = surface.BasisSurface()
    if not isinstance(basis, Geom_ToroidalSurface):
        return
    axes = basis.Position()
    # With left-handed axes, the normal of a torus points into it.
    small = basis.MinorRadius() + surface.Offset() * (1 if axes.Direct() else -1)
    if small < LOOSE:
        return
    torus = Geom_ToroidalSurface(axes, basis.MajorRadius(), small)
    # Both go by the same angles.
    _put_on(face, torus, place, BRep_Tool.Tolerance_s(face))


def _put_on(
    face: TopoDS_Face, surface: Geom_Surface, place: TopLoc_Location, loose: float
) -> None:
    """Gives a face another surface, on which every place has the same two numbers. So
    the lines on it stay as they are."""
    old = BRep_Tool.Surface_s(face, TopLoc_Location())
    forward, back = (
        TopAbs_Orientation.TopAbs_FORWARD,
        TopAbs_Orientation.TopAbs_REVERSED,
    )
    builder = BRep_Builder()
    for shape in each(number(face, EDGE)):
        edge = TopoDS.Edge(shape.Oriented(forward))
        line, *_ = BRep_Tool.CurveOnSurface_s(edge, old, place)
        reach = max(BRep_Tool.Tolerance_s(edge), loose)
        if BRep_Tool.IsClosed_s(edge, face):  # the seam, which is on both ends of it
            turned = TopoDS.Edge(shape.Oriented(back))
            other, *_ = BRep_Tool.CurveOnSurface_s(turned, old, place)
            builder.UpdateEdge(edge, line, other, surface, place, reach)
        else:
            builder.UpdateEdge(edge, line, surface, place, reach)
    builder.UpdateFace(face, surface, place, max(BRep_Tool.Tolerance_s(face), loose))


def _has_dead_end(face: TopoDS_Face) -> bool:
    """Whether a curve stops moving where it ends, so that nothing tells which way out
    is there. One without a handle at its end does."""
    surface = BRepAdaptor_Surface(face)
    for shape in each(number(face, EDGE)):
        edge = TopoDS.Edge(shape)
        if BRep_Tool.Degenerated_s(edge):
            continue
        line = BRepAdaptor_Curve2d(edge, face)
        at = line.Value((line.FirstParameter() + line.LastParameter()) / 2)
        along_u, along_v = gp_Vec(), gp_Vec()
        surface.D1(at.X(), at.Y(), gp_Pnt(), along_u, along_v)
        if min(along_u.Magnitude(), along_v.Magnitude()) < 1e-9:
            return True
    return False


def _spots_on(face: TopoDS_Face, across: int) -> list[Spot]:
    """Places spread over a face, and one in any case."""
    low_u, high_u, low_v, high_v = BRepTools.UVBounds_s(face)
    surface = BRepAdaptor_Surface(face)
    while True:
        found: list[Spot] = []
        for i in range(across):
            for j in range(across):
                u = low_u + (high_u - low_u) * (i + 0.5) / across
                v = low_v + (high_v - low_v) * (j + 0.5) / across
                state = BRepClass_FaceClassifier(face, gp_Pnt2d(u, v), 1e-7).State()
                if state == TopAbs_State.TopAbs_IN and (
                    out := _way_out(face, surface, u, v)
                ):
                    found.append(Spot(surface.Value(u, v), out, u, v))
        if found or across > 40:
            return found
        across *= 3


def _border(face: TopoDS_Face) -> Iterator[gp_Pnt]:
    for shape in each(number(face, EDGE)):
        edge = TopoDS.Edge(shape)
        if BRep_Tool.Degenerated_s(edge):
            continue
        curve = BRepAdaptor_Curve(edge)
        start, end = curve.FirstParameter(), curve.LastParameter()
        for step in range(5):
            yield curve.Value(start + (end - start) * step / 4)


def _way_out(
    face: TopoDS_Face, surface: BRepAdaptor_Surface, u: float, v: float
) -> gp_Vec | None:
    at, along_u, along_v = gp_Pnt(), gp_Vec(), gp_Vec()
    surface.D1(u, v, at, along_u, along_v)
    out = along_u.Crossed(along_v)
    size = out.Magnitude()
    if size < 1e-12:
        return None
    is_reversed = face.Orientation() == TopAbs_Orientation.TopAbs_REVERSED
    return out.Multiplied((-1 if is_reversed else 1) / size)


def _way_out_at(face: TopoDS_Face, place: gp_Pnt) -> gp_Vec | None:
    """The way out of the solid, where a face is nearest to a place."""
    surface = BRep_Tool.Surface_s(face)
    nearest = GeomAPI_ProjectPointOnSurf(place, surface)
    if not nearest.NbPoints():
        return None
    u, v = nearest.LowerDistanceParameters()
    return _way_out(face, BRepAdaptor_Surface(face, False), u, v)


def _is_in(solid: BRepClass3d_SolidClassifier, place: gp_Pnt) -> bool:
    solid.Perform(place, 1e-6)
    return solid.State() == TopAbs_State.TopAbs_IN


# Talking to `blend.py` and `shell.py`


def main() -> None:
    jobs = sys.stdin.buffer
    # Open CASCADE prints what it does, and that mustn't get between the replies.
    replies = os.fdopen(os.dup(1), "wb")
    nowhere = os.open(os.devnull, os.O_WRONLY)
    os.dup2(nowhere, 1)
    messenger = Message.DefaultMessenger_s()
    for printer in list(messenger.Printers()):
        messenger.RemovePrinter(printer)
    send(replies, {"pid": os.getpid()}, b"")  # ready
    with open(os.devnull, "w") as silent:
        while line := jobs.readline():
            job = json.loads(line)
            data = jobs.read(job["size"])
            # `helper.py` stops it when it has worked for too long. This is for when
            # nobody waits for it any more, and stops it from outside Python.
            faulthandler.dump_traceback_later(job["seconds"], exit=True, file=silent)
            reply, data = _answer(job, data)
            faulthandler.cancel_dump_traceback_later()
            send(replies, reply, data)


def _answer(job: dict[str, Any], data: bytes) -> tuple[Reply, bytes]:
    try:
        reply, result = carry_out(job, data)
        return reply, b"" if result.IsNull() else BinTools.Write_s(result)
    except Failed as failure:
        return failure.reply, b""
    except Exception as error:
        return {"why": "failed", "edge": None, "error": str(error)}, b""


def send(stream: BinaryIO, header: Reply, data: bytes) -> None:
    stream.write(json.dumps({**header, "size": len(data)}).encode() + b"\n" + data)
    stream.flush()


if __name__ == "__main__":
    main()
