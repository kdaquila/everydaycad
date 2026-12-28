"""Moves the outline of an area out or in, all along it by the same distance.

"Out" makes the area bigger: its outside goes out, and the holes in it get smaller. "In"
is the other way round, and is below 0 here. Lines stay parallel, and arcs and circles
keep their center. Corners stay corners: what meets there goes on until it meets again.

Where a corner opens, the two sides have to go on for a bit. There are two ways. In the
first, a curve goes on along itself, and an arc along its circle. If that doesn't work,
both go on straight. Only that works at the end of a curve that has no handle there, as
the curve is infinitely bent in that place.

The outline has to keep every line it has, and can't run into itself. Otherwise this
says how far it can go. This is all flat, and doesn't use the CAD libraries.
"""

import cmath
import math
from bisect import bisect, insort
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, replace
from functools import cached_property
from itertools import combinations, pairwise, product
from typing import Literal

from everydaycad.areas import Outline, Region, Run
from everydaycad.flat import (
    TOUCH,
    Bent,
    Bow,
    Flat,
    Round,
    Straight,
    TooClose,
    box_of,
    cross,
    dot,
    meet,
    turned,
)

LEAST = 1e-4  # mm. A line or radius that gets shorter than this counts as gone.
SMOOTH = 1e-6  # radians. Two lines that meet at less than this go on into each other.
SHARPEST = math.radians(179)  # how much an outline can turn round in one corner
STILL = 1e-6  # mm. A handle that is shorter than this doesn't point anywhere.
CLOSE = 1e-3  # mm around a corner where the two that meet there may touch
PIECES = 16  # of a curve, to see what it runs into
TINY = 1e-6  # mm. The straight bit beside a curve is there from this length on.
OPENS = 1e-4  # radians. Less than this, and it doesn't matter how a side goes on.
FIRST = 0.02  # of a curve, how far a corner at an end without a handle is moved first
NEAR = 3e-4  # of a curve. This near to such an end, it is known how a corner moves.

type Ends = tuple[float, float]


class CantMove(ValueError):
    """An outline that can't be moved this far."""

    def __init__(self, why: str, *, works: float = 0) -> None:
        super().__init__(why)
        self.works = works
        """How far it can go about, the same way. 0 if it can't be moved at all."""


class _Stuck(Exception):
    """The outline isn't sound any more at some distance."""


