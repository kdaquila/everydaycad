"""Finds edges that Open CASCADE has in pieces, though they are one to a person.

A round face has a seam, a line along it where its circle starts and ends. Where that
comes out in the middle of an edge, Open CASCADE splits the edge there. The pieces have
the same two faces beside them and run on into each other smoothly. That can stay so
when a later cut takes the seam away, so the seam itself doesn't have to be there.
"""

from collections.abc import Mapping, Sequence

from build123d import Edge, Face, Vector, Vertex
from nanocct.BRep import BRep_Tool
from nanocct.BRepBuilderAPI import BRepBuilderAPI_MakeEdge
from nanocct.Geom import Geom_BoundedCurve, Geom_Curve, Geom_TrimmedCurve
from nanocct.GeomConvert import GeomConvert_CompCurveToBSplineCurve
from nanocct.gp import gp_Pnt, gp_Vec

SMOOTH = 0.1  # degrees
NEAR = 1e-4  # mm that a joined curve may be off, as crossings of curved faces are


def whole_edges(beside: Mapping[Edge, Sequence[Face]]) -> dict[Edge, tuple[Edge, ...]]:
    """Every edge between two faces, and the pieces it is made of, one after the other.

    `beside` has the faces of every edge of a solid, and only one for a seam.
    """
    real = {edge: faces for edge, faces in beside.items() if len(faces) == 2}
    links = _links({edge: it for edge, it in beside.items() if len(it) != 1})
    whole: dict[Edge, tuple[Edge, ...]] = {}
    done: set[Edge] = set()
    for edge in real:
        if edge in done:
            continue
        chain = _chain(edge, links)
        joined = _joined(chain) if len(chain) > 1 else edge
        done.update(chain)
        if joined:
            whole[joined] = tuple(chain)
        else:
            whole.update((piece, (piece,)) for piece in chain)
    return whole


def _links(beside: Mapping[Edge, Sequence[Face]]) -> dict[Edge, list[Edge]]:
    """What each edge goes on into, where nothing else but a seam ends."""
    meeting: dict[Vertex, list[Edge]] = {}
    for edge in beside:
        ends = dict.fromkeys(edge.vertices())
        for vertex in ends:
            # Nothing goes on from a full circle, so that counts twice.
            meeting.setdefault(vertex, []).extend([edge] * (3 - len(ends)))
    links: dict[Edge, list[Edge]] = {}
    for vertex, edges in meeting.items():
        if len(edges) != 2 or edges[0] == edges[1]:
            continue
        one, other = edges
        faces = set(beside[one])
        if (
            len(faces) == 2
            and faces == set(beside[other])
            and _is_smooth(one, other, vertex)
        ):
            links.setdefault(one, []).append(other)
            links.setdefault(other, []).append(one)
    return links


def _chain(edge: Edge, links: Mapping[Edge, Sequence[Edge]]) -> list[Edge]:
    """All that an edge is one with, in order. In a loop it starts with this one."""

    def onward(start: Edge, seen: set[Edge]) -> list[Edge]:
        found: list[Edge] = []
        while new := [it for it in links.get(start, []) if it not in seen]:
            start = new[0]
            seen.add(start)
            found.append(start)
        return found

    seen = {edge}
    after = onward(edge, seen)
    return [*reversed(onward(edge, seen)), edge, *after]


def _curve(edge: Edge) -> tuple[Geom_Curve, float, float]:
    curve, first, last = BRep_Tool.Curve_s(edge.wrapped)
    return curve, first, last


def _is_smooth(one: Edge, other: Edge, vertex: Vertex) -> bool:
    a, b = _way_out(one, vertex), _way_out(other, vertex)
    return a.length > 0 < b.length and a.get_angle(b) > 180 - SMOOTH


def _way_out(edge: Edge, vertex: Vertex) -> Vector:
    """Which way an edge leaves this end of it."""
    curve, first, last = _curve(edge)
    ends = [Vector(curve.Value(at)) for at in (first, last)]
    off = [(end - Vector(vertex)).length for end in ends]
    is_start = off[0] <= off[1]
    at, way = gp_Pnt(), gp_Vec()
    curve.D1(first if is_start else last, at, way)
    return Vector(way) if is_start else -Vector(way)


def _joined(pieces: Sequence[Edge]) -> Edge | None:
    """One edge along all of these. None if Open CASCADE can't."""
    try:
        return _goes_on(pieces) or _put_together(pieces)
    except RuntimeError:  # Open CASCADE's
        return None


def _goes_on(pieces: Sequence[Edge]) -> Edge | None:
    """The curve of the first piece, up to the end of the last. So part of a circle
    stays part of a circle. None if the others don't lie along it."""
    curve, first, last = _curve(pieces[0])
    others = [_curve(piece) for piece in pieces[1:]]
    for step in (1, -1):  # It can also go the other way from there.
        at = last if step > 0 else first
        for other, start, end in others:
            size = end - start
            spots = [Vector(curve.Value(at + step * size * it)) for it in (0, 0.5, 1)]
            own = [Vector(other.Value(start + size * it)) for it in (0, 0.5, 1)]
            if not _is_along(spots, own) and not _is_along(spots, own[::-1]):
                break
            at += step * size
        else:
            ends = (first, at) if step > 0 else (at, last)
            work = BRepBuilderAPI_MakeEdge(curve, *ends)
            return Edge(work.Edge()) if work.IsDone() else None
    return None


def _is_along(ones: Sequence[Vector], others: Sequence[Vector]) -> bool:
    return all((a - b).length < NEAR for a, b in zip(ones, others, strict=True))


def _put_together(pieces: Sequence[Edge]) -> Edge | None:
    trimmed: list[Geom_BoundedCurve] = [
        Geom_TrimmedCurve(*_curve(piece)) for piece in pieces
    ]
    work = GeomConvert_CompCurveToBSplineCurve(trimmed[0])
    if not all(work.Add(it, NEAR) for it in trimmed[1:]):
        return None
    made = BRepBuilderAPI_MakeEdge(work.BSplineCurve())
    return Edge(made.Edge()) if made.IsDone() else None
