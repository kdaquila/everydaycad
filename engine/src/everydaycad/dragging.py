"""Dragging a part that joints hold. Only numbers, no CAD libraries.

Something about the part is wanted: a spot on it under the mouse, or its middle further
along. Each step goes there through what the joints leave free, as little as it can,
and then puts the parts exactly together again. A step that doesn't bring it closer
isn't taken, so a part that can't get there stays at the nearest place, without a
tremble.

Two things need more than that:

- **A fold.** Where a linkage lies flat, two ways to go on can meet. Only the one that
  it came by is left open there.
- **A dead point.** With a crank and its rod in one line, pulling the piston turns the
  crank neither way. It goes on the way that it was turning.

Where a joint is at its limit, the step goes along that instead of into it. Each step
looks anew at which stops the pull presses against, so the next one can leave them.
"""

import math
import time
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

import numpy as np

from everydaycad.equations import one_thread
from everydaycad.joints import (
    FITS,
    LOOSE,
    REACH,
    TOGETHER,
    TURN,
    Array,
    Mechanism,
    Pose,
    Stops,
    Value,
    cross,
    least_square,
    matrix,
    multiply,
    quaternions,
)
from everydaycad.placing import Placing

FOLD = 1e-3
"""An equation this close to following from the others may leave two ways to go on."""
WEAK = 0.02
"""How far something goes, in mm, for each mm that the parts move, if that hardly helps.
Then it is at a dead point."""
DEAD = 1e-4
"""The same, for being exactly there, or as near to the goal as it gets."""
SAME_WAY = 0.7
"""How alike the ways to go are before and after a step, if it stays on one side."""
BENDS = 0.01
"""How far off, compared to the size of the parts, for the pull to stiffen them."""
STEPS = 12  # in one pull, at most. The next pull does what is left.
NEAR = 1e-3  # mm. A step smaller than this isn't worth taking under the mouse.
EXACT = 1e-9  # mm. The same for an amount that someone typed.
STIFF = 1e6  # damping at which nothing moves any more


class Goal(Protocol):
    """What is wanted of the part that is held."""

    nearly: float
    """The smallest step worth taking, in mm."""
    reach: float
    """How far from the middle of the part it is, in mm."""

    def left(self, at: Array, turn: Array) -> Array:
        """What is still missing, in mm, with the part's middle and its turn."""
        ...

    def ways(self, at: Array, turn: Array, size: float) -> Array:
        """How that shrinks as the part moves: a row each, with 3 numbers for moving it
        and 3 for turning it, as a distance `size` away."""
        ...

    def force(self, left: Array, turn: Array) -> tuple[Array, Array]:
        """The same pull as an arrow in the document, and from where it pulls, as seen
        from the middle."""
        ...


class Spot:
    """A spot on the part, brought to a point, or to a line such as the mouse's."""

    nearly = NEAR

    def __init__(self, arm: Array) -> None:
        """`arm` goes from the middle to the spot, on the part as it was drawn."""
        self._arm = arm
        self.reach = float(np.linalg.norm(arm))
        self._to = np.zeros(3)
        self._view = np.eye(3)

    def towards(self, to: Array, way: Array | None = None) -> None:
        """With a `way`, it doesn't count how far along that it is."""
        self._to = to
        self._view = np.eye(3)
        if way is not None:
            way = way / np.linalg.norm(way)
            side = np.eye(3)[int(np.argmin(np.abs(way)))]
            x = cross(way, side)
            x /= np.linalg.norm(x)
            self._view = np.array([x, cross(way, x)])

    def left(self, at: Array, turn: Array) -> Array:
        return self._view @ (self._to - at - matrix(turn) @ self._arm)

    def ways(self, at: Array, turn: Array, size: float) -> Array:
        arm = matrix(turn) @ self._arm
        turned = cross(np.broadcast_to(arm, self._view.shape), self._view) / size
        return np.concatenate([self._view, turned], axis=1)

    def force(self, left: Array, turn: Array) -> tuple[Array, Array]:
        return left @ self._view, matrix(turn) @ self._arm


