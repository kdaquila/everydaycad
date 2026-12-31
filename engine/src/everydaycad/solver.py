"""Solves a sketch, and says what is left to move and what clashes, with planegcs.

Dragging is in `motion`, because planegcs is too slow for that on big sketches.
"""

import math
from collections.abc import Collection, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass, replace

import numpy as np
import planegcs
from planegcs import ConstraintTag, LineId, SolveStatus

from everydaycad.equations import (
    Equations,
    Layout,
    Numbers,
    make,
    one_thread,
    solve_square,
)
from everydaycad.format_types import Arc, Conic, Curve, Sketch
from everydaycad.formulas import Formulas
from everydaycad.relations import (
    ACROSS,
    ORIGIN,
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
    Shape,
    SketchError,
    Spot,
    Turned,
    centers,
    drawn,
    ids_in,
    is_fixed,
    points_of,
    relations,
    rhos_of,
    segments,
    settled,
)
from everydaycad.whichside import brought_over, off_course, on_wrong_side

__all__ = [
    "CLOSE_ENOUGH",
    "SketchCheck",
    "SketchError",
    "SolvedSketch",
    "check",
    "follow",
    "solve",
]

CLOSE_ENOUGH = 1e-6  # mm
MET = 1e-9  # mm, how well our own solving meets every equation
SHORT = 0.01  # mm, what counts as nothing for a line, unless it was drawn that short
TRUE = 0.001  # mm, how well what is said about a drawing has to fit it already
BARELY = 0.01  # mm, how far things may shift when a sketch is all but solved
NEAR_BY = 0.5  # mm, how far things can go in one step of a drag without a second look
LEVER = 4  # or how many times as far as the curve itself
OVER = 3  # times that a drawing is brought over to another side, before giving up
ON_COURSE = 1 - math.cos(math.radians(1))  # how far a tangent can roll unnoticed
CLEARLY = math.sin(math.radians(3))  # how much of a corner can turn the other way
HALVINGS = 3  # of the way, to find out whether something jumps
FIRM = 1e-3  # how much more easily the rest moves than a curve that is being shaped

CurveRule = OnCurve | CurveTouches | RunsOn

type Rules = list[tuple[str, Relation]]
type SolvedSketch = Place
"""Where each point ended up, and how big each circle and arc is."""


@dataclass(frozen=True)
class SketchCheck:
    freedoms: int
    """In how many ways it can still move. 0 when everything is fixed."""
    repeated: list[str]
    """Constraints and dimensions that only repeat what others say. That is harmless."""


@one_thread
def solve(sketch: Sketch, formulas: Formulas) -> SolvedSketch:
    """Work out a sketch that `format.check` finds no problems in.

    It starts from the positions in the file, so what no rule holds mostly stays there.
    Nothing turns over or changes sides on the way. Raises `SketchError`, which names
    what clashes.
    """
    start = replace(drawn(sketch), rhos=rhos_of(sketch, formulas))
    _check_drawings(sketch, formulas, start)
    try:
        return _solve_near(sketch, formulas, start)
    except SketchError as error:
        # Two lines at exactly a right angle are as far from parallel whichever way they
        # turn, so nothing says where to go. So one of them starts where it should end.
        rules = relations(sketch, formulas, start)
        turned = _turn(rules, start, error.clashing)
        if not turned:
            raise
        try:
            return _solve_from(sketch, formulas, turned)
        except SketchError:
            about_curves = {id for id, rule in rules if isinstance(rule, CurveRule)}
            ids: list[str] = (
                []
                if about_curves.intersection(error.clashing)
                else _find_chain(rules, error.clashing)
            )
            if not ids:
                raise error from None
            message = f"These can't all be true at once: {', '.join(ids)}."
            raise SketchError(message, ids) from None


