"""A sketch's relations as equations, and how each changes when something moves.

Everything in a sketch is one row of numbers, the coordinates: x and y of each point,
the radius of each circle and arc, and a 0. Whatever a relation ties directly, such as
the heights of a level line's ends, shares one unknown. The rest are equations, each
worked out as how far off it is, in mm.
"""

import math
import threading
from collections.abc import Callable, Iterator, Sequence
from contextlib import ContextDecorator
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Literal

import numpy as np
from numpy.typing import NDArray
from threadpoolctl import ThreadpoolController

from everydaycad.relations import (
    Apart,
    Beside,
    CirclesTouch,
    CurveTouches,
    Gap,
    Held,
    LineTouches,
    Middle,
    Mirrored,
    OnCircle,
    OnCurve,
    Place,
    Radius,
    Relation,
    RunsOn,
    SameLength,
    SameRadius,
    Segment,
    Spot,
    Turned,
    is_fixed,
)

if TYPE_CHECKING:
    from everydaycad.tracks import Sum

type Numbers = NDArray[np.float64]
type Places = NDArray[np.intp]

type Kind = Literal[
    "gap", "apart", "beside", "aimed", "turned", "same", "middle", "mirrored"
]

TINY = 1e-12  # mm, to never divide by zero


# These matrices are small. Splitting one over threads gains nothing, and on a busy
# computer the threads wait for each other: 400 ms instead of 1 ms.
class _OneThread(ContextDecorator):
    """The setting is for the whole program. So the first one in changes it, and the
    last one out puts it back."""

    def __init__(self) -> None:
        self._maths = ThreadpoolController()
        self._lock = threading.Lock()
        self._inside = 0

    def __enter__(self) -> None:
        with self._lock:
            if not self._inside:
                self._limit = self._maths.limit(limits=1, user_api="blas")
            self._inside += 1

    def __exit__(self, *_: object) -> None:
        with self._lock:
            self._inside -= 1
            if not self._inside:
                self._limit.restore_original_limits()


_ONE_THREAD = _OneThread()


def one_thread[**P, T](work: Callable[P, T]) -> Callable[P, T]:
    """Keeps the maths inside a function on one thread."""
    return _ONE_THREAD(work)


def solve_square(square: Numbers, right: Numbers) -> Numbers:
    """Solve it, or come as near as possible if rounding left no exact answer."""
    try:
        return np.linalg.solve(square, right)
    except np.linalg.LinAlgError:
        return np.linalg.lstsq(square, right)[0]


@dataclass(frozen=True)
class Rows:
    """Equations of one kind. Each column of `at` is a coordinate they use."""

    kind: Kind
    row: Places
    at: Places
    size: Numbers
    more: Numbers

    def only(self, keep: NDArray[np.bool_], number: Places) -> "Rows":
        chosen = keep[self.row]
        return Rows(
            self.kind,
            number[self.row[chosen]],
            self.at[chosen],
            self.size[chosen],
            self.more[chosen],
        )

    def work_out(self, coordinates: Numbers) -> tuple[Numbers, Numbers]:
        return _work_out(self, coordinates)


@dataclass(frozen=True)
class Bends:
    """Equations about curves. Each comes from a sum, which can give two of them."""

    row: Places
    at: Places
    """As in `Rows`. A short row is filled up with the 0."""
    sums: tuple["Sum", ...]
    is_second: NDArray[np.bool_]
    """Whether it is the one about what is past an end."""
    ends: tuple[int | None, ...]
    """The end of the curve that it is held at, if it is."""

    def only(self, keep: NDArray[np.bool_], number: Places) -> "Bends":
        chosen = keep[self.row]
        which = np.flatnonzero(chosen).tolist()
        return Bends(
            number[self.row[chosen]],
            self.at[chosen],
            tuple(self.sums[n] for n in which),
            self.is_second[chosen],
            tuple(self.ends[n] for n in which),
        )

    def past(self, coordinates: Numbers) -> Numbers:
        """How far past an end each is, in mm, or 0."""
        off = np.abs(self.work_out(coordinates)[0])
        held = np.array([end is not None for end in self.ends], dtype=np.bool_)
        return np.where(self.is_second & ~held, off, 0)

    def held_at_ends(self, coordinates: Numbers, least: float) -> "Bends":
        """The same, with what is past an end by more than this held at that end."""
        over = np.flatnonzero(self.past(coordinates) > least).tolist()
        stop = {
            id(self.sums[n]): self.sums[n].nearest_end(coordinates[self.sums[n].at])
            for n in over
        }
        ends = tuple(
            stop.get(id(sum), end)
            for sum, end in zip(self.sums, self.ends, strict=True)
        )
        return replace(self, ends=ends)

    def work_out(self, coordinates: Numbers) -> tuple[Numbers, Numbers]:
        errors, slopes = np.zeros(len(self.row)), np.zeros(self.at.shape)
        done: dict[int, list[tuple[float, Numbers]]] = {}
        for n, (sum, second, end) in enumerate(
            zip(self.sums, self.is_second.tolist(), self.ends, strict=True)
        ):
            if id(sum) not in done:
                done[id(sum)] = sum.work_out(coordinates[sum.at], end)
            errors[n], slopes[n, : len(sum.at)] = done[id(sum)][int(second)]
        return errors, slopes


