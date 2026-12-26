"""Moves a sketch's points until its constraints and dimensions hold, with planegcs.

It covers what rectangles and circles use. Anything else is refused by name, never
skipped, because a part built from a half-solved sketch looks right and isn't.
"""

from dataclasses import dataclass

import planegcs
from planegcs import CircleId, ConstraintTag, LineId, SolveStatus

from everydaycad.format_types import (
    Circle,
    Constraint,
    Dimension,
    Line,
    Sketch,
    SymmetryConstraint,
)
from everydaycad.formulas import FormulaError, Formulas

CLOSE_ENOUGH = 1e-6  # mm


class SketchError(ValueError):
    """A sketch that can't be solved, with the reason in plain words."""


@dataclass(frozen=True)
class SolvedSketch:
    """Where each point ended up, and how big each circle is."""

    points: dict[str, tuple[float, float]]
    radii: dict[str, float]


def solve(sketch: Sketch, formulas: Formulas) -> SolvedSketch:
    """Work out a sketch that `format.check` finds no problems in.

    It starts from the positions in the file, so what no rule holds mostly stays there.
    """
    return _Solver(sketch, formulas).solve()


class _Solver:
    def __init__(self, sketch: Sketch, formulas: Formulas) -> None:
        self._sketch = sketch
        self._formulas = formulas
        self._gcs = planegcs.Sketch()
        self._start = {"origin": (0.0, 0.0)} | {p.id: p.at for p in sketch.points}
        self._points = {
            id: self._gcs.add_point(*at)
            for id, at in self._start.items()
            if id != "origin"
        }
        self._points["origin"] = self._gcs.add_fixed_point(0, 0)
        self._lines: dict[str, LineId] = {}
        self._circles: dict[str, CircleId] = {}
        self._ends: dict[str, tuple[str, str]] = {}
        for shape in sketch.shapes:
            match shape:
                case Line():
                    ends = (shape.start, shape.end)
                    self._ends[shape.id] = ends
                    self._lines[shape.id] = self._gcs.add_line(
                        self._points[ends[0]], self._points[ends[1]]
                    )
                case Circle():
                    self._circles[shape.id] = self._gcs.add_circle(
                        self._points[shape.center], self._gcs.add_param(shape.radius)
                    )
                case _:
                    raise SketchError(
                        f'"{shape.id}" can\'t be built yet: {shape.kind}.'
                    )
        self._level: dict[frozenset[str], str] = {}
        self._tags: dict[ConstraintTag, str] = {}

    def solve(self) -> SolvedSketch:
        for constraint in self._sketch.constraints:
            self._note(constraint.id, self._constrain(constraint))
        for dimension in self._sketch.dimensions:
            try:
                self._note(dimension.id, self._measure(dimension))
            except FormulaError as error:
                raise SketchError(f"{dimension.id}: {error}") from error
        self._run()
        solved = SolvedSketch(
            {id: self._gcs.get_point(point) for id, point in self._points.items()},
            {id: self._gcs.get_circle(c).radius for id, c in self._circles.items()},
        )
        self._refuse_flips(solved)
        return solved

    def _note(self, id: str, tags: list[ConstraintTag]) -> None:
        self._tags |= dict.fromkeys(tags, id)

    def _run(self) -> None:
        status = self._gcs.solve()
        if status == SolveStatus.Success:
            return
        # "Converged" is also the answer when a constraint only repeats another. That is
        # harmless, but it can mean that something isn't met, so each one is checked.
        errors = [abs(self._gcs.solver.constraint_error(tag)) for tag in self._tags]
        if status == SolveStatus.Converged and max(errors, default=0) < CLOSE_ENOUGH:
            return
        clashing = self._gcs.diagnose().conflicting
        ids = sorted({self._tags[tag] for tag in clashing if tag in self._tags})
        if ids:
            raise SketchError(f"These can't all be true at once: {', '.join(ids)}.")
        raise SketchError("The constraints and dimensions can't all be met.")

    def _refuse_flips(self, solved: SolvedSketch) -> None:
        for id, (start, end) in self._ends.items():
            (ax, ay), (bx, by) = self._start[start], self._start[end]
            (cx, cy), (dx, dy) = solved.points[start], solved.points[end]
            if (bx - ax) * (dx - cx) + (by - ay) * (dy - cy) < 0:
                message = (
                    f"Line {id} would turn right round to fit. Change the `at` of "
                )
                message += "its points in the file to nearer where they should end up."
                raise SketchError(message)

    def _pair(self, items: list[str]) -> tuple[str, str] | None:
        """The two points of a line, or two points."""
        if len(items) == 1 and items[0] in self._ends:
            return self._ends[items[0]]
        if len(items) == 2 and all(item in self._points for item in items):
            return items[0], items[1]
        return None

    def _constrain(self, rule: Constraint) -> list[ConstraintTag]:
        gcs, items = self._gcs, list(rule.items)
        if rule.kind in {"horizontal", "vertical"} and (pair := self._pair(items)):
            self._level[frozenset(pair)] = rule.kind
            a, b = (self._points[id] for id in pair)
            level = (
                gcs.horizontal_points
                if rule.kind == "horizontal"
                else gcs.vertical_points
            )
            return [level(a, b)]
        if isinstance(rule, SymmetryConstraint):
            if (
                (pair := self._pair(items))
                and len(items) == 2
                and rule.about in self._lines
            ):
                a, b = (self._points[id] for id in pair)
                return [gcs.symmetric_line(a, b, self._lines[rule.about])]
            raise self._not_yet(rule)

        # Points first, then lines, then circles, which is how planegcs wants them.
        items.sort(key=lambda id: (id not in self._points, id not in self._lines))
        point = [self._points[id] for id in items if id in self._points]
        line = [self._lines[id] for id in items if id in self._lines]
        circle = [self._circles[id] for id in items if id in self._circles]
        match rule.kind, point, line, circle:
            case "coincident", [a, b], [], []:
                return [gcs.coincident(a, b)]
            case "coincident", [a], [b], []:
                return [gcs.point_on_line(a, b)]
            case "coincident", [a], [], [b]:
                return [gcs.point_on_circle(a, b)]
            case "midpoint", [a], [b], []:
                return [gcs.point_on_line(a, b), gcs.point_on_perp_bisector(a, b)]
            case "equal", [], [a, b], []:
                return [gcs.equal_length(a, b)]
            case "equal", [], [], [a, b]:
                return [gcs.equal_radius_cc(a, b)]
            case "parallel", [], [a, b], []:
                return [gcs.parallel(a, b)]
            case "perpendicular", [], [a, b], []:
                return [gcs.perpendicular(a, b)]
            case _:
                raise self._not_yet(rule)

    def _measure(self, dimension: Dimension) -> list[ConstraintTag]:
        kind, items = dimension.kind, dimension.items
        circle = self._circles.get(items[0])
        pair = self._pair(items)
        if kind in {"radius", "diameter"} and circle is not None and len(items) == 1:
            size = self._above_zero(dimension)
            fix = (
                self._gcs.set_circle_radius
                if kind == "radius"
                else self._gcs.set_circle_diameter
            )
            return [fix(circle, size)]
        if kind in {"horizontal", "vertical"} and pair:
            size = self._formulas.length(dimension.value)
            if size < 0:
                message = (
                    f"{dimension.id} is {size:g}, and can't be less than 0. For the "
                )
                message += (
                    "other side, move the point's `at` there, and use a plus size."
                )
                raise SketchError(message)
            return [self._along(kind, pair, size)]
        if kind == "distance" and pair:
            size = self._above_zero(dimension)
            # On a level line this also says which way it goes, so it can't flip over.
            if level := self._level.get(frozenset(pair)):
                return [self._along(level, pair, size)]
            a, b = (self._points[id] for id in pair)
            return [self._gcs.set_p2p_distance(a, b, size)]
        raise self._not_yet(dimension)

    def _along(self, way: str, pair: tuple[str, str], size: float) -> ConstraintTag:
        """Hold two points apart along x or y, on the sides where they are drawn."""
        axis = 0 if way == "horizontal" else 1
        a, b = pair
        if self._start[b][axis] < self._start[a][axis]:
            a, b = b, a
        low, high = (
            self._gcs.get_point_param_ids(self._points[id])[axis] for id in (a, b)
        )
        return self._gcs.difference(low, high, self._gcs.add_fixed_param(size))

    def _above_zero(self, dimension: Dimension) -> float:
        size = self._formulas.length(dimension.value)
        if size <= 0:
            raise SketchError(f"{dimension.id} has to be more than 0.")
        return size

    @staticmethod
    def _not_yet(rule: Constraint | Dimension) -> SketchError:
        what = f"{rule.kind} on {' and '.join(rule.items)}"
        return SketchError(f"{rule.id} can't be solved yet: {what}.")
