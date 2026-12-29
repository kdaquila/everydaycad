"""Says which place on one outline of a loft meets which place on the next.

A loft puts a side between a stretch of one outline and a stretch of the next, so both
have to be cut in as many pieces. Every place where an outline has a corner, or goes
from one line on to another, gets a partner on the other one:

- Sharp corners go to sharp corners, whichever way round is the least of a twist. If one
  outline has more of them, those that are left over end up along a line of the other.
- An outline without any sharp corner, such as a circle, is turned to where all of it is
  nearest to the other one.
- What is in between goes by how far along it is.
- `Pin`s come first. Those are what a person said about it.

This is all flat, and doesn't use the CAD libraries. `loft.py` builds what comes of it.
"""

import cmath
import math
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from functools import cached_property
from itertools import pairwise

import numpy as np

from everydaycad.areas import Outline, Run, SketchAreas
from everydaycad.flat import Flat, Round, Straight

SHARP = math.radians(10)
"""A turn below this counts as smooth."""
SAMPLES = 256  # along a curve, to measure how long it is
ALIKE = 0.02
"""Two places this near, as a part of the stretch that they are on, are one."""
SAME = 1e-9  # of the way round
NEAR = 1e-3
"""The same as a part of the whole way round, for a turn that is only worked out."""
MOST_JOINTS = 120  # on one outline


class NotMet(ValueError):
    """Why two outlines can't be matched, in plain words."""

    def __init__(self, why: str, pin: str = "") -> None:
        super().__init__(why)
        self.pin = pin
        """The id of the pin that this is about, if it is about one."""


@dataclass(frozen=True)
class Spot:
    """A place on an outline, by name: a sketch point, or how far along a line, arc,
    circle or curve it is, from 0 to 1."""

    on: str
    at: float | None = None


@dataclass(frozen=True)
class Pin:
    """A person says that these two places meet."""

    id: str
    ends: tuple[tuple[str, Spot], tuple[str, Spot]]
    """The id of the section, and the place on its outline, for both."""


@dataclass(frozen=True)
class Joint:
    """Where one stretch of an outline ends and the next one starts."""

    at: float
    """How far round the outline it is, from 0 to 1."""
    points: tuple[str, ...]
    """The sketch points there, if it has any."""
    corner: int
    """The same corner, as a place in `SketchAreas.corners`."""
    is_sharp: bool


@dataclass(frozen=True)
class _Piece:
    """A stretch of one line, circle or curve, in the direction of the loop."""

    run: Run
    is_backward: bool
    """Whether the loop goes the other way than the shape."""
    ts: np.ndarray[tuple[int], np.dtype[np.float64]]
    """Places on the shape, in the direction of the loop."""
    far: np.ndarray[tuple[int], np.dtype[np.float64]]
    """How far each of those is from the first one."""

    @property
    def length(self) -> float:
        return float(self.far[-1])

    def t(self, far: float) -> float:
        return float(np.interp(far, self.far, self.ts))

    def off(self, t: float) -> float:
        """How far a place on the shape is from the start of this."""
        if self.is_backward:
            return float(np.interp(-t, -self.ts, self.far))
        return float(np.interp(t, self.ts, self.far))

    def way(self, t: float) -> complex:
        """Where the loop goes there. 0 at the end of a curve without a handle."""
        way = self.run.shape.way(t)
        if abs(way) < 1e-9:
            near = self.t(self.length * (0.001 if t == self.ts[0] else 0.999))
            way = self.run.shape.at(near) - self.run.shape.at(t)
            return way if t == self.ts[0] else -way
        return -way if self.is_backward else way


def _measure(run: Run, *, turned: bool) -> _Piece:
    shape, is_backward = run.shape, run.is_backward != turned
    count = 1 if isinstance(shape, Straight | Round) else SAMPLES
    ts = np.linspace(run.t0, run.t1, count + 1)
    if isinstance(shape, Round):
        steps = np.array([shape.radius * shape.turn * (run.t1 - run.t0)])
    else:
        places = np.array([shape.at(t) for t in ts.tolist()])
        steps = np.abs(np.diff(places))
    if is_backward:
        ts, steps = ts[::-1], steps[::-1]
    return _Piece(run, is_backward, ts, np.concatenate([[0.0], np.cumsum(steps)]))


