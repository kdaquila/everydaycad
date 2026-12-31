"""Follows a movement of a sketch, however it curves.

Which things move is chosen in `motion`. Here they follow a pull, or sway, in steps that
are small enough that nothing jumps or turns over.
"""

import math
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING

import numpy as np
from numpy.typing import NDArray

from everydaycad.equations import Equations, Numbers, Places, solve_square
from everydaycad.relations import Place, Spot
from everydaycad.solver import MET

if TYPE_CHECKING:
    from everydaycad.motion import Motion

STILL = 1e-7  # anything that moves less than this, next to the rest, doesn't
REACH = 3e-3  # how little of a movement may be at the pulled place
LEAP = 10  # how much further than the held place anything may move in one pull
JUMP = 0.02  # or how far, next to the size of the sketch
SMALLEST = 0.01  # mm, how short a line or radius can be made
STEPS = 30  # for one pull
THERE = 1e-4  # mm, how near to the best place a pull stops
CRUMB = 0.01  # mm between the places it remembers, to go back the same way
CRAWL = 0.01  # how small a part of the way it still goes, near the end of a curve
TURN = 0.3  # how much a line may change in one step, next to its length
SWAY = 0.06  # how far things sway, next to the size of the sketch
FRAMES = 10  # on each side of a sway
TINY = 1e-12


@dataclass(frozen=True)
class _Pose:
    """One step of a pull."""

    at: Numbers
    fix: Numbers
    """The change that meets every equation again."""
    along: Numbers
    """The change that then brings the held place nearest to the target."""
    off: float
    """How far the held place is from the target, after `fix`."""
    is_met: bool