class Layout:
    """Which coordinate belongs to what."""

    def __init__(self, place: Place, centers: dict[str, str]) -> None:
        self.centers = centers
        self.points = {id: 2 * n for n, id in enumerate(place.points)}
        first = 2 * len(self.points)
        self.radii = {id: first + n for n, id in enumerate(place.radii)}
        self.items = {id: [at, at + 1] for id, at in self.points.items()}
        self.items |= {id: [at] for id, at in self.radii.items()}
        self.rhos = place.rhos
        self.zero = first + len(self.radii)
        self.turn = self.zero + 1
        """How far curves are turned, in radians. Only `body.py` turns any."""
        self.count = self.turn + 1

    def coordinates(self, place: Place) -> Numbers:
        numbers = np.zeros(self.count)
        for id, at in self.points.items():
            numbers[at : at + 2] = place.points[id]
        for id, at in self.radii.items():
            numbers[at] = place.radii[id]
        return numbers

    def place(self, coordinates: Numbers) -> Place:
        return Place(
            {
                id: (float(coordinates[at]), float(coordinates[at + 1]))
                for id, at in self.points.items()
            },
            {id: float(coordinates[at]) for id, at in self.radii.items()},
            self.rhos,
        )


@dataclass(frozen=True)
class Equations:
    base: Numbers
    """Every coordinate is its base, plus its unknown if it has one."""
    unknown: Places
    """Which unknown each coordinate uses, or `count` if it is fixed."""
    count: int
    rows: tuple[Rows | Bends, ...]
    height: int
    """How many equations there are."""

    def coordinates(self, unknowns: Numbers) -> Numbers:
        return self.base + np.append(unknowns, 0.0)[self.unknown]

    def spread(self, change: Numbers) -> Numbers:
        """How the coordinates change with the unknowns. Takes several at once."""
        padded = np.concatenate([change, np.zeros((1, *change.shape[1:]))])
        return padded[self.unknown]

    def errors(self, unknowns: Numbers) -> Numbers:
        coordinates = self.coordinates(unknowns)
        errors = np.zeros(self.height)
        for rows in self.rows:
            errors[rows.row] = rows.work_out(coordinates)[0]
        return errors

    def past_ends(self, unknowns: Numbers) -> float:
        """How far anything is past an end of the curve that it is on, in mm."""
        coordinates = self.coordinates(unknowns)
        return max(
            (
                float(rows.past(coordinates).max(initial=0))
                for rows in self.rows
                if isinstance(rows, Bends)
            ),
            default=0,
        )

    def held_at_ends(self, unknowns: Numbers, least: float) -> "Equations":
        """The same, with whatever is past the end of a curve there held at that end."""
        coordinates = self.coordinates(unknowns)
        rows = tuple(
            it.held_at_ends(coordinates, least) if isinstance(it, Bends) else it
            for it in self.rows
        )
        return replace(self, rows=rows)

    def both(self, unknowns: Numbers) -> tuple[Numbers, Numbers]:
        """The errors, and how each changes with each unknown."""
        coordinates = self.coordinates(unknowns)
        errors = np.zeros(self.height)
        wide = self.count + 1  # The last column is for what is fixed.
        cells: list[Places] = []
        values: list[Numbers] = []
        for rows in self.rows:
            errors[rows.row], slopes = rows.work_out(coordinates)
            cells.append((rows.row[:, None] * wide + self.unknown[rows.at]).ravel())
            values.append(slopes.ravel())
        if not cells:
            return errors, np.zeros((self.height, self.count))
        total = np.bincount(
            np.concatenate(cells), np.concatenate(values), self.height * wide
        )
        return errors, total.reshape(self.height, wide)[:, :-1]

    def about(self, moving: Places) -> NDArray[np.bool_]:
        """Which equations have any of these unknowns in them."""
        number = np.zeros(self.count + 1, dtype=np.bool_)
        number[moving] = True
        used = number[self.unknown]
        about = np.zeros(self.height, dtype=np.bool_)
        for rows in self.rows:
            about[rows.row] |= used[rows.at].any(axis=1)
        return about

    def only(self, unknowns: Numbers, moving: Places) -> "Equations":
        """The same with just some unknowns, and the others fixed where they are.

        The unknowns that stay start from 0 again. Equations about nothing that moves
        are left out.
        """
        number = np.full(self.count + 1, len(moving))
        number[moving] = np.arange(len(moving))
        unknown = number[self.unknown]
        keep = self.about(moving)
        renumbered = np.cumsum(keep) - 1
        kept = [rows.only(keep, renumbered) for rows in self.rows]
        return Equations(
            self.coordinates(unknowns),
            unknown,
            len(moving),
            tuple(rows for rows in kept if len(rows.row)),
            int(keep.sum()),
        )

    def held(self, pairs: Sequence[tuple[int, int]]) -> "Equations":
        """The same, with these coordinates as far apart as they are at the start."""
        if not pairs:
            return self
        at = np.array(pairs, dtype=np.intp)
        apart = self.base[at[:, 1]] - self.base[at[:, 0]]
        row = self.height + np.arange(len(pairs))
        more = Rows("gap", row, at, apart, np.zeros((len(pairs), 2)))
        rows = (*self.rows, more)
        height = self.height + len(pairs)
        return Equations(self.base, self.unknown, self.count, rows, height)

    def pick(self, chosen: Places) -> "Equations":
        """The same with just some equations, in this order."""
        keep = np.zeros(self.height, dtype=np.bool_)
        keep[chosen] = True
        number = np.zeros(self.height, dtype=np.intp)
        number[chosen] = np.arange(len(chosen))
        kept = [rows.only(keep, number) for rows in self.rows]
        some = tuple(rows for rows in kept if len(rows.row))
        return Equations(self.base, self.unknown, self.count, some, len(chosen))


