"""Asks `worker.py`, and keeps the numbers of edges and corners straight."""

from collections.abc import Sequence
from dataclasses import dataclass, field
from io import BytesIO
from pathlib import Path
from threading import local
from typing import Any

from build123d import Compound, Edge, Face, Solid, Vertex
from nanocct import TopoDS
from nanocct.BinTools import BinTools
from nanocct.TopAbs import TopAbs_ShapeEnum

from everydaycad.blend import numbered
from everydaycad.helper import Helper, TookTooLong

SECONDS = 8  # of work, as in the app
type Shape = Solid | Compound
type Groups = Sequence[tuple[float, Sequence[Edge]]]

_own = local()
_all: list[Helper] = []


def _helper() -> Helper:
    """Each thread has one, so two parts can be tried at the same time."""
    if not hasattr(_own, "helper"):
        worker = Path(__file__).with_name("worker.py")
        _own.helper = Helper(str(worker), "tries fillets")
        _all.append(_own.helper)
    return _own.helper


def stop() -> None:
    """Only once no thread waits for one of them."""
    for helper in _all:
        helper.stop()


def rest() -> None:
    """Stops the one of this thread. It starts again when it is needed."""
    _helper().stop()


def is_sound(shape: Shape) -> bool:
    """Whether it passes the checks itself. Some parts are broken before any fillet."""
    job = {"kind": "check", "seconds": 4 * SECONDS}
    try:
        reply, _ = _helper().ask(job, BinTools.Write_s(shape.wrapped))
    except (TookTooLong, EOFError):
        return False
    return reply["is_sound"]


@dataclass
class Found:
    why: str | None
    """Why not, or None if it passes every check of the app."""
    ms: float
    more: dict[str, Any] = field(default_factory=dict)
    shape: Compound | None = None

    @property
    def is_done(self) -> bool:
        return self.why is None


def edges_of(shape: Shape) -> list[Edge]:
    return numbered(shape, TopAbs_ShapeEnum.TopAbs_EDGE, Edge)


def faces_of(shape: Shape) -> list[Face]:
    return numbered(shape, TopAbs_ShapeEnum.TopAbs_FACE, Face)


def corners_of(shape: Shape) -> list[Vertex]:
    return numbered(shape, TopAbs_ShapeEnum.TopAbs_VERTEX, Vertex)


def attempt(kind: str, shape: Shape, groups: Groups, **more: Any) -> Found:
    """`is_otherwise=True` is the app's second way, for after the first one failed."""
    edges = edges_of(shape)

    def place(edge: Edge) -> int:
        return next(at for at, it in enumerate(edges) if it.is_same(edge))

    job = {
        "kind": kind,
        "groups": [
            {"size": size, "edges": [place(edge) for edge in picked]}
            for size, picked in groups
        ],
        "edges": len(edges),
        "seconds": SECONDS,
        **more,
    }
    sent = BinTools.Write_s(shape.wrapped)
    try:
        try:
            reply, data = _helper().ask(job, sent)
        except EOFError:  # As in the app. A real crash comes back.
            reply, data = _helper().ask(job, sent)
    except TookTooLong as error:
        return Found("busy" if error.was_busy else "slow", SECONDS * 1000)
    except EOFError:
        return Found("crashed", 0)
    why, ms = reply.pop("why"), reply.pop("ms")
    return Found(why, ms, reply, _read(data) if data else None)


def _read(data: bytes) -> Compound:
    result = TopoDS.TopoDS_Shape()
    BinTools.Read_s(result, BytesIO(data))
    if result.ShapeType() == TopAbs_ShapeEnum.TopAbs_COMPOUND:
        return Compound(TopoDS.Compound(result))
    return Compound([Solid(TopoDS.Solid(result))])