class Shift:
    """The part moved along some of the axes, and turned around one, counted from where
    it was. What isn't asked for goes wherever the joints take it."""

    nearly = EXACT

    def __init__(self, start: Placing, about: Array, middle: Array) -> None:
        """`about` is the spot that counts as the middle, on the part as drawn, and
        `middle` where the solver has it."""
        self._from = np.array(start.moved) + matrix(np.array(start.turn)) @ about
        self._turn = np.array(start.turn)
        self._by: list[tuple[int, float]] = []
        self._angle: tuple[Array, float] | None = None
        self._arm = about - middle
        # A turn of 1 radian counts as this many mm.
        self.reach = max(REACH, float(np.linalg.norm(self._arm)))

    def by(
        self,
        along: Sequence[float | None],
        around: Array | None = None,
        angle: float = 0,
    ) -> None:
        """`along` is in mm for x, y and z, and None for what may go anywhere. The angle
        is in radians."""
        self._by = [(axis, by) for axis, by in enumerate(along) if by is not None]
        self._angle = None
        if around is not None:
            self._angle = around / np.linalg.norm(around), angle

    def left(self, at: Array, turn: Array) -> Array:
        now = at + matrix(turn) @ self._arm - self._from
        missing = [by - now[axis] for axis, by in self._by]
        if self._angle:
            way, angle = self._angle
            whole = multiply(turn, self._turn * [1, -1, -1, -1])
            turned = 2 * np.arctan2(whole[1:] @ way, whole[0])
            # The short way there. A drag goes in small steps, so it can go round.
            off = (angle - turned + np.pi) % (2 * np.pi) - np.pi
            missing.append(self.reach * off)
        return np.array(missing)

    def ways(self, at: Array, turn: Array, size: float) -> Array:
        arm = matrix(turn) @ self._arm
        rows: list[Array] = []
        for axis, _ in self._by:
            along = np.eye(3)[axis]
            rows.append(np.concatenate([along, cross(arm, along) / size]))
        if self._angle:
            rows.append(
                np.concatenate([np.zeros(3), self._angle[0] * self.reach / size])
            )
        return np.array(rows).reshape(-1, 6)

    def force(self, left: Array, turn: Array) -> tuple[Array, Array]:
        pull = np.zeros(3)
        for (axis, _), by in zip(self._by, left, strict=False):
            pull[axis] = by
        return pull, matrix(turn) @ self._arm


@dataclass(frozen=True)
class Trail:
    """How a drag was going when it ended, for one that goes on from there."""

    pose: Pose
    open: Array | None
    going: Array | None