# How far off each kind of equation is, and its slopes: one row per equation, and one
# column per coordinate in `at`.


def _work_out(rows: Rows, coordinates: Numbers) -> tuple[Numbers, Numbers]:
    q = coordinates[rows.at].T
    size, more = rows.size, rows.more
    match rows.kind:
        case "gap":  # a, b
            ones = np.ones_like(size)
            return q[1] - q[0] - size, np.stack([-ones, ones], axis=1)
        case "apart":  # ax ay bx by, and two radii that count `more` times
            length, ex, ey = _direction(q[2] - q[0], q[3] - q[1])
            error = length - more[:, 0] * q[4] - more[:, 1] * q[5] - size
            slopes = [-ex, -ey, ex, ey, -more[:, 0], -more[:, 1]]
            return error, np.stack(slopes, axis=1)
        case "beside":  # px py ax ay bx by, and a radius that counts `more` times
            length, ex, ey = _direction(q[4] - q[2], q[5] - q[3])
            wx, wy = q[0] - q[2], q[1] - q[3]
            error = ex * wy - ey * wx - more[:, 0] * q[6] - size
            t = (ex * wx + ey * wy) / length
            slopes = [-ey, ex, (1 - t) * ey, (t - 1) * ex, t * ey, -t * ex, -more[:, 0]]
            return error, np.stack(slopes, axis=1)
        case "aimed" | "turned":  # two lines, how far to turn, and a size to make it mm
            la, ax, ay = _direction(q[2] - q[0], q[3] - q[1])
            lb, bx, by = _direction(q[6] - q[4], q[7] - q[5])
            across, along = ax * by - ay * bx, ax * bx + ay * by
            weight, cos, sin = more[:, 0], np.cos(size), np.sin(size)
            ahead, aside = along * cos + across * sin, across * cos - along * sin
            if rows.kind == "aimed":  # The angle itself, as only that tells them apart.
                slope, error = weight, weight * np.arctan2(aside, ahead)
            else:
                slope, error = weight * ahead, weight * aside
            a, b = slope / la, slope / lb
            slopes = [-a * ay, a * ax, a * ay, -a * ax, b * by, -b * bx, -b * by]
            return error, np.stack([*slopes, b * bx], axis=1)
        case "same":  # two lines
            la, ax, ay = _direction(q[2] - q[0], q[3] - q[1])
            lb, bx, by = _direction(q[6] - q[4], q[7] - q[5])
            return la - lb, np.stack([-ax, -ay, ax, ay, bx, by, -bx, -by], axis=1)
        case "middle":  # p, a and b, along x or along y
            ones = np.ones_like(size)
            error = q[0] - (q[1] + q[2]) / 2
            return error, np.stack([ones, -ones / 2, -ones / 2], axis=1)
        case "mirrored":  # px py qx qy ax ay bx by
            length, ex, ey = _direction(q[6] - q[4], q[7] - q[5])
            # First (`more` is 1): halfway between them is on the line.
            wx, wy = (q[0] + q[2]) / 2 - q[4], (q[1] + q[3]) / 2 - q[5]
            t = (ex * wx + ey * wy) / length
            across = [-ey / 2, ex / 2, -ey / 2, ex / 2]
            across += [(1 - t) * ey, (t - 1) * ex, t * ey, -t * ex]
            # Second (0): the way from one to the other is square to it.
            vx, vy = q[2] - q[0], q[3] - q[1]
            turn = (ex * vy - ey * vx) / length
            along = [-ex, -ey, ex, ey, turn * ey, -turn * ex, -turn * ey, turn * ex]
            first = more[:, 0] == 1
            error = np.where(first, ex * wy - ey * wx, ex * vx + ey * vy)
            pairs = zip(across, along, strict=True)
            return error, np.stack([np.where(first, a, b) for a, b in pairs], axis=1)


