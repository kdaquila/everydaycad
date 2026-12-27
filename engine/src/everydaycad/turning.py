"""What to change so that something held level can turn, and keeps its shape."""

import math
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Literal

from everydaycad.body import Body
from everydaycad.format_types import (
    Constraint,
    Dimension,
    LevelConstraint,
    Line,
    PairConstraint,
    Sketch,
    SymmetryConstraint,
    Variable,
)
from everydaycad.motion import look_at
from everydaycad.outside import Outside
from everydaycad.relations import AXES, Place, Segment, SketchError, Spot

LEVEL = {"horizontal", "vertical"}
TRIALS = 12  # how many ties to try one by one
ALIGNED = 1e-6  # mm, how far off level the ends of a dimension may be


@dataclass(frozen=True)
class Tie:
    """A constraint to add. It gets its id from whoever adds it."""

    kind: Literal["coincident", "parallel", "perpendicular"]
    items: tuple[str, str]


@dataclass(frozen=True)
class Resized:
    """A dimension that goes on, measured in a way that turns along."""

    id: str
    items: list[str]
    kind: Literal["distance", "angle"] = "distance"
    reverse: bool = False
    label: tuple[float, float] = (0, 0)
    """What to add to where its label is, as that counts from another middle now."""


@dataclass
class Fix:
    remove: list[str] = field(default_factory=list[str])
    """Constraints and dimensions that have to go."""
    add: list[Tie] = field(default_factory=list[Tie])
    change: list[Resized] = field(default_factory=list[Resized])

    def on(self, sketch: Sketch) -> Sketch:
        """The sketch with this done to it. The new ones get ids that no file has."""
        added: list[Constraint] = [
            PairConstraint.model_construct(
                id=f"c{1_000_000 + n}", kind=tie.kind, items=tie.items
            )
            for n, tie in enumerate(self.add)
        ]
        changed = {it.id: it for it in self.change}
        kept = [it for it in sketch.constraints if it.id not in self.remove]
        dimensions = [
            it.model_copy(
                update={
                    "kind": changed[it.id].kind,
                    "items": changed[it.id].items,
                    "reverse": changed[it.id].reverse,
                }
            )
            if it.id in changed
            else it
            for it in sketch.dimensions
            if it.id not in self.remove
        ]
        return sketch.model_copy(
            update={"constraints": [*kept, *added], "dimensions": dimensions}
        )


def let_turn(
    sketch: Sketch,
    variables: Sequence[Variable],
    outside: Outside | None = None,
    *,
    items: Sequence[str],
) -> Fix | None:
    """The least to change so that these can turn as one piece. None if they can
    already, or if nothing would help. Raises `SketchError` if it can't be solved.

    What is level by itself becomes parallel or square to one of its own lines, and an
    angle to an axis goes to one along that axis, so the piece keeps its shape. Ties to
    other things only go if they still hold it then.
    """
    motion = look_at(sketch, variables, outside)
    if motion.body(items).can_turn:
        return None
    mine = _Mine(sketch, items, motion.start)
    fix = mine.untie_level()

    def look(gone: Sequence[str]) -> Body | None:
        """The piece with this changed, and without these too."""
        trial = Fix([*fix.remove, *gone], fix.add, fix.change)
        try:
            return look_at(trial.on(sketch), variables, outside).body(items)
        except SketchError:
            return None

    gone: list[str] = []
    for _ in range(len(sketch.constraints) + len(sketch.dimensions)):
        body = look(gone)
        if body is None:
            return None
        if body.can_turn:
            break
        held = set(body.held_by())
        # What is level goes first, then ties, then sizes. What only holds something
        # else, such as a guide line that this is tied to, stays if it can.
        rules = sorted(
            (*sketch.constraints, *sketch.dimensions),
            key=lambda it: (
                not mine.has_any(it),
                it.kind not in LEVEL,
                isinstance(it, Dimension),
            ),
        )
        across = [it.id for it in rules if it.id in held and not mine.has_all(it)]
        if not across:
            return None
        # One that does it by itself is better than several.
        trials = ((id, look([*gone, id])) for id in across[:TRIALS])
        gone.append(next((id for id, it in trials if it and it.can_turn), across[0]))
    else:
        return None
    # An earlier one may not have been in the way after all.
    for id in gone[:-1]:
        fewer = [it for it in gone if it != id]
        if (body := look(fewer)) and body.can_turn:
            gone = fewer
    fix.remove += gone
    return fix


