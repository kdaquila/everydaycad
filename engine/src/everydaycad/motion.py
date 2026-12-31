"""Moves what is still loose in a sketch: dragging, and swaying each freedom in turn.

`Motion` starts from a solved sketch and never changes it. At every step all of its
constraints hold, and nothing turns over: a line can't be pulled through its own ends.
"""

import heapq
import math
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import Literal

import numpy as np

from everydaycad.body import Body
from everydaycad.equations import (
    Equations,
    Layout,
    Numbers,
    Places,
    make,
    one_thread,
    solve_square,
)
from everydaycad.format import check, outside_fields
from everydaycad.format_types import (
    Arc,
    Circle,
    Conic,
    Constraint,
    Curve,
    Dimension,
    EcadDocument,
    EcadFile,
    Line,
    Sketch,
    SymmetryConstraint,
    Variable,
)
from everydaycad.formulas import Formulas
from everydaycad.outside import Outside, with_outside
from everydaycad.paths import (
    REACH,
    STILL,
    THERE,
    TINY,
    Path,
    Spans,
    null,
    spot,
    unknowns_of,
)
from everydaycad.relations import (
    AXES,
    AXIS_ENDS,
    ORIGIN,
    Held,
    Place,
    SketchError,
    Spot,
    centers,
    drawings,
    inside,
    is_fixed,
    points_of,
    relations,
    segments,
    settled,
    with_drawings,
)
from everydaycad.solver import CLOSE_ENOUGH, solve
from everydaycad.tracks import track_of
from everydaycad.whichside import let_go

FITS = math.cos(math.radians(45)) - 1e-6  # how well a freedom has to follow a pull
OTHER_WAY = math.cos(math.radians(15))  # how far a pull turns to be another one
NUDGE = 1e-3  # how far a way is tried, next to the size of the sketch
STARTS = 8  # how often in a row it looks for more movements that cross
STEPS_EACH = 30  # for each of those
OFF = 1e-10  # how far off that may leave anything, next to the size of the sketch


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
    sway: Sway | None = None
    """Only if its first small step doesn't show all that it moves, or where two ways
    to move cross. Then it was played to see whether it is real."""


@dataclass(frozen=True)
class _Island:
    """Things that hang together, and have nothing to do with the rest."""

    unknowns: list[int]
    ways: Numbers
    """Every way they can move. Each column is one, as a change of coordinates."""


def look_at(
    sketch: Sketch, variables: Sequence[Variable], outside: Outside | None = None
) -> "Motion":
    """What can move in a sketch that may have mistakes in it. Raises `SketchError`."""
    return Motion(checked(sketch, variables, outside), Formulas(variables))


def checked(
    sketch: Sketch, variables: Sequence[Variable], outside: Outside | None = None
) -> Sketch:
    """The same sketch with what it is tied to outside, ready to be solved. Raises
    `SketchError` if it has mistakes in it.

    `outside` is what its constraints are tied to outside the sketch. One that is tied
    to anything else out there is left out.
    """
    numbers = [n for point in sketch.points for n in point.at]
    numbers += [shape.radius for shape in sketch.shapes if isinstance(shape, Circle)]
    if not all(map(math.isfinite, numbers)):
        raise SketchError("Every place and radius has to be an ordinary number.")
    # Where the sketch lies makes no difference here.
    alone = sketch.model_copy(update={"on": "XY", "part": None})
    home = EcadDocument(id="home", name="Home", parts=[], steps=[alone], joints=[])
    file = EcadFile(version=2, variables=list(variables), documents=[home])
    here = f"documents/home/steps/{sketch.id}"
    # The steps that make what is outside aren't here either.
    fine = outside_fields(alone, here)
    wrong = [
        problem
        for problem in check(file)
        if problem.where.startswith("documents/") and problem.where not in fine
    ]
    if wrong:
        said = "\n".join(str(problem).replace(f"{here}/", "") for problem in wrong)
        plain = " ".join(dict.fromkeys(problem.message for problem in wrong))
        raise SketchError(said, plain=plain)
    return with_outside(sketch, outside or {})


def try_new(
    sketch: Sketch,
    new: Sequence[str],
    variables: Sequence[Variable],
    outside: Outside | None = None,
) -> "Motion":
    """The same as `look_at`, when these constraints or dimensions are new, or have
    another size. What they are about moves
    into place, and keeps its size if it can: a circle rolls up to a line instead of
    growing until it touches. Raises `SketchError` if they clash with the others.

    Something that touches a circle outside can roll all around it then."""
    try:
        return _try_new(sketch, new, variables, outside)
    except SketchError:
        loose = _rolling(sketch, new, variables, outside)
        if loose is None:
            raise
        return _try_new(loose, new, variables, outside)


def _rolling(
    sketch: Sketch,
    new: Sequence[str],
    variables: Sequence[Variable],
    outside: Outside | None,
) -> Sketch | None:
    """The sketch where it is without what is new, with tangents that can go to another
    side of something round from there. None if that makes no difference."""
    loose = let_go(sketch)
    if loose is None:
        return None
    rest = {
        "constraints": [it for it in sketch.constraints if it.id not in new],
        "dimensions": [it for it in sketch.dimensions if it.id not in new],
    }
    try:
        place = look_at(sketch.model_copy(update=rest), variables, outside).start
    except SketchError:
        return None
    return written_down(loose, inside(place))