class Loop:
    """One closed outline. A place on it is how far round it is, from 0 to 1."""

    def __init__(
        self, outline: Outline, areas: SketchAreas, *, turned: bool = False
    ) -> None:
        """`turned` goes round the other way, for a sketch that faces backward."""
        runs = outline[::-1] if turned else outline
        self.pieces = [_measure(run, turned=turned) for run in runs]
        self._areas = areas
        self._ends = np.cumsum([piece.length for piece in self.pieces])
        self.length = float(self._ends[-1])
        self._starts = [0.0, *(self._ends[:-1] / self.length).tolist()]

    @cached_property
    def joints(self) -> list[Joint]:
        """In order. A whole circle has none."""
        if len(self.pieces) == 1 and isinstance(self.pieces[0].run.shape, Round):
            return []
        found: list[Joint] = []
        before = [self.pieces[-1], *self.pieces[:-1]]
        for start, last, piece in zip(self._starts, before, self.pieces, strict=True):
            sides = {*last.run.ids, *piece.run.ids}
            corner = piece.run.end if self._goes_back(piece) else piece.run.start
            points = tuple(
                id for id, ending in self._areas.names.get(corner, ()) if ending & sides
            )
            ways = last.way(float(last.ts[-1])), piece.way(float(piece.ts[0]))
            turn = abs(cmath.phase(ways[1] / ways[0])) if all(ways) else math.pi
            found.append(Joint(start, points, corner, turn > SHARP))
        if len(found) > MOST_JOINTS:
            message = f"This outline has {len(found)} lines and curves, and a loft "
            raise NotMet(f"{message}can take {MOST_JOINTS} at most.")
        return found

    @staticmethod
    def _goes_back(piece: _Piece) -> bool:
        """Whether the loop goes round the other way than the outline did."""
        return piece.is_backward != piece.run.is_backward

    def locate(self, at: float) -> tuple[_Piece, float]:
        """The stretch that a place is on, and where on its shape. At a joint it is the
        one that starts there."""
        far = at % 1
        index = max(i for i, start in enumerate(self._starts) if start <= far + SAME)
        piece = self.pieces[index]
        return piece, piece.t(
            min((far - self._starts[index]) * self.length, piece.length)
        )

    def place(self, at: float) -> complex:
        piece, t = self.locate(at)
        return piece.run.shape.at(t)

    @cached_property
    def middle(self) -> complex:
        """The center of what it goes round."""
        points = self._points
        after = np.roll(points, -1)
        parts = points.real * after.imag - points.imag * after.real
        whole = parts.sum()
        if abs(whole) < 1e-12:
            return complex(points.mean())
        return complex(((points + after) * parts).sum() / (3 * whole))

    @cached_property
    def size(self) -> float:
        """About how far it is from its middle."""
        return float(np.sqrt((np.abs(self._points - self.middle) ** 2).mean()))

    @cached_property
    def _points(self) -> np.ndarray[tuple[int], np.dtype[np.complex128]]:
        return np.array([self.place(at) for at in np.arange(360) / 360])

    def find(self, spot: Spot) -> float:
        """Where a place with this name is. Raises `NotMet` if it isn't on this."""
        if spot.at is None:
            for joint in self.joints:
                if spot.on in joint.points:
                    return joint.at
            raise NotMet(f"{spot.on} isn't a corner of the outline any more.")
        for start, piece in zip(self._starts, self.pieces, strict=True):
            if spot.on not in piece.run.ids:
                continue
            t = _along(piece.run.shape, spot.at)
            low, high = piece.run.t0, piece.run.t1
            for again in (t, t + 1) if isinstance(piece.run.shape, Round) else (t,):
                if low - 1e-9 <= again <= high + 1e-9:
                    at = min(max(again, low), high)
                    return (start + piece.off(at) / self.length) % 1
        raise NotMet(f"That place on {spot.on} isn't on the outline any more.")

    def spot(self, at: float) -> Spot:
        """What a place is called."""
        for joint in self.joints:
            if _apart(joint.at, at) < SAME and joint.points:
                return Spot(joint.points[0])
        piece, t = self.locate(at)
        shape = piece.run.shape
        return Spot(piece.run.ids[0], _part(shape, t % 1 if t > 1 else t))