@dataclass(frozen=True)
class Stretch:
    """One run of an outline, that can be moved."""

    run: Run
    number: int = 0
    """Which run of the outline it is."""
    goes_on: tuple[bool, bool] = (False, False)
    """Whether it goes on straight past the start and the end of its shape."""
    is_extra: bool = False
    """Whether it is only the straight bit between a corner and a curve that bends the
    other way there. That has no length until the outline moves."""

    @cached_property
    def bare(self) -> tuple[bool, bool]:
        """Whether its shape has no handle at its start, and at its end."""
        shape, run = self.run.shape, self.run
        if not isinstance(shape, Bent | Bow):
            return False, False
        return (
            run.t0 <= 0 and abs(shape.way(0)) < STILL,
            run.t1 >= 1 and abs(shape.way(1)) < STILL,
        )

    @cached_property
    def body(self) -> Ends:
        """Between what it can go on past. Nothing limits it otherwise."""
        return (
            self.run.t0 if self.goes_on[0] else -math.inf,
            self.run.t1 if self.goes_on[1] else math.inf,
        )

    def within(self, t: float) -> float:
        return min(max(t, self.body[0]), self.body[1])

    @property
    def side(self) -> int:
        """1 if out is to the right of the way the shape itself goes, and -1 if not."""
        return -1 if self.run.is_backward else 1

    def _heading(self, t: float) -> tuple[complex, float]:
        """Which way its shape goes there, with a length of 1, and how fast that turns.

        Next to an end without a handle, a curve gets slower and slower, but the way it
        goes still changes evenly.
        """
        shape = self.run.shape
        if isinstance(shape, Bent) and any(self.bare):
            a, b, c, d = shape.poles
            if self.bare[0]:
                way = 2 * (1 - t) * (c - a) + t * (d - c)
                bend = (d - c) - 2 * (c - a)
            else:
                way = (1 - t) * (b - a) + 2 * t * (d - b)
                bend = 2 * (d - b) - (b - a)
        else:
            way = shape.way(t)
            bend = _bend(shape, t) if isinstance(shape, Bent | Bow) else 0
        if abs(way) < STILL:
            raise _Stuck  # A curve that turns right back has no direction there.
        turns = cross(way, bend) / abs(way) ** 2
        if isinstance(shape, Round):
            turns = shape.turn
        return way / abs(way), turns

    def out(self, t: float) -> complex:
        return self._heading(self.within(t))[0] * -1j * self.side

    def at(self, t: float, by: float) -> complex:
        """`t` is a place on the shape before it was moved."""
        shape, end = self.run.shape, self.within(t)
        if end != t:
            return self.at(end, by) + self.way(t, by) * (t - end)
        if isinstance(shape, Round):  # exact, however far round it is
            radius = shape.radius + by * self.side
            return shape.center + cmath.rect(radius, shape.angle + shape.turn * t)
        return shape.at(t) + self.out(t) * by

    def grows(self, t: float, by: float) -> float:
        """How long a tiny piece here gets, for what it was. Below 0 it folds over."""
        match shape := self.run.shape:
            case Straight():
                return 1
            case Round():
                return 1 + by * self.side / shape.radius
            case Bent() | Bow():
                pace = abs(shape.way(t))
                more = by * self.side * self._heading(t)[1]
                if pace < STILL:
                    return math.copysign(math.inf, more) if more else 0
                return 1 + more / pace

    @cached_property
    def pace(self) -> float:
        """How many mm it goes on straight for each 1 that its places go up."""
        shape = self.run.shape
        return max(abs(b - a) for a, b in pairwise(shape.hull(0, 1)))

    def way(self, t: float, by: float) -> complex:
        if self.within(t) != t:
            return self._heading(self.within(t))[0] * self.pace
        if any(self.bare):
            heading, turns = self._heading(t)
            return self.run.shape.way(t) + heading * (by * self.side * turns)
        return self.run.shape.way(t) * self.grows(t, by)

    def folds(self, end: int, by: float) -> bool:
        """Whether it folds over right at an end without a handle, moved this way."""
        turns = self._heading(float(end))[1] if self.bare[end] else 0
        return by * self.side * turns < 0

    def first_pace(self, end: int) -> tuple[float, float]:
        """How fast it gets faster from an end without a handle, and how fast it turns
        there."""
        shape = self.run.shape
        assert isinstance(shape, Bent)
        a, b, c, d = shape.poles
        return 6 * abs((b - d) if end else (c - a)), abs(self._heading(end)[1])

    def past(self, end: int, length: float) -> float:
        """The place that is this far past one of its ends, going on straight."""
        t = (self.run.t0, self.run.t1)[end]
        shape = self.run.shape
        pace = abs(shape.way(0)) if isinstance(shape, Straight) else self.pace
        return t + length / pace * (1 if end else -1)

    def moved(self, t0: float, t1: float, by: float) -> Iterator[Flat]:
        """The stretch between these, as plain shapes. Curves are all but exact."""
        low, high = self.within(t0), self.within(t1)
        if low > t0:
            yield Straight(self.at(t0, by), self.at(low, by))
        yield from self._body_moved(low, high, by)
        if high < t1:
            yield Straight(self.at(high, by), self.at(t1, by))

    def _body_moved(self, t0: float, t1: float, by: float) -> Iterator[Flat]:
        match shape := self.run.shape:
            case Straight():
                yield Straight(self.at(t0, by), self.at(t1, by))
            case Round():
                turn = math.tau if self.is_whole else shape.turn * (t1 - t0)
                angle = shape.angle + shape.turn * t0
                yield Round(shape.center, shape.radius + by * self.side, angle, turn)
            case Bent() | Bow():
                step = (t1 - t0) / PIECES
                for number in range(PIECES):
                    low = t0 + step * number
                    high = low + step
                    a, d = self.at(low, by), self.at(high, by)
                    b = a + self.way(low, by) * step / 3
                    c = d - self.way(high, by) * step / 3
                    yield Bent((a, b, c, d))

    def is_near(self, t: float, other: float) -> bool:
        """Whether it is a small step from one place on it to the other."""
        shape = self.run.shape
        if isinstance(shape, Straight):
            return True
        most = 0.5 / shape.turn if isinstance(shape, Round) else 0.25
        return abs(t - other) < most

    @property
    def is_whole(self) -> bool:
        return self.run.start == self.run.end and isinstance(self.run.shape, Round)

    def is_sound(self, t0: float, t1: float, by: float) -> bool:
        """Whether there is something left of it, and it doesn't fold over."""
        t0, t1 = self.within(t0), self.within(t1)
        if t1 <= t0:
            return False
        if self.is_extra:
            return t1 - t0 > TINY
        match shape := self.run.shape:
            case Straight():
                return abs(shape.end - shape.start) * (t1 - t0) > LEAST
            case Round():
                radius = shape.radius + by * self.side
                return radius > LEAST and radius * shape.turn * (t1 - t0) > LEAST
            case Bent() | Bow():
                places = [t0 + (t1 - t0) * n / 128 for n in range(129)]
                if min(self.grows(t, by) for t in places) < 1e-3:
                    return False
                return abs(shape.way((t0 + t1) / 2)) * (t1 - t0) > LEAST