class Path:
    """Follows how some things can move, however that curves. The rest is held."""

    def __init__(
        self,
        motion: "Motion",
        moves: list[str],
        handle: Numbers | None = None,
        kept: Sequence[tuple[int, int]] = (),
        *,
        slide: Numbers | None = None,
    ) -> None:
        self._motion = motion
        self._moves = moves
        self._slides = slide
        moving = unknowns_of(motion, moves)
        self._all = motion.equations.only(motion.unknowns, moving).held(kept)
        # Moving something twice as heavy counts twice.
        used = np.bincount(self._all.unknown, minlength=len(moving) + 1)[:-1]
        self._scale: Numbers = 1 / np.sqrt(np.maximum(used, 1))
        # An equation that only repeats others would trip up the steps below. It keeps
        # holding by itself, and `_is_fine` makes sure.
        zero = np.zeros(len(moving))
        slopes = self._all.both(zero)[1] * self._scale
        self._few = self._all.pick(_independent(slopes))
        spread = self._all.spread(np.diag(self._scale))
        self.start = motion.coordinates
        # The held place is where it starts, plus this times the unknowns.
        if handle is None:
            handle = np.zeros((2, motion.layout.count))
        self._full_handle = handle
        self._handle: Numbers = handle @ spread
        self._held: Numbers = handle @ self._all.base
        self._spans = motion.spans.only(self._all.unknown < len(moving))
        self._trail = [zero]
        self._ahead: Numbers | None = None
        self._slow = 0.0
        """How slowly the held place starts off, going from there: this times how far
        it goes is at least the square of how far the rest has to go for that."""

    def place(self, coordinates: Numbers) -> Place:
        """Just what this moves."""
        points, radii = self._motion.layout.points, self._motion.layout.radii
        return Place(
            {
                id: spot(coordinates[points[id] : points[id] + 2])
                for id in self._moves
                if id in points
            },
            {id: float(coordinates[radii[id]]) for id in self._moves if id in radii},
        )

    # Pulling

    def pull(self, target: Numbers) -> Numbers:
        """Go as near to the target as possible, and give all coordinates there."""
        if self._slides is not None:
            way = target - self._full_handle @ self.start
            part = self._full_handle @ self._slides
            return self.start + self._slides @ (np.linalg.pinv(part) @ way)
        # Going back retraces the way here. That keeps an elbow bent the same way, even
        # after it was pulled straight.
        trail = self._trail
        far = [self._off(at, target) for at in trail[-2:]]
        while len(trail) > 1 and far[0] <= far[1] + CRUMB / 10:
            trail.pop()
            far = [self._off(at, target) for at in trail[-2:]]
        # A little ahead, if there is such a place, as a start can be too special.
        is_ahead = self._ahead is not None and len(trail) == 1
        first = self._ahead if self._ahead is not None and is_ahead else trail[-1]
        found = self._toward(first, target)
        if is_ahead and found is not None and self._off(found, target) >= far[-1]:
            found = None
        if found is not None:
            if len(trail) > 1 and self._off(trail[-1], self._at(found)) < CRUMB:
                trail.pop()
            trail.append(found)
        return self._all.coordinates(trail[-1])

    def _at(self, unknowns: Numbers) -> Numbers:
        """Where the held place is."""
        return self._held + self._handle @ (unknowns / self._scale)

    def _off(self, unknowns: Numbers, target: Numbers) -> float:
        return math.dist(self._at(unknowns), target)

    def _toward(self, start: Numbers, target: Numbers) -> Numbers | None:
        first, first_at = self._all.coordinates(start), self._at(start)
        jump = JUMP * self._motion.size
        # What only starts to move later starts slowly, next to all the rest.
        slow = math.sqrt(self._slow * math.dist(first_at, target))
        every, few = self._all, self._few
        now = self._look(start, target, few)
        care = 1.0
        for _ in range(STEPS):
            if now.is_met and np.linalg.norm(now.along) < THERE / 10:
                break
            step = (now.fix + care * now.along) * self._scale
            before = self._all.coordinates(now.at)
            change = self._all.coordinates(now.at + step) - before
            step *= min(1, TURN / max(self._spans.change(before, change), TINY))
            next = now.at + step
            after = self._all.coordinates(next)
            came = math.dist(self._at(next), first_at)
            past = every.past_ends(next)
            if past > MET / 10:
                # It gets to right before the end of the curve that it runs along. From
                # there on it is held at that end, which can come along with the pull.
                far = float(np.abs(step).max())
                care *= min(max(0.99 * (1 - past / max(far, TINY)), 0.1), 0.9)
                if care < CRAWL:
                    every = every.held_at_ends(next, MET / 10)
                    slopes = every.both(now.at)[1] * self._scale
                    few = every.pick(_independent(slopes))
                    now, care = self._look(now.at, target, few), 1.0
                continue
            most = max(LEAP * came, jump, slow)
            if np.abs(after - first).max() > most or not self._spans.are_fine(
                after, self.start, before
            ):
                found = None
            else:
                found = self._look(next, target, few)
            if found is None:
                care *= 0.3
                if care < 0.01:
                    break
                continue
            # The way along gets shorter as this nears the best place. How much shorter
            # says how sharply the path curves, and so how big the next step can be.
            taken = step / self._scale
            curve = float(taken @ (now.along - found.along)) / float(taken @ taken)
            best = min(1 / curve, 4) if curve > 0.25 else 4
            if found.off > now.off + THERE / 10:
                care = min(care * 0.5, best)
                if care < 0.01:
                    break
                continue
            gained, now, care = now.off - found.off, found, best
            if now.is_met and gained < THERE / 10:
                break
        settled = self._settle(now.at, few)
        if settled is None or self._off(settled, target) >= self._off(start, target):
            return None
        return settled

    def _look(self, unknowns: Numbers, target: Numbers, few: Equations) -> "_Pose":
        errors, slopes = few.both(unknowns)
        fix, free = self._solve(errors, slopes * self._scale, self._handle)
        want = target - self._at(unknowns) - self._handle @ fix
        # How far each way can bring the held place, and at what cost.
        power, sides = np.linalg.eigh(free @ free.T)
        can = power > REACH**2
        power, sides = power[can], sides[:, can]
        # Where one way costs far more than the other, as with an arm that is all but
        # straight, the easy way goes first.
        cost = power + 0.01 * (power.max(initial=0) - power)
        along = free.T @ (sides @ (sides.T @ want / cost))
        is_met = bool(np.abs(errors).max(initial=0) < MET / 10)
        return _Pose(unknowns, fix, along, float(np.hypot(*want)), is_met)

    def _solve(
        self, errors: Numbers, slopes: Numbers, along: Numbers
    ) -> tuple[Numbers, Numbers]:
        """The smallest change that fixes the errors, and the part of each row of
        `along` that no equation minds."""
        if not len(errors):
            return np.zeros(slopes.shape[1]), along
        square = slopes @ slopes.T
        square.flat[:: len(square) + 1] += 1e-13 * max(1, square.max())
        right = np.column_stack([errors, slopes @ along.T])
        found = slopes.T @ solve_square(square, right)
        return -found[:, 0], along - found[:, 1:].T

    def _settle(self, unknowns: Numbers, few: Equations) -> Numbers | None:
        """Meet these equations exactly, or None if that isn't possible nearby."""
        nothing = np.zeros((0, len(unknowns)))
        before = self._all.coordinates(unknowns)
        for _ in range(8):
            errors, slopes = few.both(unknowns)
            if np.abs(errors).max(initial=0) < MET / 10:
                break
            fix, _ = self._solve(errors, slopes * self._scale, nothing)
            unknowns = unknowns + fix * self._scale
        fine = np.abs(self._all.errors(unknowns)).max(initial=0) < MET
        after = self._all.coordinates(unknowns)
        fine = fine and self._spans.are_fine(after, self.start, before)
        return unknowns if fine else None

    # Swaying

    def look_ahead(self, way: Numbers, *, go: bool = False) -> None:
        """Start from a special place, such as where two movements cross. An equation
        that only repeats others there does count a little further this way. With `go`,
        pulls start from there too."""
        now = self._changes(way) * self._step(way)
        nothing = np.zeros((0, len(now)))
        for _ in range(8):
            errors, slopes = self._all.both(now)
            if np.abs(errors).max(initial=0) < MET / 10:
                break
            now = (
                now
                + self._solve(errors, slopes * self._scale, nothing)[0] * self._scale
            )
        else:
            return
        if not self._spans.are_fine(self._all.coordinates(now), self.start, self.start):
            return
        self._few = self._all.pick(_independent(self._all.both(now)[1] * self._scale))
        if go:
            self._ahead = now
            far = np.abs(self._all.coordinates(now) - self.start).max()
            came = math.dist(self._at(now), self._at(self._trail[0]))
            self._slow = 2 * float(far) ** 2 / max(came, TINY)

    def _changes(self, way: Numbers) -> Numbers:
        """A way as a change of the unknowns that move here."""
        change = np.zeros(self._all.count + 1)
        change[self._all.unknown] = way
        return change[:-1]

    def _step(self, way: Numbers) -> float:
        """How much of this way is one frame."""
        most = max(
            float(np.linalg.norm(way[self._motion.items[id]])) for id in self._moves
        )
        change = self._spans.change(self.start, way) or TINY
        return min(SWAY * self._motion.size / most, 0.4 / change) / FRAMES

    def follow(self, way: Numbers) -> list[Numbers]:
        """Move this way in small steps, for as long as nothing is in the way."""
        length = self._step(way)
        direction = self._changes(way) / self._scale
        full = float(np.linalg.norm(direction))
        now = self._trail[0]
        frames: list[Numbers] = []
        for _ in range(FRAMES):
            errors, slopes = self._few.both(now)
            _, free = self._solve(errors, slopes * self._scale, direction[None])
            left = float(np.linalg.norm(free))
            if left < 0.1 * full:
                break  # It can't go on the way it was going.
            direction = free[0] * (full / left)
            settled = self._settle(now + direction * self._scale * length, self._few)
            if settled is None:
                break
            now = settled
            frames.append(self._all.coordinates(now))
        return frames