def _solve_near(sketch: Sketch, formulas: Formulas, start: Place) -> SolvedSketch:
    """What is outside can have moved past what is tied to it. If that is in the way, or
    leaves a tangent further around something than it says, that also starts where it
    should be. The best answer is one that turns no corner over, and then the one
    nearest to what the tangents say."""
    found: list[SolvedSketch] = []
    wrong: SketchError | None = None
    try:
        found.append(_solve_from(sketch, formulas, start))
    except SketchError as error:
        wrong = error
    if found and off_course(sketch, found[0]) <= ON_COURSE:
        return found[0]
    # What is next to what in the drawing still goes by how it was drawn.
    rules = relations(sketch, formulas, start)
    for alone in (False, True):
        near, there = start, None
        for _ in range(OVER):
            # What it touches can be past it in two ways, as with a corner.
            near = brought_over(sketch, near, alone=alone)
            if near is None:
                break
            with suppress(SketchError):
                there = _solve_from(sketch, formulas, near, rules)
                found.append(there)
                break
        # What goes along can be held somewhere else, and turn over there.
        if near is start or (there and not _turned_over(sketch, start, there)):
            break
    if found:
        return min(
            found,
            key=lambda it: (_turned_over(sketch, start, it), off_course(sketch, it)),
        )
    raise wrong or SketchError("This sketch can't be solved.")


def _turned_over(sketch: Sketch, start: Place, solved: Place) -> int:
    """How many corners between two lines bend the other way than they were drawn."""
    ends: dict[str, list[str]] = {}
    for a, b in segments(sketch).values():
        if not is_fixed(a) and not is_fixed(b):
            ends.setdefault(a, []).append(b)
            ends.setdefault(b, []).append(a)

    def bend(place: Place, corner: str, a: str, b: str) -> float:
        (x, y), (ax, ay), (bx, by) = (place.points[it] for it in (corner, a, b))
        ax, ay, bx, by = ax - x, ay - y, bx - x, by - y
        return (ax * by - ay * bx) / (math.hypot(ax, ay) * math.hypot(bx, by) or 1)

    count = 0
    for corner, others in ends.items():
        for n, a in enumerate(others):
            for b in others[n + 1 :]:
                was, now = (bend(it, corner, a, b) for it in (start, solved))
                count += min(abs(was), abs(now)) > CLEARLY and was * now < 0
    return count


def _check_drawings(sketch: Sketch, formulas: Formulas, start: Place) -> None:
    """Nothing can change the shape of a drawing that is held as one piece."""
    rules = settled(sketch, formulas)
    if not rules:
        return
    layout = Layout(start, centers(sketch))
    equations, source = make([rule for _, rule in rules], layout, start, share=False)
    errors = np.abs(equations.errors(np.zeros(equations.count))).tolist()
    wrong = {rules[n][0] for n, off in zip(source, errors, strict=True) if off > TRUE}
    if wrong:
        ids = sorted(wrong, key=lambda id: (len(id), id))
        message = "This would change a drawing that is held as one piece. Let go of it"
        said = f"{message} first, or take out {', '.join(ids)}."
        raise SketchError(said, ids, plain=f"{message} first.")


def _find_chain(rules: Rules, clashing: Sequence[str]) -> list[str]:
    """What settles the way that a line points, if one of these wants another way: such
    as a level line, an upright one, and a constraint that they are parallel."""
    level = frozenset[str]()  # stands for the sketch's own directions
    # The axes are those directions. That needs no reason, so it has no id.
    links: list[tuple[str, frozenset[str], frozenset[str], float]] = [
        ("", level, frozenset(line), math.pi / 2 if across == 0 else 0)
        for line, across in ACROSS.items()
    ]
    # Points held together are level and upright at once, and point nowhere.
    gaps = [
        (id, rule.axis, rule.a, rule.b)
        for id, rule in rules
        if isinstance(rule, Gap) and rule.size == 0
    ]
    together = {
        frozenset((a, b)) for id, axis, a, b in gaps if (id, 1 - axis, a, b) in gaps
    }
    for id, rule in rules:
        match rule:
            case Turned(a, b, angle):
                links.append((id, frozenset(a), frozenset(b), angle))
            case Gap(axis, a, b, 0) if frozenset((a, b)) not in together:
                upright = math.pi / 2 if axis == 0 else 0
                links.append((id, level, frozenset((a, b)), upright))
            case _:
                pass
    for wrong, first, last, angle in links:
        if wrong not in clashing:
            continue
        reached: dict[frozenset[str], list[float]] = {first: [0]}
        queue = [(first, 0.0, [wrong])]
        # It grows on the way, so this finds the shortest chain.
        for line, turned, chain in queue:
            if line == last and not _is_same_way(turned, angle):
                return sorted({*chain} - {""}, key=lambda id: (len(id), id))
            for id, a, b, more in links:
                if id == wrong or line not in (a, b):
                    continue
                other, way = (b, turned + more) if line == a else (a, turned - more)
                ways = reached.setdefault(other, [])
                # One way that agrees and one that doesn't are all there is to find.
                if len(ways) < 2 and not any(_is_same_way(way, it) for it in ways):
                    ways.append(way)
                    queue.append((other, way, [*chain, id]))
    return []