def _bend(shape: Bent | Bow, t: float) -> complex:
    if isinstance(shape, Bow):
        return shape.bend(t)
    a, b, c, d = shape.poles
    return 6 * ((1 - t) * (c - 2 * b + a) + t * (d - 2 * c + b))


@dataclass(frozen=True)
class Corner:
    """Where one stretch goes on into the next."""

    before: Stretch
    after: Stretch
    turn: float
    """Above 0 if the outline turns left there."""
    goes_straight: bool = False
    """Whether it opens, and both sides go on straight until they meet."""
    folds: bool = False
    """Whether a side without a handle there folds over right at the corner. What folds
    is cut off, and the corner is where the rest crosses the other side."""

    @property
    def is_smooth(self) -> bool:
        """Then it goes straight out, and each side keeps its end."""
        return abs(self.turn) < SMOOTH and not self.folds

    @property
    def ends(self) -> tuple[int, int]:
        """Which end of each shape is here: 0 for its start, and 1 for its end."""
        return (
            0 if self.before.run.is_backward else 1,
            1 if self.after.run.is_backward else 0,
        )

    @property
    def is_bare(self) -> bool:
        one, other = self.ends
        return self.before.bare[one] or self.after.bare[other]

    @property
    def starts_bare(self) -> bool:
        """Whether the way there can't be followed from where it is drawn."""
        return self.is_bare and not self.goes_straight and not self.is_smooth

    @property
    def is_drawn(self) -> bool:
        """Whether this is the corner itself, and not where the straight bit beside it
        goes on into the curve."""
        beside = self.before, self.after
        extra = any(it.is_extra for it in beside)
        return not (extra and beside[0].number == beside[1].number)


def _straight_bit(stretch: Stretch, end: int) -> Stretch:
    """What comes before a curve that folds over in a corner, or after it."""
    run = stretch.run
    place = run.shape.at(end)
    corner = run.end if (end == 0) == run.is_backward else run.start
    shape = Straight(place, place + stretch.out(end) * 1j)
    bit = Run(run.ids, shape, 0, 0, False, corner, corner)
    return Stretch(bit, stretch.number, is_extra=True)


