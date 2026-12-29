"""Moves and turns some of a sketch in one piece, by an exact amount.

Dragging in `motion` follows a pull, and goes wherever that leads. Here the amount is
given, and what is moved keeps its shape. Everything that hangs on it comes along, but
no more than it has to.
"""

import math
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING

import numpy as np
from numpy.typing import NDArray

from everydaycad.equations import Numbers, Places, make, one_thread
from everydaycad.format_types import Curve
from everydaycad.paths import JUMP, LEAP, TINY, spot
from everydaycad.relations import (
    Gap,
    Held,
    Place,
    Radius,
    Relation,
    Spot,
    ids_in,
    is_fixed,
)
from everydaycad.solver import MET

if TYPE_CHECKING:
    from everydaycad.motion import Motion

STEP = math.radians(10)  # how far it turns before everything else follows
SMALLEST_STEP = 1 / 64  # of a step, before it counts as stuck
HOLDS = 1e-5  # how much of a hold is a constraint's, next to the strongest one
TRIAL = math.radians(1)  # how far it has to turn to count as something that can
# How weak a way to move may be, next to the strongest. Rules that partly repeat each
# other leave ways that hardly change anything, and those would lead far away.
WEAKEST = (1e-3, 1e-9)
SPARE = 1e-7  # how far off a first small movement may be, next to its size


@dataclass(frozen=True)
class _Pose:
    """How far the piece has come: turned about its center, and then shifted."""

    angle: float
    shift: Spot
    at: Numbers
    """Every coordinate of the sketch then."""


@dataclass(frozen=True)
class _Way:
    """What may move along."""

    others: Places
    """Coordinates outside the piece."""
    is_pinned: bool
    """Whether the center of the piece goes exactly where it should. If not, it may
    slide, such as when a corner is tied down and it has to turn about that."""


