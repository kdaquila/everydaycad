"""A small solver for parts held together by joints. Only numbers, no CAD libraries.

Every part has a spot and a turn. A joint is a few equations between two parts, and all
of them are 0 when it fits. Solving means finding places near where the parts are now
that meet all equations, moving as little as possible.

Turns are quaternions, and every solve starts from places that are given. So whoever
solves many times in a row, as a drag does, hands in the `Pose` of the time before.

The rows of an equation count a turn as the way that it moves something at `size` from
the middle of its part. So all of them are in mm, and can be compared.
"""

import math
from collections import deque
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from functools import cached_property
from itertools import combinations
from typing import Literal, get_args

import numpy as np
from numpy.typing import NDArray

from everydaycad.equations import one_thread
from everydaycad.format import TURNS
from everydaycad.placing import Placing

type Array = NDArray[np.float64]
type JointKind = Literal[
    "rigid", "revolute", "slider", "cylindrical", "pin-slot", "planar", "ball"
]
type TieKind = Literal[
    "flush",
    "in-line",
    "point",
    "point-on-line",
    "point-on-flat",
    "line-on-flat",
    "parallel",
    "leaning",
    "touching",
]
"""What a relationship holds. That is less than most joints do."""
type Kind = JointKind | TieKind | str
"""Any other one is what `free_of` calls a mix of slides and turns without a name."""
type Value = Literal["angle", "distance"]
type Ranges = Mapping[Value, tuple[float, float]]
"""From where to where a joint can go. One that is left out doesn't stop."""
type Held = Mapping[tuple[int, Value], float]
"""Joints that are held at an angle or a distance."""

TOGETHER = 1e-10
"""mm. How well joints are met after solving, if the sizes fit exactly."""
REACH = 50.0
"""mm. A turn that is off counts as at least what it does this far away. Joints that sit
in one spot say nothing about how big their parts are, and those are rarely smaller."""
SAME = 1e-6
"""mm. Parts that are together this well are left exactly where they are."""
FITS = 0.01
"""mm. Sizes that miss by no more than this still count as fitting, as they are often
rounded. The gap that is left is shared out over the joints."""
LOOSE = 2e-4
"""An equation that is this close to following from the others counts as doing so."""
TIGHT = 1e-7
"""The same, to get exactly there when that is possible."""
ROUNDING = 4e-15
"""A share of a number in a matrix. Less than this is lost when that is solved."""
SOFT = 1e-2
"""How much a pull gives way to the joints."""
TURN = 0.2  # radians, how far a part turns at most in one step on its way
TOUCH = 1e-6
"""mm. A stop that is this close is touched."""

X, Y, Z = 0, 1, 2
AXIS = ((X, Z), (Y, Z))
ALL_TURNS = (*AXIS, (X, Y))
HOLDS: dict[Kind, tuple[tuple[int, ...], tuple[tuple[int, int], ...]]] = {
    "rigid": ((X, Y, Z), ALL_TURNS),
    "revolute": ((X, Y, Z), AXIS),
    "slider": ((X, Y), ALL_TURNS),
    "cylindrical": ((X, Y), AXIS),
    "pin-slot": ((Y, Z), AXIS),  # turns about z, slides along x of the first part
    "planar": ((Z,), AXIS),
    "ball": ((X, Y, Z), ()),
    "flush": ((Z,), AXIS),
    "in-line": ((X, Y), AXIS),
    "point": ((X, Y, Z), ()),
    "point-on-line": ((X, Y), ()),
    "point-on-flat": ((Z,), ()),
    "line-on-flat": ((Z,), ()),  # and it leans by 90 degrees
    "parallel": ((), AXIS),
    "leaning": ((), ()),
    "touching": ((), AXIS),  # and it is so far away
}
MIXED = "custom"


def free_of(slides: str, turns: Literal["held", "around z", "free"]) -> Kind:
    """The kind for a joint that slides along these of the first place's x, y and z."""
    return f"{MIXED} {slides} {turns}"


HOLDS |= {
    free_of("".join("XYZ"[way].lower() for way in slides), turns): (
        tuple(way for way in (X, Y, Z) if way not in slides),
        held,
    )
    for count in range(4)
    for slides in combinations((X, Y, Z), count)
    for turns, held in (("held", ALL_TURNS), ("around z", AXIS), ("free", ()))
}
"""What each joint holds: the directions of the first part's place along which the two
stay together, and the pairs of directions, first and second part, that stay square."""

TIES: frozenset[str] = frozenset(get_args(TieKind.__value__))

BASE = -1
"""Stands for all parts that stay, as those are like one."""

SLIDE: dict[Kind, int] = {"slider": Z, "cylindrical": Z, "pin-slot": X}
"""The joints with one distance, and which way that goes."""


@dataclass(frozen=True)
class Frame:
    """Where a joint sits on a part, as that was drawn."""

    at: Array
    ways: Array
    """Its x, y and z, as columns."""


@dataclass(frozen=True)
class Tie:
    """What a relationship holds, besides its two places."""

    kind: TieKind
    swaps: bool = False
    """Whether its first place, which it is measured from, is on the second part."""
    lean: float | None = None
    """The angle between both z, in radians."""
    away: float | None = None
    """How far apart both z run, in mm."""
    faces: bool = False
    """Whether it is an angle between two flat things. Those face one way, so the angle
    says which way round they are."""


@dataclass(frozen=True)
class Link:
    """A joint or a relationship between two parts, which go by their number."""

    id: str
    kind: Kind
    a: int
    b: int
    on_a: Frame
    on_b: Frame
    limits: Ranges = field(default_factory=dict)
    """In radians and mm. Only solving `within` them, and what uses that, minds them."""
    lean: float | None = None
    away: float | None = None
    """These two are as in `Tie`."""


@dataclass(frozen=True)
class Pose:
    """Where every part is."""

    at: Array  # n x 3, the middle of each part's joints
    turn: Array  # n x 4, quaternions


@dataclass(frozen=True)
class Freedom:
    count: int
    """How many ways there are to move, each apart from the others."""
    parts: list[int]
    """Those that can move."""
    links: list[int]
    """The joints that can move."""
    idle: list[int]
    """The joints that hold nothing that the others don't hold already."""


@dataclass(frozen=True)
class _Seen:
    """Each joint's x, y, z and arm in the document, as seen from either part."""

    a: Array  # joints x 3 x 4
    b: Array
    apart: Array  # joints x 3, from its spot on the first part to that on the second


