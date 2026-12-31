"""Hollows out a part and leaves walls, and names the faces that this makes.

`blending.py` calls Open CASCADE and measures every wall, in a process of its own. This
decides what to ask it, carries the names over, and finds out how thick walls can be if
they don't fit.

The other side of a wall is named after its face: `hollow/inside(plate/l1)`, or
`hollow/outside(plate/l1)` if the walls go outward. What is left of an opened face is
the rim, and keeps its name. The edge between two of the new faces is named after the
sketch point of the edge between the old ones, such as `hollow/inside(plate/p1)`.

Like a blend, it works on `raw` if it can, and else on the joined shape.
"""

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Literal

from build123d import Compound, Edge, Face, Solid
from nanocct.TopAbs import TopAbs_ShapeEnum

from everydaycad.blend import STOPPED, Namer, Seams, Yes, ask, budget, numbered
from everydaycad.naming import NamedSolid

PATIENCE = 25
"""Seconds that it may work on one, and a bit more for a large part. Nearly all take a
tenth of one, but measuring the walls of a curve can take 3 to 8, and some computers are
a lot slower."""

type Why = Literal[
    "clash",  # two faces that run on into each other need the same wall
    "apart",  # it is in pieces already
    "pieces",  # it would fall apart
    "nothing",  # every face is open
    "hollow",  # it is hollow inside already, and closed
    "room",  # two walls meet in the middle
    "round",  # a rounding is about as big as the wall
    "bend",  # a face bends more tightly than the wall is thick
    "end",  # a curve has no direction where it ends
    "stands",  # a wall stands on an open face
    "wall",  # a wall came out too thin, too thick or not at all
    "failed",
    "broken",
    "open",
    "loose",
    "crosses",
    "unsaved",
    "crashed",
    "slow",
    "busy",  # the computer had no time for it, so nothing may be wrong
]
CERTAIN = {"clash", "pieces", "nothing", "hollow", *STOPPED}


class NotHollowed(ValueError):
    """Walls that can't be made."""

    def __init__(self, why: Why, face: Face | None = None) -> None:
        super().__init__(why)
        self.why: Why = why
        self.face = face
        """Where it fails, as a face of `shape`, if that is known."""
        self.other: Face | None = None
        """The other one, if it is about two."""
        self.size: float | None = None
        """How far apart those two are, or the radius of a rounding."""
        self.works: float | None = None
        """How much of the thickness would work, from 0 to 1, if that is known."""
        self.ran_out_of_time = False
        """Whether it may go better when the computer is less busy."""


@dataclass(frozen=True)
class Walls:
    """How thick the wall at each face of `shape` is, and 0 for one to leave open."""

    thickness: Mapping[Face, float]
    is_outward: bool = False


def hollow(
    step: str,
    solid: NamedSolid,
    walls: Walls,
    keep_going: Callable[[], None] = lambda: None,
) -> NamedSolid:
    """Leave walls along the faces, and nothing in between.

    Raises `NotHollowed` if that doesn't work out, or can't be checked. `keep_going` is
    called along the way, and can raise to stop it.
    """
    if not isinstance(solid.raw, Solid):
        raise NotHollowed("apart")
    work = _Shell(step, solid, walls.is_outward, keep_going)
    done = work.attempt(walls.thickness)
    if isinstance(done, NamedSolid):
        return done
    if done.why not in {*CERTAIN, "room", "end", "stands", "crashed"}:
        done.works = work.largest(walls.thickness)
    done.ran_out_of_time = work.was_stopped
    raise done


