"""Moves what is still loose in a sketch: dragging, and swaying each freedom in turn.

`Motion` starts from a solved sketch and never changes it. At every step all of its
constraints hold, and nothing turns over: a line can't be pulled through its own ends.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

from everydaycad.equations import (
    Layout,
    Numbers,
    Places,
    make,
    one_thread,
)
from everydaycad.format import check
from everydaycad.format_types import (
    Arc,
    Circle,
    EcadDocument,
    EcadFile,
    Shape,
    Sketch,
    Variable,
)
from everydaycad.formulas import Formulas
from everydaycad.paths import REACH, STILL, THERE, TINY, Path, Spans, null, spot
from everydaycad.relations import (
    ORIGIN,
    Place,
    SketchError,
    Spot,
    centers,
    relations,
    segments,
)
from everydaycad.solver import solve

FITS = math.cos(math.radians(45)) - 1e-6  # how well a freedom has to follow a pull


@dataclass(frozen=True)
class Sway:
    """One freedom, played from one end to the other."""

    frames: list[Place]
    """Where everything that moves is. The rest isn't mentioned."""
    rest: int
    """Which frame is the sketch as it was."""


@dataclass(frozen=True)
class _Freedom:
    moves: list[str]
    way: Numbers


@dataclass(frozen=True)
class _Island:
    """Things that hang together, and have nothing to do with the rest."""

    unknowns: list[int]
    ways: Numbers
    """Every way they can move. Each column is one, as a change of coordinates."""


def look_at(sketch: Sketch, variables: Sequence[Variable]) -> "Motion":
    """What can move in a sketch that may have mistakes in it. Raises `SketchError`."""
    numbers = [n for point in sketch.points for n in point.at]
    numbers += [shape.radius for shape in sketch.shapes if isinstance(shape, Circle)]
    if not all(map(math.isfinite, numbers)):
        raise SketchError("Every place and radius has to be an ordinary number.")
    # Where the sketch lies makes no difference here.
    alone = sketch.model_copy(update={"on": "XY", "part": None})
    home = EcadDocument(id="home", name="Home", parts=[], steps=[alone], joints=[])
    file = EcadFile(version=1, variables=list(variables), documents=[home])
    wrong = [str(p) for p in check(file) if p.where.startswith("documents/")]
    if wrong:
        where = f"documents/home/steps/{sketch.id}/"
        raise SketchError("\n".join(wrong).replace(where, ""))
    return Motion(sketch, Formulas(variables))