class _Mine:
    """The piece that has to turn."""

    def __init__(self, sketch: Sketch, items: Sequence[str], place: Place) -> None:
        self._sketch = sketch
        self._place = place
        shapes = [shape for shape in sketch.shapes if shape.id in items]
        points = {it.id for it in sketch.points if it.id in items}
        for shape in shapes:
            points |= {
                getattr(shape, name)
                for name in ("start", "end", "center")
                if hasattr(shape, name)
            }
        self._points = points
        # A line between two of its points is as fixed in it as one that was picked.
        self._lines: dict[str, Segment] = {
            shape.id: (shape.start, shape.end)
            for shape in sketch.shapes
            if isinstance(shape, Line) and {shape.start, shape.end} <= points
        }
        self._all = {*points, *self._lines, *(shape.id for shape in shapes)}

    def has_all(self, rule: Constraint | Dimension) -> bool:
        about = [rule.about] if isinstance(rule, SymmetryConstraint) else []
        return self._all.issuperset([*rule.items, *about])

    def has_any(self, rule: Constraint | Dimension) -> bool:
        return not self._all.isdisjoint(rule.items)

    def _line_of(self, items: Sequence[str]) -> str | None:
        """The line that these are, or are the ends of."""
        if len(items) == 1:
            return items[0] if items[0] in self._lines else None
        ends = set(items)
        return next((id for id, pair in self._lines.items() if set(pair) == ends), None)

    def _level_of(self, rule: Constraint) -> LevelConstraint | None:
        """What a constraint says about level and upright in this piece. One line and an
        axis say it too."""
        if isinstance(rule, LevelConstraint):
            return rule if self.has_all(rule) else None
        ways = {"parallel": 0, "coincident": 0, "perpendicular": 1}
        lines = [id for id in rule.items if id in self._lines]
        axes = [id for id in rule.items if id in AXES]
        if rule.kind not in ways or len(lines) != 1 or len(axes) != 1:
            return None
        upright = (axes[0] == "y-axis") != (ways[rule.kind] == 1)
        kind = "vertical" if upright else "horizontal"
        return LevelConstraint(id=rule.id, kind=kind, items=lines)

    def untie_level(self) -> Fix:
        """Say the same without up and across, as far as that goes."""
        fix = Fix()
        level: dict[str, str] = {}
        pairs: list[LevelConstraint] = []
        for it in self._sketch.constraints:
            rule = self._level_of(it)
            if rule is None:
                continue
            fix.remove.append(rule.id)
            if line := self._line_of(rule.items):
                level.setdefault(line, rule.kind)
            else:
                pairs.append(rule)
        said = {
            (rule.kind, frozenset(rule.items))
            for rule in self._sketch.constraints
            if isinstance(rule, PairConstraint)
        }

        def add(
            kind: Literal["coincident", "parallel", "perpendicular"], a: str, b: str
        ) -> None:
            if (kind, frozenset((a, b))) not in said:
                said.add((kind, frozenset((a, b))))
                fix.add.append(Tie(kind, (a, b)))

        for first, kind in list(level.items())[:1]:
            for line, other in level.items():
                if line != first:
                    add("parallel" if other == kind else "perpendicular", first, line)
        for rule in pairs:
            if found := self._beside(rule.items, level, rule.kind):
                add("coincident", *found)
        for size in self._sketch.dimensions:
            if size.kind in LEVEL and self.has_all(size):
                self._turn_along(size, level, fix)
            elif size.kind == "angle":
                self._aim_along(size, level, fix)
        return fix

    def _aim_along(self, size: Dimension, level: dict[str, str], fix: Fix) -> None:
        """Measure an angle to an axis from one of its own lines along that axis. The
        size stays the same, also if it is a formula. Without such a line it can't."""
        axis = next((id for id in size.items if id in AXES), None)
        mine = next((id for id in size.items if id in self._lines), None)
        if axis is None or mine is None:
            return
        kind = "horizontal" if axis == "x-axis" else "vertical"
        line = next(
            (id for id, way in level.items() if way == kind and id != mine), None
        )
        if line is None:
            return
        places = self._place.points
        along = 0 if axis == "x-axis" else 1
        start, end = self._lines[line]
        is_opposite = places[end][along] < places[start][along]
        was = self._crossing(mine, ((0, 0), (1 - along, along)))
        now = self._crossing(mine, (places[start], places[end]))
        items = [line if id == axis else id for id in size.items]
        shift = (was[0] - now[0], was[1] - now[1])
        reverse = size.reverse != is_opposite
        fix.change.append(Resized(size.id, items, "angle", reverse, shift))

    def _crossing(self, line: str, other: tuple[Spot, Spot]) -> Spot:
        """Where a line would cross another one, if both went on forever."""
        (ax, ay), (bx, by) = (self._place.points[id] for id in self._lines[line])
        (cx, cy), (dx, dy) = other
        ux, uy, vx, vy = bx - ax, by - ay, dx - cx, dy - cy
        lean = ux * vy - uy * vx
        if not lean:
            return ax, ay
        far = ((cx - ax) * vy - (cy - ay) * vx) / lean
        return ax + far * ux, ay + far * uy

    def _beside(
        self, items: Sequence[str], level: dict[str, str], kind: str
    ) -> tuple[str, str] | None:
        """One of two points, and a line of this kind that ends at the other one."""
        if len(items) != 2:
            return None
        for point, other in (items, items[::-1]):
            for line, which in level.items():
                if which == kind and other in self._lines[line]:
                    return point, line
        return None

    def _turn_along(self, size: Dimension, level: dict[str, str], fix: Fix) -> None:
        items = list(size.items)
        pair = self._lines[items[0]] if len(items) == 1 else (items[0], items[1])
        (ax, ay), (bx, by) = (self._place.points[id] for id in pair)
        off, across = (
            (by - ay, "vertical")
            if size.kind == "horizontal"
            else (bx - ax, "horizontal")
        )
        if math.fabs(off) < ALIGNED:
            fix.change.append(Resized(size.id, items))
        elif found := self._beside(pair, level, across):
            # The middle is level with the point now, instead of halfway to the other.
            x, y = self._place.points[found[0]]
            shift = (
                (0, (ay + by) / 2 - y)
                if size.kind == "horizontal"
                else ((ax + bx) / 2 - x, 0)
            )
            fix.change.append(Resized(size.id, list(found), label=shift))
        else:
            fix.remove.append(size.id)