class _Shell(Namer):
    def __init__(
        self,
        step: str,
        solid: NamedSolid,
        is_outward: bool,
        keep_going: Callable[[], None],
    ) -> None:
        super().__init__(step, solid)
        self.WALL = "outside" if is_outward else "inside"
        self._is_outward = is_outward
        self._keep_going = keep_going
        self.was_stopped = False
        """Whether anything was, for taking too long."""

    def attempt(self, thickness: Mapping[Face, float]) -> NamedSolid | NotHollowed:
        solid = self._solid
        joined = {raw: at for at, raws in solid.raw_faces_in.items() for raw in raws}
        raw = {raw: thickness[at] for raw, at in joined.items()}
        same = {face: face for face in thickness}
        has_seams = len(solid.raw_names) > len(solid.names)
        first: NotHollowed | None = None
        # Sharp corners are better than arcs, also if only the joined shape has them.
        for joins in [["sharp"], ["arc"]] if has_seams else [["sharp", "arc"]]:
            now = self._ask(solid.raw, raw, joined, joins)
            if isinstance(now, Yes):
                return self._with_edges(self.named(now), now)
            first = first or now
            if now.why in CERTAIN or not has_seams:
                return now
            whole = self._ask(solid.shape, thickness, same, joins)
            if isinstance(whole, Yes):
                if made := self._put_back(whole, thickness):
                    return made
            elif not first.face:
                first = whole
        assert first
        return first

    def _put_back(
        self, whole: Yes, thickness: Mapping[Face, float]
    ) -> NamedSolid | None:
        """The same with the seams of `raw`, after the joined shape was hollowed out."""
        # The rim of walls that go outward is around what was open.
        rims = [face for face, wall in thickness.items() if not wall]
        moved = rims if self._is_outward else []
        return Seams(self, self._solid, whole, moved).put_back()

    def _ask(
        self,
        shape: Compound | Solid,
        thickness: Mapping[Face, float],
        called: Mapping[Face, Face],
        joins: list[str],
    ) -> Yes | NotHollowed:
        self._keep_going()
        faces = numbered(shape, TopAbs_ShapeEnum.TopAbs_FACE, Face)
        job = {
            "kind": "shell",
            "walls": [thickness[face] for face in faces],
            "outward": self._is_outward,
            "joins": joins,
        }
        found = ask(job, shape, PATIENCE + len(faces) / 5)
        if isinstance(found, Yes):
            return found
        places = [found.get(it) for it in ("face", "other")]
        face, other = (None if it is None else called[faces[it]] for it in places)
        error = NotHollowed(found["why"], face)
        self.was_stopped |= error.why in STOPPED
        error.other = other
        error.size = found.get("far")
        return error

    def _with_edges(self, made: NamedSolid, found: Yes) -> NamedSolid:
        """Name the edges between two new faces after a sketch point, where there is
        only one edge between those two, and only one between the old ones."""
        became = {face: news for face, news in found.by_face}
        between: dict[frozenset[Face], list[Edge]] = {}
        beside: dict[Edge, list[Face]] = {}
        for face in made.raw_names:
            for edge in dict.fromkeys(face.edges()):
                beside.setdefault(edge, []).append(face)
        for edge, faces in beside.items():
            between.setdefault(frozenset(faces), []).append(edge)
        for edge, names in self._solid.raw_edges.items():
            sides = [became.get(face, []) for face in self._beside[edge]]
            if len(sides) != 2 or [len(it) for it in sides] != [1, 1]:
                continue
            olds = {tuple(self._beside[edge]), tuple(reversed(self._beside[edge]))}
            alike = [it for it, by in self._beside.items() if tuple(by) in olds]
            there = between.get(frozenset(it for side in sides for it in side), [])
            if len(alike) == len(there) == 1:
                made.raw_edges[there[0]] = [
                    f"{self._step}/{self.WALL}({name})"
                    for name in sorted(names, key=self._solid.age)
                ]
        return made

    def largest(self, thickness: Mapping[Face, float]) -> float | None:
        """About how much of these walls would work, a little below it."""
        low, high = 0.0, 1.0
        left = budget()
        for _ in range(7):
            middle = (low + high) / 2
            tried = self.attempt({it: much * middle for it, much in thickness.items()})
            if isinstance(tried, NamedSolid):
                low = middle
            elif tried.why in {*STOPPED, "crashed"}:
                return None
            else:
                high = middle
            if left.is_spent:
                break
        return low or None