def _is_same_way(a: float, b: float) -> bool:
    """Whether lines turned by these angles are parallel."""
    return abs(math.sin(a - b)) < CLOSE_ENOUGH


def _turn(rules: Rules, start: Place, clashing: Sequence[str]) -> Place | None:
    """The first line that each of these is about, turned square about the point it
    shares with the other line, or else its middle. A point goes to the middle of its
    curve. None if there is nothing to turn."""
    points = dict(start.points)
    for id, rule in rules:
        match rule:
            case Turned(a, b):
                lines = [b, a]
            case Gap(_, a, b):
                lines = [(a, b)]
            case OnCurve(point, curve) if id in clashing and not is_fixed(point):
                from everydaycad.tracks import middle_of  # which needs `flat.py`

                # Right beside an end, nothing says which way it should slide.
                points[point] = middle_of(curve, points)
                continue
            case _:
                continue
        free = [it for it in lines if not (is_fixed(it[0]) or is_fixed(it[1]))]
        if id not in clashing or not free:
            continue
        a, b = free[0]
        shared = [it for line in lines if line != (a, b) for it in line if it in (a, b)]
        (ax, ay), (bx, by) = points[a], points[b]
        x, y = points[shared[0]] if shared else ((ax + bx) / 2, (ay + by) / 2)
        for point, (px, py) in ((a, (ax, ay)), (b, (bx, by))):
            points[point] = (x - (py - y), y + (px - x))
    return None if points == start.points else replace(start, points=points)


def _solve_from(
    sketch: Sketch, formulas: Formulas, start: Place, rules: Rules | None = None
) -> SolvedSketch:
    rules = rules or relations(sketch, formulas, start)
    solved = _touch_up(sketch, rules, start)
    if solved and not on_wrong_side(sketch, solved):
        return solved
    flipped: SketchError | None = None
    clash: SketchError | None = None
    has_curves = any(isinstance(rule, CurveRule) for _, rule in rules)
    try:
        # It leaves out what is about curves. So it can only say what clashes with that.
        found = _Checker(sketch, rules, start).solve()
        found = None if has_curves else found
    except SketchError as error:
        # It also says so of points that meet on the line they are mirrored in.
        if not any(isinstance(rule, Mirrored) for _, rule in rules):
            raise
        found, clash = None, error
    if found:
        # planegcs stops a little early. This makes it exact, and checks it.
        solved = _touch_up(sketch, rules, found)
        flipped = _find_flips(sketch, start, solved or found)
        if _find_shrunk(sketch, start, solved or found):
            found = flipped = None  # No use to anyone.
        elif solved and not flipped:
            return solved
    # planegcs doesn't look at which side things are on. Going down from where they are
    # drawn often finds the right one. If a radius gets in the way, there are two
    # ways to go on, and each finds some answers that the other misses.
    wrong: SketchError | None = None
    for halve in (False, True):
        shrinking = _Shrinking(halve)
        try:
            nearest = _closest(sketch, rules, start, shrinking)
            flaw = _find_flips(sketch, start, nearest)
            if not flaw:
                return nearest
        except SketchError as error:
            flaw = error
        wrong = wrong or flaw
        if not shrinking.got_in_the_way:
            break  # The other way hardly ever ends up anywhere else then.
    # In a rough drawing, a line may turn so far that it passes a point beside it.
    if found and not flipped:
        passed = [(id, _pass(sketch, rule, start, found)) for id, rule in rules]
        solved = _touch_up(sketch, passed, found)
        if (
            solved
            and not _find_shrunk(sketch, start, solved)
            and not _find_flips(sketch, start, solved)
        ):
            return solved
    raise clash or flipped or wrong or SketchError("This sketch can't be solved.")