@dataclass(frozen=True)
class Stops:
    """What parts can run into from where they are, such as the limits of joints. Each
    stop pushes back, and never holds on to anything. Whoever moves parts only goes by
    this, and doesn't have to know what kinds of stops there are."""

    room: Array
    """How far it is to each of them, in mm. Below 0 it is past it already."""
    rows: Array
    """How that grows as the parts move, as in `Mechanism.rows`."""

    @cached_property
    def near(self) -> list[int]:
        """Those that are touched."""
        return np.flatnonzero(self.room <= TOUCH).tolist()

    def against(self, rows: Array, pull: Array) -> list[int]:
        """Which of the near ones a pull presses against, for parts that `rows` hold.
        The pull leaves the others, or goes along them."""
        if not self.near:
            return []
        own = self.rows[self.near]
        both = give_way(least_square(rows), LOOSE**2)
        # What the joints leave of the pull, and of the ways to each stop.
        free = np.vstack([own, pull])
        free = free - np.linalg.solve(both, rows @ free.T).T @ rows
        return [self.near[it] for it in _pressed(free[:-1], free[-1])]

    def ahead(self, step: Array, besides: Collection[int]) -> list[int]:
        """The other near ones that a step would go into."""
        least = -1e-9 * float(np.linalg.norm(step))
        others = [it for it in self.near if it not in besides]
        return [it for it in others if self.rows[it] @ step < least]

    def reach(self, step: Array) -> tuple[float, list[int]]:
        """How much of a step there is room for, and what it runs into then."""
        by = self.rows @ step
        hit = np.flatnonzero((self.room > TOUCH) & (self.room + by < 0))
        if not len(hit):
            return 1.0, []
        shares = self.room[hit] / -by[hit]
        first = int(np.argmin(shares))
        return float(shares[first]), [int(hit[first])]


