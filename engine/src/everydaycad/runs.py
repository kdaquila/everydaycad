"""Tells edges apart by where they start and end, and which way they go.

Cut both sides of a round bar flat, and the curved edges at the top of its two ends lie
between the same two faces, and touch the same others. But with the top on its left, one
of them goes from the first flat side to the second, and the other one goes back. So
their names are `bar/o1 & bar/top[from cut/l1, to cut/l5, along y]`, and the same with
`from cut/l5, to cut/l1, along -y`.

- What is on the left is the first face of the name, seen from outside the part.
- `along` is about which way it goes, from its start straight to its end, by the axes of
  the document. If it is slanted, that is `along x and -y`. It has to be within 60
  degrees of that. On a copy of a part, it is as on the original.

Only edges with a round or curved face beside them have such a name.

Both have to be true. Turn the sketch of the bar over, and the start and end swap, so on
their own they would mean the other edge. But then the way no longer fits. After half a
turn it doesn't either. `fits.ts` in the page follows the same rule.
"""

import re
from collections.abc import Collection, Mapping, Sequence, Set
from dataclasses import dataclass
from math import hypot

from build123d import Edge, Face, GeomType, Vertex
from nanocct import TopoDS
from nanocct.TopAbs import TopAbs_ShapeEnum
from nanocct.TopExp import TopExp, TopExp_Explorer

from everydaycad.placing import Placing, Triple

WITHIN = 0.5
"""The cosine of 60 degrees. A way that a name is given for is at most 45 degrees from
what the name says. In a plane it is at most 30, so what fits is never more than 90 from
what it was."""
IS_ALONG = 0.5 - 1e-6
"""How much of a way of length 1 has to be along an axis for the name to have it."""
ONE_FACE = r"[^,\[\]]+"
TOLD = re.compile(
    rf"(.+?)\[from ({ONE_FACE}), to ({ONE_FACE}), "
    r"along (-?[xyz](?: and -?[xyz])*)\]"
)


@dataclass(frozen=True)
class Told:
    """What a name says about where an edge starts and ends."""

    base: str
    """The name without that."""
    start: str
    end: str
    along: str
    """Such as `x and -y`."""

    def __str__(self) -> str:
        return f"{self.base}[from {self.start}, to {self.end}, along {self.along}]"

    def is_way(self, way: Triple) -> bool:
        """Whether this is about the way that it says."""
        said = [0.0, 0.0, 0.0]
        for each in self.along.split(" and "):
            said["xyz".index(each[-1])] = -1 if each[0] == "-" else 1
        dot = sum(a * b for a, b in zip(said, way, strict=True))
        return dot > WITHIN * hypot(*said)


def read(name: str) -> Told | None:
    """What it says about that, or None if it doesn't."""
    found = TOLD.fullmatch(name)
    return Told(*found.groups()) if found else None


def along(way: Triple) -> str:
    """The axes that something goes along, the way that names say it."""
    return " and ".join(
        f"{'-' if size < 0 else ''}{axis}"
        for axis, size in zip("xyz", way, strict=True)
        if abs(size) >= IS_ALONG
    )


@dataclass(frozen=True)
class Run:
    """Where an edge starts and ends, with one of its faces on the left."""

    start: frozenset[Face]
    """The other faces there."""
    end: frozenset[Face]
    way: Triple
    """From its start straight to its end, with a length of 1."""

    @property
    def back(self) -> "Run":
        """The same with its other face on the left."""
        x, y, z = self.way
        return Run(self.end, self.start, (-x, -y, -z))

    def before(self, place: Placing) -> "Run":
        """How it was before something was put there. In a mirror, left is right."""
        run = Run(self.start, self.end, place.undone.way(self.way))
        return run.back if place.flipped else run

    def ends(self, names: Mapping[Face, Collection[str]]) -> tuple[Set[str], Set[str]]:
        """The names that are only at its start, and those only at its end. One that is
        at both says nothing about which way it goes."""
        start, end = (
            {name for face in faces for name in names[face]}
            for faces in (self.start, self.end)
        )
        return start - end, end - start

    def fits(self, told: Told, names: Mapping[Face, Collection[str]]) -> bool:
        start, end = self.ends(names)
        return told.start in start and told.end in end and told.is_way(self.way)


class Runs:
    """Works out where the edges of a part start and end."""

    def __init__(self, around: Mapping[Vertex, Set[Face]], place: Placing) -> None:
        """`around` has the faces at each corner. `place` is where the part is, seen
        from what it is a copy of."""
        self._around = around
        self._place = place
        self._ways: dict[Face, dict[Edge, TopoDS.TopoDS_Edge]] = {}
        self._flat: dict[Face, bool] = {}

    def find(self, pieces: Sequence[Edge], faces: Sequence[Face]) -> Run | None:
        """For an edge in one or more pieces, with the first of these faces on the left.
        None if it is closed, or if that isn't certain. Two flat faces only meet in one
        straight line. All pieces of that go the same way, so it tells nothing."""
        if all(map(self._is_flat, faces)):
            return None
        left = self._ways_round(faces[0])
        starts: list[Vertex] = []
        ends: list[Vertex] = []
        for piece in pieces:
            if piece not in left:
                return None
            starts.append(Vertex(TopExp.FirstVertex_s(left[piece], True)))
            ends.append(Vertex(TopExp.LastVertex_s(left[piece], True)))
        first = [it for it in starts if it not in ends]
        last = [it for it in ends if it not in starts]
        if len(first) != 1 or len(last) != 1:
            return None
        [start], [end] = first, last
        way = end.center() - start.center()
        if way.length < 1e-6:
            return None
        way = way.normalized()
        own = set(faces)
        run = Run(
            frozenset(self._around.get(start, set[Face]()) - own),
            frozenset(self._around.get(end, set[Face]()) - own),
            (way.X, way.Y, way.Z),
        )
        return run.before(self._place)

    def _is_flat(self, face: Face) -> bool:
        if face not in self._flat:
            self._flat[face] = face.geom_type == GeomType.PLANE
        return self._flat[face]

    def _ways_round(self, face: Face) -> dict[Edge, TopoDS.TopoDS_Edge]:
        """The edges of a face, each the way that has the face on its left. Open CASCADE
        has them like that. Those that it has both ways, as a seam, are left out."""
        if face not in self._ways:
            found: dict[Edge, TopoDS.TopoDS_Edge] = {}
            twice: set[Edge] = set()
            look = TopExp_Explorer(face.wrapped, TopAbs_ShapeEnum.TopAbs_EDGE)
            while look.More():
                there = TopoDS.Edge(look.Current())
                if (edge := Edge(there)) in found:
                    twice.add(edge)
                found[edge] = there
                look.Next()
            self._ways[face] = {it: way for it, way in found.items() if it not in twice}
        return self._ways[face]