def _pass(sketch: Sketch, rule: Relation, start: Place, found: Place) -> Relation:
    """The same relation, on the other side if its line turns past what is beside it.

    That is so if turning the drawn line about its middle, and moving nothing else,
    already puts it there."""
    match rule:
        case Beside(point, line, size):
            side = size
        case LineTouches(circle, line, side):
            point = centers(sketch)[circle]
        case _:
            return rule
    (ax, ay), (bx, by) = _ends(start, *line)
    (cx, cy), (dx, dy) = _ends(found, *line)
    x, y = start.points[point]
    across = (dx - cx) * (y - (ay + by) / 2) - (dy - cy) * (x - (ax + bx) / 2)
    if across * side >= 0:
        return rule
    if isinstance(rule, Beside):
        return replace(rule, size=-rule.size)
    return replace(rule, side=1 if rule.side < 0 else -1)


def check(sketch: Sketch, formulas: Formulas) -> SketchCheck:
    """What planegcs says about a sketch. Raises `SketchError` like `solve`."""
    solved = solve(sketch, formulas)
    rules = relations(sketch, formulas, solved)
    return _Checker(sketch, rules, solved).check()


@one_thread
def follow(sketch: Sketch, formulas: Formulas, before: Sketch) -> SolvedSketch:
    """Solve a sketch in which curves just got another shape, as while a handle is
    dragged. What is tied to them comes along, and they only move if they have to.

    `before` is the last answer, with the shapes that the curves had then. Raises
    `SketchError` if something would have to jump, as a line does that touched a hollow
    that is gone."""
    old = {shape.id: shape for shape in before.shapes}
    bent = [
        shape
        for shape in sketch.shapes
        if isinstance(shape, Curve | Conic) and shape != old.get(shape.id)
    ]
    was = rhos_of(before, formulas)
    start = replace(drawn(sketch), rhos=rhos_of(sketch, formulas))
    bends = max((_bend(old.get(it.id), it, was, start) for it in bent), default=0)
    fine = max(NEAR_BY, LEVER * bends)

    def keep_up(now: Place, part: float) -> Place | None:
        shapes = [
            _part_way(old.get(it.id), it, part, was, start.rhos) if it in bent else it
            for it in sketch.shapes
        ]
        between = sketch.model_copy(update={"shapes": shapes})
        return _keep_up(between, formulas, now, bent)

    def go(now: Place, first: float, last: float, halvings: int) -> Place:
        next = keep_up(now, last)
        whole = _how_far(now, next) if next else math.inf
        if next and whole < fine:
            return next
        if not halvings:
            raise SketchError(CANT_FOLLOW)
        # The far end of a line can go a long way too, but then each half of the way
        # takes it about half as far. A jump is all in one of them.
        middle = (first + last) / 2
        half = keep_up(now, middle)
        there = keep_up(half, last) if half else None
        if next and half and there:
            most = max(_how_far(now, half), _how_far(half, there))
            if most < 0.75 * whole:
                return there
        return go(go(now, first, middle, halvings - 1), middle, last, halvings - 1)

    return go(start, 0, 1, HALVINGS)


CANT_FOLLOW = "What is tied to this can't follow it that far."


def _bend(
    old: Shape | None, new: Curve | Conic, was: Mapping[str, float], now: Place
) -> float:
    """About how far the middle of a curve goes when it gets another shape, in mm."""
    if isinstance(new, Conic):
        ends = (np.array(now.points[new.start]) + now.points[new.end]) / 2
        height = math.dist(ends, now.points[new.corner])
        return height * abs(now.rhos[new.id] - was.get(new.id, now.rhos[new.id]))
    if not isinstance(old, Curve):
        return 0
    handles = (
        (old.start_handle, new.start_handle),
        (old.end_handle, new.end_handle),
    )
    nothing = 0.0, 0.0  # as good as none
    return 0.4 * sum(math.dist(a or nothing, b or nothing) for a, b in handles)