class Body:
    """Some points and shapes of a sketch, as one piece."""

    @one_thread
    def __init__(
        self,
        motion: "Motion",
        points: Sequence[int],
        radii: Sequence[int],
        about: Spot | None = None,
    ) -> None:
        self._motion = motion
        at = motion.layout.points
        self._others = [
            it for it in motion.drawings if at[next(iter(it.points))] not in points
        ]
        """Drawings that aren't in this piece, and can be moved along by it."""
        self._rules = self._find_rules()
        mine_too = {*points}
        turning = frozenset(
            shape.id
            for shape in motion.sketch.shapes
            if isinstance(shape, Curve) and {at[shape.start], at[shape.end]} <= mine_too
        )
        self._equations, self._source = make(
            [rule for _, rule in self._rules],
            motion.layout,
            motion.start,
            share=False,
            turning=turning,
        )
        self._xs = np.array(points, dtype=np.intp)
        count = motion.layout.count
        mine = np.zeros(count, dtype=np.bool_)
        mine[self._xs] = mine[self._xs + 1] = mine[list(radii)] = True
        self._can = self._equations.unknown < self._equations.count
        self._can[motion.layout.turn] = False
        start = motion.coordinates
        self._from = np.stack([start[self._xs], start[self._xs + 1]])
        self.is_round = len(self._xs) == 1
        """Whether turning it about its middle changes nothing, as with a circle."""
        self._is_given = about is not None
        self.center: Spot = about or self._middle(radii)
        """What it turns about, if nothing is in the way of that."""
        self._trail = [_Pose(0, (0, 0), start)]
        self._first_slopes = self._both(start)[1]
        self._mine = mine
        self._rings = self._find_rings(mine)

    def _find_rules(self) -> list[tuple[str, Relation]]:
        """The rules of the sketch, with a drawing as so many distances. Only what
        something is about needs one, and `_follow_drawings` sees to the rest."""
        motion = self._motion
        rules = [it for it in motion.rules if not isinstance(it[1], Held)]
        used = {id for _, rule in rules for id in ids_in(rule)}
        centers = motion.layout.centers
        used |= {centers[id] for id in used if id in centers}
        for held in self._others:
            first, *rest = held.points
            x, y = held.points[first]
            for id in used.intersection(rest):
                a, b = held.points[id]
                rules += [
                    ("", Gap(0, first, id, a - x)),
                    ("", Gap(1, first, id, b - y)),
                ]
            for id in used & held.radii.keys():
                rules.append(("", Radius(id, held.radii[id])))
        # What is level in a drawing stops it from turning, like in anything else.
        points = motion.start.points
        for id, rule in motion.settled:
            if isinstance(rule, Gap):
                size = points[rule.b][rule.axis] - points[rule.a][rule.axis]
                rules.append((id, Gap(rule.axis, rule.a, rule.b, size)))
        return rules

    def _follow_drawings(self, at: Numbers) -> Numbers:
        """Bring all of each other drawing to where its first point went."""
        if not self._others:
            return at
        at = at.copy()
        numbers, start = self._motion.layout.points, self._motion.coordinates
        for held in self._others:
            xs = np.array([numbers[id] for id in held.points], dtype=np.intp)
            for axis in (0, 1):
                gone = at[xs[0] + axis] - start[xs[0] + axis]
                at[xs + axis] = start[xs + axis] + gone
        return at

    def _middle(self, radii: Sequence[int]) -> Spot:
        """The middle of the box around it."""
        low, high = self._from.min(axis=1), self._from.max(axis=1)
        layout = self._motion.layout
        at = {n: layout.points[layout.centers[id]] for id, n in layout.radii.items()}
        for n in radii:
            center = self._trail_start(at[n])
            radius = float(self._motion.coordinates[n])
            low = np.minimum(low, center - radius)
            high = np.maximum(high, center + radius)
        return spot((low + high) / 2)

    def _trail_start(self, first: int) -> Numbers:
        return self._motion.coordinates[[first, first + 1]]

    def _find_rings(self, mine: NDArray[np.bool_]) -> list[Places]:
        """The coordinates that may move along: none, those right beside the piece, and
        so on, up to everything that hangs together with it."""
        slopes = np.abs(self._first_slopes) > TINY
        reached = mine
        rings: list[Places] = [np.zeros(0, dtype=np.intp)]
        while True:
            touched = slopes[:, reached].any(axis=1)
            wider = reached | (slopes[touched].any(axis=0) & self._can)
            # Both x and y of a point, and never just half of it.
            for id in self._motion.items:
                at = self._motion.items[id]
                if wider[at].any():
                    wider[at] = self._can[at]
            if (wider == reached).all():
                return rings
            reached = wider
            ring = np.flatnonzero(reached & ~mine)
            if len(ring):
                rings.append(ring)

    # The sums

    def _both(self, coordinates: Numbers) -> tuple[Numbers, Numbers]:
        """How far off everything is, and how that changes with each coordinate."""
        equations = self._equations
        unknowns = np.zeros(equations.count + 1)
        unknowns[equations.unknown] = coordinates - equations.base
        errors, slopes = equations.both(unknowns[:-1])
        wide = np.concatenate([slopes, np.zeros((len(slopes), 1))], axis=1)
        return errors, wide[:, equations.unknown]

    def _columns(self, slopes: Numbers, way: _Way) -> Numbers:
        """How the errors change with what may move along."""
        others = slopes[:, way.others]
        if way.is_pinned:
            return others
        slide = [slopes[:, self._xs + axis].sum(axis=1) for axis in (0, 1)]
        return np.column_stack([*slide, others])

    def _start_of(self, angle: float, shift: Spot) -> Numbers:
        """How the coordinates begin to change on the way to there."""
        change = np.zeros(self._motion.layout.count)
        x, y = self._from - np.array(self.center)[:, None]
        change[self._xs] = shift[0] - angle * y
        change[self._xs + 1] = shift[1] + angle * x
        change[self._motion.layout.turn] = angle
        return change

    def _ways(self, *, is_pinned: bool) -> Iterator[_Way]:
        for pinned in (True,) if is_pinned else (True, False):
            for ring in self._rings:
                yield _Way(ring, pinned)

    def _follow(self, change: Numbers, way: _Way) -> tuple[Numbers, Numbers]:
        """How the rest has to follow a small change, and what is off even then."""
        slopes = self._first_slopes
        off = slopes @ change
        columns = self._columns(slopes, way)
        if not columns.shape[1]:
            return np.zeros(0), off
        found = np.linalg.lstsq(columns, -off, rcond=1e-9)[0]
        return found, off + columns @ found

    def _fits(self, change: Numbers, way: _Way) -> bool:
        size = max(float(np.abs(change).max(initial=0)), TINY)
        _, off = self._follow(change, way)
        return bool(np.abs(off).max(initial=0) < SPARE * size)

    # What is possible

    @property
    @one_thread
    def can_turn(self) -> bool:
        """Whether it can turn a little, at least one way round."""
        # A first small movement isn't enough to tell. A level dimension of something
        # level doesn't change with that, and still stops it.
        before = self._trail
        try:
            for angle in (TRIAL, -TRIAL):
                self._trail = before[:1]
                self._go(angle, None)
                if self._trail[-1].angle == angle:
                    return True
        finally:
            self._trail = before
        return False

    @property
    @one_thread
    def pivot(self) -> Spot:
        """What it really turns about at first: its center, unless something is tied
        down somewhere else."""
        change = self._start_of(1, (0, 0))
        for way in self._ways(is_pinned=False):
            if not self._fits(change, way):
                continue
            if way.is_pinned:
                break
            x, y = self._follow(change, way)[0][:2].tolist()
            return self.center[0] - y, self.center[1] + x
        return self.center

    @one_thread
    def held_by(self, angle: float = 1, shift: Spot | None = None) -> list[str]:
        """The constraints and dimensions that keep it from turning, or from shifting
        this way. Empty if nothing does."""
        change = self._start_of(angle, shift or (0, 0))
        way = _Way(self._rings[-1], shift is not None or self._is_given)
        # What is off after everything has done its best is what the rules pull with.
        _, off = self._follow(change, way)
        size = max(float(np.abs(change).max(initial=0)), TINY)
        most = float(np.abs(off).max(initial=0))
        if most < SPARE * size:
            # It could begin to move, so look at what is in the way further on.
            at = self._put_at(angle, shift or (0, 0))
            at, _ = self._settle(at, way, WEAKEST[0])
            off = self._both(at)[0]
            most = float(np.abs(off).max(initial=0))
            if most < MET:
                return []
        rules = self._rules
        pulling = np.flatnonzero(np.abs(off) > HOLDS * most).tolist()
        ids = {rules[self._source[row]][0] for row in pulling}
        # An arc has rules of its own, which nobody can take away.
        sketch = self._motion.sketch
        every = (*sketch.constraints, *sketch.dimensions)
        return [rule.id for rule in every if rule.id in ids]

    # Going there

    @one_thread
    def turn(self, angle: float) -> float:
        """Turn it to this angle, in radians from how it started, or as far that way as
        it goes. Gives back the angle that it got to."""
        self._go(angle, None)
        return self._trail[-1].angle

    @one_thread
    def go(self, angle: float, by: Spot | None = None) -> bool:
        """Turn it by exactly this angle, and shift it by exactly this much. Only for
        once, from where it started. If it can't get there, it stays where it was."""
        self._go(angle, by)
        last = self._trail[-1]
        if last.angle == angle and by in (None, last.shift):
            return True
        del self._trail[1:]
        return False

    @property
    def place(self) -> Place:
        """Where everything is now."""
        return self._motion.layout.place(self._follow_drawings(self._trail[-1].at))

    @property
    def changed(self) -> Place:
        """The same, but only what isn't where it started."""
        start, now = self._motion.start, self.place
        return Place(
            {
                id: at
                for id, at in now.points.items()
                if not is_fixed(id) and math.dist(at, start.points[id]) > MET
            },
            {
                id: radius
                for id, radius in now.radii.items()
                if not is_fixed(id) and abs(radius - start.radii[id]) > MET
            },
        )

    def _go(self, angle: float, by: Spot | None) -> None:
        trail = self._trail
        # Going back retraces the way here, so that everything goes back too.
        while len(trail) > 1 and not (
            0 <= trail[-1].angle <= angle or angle <= trail[-1].angle <= 0
        ):
            trail.pop()
        given = by is not None or self._is_given
        ways = list(self._ways(is_pinned=given))
        change = self._start_of(angle, by or (0, 0))
        fitting = [way for way in ways if self._fits(change, way)]
        if not fitting:
            return
        # The widest ways help where the narrow one that starts well gets stuck.
        for way in dict.fromkeys([0, *range(1, len(fitting))]):
            self._walk(fitting[way], angle, by)
            if trail[-1].angle == angle and trail[-1].shift == (by or trail[-1].shift):
                return

    def _walk(self, way: _Way, angle: float, by: Spot | None) -> None:
        trail = self._trail
        first = trail[-1]
        pieces = max(math.ceil(abs(angle - first.angle) / STEP), 1)
        done, step = 0.0, 1 / pieces
        while done < 1:
            next = 1.0 if done + step > 1 - TINY else done + step
            turned = angle if next == 1 else first.angle + (angle - first.angle) * next
            shift = first.shift
            if by is not None:
                shift = by if next == 1 else (by[0] * next, by[1] * next)
            if pose := self._reach(trail[-1], way, turned, shift):
                trail.append(pose)
                done = next
                continue
            step /= 2
            if step < SMALLEST_STEP / pieces:
                return

    def _reach(self, now: _Pose, way: _Way, angle: float, shift: Spot) -> _Pose | None:
        """One step on, with every rule met. None if that can't be done."""
        for weakest in WEAKEST:
            start = self._put_at(angle, shift, now.at)
            at, slid = self._settle(start, way, weakest)
            if np.abs(self._both(at)[0]).max(initial=0) > MET:
                continue
            if not self._motion.spans.are_fine(at, self._motion.coordinates, now.at):
                continue
            went = np.abs(at - now.at)
            jump = max(LEAP * went[self._mine].max(), JUMP * self._motion.size)
            if went.max() <= jump:
                return _Pose(angle, (shift[0] + slid[0], shift[1] + slid[1]), at)
        return None

    def _put_at(
        self, angle: float, shift: Spot, others: Numbers | None = None
    ) -> Numbers:
        """Every coordinate with only the piece moved."""
        cos, sin = math.cos(angle), math.sin(angle)
        x, y = self._from - np.array(self.center)[:, None]
        at = (self._motion.coordinates if others is None else others).copy()
        at[self._xs] = self.center[0] + shift[0] + cos * x - sin * y
        at[self._xs + 1] = self.center[1] + shift[1] + sin * x + cos * y
        at[self._motion.layout.turn] = angle
        return at

    def _settle(self, at: Numbers, way: _Way, weakest: float) -> tuple[Numbers, Spot]:
        """Let everything else follow as well as it can. Also says how far the piece
        had to slide for that."""
        at, slid = at.copy(), np.zeros(2)
        for _ in range(12):
            errors, slopes = self._both(at)
            if np.abs(errors).max(initial=0) < MET / 10:
                break
            columns = self._columns(slopes, way)
            if not columns.shape[1]:
                break
            fix = np.linalg.lstsq(columns, -errors, rcond=weakest)[0]
            if not way.is_pinned:
                for axis in (0, 1):
                    at[self._xs + axis] += fix[axis]
                    slid[axis] += fix[axis]
                fix = fix[2:]
            at[way.others] += fix
        return at, spot(slid)