def _try_new(
    sketch: Sketch,
    new: Sequence[str],
    variables: Sequence[Variable],
    outside: Outside | None,
) -> "Motion":
    added = [it for it in sketch.constraints if it.id in new]
    about = {item for it in added for item in it.items}
    # A size of one thing is there to change that. Between two, each keeps its own.
    between = [it for it in sketch.dimensions if it.id in new and len(it.items) == 2]
    about |= {item for it in between for item in it.items}
    # An arc goes by its center when something is measured to it.
    about |= {
        shape.id
        for shape in sketch.shapes
        if isinstance(shape, Arc) and shape.center in about
    }
    places = {point.id: point.at for point in sketch.points}
    sizes: list[Dimension] = []
    for shape in sketch.shapes:
        match shape:
            case Circle():
                kind, size = "radius", shape.radius
            case Arc():
                kind = "radius"
                size = math.dist(places[shape.center], places[shape.start])
            case Line():
                kind = "distance"
                size = math.dist(places[shape.start], places[shape.end])
            case _:
                continue
        if shape.id in about and size > CLOSE_ENOUGH:
            id = f"d{len(sizes) + 1_000_000}"
            sizes.append(Dimension(id=id, kind=kind, items=[shape.id], value=size))
    pins = _hold_curves(sketch, added, new, variables, outside)
    for held in ([*pins, *sizes], pins, sizes) if pins else (sizes,):
        if not held:
            continue
        more = {"dimensions": [*sketch.dimensions, *held]}
        try:
            kept = look_at(sketch.model_copy(update=more), variables, outside)
        except SketchError:
            continue  # They can't, as with two circles that have to be equal.
        sketch = written_down(sketch, inside(kept.start))
        break
    try:
        return look_at(sketch, variables, outside)
    except SketchError as error:
        if error.clashing:
            raise
        # A line whose end goes to its other side would turn right round. Whatever hangs
        # together with that end can go there as it is.
        for rule in added:
            for slid in _slide(sketch, rule, outside or {}):
                try:
                    return look_at(slid, variables, outside)
                except SketchError:
                    pass
        raise


def _hold_curves(
    sketch: Sketch,
    added: Sequence[Constraint],
    new: Sequence[str],
    variables: Sequence[Variable],
    outside: Outside | None,
) -> list[Dimension]:
    """Dimensions that keep a curve where it is, so that whatever gets tied to it goes
    there. Where a conic goes on from something, only its corner has to move."""
    shapes = {shape.id: shape for shape in sketch.shapes}
    still: dict[str, None] = {}
    for rule in added:
        mine = [shapes[id] for id in rule.items if id in shapes]
        if rule.kind not in {"coincident", "tangent"} or not any(
            isinstance(shape, Curve | Conic) for shape in mine
        ):
            continue
        ends = [{*points_of(shape)} for shape in mine]
        is_join = len(ends) == 2 and bool(ends[0] & ends[1])
        for shape in mine:
            if isinstance(shape, Curve):
                # Its handles can go by what is beside it, too.
                spots = {ORIGIN: (0.0, 0.0), **AXIS_ENDS}
                spots |= {point.id: point.at for point in sketch.points}
                if all(id in spots for id in points_of(shape)):
                    track = track_of(sketch, spots, shape.id, 0)
                    still |= dict.fromkeys(track.points)
            elif is_join or isinstance(shape, Conic):
                still |= dict.fromkeys(points_of(shape))
        if is_join:
            for shape in mine:
                if isinstance(shape, Conic):
                    still.pop(shape.corner, None)
    if not still:
        return []
    others = {
        "constraints": [it for it in sketch.constraints if it.id not in new],
        "dimensions": [it for it in sketch.dimensions if it.id not in new],
    }
    try:
        before = look_at(sketch.model_copy(update=others), variables, outside)
    except SketchError:
        return []
    loose = {*before.loose}
    ways: list[tuple[Literal["horizontal", "vertical"], str, float]] = [
        (kind, id, abs(before.start.points[id][axis]))
        for id in still
        if id in loose
        for axis, kind in ((0, "horizontal"), (1, "vertical"))
    ]
    return [
        Dimension(id=f"d{n + 2_000_000}", kind=kind, items=[ORIGIN, id], value=size)
        for n, (kind, id, size) in enumerate(ways)
    ]