def _keep_up(
    sketch: Sketch, formulas: Formulas, start: Place, bent: Sequence[Curve | Conic]
) -> Place | None:
    start = replace(start, rhos=rhos_of(sketch, formulas))
    firm = {id for shape in bent for id in points_of(shape) if id in start.points}
    rules = _linked(relations(sketch, formulas, start), firm, centers(sketch))
    solved = _touch_up(sketch, rules, start, firm, math.inf)
    if (
        not solved
        or _find_shrunk(sketch, start, solved)
        or _find_flips(sketch, start, solved)
    ):
        return None
    return solved


def _linked(rules: Rules, points: Collection[str], centers: Mapping[str, str]) -> Rules:
    """Those that have to do with these points, also by way of others. The rest is met
    already, and leaving it out is a lot quicker."""
    left = []
    for name, rule in rules:
        ids = {it for it in ids_in(rule) if not is_fixed(it)}
        left.append((name, rule, ids | {centers[it] for it in ids if it in centers}))
    reached, size = set(points), 0
    while len(reached) > size:
        size = len(reached)
        for *_, ids in left:
            if ids & reached:
                reached |= ids
    return [(name, rule) for name, rule, ids in left if ids & reached]


def _how_far(a: Place, b: Place) -> float:
    """The most that anything moves from one to the other, in mm."""
    return max(
        *(math.dist(at, b.points[id]) for id, at in a.points.items()),
        *(abs(size - b.radii[id]) for id, size in a.radii.items()),
        0,
    )


def _part_way(
    old: Shape | None,
    new: Curve | Conic,
    part: float,
    was: Mapping[str, float],
    now: Mapping[str, float],
) -> Curve | Conic:
    """A curve on its way from one shape to another."""
    if part == 1:
        return new

    def mix(a: float, b: float) -> float:
        return a + (b - a) * part

    if isinstance(new, Conic):
        rho = mix(was.get(new.id, now[new.id]), now[new.id])
        return new.model_copy(update={"rho": rho})
    if not isinstance(old, Curve):
        return new
    nothing = 0.0, 0.0
    handles = {
        name: (
            mix(*(it[0] for it in (a or nothing, b or nothing))),
            mix(*(it[1] for it in (a or nothing, b or nothing))),
        )
        for name, a, b in (
            ("start_handle", old.start_handle, new.start_handle),
            ("end_handle", old.end_handle, new.end_handle),
        )
        if a or b
    }
    return new.model_copy(update=handles)


def _touch_up(
    sketch: Sketch,
    rules: Rules,
    start: Place,
    firm: Collection[str] = (),
    far: float = BARELY,
) -> Place | None:
    """Solve a sketch that is all but solved already, as most are. Else None. That is if
    something moves further than `far`. What is `firm` moves last."""
    layout = Layout(start, centers(sketch))
    equations, _ = make([rule for _, rule in rules], layout, start)
    unknowns = np.zeros(equations.count)
    before = layout.coordinates(start)
    ease = np.ones(equations.count + 1)
    for id in firm:
        ease[equations.unknown[layout.items[id]]] = FIRM
    ease = ease[:-1]
    for _ in range(12 if firm else 6):
        if np.abs(equations.coordinates(unknowns) - before).max() > far:
            return None
        errors, slopes = equations.both(unknowns)
        if np.abs(errors).max(initial=0) < MET / 100:
            break
        step = np.linalg.lstsq(slopes * ease, errors, rcond=1e-7)[0]
        unknowns -= step * ease
    if np.abs(equations.errors(unknowns)).max(initial=0) > MET:
        return None
    found = equations.coordinates(unknowns)
    # Two ties that disagree share one unknown, and only this notices.
    plain, _ = make([rule for _, rule in rules], layout, start, share=False)
    moved = _unknowns_at(plain, found)
    if np.abs(plain.errors(moved)).max(initial=0) > MET:
        return None
    return layout.place(found)