class Motion:
    """What can still move in a sketch."""

    @one_thread
    def __init__(self, sketch: Sketch, formulas: Formulas) -> None:
        self.start = solve(sketch, formulas)
        self._shapes = {shape.id: shape for shape in sketch.shapes}
        self._lines = segments(sketch)
        rules = [rule for _, rule in relations(sketch, formulas, self.start)]
        self.layout = layout = Layout(self.start, centers(sketch))
        self.equations, _ = make(rules, layout, self.start)
        self.unknowns = np.zeros(self.equations.count)
        self.coordinates = self.equations.coordinates(self.unknowns)
        self.items = {id: at for id, at in layout.items.items() if id != ORIGIN}
        """The coordinates of every point, circle and arc."""
        self._firsts = [at[0] for at in layout.items.values()]
        # Where each coordinate is: at its point, or at the center of its circle.
        self._spots = np.full((layout.count, 2), layout.zero)
        for id, at in layout.items.items():
            center = layout.points[layout.centers.get(id, id)]
            self._spots[at] = center, center + 1
        self.spans = Spans(self._find_spans(), list(layout.radii.values()))
        self.slopes = self.equations.both(self.unknowns)[1]
        self.islands = self._find_islands()
        self._freedoms: list[_Freedom] | None = None

    @property
    def size(self) -> float:
        """How big the sketch is, from corner to corner."""
        points = np.array(list(self.start.points.values()))
        across = float(np.hypot(*(points.max(axis=0) - points.min(axis=0))))
        return max(across, *self.start.radii.values(), 1)

    def _find_spans(self) -> list[tuple[int, int]]:
        """Whatever must not shrink to nothing or turn round: lines, and arcs."""
        at = self.layout.points
        spans = [(at[a], at[b]) for a, b in self._lines.values()]
        for arc in self._shapes.values():
            if isinstance(arc, Arc):
                spans += [(at[arc.center], at[arc.start]), (at[arc.start], at[arc.end])]
        return spans

    def _find_islands(self) -> list[_Island]:
        equations = self.equations
        slopes = self.slopes
        parent = list(range(equations.count + 1))

        def root(n: int) -> int:
            while parent[n] != n:
                parent[n] = parent[parent[n]]
                n = parent[n]
            return n

        first: dict[int, int] = {}
        for rows in equations.rows:
            used = equations.unknown[rows.at].tolist()
            for row, unknowns in zip(rows.row.tolist(), used, strict=True):
                moving = [n for n in unknowns if n < equations.count]
                for n in moving:
                    parent[root(n)] = root(moving[0])
                if moving:
                    first[row] = moving[0]
        members: dict[int, tuple[list[int], list[int]]] = {}
        for n in range(equations.count):
            members.setdefault(root(n), ([], []))[0].append(n)
        for row, n in first.items():
            members[root(n)][1].append(row)

        islands: list[_Island] = []
        for unknowns, rows in members.values():
            free = null(slopes[np.ix_(rows, unknowns)])
            if free.shape[1]:
                ways = np.zeros((equations.count, free.shape[1]))
                ways[unknowns] = free
                ways = np.linalg.qr(equations.spread(ways))[0]
                islands.append(_Island(unknowns, ways))
        return islands

    # What is loose

    @property
    def freedoms(self) -> int:
        return sum(island.ways.shape[1] for island in self.islands)

    @property
    def loose(self) -> list[str]:
        """The points and shapes that can still move or change."""
        moving = {ORIGIN: False} | dict.fromkeys(self.items, False)
        for island in self.islands:
            for id in self.moved(island.ways):
                moving[id] = True
        return [id for id in self.items if id in self.layout.points and moving[id]] + [
            id
            for id, shape in self._shapes.items()
            if moving.get(id) or any(moving[point] for point in _points(shape))
        ]

    def moved(self, ways: Numbers) -> list[str]:
        """The points, circles and arcs that any of these ways moves."""
        size = np.abs(ways).max(axis=1, initial=0)
        most = np.maximum.reduceat(size[: self.layout.zero], self._firsts)
        moving = zip(self.layout.items, most > STILL, strict=True)
        return [id for id, moves in moving if moves and id != ORIGIN]

    def members(self, islands: Sequence[_Island]) -> list[str]:
        """Everything in some islands, even what doesn't seem to move yet."""
        unknowns = {n for island in islands for n in island.unknowns}
        unknown = self.equations.unknown.tolist()
        return [
            id
            for id, at in self.items.items()
            if any(unknown[n] in unknowns for n in at)
        ]

    # Rattle

    @one_thread
    def list_freedoms(self) -> list[list[str]]:
        """What each remaining freedom moves. Together they make up every movement."""
        return [freedom.moves for freedom in self._each_freedom()]

    @one_thread
    def sway(self, number: int) -> Sway:
        """Play one of the freedoms in `list_freedoms`, by its place in that list."""
        way = self._each_freedom()[number].way
        path = Path(self, self.moved(way[:, None]))
        there, back = path.follow(way), path.follow(-way)
        frames = [path.place(at) for at in [*back[::-1], path.start, *there]]
        return Sway(frames, len(back))

    def _each_freedom(self) -> list[_Freedom]:
        if self._freedoms is None:
            self._freedoms = [
                freedom for island in self.islands for freedom in self._split(island)
            ]
        return self._freedoms

    def _split(self, island: _Island) -> list[_Freedom]:
        """Freedoms that each move as few things as possible, close to each other."""
        found: list[_Freedom] = []
        for id in self.moved(island.ways):
            handle = np.zeros((len(self.items[id]), self.layout.count))
            handle[range(len(self.items[id])), self.items[id]] = 1
            ways = self._narrow(_Hold(self, [island], handle, id, None))
            for way in (ways @ np.linalg.pinv(handle @ ways, rcond=1e-3)).T:
                if (length := float(np.linalg.norm(way))) > STILL:
                    found.append(_Freedom(self.moved(way[:, None]), way / length))
        found.sort(key=lambda freedom: len(freedom.moves))

        chosen: list[_Freedom] = []
        count = island.ways.shape[1]
        covered = np.zeros((count, 0))
        for freedom in found:
            if len(chosen) == count:
                break
            part = island.ways.T @ freedom.way
            new = part - covered @ (covered.T @ part)
            if (length := float(np.linalg.norm(new))) > 0.05:
                covered = np.column_stack([covered, new / length])
                chosen.append(freedom)
        for way in (island.ways @ null(covered.T)).T:  # Whatever those left out.
            chosen.append(_Freedom(self.moved(way[:, None]), way))
        return chosen

    # Choosing what a pull moves

    def _narrow(self, hold: "_Hold") -> Numbers:
        """Hold still as much as possible, the farthest first, as long as the held place
        can still move, and can still follow the pull if there is one."""
        # Only what is nearest may move at first, then twice as much, and so on. That is
        # far quicker than starting from everything.
        many = 8
        while True:
            ways = hold.nearest(many)
            if ways.shape[1] and hold.fits(ways) >= hold.enough:
                break
            if many >= len(hold.order):
                return ways
            many *= 2
        middles = np.array([self._middle(id) for id in self.items])
        away = np.hypot(*(middles - self._middle(hold.near)).T).tolist()
        items = dict(zip(self.items, away, strict=True))
        groups = [sorted(self.moved(ways), key=lambda id: -items[id])]
        while groups:
            group = groups.pop()
            held = still(ways, [at for id in group for at in self.items[id]])
            if held.shape[1] and hold.fits(held) >= hold.enough:
                ways = held
            elif len(group) > 1:
                half = len(group) // 2
                groups += [group[half:], group[:half]]
        return ways

    def _middle(self, id: str) -> Spot:
        return self.start.points[self.layout.centers.get(id, id)]

    def away(self, near: str) -> Numbers:
        """How far each coordinate's point, or center, is from this one."""
        spots = self.coordinates[self._spots]
        return np.hypot(*(spots - self._middle(near)).T)

    def touching(self, handle: Numbers) -> list[_Island]:
        """The islands that the held place depends on."""
        return [
            island
            for island in self.islands
            if np.abs(handle @ island.ways).max() > STILL
        ]

    def choose(
        self, handle: Numbers, item: str, pull: Numbers
    ) -> tuple[Numbers, list[tuple[int, int]], bool]:
        """The freedom that best fits a pull, the coordinates it keeps as far apart as
        they are, and whether it simply slides everything along."""
        touched = self.touching(handle)
        near = self._lines[item][0] if item in self._lines else item
        whole = hold = _Hold(self, touched, handle, near, pull)
        # A line moves as a whole if it can. A circle or arc changes size, unless it is
        # pulled along its edge.
        kept: list[tuple[int, int]] = []
        if item in self._lines:
            a, b = (self.layout.points[point] for point in self._lines[item])
            kept = [(a, b), (a + 1, b + 1)]
            hold = whole.but(kept)
        elif item in self.layout.centers:
            center = self.layout.points[self.layout.centers[item]]
            hold = whole.but([(self.layout.zero, at) for at in (center, center + 1)])
        if hold.best < whole.enough:
            hold = whole
            kept.clear()

        best = self._narrow(hold)
        # Holding something else first can leave a freedom that fits better.
        others = self.moved(best)[:8] if hold.fits(best) < 0.98 else list[str]()
        for id in others:
            other_hold = hold.but([(self.layout.zero, at) for at in self.items[id]])
            if other_hold.best < FITS:
                continue
            other = self._narrow(other_hold)
            better = hold.fits(other) - hold.fits(best)
            easier = effort(handle @ other, pull) < 0.99 * effort(handle @ best, pull)
            if better > 0.02 or (better > -0.02 and easier):
                best = other

        slide = self._slide(touched)
        is_resized = hold is not whole and not kept
        if (
            not is_resized
            and slide.shape[1]
            and hold.fits(slide) >= hold.fits(best) - 0.02
            and effort(handle @ slide, pull) <= effort(handle @ best, pull) * 1.001
        ):
            return slide, [], True
        return best, kept, False

    def _slide(self, islands: Sequence[_Island]) -> Numbers:
        """Moving everything that hangs together along x, along y, or both."""
        ways = np.concatenate([island.ways for island in islands], axis=1)
        points = [id for id in self.moved(ways) if id in self.layout.points]
        slides = np.zeros((self.layout.count, 2))
        for axis in (0, 1):
            slides[[self.layout.points[id] + axis for id in points], axis] = 1
        slides /= math.sqrt(len(points) or 1)
        off = np.abs(slides - ways @ (ways.T @ slides)).max(axis=0)
        # A line with one end that stays behind doesn't slide.
        rigid = [self.spans.change(self.coordinates, way) < STILL for way in slides.T]
        return slides[:, (off < STILL) & rigid]

    # Dragging

    def grab(self, item: str, at: Spot | None = None) -> "Drag":
        """Take hold of a point, line, circle or arc, at the place on it nearest to
        `at`. A line without a place is held in its middle."""
        if at is not None and not all(map(math.isfinite, at)):
            raise SketchError("That isn't a place in the sketch.")
        return Drag(self, item, self._handle(item, at))

    def _handle(self, item: str, at: Spot | None) -> Numbers:
        """How the held place depends on the coordinates."""
        handle = np.zeros((2, self.layout.count))
        if item in self.layout.points:
            first = self.layout.points[item]
            handle[[0, 1], [first, first + 1]] = 1
        elif item in self._lines:
            a, b = (self.layout.points[point] for point in self._lines[item])
            start, end = self.coordinates[[a, a + 1]], self.coordinates[[b, b + 1]]
            t, along = 0.5, end - start
            if at is not None and (square := float(along @ along)):
                t = min(max(float((np.array(at) - start) @ along) / square, 0), 1)
            handle[[0, 1], [a, a + 1]] = 1 - t
            handle[[0, 1], [b, b + 1]] = t
        elif item in self.layout.centers:
            x, y = self.start.points[self.layout.centers[item]]
            angle = math.atan2(at[1] - y, at[0] - x) if at else 0.0
            center = self.layout.points[self.layout.centers[item]]
            handle[[0, 1], [center, center + 1]] = 1
            handle[:, self.layout.radii[item]] = math.cos(angle), math.sin(angle)
        elif item in self._shapes:
            kind = self._shapes[item].kind
            raise SketchError(f"A {kind} can't be dragged. Drag one of its points.")
        else:
            raise SketchError(f'There is no "{item}" in this sketch.')
        return handle