class Mechanism:
    """Parts and the joints between them. Those in `still` don't move."""

    def __init__(
        self, count: int, links: Sequence[Link], still: Collection[int]
    ) -> None:
        self.count = count
        self.links = list(links)
        self.still = frozenset(still)
        self._a = np.array([link.a for link in links], dtype=int)
        self._b = np.array([link.b for link in links], dtype=int)

        spots: list[list[Array]] = [[] for _ in range(count)]
        for link in links:
            spots[link.a].append(link.on_a.at)
            spots[link.b].append(link.on_b.at)
        self._middles = np.array(
            [np.mean(each, axis=0) if each else np.zeros(3) for each in spots]
        ).reshape(count, 3)
        arms = [
            float(np.linalg.norm(spot - middle))
            for each, middle in zip(spots, self._middles, strict=True)
            for spot in each
        ]
        self.size = max([1.0, *arms])

        def sits(sides: Iterable[tuple[int, Frame]]) -> Array:
            return np.array(
                [
                    np.column_stack([on.ways, on.at - self._middles[part]])
                    for part, on in sides
                ]
            ).reshape(-1, 3, 4)

        self._sits_a = sits((link.a, link.on_a) for link in links)
        self._sits_b = sits((link.b, link.on_b) for link in links)
        along = [
            (number, way)
            for number, link in enumerate(links)
            for way in HOLDS[link.kind][0]
        ]
        square = [
            (number, *ways)
            for number, link in enumerate(links)
            for ways in HOLDS[link.kind][1]
        ]
        aways = [it for it, link in enumerate(links) if link.away is not None]
        leans = [it for it, link in enumerate(links) if link.lean is not None]
        self._along = np.array(along, dtype=int).reshape(-1, 2).T
        self._square = np.array(square, dtype=int).reshape(-1, 3).T
        self._aways = np.array(aways, dtype=int)
        self._leans = np.array(leans, dtype=int)
        self._away = np.array([links[it].away for it in aways], dtype=float)
        self._lean = np.array([links[it].lean for it in leans], dtype=float)
        # The order of the equations: distances, and then directions.
        self._slides = np.concatenate([self._along[0], self._aways])
        """The joint of each equation that is a distance."""
        self._turned = len(square) + len(leans)
        """How many of them are about directions."""
        numbers = [*(it[0] for it in square), *leans]
        self._owner = np.concatenate([self._slides, np.array(numbers, dtype=int)])
        # Which of x, y and z have to point the same way on both parts.
        self._lines_up = np.array(
            [
                [len(HOLDS[it.kind][1]) == 3] * 2
                # What only touches can run either way.
                + [bool(HOLDS[it.kind][1]) and it.kind != "touching"]
                for it in links
            ],
            dtype=bool,
        ).reshape(-1, 3)
        moving = np.array([part not in self.still for part in range(count)], dtype=bool)
        self._columns = np.repeat(moving, 6)
        self.moving = np.flatnonzero(moving)
        """The parts that aren't in `still`, in the order of the columns of `rows`."""
        self._ranges = {
            (number, what): (low, high)
            for number, link in enumerate(links)
            for what, (low, high) in link.limits.items()
            # All the way round is no limit, as nothing counts full turns.
            if what == "distance" or high - low < math.tau - 1e-9
        }
        self._ends = [
            (key, end, sign)
            for key, ends in self._ranges.items()
            for end, sign in zip(ends, (1, -1), strict=True)
            if math.isfinite(end)
        ]
        """The stops: which joint, where, and which way is in."""

    def share_of(self, step: Array, most: float = TURN) -> float:
        """How much of a step to take, so that no part turns by more than `most`."""
        turned = np.abs(step.reshape(-1, 6)[:, 3:]).max(initial=0) / self.size
        return min(1.0, most / max(float(turned), 1e-12))

    # Between places in the file and here

    def pose(self, placings: Sequence[Placing]) -> Pose:
        turn = np.array([each.turn for each in placings], dtype=float).reshape(-1, 4)
        moved = np.array([each.moved for each in placings], dtype=float).reshape(-1, 3)
        return Pose(moved + _turned(turn, self._middles), turn)

    def placings(self, pose: Pose) -> list[Placing]:
        moved = pose.at - _turned(pose.turn, self._middles)
        return [
            Placing((float(w), float(a), float(b), float(c)), _triple(at))
            for (w, a, b, c), at in zip(pose.turn, moved, strict=True)
        ]

    def middle(self, part: int) -> Array:
        """The middle of a part's joints, on the part as it was drawn."""
        return self._middles[part]

    # Equations

    def rows(self, pose: Pose) -> Array:
        """How far off every equation gets as the parts move, 6 columns for each part
        that can: 3 for moving it, and 3 for turning it."""
        return self._rows(self._see(pose))

    def _see(self, pose: Pose) -> _Seen:
        ways = matrices(pose.turn)
        a, b = ways[self._a] @ self._sits_a, ways[self._b] @ self._sits_b
        apart = pose.at[self._b] + b[:, :, 3] - pose.at[self._a] - a[:, :, 3]
        return _Seen(a, b, apart)

    def _ways(self, seen: _Seen) -> Array:
        """The direction in which each equation about a distance measures it."""
        i, u = self._along
        if not len(self._aways):
            return seen.a[i, :, u]
        return np.concatenate([seen.a[i, :, u], self._sideways(seen)[0]])

    def _sideways(self, seen: _Seen) -> tuple[Array, Array]:
        """For those that are so far away: the way from the z of the first place
        straight to the second place, and how far that is."""
        z, apart = seen.a[self._aways, :, Z], seen.apart[self._aways]
        across = apart - z * (z * apart).sum(1, keepdims=True)
        far = np.linalg.norm(across, axis=1)
        is_on = far < 1e-9  # Then any way will do.
        across[is_on] = seen.a[self._aways, :, X][is_on]
        return across / np.where(is_on, 1, far)[:, None], far

    def _leaning(self, seen: _Seen) -> tuple[Array, Array]:
        """For those that lean: what both z turn away from each other around, and the
        angle between them. That goes on evenly from 0 to 180 degrees."""
        first, second = seen.a[self._leans, :, Z], seen.b[self._leans, :, Z]
        around = cross(first, second)
        long = np.linalg.norm(around, axis=1)
        angle = np.arctan2(long, (first * second).sum(1))
        is_same = long < 1e-9
        around[is_same] = seen.a[self._leans, :, X][is_same]
        return around / np.where(is_same, 1, long)[:, None], angle

    def _off(self, seen: _Seen) -> Array:
        """How far off every equation is, in mm."""
        (i, u), (j, v, w) = self._along, self._square
        off = [(seen.a[i, :, u] * seen.apart[i]).sum(1)]
        if len(self._aways):
            off.append(self._sideways(seen)[1] - self._away)
        off.append(self.size * (seen.a[j, :, v] * seen.b[j, :, w]).sum(1))
        if len(self._leans):
            off.append(self.size * (self._leaning(seen)[1] - self._lean))
        return np.concatenate(off)

    def _rows(self, seen: _Seen) -> Array:
        """How that changes when the parts move that can."""
        i, (j, v, w) = self._slides, self._square
        first, second = len(i), len(j)
        rows = np.zeros((first + self._turned, self.count, 6))
        ways, apart = self._ways(seen), seen.apart[i]
        r = np.arange(first)
        rows[r, self._a[i], :3] = -ways
        rows[r, self._a[i], 3:] = cross(ways, apart + seen.a[i, :, 3]) / self.size
        rows[r, self._b[i], :3] = ways
        rows[r, self._b[i], 3:] = cross(seen.b[i, :, 3], ways) / self.size
        r = np.arange(first, first + second)
        across = cross(seen.a[j, :, v], seen.b[j, :, w])
        rows[r, self._a[j], 3:] = across
        rows[r, self._b[j], 3:] = -across
        if len(self._leans):
            j, r = self._leans, np.arange(first + second, len(rows))
            around = self._leaning(seen)[0]
            rows[r, self._a[j], 3:] = -around
            rows[r, self._b[j], 3:] = around
        return rows.reshape(len(rows), -1)[:, self._columns]

    def pulls(
        self, pose: Pose, tension: Array, stops: Sequence[int] = ()
    ) -> tuple[Array, Array, Array]:
        """What the joints pull on the parts with, for how much each equation holds: the
        parts, the pulls, and where on the part, from its middle. The last ones are how
        much these stops hold."""
        seen = self._see(pose)
        i = self._slides
        each = np.zeros((len(self.links), 3))
        np.add.at(each, i, tension[: len(i), None] * self._ways(seen))
        for stop, push in zip(stops, tension[len(tension) - len(stops) :], strict=True):
            (number, what), _, sign = self._ends[stop]
            if what == "distance":
                way = seen.a[number, :, SLIDE[self.links[number].kind]]
                each[number] += sign * push * way
        return (
            np.concatenate([self._a, self._b]),
            np.concatenate([each, -each]),
            np.concatenate([seen.a[:, :, 3], seen.b[:, :, 3]]),
        )

    def _held(self, seen: _Seen, held: Held) -> tuple[Array, Array]:
        """The same, for joints that are held at an angle or a distance."""
        off = np.zeros(len(held))
        rows = np.zeros((len(held), self.count, 6))
        for row, ((number, what), wanted) in enumerate(held.items()):
            a, b = self._a[number], self._b[number]
            now = self._value(seen, number, what)
            if what == "angle":
                off[row] = self.size * math.remainder(now - wanted, math.tau)
                rows[row, a, 3:] = -seen.a[number, :, Z]
                rows[row, b, 3:] = seen.a[number, :, Z]
                continue
            way = seen.a[number, :, SLIDE[self.links[number].kind]]
            arm_a, arm_b = seen.a[number, :, 3], seen.b[number, :, 3]
            off[row] = now - wanted
            rows[row, a, :3] = -way
            rows[row, a, 3:] = np.cross(way, seen.apart[number] + arm_a) / self.size
            rows[row, b, :3] = way
            rows[row, b, 3:] = np.cross(arm_b, way) / self.size
        return off, rows.reshape(len(held), -1)[:, self._columns]

    def _value(self, seen: _Seen, number: int, what: Value) -> float:
        if what == "distance":
            way = seen.a[number, :, SLIDE[self.links[number].kind]]
            return float(way @ seen.apart[number])
        x = seen.b[number, :, X]
        up, along = seen.a[number, :, Y] @ x, seen.a[number, :, X] @ x
        angle = math.atan2(up, along)
        if (number, what) in self._ranges:
            middle = sum(self._ranges[number, what]) / 2
            return middle + math.remainder(angle - middle, math.tau)
        return angle

    def value(self, pose: Pose, number: int, what: Value) -> float:
        """The angle of a joint in radians, or its distance in mm. The angle is from -pi
        to pi, or with limits, no more than pi from the middle of those."""
        return self._value(self._see(pose), number, what)

    # Stops

    def stops(self, pose: Pose) -> Stops:
        """What the parts can run into from here. Something else that stops them, such
        as two parts that touch, can be added here and in `_touching`."""
        seen = self._see(pose)
        rows = np.zeros((len(self._ends), 6 * len(self.moving)))
        for row, (key, end, sign) in enumerate(self._ends):
            rows[row] = sign * self._held(seen, {key: end})[1][0]
        return Stops(self._room(seen), rows)

    def _room(self, seen: _Seen, before: _Seen | None = None) -> Array:
        """How far it is to each stop, in mm. If it came from `before`, what went past
        one end and round to the other side still counts as past the first."""
        room = np.zeros(len(self._ends))
        for row, ((number, what), end, sign) in enumerate(self._ends):
            value = self._value(seen, number, what)
            if what == "angle" and before is not None:
                last = self._value(before, number, what)
                value = last + math.remainder(value - last, math.tau)
            room[row] = sign * (value - end) * (self.size if what == "angle" else 1)
        return room

    def _touching(self, seen: _Seen, stops: Collection[int], least: Array) -> Held:
        """What holds the parts at these stops. Past one, they stay as they are."""
        return {
            self._ends[it][0]: self._ends[it][1]
            if least[it] == 0
            else self._value(seen, *self._ends[it][0])
            for it in stops
        }

    @one_thread
    def within(
        self,
        pose: Pose,
        start: Pose,
        held: Held | None = None,
        touching: Collection[int] = (),
    ) -> Pose | None:
        """As `settle`, for a step from `start` that doesn't go past any stop. What was
        past one already goes no further. `touching` are the stops that it has to end
        at. None if that doesn't work from here."""
        if not self._ends:
            return self.settle(pose, held)
        before = self._see(start)
        least = self._room(before)
        least = np.where(least < -SAME, least, 0.0)
        stopped = list(touching)
        for _ in range(4):
            both = {**self._touching(before, stopped, least), **(held or {})}
            there = self.settle(pose, both)
            if there is None:
                return None
            past = np.flatnonzero(self._room(self._see(there), before) < least - SAME)
            more = [it for it in past.tolist() if it not in stopped]
            if not len(past):
                return there
            if not more:
                return None
            stopped += more
        return None

    def past(self, pose: Pose, by: float = SAME) -> dict[tuple[int, Value], float]:
        """The joints that are past a limit by more than so many mm, and that limit."""
        if not self._ends:
            return {}
        room = self._room(self._see(pose))
        ends = zip(self._ends, room, strict=True)
        return {key: end for (key, end, _), left in ends if left < -by}

    @one_thread
    def inside(self, pose: Pose) -> Pose:
        """Bring joints that are past a limit back to it, and leave the others as they
        are. If something holds them, they come as near as they can."""
        if not self._ends:
            return pose
        # What only fits up to a rounding would creep.
        by = SAME if self.gap(pose) <= SAME else FITS
        for _ in range(3):
            past = self.past(pose, by)
            for (number, what), end in past.items():
                pose, _ = self.reach(pose, number, {what: end})
            if not past:
                break
        return pose

    def gap(self, pose: Pose) -> float:
        """The most that any joint is off, in mm."""
        seen = self._see(pose)
        if self._is_reversed(seen):
            return 2 * self.size
        return self._gap(self._off(seen))

    def _gap(self, off: Array) -> float:
        """The most that an equation is off. Those of held joints come last."""
        slides, count = len(self._slides), len(self._owner)
        turned = float(np.abs(off[slides:count]).max(initial=0))
        others = np.concatenate([off[:slides], off[count:]])
        return max(
            float(np.abs(others).max(initial=0)),
            turned * max(1.0, REACH / self.size),
        )

    def _is_reversed(self, seen: _Seen) -> bool:
        """Whether something points the opposite way of what it has to line up with. The
        equations are 0 then too."""
        lined_up = (seen.a[:, :, :3] * seen.b[:, :, :3]).sum(1) < 0
        return bool((lined_up & self._lines_up).any())

    def moved(self, pose: Pose, step: Array) -> Pose:
        by = step.reshape(-1, 6)
        at, turn = pose.at.copy(), pose.turn.copy()
        at[self.moving] += by[:, :3]
        turned = multiply(quaternions(by[:, 3:] / self.size), turn[self.moving])
        turn[self.moving] = turned / np.linalg.norm(turned, axis=1, keepdims=True)
        return Pose(at, turn)

    def between(self, old: Pose, new: Pose) -> Array:
        """The step from one pose to another one close by."""
        back = old.turn[self.moving] * np.array([1.0, -1, -1, -1])
        turned = multiply(new.turn[self.moving], back)
        turned = np.where(turned[:, :1] < 0, -turned, turned)
        long = np.linalg.norm(turned[:, 1:], axis=1, keepdims=True)
        angle = 2 * np.arctan2(long, turned[:, :1])
        way = turned[:, 1:] * np.where(long > 1e-9, angle / np.maximum(long, 1e-9), 2)
        by = new.at[self.moving] - old.at[self.moving]
        return np.concatenate([by, self.size * way], axis=1).ravel()

    # Solving

    @one_thread
    def settle(self, pose: Pose, held: Held | None = None) -> Pose | None:
        """Close gaps by moving as little as possible. For parts that are nearly
        together, as in a drag. None if that doesn't work from here. This doesn't mind
        any limits."""
        there = self._settle(pose, held or {})
        return None if there is None or self._is_reversed(self._see(there)) else there

    def _settle(self, pose: Pose, held: Held) -> Pose | None:
        there, gap = self._close(pose, held, LOOSE, 40)
        if gap <= TOGETHER:
            return there
        # Close to a dead point it takes more to get exactly there. But where the sizes
        # don't quite fit, that would go far away, to the one spot where they do.
        near = 100 * gap if gap <= FITS else math.inf
        exact, left = self._close(there, held, TIGHT, 15, near)
        if left <= TOGETHER:
            return exact
        return there if gap <= FITS else None

    def _close(
        self,
        pose: Pose,
        held: Held,
        least: float,
        tries: int,
        near: float = math.inf,
    ) -> tuple[Pose, float]:
        """The best there is after some tries, no further away than `near`."""
        best: tuple[Pose, float] | None = None
        start = pose
        stuck = 0
        for _ in range(tries):
            seen = self._see(pose)
            off = self._off(seen)
            held_rows: list[Array] = []
            if held:
                more, extra = self._held(seen, held)
                off = np.concatenate([off, more])
                held_rows = [extra]
            gap = self._gap(off)
            stuck = 0 if best is None or gap < 0.9 * best[1] else stuck + 1
            if best is None or gap < best[1]:
                best = pose, gap
            if gap <= TOGETHER or stuck == 5 or not len(self.moving):
                break
            rows = self._rows(seen)
            rows = np.concatenate([rows, *held_rows])
            step = _least(rows, -off, np.full(len(off), least**2))
            pose = self.moved(pose, step * self.share_of(step, 0.5))
            if near < np.abs(self.between(start, pose)).max():
                break
        assert best
        return best

    @one_thread
    def together(self, pose: Pose) -> Pose | None:
        """Put all parts together, from wherever they are. None if the joints clash.
        Limits come after that, with `inside`."""
        gap = self.gap(pose)
        if gap <= SAME:
            return pose
        if gap <= FITS and (there := self.settle(pose)):
            # Sizes that don't quite fit always leave a gap. If it is shared out
            # already, solving again would only make things creep.
            far = np.abs(self.between(pose, there)).max(initial=0)
            return pose if far <= SAME else there
        # Going from part to part first keeps angles as they are, and never turns
        # something that only has to move.
        mated = self._mate(pose)
        for start in (mated, pose):
            if there := self.settle(start):
                return there
        chance = np.random.default_rng(1)
        if any(link.kind in TIES or _is_mixed(link) for link in self.links):
            # Several of those between two parts can be far off in ways that going
            # straight there never puts right.
            tries = ((start, far) for start in (mated, pose) for far in (0, 0.3, 0.3))
            missed = 0
            for start, far in tries:
                turned = self._lined_up(self._spun(start, chance, far))
                if turned is None:
                    continue
                if there := self.settle(turned):
                    return there
                missed += 1
                if missed == 2:  # So they do fit together, but not where they are.
                    break
        for far in (0.1, 0.3, 1):
            step = chance.normal(0, far * self.size, 6 * len(self.moving))
            if there := self.settle(self.moved(mated, step)):
                return there
        return None

    def _spun(self, pose: Pose, chance: np.random.Generator, far: float) -> Pose:
        """With all parts turned a bit, at random."""
        step = np.zeros((len(self.moving), 6))
        step[:, 3:] = chance.normal(0, far, (len(step), 3)) * self.size
        return self.moved(pose, step.ravel())

    def _lined_up(self, pose: Pose) -> Pose | None:
        """Turn all parts so that everything points the right way, without minding where
        they are. This looks at whole angles, so unlike `settle` it knows that something
        turned over is as far off as can be."""
        full = [
            it for it, on in enumerate(self.links) if HOLDS[on.kind][1] == ALL_TURNS
        ]
        axis = [it for it, on in enumerate(self.links) if HOLDS[on.kind][1] == AXIS]
        either = np.array(
            [self.links[it].kind == "touching" for it in axis], dtype=bool
        )
        ends = [(it, way) for it in full for way in (X, Y, Z)]
        ends += [(it, way) for it in axis for way in (X, Y)]
        number, way = np.array(ends, dtype=int).reshape(-1, 2).T
        for _ in range(60):
            seen = self._see(pose)
            off = np.zeros((len(self.links), 3))
            for it in full:
                w, *turn = _quaternion_of(seen.a[it, :, :3] @ seen.b[it, :, :3].T)
                long = float(np.linalg.norm(turn))
                angle = 2 * math.atan2(long, abs(w)) * (1 if w >= 0 else -1)
                off[it] = np.array(turn) * (angle / long if long > 1e-9 else 0)
            first, second = seen.a[axis, :, Z], seen.b[axis, :, Z]
            turns_over = either & ((first * second).sum(1) < 0)
            second = np.where(turns_over[:, None], -second, second)
            around = cross(second, first)
            long = np.linalg.norm(around, axis=1)
            angle = np.arctan2(long, (first * second).sum(1))
            is_same = long < 1e-9
            around[is_same] = seen.a[axis, :, X][is_same]
            off[axis] = around * (angle / np.where(is_same, 1, long))[:, None]
            leans, angles = self._leaning(seen)
            ways = np.concatenate([seen.a[number, :, way], leans])
            wanted = np.concatenate(
                [(ways[: len(number)] * off[number]).sum(1), self._lean - angles]
            )
            if np.abs(wanted).max(initial=0) < 1e-6:
                return pose
            owner = np.concatenate([number, self._leans])
            rows = np.zeros((len(ways), self.count, 3))
            r = np.arange(len(ways))
            rows[r, self._a[owner]] = -ways
            rows[r, self._b[owner]] = ways
            step = _least(
                rows[:, self.moving].reshape(len(ways), -1),
                wanted,
                np.full(len(ways), LOOSE**2),
            ).reshape(-1, 3)
            step *= min(1.0, 0.5 / max(float(np.abs(step).max(initial=0)), 1e-12))
            by = np.zeros((len(self.moving), 6))
            by[:, 3:] = step * self.size
            pose = self.moved(pose, by.ravel())
        return None

    def _mate(self, pose: Pose) -> Pose:
        """Put one part after the other on the ones that are in place. What hangs on a
        part comes along with it. This closes every gap, but not those of loops."""
        at, turn = pose.at.copy(), pose.turn.copy()
        beside: list[list[int]] = [[] for _ in range(self.count)]
        for number, link in enumerate(self.links):
            beside[link.a].append(number)
            beside[link.b].append(number)
        done = set(self.still)
        for first in [*sorted(self.still), *range(self.count)]:
            if first in done and first not in self.still:
                continue
            done.add(first)
            waiting = deque([first])
            while waiting:
                part = waiting.popleft()
                for number in beside[part]:
                    link = self.links[number]
                    other = link.b if part == link.a else link.a
                    if other in done:
                        continue
                    done.add(other)
                    # First along with the part it hangs on, however that went.
                    by = multiply(turn[part], pose.turn[part] * [1, -1, -1, -1])
                    turn[other] = multiply(by, pose.turn[other])
                    from_there = pose.at[other] - pose.at[part]
                    at[other] = at[part] + matrix(by) @ from_there
                    self._put_on(number, other, at, turn)
                    waiting.append(other)
        return Pose(at, turn)

    def _put_on(self, number: int, part: int, at: Array, turn: Array) -> None:
        """Bring one part to the other of a joint, turning it as little as can be."""
        link = self.links[number]
        slides, turns = HOLDS[link.kind]
        a = matrix(turn[link.a]) @ self._sits_a[number]
        b = matrix(turn[link.b]) @ self._sits_b[number]
        own, other = (b, a) if part == link.b else (a, b)
        if turns == ALL_TURNS:
            by = _quaternion_of(other[:, :3] @ own[:, :3].T)
        elif turns:
            is_over = link.kind == "touching" and own[:, Z] @ other[:, Z] < 0
            to = -other[:, Z] if is_over else other[:, Z]
            by = _least_turn(own[:, Z], to, own[:, X])
        elif link.lean is not None:
            around = cross(other[:, Z], own[:, Z])
            long = float(np.linalg.norm(around))
            around = around / long if long > 1e-9 else other[:, X]
            angle = math.atan2(long, float(other[:, Z] @ own[:, Z]))
            by = quaternions(around * (link.lean - angle))
        else:
            by = np.array([1.0, 0, 0, 0])
        turned = multiply(by, turn[part])
        turn[part] = turned / np.linalg.norm(turned)
        a = matrix(turn[link.a]) @ self._sits_a[number]
        b = matrix(turn[link.b]) @ self._sits_b[number]
        apart = at[link.b] + b[:, 3] - at[link.a] - a[:, 3]
        held = a[:, list(slides)]
        by_far = held @ (held.T @ apart)
        if link.away is not None:
            across = apart - a[:, Z] * (a[:, Z] @ apart)
            far = float(np.linalg.norm(across))
            way = across / far if far > 1e-9 else a[:, X]
            by_far = way * (far - link.away)
        at[part] += -by_far if part == link.b else by_far

    @one_thread
    def follow(self, pose: Pose, part: int, goal: Placing) -> tuple[Pose, float]:
        """Bring one part as close to a place as the joints allow, and the others along.
        Also gives how far off it still is, in mm."""
        turn = np.array(goal.turn)
        at = np.array(goal.moved) + matrix(turn) @ self._middles[part]
        wanted = Pose(pose.at.copy(), pose.turn.copy())
        wanted.at[part], wanted.turn[part] = at, turn
        own = 6 * int(np.flatnonzero(self.moving == part)[0])

        def left(now: Pose) -> Array:
            wanted.at[self.moving], wanted.turn[self.moving] = (
                now.at[self.moving],
                now.turn[self.moving],
            )
            wanted.at[part], wanted.turn[part] = at, turn
            return self.between(now, wanted)[own : own + 6]

        reach = TURN * self.size
        for _ in range(400):
            to_go = left(pose)
            far = float(np.linalg.norm(to_go))
            if far <= TOGETHER:
                break
            seen = self._see(pose)
            rows, off = self._rows(seen), -self._off(seen)
            pull = np.zeros((6, rows.shape[1]))
            pull[:, own : own + 6] = np.eye(6)
            stops = self.stops(pose)
            touching = stops.against(rows, to_go @ pull)
            while True:
                held = len(rows) + len(touching)
                step = _least(
                    np.concatenate([rows, stops.rows[touching], pull]),
                    np.concatenate(
                        [off, np.zeros(len(touching)), to_go * min(1, reach / far)]
                    ),
                    np.array([LOOSE**2] * held + [SOFT**2] * 6),
                )
                if not (more := stops.ahead(step, touching)):
                    break
                touching += more
            step = step * self.share_of(step)
            share, hit = stops.reach(step)
            step = step * share
            long = float(np.linalg.norm(step))
            guess = self.moved(pose, step)
            there = self.within(guess, pose, touching=[*touching, *hit])
            closer = 0.0 if there is None else far - float(np.linalg.norm(left(there)))
            bent = there and float(np.linalg.norm(self.between(guess, there)))
            if there is None or closer <= 0 or (bent or 0) > 0.5 * long:
                reach = min(reach, far) / 4
                if reach < 1e-9:
                    break
                continue
            pose, reach = there, reach * 2
            if closer < 1e-7 * far:  # As close as it gets.
                break
        return pose, float(np.linalg.norm(left(pose)))

    @one_thread
    def drive(
        self, pose: Pose, number: int, wanted: Mapping[Value, float]
    ) -> Pose | None:
        """Bring a joint to an angle, in radians, or a distance. All that hangs on it
        comes along as one piece, so other joints stay as they are. Only those in a loop
        with it have to move too, and those keep to their limits. Its own ones are up to
        whoever calls this. None if it can't get there."""
        there, share = self.reach(pose, number, wanted)
        return there if share == 1 else None

    @one_thread
    def reach(
        self,
        pose: Pose,
        number: int,
        wanted: Mapping[Value, float],
        now: Mapping[Value, float] | None = None,
    ) -> tuple[Pose, float]:
        """The same, as far as it goes, and which share of the way that is. `now` is
        where the joint is, for someone who counts its turns."""
        rides, base = self._riding(number)
        link = self.links[number]
        a, b = (BASE if part in self.still else part for part in (link.a, link.b))
        loop = [
            it
            for it, each in enumerate(self.links)
            if all(p in self.still or rides[p] == p for p in (each.a, each.b))
            and (base == BASE or self.still.isdisjoint((each.a, each.b)))
            and not self.still.issuperset((each.a, each.b))
        ]
        if a != b and loop == [number]:
            there = self._swing(pose, number, wanted, link.a if base == b else link.b)
            share = 1.0
        else:
            inside = {part for it in loop for part in (self._a[it], self._b[it])}
            still = {p for p in range(self.count) if p not in inside or p == base}
            links = [self.links[it] for it in loop]
            inner = Mechanism(self.count, links, still | self.still)
            inner._keep_middles(self)
            if number not in loop:  # Between two parts that both stay.
                return pose, 0.0
            there, share = inner._go(pose, loop.index(number), wanted, now)
        return self._carried(pose, there, rides), share

    def _riding(self, number: int) -> tuple[list[int], int]:
        """What each part moves along with when a joint is driven: itself if it is in a
        loop with that joint, and otherwise the part of the loop that it hangs on. Then
        the same for the base, which all still parts are together."""
        ends = [
            tuple(BASE if part in self.still else part for part in (it.a, it.b))
            for it in self.links
        ]
        beside: dict[int, set[int]] = {it: set() for it in (BASE, *range(self.count))}
        for a, b in ends:
            beside[a].add(b)
            beside[b].add(a)
        first, second = ends[number]
        on = {it: it for it in beside}
        for cut in beside:
            # What can't get to the joint without this one hangs on it.
            start = second if cut == first else first
            reached, waiting = {cut, start}, [start]
            while waiting:
                fresh = beside[waiting.pop()] - reached
                reached |= fresh
                waiting += fresh
            on |= {it: cut for it in beside if it not in reached and on[it] == it}

        def end(it: int) -> int:
            while on[it] != it:
                it = on[it]
            return it

        return [end(it) for it in range(self.count)], end(BASE)

    def _swing(
        self, pose: Pose, number: int, wanted: Mapping[Value, float], part: int
    ) -> Pose:
        """Move one of the two parts of a joint, in one go."""
        seen = self._see(pose)
        by = {
            what: value - self._value(seen, number, what)
            for what, value in wanted.items()
        }
        sign = 1 if part == self.links[number].b else -1
        z, spot = seen.a[number, :, Z], self._spot(pose, seen, number)
        q = quaternions(z * by.get("angle", 0.0) * sign)
        at, turn = pose.at.copy(), pose.turn.copy()
        if slide := by.get("distance"):
            at[part] += seen.a[number, :, SLIDE[self.links[number].kind]] * slide * sign
            spot = spot + (at[part] - pose.at[part]) * (sign == 1)
        if "angle" in by:
            at[part] = spot + matrix(q) @ (at[part] - spot)
            turned = multiply(q, turn[part])
            turn[part] = turned / np.linalg.norm(turned)
        return Pose(at, turn)

    def _spot(self, pose: Pose, seen: _Seen, number: int) -> Array:
        """Where a joint turns: at its place on the second part."""
        return pose.at[self._b[number]] + seen.b[number, :, 3]

    def _carried(self, old: Pose, new: Pose, rides: Sequence[int]) -> Pose:
        """Take along what hangs on the parts that moved."""
        at, turn = new.at.copy(), new.turn.copy()
        for part, on in enumerate(rides):
            if on in (part, BASE) or part in self.still:
                continue
            if (old.at[on] == new.at[on]).all() and (
                old.turn[on] == new.turn[on]
            ).all():
                continue
            by = multiply(new.turn[on], old.turn[on] * [1, -1, -1, -1])
            at[part] = new.at[on] + matrix(by) @ (old.at[part] - old.at[on])
            turned = multiply(by, old.turn[part])
            turn[part] = turned / np.linalg.norm(turned)
        return Pose(at, turn)

    def _go(
        self,
        pose: Pose,
        number: int,
        wanted: Mapping[Value, float],
        now: Mapping[Value, float] | None,
    ) -> tuple[Pose, float]:
        """Bit by bit, so that everything keeps to its side."""
        now = now or {what: self.value(pose, number, what) for what in wanted}
        whole = {what: value - now[what] for what, value in wanted.items()}
        if "angle" in whole:  # More than once around ends in the same place.
            whole["angle"] = math.fmod(whole["angle"], math.tau)
        most = max(
            abs(by) / (0.1 if what == "angle" else 0.1 * self.size)
            for what, by in whole.items()
        )
        done, share = 0.0, 1 / max(1, math.ceil(most))
        last: tuple[Array, float] | None = None
        while done < 1:
            to = 1.0 if done + share > 1 - 1e-9 else done + share
            held = {(number, what): now[what] + to * by for what, by in whole.items()}
            guess = pose
            if last is not None:  # Carry on the way it was going.
                guess = self.moved(pose, last[0] * ((to - done) / last[1]))
            there = self.within(guess, pose, held)
            if there is None:
                share /= 2
                if share * max(most, 1) < 1e-3:
                    return pose, done
                continue
            last = self.between(pose, there), to - done
            pose, done = there, to
        return pose, 1.0

    # Saying what is free, and what is wrong

    @one_thread
    def freedom(self, pose: Pose) -> Freedom:
        """How much can still move, for parts that are together."""
        if not len(self.moving):
            return Freedom(0, [], [], list(range(len(self.links))))
        if not self.in_loops():
            return self._freedom_of_tree()
        count, there = self._splits(pose)
        parts, links = np.zeros(self.count), np.zeros(len(self.links))
        for at, split in there if count else []:
            # At a dead point some parts stand still, so moving anywhere counts.
            ways = np.zeros((6 * self.count, split.free.shape[1]))
            ways[self._columns] = split.free
            by = ways.reshape(self.count, 6, -1)
            parts = np.maximum(parts, np.abs(by).max(axis=(1, 2)))
            seen = self._see(at)
            turn = by[self._b, 3:] - by[self._a, 3:]
            slide = by[self._b, :3] - by[self._a, :3]
            for side, arms, sign in ((self._b, seen.b, 1), (self._a, seen.a, -1)):
                arm = np.broadcast_to(arms[:, None, :, 3], (len(arms), by.shape[2], 3))
                swung = cross(by[side, 3:].transpose(0, 2, 1), arm) / self.size
                slide = slide + sign * swung.transpose(0, 2, 1)
            both = np.concatenate([turn, slide], axis=1)
            links = np.maximum(links, np.abs(both).max(axis=(1, 2)))
        return Freedom(
            count,
            [int(it) for it in np.flatnonzero(parts > 1e-4)],
            [int(it) for it in np.flatnonzero(links > 1e-4)],
            there[0][1].idle(self._owner, len(self.links)),
        )

    def _splits(self, pose: Pose) -> tuple[int, list[tuple[Pose, "_Split"]]]:
        """In how many ways it can move, and what is free here and close by. Some
        positions, such as a straight arm, seem to have more freedom than there is. What
        has moved a bit shows the real number."""
        here = _Split.of(self._rows(self._see(pose)))
        found = [(pose, here)]
        if here.free.shape[1]:
            found += [
                (there, _Split.of(self._rows(self._see(there))))
                for there in self.nearby(pose, here.free)
            ]
        most = max(split.rank for _, split in found)
        there = [(at, split) for at, split in found if split.rank == most]
        return there[0][1].free.shape[1] if len(found) > 1 else 0, there

    @one_thread
    def left_between(self, pose: Pose, number: int) -> tuple[int, int]:
        """In how many ways the two parts of a joint can slide and turn against each
        other, with everything else that holds them."""
        count, there = self._splits(pose)
        if not count:
            return 0, 0
        at, split = there[0]
        ways = np.zeros((6 * self.count, count))
        ways[self._columns] = split.free
        by = ways.reshape(self.count, 6, count)
        a, b = int(self._a[number]), int(self._b[number])
        turn_a, turn_b = (by[it, 3:] / self.size for it in (a, b))
        # Seen from the first part, at the middle of the second.
        carried = cross(turn_a.T, (at.at[b] - at.at[a])[None]).T
        slide = by[b, :3] - by[a, :3] - carried
        turn = (turn_b - turn_a) * self.size

        def rank(rows: Array) -> int:
            return int((np.linalg.svd(rows, compute_uv=False) > 1e-5).sum())

        turns = rank(turn)
        return rank(np.concatenate([slide, turn])) - turns, turns

    def _freedom_of_tree(self) -> Freedom:
        """Without loops no joint gets in the way of another, so nothing has to be
        solved. That matters for long chains."""
        held = set(self.still)
        rigid = [link for link in self.links if link.kind == "rigid"]
        waiting = list(held)
        while waiting:
            part = waiting.pop()
            for link in rigid:
                if part in (link.a, link.b):
                    fresh = {link.a, link.b} - held
                    held |= fresh
                    waiting += fresh
        return Freedom(
            len(self.moving) * 6 - len(self._owner),
            [part for part in range(self.count) if part not in held],
            [it for it, link in enumerate(self.links) if link.kind != "rigid"],
            [],
        )

    def nearby(self, pose: Pose, free: Array) -> list[Pose]:
        """Some places close by, along the ways that are free."""
        if not free.shape[1]:
            return []
        chance = np.random.default_rng(1)
        found: list[Pose] = []
        for _ in range(4):
            step = free @ chance.normal(size=free.shape[1])
            step *= 0.05 * self.size / np.abs(step).max()
            for sign in (1, -1):
                there = self.settle(self.moved(pose, sign * step))
                if there is None:
                    continue
                far = np.linalg.norm(self.between(pose, there))
                if far > 0.2 * np.linalg.norm(step):
                    found.append(there)
                    if len(found) == 3:
                        return found
        return found

    @one_thread
    def clashing(self, pose: Pose) -> list[int]:
        """The fewest joints that can't all be met: without any one of them, the rest
        can. Later ones are kept for last, so the newest is among them if it is to
        blame."""
        needed = self.in_loops()
        size = max(1, len(needed) // 2)
        while True:
            at = 0
            while at < len(needed):
                fewer = needed[:at] + needed[at + size :]
                if self.only(fewer).together(pose) is None:
                    needed = fewer
                else:
                    at += size
            if size == 1:
                return needed
            size //= 2

    def only(self, numbers: Iterable[int]) -> "Mechanism":
        """The same parts with fewer joints. A pose of one doesn't fit the other, unless
        it is made with the same middles, so those stay."""
        fewer = Mechanism(self.count, [self.links[it] for it in numbers], self.still)
        fewer._keep_middles(self)
        return fewer

    def afloat(self) -> "Mechanism":
        """The same, with nothing that stays."""
        same = Mechanism(self.count, self.links, ())
        same._keep_middles(self)
        return same

    def sized(self, least: float) -> "Mechanism":
        """The same, with a turn that counts as the movement at least this far away. A
        pose of one fits the other."""
        same = self.only(range(len(self.links)))
        same.size = max(self.size, least)
        return same

    def _keep_middles(self, other: "Mechanism") -> None:
        by = self._middles - other._middles
        self._sits_a[:, :, 3] += by[self._a]
        self._sits_b[:, :, 3] += by[self._b]
        self._middles, self.size = other._middles, other.size

    def in_loops(self) -> list[int]:
        """The joints left after taking off every loose end. Those always fit."""
        ends = [
            tuple(-1 if part in self.still else part for part in (link.a, link.b))
            for link in self.links
        ]
        left = list(range(len(ends)))
        while True:
            times: dict[int, int] = {}
            for number in left:
                for end in ends[number]:
                    times[end] = times.get(end, 0) + 1
            fewer = [n for n in left if all(times[end] > 1 for end in ends[n])]
            if fewer == left:
                return left
            left = fewer


@dataclass(frozen=True)
class _Split:
    """What some equations hold, and what they leave free."""

    rank: int
    free: Array
    """Ways to move, as columns."""
    spare: Array
    """What the equations have double, as columns with a share of each equation."""

    @staticmethod
    def of(rows: Array) -> "_Split":
        u, s, vt = np.linalg.svd(rows, full_matrices=True)
        rank = int((s > LOOSE).sum())
        return _Split(rank, vt[rank:].T, u[:, rank:])

    @cached_property
    def _is_double(self) -> bool:
        return self.spare.shape[1] > 0

    def idle(self, owner: Array, count: int) -> list[int]:
        """The joints that can go without freeing anything."""
        if not self._is_double:
            return []
        found: list[int] = []
        for number in range(count):
            own = self.spare[owner == number]
            if len(own) > self.spare.shape[1]:
                continue
            if np.linalg.svd(own, compute_uv=False).min(initial=1) > 1e-3:
                found.append(number)
        return found


def _least(rows: Array, wanted: Array, give: Array) -> Array:
    """The smallest step that does what is wanted. Each row gives way a bit, so rows
    that say the same twice, or nearly, do no harm."""
    count, width = rows.shape
    if count <= width:
        both = give_way(least_square(rows), give)
        return rows.T @ np.linalg.solve(both, wanted)
    scaled = rows / give[:, None]
    both = give_way(rows.T @ scaled, 1)
    return np.linalg.solve(both, scaled.T @ wanted)


def _is_mixed(link: Link) -> bool:
    return link.kind.startswith(MIXED)


def values_of(kind: str) -> list[Value]:
    """What can be measured and driven on a kind of joint."""
    there: list[tuple[Value, bool]] = [
        ("angle", kind in TURNS),
        ("distance", kind in SLIDE),
    ]
    return [what for what, is_there in there if is_there]


def _pressed(ways: Array, pull: Array) -> list[int]:
    """Which walls have to push back so that a pull goes into none of them. `ways` are
    the ways out of each wall. That is the least push that does it (Lawson and Hanson's
    way to find that)."""
    both, needed = ways @ ways.T, -(ways @ pull)
    push = np.zeros(len(ways))
    pushing = np.zeros(len(ways), dtype=bool)
    small = 1e-9 * float(np.linalg.norm(pull)) * np.sqrt(np.diag(both).max(initial=0))
    for _ in range(3 * len(ways)):
        short = np.where(pushing, -np.inf, needed - both @ push)
        if short.max(initial=-np.inf) <= max(small, 1e-15):
            break
        pushing[int(np.argmax(short))] = True
        while pushing.any():
            own = np.flatnonzero(pushing)
            square = give_way(both[own[:, None], own], 1e-12)
            wanted = np.zeros(len(ways))
            wanted[own] = np.linalg.solve(square, needed[own])
            wrong = own[wanted[own] <= 0]
            if not len(wrong):
                push = wanted
                break
            share = (push[wrong] / (push[wrong] - wanted[wrong] + 1e-300)).min()
            push = push + share * (wanted - push)
            pushing &= push > 1e-15
    return np.flatnonzero(pushing).tolist()


def give_way(square: Array, give: Array | float) -> Array:
    """Let each equation of a square matrix give way by so much, in place. Rows get long
    where parts are far apart, and next to those a small number would be lost. Then
    equations that say the same twice couldn't be solved, so it is never less than what
    rounding leaves."""
    own = np.diag_indices(len(square))
    square[own] += np.maximum(give, ROUNDING * square[own])
    return square


def least_square(rows: Array) -> Array:
    """`rows @ rows.T`. Each row is about two parts at most, so with many parts nearly
    all of it is 0, and this only works out the rest."""
    count, width = rows.shape
    if width < 150:
        return rows @ rows.T
    both = np.zeros((count, count))
    by_part = rows.reshape(count, -1, 6)
    row, part = np.nonzero(by_part.any(axis=2))
    order = np.argsort(part, kind="stable")
    row, part = row[order], part[order]
    ends = np.flatnonzero(np.diff(part, append=-1)) + 1
    start = 0
    for end in ends:
        own = row[start:end]
        some = by_part[own, part[start]]
        both[own[:, None], own] += some @ some.T
        start = end
    return both


# Turns


def quaternions(turns: Array) -> Array:
    """From directions to turn around, as long as the angle."""
    angle = np.linalg.norm(turns, axis=-1, keepdims=True)
    # sin(a/2)/a, also right at 0
    return np.concatenate(
        [np.cos(angle / 2), turns * np.sinc(angle / (2 * np.pi)) / 2], axis=-1
    )


def multiply(p: Array, q: Array) -> Array:
    """First q, then p."""
    a, u = p[..., :1], p[..., 1:]
    b, v = q[..., :1], q[..., 1:]
    dot = (u * v).sum(-1, keepdims=True)
    return np.concatenate([a * b - dot, a * v + b * u + cross(u, v)], axis=-1)


def matrices(turns: Array) -> Array:
    w, x, y, z = turns.T
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
            [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
            [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
        ]
    ).transpose(2, 0, 1)


def matrix(turn: Array) -> Array:
    return matrices(turn[None])[0]


def cross(a: Array, b: Array) -> Array:
    """np.cross is slow on small arrays."""
    a0, a1, a2 = a[..., 0], a[..., 1], a[..., 2]
    b0, b1, b2 = b[..., 0], b[..., 1], b[..., 2]
    return np.stack([a1 * b2 - a2 * b1, a2 * b0 - a0 * b2, a0 * b1 - a1 * b0], axis=-1)


def _turned(turns: Array, spots: Array) -> Array:
    return np.einsum("nij,nj->ni", matrices(turns), spots)


def _least_turn(way: Array, to: Array, spare: Array) -> Array:
    """The smallest turn that takes one direction to another. `spare` is square to the
    first, to turn around if they are opposite."""
    half = np.array([1 + way @ to, *cross(way, to)])
    long = np.linalg.norm(half)
    return half / long if long > 1e-8 else np.array([0.0, *spare])


def _quaternion_of(ways: Array) -> Array:
    """Of a turn that is given as its columns."""
    (a, b, c), (d, e, f), (g, h, i) = ways
    options = np.array(
        [
            [1 + a + e + i, h - f, c - g, d - b],
            [h - f, 1 + a - e - i, b + d, c + g],
            [c - g, b + d, 1 - a + e - i, f + h],
            [d - b, c + g, f + h, 1 - a - e + i],
        ]
    )
    best = options[np.argmax(np.diag(options))]
    return best / np.linalg.norm(best)


def _triple(at: Array) -> tuple[float, float, float]:
    return float(at[0]), float(at[1]), float(at[2])