def _unknowns_at(plain: Equations, coordinates: Numbers) -> Numbers:
    """The unknowns that give these coordinates, when each has one of its own."""
    unknowns = np.zeros(plain.count + 1)
    unknowns[plain.unknown] = coordinates - plain.base
    return unknowns[:-1]


def _find_shrunk(sketch: Sketch, start: Place, solved: Place) -> list[Segment]:
    """Lines that have no length left. That meets nearly any constraint."""
    return [
        (a, b)
        for a, b in segments(sketch).values()
        if math.dist(*_ends(solved, a, b))
        < min(SHORT, math.dist(*_ends(start, a, b)) / 1000)
    ]


def _find_flips(sketch: Sketch, start: Place, solved: Place) -> SketchError | None:
    """What is wrong with an answer, even if it meets every constraint."""
    nearer = "Move its points nearer to where they should be first."
    for id, (a, b) in segments(sketch).items():
        (ax, ay), (bx, by) = _ends(start, a, b)
        (cx, cy), (dx, dy) = _ends(solved, a, b)
        if (bx - ax) * (dx - cx) + (by - ay) * (dy - cy) < 0:
            return SketchError(f"Line {id} would turn right round to fit. {nearer}")
    for id, radius in solved.radii.items():
        if radius < min(SHORT, start.radii[id] / 1000):
            return SketchError(f"{id} would shrink to nothing.")
    for arc in sketch.shapes:
        if isinstance(arc, Arc):
            was, now = _sweep(arc, start), _sweep(arc, solved)
            if abs(now - was) > math.pi:  # From hardly any to nearly all of a circle.
                return SketchError(f"Arc {arc.id} would turn inside out. {nearer}")
    return on_wrong_side(sketch, solved)


def _ends(place: Place, a: str, b: str) -> tuple[Spot, Spot]:
    return place.points[a], place.points[b]


def _sweep(arc: Arc, place: Place) -> float:
    """How far round it goes, in radians."""
    (cx, cy), (ax, ay) = _ends(place, arc.center, arc.start)
    bx, by = place.points[arc.end]
    return (math.atan2(by - cy, bx - cx) - math.atan2(ay - cy, ax - cx)) % math.tau