class MovingLoop:
    """One closed outline: the outside of an area, or a hole in it.

    `only` is 1 if its sides go on straight, and it only moves out, and -1 for in. If it
    is 0, they go on along themselves. That works both ways, but needs all the handles.
    """

    def __init__(self, outline: Outline, only: Literal[-1, 0, 1] = 0) -> None:
        self.only = only
        self.stretches = [Stretch(run, at) for at, run in enumerate(outline)]
        self.is_circle = len(outline) == 1 and self.stretches[0].is_whole
        if len(outline) == 1 and not self.is_circle:
            [id, *_] = outline[0].ids
            raise CantMove(
                f"Curve {id} ends where it starts. Add a point somewhere on it first."
            )
        self.corners = [] if self.is_circle else [*self._corners()]
        if only and self.corners:
            self._go_on_straight()
        self.differs = any(
            it.goes_straight or it.is_bare or it.folds for it in self.corners
        )
        """Whether it is another outline than without `only`."""
        self._nearest: dict[int, tuple[float, tuple[float, float]]] = {}
        """How near to the end of a curve without a handle each corner can be worked
        out: how far out that is, and where the corner is by then."""
        self._ends: dict[float, list[Ends]] = {}
        self._ends[0.0] = [(it.run.t0, it.run.t1) for it in self.stretches]
        self._known = [0.0]
        """Where the ends can be followed from, in order."""

    @property
    def runs(self) -> list[Run]:
        return [stretch.run for stretch in self.stretches]

    def _corners(self) -> Iterator[Corner]:
        """The one at the start of each stretch."""
        for stretch in self.stretches:
            [id, *_] = stretch.run.ids
            if all(stretch.bare):
                raise CantMove(f"Curve {id} has no handles. Pull one out.")
            for end in (0, 1):
                try:
                    stretch.out((stretch.run.t0, stretch.run.t1)[end])
                except _Stuck:
                    raise CantMove(
                        f"A handle of curve {id} ends at the other end of it. "
                        "Make it shorter."
                    ) from None
        last = self.stretches[-1]
        for before, after in pairwise([last, *self.stretches]):
            one, other = before.run, after.run
            ways = [
                stretch.out(t)
                for stretch, t in (
                    (before, one.t0 if one.is_backward else one.t1),
                    (after, other.t1 if other.is_backward else other.t0),
                )
            ]
            turn = math.atan2(cross(*ways), dot(*ways))
            if abs(turn) > SHARPEST:
                raise CantMove(
                    f"{one.ids[0]} and {other.ids[0]} meet in a point that is too "
                    "sharp for this."
                )
            yield Corner(before, after, turn)

    def _go_on_straight(self) -> None:
        """Let the sides go on straight at the corners that open, and add the straight
        bit where a curve folds over beside one."""
        goes_on = [[False, False] for _ in self.stretches]
        extra: dict[tuple[int, int], Stretch] = {}  # by stretch and end of its shape
        opens: list[bool] = []
        for corner in self.corners:
            is_open = corner.turn * self.only > (0 if corner.is_bare else OPENS)
            is_open = is_open and not corner.is_smooth
            opens.append(is_open)
            if not is_open:
                continue
            for stretch, end in zip(
                (corner.before, corner.after), corner.ends, strict=True
            ):
                if stretch.folds(end, self.only):
                    extra[stretch.number, end] = _straight_bit(stretch, end)
                elif not isinstance(stretch.run.shape, Straight):
                    goes_on[stretch.number][end] = True
        drawn = [
            replace(it, goes_on=(on[0], on[1]))
            for it, on in zip(self.stretches, goes_on, strict=True)
        ]
        self.stretches = []
        corners: list[Corner] = []
        for corner, is_open in zip(self.corners, opens, strict=True):
            before, after = drawn[corner.before.number], drawn[corner.after.number]
            ends = corner.ends
            first = extra.get((before.number, ends[0]))
            last = extra.get((after.number, ends[1]))
            if first:
                corners.append(Corner(before, first, 0, folds=True))
                self.stretches.append(first)
            folds = not is_open and corner.is_smooth
            folds = folds and (
                before.folds(ends[0], self.only) or after.folds(ends[1], self.only)
            )
            corners.append(
                Corner(first or before, last or after, corner.turn, is_open, folds)
            )
            if last:
                self.stretches.append(last)
                corners.append(Corner(last, after, 0, folds=True))
            self.stretches.append(after)
        self.corners = corners

    def ends(self, by: float) -> list[Ends]:
        """Where each stretch starts and ends now, the way its own shape goes.

        Raises `_Stuck` if two that met don't any more.
        """
        if by not in self._ends:
            self._keep(by, self._find_ends(by))
        return self._ends[by]

    def _keep(self, by: float, ends: list[Ends]) -> None:
        if by not in self._ends:
            insort(self._known, by)
        self._ends[by] = ends

    def _find_ends(self, by: float) -> list[Ends]:
        # From the nearest one that is known, as the corners only move a bit from there.
        # On the way it is always the same corner, and not another place they cross.
        starts_bare = any(it.starts_bare for it in self.corners)
        if starts_bare:
            self._begin()
        place = bisect(self._known, by)
        near = self._known[max(place - 1, 0) : place + 1]
        at = min(near, key=lambda it: abs(it - by))
        ends, step, tries = self._ends[at], by - at, 0
        if starts_bare:  # The first steps have to be tiny, and later ones not.
            step = max(-abs(at), min(step, abs(at)))
        while at != by:
            goal = by if abs(by - at) <= abs(step) * (1 + 1e-9) else at + step
            found = self._follow(ends, at, goal)
            if found:
                ends, at = found, goal
                if starts_bare:
                    self._keep(at, ends)
                    step *= 2
            else:
                step, tries = step / 2, tries + 1
                if tries > 30:
                    raise _Stuck
        return ends

    def _follow(self, ends: list[Ends], at: float, by: float) -> list[Ends] | None:
        """Where the ends go in one step, or None if the step is too big."""
        found = [[*pair] for pair in ends]
        for index, corner in enumerate(self.corners):
            if corner.is_smooth:
                continue
            one, other, sides = corner.before, corner.after, corner.ends
            if corner.goes_straight:
                length = abs(by) * math.tan(abs(corner.turn) / 2)
                settled = [
                    it.past(end, length)
                    for it, end in zip((one, other), sides, strict=True)
                ]
            elif near := self._near(index, by):
                settled = near
            else:
                s, t = ends[index - 1][sides[0]], ends[index][sides[1]]
                settled = _settle(one, other, s, t, by, self._turn(corner))
            if settled is None:
                return None
            found[index - 1][sides[0]], found[index][sides[1]] = settled
        return [(low, high) for low, high in found]

    def _turn(self, corner: Corner) -> float:
        """Where something folds over, the corner closes."""
        return -self.only if corner.folds else corner.turn

    def _begin(self) -> None:
        """Find the corners at ends without a handle for a first small distance.

        Right at such an end the curve doesn't go anywhere, so nothing can be followed
        from there.
        """
        if self._nearest:
            return
        for index, corner in enumerate(self.corners):
            if not corner.starts_bare:
                continue
            by, turn = self.only * _cut_off_at(corner, FIRST), self._turn(corner)
            goal = self.only * _cut_off_at(corner, _near(corner))
            place = _first_place(corner, by, turn)
            while not place and abs(by) > abs(goal):
                by /= 3
                place = _first_place(corner, by, turn)
            while place and abs(by) > abs(goal):
                by = max(by / 2, goal, key=abs)
                place = _settle(corner.before, corner.after, *place, by, turn)
            if not place:
                self._nearest = {}
                raise _Stuck
            self._nearest[index] = by, place
        by = min((at for at, _ in self._nearest.values()), key=abs) / 2
        found = self._follow(self._ends[0.0], 0, by)
        if not found:
            self._nearest = {}
            raise _Stuck
        self._known = []  # not from 0
        self._keep(by, found)

    def _near(self, index: int, by: float) -> tuple[float, float] | None:
        """Where a corner is that is still too near to the end of a curve without a
        handle to work it out. What this is off by doesn't matter there."""
        if index not in self._nearest:
            return None
        at, places = self._nearest[index]
        if abs(by) >= abs(at):
            return None
        corner = self.corners[index]
        found: list[float] = []
        for stretch, end, place in zip(
            (corner.before, corner.after), corner.ends, places, strict=True
        ):
            start = (stretch.run.t0, stretch.run.t1)[end]
            part = by / at
            if stretch.bare[end]:
                part = _cut(corner, stretch, end, by) / _cut(corner, stretch, end, at)
            found.append(start + (place - start) * part)
        return found[0], found[1]

    def shapes(self, by: float) -> list[list[Flat]]:
        """What it is made of now, for each stretch, in order along the outline."""
        return [
            [*stretch.moved(*ends, by)][:: stretch.side]
            for stretch, ends in zip(self.stretches, self.ends(by), strict=True)
        ]

    def goes_round(self, place: complex, by: float) -> bool:
        total = sum(
            turned(flat, 0, 1, place) * stretch.side
            for stretch, flats in zip(self.stretches, self.shapes(by), strict=True)
            for flat in flats
        )
        return abs(total) > math.pi

    def is_sound(self, by: float) -> bool:
        return all(
            stretch.is_sound(*ends, by)
            for stretch, ends in zip(self.stretches, self.ends(by), strict=True)
        )

    def gone(self, by: float) -> str:
        """Something that isn't sound any more."""
        for stretch, ends in zip(self.stretches, self.ends(by), strict=True):
            if not stretch.is_sound(*ends, by):
                return stretch.run.ids[0]
        return ""