class _Hold:
    """What may move while something is held and pulled."""

    def __init__(
        self,
        motion: Motion,
        islands: Sequence[_Island],
        handle: Numbers,
        near: str,
        pull: Numbers | None,
        tied: Sequence[tuple[int, int]] = (),
    ) -> None:
        self._motion = motion
        self._islands = islands
        self._handle = handle
        self._pull = pull
        self._tied = list(tied)
        self.near = near
        equations = motion.equations
        away = np.full(equations.count + 1, np.inf)
        np.minimum.at(away, equations.unknown, motion.away(near))
        unknowns = np.array([n for i in islands for n in i.unknowns], dtype=np.intp)
        self.order: Places = unknowns[np.argsort(away[unknowns], kind="stable")]

        # The tied coordinates may only move together, which takes more equations.
        self._ties = np.zeros((len(self._tied), motion.layout.count))
        for n, (a, b) in enumerate(self._tied):
            self._ties[n, b] += 1
            self._ties[n, a] -= 1
        parts = [(handle @ i.ways, self._ties @ i.ways) for i in islands]
        ways, ties = (np.concatenate(part, axis=1) for part in zip(*parts, strict=True))
        self.best = fit(ways @ null(ties), pull)
        """How well anything at all can follow the pull."""
        self.enough = min(FITS, self.best) - 1e-6

    def but(self, tied: Sequence[tuple[int, int]]) -> "_Hold":
        """The same, with these pairs of coordinates tied too. Tying one to the layout's
        zero holds it still."""
        tied = [*self._tied, *tied]
        return _Hold(
            self._motion, self._islands, self._handle, self.near, self._pull, tied
        )

    def fits(self, ways: Numbers) -> float:
        return fit(self._handle @ ways, self._pull)

    def nearest(self, many: int) -> Numbers:
        """Every way to move just the unknowns that are nearest."""
        equations = self._motion.equations
        chosen = self.order[:many]
        spread = np.zeros((equations.count, len(chosen)))
        spread[chosen, range(len(chosen))] = 1
        spread = equations.spread(spread)
        slopes = np.concatenate([self._motion.slopes[:, chosen], self._ties @ spread])
        used = np.abs(slopes).max(axis=1, initial=0) > 0
        return np.linalg.qr(spread @ null(slopes[used]))[0]