class Spans:
    """Lines, arcs and radii, which mustn't turn round or shrink to nothing."""

    def __init__(self, spans: Iterable[tuple[int, int]], radii: list[int]) -> None:
        pairs = np.array(list(spans), dtype=np.intp).reshape(-1, 2)
        self._pairs = pairs
        self._a = pairs[:, :1] + [0, 1]
        self._b = pairs[:, 1:] + [0, 1]
        self._radii = np.array(radii, dtype=np.intp)

    def only(self, moving: NDArray[np.bool_]) -> "Spans":
        """Just those where any of these coordinates matter."""
        ends = moving[self._a].any(axis=1) | moving[self._b].any(axis=1)
        some = self._pairs[ends].tolist()
        return Spans(some, [at for at in self._radii.tolist() if moving[at]])

    def _lengths(self, coordinates: Numbers) -> Numbers:
        along = coordinates[self._b] - coordinates[self._a]
        return np.concatenate([np.hypot(*along.T), coordinates[self._radii]])

    def change(self, coordinates: Numbers, change: Numbers) -> float:
        """The biggest change to any of them, next to its length."""
        lengths = self._lengths(coordinates)
        changes = np.abs(self._lengths(change))
        real = lengths > SMALLEST / 10
        return float((changes[real] / lengths[real]).max(initial=0))

    def are_fine(self, coordinates: Numbers, start: Numbers, before: Numbers) -> bool:
        """Whether nothing got too short since the start, or turned over since `before`,
        which is one small step ago."""
        least = np.minimum(self._lengths(start) * 0.999, SMALLEST)
        if not (self._lengths(coordinates) >= least).all():
            return False
        now = coordinates[self._b] - coordinates[self._a]
        then = before[self._b] - before[self._a]
        real = np.hypot(*then.T) > SMALLEST / 10
        return bool(((now * then).sum(axis=1)[real] > 0).all())


def unknowns_of(motion: "Motion", moves: Iterable[str]) -> Places:
    """What can change when just these move. Both x and y of each, as one of them may
    only start to later on. But not what is shared with something that is held."""
    can = np.zeros(motion.layout.count, dtype=np.bool_)
    can[[n for id in moves for n in motion.items[id]]] = True
    unknown = motion.equations.unknown
    return np.setdiff1d(unknown[can], unknown[~can])


def null(matrix: Numbers) -> Numbers:
    """Every direction that the matrix turns into nothing, as columns."""
    if not matrix.shape[0]:
        return np.eye(matrix.shape[1])
    # A tall matrix has all of its directions in the short form, which is far quicker.
    wide = matrix.shape[0] < matrix.shape[1]
    _, sizes, ways = np.linalg.svd(matrix, full_matrices=wide)
    rank = int((sizes > STILL * max(1.0, float(sizes.max(initial=0)))).sum())
    return ways[rank:].T


def _independent(slopes: Numbers) -> Places:
    """Which equations are enough, because the others only repeat them."""
    keep = np.ones(slopes.shape[0], dtype=np.bool_)
    repeats = null(slopes.T)  # Each column is a mix of equations that says nothing.
    while repeats.shape[1]:
        row, column = np.unravel_index(np.abs(repeats).argmax(), repeats.shape)
        keep[row] = False
        pivot = repeats[:, column] / repeats[row, column]
        repeats = np.delete(repeats - np.outer(pivot, repeats[row]), column, axis=1)
    return np.flatnonzero(keep)


def spot(pair: Numbers) -> Spot:
    return float(pair[0]), float(pair[1])