def _settle(
    one: Stretch, other: Stretch, s: float, t: float, by: float, turn: float
) -> tuple[float, float] | None:
    """Where the two meet, near these places on them. `turn` is that of the corner."""
    start = s, t
    for _ in range(40):
        gap = other.at(t, by) - one.at(s, by)
        a, b = one.way(s, by), other.way(t, by)
        size = cross(a, b)
        if not size:
            return None
        ds, dt = cross(gap, b) / size, cross(gap, a) / size
        s, t = s + ds, t + dt
        if not (one.is_near(start[0], s) and other.is_near(start[1], t)):
            return None
        if abs(ds * a) + abs(dt * b) < 1e-12:
            break
    if abs(other.at(t, by) - one.at(s, by)) > 1e-9:
        return None
    # A curve is cut off past where it folds over, if it does that at the very end.
    for stretch, place in ((one, s), (other, t)):
        if any(stretch.bare) and (
            (stretch.bare[0] and place <= 0)
            or (stretch.bare[1] and place >= 1)
            or stretch.grows(place, by) <= 0
        ):
            return None
    # Two shapes can cross in more places, but next to each other those turn opposite
    # ways. So this tells whether it is still the same corner.
    now = cross(one.way(s, by) * one.side, other.way(t, by) * other.side)
    return (s, t) if now * turn > 0 else None


