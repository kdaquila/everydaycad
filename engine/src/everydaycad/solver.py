"""Solves a sketch, and says what is left to move and what clashes, with planegcs.

Dragging is in `motion`, because planegcs is too slow for that on big sketches.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass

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
from everydaycad.format_types import Arc, Sketch
from everydaycad.formulas import Formulas
from everydaycad.relations import (
    ORIGIN,
    Apart,
    Beside,
    CirclesTouch,
    Gap,
    LineTouches,
    Middle,
    Mirrored,
    OnCircle,
    Place,
    Radius,
    Relation,
    SameLength,
    SameRadius,
    Segment,
    SketchError,
    Spot,
    Turned,
    centers,
    drawn,
    relations,
    segments,
)

__all__ = [
    "CLOSE_ENOUGH",
    "SketchCheck",
    "SketchError",
    "SolvedSketch",
    "check",
    "solve",
]

CLOSE_ENOUGH = 1e-6  # mm
MET = 1e-9  # mm, how well our own solving meets every equation
SHORT = 1e-3  # mm, what counts as nothing for a line, unless it was drawn that short
BARELY = 0.01  # mm, how far things may shift when a sketch is all but solved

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
    start = drawn(sketch)
    rules = relations(sketch, formulas, start)
    if solved := _touch_up(sketch, rules, start):
        return solved
    wrong: SketchError | None = None
    if found := _Checker(sketch, rules, start).solve():
        # planegcs stops a little early. This makes it exact, and checks it.
        solved = _touch_up(sketch, rules, found)
        wrong = _find_flips(sketch, rules, start, solved or found)
        if solved and not wrong:
            return solved
    # planegcs doesn't look at which side things are on. Going down from where they are
    # drawn often finds the right one.
    try:
        found = _closest(sketch, rules, start)
    except SketchError as error:
        raise (wrong or error) from None
    if wrong := _find_flips(sketch, rules, start, found):
        raise wrong
    return _touch_up(sketch, rules, found) or found


def check(sketch: Sketch, formulas: Formulas) -> SketchCheck:
    """What planegcs says about a sketch. Raises `SketchError` like `solve`."""
    solved = solve(sketch, formulas)
    rules = relations(sketch, formulas, solved)
    return _Checker(sketch, rules, solved).check()


def _touch_up(
    sketch: Sketch, rules: list[tuple[str, Relation]], start: Place
) -> Place | None:
    """Solve a sketch that is all but solved already, as most are. Else None."""
    layout = Layout(start, centers(sketch))
    equations, _ = make([rule for _, rule in rules], layout, start)
    unknowns = np.zeros(equations.count)
    before = layout.coordinates(start)
    for _ in range(6):
        if np.abs(equations.coordinates(unknowns) - before).max() > BARELY:
            return None
        errors, slopes = equations.both(unknowns)
        if np.abs(errors).max(initial=0) < MET / 100:
            break
        unknowns -= np.linalg.lstsq(slopes, errors, rcond=1e-7)[0]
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


def _find_flips(
    sketch: Sketch, rules: list[tuple[str, Relation]], start: Place, solved: Place
) -> SketchError | None:
    """What is wrong with an answer, even if it meets every constraint."""
    nearer = "Change the `at` of its points in the file to nearer where they should be."
    shrunk: list[Segment] = []
    for id, (a, b) in segments(sketch).items():
        (ax, ay), (bx, by) = start.points[a], start.points[b]
        (cx, cy), (dx, dy) = solved.points[a], solved.points[b]
        was, now = math.hypot(bx - ax, by - ay), math.hypot(dx - cx, dy - cy)
        if now < min(SHORT, was / 1000):
            shrunk.append((a, b))
        elif (bx - ax) * (dx - cx) + (by - ay) * (dy - cy) < 0:
            return SketchError(f"Line {id} would turn right round to fit. {nearer}")
    if shrunk:
        # Asking for the lines to stay shows what doesn't let them.
        stay = [Apart(a, b, math.dist(*_ends(start, a, b))) for a, b in shrunk]
        try:
            longer = _closest(sketch, rules, start, stay)
        except SketchError as error:
            return error
        all_stay = all(math.dist(*_ends(longer, a, b)) > SHORT for a, b in shrunk)
        if all_stay and (wrong := _find_flips(sketch, rules, start, longer)):
            return wrong
        return SketchError(f"A line would shrink to nothing to fit. {nearer}")
    for id, radius in solved.radii.items():
        if radius < min(SHORT, start.radii[id] / 1000):
            return SketchError(f"{id} would shrink to nothing.")
    for arc in sketch.shapes:
        if isinstance(arc, Arc):
            was, now = _sweep(arc, start), _sweep(arc, solved)
            if abs(now - was) > math.pi:  # From hardly any to nearly all of a circle.
                return SketchError(f"Arc {arc.id} would turn inside out. {nearer}")
    return None


def _ends(place: Place, a: str, b: str) -> tuple[Spot, Spot]:
    return place.points[a], place.points[b]


def _sweep(arc: Arc, place: Place) -> float:
    """How far round it goes, in radians."""
    (cx, cy), (ax, ay) = _ends(place, arc.center, arc.start)
    bx, by = place.points[arc.end]
    return (math.atan2(by - cy, bx - cx) - math.atan2(ay - cy, ax - cx)) % math.tau


class _Checker:
    """One sketch in planegcs."""

    def __init__(
        self, sketch: Sketch, rules: list[tuple[str, Relation]], start: Place
    ) -> None:
        self._gcs = gcs = planegcs.Sketch()
        self._points = {
            id: gcs.add_fixed_point(*at) if id == ORIGIN else gcs.add_point(*at)
            for id, at in start.points.items()
        }
        # An arc is a circle here too. Its ends are held to it by relations.
        self._circles = {
            id: gcs.add_circle(self._points[center], gcs.add_param(start.radii[id]))
            for id, center in centers(sketch).items()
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
            return Place(
                {id: self._gcs.get_point(point) for id, point in self._points.items()},
                {id: self._gcs.get_circle(c).radius for id, c in self._circles.items()},
            )
        if ids := self._named(self._gcs.diagnose().conflicting):
            message = f"These can't all be true at once: {', '.join(ids)}."
            raise SketchError(message, ids)
        return None

    def check(self) -> SketchCheck:
        found = self._gcs.diagnose()
        return SketchCheck(found.dof, self._named(found.redundant))

    def _named(self, tags: list[ConstraintTag]) -> list[str]:
        return sorted(
            {self._tags[tag] for tag in tags if tag in self._tags},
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
            case LineTouches(circle, line, _):
                return [gcs.tangent_line_circle(self._line(line), circles[circle])]
            case CirclesTouch(a, b, _):
                return [gcs.tangent_circle_circle(circles[a], circles[b])]


def _closest(
    sketch: Sketch,
    rules: list[tuple[str, Relation]],
    start: Place,
    stay: Sequence[Relation] = (),
) -> Place:
    """Get as near as possible to meeting everything, when planegcs can't.

    What is still off then is what clashes, such as three lengths that can't make a
    triangle. planegcs doesn't name those. `stay` is what has to be true as well, but
    isn't worth naming.
    """
    layout = Layout(start, centers(sketch))
    every = [rule for _, rule in rules] + list(stay)
    equations, source = make(every, layout, start, share=False)
    radii = list(layout.radii.values())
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
        next_errors, next_slopes = equations.both(unknowns - step)
        shrinks = (equations.coordinates(unknowns - step)[radii] <= 0).any()
        if not shrinks and next_errors @ next_errors < errors @ errors:
            unknowns, errors, slopes = unknowns - step, next_errors, next_slopes
            caution = max(caution / 5, 1e-12)
        else:
            caution *= 4
    off = np.abs(errors)
    if off.max(initial=0) < CLOSE_ENOUGH:
        return layout.place(equations.coordinates(unknowns))
    off = off[: sum(number < len(rules) for number in source)]
    ids = [rules[source[n]][0] for n in np.flatnonzero(off > off.max(initial=0) / 100)]
    ids = list(dict.fromkeys(ids))
    message = f"There seems to be no way to meet all of these: {', '.join(ids)}."
    raise SketchError(message, ids)