class Drag:
    """Brings a part towards a goal, and what is joined to it along."""

    @one_thread
    def __init__(
        self,
        mechanism: Mechanism,
        pose: Pose,
        part: int,
        goal: Goal,
        trail: Trail | None = None,
    ) -> None:
        mechanism = mechanism.sized(goal.reach)
        self.mechanism, self.pose, self.part, self.goal = mechanism, pose, part, goal
        own = np.flatnonzero(mechanism.moving == part)
        assert len(own), "This part stays."
        self._own = slice(6 * int(own[0]), 6 * int(own[0]) + 6)
        self._damping = 1e-6
        # Only what is in a loop can fold.
        loops = mechanism.in_loops()
        self._loops = mechanism.only(loops) if loops else None
        inside = {
            part
            for it in loops
            for part in (mechanism.links[it].a, mechanism.links[it].b)
        }
        self._inside = np.repeat([it in inside for it in mechanism.moving], 6)
        self._open: Array | None = None
        """The ways that the loops can go, as columns."""
        self._shut: Array | None = None
        """Those that lead to the other side of a fold that it is in."""
        self._going: Array | None = None
        """The last step, as a direction."""
        self._freedoms = 0
        self._screws = mechanism.screws(part)
        self._slid = {
            it: mechanism.value(pose, it, "distance") for it, _, _ in self._screws
        }
        """Where each screw would be if only pulling had moved it."""
        self._begin(trail)

    def _begin(self, trail: Trail | None) -> None:
        if trail and trail.pose.at.shape == self.pose.at.shape:
            moved = np.abs(self.mechanism.between(trail.pose, self.pose))
            if moved.max(initial=0) < 1e-6:
                self._open, self._going = trail.open, trail.going
        if not self._loops:
            return
        here = self._free(self.pose)
        near = [
            (pose, self._free(pose))
            for pose in self._loops.nearby(self.pose, self._whole(here))
        ]
        self._freedoms = min(it.shape[1] for it in (here, *(it for _, it in near)))
        if here.shape[1] == self._freedoms:
            self._open = here
            return
        if self._open is None or self._open.shape[1] != self._freedoms:
            # It starts in a fold, and nothing says which way it came. So it takes the
            # way that moves the least.
            ways = [it for it in near if it[1].shape[1] == self._freedoms]
            self._open = min(ways, key=lambda it: self._effort(it[0]))[1]
        u = np.linalg.svd(here.T @ self._open)[0]
        self._open, self._shut = (
            here @ u[:, : self._freedoms],
            here @ u[:, self._freedoms :],
        )

    def _effort(self, there: Pose) -> float:
        """How much moves, for what the loops move of the part that is held, or else for
        the part of them that moves most."""
        by = self.mechanism.between(self.pose, there).reshape(-1, 6)
        long = np.linalg.norm(by, axis=1)
        own = np.linalg.norm(by.ravel()[self._own])
        return float(long.sum() / max(own if own > 1e-9 else long.max(), 1e-12))

    def _free(self, pose: Pose) -> Array:
        """The ways that the loops can go, as columns."""
        assert self._loops
        rows = self._loops.rows(pose)[:, self._inside]
        _, s, vt = np.linalg.svd(rows, full_matrices=True)
        return vt[int((s > FOLD).sum()) :].T

    def _whole(self, inside: Array) -> Array:
        """The same for all parts, with 0 for those outside the loops."""
        whole = np.zeros((len(self._inside), inside.shape[1]))
        whole[self._inside] = inside
        return whole

    @property
    def trail(self) -> Trail:
        return Trail(self.pose, self._open, self._going)

    def left(self, pose: Pose | None = None) -> float:
        """How far off the goal it is, in mm."""
        pose = pose or self.pose
        return float(np.linalg.norm(self._left(pose)))

    def _left(self, pose: Pose) -> Array:
        return self.goal.left(pose.at[self.part], pose.turn[self.part])

    @one_thread
    def pull(self, budget: float = float("inf")) -> bool:
        """Go towards the goal, for about `budget` seconds. Whether it is there, or as
        near as it gets."""
        until = time.perf_counter() + budget
        for _ in range(STEPS):
            if not self._step() and not self._screw():
                return True
            if time.perf_counter() > until:
                break
        return False

    def _screw(self) -> bool:
        """Whether whole turns bring a screw closer. The spot that is held has to go
        round first, so from step to step it would never get further along.

        How far someone screwed it by going round doesn't count as being off, or it
        would jump back after each turn."""
        for number, sign, pitch in self._screws:
            left = self._left(self.pose)
            at, turn = self.pose.at[self.part], self.pose.turn[self.part]
            axis = self.mechanism.axis(self.pose, number) * sign
            size = self.mechanism.size_of(self.part)
            along = self.goal.ways(at, turn, size)[:, :3] @ axis
            if along @ along < 1e-3:  # It is seen from the end.
                continue
            slid = self.mechanism.value(self.pose, number, "distance")
            by_hand = sign * (slid - self._slid.setdefault(number, slid))
            off = float(left @ along / (along @ along)) + by_hand
            turns = sign * round(off / pitch)
            now = self.mechanism.value(self.pose, number, "angle")
            for _ in range(2):
                if not turns:
                    break
                goal: dict[Value, float] = {"angle": now + turns * math.tau}
                there, share = self.mechanism.reach(
                    self.pose, number, goal, {"angle": now}
                )
                if share == 1:
                    if (
                        self.left(there)
                        > float(np.linalg.norm(left)) - self.goal.nearly
                    ):
                        break
                    self.pose = there
                    self._slid[number] += sign * turns * pitch
                    return True
                turns = math.trunc(turns * share)  # As far as something stops it.
        return False

    def _step(self, against: Sequence[int] | None = None) -> bool:
        """Whether that brought it closer. `against` are the stops that it goes along,
        if that is known already."""
        left = self._left(self.pose)
        far = float(np.linalg.norm(left))
        if far < self.goal.nearly:
            return False
        rows = self.mechanism.rows(self.pose)
        if self._shut is not None and self._shut.shape[1]:
            assert self._open is not None
            # The joints can still point a bit to the wrong side, if it isn't quite in
            # the fold. So there only what was open counts.
            both = self._whole(np.concatenate([self._open, self._shut], axis=1))
            rows = rows - (rows @ both) @ both.T
            rows = np.concatenate([rows, self._whole(self._shut).T])
        ways = self.goal.ways(
            self.pose.at[self.part],
            self.pose.turn[self.part],
            self.mechanism.size_of(self.part),
        )
        stops = self.mechanism.stops(self.pose)
        if against is None:
            wanted = np.zeros(rows.shape[1])
            wanted[self._own] = left @ ways
            against = stops.against(rows, wanted)
        if against:
            rows = np.concatenate([rows, stops.rows[list(against)]])
        # What is left of the pull after taking off what the joints hold.
        square = least_square(rows)
        square[np.diag_indices(len(rows))] += LOOSE**2
        held = np.linalg.solve(square, rows[:, self._own] @ ways.T)
        pull = -held.T @ rows
        pull[:, self._own] += ways
        helps = float(np.linalg.norm(left @ pull)) / far
        stiff: Array | None = None
        if helps < WEAK or far > BENDS * self.mechanism.size:
            stiff = self._stiffness(left, held @ left, against)
        if helps < DEAD:
            return stiff is not None and self._over(stiff, far, stops)

        grip = pull @ pull.T
        size = max(float(np.trace(grip)), 1e-18)
        bends = None if stiff is None else np.linalg.eigh(stiff)
        while self._damping < STIFF:
            if bends is None:
                give = self._damping * size * np.eye(len(grip))
                step = np.linalg.solve(grip + give, left) @ pull
            else:
                give = self._damping * size
                step = self._stiff_step(rows, ways, left, bends, give)
            if more := stops.ahead(step, against):
                return self._step([*against, *more])
            if helps < WEAK and stiff is not None and self._going is not None:
                # Only when it would turn back, and going on is just as good.
                turns_back = float(step @ self._going) < 0
                if turns_back and self._over(stiff, far, stops):
                    return True
            step *= self.mechanism.share_of(step)
            if np.linalg.norm(step) < self.goal.nearly:
                break
            if self._take(step, far, stops, against):
                self._damping = max(self._damping / 10, 1e-6)
                return True
            self._damping = max(self._damping * 10, 1e-2)
        self._damping = 1e-6
        return False

    def _stiffness(self, left: Array, tension: Array, against: Sequence[int]) -> Array:
        """How much each part resists turning because of what pulls on it, as a taut
        rope does: 3 x 3 for each. Below 0 it gives way instead, as a rod
        that is pushed.

        Without this, a part that is pulled further than it can go swings from side to
        side past the nearest place, and only gets there slowly."""
        mechanism = self.mechanism
        turn = self.pose.turn[self.part]
        parts, forces, arms = mechanism.pulls(self.pose, tension, against)
        force, arm = self.goal.force(left, turn)
        parts = np.append(parts, self.part)
        forces, arms = np.vstack([forces, force]), np.vstack([arms, arm])
        both = np.einsum("ni,nj->nij", forces, arms)
        each = (forces * arms).sum(1)[:, None, None] * np.eye(3)
        each -= (both + both.transpose(0, 2, 1)) / 2
        whole = np.zeros((mechanism.count, 3, 3))
        np.add.at(whole, parts, each)
        return whole[mechanism.moving] / mechanism.turn_sizes[:, None, None] ** 2

    def _stiff_step(
        self,
        rows: Array,
        ways: Array,
        left: Array,
        stiff: tuple[Array, Array],
        give: float,
    ) -> Array:
        """The step that shortens what is left the most, with parts that resist it."""
        resists, along = np.maximum(stiff[0], 0), stiff[1]
        most = float(resists.max()) + give
        give = max(give, 1e-3 * most)
        # Counting a turn for more or less turns this into the same question as without.
        weight = np.sqrt(most / (resists + give))
        turns = along * weight[:, None, :]
        count = len(rows)
        wanted = np.zeros((count + len(ways), rows.shape[1]))
        wanted[:count] = rows
        wanted[count:, self._own] = ways
        by_part = wanted.reshape(len(wanted), -1, 6)
        by_part[:, :, :3] *= np.sqrt(most / give)
        by_part[:, :, 3:] = np.einsum("rpi,pij->rpj", by_part[:, :, 3:], turns)
        square = least_square(wanted)
        square[np.diag_indices(count)] += LOOSE**2
        own = np.arange(count, len(wanted))
        square[own, own] += most
        right = np.concatenate([np.zeros(count), left])
        step = (np.linalg.solve(square, right) @ wanted).reshape(-1, 6)
        step[:, :3] *= np.sqrt(most / give)
        step[:, 3:] = np.einsum("pj,pij->pi", step[:, 3:], turns)
        return step.ravel()

    def _over(self, stiff: Array, far: float, stops: Stops) -> bool:
        """At a dead point, go on the way it was going. Whether that helped."""
        ways: list[Array] = []
        if self._going is not None:
            ways.append(self._going)
        elif self._open is not None:
            # It starts in one, so either way will do.
            for way in self._whole(self._open).T:
                ways += [way, -way]
        for way in ways:
            turned = way.reshape(-1, 6)[:, 3:]
            if np.einsum("pi,pij,pj->", turned, stiff, turned) >= 0:
                continue  # This is as near as it gets.
            most = (np.abs(turned).max(axis=1) / self.mechanism.turn_sizes).max()
            step = way * (TURN / 4 / max(most, 1e-12))
            if stops.ahead(step, ()):
                continue
            # Not further than what is wanted, or it would swing past that.
            shares = (1.0, 0.25, 0.05)
            if any(self._take(share * step, far, stops) for share in shares):
                return True
        return False

    def _take(
        self, step: Array, far: float, stops: Stops, against: Sequence[int] = ()
    ) -> bool:
        """Take a step if it brings it closer, and the joints hardly bend it. It ends at
        the first stop on its way."""
        share, hit = stops.reach(step)
        step = share * step
        guess = self.mechanism.moved(self.pose, step)
        there = self.mechanism.within(guess, self.pose, touching=[*against, *hit])
        if there is None or self.left(there) >= far:
            return False
        bent = np.linalg.norm(self.mechanism.between(guess, there))
        if bent > 0.3 * np.linalg.norm(step):
            return False
        if self._loops:
            free = self._free(there)
            if self._open is None or not self._freedoms:
                return False
            same = free.T @ self._open
            u, s, _ = np.linalg.svd(same)
            if free.shape[1] < self._freedoms or s[-1] < SAME_WAY:
                return False  # That would be the other way out of a fold.
            self._open = free @ u[:, : self._freedoms]
            self._shut = free @ u[:, self._freedoms :]
        going = self.mechanism.between(self.pose, there)
        self._going = going / max(float(np.linalg.norm(going)), 1e-12)
        self.pose = there
        return True