def _along(shape: Flat, part: float) -> float:
    """Where on a shape this much of its length is behind."""
    if isinstance(shape, Straight | Round):
        return part
    ts = np.linspace(0, 1, SAMPLES + 1)
    places = np.array([shape.at(t) for t in ts.tolist()])
    far = np.concatenate([[0.0], np.cumsum(np.abs(np.diff(places)))])
    return float(np.interp(part * far[-1], far, ts))


def how_long(shape: Flat) -> float:
    if isinstance(shape, Round):
        return abs(shape.radius * shape.turn)
    count = 1 if isinstance(shape, Straight) else SAMPLES
    places = np.array([shape.at(t) for t in np.linspace(0, 1, count + 1).tolist()])
    return float(np.abs(np.diff(places)).sum())


def _part(shape: Flat, t: float) -> float:
    """The opposite of `_along`."""
    if isinstance(shape, Straight | Round):
        return t
    ts = np.linspace(0, 1, SAMPLES + 1)
    places = np.array([shape.at(t) for t in ts.tolist()])
    far = np.concatenate([[0.0], np.cumsum(np.abs(np.diff(places)))])
    return float(np.interp(t, ts, far) / far[-1])


def _apart(a: float, b: float) -> float:
    """How far apart two places are, the short way round."""
    gap = abs(a - b) % 1
    return min(gap, 1 - gap)


type Turned = tuple[complex, complex]
"""Which way the x and the y of one sketch point, as seen in the next one."""

type Pair = tuple[float, float]
"""A place on each of two loops."""


@dataclass(frozen=True)
class _Side:
    """One of two outlines, ready to compare."""

    loop: Loop
    sharp: list[float]
    smooth: list[float]
    turned: Turned

    def seen(self, at: float) -> complex:
        """A place, from the middle of the outline and as if all were of one size."""
        off = (self.loop.place(at) - self.loop.middle) / (self.loop.size or 1)
        x, y = self.turned
        return x * off.real + y * off.imag


def match(
    one: Loop,
    other: Loop,
    turned: Turned = (1, 1j),
    pins: Mapping[str, Pair] | None = None,
    marks: tuple[Iterable[float], Iterable[float]] = ((), ()),
) -> list[Pair]:
    """Which places meet, in order round both. Every joint of either loop is in there,
    and so are the pins and the marks, which are other places that have to be."""

    def side(loop: Loop, marks: Iterable[float], turned: Turned) -> _Side:
        sharp = [joint.at for joint in loop.joints if joint.is_sharp]
        smooth = [joint.at for joint in loop.joints if not joint.is_sharp]
        extra = [it % 1 for it in marks]
        extra = [it for it in extra if all(_apart(it, at) > SAME for at in sharp)]
        smooth = [it for it in smooth if all(_apart(it, at) > SAME for at in extra)]
        return _Side(loop, sorted([*sharp, *extra]), smooth, turned)

    a, b = side(one, marks[0], turned), side(other, marks[1], (1, 1j))
    anchors = _in_order(pins or {})
    if a.sharp and b.sharp:
        anchors = _pair_up(a, b, a.sharp, b.sharp, anchors)
    elif not anchors and a.smooth and len(a.smooth) == len(b.smooth):
        anchors = _pair_up(a, b, a.smooth, b.smooth, [])
    if not anchors:
        anchors = [_turn(a, b)]
    pairs: list[Pair] = []
    for start, end in zip(anchors, [*anchors[1:], anchors[0]], strict=True):
        pairs += [start, *_between(a, b, start, end)]
    return pairs