def _direction(dx: Numbers, dy: Numbers) -> tuple[Numbers, Numbers, Numbers]:
    length = np.maximum(np.hypot(dx, dy), TINY)
    return length, dx / length, dy / length


# Making them


def make(
    relations: Sequence[Relation],
    layout: Layout,
    place: Place,
    *,
    share: bool = True,
    turning: frozenset[str] = frozenset(),
) -> tuple[Equations, list[int]]:
    """The equations, and which relation each one comes from.

    With `share`, direct ties become shared unknowns, which leaves far fewer equations.
    Drawings always do.
    The unknowns start from 0, at the coordinates in `place` or right beside them.
    The handles of the curves in `turning` turn by one more unknown.
    """
    maker = _Maker(layout, layout.coordinates(place), turning)
    for number, relation in enumerate(relations):
        maker.add(number, relation, share)
    return maker.finish()


class _Maker:
    def __init__(self, layout: Layout, start: Numbers, turning: frozenset[str]) -> None:
        self._layout = layout
        self._start = start
        self._parent = list(range(layout.count))
        self._offset = [0.0] * layout.count
        """How much more each coordinate is than its parent."""
        self._found: dict[Kind, list[tuple[int, list[int], float, Spot]]] = {}
        self._bends: list[tuple[int, Sum, bool]] = []
        self._turning = turning
        self._from: list[int] = []
        if not turning:
            self._tie(layout.zero, layout.turn, 0)
        for id, coordinates in layout.items.items():
            if is_fixed(id):
                for at in coordinates:
                    self._tie(layout.zero, at, float(start[at]))

    def add(self, number: int, relation: Relation, share: bool) -> None:
        zero, radii = self._layout.zero, self._layout.radii

        def note(
            kind: Kind, at: list[int], size: float = 0, more: Spot = (0, 0)
        ) -> None:
            rows = self._found.setdefault(kind, [])
            rows.append((len(self._from), at, size, more))
            self._from.append(number)

        def tie(a: int, b: int, size: float) -> None:
            if share:
                self._tie(a, b, size)
            else:
                note("gap", [a, b], size)

        match relation:
            case Held(points, circles):  # One piece, also when nothing else shares.
                first, *others = points
                for axis in (0, 1):
                    at = self._xy(first)[axis]
                    for id in others:
                        size = points[id][axis] - points[first][axis]
                        self._tie(at, self._xy(id)[axis], size)
                for id, radius in circles.items():
                    self._tie(zero, radii[id], radius)
            case Gap(axis, a, b, size):
                tie(self._xy(a)[axis], self._xy(b)[axis], size)
            case Radius(circle, size):
                tie(zero, radii[circle], size)
            case SameRadius(a, b):
                tie(radii[a], radii[b], 0)
            case Apart(a, b, size):
                note("apart", [*self._xy(a, b), zero, zero], size)
            case OnCircle(point, circle):
                center = self._center(circle)
                note(
                    "apart", [*center, *self._xy(point), radii[circle], zero], 0, (1, 0)
                )
            case CirclesTouch(a, b, signs):
                ends = [*self._center(a), *self._center(b)]
                note("apart", [*ends, radii[a], radii[b]], 0, signs)
            case Beside(point, line, size):
                note("beside", [*self._xy(point, *line), zero], size)
            case LineTouches(circle, line, side):
                at = [*self._center(circle), *self._xy(*line), radii[circle]]
                note("beside", at, 0, (side, 0))
            case Turned(a, b, angle, either_way):
                weight = max(min(self._length(a), self._length(b)), 1e-3)
                note(
                    "turned" if either_way else "aimed",
                    self._xy(*a, *b),
                    angle,
                    (weight, 0),
                )
            case SameLength(a, b):
                note("same", self._xy(*a, *b))
            case Middle(point, line):
                xs_and_ys = np.reshape(self._xy(point, *line), (3, 2)).T
                for at in xs_and_ys.tolist():
                    note("middle", at)
            case Mirrored(a, b, line):
                note("mirrored", self._xy(a, b, *line), 0, (1, 0))
                note("mirrored", self._xy(a, b, *line), 0, (0, 0))
            case OnCurve() | CurveTouches() | RunsOn():
                self._bend(number, relation)

    def _bend(self, number: int, rule: OnCurve | CurveTouches | RunsOn) -> None:
        from everydaycad.tracks import Sum, sizes_of  # which needs `flat.py`

        layout = self._layout
        points = layout.points
        at = {id: complex(*self._start[n : n + 2].tolist()) for id, n in points.items()}
        weight = max(min(sizes_of(rule, at)), 1e-3)
        sum = Sum(rule, layout, self._turning, weight)
        for second in range(sum.count):
            self._bends.append((len(self._from), sum, bool(second)))
            self._from.append(number)

    def _xy(self, *points: str) -> list[int]:
        at = (self._layout.points[point] for point in points)
        return [n for first in at for n in (first, first + 1)]

    def _center(self, circle: str) -> list[int]:
        return self._xy(self._layout.centers[circle])

    def _length(self, line: Segment) -> float:
        ax, ay, bx, by = self._start[self._xy(*line)].tolist()
        return math.hypot(bx - ax, by - ay)

    def _root(self, at: int) -> tuple[int, float]:
        offset = 0.0
        while self._parent[at] != at:
            offset += self._offset[at]
            at = self._parent[at]
        return at, offset

    def _tie(self, a: int, b: int, size: float) -> None:
        """Make coordinate b exactly this much more than a."""
        (root_a, more_a), (root_b, more_b) = self._root(a), self._root(b)
        if root_a == root_b:
            return  # They are tied already, and `place` meets both ways.
        if root_b == self._root(self._layout.zero)[0]:
            root_a, root_b, more_a, more_b = root_b, root_a, more_b, more_a
            size = -size
        self._parent[root_b] = root_a
        self._offset[root_b] = more_a + size - more_b

    def finish(self) -> tuple[Equations, list[int]]:
        count = self._layout.count
        roots = [self._root(at) for at in range(count)]
        zero, zero_offset = roots[self._layout.zero]
        free = sorted({root for root, _ in roots} - {zero})
        number = {root: n for n, root in enumerate(free)} | {zero: len(free)}
        base = np.array(
            [
                offset + (-zero_offset if root == zero else self._start[root])
                for root, offset in roots
            ]
        )
        unknown = np.array([number[root] for root, _ in roots], dtype=np.intp)
        rows = tuple(
            Rows(
                kind,
                np.array([row for row, *_ in found], dtype=np.intp),
                np.array([at for _, at, _, _ in found], dtype=np.intp),
                np.array([size for *_, size, _ in found], dtype=np.float64),
                np.array([more for *_, more in found], dtype=np.float64),
            )
            for kind, found in self._found.items()
        )
        every = (*rows, *self._finish_bends())
        whole = Equations(base, unknown, len(free), every, len(self._from))
        return whole, self._from

    def _finish_bends(self) -> Iterator[Bends]:
        if not self._bends:
            return
        wide = max(len(sum.at) for _, sum, _ in self._bends)
        zero = self._layout.zero
        yield Bends(
            np.array([row for row, *_ in self._bends], dtype=np.intp),
            np.array(
                [
                    [*sum.at, *[zero] * (wide - len(sum.at))]
                    for _, sum, _ in self._bends
                ],
                dtype=np.intp,
            ),
            tuple(sum for _, sum, _ in self._bends),
            np.array([second for *_, second in self._bends], dtype=np.bool_),
            (None,) * len(self._bends),
        )