def _near(corner: Corner) -> float:
    """How much of a curve is cut off when the corner can be worked out. Nearer to its
    end, the two sides are so much in line that rounding hides where they cross."""
    found = [NEAR]
    for stretch, end in zip((corner.before, corner.after), corner.ends, strict=True):
        if stretch.bare[end]:
            pace, turns = stretch.first_pace(end)
            found.append(math.cbrt(1e-10 / (pace * turns)))
    return min(max(found), FIRST / 2)


def _cut_off_at(corner: Corner, part: float) -> float:
    """About how far the outline moves until this much of the curve is cut off."""
    lean = math.tan(abs(corner.turn) / 2)
    found: list[float] = []
    for stretch, end in zip((corner.before, corner.after), corner.ends, strict=True):
        if stretch.bare[end]:
            pace, turns = stretch.first_pace(end)
            found.append(pace * part / (2 * turns))
            if lean:
                found.append(pace * part**2 / (2 * lean))
    return min(found)


def _cut(corner: Corner, stretch: Stretch, end: int, by: float) -> float:
    """About how much of a curve is cut off by then, at an end without a handle."""
    pace, turns = stretch.first_pace(end)
    fold = by * turns / pace if stretch.folds(end, by) else 0
    length = abs(by) * math.tan(abs(corner.turn) / 2)
    return math.sqrt(2 * length / pace + (1.5 * fold) ** 2)