def _in_order(pins: Mapping[str, Pair]) -> list[Pair]:
    """Pins may not cross, as the sides would then run through each other."""
    kept: list[Pair] = []
    for id, pair in pins.items():
        for side, word in enumerate(("start", "end")):
            if any(_apart(it[side], pair[side]) < SAME for it in kept):
                message = f"Two of these {word} at the same place. Take one out."
                raise NotMet(message, id)
        kept = sorted([*kept, pair])
        after = [*kept[1:], kept[0]]
        # All the way round, the other side starts over once.
        turns = sum(b[1] < a[1] for a, b in zip(kept, after, strict=True))
        if len(kept) > 1 and turns != 1:
            message = "This crosses another one, so the sides would run through each "
            raise NotMet(f"{message}other. Move it, or take one out.", id)
    return kept


def _onward(start: float, at: float) -> float:
    """How far it is from one place on to another, all the way round at most."""
    gap = (at - start) % 1
    return gap if SAME < gap < 1 - SAME else 0.0


def _pair_up(
    a: _Side, b: _Side, ours: list[float], theirs: list[float], pins: list[Pair]
) -> list[Pair]:
    """Match corners one to one, without crossing, so that they are the least apart. If
    one side has more, some of those are left over."""
    cost = np.array([[abs(a.seen(x) - b.seen(y)) ** 2 for y in theirs] for x in ours])
    if pins:
        found: list[Pair] = []
        for start, end in zip(pins, [*pins[1:], pins[0]], strict=True):
            rows, columns = (
                _inside(places, start[side], end[side])
                for side, places in enumerate((ours, theirs))
            )
            found.append(start)
            _, chosen = _in_line(cost, rows, columns)
            found += [(ours[i], theirs[j]) for i, j in chosen]
        return found
    flipped = len(ours) > len(theirs)
    if flipped:
        cost = cost.T
    few, many = cost.shape
    best: tuple[float, list[tuple[int, int]]] | None = None
    for first in range(many):
        columns = [(first + n) % many for n in range(1, many)]
        rest, chosen = _in_line(cost, [*range(1, few)], columns)
        total = float(cost[0, first]) + rest
        # A tie has to come out the same on every computer.
        if best is None or total < best[0] - 1e-6:
            best = total, [(0, first), *chosen]
    assert best
    pairs = [(j, i) if flipped else (i, j) for i, j in best[1]]
    return sorted((ours[i], theirs[j]) for i, j in pairs)


def _inside(places: list[float], start: float, end: float) -> list[int]:
    """The places between two others, going round, without those themselves."""
    room = _onward(start, end) or 1.0
    ahead = [(_onward(start, at), index) for index, at in enumerate(places)]
    return [index for far, index in sorted(ahead) if SAME < far < room - SAME]


def _in_line(
    cost: np.ndarray[tuple[int, int], np.dtype[np.float64]],
    rows: Sequence[int],
    columns: Sequence[int],
) -> tuple[float, list[tuple[int, int]]]:
    """Match all of the fewer ones with some of the others, in order, for the least."""
    if not rows or not columns:
        return 0.0, []
    if len(rows) > len(columns):
        total, chosen = _in_line(cost.T, columns, rows)
        return total, [(j, i) for i, j in chosen]
    part = cost[np.ix_(rows, columns)]
    few, many = part.shape
    # `least[i, j]` is for the first i of the few, with the first j of the many.
    least = np.full((few + 1, many + 1), np.inf)
    least[0] = 0
    for i in range(1, few + 1):
        with_this = least[i - 1, :-1] + part[i - 1]
        least[i, 1:] = np.minimum.accumulate(with_this)
    chosen: list[tuple[int, int]] = []
    j = many
    for i in range(few, 0, -1):
        while least[i, j - 1] <= least[i, j] + 1e-9:
            j -= 1
        chosen.append((rows[i - 1], columns[j - 1]))
        j -= 1
    return float(least[few, many]), chosen[::-1]


