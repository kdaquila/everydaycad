"""Rounds and bevels edges, and checks the result, in a process of its own.

Open CASCADE can crash or never finish on ordinary shapes when it does this, and nothing
in Python can stop that. Here it only takes this process along, and `blend.py` can say
which edge it was.

It is started as a plain file, so it can't import anything else of ours, and it loads
only the few libraries it needs. Each job is one line of JSON and a solid, and so is
each reply. Faces, edges and corners are numbered as `TopExp` finds them, from 0.
"""

import faulthandler
import io
import json
import os
import sys
from collections.abc import Iterator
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
from nanocct.BRepExtrema import BRepExtrema_DistShapeShape, BRepExtrema_SupportType
from nanocct.BRepFilletAPI import BRepFilletAPI_MakeChamfer, BRepFilletAPI_MakeFillet
from nanocct.BRepGProp import BRepGProp
from nanocct.GeomAbs import GeomAbs_CurveType
from nanocct.gp import gp_Pnt, gp_Vec
from nanocct.GProp import GProp_GProps
from nanocct.Message import Message
from nanocct.NCollection import (
    NCollection_IndexedMap__TopoDS_Shape__TopTools_ShapeMapHasher as Numbered,
)
from nanocct.STEPControl import (
    STEPControl_Reader,
    STEPControl_StepModelType,
    STEPControl_Writer,
)
from nanocct.TopAbs import TopAbs_ShapeEnum
from nanocct.TopExp import TopExp
from nanocct.TopoDS import TopoDS_Edge, TopoDS_Shape, TopoDS_Shell

FACE = TopAbs_ShapeEnum.TopAbs_FACE
EDGE = TopAbs_ShapeEnum.TopAbs_EDGE
VERTEX = TopAbs_ShapeEnum.TopAbs_VERTEX

LOOSE = 1e-3
"""mm. How far apart things that should meet can be. Good results are below 1e-4, and
the ones that Open CASCADE wrongly calls valid were above 4e-3."""
UNEVEN = 0.01
"""How much of its size a bevel can get wider or narrower along the edge."""
MOVED = 1e-4
"""mm. How far saving and reopening may move the faces, on average."""

type Reply = dict[str, Any]


class Failed(Exception):
    def __init__(self, why: str, edge: int | None = None) -> None:
        super().__init__(why)
        self.reply: Reply = {"why": why, "edge": edge}


def number(shape: TopoDS_Shape, kind: TopAbs_ShapeEnum) -> Numbered:
    found = Numbered()
    TopExp.MapShapes_s(shape, kind, found)
    return found


def each(numbered: Numbered) -> Iterator[TopoDS_Shape]:
    return (numbered.FindKey(at) for at in range(1, numbered.Extent() + 1))


def carry_out(job: dict[str, Any], solid: TopoDS_Shape) -> tuple[Reply, TopoDS_Shape]:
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
            work.Add(group["size"], edge)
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
    kept = {news.FindIndex(face) for face in each(faces)}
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
    """
    ends: dict[int, int] = {}
    corners = number(solid, VERTEX)
    for index in picked:
        for vertex in each(number(edges.FindKey(index + 1), VERTEX)):
            ends[corners.FindIndex(vertex)] = index
    leaving: dict[int, list[gp_Vec]] = {}
    for shape in each(edges):
        edge = TopoDS.Edge(shape)
        if BRep_Tool.Degenerated_s(edge):
            continue
        first, last = TopExp.FirstVertex_s(edge), TopExp.LastVertex_s(edge)
        for vertex, sign in ((first, 1), (last, -1)):
            at = corners.FindIndex(vertex)
            if at in ends:
                leaving.setdefault(at, []).append(_way(edge, sign))
    for at, ways in leaving.items():
        for place, way in enumerate(ways):
            if any(way.Dot(other) > 1 - 1e-8 for other in ways[:place]):
                return ends[at]
    return None


def _way(edge: TopoDS_Edge, sign: int) -> gp_Vec:
    curve = BRepAdaptor_Curve(edge)
    at, way = gp_Pnt(), gp_Vec()
    curve.D1(curve.FirstParameter() if sign > 0 else curve.LastParameter(), at, way)
    size = way.Magnitude()
    return way.Multiplied(sign / size) if size > 1e-12 else way


# Checking. "Valid" only says that everything meets within what each corner and edge
# says about itself, and that can be millimetres.


def _check(
    result: TopoDS_Shape, touched: list[TopoDS_Shape], made: list[TopoDS_Shape]
) -> None:
    if not BRepCheck_Analyzer(result).IsValid():
        raise Failed("broken")
    if _is_open(result):
        raise Failed("open")
    if _widest_gap(touched) > LOOSE:
        raise Failed("loose")
    if _crosses(result, made):
        raise Failed("crosses")
    if not _survives_saving(touched):
        raise Failed("unsaved")


def _crosses(result: TopoDS_Shape, made: list[TopoDS_Shape]) -> bool:
    """Whether a new face runs into one that it doesn't share a corner with, such as the
    inside of a hollow box. Open CASCADE doesn't cut the two, and calls that valid."""
    boxes = [(face, _box(face)) for face in each(number(result, FACE))]
    for face in made:
        box, corners = _box(face), number(face, VERTEX)
        for other, around in boxes:
            if box.IsOut(around) or face.IsSame(other):
                continue
            if any(corners.Contains(it) for it in each(number(other, VERTEX))):
                continue
            apart = BRepExtrema_DistShapeShape(face, other)
            if not apart.IsDone() or apart.Value() < LOOSE:
                return True
    return False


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


# Talking to `blend.py`


def main() -> None:
    jobs = sys.stdin.buffer
    # Open CASCADE prints what it does, and that mustn't get between the replies.
    replies = os.fdopen(os.dup(1), "wb")
    nowhere = os.open(os.devnull, os.O_WRONLY)
    os.dup2(nowhere, 1)
    messenger = Message.DefaultMessenger_s()
    for printer in list(messenger.Printers()):
        messenger.RemovePrinter(printer)
    send(replies, {}, b"")  # ready
    with open(os.devnull, "w") as silent:
        while line := jobs.readline():
            job = json.loads(line)
            data = jobs.read(job["size"])
            # This stops the process from outside Python, even if nobody waits for it
            # any more.
            faulthandler.dump_traceback_later(job["seconds"], exit=True, file=silent)
            reply, data = _answer(job, data)
            faulthandler.cancel_dump_traceback_later()
            send(replies, reply, data)


def _answer(job: dict[str, Any], data: bytes) -> tuple[Reply, bytes]:
    try:
        solid = TopoDS_Shape()
        BinTools.Read_s(solid, io.BytesIO(data))
        reply, result = carry_out(job, solid)
        return reply, BinTools.Write_s(result)
    except Failed as failure:
        return failure.reply, b""
    except Exception as error:
        return {"why": "failed", "edge": None, "error": str(error)}, b""


def send(stream: BinaryIO, header: Reply, data: bytes) -> None:
    stream.write(json.dumps({**header, "size": len(data)}).encode() + b"\n" + data)
    stream.flush()


if __name__ == "__main__":
    main()
