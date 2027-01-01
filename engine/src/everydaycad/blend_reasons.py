"""Finds out what to say about an edge that can't be rounded or bevelled.

Often it isn't the size, so nothing is blamed before it was tried on this very part. The
same goes for what helps, and a size is only named if exactly that one was tried, with
the other edges of the step. What is better for the part is tried first: an earlier
fillet that takes the edge along, or a step of its own, and only then a smaller size.
"""

from collections.abc import Callable, Collection, Iterable, Sequence
from dataclasses import dataclass, replace
from math import floor, log10
from typing import Literal, Protocol

from build123d import Edge, Vertex

from everydaycad.blend import SAME, STOPPED, Group, Kind, budget
from everydaycad.blend_ways import Behind, Tries
from everydaycad.naming import NamedSolid
from everydaycad.shapes import find_shapes

STEPS_DOWN = 5
"""How often it goes down to a quarter of the size until one works. That is to less than
a thousandth, as a typo can make a size far too big."""
HALVINGS = 5
"""How often the room above that one is halved then, to find the largest one."""
TINY = 0.01  # mm
"""No smaller size is worth a try, unless it isn't much smaller than what was asked."""
CRASHES = 2
"""Each one costs half a second, as the process has to start again."""
ALONG = 0.5, 0.7, 0.3, 0.9, 0.1
"""Places on an edge to know it again by, as a fillet can take its end away."""


type Place = tuple[int, int]
"""The number of a group, and of an edge in it."""


class Earlier(Protocol):
    """A fillet or chamfer from before that ends beside the edge."""

    @property
    def name(self) -> str: ...

    def can_take(self, others: Collection[Place]) -> bool:
        """Whether all works if it takes the edge, and the step keeps these others."""
        ...

    def is_in_the_way(self) -> bool:
        """Whether the edge works by itself on the part from before it."""
        ...


@dataclass(frozen=True)
class Reason:
    """What is known about an edge that can't be done."""

    way_out: Literal["earlier step", "own step", "size", "none"]
    earlier: str = ""
    """The name of the step that is in the way."""
    is_together: bool = False
    """Whether it only fails together with the others."""
    size: float = 0.0
    """The largest one that was found to work, in mm."""
    is_for_all: bool = False
    """Whether that is the size of every edge in the step."""

    def is_hopeless(self, size: float) -> bool:
        """Whether this edge can have next to nothing of that size, even by itself, and
        nothing else says why."""
        if self.is_together or self.earlier:
            return False
        return self.way_out == "none" or self.size < size / 10


class Search:
    """Looks for the reason. `picked` is the edge, with those on copies of it."""

    def __init__(
        self,
        kind: Kind,
        part: NamedSolid,
        groups: Sequence[Group],
        failed: Place,
        picked: Collection[Place],
        keep_going: Callable[[], None],
        unit: float = 1,
        behind: Behind | None = None,
    ) -> None:
        """`unit` is what the file counts in, in mm. Sizes are round ones in that."""
        self._kind: Kind = kind
        self._groups = groups
        self._keep_going = keep_going
        self._unit = unit
        self._behind = behind
        self._tries = Tries(kind, part, keep_going, behind)
        self._left = budget()
        self._at = failed[0]
        self._size = groups[self._at].size
        self._mine = frozenset(picked)
        every = [(g, e) for g, it in enumerate(groups) for e in range(len(it.edges))]
        self._all = frozenset(every)
        self._before = frozenset(every[: every.index(failed)])
        self.has_run_out = False
        """Whether it stopped early, so that it may find more the next time."""

    def reason(self, earlier: Iterable[Earlier]) -> Reason:
        found = self._reason(list(earlier))
        self.has_run_out |= self._left.is_spent or self._tries.was_slow
        return found

    def _reason(self, earlier: list[Earlier]) -> Reason:
        others = self._others()
        is_together = bool(others) and self._works(self._mine)
        if is_together:
            if self._works_after(others):
                return Reason("own step", is_together=True)
        else:
            for each in earlier:
                if each.can_take(others):
                    return Reason("earlier step", earlier=each.name)
        is_one_size = len(self._groups) == 1
        places = others | self._mine
        # Other edges fail with this size too, so one that all can have comes first.
        if places != self._all and (size := self._largest(self._all)):
            return Reason("size", is_together=True, size=size, is_for_all=is_one_size)
        if size := self._largest(places):
            is_all = is_one_size and places == self._all
            return Reason("size", is_together=is_together, size=size, is_for_all=is_all)
        if is_together:
            return Reason("none", is_together=True)
        for each in earlier:
            if each.is_in_the_way():
                return Reason("none", earlier=each.name)
        # A smaller size can work, only not with the others.
        return Reason("none", is_together=bool(others and self._largest(self._mine)))

    def _others(self) -> frozenset[Place]:
        """The other edges, or if those don't all work either, those before it."""
        for others in (self._all - self._mine, self._before - self._mine):
            if others and self._works(others):
                return others
        return frozenset()

    def _chosen(self, places: Collection[Place], size: float) -> list[Group]:
        """These edges, with this size for the group that fails."""
        found: list[Group] = []
        for g, group in enumerate(self._groups):
            edges = [edge for e, edge in enumerate(group.edges) if (g, e) in places]
            if edges:
                found.append(Group(size if g == self._at else group.size, edges))
        return found

    def _works(self, places: Collection[Place]) -> bool:
        return self._tries.why_not(self._chosen(places, self._size)) is None

    def _works_after(self, others: Collection[Place]) -> bool:
        """Whether it works in a step of its own after this one."""
        solid = self._tries.solid(self._chosen(others, self._size))
        if not solid:
            return False
        there = [edge.shape for edge in find_shapes(solid).edges]
        picked = [self._groups[g].edges[e] for g, e in sorted(self._mine)]
        found = [same_edge(edge, there) for edge in picked]
        edges = list(dict.fromkeys(edge for edge in found if edge))
        if None in found:
            return False
        old = self._behind
        behind = old and replace(
            old, earlier=lambda: [*old.earlier(), *solid.rounded[-1:]]
        )
        tries = Tries(self._kind, solid, self._keep_going, behind)
        works = tries.why_not([Group(self._size, edges)]) is None
        self.has_run_out |= tries.was_slow
        return works

    def _largest(self, places: Collection[Place]) -> float | None:
        """About the largest size that these can have. Exactly that one was tried."""
        low, high = 0.0, self._size
        least = min(TINY, high / 64)
        crashes = downs = halvings = 0
        while (halvings if low else downs) < (HALVINGS if low else STEPS_DOWN):
            size = a_little_less((low + high) / 2 if low else high / 4, self._unit)
            if self._left.is_spent or not max(low, least) < size < high:
                break
            halvings, downs = halvings + bool(low), downs + (not low)
            why = self._tries.why_not(self._chosen(places, size))
            crashes += why == "crashed"
            if why in STOPPED or crashes == CRASHES:
                break
            if why is None:
                low = size
            else:
                high = size
        return low or None


def same_edge(edge: Edge, among: Iterable[Edge]) -> Edge | None:
    """The same edge on the part before or after a step, which can have cut it off."""
    among = list(among)
    for at in ALONG:
        place = Vertex(*(edge @ at))
        if found := next((it for it in among if it.distance_to(place) < SAME), None):
            return found
    return None


def a_little_less(size: float, unit: float = 1, digits: int = 2) -> float:
    """Its first digits in this unit, without rounding up. All in mm."""
    last = 10.0 ** (floor(log10(size / unit)) + 1 - digits)
    return float(f"{floor(size / unit / last * (1 + 1e-9)) * last * unit:g}")