def _first_place(corner: Corner, by: float, turn: float) -> tuple[float, float] | None:
    """Where the two sides cross, past all that folds over."""
    tries: list[list[float]] = []
    for stretch, end in zip((corner.before, corner.after), corner.ends, strict=True):
        t = (stretch.run.t0, stretch.run.t1)[end]
        if stretch.bare[end]:
            cut = _cut(corner, stretch, end, by)
            tries.append([abs(t - cut * it) for it in (1, 0.85, 1.25, 1.5, 2)])
        else:
            tries.append([t])
    for s, t in product(*tries):
        if found := _settle(corner.before, corner.after, s, t, by, turn):
            return found
    return None


type Loops = list[MovingLoop]


@dataclass(frozen=True)
class Plan:
    """The outlines, moved in one of the two ways."""

    drawn: Loops
    wider: Loops
    narrower: Loops
    """All the same ones, unless the sides go on straight."""

    def toward(self, by: float) -> Loops:
        if not by:
            return self.drawn
        return self.narrower if by < 0 else self.wider

    @property
    def goes_through(self) -> bool:
        """Whether one section can go from wider than the sketch to narrower."""
        return self.wider is self.narrower


class Moving:
    """The outlines of one area."""

    def __init__(self, region: Region) -> None:
        self._outlines = [region.outside, *region.holes]
        self.runs = [run for outline in self._outlines for run in outline]
        corners = [run.start for run in self.runs]
        if len(corners) != len(set(corners)):
            raise CantMove("Its outline touches itself in one point.")
        self._plans: list[Plan] = []
        drawn, wider, narrower = (
            [MovingLoop(outline, only) for outline in self._outlines]
            for only in (0, 1, -1)
        )
        if not any(any(it.bare) for loop in drawn for it in loop.stretches):
            self._plans.append(Plan(drawn, drawn, drawn))
        if any(loop.differs for loop in (*wider, *narrower)):
            self._plans.append(Plan(drawn, wider, narrower))
        self._fine: dict[tuple[int, float], bool] = {}
        self._checked: dict[float, CantMove | None] = {}

    def check(self, by: float) -> None:
        """Raises `CantMove` unless the outline can be moved this far, and any less."""
        if by not in self._checked:
            self._checked[by] = None
            if not any(self._fits(plan, by) for plan in self._plans):
                errors = [self._error(plan.toward(by), by) for plan in self._plans]
                self._checked[by] = max(errors, key=lambda it: it.works)
        if error := self._checked[by]:
            raise error

    def plan(self, spans: Iterable[Ends]) -> Plan:
        """One way that works for all of these sections, by how far out they are."""
        spans = [*spans]
        for plan in self._plans:
            if all(self._fits(plan, by) for span in spans for by in span) and (
                plan.goes_through or all(low * high >= 0 for low, high in spans)
            ):
                return plan
        if all(low * high >= 0 for low, high in spans):
            # Wider in one way, and narrower in the other.
            bys = [by for span in spans for by in span]
            wider, narrower = (
                [
                    plan
                    for plan in self._plans
                    if all(self._fits(plan, by) for by in bys if by * way > 0)
                ]
                for way in (1, -1)
            )
            if wider and narrower:
                return Plan(wider[0].drawn, wider[0].wider, narrower[0].narrower)
        raise CantMove(
            "This outline can't go from wider than the sketch to narrower in one go"
        )

    def _fits(self, plan: Plan, by: float) -> bool:
        key = self._plans.index(plan), by
        if key not in self._fine:
            loops = plan.toward(by)
            # Halfway too, as two sides could pass right through each other.
            self._fine[key] = not by or (
                self._is_fine(loops, by / 2) and self._is_fine(loops, by)
            )
        return self._fine[key]

    def _error(self, loops: Loops, by: float) -> CantMove:
        fine, wrong = 0.0, by
        for _ in range(24):
            middle = (fine + wrong) / 2
            if self._is_fine(loops, middle):
                fine = middle
            else:
                wrong = middle
        return CantMove(self._why(loops, wrong), works=abs(fine))

    def points(self, by: float) -> list[complex]:
        """What the outside lies between."""
        fits = [plan for plan in self._plans if self._fits(plan, by)]
        shapes = (fits or self._plans)[0].toward(by)[0].shapes(by)
        return [it for flats in shapes for flat in flats for it in flat.hull(0, 1)]

    def _is_fine(self, loops: Loops, by: float) -> bool:
        try:
            if not all(loop.is_sound(by) for loop in loops):
                return False
            return not self._crosses(loops, by) and self._is_nested(loops, by)
        except (_Stuck, TooClose):
            return False

    def _why(self, loops: Loops, by: float) -> str:
        try:
            gone = [id for loop in loops if (id := loop.gone(by))]
        except (_Stuck, TooClose):
            return "two lines that met don't meet any more"
        if not gone:
            return "it runs into itself"
        [first] = gone[:1]
        whole = loops[0]
        if whole.is_circle and whole.gone(by):
            return "it closes up"
        return f"nothing is left of {first}"

    def _crosses(self, loops: Loops, by: float) -> bool:
        every: list[tuple[int, int, Flat]] = []
        counts: list[int] = []
        for number, loop in enumerate(loops):
            flats = loop.shapes(by)
            pieces = [flat for shapes in flats for flat in shapes]
            counts.append(len(pieces))
            every += [(number, place, flat) for place, flat in enumerate(pieces)]
        boxes = [box_of(flat) for _, _, flat in every]
        for i, j in combinations(range(len(every)), 2):
            if (
                boxes[i][0] > boxes[j][2] + TOUCH
                or boxes[j][0] > boxes[i][2] + TOUCH
                or boxes[i][1] > boxes[j][3] + TOUCH
                or boxes[j][1] > boxes[i][3] + TOUCH
            ):
                continue
            (loop, place, one), (other_loop, other_place, other) = every[i], every[j]
            count = counts[loop]
            shared: list[complex] = []
            # The straight bit between two of them can be very short.
            steps = 2 if loops[loop].differs else 1
            apart = other_place - place
            if loop == other_loop and min(apart, count - apart) <= steps:
                shared = [
                    a
                    for a in (one.at(0), one.at(1))
                    for b in (other.at(0), other.at(1))
                    if abs(a - b) < CLOSE
                ]
            for hit in meet(one, other):
                if not any(abs(hit.place - corner) < CLOSE for corner in shared):
                    return True
        return False

    def _is_nested(self, loops: Loops, by: float) -> bool:
        """Whether the holes are still in it, and not in each other."""
        outside, *holes = loops
        starts = [hole.shapes(by)[0][0].at(0.37) for hole in holes]
        return all(outside.goes_round(start, by) for start in starts) and not any(
            hole.goes_round(start, by)
            for hole in holes
            for start, own in zip(starts, holes, strict=True)
            if hole is not own
        )