class Drag:
    """One drag, from taking hold of something until letting go."""

    def __init__(self, motion: Motion, item: str, handle: Numbers) -> None:
        self._motion = motion
        self._item = item
        self._handle = handle
        self._path: Path | None = None
        self.at = spot(handle @ motion.coordinates)
        """Where the held place is now."""
        self.place = motion.start
        """Where everything is now."""

    @property
    def can_move(self) -> bool:
        islands = self._motion.islands
        return any(fit(self._handle @ island.ways, None) > 0 for island in islands)

    @one_thread
    def pull(self, to: Spot) -> Place:
        """Bring the held place as near to `to` as it can go. The first pull decides
        which freedom it follows. Gives back what that freedom moves, and where to."""
        if not all(map(math.isfinite, to)):
            raise SketchError("A pull needs a place to go to.")
        target = np.array(to)
        way = target - self._handle @ self._motion.coordinates
        if self._path is None:
            length = float(np.hypot(*way))
            if not self.can_move or length < THERE:
                return Place({}, {})
            self._path = self._choose(way / length, target)
        coordinates = self._path.pull(target)
        self.at = spot(self._handle @ coordinates)
        self.place = self._motion.layout.place(coordinates)
        return self._path.place(coordinates)

    def _choose(self, pull: Numbers, target: Numbers) -> "Path":
        motion = self._motion
        ways, kept, slides = motion.choose(self._handle, self._item, pull)
        if slides:
            return Path(motion, motion.moved(ways), self._handle, slide=ways)
        path = Path(motion, motion.moved(ways), self._handle, kept)
        # In rare poses, such as a crank at its highest, the thing that has to move
        # along doesn't show yet. Then nothing is held but what must be.
        before = self._handle @ motion.coordinates
        # Not all the way, because short of that is enough to know.
        near = before + (target - before) * min(1, 1 / np.hypot(*(target - before)))
        moved = self._handle @ path.pull(near) - before
        if np.hypot(*moved) < 0.05 * fit(self._handle @ ways, pull) * np.hypot(
            *(near - before)
        ):
            touched = motion.touching(self._handle)
            wider = Path(motion, motion.members(touched), self._handle)
            if np.hypot(*(self._handle @ wider.pull(near) - before)) > np.hypot(*moved):
                return wider
        return path


def still(ways: Numbers, coordinates: Sequence[int]) -> Numbers:
    """Only those ways that leave these coordinates where they are."""
    part = ways[list(coordinates)]
    return ways if np.abs(part).max(initial=0) < STILL / 100 else ways @ null(part)


def fit(part: Numbers, pull: Numbers | None) -> float:
    """How well the held place can follow a pull, from 0 to 1. Without a pull, 1 if it
    can move at all."""
    if not part.shape[1]:
        return 0.0
    sides, sizes, _ = np.linalg.svd(part, full_matrices=False)
    sides = sides[:, sizes > REACH]
    if pull is None:
        return float(sides.shape[1] > 0)
    return float(np.linalg.norm(sides.T @ pull))


def effort(part: Numbers, pull: Numbers) -> float:
    """How much moves in all, to get the held place 1 mm along the pull."""
    needed = np.linalg.pinv(part, rcond=REACH) @ pull
    return float(needed @ needed) / max(float(pull @ part @ needed), TINY) ** 2


def _points(shape: Shape) -> list[str]:
    match shape:
        case Arc():
            return [shape.start, shape.end, shape.center]
        case Circle():
            return [shape.center]
        case _:
            return [shape.start, shape.end]