def _turn(a: _Side, b: _Side) -> Pair:
    """Turn one outline until all of it is nearest to the other. This gives where one
    place, a joint if there is any, ends up."""
    every = [*a.sharp, *a.smooth], [*b.sharp, *b.smooth]
    count = 360
    ours = np.array([a.seen(n / count) for n in range(count)])
    theirs = np.array([b.seen(n / count) for n in range(count)])
    alike = np.fft.ifft(np.fft.fft(theirs) * np.conj(np.fft.fft(ours))).real
    # A tie, as of two circles, has to come out the same on every computer.
    start = int(np.flatnonzero(alike > alike.max() - 1e-6)[0])

    def off(turn: float) -> float:
        there = np.array([b.seen(n / count + turn) for n in range(0, count, 4)])
        return float((np.abs(there - ours[::4]) ** 2).sum())

    low, high = (start - 1) / count, (start + 1) / count
    golden = (math.sqrt(5) - 1) / 2
    for _ in range(30):
        gap = (high - low) * golden
        if off(high - gap) < off(low + gap):
            high = low + gap
        else:
            low = high - gap
    turn = (low + high) / 2
    if off(start / count) <= off(turn) + 1e-9:
        turn = start / count  # Then it is most likely meant to be right there.
    # A joint that ends up all but on another one is meant to be there. Otherwise a
    # sliver would be left between them.
    near = min(
        ((_apart(x + turn, y), x, y) for x in every[0] for y in every[1]),
        default=(1.0, 0.0, 0.0),
    )
    if near[0] < NEAR:
        return near[1], near[2]
    if every[0]:
        return every[0][0], (every[0][0] + turn) % 1
    if every[1]:
        return (every[1][0] - turn) % 1, every[1][0]
    return 0.0, turn % 1


def _between(a: _Side, b: _Side, start: Pair, end: Pair) -> list[Pair]:
    """What else has to meet between two places that do."""
    rooms = [_onward(x, y) or 1.0 for x, y in zip(start, end, strict=True)]

    def inside(side: _Side, which: int) -> dict[float, float]:
        """How far each is, as a part of this stretch, and the place itself."""
        room = rooms[which]
        ahead = {_onward(start[which], at): at for at in (*side.sharp, *side.smooth)}
        return {
            far / room: ahead[far] for far in sorted(ahead) if SAME < far < room - SAME
        }

    def pair(x: float, y: float) -> Pair:
        """The joints exactly as they are, as they are looked up by that."""
        return (
            ours.get(x, (start[0] + x * rooms[0]) % 1),
            theirs.get(y, (start[1] + y * rooms[1]) % 1),
        )

    ours, theirs = inside(a, 0), inside(b, 1)
    if len(ours) == len(theirs):
        return [*zip(ours.values(), theirs.values(), strict=True)]
    # Each place goes on its own, unless one on the other side is all but there.
    met: list[Pair] = []
    left = [*theirs]
    for x in ours:
        near = min(left, key=lambda y: abs(x - y), default=None)
        if near is not None and abs(near - x) < ALIKE:
            left.remove(near)
            met.append((x, near))
        else:
            met.append((x, x))
    met = sorted([*met, *((y, y) for y in left)])
    if any(after[1] <= before[1] for before, after in pairwise(met)):
        met = [(x, x) for x in sorted({*ours, *theirs})]
    return [pair(*it) for it in met]


def is_free(one: Loop, other: Loop, pins: Mapping[str, Pair] | None) -> bool:
    """Whether nothing has to meet, as with two circles. `match` then gives a place that
    only says how they are turned."""
    return not (one.joints or other.joints or pins)


def carry(pairs: Sequence[Pair], at: float) -> float:
    """Where a place on the first loop is on the second one."""
    for start, end in zip(pairs, [*pairs[1:], pairs[0]], strict=True):
        rooms = [_onward(x, y) or 1.0 for x, y in zip(start, end, strict=True)]
        ahead = _onward(start[0], at)
        if ahead < rooms[0]:
            return (start[1] + ahead / rooms[0] * rooms[1]) % 1
    return pairs[0][1]