def _slide(sketch: Sketch, rule: Constraint, outside: Outside) -> Iterator[Sketch]:
    """The sketch with one of two points put on the other, along with every shape
    that is joined to it."""
    if rule.kind != "coincident":
        return
    at = {point.id: point.at for point in sketch.points}
    fixed = {"origin": (0.0, 0.0)}
    fixed |= {
        name: thing.points[0] for name, thing in outside.items() if thing.is_point
    }
    for point, target in (rule.items, rule.items[::-1]):
        if point not in at or target not in at | fixed:
            continue
        joined = {point}
        shapes = [set(points_of(shape)) for shape in sketch.shapes]
        shapes += [{*held.points} for held in drawings(sketch)]
        while more := [it for it in shapes if it & joined and not it <= joined]:
            joined = joined.union(*more)
        if target in joined:
            continue
        x, y = (
            to - was for to, was in zip((at | fixed)[target], at[point], strict=True)
        )
        yield sketch.model_copy(
            update={
                "points": [
                    it.model_copy(update={"at": (it.at[0] + x, it.at[1] + y)})
                    if it.id in joined
                    else it
                    for it in sketch.points
                ]
            }
        )


def written_down(sketch: Sketch, place: Place) -> Sketch:
    points = [
        point.model_copy(update={"at": place.points[point.id]})
        for point in sketch.points
    ]
    shapes = [
        shape.model_copy(update={"radius": place.radii[shape.id]})
        if isinstance(shape, Circle)
        else shape
        for shape in sketch.shapes
    ]
    return sketch.model_copy(update={"points": points, "shapes": shapes})


def _ties_curves(sketch: Sketch, new: Sequence[str]) -> bool:
    """Whether one of these is the first to mirror two curves. That ties their handles
    or their rho too, which nothing about their points says."""
    curves = {it.id for it in sketch.shapes if isinstance(it, Curve | Conic)}
    pairs = [
        (rule.id in new, {*rule.items})
        for rule in sketch.constraints
        if isinstance(rule, SymmetryConstraint) and curves.issuperset(rule.items)
    ]
    known = [pair for is_new, pair in pairs if not is_new]
    return any(is_new and pair not in known for is_new, pair in pairs)


def says_nothing_new(
    sketch: Sketch,
    new: Sequence[str],
    variables: Sequence[Variable],
    outside: Outside | None = None,
) -> bool:
    """Whether a sketch that can be solved would be just as held without these
    constraints and dimensions of it."""
    if _ties_curves(sketch, new):
        return False
    others = sketch.model_copy(
        update={
            "constraints": [it for it in sketch.constraints if it.id not in new],
            "dimensions": [it for it in sketch.dimensions if it.id not in new],
        }
    )
    before = look_at(others, variables, outside)
    return before.says_already(with_outside(sketch, outside or {}), new)