class Carry:
    """Moves a part that is grounded, while other parts stay as well. What is in between
    follows bit by bit, and stops it where that can't go on."""

    def __init__(self, mechanism: Mechanism, pose: Pose, part: int) -> None:
        self.mechanism, self.pose, self.part = mechanism, pose, part
        # Sizes that fit have to go on fitting.
        fits = mechanism.gap(pose) <= TOGETHER
        self._widest = 10 * TOGETHER if fits else FITS
        self._goal: Placing | None = None
        self._share = 1.0
        """How much of the way to that goal it tries next."""

    @one_thread
    def to(self, goal: Placing, budget: float = float("inf")) -> bool:
        """Whether it is there, or as near as it gets."""
        middle = self.mechanism.middle(self.part)
        turn = np.array(goal.turn)
        at = np.array(goal.moved) + matrix(turn) @ middle
        if goal != self._goal:
            self._goal, self._share = goal, 1.0
        until = time.perf_counter() + budget
        while self._share > 1e-3:
            guess, is_all = self._towards(at, turn, self._share)
            there = self.mechanism.within(guess, self.pose)
            if there is not None and self.mechanism.gap(there) <= self._widest:
                self.pose = there
                if is_all:
                    return True
                self._share = min(1.0, 2 * self._share)
            else:
                self._share /= 2
            if time.perf_counter() > until:
                return False
        return True

    def _towards(self, at: Array, turn: Array, share: float) -> tuple[Pose, bool]:
        now = self.pose
        by = at - now.at[self.part]
        turned = multiply(turn, now.turn[self.part] * [1, -1, -1, -1])
        turned = -turned if turned[0] < 0 else turned
        long = float(np.linalg.norm(turned[1:]))
        angle = 2 * np.arctan2(long, turned[0])
        most = max(float(np.linalg.norm(by)) / self.mechanism.size, float(angle))
        share *= min(1.0, TURN / max(most, 1e-12))
        places, turns = now.at.copy(), now.turn.copy()
        if share >= 1:
            places[self.part], turns[self.part] = at, turn
        else:
            around = turned[1:] / max(long, 1e-12)
            places[self.part] += share * by
            part_turn = multiply(quaternions(share * angle * around), turns[self.part])
            turns[self.part] = part_turn / np.linalg.norm(part_turn)
        return Pose(places, turns, now.angles), share >= 1

    def off(self, goal: Placing) -> float:
        """How far it still is, in mm."""
        turn = np.array(goal.turn)
        at = np.array(goal.moved) + matrix(turn) @ self.mechanism.middle(self.part)
        lined = min(1.0, abs(float(turn @ self.pose.turn[self.part])))
        turned = 2 * float(np.arccos(lined)) if lined < 1 - 1e-14 else 0.0
        return max(
            float(np.linalg.norm(at - self.pose.at[self.part])),
            self.mechanism.size * turned,
        )
