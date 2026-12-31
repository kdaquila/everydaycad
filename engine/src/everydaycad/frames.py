"""Where the copies on a part are, seen from what each is a copy of.

Which way an edge goes is told as it is on the original, so that a name is true for the
same edge on every copy: `row/2(bar/o1) & row/2(bar/top)[from ..., to ..., along y]` has
the `along y` of the original, also where that copy is turned. The start of a name says
what copy it is on. This goes by that text, and doesn't use the CAD libraries.
"""

import re
from collections.abc import Callable, Collection, Iterable, Mapping
from dataclasses import dataclass, field, replace

from everydaycad.placing import DRAWN, Placing
from everydaycad.repeating import STEPS, end_of_name

WHOLE = re.compile(r"(?:[a-z]*[0-9]+|from)\(")
"""What stands before a name that is taken as a whole: `2(` or `from(`."""


@dataclass(frozen=True)
class Frame:
    place: Placing = DRAWN
    within: tuple[str, ...] = ()
    """What put it there, from the outside in."""

    def then(self, place: Placing) -> "Frame":
        return replace(self, place=self.place.then(place))

    def on(self, copy: str) -> "Frame":
        return replace(self, within=(copy, *self.within))


@dataclass(frozen=True)
class Frames:
    rest: Frame = Frame()
    """For all that has no other one."""
    by_start: Mapping[str, Frame] = field(default_factory=dict[str, Frame])
    """By how names start, such as `row/2(`. The longest one that fits counts."""

    def moved(self, place: Placing) -> "Frames":
        """Once all of the solid is put somewhere else."""
        every = {start: it.then(place) for start, it in self.by_start.items()}
        return Frames(self.rest.then(place), every)

    def renamed(self, copy: str, called: Callable[[str], str]) -> "Frames":
        """Once all names say that this is on a copy. `called` does that to the start
        of a name, and to nothing it gives the start that they all have."""
        every = {called(start): it.on(copy) for start, it in self.by_start.items()}
        return Frames(by_start={called(""): self.rest.on(copy), **every})

    def by_step(self, steps: Iterable[str]) -> "Frames":
        """The same without a rest, as names of other solids come next to these. `steps`
        are those that made the solid."""
        steps = [*steps]
        called = f"#{steps[0]}" if steps else "#"
        every = {start: it.on(called) for start, it in self.by_start.items()}
        for step in steps:
            if not any(f"{step}/".startswith(start) for start in self.by_start):
                every[f"{step}/"] = self.rest.on(called)
        return Frames(by_start=every)

    def with_others(self, others: Collection["Frames"]) -> "Frames":
        """Once others are combined with this one."""
        every = {start: it for one in others for start, it in one.by_start.items()}
        return Frames(self.rest, {**every, **self.by_start}) if every else self

    def of(self, name: str) -> Placing | None:
        """Where the thing with this name is. An edge where a copy meets the rest is on
        the copy. None if it is between two copies, as no original has that edge."""
        if not self.by_start:
            return self.rest.place
        found: list[Frame] = []
        at = 0
        while steps := STEPS.search(name, at):
            found.append(self._at(name[steps.start() :]))
            at = steps.end()
            if WHOLE.match(name, at):
                at = end_of_name(name, at)
        inner = max(found or [self.rest], key=lambda it: len(it.within))
        if any(it.within != inner.within[: len(it.within)] for it in found):
            return None
        return inner.place

    def _at(self, name: str) -> Frame:
        starts = [it for it in self.by_start if name.startswith(it)]
        return self.by_start[max(starts, key=len)] if starts else self.rest


AS_DRAWN = Frames()