class _Checker:
    """One sketch in planegcs."""

    def __init__(self, sketch: Sketch, rules: Rules, start: Place) -> None:
        self._gcs = gcs = planegcs.Sketch()
        self._held = [rule for _, rule in rules if isinstance(rule, Held)]
        centers_of = centers(sketch)
        # Of a drawing, only what something else is about, and one point. The rest
        # goes along, and would only make this slow.
        used = {next(iter(it.points)) for it in self._held}
        for _, rule in rules:
            if not isinstance(rule, Held):
                used |= ids_in(rule)
        used |= {centers_of[id] for id in used if id in centers_of}
        fixed = {id for it in self._held for id in it.radii}
        left_out = {id for it in self._held for id in ids_in(it)} - used
        self._start = start
        self._points = {
            id: gcs.add_fixed_point(*at) if is_fixed(id) else gcs.add_point(*at)
            for id, at in start.points.items()
            if id not in left_out
        }
        # An arc is a circle here too. Its ends are held to it by relations.
        self._centers = {
            id: center for id, center in centers_of.items() if id not in left_out
        }
        self._radii = {
            id: gcs.add_fixed_param(start.radii[id])
            if is_fixed(id) or id in fixed
            else gcs.add_param(start.radii[id])
            for id in self._centers
        }
        self._circles = {
            id: gcs.add_circle(self._points[center], self._radii[id])
            for id, center in self._centers.items()
        }
        self._lines: dict[Segment, LineId] = {}
        self._tags: dict[ConstraintTag, str] = {}
        for id, rule in rules:
            self._tags |= dict.fromkeys(self._add(rule), id)

    def solve(self) -> Place | None:
        """An answer, which may have things on the wrong side. None if it can't find one
        and can't say why either."""
        status = self._gcs.solve()
        # "Converged" is also the answer when a constraint only repeats another. That is
        # harmless, but it can mean that something isn't met, so each one is checked.
        errors = [abs(self._gcs.solver.constraint_error(tag)) for tag in self._tags]
        if status == SolveStatus.Success or (
            status == SolveStatus.Converged and max(errors, default=0) < CLOSE_ENOUGH
        ):
            points = {id: self._gcs.get_point(it) for id, it in self._points.items()}
            radii = {
                id: self._gcs.get_circle(c).radius for id, c in self._circles.items()
            }
            for held in self._held:
                first = next(iter(held.points))
                (x, y), (from_x, from_y) = points[first], held.points[first]
                for id, (a, b) in held.points.items():
                    points[id] = a + x - from_x, b + y - from_y
            start = self._start
            return Place(
                {id: points[id] for id in start.points},
                {id: radii.get(id, radius) for id, radius in start.radii.items()},
                start.rhos,
            )
        if ids := self._named(self._gcs.diagnose().conflicting):
            message = f"These can't all be true at once: {', '.join(ids)}."
            raise SketchError(message, ids)
        return None

    def check(self) -> SketchCheck:
        found = self._gcs.diagnose()
        # A polygon is many relations, and a distance between lines is two. One of those
        # that repeats something doesn't make the whole of it a repeat.
        needed = {id for tag, id in self._tags.items() if tag not in found.redundant}
        repeated = [id for id in self._named(found.redundant) if id not in needed]
        return SketchCheck(found.dof, repeated)

    def _named(self, tags: list[ConstraintTag]) -> list[str]:
        return sorted(
            {self._tags[tag] for tag in tags if self._tags.get(tag)},
            key=lambda id: (id.rstrip("0123456789"), len(id), id),
        )

    def _line(self, line: Segment) -> LineId:
        if line not in self._lines:
            a, b = (self._points[point] for point in line)
            self._lines[line] = self._gcs.add_line(a, b)
        return self._lines[line]

    def _add(self, rule: Relation) -> list[ConstraintTag]:
        gcs, points, circles = self._gcs, self._points, self._circles
        match rule:
            case Held(points=at):
                first, *others = (id for id in at if id in points)
                return [
                    tag
                    for id in others
                    for axis in (0, 1)
                    for tag in self._add(
                        Gap(axis, first, id, at[id][axis] - at[first][axis])
                    )
                ]
            case Gap(axis, a, b, size):
                low, high = (gcs.get_point_param_ids(points[id])[axis] for id in (a, b))
                if size == 0:
                    return [gcs.equal(low, high)]
                return [gcs.difference(low, high, gcs.add_fixed_param(size))]
            case Apart(a, b, size):
                return [gcs.set_p2p_distance(points[a], points[b], size)]
            case Beside(point, line, 0):
                return [gcs.point_on_line(points[point], self._line(line))]
            case Beside(point, line, size):
                line_id = self._line(line)
                return [gcs.set_p2l_distance(points[point], line_id, abs(size))]
            case OnCircle(point, circle):
                return [gcs.point_on_circle(points[point], circles[circle])]
            case Middle(point, line):
                at, line_id = points[point], self._line(line)
                return [
                    gcs.point_on_line(at, line_id),
                    gcs.point_on_perp_bisector(at, line_id),
                ]
            case SameLength(a, b):
                return [gcs.equal_length(self._line(a), self._line(b))]
            case Turned(a, b, 0, True):
                return [gcs.parallel(self._line(a), self._line(b))]
            case Turned(a, b, _, True):
                return [gcs.perpendicular(self._line(a), self._line(b))]
            case Turned(a, b, angle):
                return [gcs.set_l2l_angle(self._line(a), self._line(b), angle)]
            case Mirrored(a, b, line):
                return [gcs.symmetric_line(points[a], points[b], self._line(line))]
            case Radius(circle, size):
                return [gcs.set_circle_radius(circles[circle], size)]
            case SameRadius(a, b):
                return [gcs.equal_radius_cc(circles[a], circles[b])]
            case LineTouches(circle, line, side) if line in ACROSS:
                # The center is as far along x or y as the radius. Asking planegcs for
                # the distance to a line can push the circle along the axis as well.
                axis = ACROSS[line]
                low, high = (
                    gcs.get_point_param_ids(points[id])[axis]
                    for id in (ORIGIN, self._centers[circle])
                )
                if (side > 0) == (axis == 0):  # The left of the y axis is below 0.
                    low, high = high, low
                return [gcs.difference(low, high, self._radii[circle])]
            case LineTouches(circle, line, _):
                return [gcs.tangent_line_circle(self._line(line), circles[circle])]
            case CirclesTouch(a, b, _):
                return [gcs.tangent_circle_circle(circles[a], circles[b])]
            case OnCurve() | CurveTouches() | RunsOn():
                return []  # See `tracks.py`.