class Motion:
    """What can still move in a sketch."""

    @one_thread
    def __init__(self, sketch: Sketch, formulas: Formulas) -> None:
        self.sketch, self._formulas = sketch, formulas
        self.start = solve(sketch, formulas)
        self._shapes = {shape.id: shape for shape in sketch.shapes}
        self._lines = segments(sketch)
        self.rules = relations(sketch, formulas, self.start)
        self.settled = settled(sketch, formulas)
        rules = [rule for _, rule in self.rules]
        self.drawings = [rule for rule in rules if isinstance(rule, Held)]
        self.layout = layout = Layout(self.start, centers(sketch))
        self.equations, _ = make(rules, layout, self.start)
        self.unknowns = np.zeros(self.equations.count)
        self.coordinates = self.equations.coordinates(self.unknowns)
        self.items = {id: at for id, at in layout.items.items() if not is_fixed(id)}
        """The coordinates of every point, circle and arc."""
        self._middles = np.array([self._middle(id) for id in self.items])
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
        self._stuck: list[list[str]] = []

    @property
    def size(self) -> float:
        """How big the sketch is, from corner to corner."""
        points = np.array(
            [at for id, at in self.start.points.items() if id not in AXIS_ENDS]
        )
        across = float(np.hypot(*(points.max(axis=0) - points.min(axis=0))))
        return max(across, *self.start.radii.values(), 1)

    def _find_spans(self) -> list[tuple[int, int]]:
        """Whatever must not shrink to nothing or turn round: lines, arcs, and the ways
        that a conic goes at its ends, if something goes by those."""
        at = self.layout.points
        tied = {id for rule in self.sketch.constraints for id in rule.items}
        spans = [(at[a], at[b]) for a, b in self._lines.values()]
        for arc in self._shapes.values():
            if isinstance(arc, Arc):
                spans += [(at[arc.center], at[arc.start]), (at[arc.start], at[arc.end])]
            elif isinstance(arc, Conic) and arc.id in tied:
                spans += [
                    (at[arc.start], at[arc.corner]),
                    (at[arc.corner], at[arc.end]),
                ]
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
        moving = dict.fromkeys(self.layout.items, False)
        for island in self.islands:
            for id in self.moved(island.ways):
                moving[id] = True
        return [id for id in self.items if id in self.layout.points and moving[id]] + [
            id
            for id, shape in self._shapes.items()
            if moving.get(id) or any(moving[point] for point in points_of(shape))
        ]

    def moved(self, ways: Numbers) -> list[str]:
        """The points, circles and arcs that any of these ways moves."""
        size = np.abs(ways).max(axis=1, initial=0)
        most = np.maximum.reduceat(size[: self.layout.zero], self._firsts)
        moving = zip(self.layout.items, most > STILL, strict=True)
        return [id for id, moves in moving if moves and not is_fixed(id)]

    def members(self, islands: Sequence[_Island]) -> list[str]:
        """Everything in some islands, even what doesn't seem to move yet."""
        unknowns = {n for island in islands for n in island.unknowns}
        unknown = self.equations.unknown.tolist()
        return [
            id
            for id, at in self.items.items()
            if any(unknown[n] in unknowns for n in at)
        ]

    @one_thread
    def held_by(self, handle: Numbers) -> list[str]:
        """The constraints and dimensions that together keep a held place where it is,
        without those that aren't needed for it. Empty if it can move."""
        rules = [rule for _, rule in self.rules]
        plain, source = make(rules, self.layout, self.start, share=False)
        slopes = plain.both(np.zeros(plain.count))[1]
        # What nothing can move needs no reason.
        wanted = np.zeros((plain.count + 1, 2))
        np.add.at(wanted, plain.unknown, handle.T)
        wanted = wanted[:-1]
        uses = np.abs(slopes) > TINY

        # The nearest rules first, then what those hang on, and so on. A rule that says
        # nothing new is skipped, so there is only one way to put it together.
        reached = np.abs(wanted).max(axis=1) > 0
        left = np.ones(len(slopes), dtype=np.bool_)
        chosen: list[int] = []
        basis = np.zeros((plain.count, 0))
        while True:
            rest = wanted - basis @ (basis.T @ wanted)
            if np.abs(rest).max(initial=0) < STILL:
                break
            next = np.flatnonzero(left & uses[:, reached].any(axis=1))
            if not len(next):
                return []
            left[next] = False
            for row in next.tolist():
                new = slopes[row]
                for _ in range(2):  # Once more, for what rounding left.
                    new = new - basis @ (basis.T @ new)
                size = float(np.linalg.norm(new))
                if size > 1e-6 * float(np.linalg.norm(slopes[row])):
                    basis = np.column_stack([basis, new / size])
                    chosen.append(row)
            reached |= uses[next].any(axis=0)
        parts = np.linalg.lstsq(slopes[chosen].T, wanted)[0]
        needed = np.abs(parts).max(axis=1, initial=0) > 1e-6
        ids = {
            self.rules[source[row]][0]
            for row, is_needed in zip(chosen, needed.tolist(), strict=True)
            if is_needed
        }
        every = (*self.sketch.constraints, *self.sketch.dimensions)
        return [rule.id for rule in every if rule.id in ids]

    # Trying out constraints

    @one_thread
    def says_already(self, sketch: Sketch, new: Sequence[str]) -> bool:
        """Whether these constraints of a sketch, which has all of the others that this
        one has too, change nothing. They are true now, and stay true however it moves.
        """
        rules = relations(sketch, self._formulas, self.start)
        more = [rule for id, rule in rules if id in new]
        if not more:
            return False  # What they are tied to isn't there.
        plain, _ = make(more, self.layout, self.start, share=False)

        def are_met(coordinates: Numbers) -> bool:
            unknowns = np.zeros(plain.count + 1)
            unknowns[plain.unknown] = coordinates - plain.base
            errors = plain.errors(unknowns[:-1])
            return bool(np.abs(errors).max(initial=0) < CLOSE_ENOUGH)

        if not are_met(self.coordinates):
            return False
        if not self.islands:
            return True
        # Slopes alone could be wrong about this, where something is just at a turning
        # point. So it moves a little in a few ways that mix everything that can.
        ways = np.concatenate([island.ways for island in self.islands], axis=1)
        dice = np.random.default_rng(1)
        moved = False
        for _ in range(4):
            way = ways @ dice.normal(size=ways.shape[1])
            frames = Path(self, self.moved(way[:, None])).follow(way)
            if not frames:  # Something else may have to come along: see `_real`.
                frames = Path(self, self.members(self.islands)).follow(way)
            for frame in frames[1::4]:
                moved = True
                if not are_met(frame):
                    return False
        return moved

    # Rattle

    @one_thread
    def list_freedoms(self) -> list[list[str]]:
        """What each remaining freedom moves. Together they make up every movement."""
        return [freedom.moves for freedom in self._each_freedom()]

    @one_thread
    def list_stuck(self) -> list[list[str]]:
        """What only seems to move. An arm that is straight between two held ends could
        go sideways by the slopes of its equations, but not by any real distance."""
        self._each_freedom()
        return self._stuck

    @one_thread
    def sway(self, number: int) -> Sway:
        """Play one of the freedoms in `list_freedoms`, by its place in that list."""
        freedom = self._each_freedom()[number]
        return freedom.sway or self._play(self.moved(freedom.way[:, None]), freedom.way)

    def _play(
        self, moves: list[str], way: Numbers, *, is_special: bool = False
    ) -> Sway:
        path = Path(self, moves)
        if is_special:
            path.look_ahead(way)
        there, back = path.follow(way), path.follow(-way)
        frames = [path.place(at) for at in [*back[::-1], path.start, *there]]
        return Sway(frames, len(back))

    def _each_freedom(self) -> list[_Freedom]:
        if self._freedoms is None:
            split = [self._split(island) for island in self.islands]
            self._stuck = [freedom.moves for _, stuck in split for freedom in stuck]
            self._freedoms = [freedom for real, _ in split for freedom in real]
        return self._freedoms

    def _split(self, island: _Island) -> tuple[list[_Freedom], list[_Freedom]]:
        """Freedoms that each move as few things as possible, close to each other. Then
        those that can't really move."""
        found: list[_Freedom] = []
        # All of a drawing goes by the same unknowns, and one of those will do.
        unknown = self.equations.unknown
        ones: dict[tuple[int, ...], str] = {}
        for id in self.moved(island.ways):
            ones.setdefault(tuple(unknown[self.items[id]].tolist()), id)
        for id in ones.values():
            handle = np.zeros((len(self.items[id]), self.layout.count))
            handle[range(len(self.items[id])), self.items[id]] = 1
            ways = self._narrow(_Hold(self, [island], handle, id, None))
            for way in (ways @ np.linalg.pinv(handle @ ways, rcond=1e-3)).T:
                if (length := float(np.linalg.norm(way))) > STILL:
                    found.append(_Freedom(self.moved(way[:, None]), way / length))

        chosen: list[_Freedom] = []
        stuck: list[_Freedom] = []
        count = island.ways.shape[1]
        covered = np.zeros((count, 0))

        def new_in(freedom: _Freedom) -> Numbers | None:
            """What it adds to the ones that were chosen, if that is enough."""
            part = island.ways.T @ freedom.way
            new = part - covered @ (covered.T @ part)
            length = float(np.linalg.norm(new))
            return new / length if length > 0.05 else None

        # The one that moves the least comes first. How much one really moves is only
        # looked into when it is its turn, and then it may have to wait for others.
        waiting = [(len(it.moves), n, it, False) for n, it in enumerate(found)]
        heapq.heapify(waiting)
        while waiting and len(chosen) < count:
            _, n, freedom, is_real = heapq.heappop(waiting)
            if (new := new_in(freedom)) is None:
                continue
            if not is_real:
                real = self._real(island, freedom)
                if real is None:
                    stuck.append(freedom)
                    continue
                if len(real.moves) > len(freedom.moves):
                    heapq.heappush(waiting, (len(real.moves), n, real, True))
                    continue
                freedom = real
            covered = np.column_stack([covered, new])
            chosen.append(freedom)

        # Some that are stuck can still be real together, where movements cross.
        if stuck and len(chosen) < count:
            for freedom in self._crossing(island, stuck, chosen[:]):
                if (new := new_in(freedom)) is not None:
                    covered = np.column_stack([covered, new])
                    chosen.append(freedom)
                    if len(chosen) == count:
                        break
        left: list[_Freedom] = []
        for freedom in stuck:
            if (new := new_in(freedom)) is not None:
                covered = np.column_stack([covered, new])
                left.append(freedom)
        for way in (island.ways @ null(covered.T)).T:  # Whatever those left out.
            freedom = _Freedom(self.moved(way[:, None]), way)
            real = self._real(island, freedom)
            (left if real is None else chosen).append(real or freedom)
        return chosen, left

    # Whether a freedom is real

    def _real(
        self, island: _Island, freedom: _Freedom, *, is_crossing: bool = False
    ) -> _Freedom | None:
        """The same freedom, with whatever only starts to move after the first small
        step. At exactly half a circle, a center can go up without a change to the
        radius, but not far. None if it can't really move."""
        way = freedom.way
        if not is_crossing and self._is_plain(freedom):
            return freedom
        bend = self._bend(way)
        if not is_crossing and self._can_meet(bend, freedom.moves):
            return freedom
        members = self.members([island])
        if not self._can_meet(bend, members):
            return None
        moves = self._with_more(bend, freedom.moves, members)
        for each in (moves, members):
            sway = self._play(each, way, is_special=True)
            if len(sway.frames) > 1:
                return _Freedom(each, way, sway)
        return None

    def _is_plain(self, freedom: _Freedom) -> bool:
        """Whether it is quick to see that a freedom is real, as for nearly all."""
        moving = unknowns_of(self, freedom.moves)
        some = self.equations.only(self.unknowns, moving)
        bend = some.errors(self._nudge(freedom.way, some))
        slopes = self.slopes[self.equations.about(moving)][:, moving]
        return can_meet(slopes, bend, OFF * self.size)

    def _nudge(self, way: Numbers, equations: Equations) -> Numbers:
        """A little of a way, as a change of these unknowns."""
        step = np.zeros(equations.count + 1)
        step[equations.unknown] = way
        return step[:-1] * NUDGE * self.size / max(float(np.abs(way).max()), TINY)

    def _bend(self, way: Numbers) -> Numbers:
        """How far each equation gets off when everything goes straight on this way, for
        a little. That is what has to be made up for by a curve."""
        step = self._nudge(way, self.equations)
        ahead, behind = (
            self.equations.errors(self.unknowns + side * step) for side in (1, -1)
        )
        return (ahead + behind) / 2

    def _can_meet(self, bend: Numbers, moves: Sequence[str]) -> bool:
        slopes = self.slopes[:, unknowns_of(self, moves)]
        return can_meet(slopes, bend, OFF * self.size)

    def _with_more(
        self, bend: Numbers, moves: list[str], members: Sequence[str]
    ) -> list[str]:
        """These, and as few others as it takes, near them."""
        places = np.array([self._middle(id) for id in moves])
        away = {
            id: float(np.hypot(*(places - self._middle(id)).T).min())
            for id in members
            if id not in moves
        }
        others = sorted(away, key=away.__getitem__)
        many = 8
        while many < len(others) and not self._can_meet(bend, moves + others[:many]):
            many *= 2
        more = others[:many]
        groups = [more]
        while groups:
            group = groups.pop()
            fewer = [id for id in more if id not in group]
            if self._can_meet(bend, moves + fewer):
                more = fewer
            elif len(group) > 1:
                half = len(group) // 2
                groups += [group[:half], group[half:]]  # The farthest go first.
        chosen = {*moves, *more}
        return [id for id in self.items if id in chosen]

    def _crossing(
        self, island: _Island, stuck: Sequence[_Freedom], chosen: Sequence[_Freedom]
    ) -> Iterator[_Freedom]:
        """The mixes of stuck freedoms, and of others if it takes those, that are real.
        A flat parallelogram can go on as one, or fold, but neither of its corners can
        move alone."""
        clashes = self._clashes(island).T
        if not clashes.size:
            return
        for some in (stuck, [*stuck, *chosen]):
            ways = _apart([freedom.way for freedom in some])
            if len(ways) < 2:
                continue
            for mix in _crossings(self._squares(clashes, ways)):
                way = np.column_stack(ways) @ mix
                way /= float(np.linalg.norm(way))
                freedom = _Freedom(self.moved(way[:, None]), way)
                if (real := self._real(island, freedom, is_crossing=True)) is not None:
                    yield real

    def _squares(self, clashes: Numbers, ways: Sequence[Numbers]) -> Numbers:
        """What no curve can make up for, when these ways are mixed. For the mix c that
        is c @ each of these @ c."""

        def off(way: Numbers) -> Numbers:
            # Each is tried just as far, however long it is.
            return clashes @ self._bend(way) * float(np.abs(way).max()) ** 2

        alone = [off(way) for way in ways]
        found = np.zeros((len(clashes), len(ways), len(ways)))
        for n, a in enumerate(ways):
            found[:, n, n] = alone[n]
            for m in range(n):
                both = (off(a + ways[m]) - alone[n] - alone[m]) / 2
                found[:, n, m] = found[:, m, n] = both
        return found

    def _clashes(self, island: _Island) -> Numbers:
        """The mixes of equations that say nothing about the first small step. Each is a
        column. Without any, every freedom is real."""
        about = self.equations.about(np.array(island.unknowns, dtype=np.intp))
        found = null(self.slopes[about][:, island.unknowns].T)
        clashes = np.zeros((len(about), found.shape[1]))
        clashes[about] = found
        return clashes

    def special(
        self, islands: Sequence[_Island], *, only_crossing: bool
    ) -> list[_Freedom]:
        """The freedoms that their first small step doesn't show right. It is quicker to
        ask for just those of islands where movements could cross."""
        return [
            freedom
            for island in islands
            if not only_crossing or self._clashes(island).size
            for freedom in self._split(island)[0]
            if freedom.sway
        ]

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
        away = np.hypot(*(self._middles - self._middle(hold.near)).T).tolist()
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
        self, handle: Numbers, item: str, pull: Numbers, others: Sequence[str] = ()
    ) -> tuple[Numbers, list[tuple[int, int]], bool]:
        """The freedom that best fits a pull, the coordinates it keeps as far apart as
        they are, and whether it simply slides everything along."""
        touched = self.touching(self._all_of(handle, others))
        near = self._lines[item][0] if item in self._lines else item
        whole = hold = _Hold(self, touched, handle, near, pull)
        # A line moves as a whole if it can. A circle or arc changes size, unless it is
        # pulled along its edge.
        kept: list[tuple[int, int]] = []
        if others:
            kept = self._as_one([item, *others])
            hold = whole.but(kept)
        elif item in self._lines:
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

    def _parts_of(self, items: Sequence[str]) -> tuple[list[int], list[int]]:
        """Where the points of these are among the coordinates, by their x, and where
        their radii are."""
        points: dict[int, None] = {}
        for item in items:
            shape = self._shapes.get(item)
            points |= dict.fromkeys(
                self.layout.points[id] for id in (points_of(shape) if shape else [item])
            )
        radii = self.layout.radii
        return list(points), [radii[item] for item in items if item in radii]

    def _all_of(self, handle: Numbers, others: Sequence[str]) -> Numbers:
        """How the held place and every place of these depend on the coordinates."""
        points, radii = self._parts_of(others)
        at = [first + axis for first in points for axis in (0, 1)] + radii
        rows = np.zeros((len(at), self.layout.count))
        rows[range(len(at)), at] = 1
        return np.concatenate([handle, rows])

    def _as_one(self, items: Sequence[str]) -> list[tuple[int, int]]:
        """The coordinates that have to stay as far apart as they are, for all of these
        to move without turning or changing size."""
        (first, *rest), radii = self._parts_of(items)
        pairs = [(first + axis, at + axis) for at in rest for axis in (0, 1)]
        pairs += [(self.layout.zero, at) for at in radii]
        # Those that share an unknown do so already.
        unknown = self.equations.unknown
        return [(a, b) for a, b in pairs if unknown[a] != unknown[b]]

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
        fine = (off < STILL) & rigid
        for axis in np.flatnonzero(fine).tolist():
            fine[axis] = self._goes_on(slides[:, axis] * math.sqrt(len(points)))
        return slides[:, fine]

    def _goes_on(self, way: Numbers) -> bool:
        """Whether everything still holds a long way along. At the top of an arch, a
        point can only slide sideways for a moment."""
        step = np.zeros(self.equations.count + 1)
        step[self.equations.unknown] = way
        return all(
            np.abs(self.equations.errors(self.unknowns + step[:-1] * far)).max(
                initial=0
            )
            < CLOSE_ENOUGH
            for far in (-self.size, self.size)
        )

    # Dragging

    def grab(
        self, item: str, at: Spot | None = None, others: Sequence[str] = ()
    ) -> "Drag":
        """Take hold of a point, line, circle or arc, at the place on it nearest to
        `at`. A line without a place is held in its middle.

        `others` come along as they are, if they can."""
        if at is not None and not all(map(math.isfinite, at)):
            raise SketchError("That isn't a place in the sketch.")
        self._check_there(others)
        others = [other for other in others if other != item]
        return Drag(self, item, self._handle(item, at), others)

    def grab_middle(self, items: Sequence[str]) -> "Drag":
        """Take hold of these in their middle, to move them as they are if they can."""
        self._check_there(items)
        points, _ = self._parts_of(items)
        if not points:
            raise SketchError("Nothing is held.")
        handle = np.zeros((2, self.layout.count))
        for axis in (0, 1):
            handle[axis, [first + axis for first in points]] = 1 / len(points)
        middle = handle @ self.coordinates
        ids = {at: id for id, at in self.layout.points.items()}
        spots = self.coordinates[np.array(points)[:, None] + [0, 1]]
        nearest = ids[points[int(np.hypot(*(spots - middle).T).argmin())]]
        return Drag(self, nearest, handle, items)

    def body(self, items: Sequence[str], about: Spot | None = None) -> Body:
        """These as one piece, to move or turn by an exact amount. All of a drawing
        comes along with any of it."""
        if about is not None and not all(map(math.isfinite, about)):
            raise SketchError("That isn't a place in the sketch.")
        self._check_there(items)
        points, radii = self._parts_of(with_drawings(self.sketch, items))
        if not points:
            raise SketchError("There is nothing to move.")
        return Body(self, points, radii, about)

    def _check_there(self, items: Sequence[str]) -> None:
        for item in items:
            if is_fixed(item) or (item not in self.items and item not in self._shapes):
                raise SketchError(f'There is no "{item}" in this sketch.')

    def _handle(self, item: str, at: Spot | None) -> Numbers:
        """How the held place depends on the coordinates."""
        if item in AXES:
            raise SketchError("An axis can't be dragged. Nothing can move it.")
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

    def __init__(
        self, motion: Motion, item: str, handle: Numbers, others: Sequence[str]
    ) -> None:
        self._motion = motion
        self._item = item
        self._others = others
        self._handle = handle
        self._path: Path | None = None
        self._way: Numbers | None = None
        self._crossed: list[_Freedom] | None = None
        self.at = spot(handle @ motion.coordinates)
        """Where the held place is now."""
        self.place = motion.start
        """Where everything is now."""

    @property
    def can_move(self) -> bool:
        return self._starts_off or bool(self._later)

    @property
    def _starts_off(self) -> bool:
        """Whether the first small step already moves it."""
        islands = self._motion.islands
        return any(fit(self._handle @ island.ways, None) > 0 for island in islands)

    @property
    def _later(self) -> list[_Freedom]:
        """The freedoms that move it, but don't show right in their first small step.
        The slider of a crank that is straight only starts to move after that."""
        if self._crossed is None:
            motion = self._motion
            held = {*np.flatnonzero(np.abs(self._handle).max(axis=0)).tolist()}
            unknown = motion.equations.unknown
            islands = [
                island
                for island in motion.islands
                if {*unknown[[*held]].tolist()} & {*island.unknowns}
            ]
            self._crossed = [
                freedom
                for freedom in motion.special(islands, only_crossing=self._starts_off)
                if any(held & {*motion.items[id]} for id in freedom.moves)
            ]
        return self._crossed

    @property
    def held_by(self) -> list[str]:
        """The constraints and dimensions that keep it from moving at all, if so."""
        return [] if self.can_move else self._motion.held_by(self._handle)

    @one_thread
    def pull(self, to: Spot) -> Place:
        """Bring the held place as near to `to` as it can go. The first pull decides
        which freedom it follows. Gives back what that freedom moves, and where to."""
        if not all(map(math.isfinite, to)):
            raise SketchError("A pull needs a place to go to.")
        target = np.array(to)
        way = target - self._handle @ self._motion.coordinates
        length = float(np.hypot(*way))
        # As long as nothing moved, another direction gets another choice.
        is_new = self._way is None or (
            self.place is self._motion.start
            and length > THERE
            and float(self._way @ way) < OTHER_WAY * length
        )
        if self._path is None or is_new:
            if length < THERE or not self.can_move:
                return Place({}, {})
            self._way = way / length
            self._path = self._choose(way / length, target)
            if self._path is None:
                return Place({}, {})
        coordinates = self._path.pull(target)
        self.at = spot(self._handle @ coordinates)
        is_back = np.array_equal(coordinates, self._motion.coordinates)
        self.place = (
            self._motion.start if is_back else self._motion.layout.place(coordinates)
        )
        return self._path.place(coordinates)

    def _choose(self, pull: Numbers, target: Numbers) -> "Path | None":
        motion = self._motion
        if not self._starts_off:
            return self._cross(pull * min(1, float(np.hypot(*(target - self.at)))))
        ways, kept, slides = motion.choose(self._handle, self._item, pull, self._others)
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
            crossed = self._cross(near - before)
            if crossed is not None:
                return crossed
        return path

    def _cross(self, way: Numbers) -> "Path | None":
        """The freedom to follow if the first small step doesn't show the right one, as
        where two movements cross. It can start off on either side."""
        motion = self._motion
        # What only starts later starts slowly: each pull lets it go a little further.
        least = 0.05 if self._starts_off else THERE
        best, most = None, least * float(np.hypot(*way))
        target = self._handle @ motion.coordinates + way
        before = self._handle @ motion.coordinates
        for freedom in self._later:
            ahead = float(way @ self._handle @ freedom.way)
            for side in (1, -1) if abs(ahead) < STILL else (math.copysign(1, ahead),):
                path = Path(motion, freedom.moves, self._handle)
                path.look_ahead(freedom.way * side, go=True)
                moved = float((self._handle @ path.pull(target) - before) @ way)
                if (moved := moved / float(np.hypot(*way))) > most * 1.001:
                    best, most = path, moved
        return best