@dataclass
class _Shrinking:
    """What to do with a step that would take a radius to 0."""

    halve: bool
    """Only halve that radius, and keep the rest of the step. Else make all of the step
    smaller."""
    got_in_the_way: bool = False


def _closest(
    sketch: Sketch, rules: Rules, start: Place, shrinking: _Shrinking
) -> Place:
    """Solve it going down from `start`, without lines that shrink to nothing.

    If that isn't possible, what is still off is what clashes, such as three lengths
    that can't make a triangle. planegcs doesn't name those.
    """
    found, off = _descend(sketch, rules, start, shrinking)
    stay: list[Segment] = []
    while max(off.values(), default=0) < CLOSE_ENOUGH:
        found = _touch_up(sketch, rules, found) or found
        shrunk = _find_shrunk(sketch, start, found)
        if not shrunk:
            return found
        new = [line for line in shrunk if line not in stay]
        if not new:
            # They only fit without any length. So what is off when the lines are
            # asked to stay is what clashes.
            _, off = _descend(sketch, rules, start, shrinking, stay)
            break
        stay += new
        longer, _ = _descend(sketch, rules, start, shrinking, stay)
        found, off = _descend(sketch, rules, longer, shrinking)
    most = max(off.values(), default=0)
    ids = [id for id, much in off.items() if much > most / 100]
    message = f"There seems to be no way to meet all of these: {', '.join(ids)}."
    raise SketchError(message, ids)


def _descend(
    sketch: Sketch,
    rules: Rules,
    start: Place,
    shrinking: _Shrinking,
    stay: Sequence[Segment] = (),
) -> tuple[Place, dict[str, float]]:
    """Get as near as possible to meeting everything, and to the length that the lines
    in `stay` have. Gives how far off each constraint and dimension still is, in mm."""
    layout = Layout(start, centers(sketch))
    every = [rule for _, rule in rules]
    every += [Apart(a, b, math.dist(*_ends(start, a, b))) for a, b in stay]
    equations, source = make(every, layout, start, share=False)
    # Without sharing, each radius that can change has an unknown of its own.
    loose = [
        at for at in layout.radii.values() if equations.unknown[at] < equations.count
    ]
    radii = np.array(loose, dtype=np.intp)
    radius = equations.unknown[radii]
    unknowns = np.zeros(equations.count)
    errors, slopes = equations.both(unknowns)
    caution = 1e-3
    for _ in range(100):
        pull = slopes.T @ errors
        if np.abs(pull).max(initial=0) < 1e-10 or caution > 1e9:
            break
        square = slopes.T @ slopes
        square.flat[:: len(square) + 1] += caution
        step = solve_square(square, pull)
        least = equations.coordinates(unknowns)[radii] / 2 - equations.base[radii]
        next = unknowns - step
        shrinks = bool((equations.coordinates(next)[radii] <= 0).any())
        shrinking.got_in_the_way |= shrinks
        if shrinking.halve:
            next[radius] = np.maximum(next[radius], least)
            shrinks = False
        next_errors, next_slopes = equations.both(next)
        if not shrinks and next_errors @ next_errors < errors @ errors:
            unknowns, errors, slopes = next, next_errors, next_slopes
            caution = max(caution / 5, 1e-12)
        else:
            caution *= 4
    off: dict[str, float] = {}
    for number, error in zip(source, np.abs(errors).tolist(), strict=True):
        if number < len(rules):
            id = rules[number][0]
            off[id] = max(off.get(id, 0), error)
    return layout.place(equations.coordinates(unknowns)), off