def _apart(ways: Sequence[Numbers]) -> list[Numbers]:
    """Without those that are only a mix of the ones before."""
    kept: list[Numbers] = []
    basis = np.zeros((len(ways[0]), 0))
    for way in ways:
        new = way - basis @ (basis.T @ way)
        if (length := float(np.linalg.norm(new))) > 0.05:
            basis = np.column_stack([basis, new / length])
            kept.append(way)
    return kept


def _crossings(squares: Numbers) -> Iterator[Numbers]:
    """Mixes that make all of these squares 0, of as few as possible each."""
    count = squares.shape[1]
    squares = np.linalg.qr(squares.reshape(len(squares), -1), mode="r")
    squares = squares.reshape(-1, count, count)
    size = float(np.abs(squares).max(initial=0))
    if not size:
        return
    squares = squares / size

    def near(mix: Numbers, uses: Places) -> Numbers | None:
        """The nearest of them that only mixes these."""
        some = squares[:, uses[:, None], uses]
        mix = mix[uses]
        for _ in range(STEPS_EACH):
            if (length := float(np.linalg.norm(mix))) < STILL:
                return None
            mix = mix / length
            slopes = some @ mix
            off = slopes @ mix
            if np.abs(off).max() < TINY:
                found = np.zeros(count)
                found[uses] = mix
                return found
            mix = mix - np.linalg.lstsq(2 * slopes, off, rcond=STILL)[0]
        return None

    dice = np.random.default_rng(1)
    every = np.arange(count)
    found_so_far: list[Numbers] = []
    in_vain = 0
    start = np.ones(count)
    while in_vain < STARTS and len(found_so_far) < count:
        mix = near(start, every)
        start = dice.normal(size=count)
        if mix is None:
            in_vain += 1
            continue
        for n in np.argsort(np.abs(mix)).tolist():
            fewer = np.flatnonzero((np.abs(mix) > STILL) & (every != n))
            if len(fewer) and (found := near(mix, fewer)) is not None:
                mix = found
        mix = np.where(np.abs(mix) > STILL, mix, 0)
        if len(_apart([*found_so_far, mix])) > len(found_so_far):
            found_so_far.append(mix)
            in_vain = 0
            yield mix
        else:
            in_vain += 1


def can_meet(slopes: Numbers, bend: Numbers, enough: float) -> bool:
    """Whether what has these slopes can curve so that every equation is met again."""
    if np.abs(bend).max(initial=0) < enough:
        return True
    used = (np.abs(slopes) > 0).any(axis=1)
    if np.abs(bend[~used]).max(initial=0) > enough:
        return False
    slopes, bend = slopes[used], bend[used]
    # This is quick, but not exact enough to say no.
    square = slopes @ slopes.T
    square.flat[:: len(square) + 1] += 1e-13 * max(1, square.max())
    found = slopes.T @ solve_square(square, bend[:, None])[:, 0]
    if np.abs(bend - slopes @ found).max() < enough:
        return True
    found = np.linalg.lstsq(slopes, bend, rcond=STILL)[0]
    return bool(np.abs(bend - slopes @ found).max() < enough)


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
