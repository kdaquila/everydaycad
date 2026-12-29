"""Cuts a piece out of a line, arc, circle or curve, between the nearest crossings.

What is left keeps its id, so that whatever refers to it still does. If the piece was in
the middle, two are left, and only one of them can have it. Nothing moves. Each new end
is held to what it was cut against, and that is the only constraint that is added.
What was tied to a curve is tied to the part of it that it is on.
"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Literal

from everydaycad.areas import AreaLost, Run, SketchAreas, find_areas
from everydaycad.copying import points_of
from everydaycad.flat import (
    TOUCH,
    Bent,
    Bow,
    Flat,
    Round,
    Straight,
    TooClose,
    cross,
    handle_of,
    lined_up,
    meet,
    read_shapes,
)
from everydaycad.format import SKETCH_AXES
from everydaycad.format_types import (
    Arc,
    Area,
    Circle,
    Conic,
    Constraint,
    Curve,
    Dimension,
    LevelConstraint,
    Line,
    PairConstraint,
    Point,
    PolygonConstraint,
    Shape,
    Sketch,
    SymmetryConstraint,
    Variable,
)
from everydaycad.mirroring import keep_mirrored
from everydaycad.motion import look_at
from everydaycad.outside import Outside
from everydaycad.relations import AXES, AXIS_ENDS, Place, SketchError, Spot
from everydaycad.reshape import rho_of

SAME = 2 * TOUCH  # mm. As near as this is the same place, as for areas.
MOVED = 1e-5  # mm. Less than this isn't worth writing down.
JUMPED = 1e-3  # mm. More than rounding and solving again can make.

type Picks = Mapping[str, Sequence[Sequence[str]]]
"""The areas that each step takes, by the id of the step."""


@dataclass(frozen=True)
class NewIds:
    """Ids that nothing has yet, for what is added. Not all of them are always used."""

    points: tuple[str, str, str, str]
    """Two for the new ends, and two for the corners of what is left of a conic."""
    shape: str
    constraints: tuple[str, str, str, str]
    """Two for the new ends, and one for a round edge that was projected."""


@dataclass(frozen=True)
class Trimmed:
    sketch: Sketch
    """The sketch without the piece. The one it was made from is as it was."""
    piece: Flat
    t0: float
    """Where the piece started and ended, along the whole shape."""
    t1: float
    shapes: list[str]
    """What is left of the shape."""
    ends: dict[str, str | None]
    """The new end points, and what each is held to. None for one where a loop was cut
    off, as nothing else is there."""
    constraints: list[str]
    """The ones that hold those ends."""
    picks: dict[str, list[list[str]]]
    """The steps whose areas go by other names now, with all the areas they take."""

    def points(self) -> list[complex]:
        """Along the piece, close together unless it is straight."""
        return Run((), self.piece, self.t0, self.t1, False, 0, 0).points()


@dataclass
class _Cut:
    """A place where something crosses or touches the shape."""

    t: float
    place: complex
    others: list[tuple[str, str | None]]
    """What does, and the point it has there if it ends there."""


def trim(
    sketch: Sketch,
    variables: Sequence[Variable],
    outside: Outside,
    id: str,
    at: Spot,
    new_ids: NewIds,
    picks: Picks | None = None,
    keep_start: bool = False,
) -> Trimmed | None:
    """The sketch without the piece of a shape that is nearest to `at`.

    If two parts are left, `keep_start` gives the id to the one at the start of the
    shape, as a plane is measured from there.

    None if nothing crosses the shape, as it is all one piece then. Raises `SketchError`
    if the sketch can't be solved, if `at` is right where two pieces meet, or if a
    picked area would quietly turn into another one.
    """
    shape = next((it for it in sketch.shapes if it.id == id), None)
    if shape is None:
        raise SketchError(f"There is no line, arc, circle or curve {id}.")
    solved = look_at(sketch, variables, outside).start
    places = {id: complex(*at) for id, at in solved.points.items()}
    sketch = keep_mirrored(lined_up(sketch, solved), places)
    flats = read_shapes(sketch, solved, guides=True)
    flat = flats[id]
    cuts = _find_cuts(sketch, flats, id)
    is_whole = isinstance(flat, Round) and flat.is_whole
    if len(cuts) < (2 if is_whole else 1):
        return None
    t = flat.nearest(complex(*at))
    if any(abs(cut.place - flat.at(t)) <= SAME for cut in cuts):
        raise SketchError("That is right where two pieces meet. Go a little further.")
    before = max((cut for cut in cuts if cut.t < t), key=lambda it: it.t, default=None)
    after = min((cut for cut in cuts if cut.t > t), key=lambda it: it.t, default=None)
    if is_whole:
        before = before or replace(cuts[-1], t=cuts[-1].t - 1)
        after = after or replace(cuts[0], t=cuts[0].t + 1)
    lines = {it.id for it in sketch.shapes if isinstance(it, Line)}
    lines |= {
        name
        for name, it in outside.items()
        if it.radius is None and len(it.points) == 2
    }
    work = _Trimmer(
        sketch, solved, shape, flat, before, after, new_ids, picks or {}, lines, outside
    )
    result = work.trim(keep_start)
    # Never hand over what can't be solved, or what jumps when it is.
    there = look_at(result.sketch, variables, outside).start
    if _has_jumped(solved, there):
        raise SketchError(
            f"Without that piece of {id}, the constraints would move the rest. Take "
            "out the constraints on it first."
        )
    return result


def _has_jumped(before: Place, after: Place) -> bool:
    return any(
        abs(complex(*at) - complex(*before.points[id])) > JUMPED
        for id, at in after.points.items()
        if id in before.points
    ) or any(
        abs(radius - before.radii[id]) > JUMPED
        for id, radius in after.radii.items()
        if id in before.radii
    )


def _find_cuts(sketch: Sketch, flats: Mapping[str, Flat], id: str) -> list[_Cut]:
    """In order along the shape, without its own ends."""
    flat = flats[id]
    found: list[_Cut] = []
    for other in sketch.shapes:
        if other.id == id:
            continue
        try:
            hits = meet(flat, flats[other.id])
        except TooClose:
            raise SketchError(
                f"{id} and {other.id} are almost on top of each other. Move one of "
                "them, or delete it."
            ) from None
        for hit in hits:
            ending = None
            if not isinstance(other, Circle):
                for side, point in ((0, other.start), (1, other.end)):
                    if _is_same(flats[other.id], hit.t, side):
                        ending = point
            found.append(_Cut(hit.s, hit.place, [(other.id, ending)]))
    if isinstance(flat, Bent) and (twice := flat.meets_itself()):
        found += [_Cut(t, flat.at(t), []) for t in twice]
    is_whole = isinstance(flat, Round) and flat.is_whole
    cuts: list[_Cut] = []
    for cut in sorted(found, key=lambda cut: cut.t):
        if not is_whole and any(_is_same(flat, cut.t, end) for end in (0, 1)):
            continue
        if cuts and _is_same(flat, cuts[-1].t, cut.t):
            cuts[-1].others += cut.others
        else:
            cuts.append(cut)
    if is_whole and len(cuts) > 1 and _is_same(flat, cuts[-1].t, cuts[0].t + 1):
        cuts[0].others += cuts.pop().others
    return cuts


def _is_same(flat: Flat, a: float, b: float) -> bool:
    """Whether two places are the same, and not just where a loop comes round again."""
    start = flat.at(a)
    return (
        abs(flat.at(b) - start) <= SAME
        and abs(flat.at((a + b) / 2) - start) <= 2 * SAME
    )


@dataclass(frozen=True)
class _Trimmer:
    old: Sketch
    solved: Place
    shape: Shape
    flat: Flat
    before: _Cut | None
    """Where the piece starts, or None if that is where the shape does."""
    after: _Cut | None
    new_ids: NewIds
    picks: Picks
    lines: set[str]
    """Everything straight, also outside the sketch."""
    outside: Outside

    def trim(self, keep_start: bool) -> Trimmed:
        result = self._cut([self.shape.id, self.new_ids.shape])
        if len(result.shapes) == 2 and result.picks and not keep_start:
            first, second = result.shapes
            used = {
                name.removeprefix("-")
                for step, names in self.picks.items()
                for around in result.picks.get(step, names)
                for name in around
            }
            if second in used and first not in used:
                # Solids are only built on the other one, so that keeps the id. The
                # names of their faces stay the same then.
                return self._cut([self.new_ids.shape, self.shape.id])
        return result

    def _cut(self, ids: list[str]) -> Trimmed:
        old, own = self.old, self.shape
        points, held = self._make_ends()
        after = points[-1].id if self.after else None
        before = points[0].id if self.before else None
        left = self._what_is_left(ids, before, after)
        corners = self._make_corners(left)

        # Constraints, dimensions and points.
        mine = next(shape for shape in left if shape.id == own.id)
        ends = set() if isinstance(mine, Circle) else {mine.start, mine.end}
        there = {point.id for point in old.points}
        targets = {held[end] for end in ends & held.keys()}
        reached = {target for target in targets if target in there}
        is_split = len(left) == 2
        shapes = [
            new
            for shape in old.shapes
            for new in (left if shape.id == own.id else [shape])
        ]
        constraints = [
            kept
            for rule in old.constraints
            for kept in (
                self._still_on(rule, is_split)
                if rule.kind == "projected" and rule.items[0] == own.id
                else [self._constraint_after(rule, reached, left)]
            )
            if kept
        ]
        dimensions = [
            kept
            for rule in old.dimensions
            if (kept := self._dimension_after(rule, mine, is_split))
        ]
        used = {point for shape in shapes for point in points_of(shape)}
        used |= {
            rule.center
            for rule in constraints
            if isinstance(rule, PolygonConstraint) and rule.center
        }
        gone = {point for point in points_of(own) if point not in used}
        added: list[Constraint] = [
            PairConstraint(id=id, kind="coincident", items=(end, target))
            for id, (end, target) in zip(
                self.new_ids.constraints, held.items(), strict=False
            )
            if target
        ]
        sketch = old.model_copy(
            update={
                "points": [
                    *(point for point in old.points if point.id not in gone),
                    *points,
                    *corners,
                ],
                "shapes": shapes,
                "constraints": [
                    *(it for it in constraints if not _items_of(it) & gone),
                    *added,
                ],
                "dimensions": [it for it in dimensions if not _items_of(it) & gone],
            }
        )
        sketch = self._keep_bends(sketch, {id for it in left for id in points_of(it)})
        sketch = _write_down(sketch, self.solved, _tied_to(old, own.id))
        return Trimmed(
            sketch,
            self.flat,
            self.before.t if self.before else 0,
            self.after.t if self.after else 1,
            [shape.id for shape in left],
            held,
            [rule.id for rule in added],
            self._follow(sketch, points),
        )

    # The shapes

    def _make_ends(self) -> tuple[list[Point], dict[str, str | None]]:
        """The points where what is left ends now, and what each is held to."""
        cuts = [cut for cut in (self.before, self.after) if cut]
        is_loop = len(cuts) == 2 and abs(cuts[0].place - cuts[1].place) <= SAME
        if is_loop:
            cuts.pop()  # A loop was cut off, so what is left stays joined there.
        points: list[Point] = []
        held: dict[str, str | None] = {}
        is_curve = isinstance(self.shape, Curve)
        for id, cut in zip(self.new_ids.points, cuts, strict=False):
            at = _spot(cut.place)
            points.append(
                Point(id=id, at=at, type="free") if is_curve else Point(id=id, at=at)
            )
            held[id] = self._holder(cut)
        return points, held

    def _holder(self, cut: _Cut) -> str | None:
        """What an end can be held to: a point that is there, or else the line itself.

        One is enough. With more, the others couldn't move apart any more.
        """
        for _, point in cut.others:
            if point:
                return point
        kinds = {shape.id: shape for shape in self.old.shapes}
        fine = [kinds[id] for id, _ in cut.others]
        fine.sort(key=lambda shape: shape.construction)
        return fine[0].id if fine else None

    def _what_is_left(
        self, ids: list[str], before: str | None, after: str | None
    ) -> list[Line | Arc | Curve | Conic]:
        own, flat = self.shape, self.flat
        name = {"name": own.name} if own.name else {}
        if isinstance(own, Circle):
            assert before and after
            return [
                Arc(
                    id=own.id,
                    **name,
                    kind="arc",
                    center=own.center,
                    start=after,
                    end=before,
                    construction=own.construction,
                    drawing=own.drawing,
                )
            ]
        left: list[Line | Arc | Curve | Conic] = []
        if self.before:
            left.append(own.model_copy(update={"end": before}))
        if self.after:
            left.append(own.model_copy(update={"start": after}))
        for index, part in enumerate(left):
            if isinstance(part, Curve):
                is_first = self.before is not None and index == 0
                stretch = (
                    (0.0, self.before.t)
                    if is_first and self.before
                    else (self.after.t if self.after else 0.0, 1.0)
                )
                left[index] = self._bend(part, flat, *stretch)
            if len(left) == 2:
                left[index] = left[index].model_copy(
                    update={"id": ids[index]}
                    | ({} if ids[index] == own.id else {"name": None})
                )
        return left

    def _make_corners(self, left: list[Line | Arc | Curve | Conic]) -> list[Point]:
        """Give what is left of a conic a corner and rho that keep it where it was."""
        flat = self.flat
        found: list[Point] = []
        for index, part in enumerate(left):
            if not isinstance(part, Conic) or not isinstance(flat, Bow):
                continue
            is_first = self.before is not None and index == 0
            low = 0.0 if is_first or not self.after else self.after.t
            high = self.before.t if is_first and self.before else 1.0
            piece = flat.part(low, high)
            corner = self.new_ids.points[2 + index]
            found.append(Point(id=corner, at=_spot(piece.corner)))
            left[index] = part.model_copy(
                update={"corner": corner, "rho": rho_of(piece)}
            )
        return found

    def _bend(self, part: Curve, flat: Flat, t0: float, t1: float) -> Curve:
        """The handles of a stretch, so that it lies where it did."""
        if isinstance(flat, Bent):
            a, b, c, d = flat.hull(t0, t1)
            out, back = b - a, c - d
        else:  # A curve without any bend.
            assert isinstance(flat, Straight)
            places = {id: complex(*at) for id, at in self.solved.points.items()}
            own = self.shape
            assert isinstance(own, Curve)
            has_any = any(
                handle_of(self.old, places, (own, side)) for side in ("start", "end")
            )
            out = (flat.at(t1) - flat.at(t0)) / 3 if has_any else 0j
            back = -out
        return part.model_copy(
            update={"start_handle": _handle(out), "end_handle": _handle(back)}
        )

    def _keep_bends(self, sketch: Sketch, still: set[str]) -> Sketch:
        """Points that work out their own handles would do that again, now that what is
        beside them is shorter or gone. So the handles they gave are written down."""
        own = self.shape
        if isinstance(own, Circle):
            return sketch
        places = {id: complex(*at) for id, at in self.solved.points.items()}
        types: dict[str, str] = {}
        bends: dict[tuple[str, str], Spot | None] = {}
        for point in self.old.points:
            if point.id not in (own.start, own.end):
                continue
            is_curve = isinstance(own, Curve)
            if point.type == "symmetric" and is_curve and point.id in still:
                types[point.id] = "smooth"  # Its handles aren't equally long any more.
            if point.type != "automatic" or not (is_curve or point.id not in still):
                continue
            for curve in self.old.shapes:
                if not isinstance(curve, Curve):
                    continue
                for side in ("start", "end"):
                    if getattr(curve, side) == point.id:
                        types[point.id] = "smooth"
                        if curve.id != own.id:
                            bends[curve.id, side] = _handle(
                                handle_of(self.old, places, (curve, side))
                            )
        if not types:
            return sketch
        return sketch.model_copy(
            update={
                "points": [
                    point.model_copy(update={"type": types[point.id]})
                    if point.id in types
                    else point
                    for point in sketch.points
                ],
                "shapes": [
                    shape.model_copy(
                        update={
                            f"{side}_handle": bends[shape.id, side]
                            for side in ("start", "end")
                            if (shape.id, side) in bends
                        }
                    )
                    for shape in sketch.shapes
                ],
            }
        )

    # What refers to them

    def _still_on(self, rule: Constraint, is_split: bool) -> list[Constraint]:
        """What is left of a projected edge isn't all of it, but still lies on it."""
        edge = self.outside.get(rule.items[1])
        name = rule.items[1]
        if edge is None or edge.is_point or isinstance(self.shape, Curve | Conic):
            return []

        def tie(
            id: str, kind: Literal["coincident", "equal"], shape: str
        ) -> Constraint:
            return PairConstraint(id=id, kind=kind, items=(shape, name))

        own, other = self.shape.id, self.new_ids.shape
        first, second = self.new_ids.constraints[2:]
        ties = [tie(rule.id, "coincident", own)]
        if edge.radius is None:
            return [*ties, tie(first, "coincident", other)] if is_split else ties
        # Both have the same center, but each has a size of its own.
        ties.append(tie(first, "equal", own))
        return [*ties, tie(second, "equal", other)] if is_split else ties

    def _constraint_after(
        self,
        rule: Constraint,
        reached: set[str],
        left: Sequence[Line | Arc | Curve | Conic],
    ) -> Constraint | None:
        """The constraint, unless it isn't true any more for what is left.

        Constraints see a line as going on forever, and an arc as its whole circle. So
        most are as true for a part. `reached` is what the ends are held to now.
        """
        own, is_split = self.shape, len(left) == 2
        items = _items_of(rule)
        if own.id not in items:
            return rule
        if isinstance(own, Curve | Conic):
            return self._on_what_is_left(rule, reached, left)
        if isinstance(rule, PolygonConstraint):
            return None
        if isinstance(rule, LevelConstraint):
            # Two parts are only level together if their far ends are.
            return self._about_far_ends(rule) if is_split else rule
        if isinstance(rule, SymmetryConstraint):
            # Something mirrored ends where the other one does.
            return None if own.id in rule.items else rule
        match rule.kind:
            case "midpoint":
                return None
            case "equal":
                return None if isinstance(own, Line) else rule
            case "coincident":
                # A point that it ends at now is on it anyway.
                return None if items & reached else rule
            case _:
                return rule

    def _on_what_is_left(
        self,
        rule: Constraint,
        reached: set[str],
        left: Sequence[Line | Arc | Curve | Conic],
    ) -> Constraint | None:
        """Nothing about a curve goes on past its ends. So what was tied to it stays
        tied to the part where it is, unless that is the piece that goes."""
        own, flat = self.shape, self.flat
        if not isinstance(rule, PairConstraint) or not isinstance(flat, Bent | Bow):
            return None
        other = rule.items[1 if rule.items[0] == own.id else 0]
        if rule.kind not in {"coincident", "tangent"} or other in reached:
            return None
        point = other if other in self.solved.points else self._meeting(other)
        if point:
            found = flat.nearest(complex(*self.solved.points[point]))
        else:
            found = touching(flat, self._shape_of(other))
        if found is None:
            return None
        cuts = self.before, self.after
        for index, part in enumerate(left):
            is_first = cuts[0] is not None and index == 0
            if (
                (cuts[0] and found <= cuts[0].t)
                if is_first
                else (cuts[1] and found >= cuts[1].t)
            ):
                items = tuple(part.id if id == own.id else id for id in rule.items)
                return rule.model_copy(update={"items": items})
        return None

    def _meeting(self, other: str) -> str | None:
        """The point where another curve meets this one, which is an end of either."""
        own = self.shape
        curve = next((it for it in self.old.shapes if it.id == other), None)
        if not isinstance(curve, Curve | Conic) or isinstance(own, Circle):
            return None
        at = self.solved.points
        flats = read_shapes(self.old, self.solved, guides=True)
        for point in (own.start, own.end, curve.start, curve.end):
            spot = complex(*at[point])
            if all(
                abs(flat.at(flat.nearest(spot)) - spot) < TOUCH
                for flat in (flats[own.id], flats[other])
            ):
                return point
        return None

    def _shape_of(self, id: str) -> Flat | None:
        """As it goes on past its ends. Something outside the sketch counts too."""
        shape = next((it for it in self.old.shapes if it.id == id), None)
        points, radii = self.solved.points, self.solved.radii
        if isinstance(shape, Circle | Arc):
            return Round(complex(*points[shape.center]), radii[id], 0, math.tau)
        ends: Sequence[Spot] = ()
        if isinstance(shape, Line):
            ends = points[shape.start], points[shape.end]
        elif id in AXES:
            ends = (0, 0), AXIS_ENDS[AXES[id][1]]
        elif edge := self.outside.get(id):
            if edge.radius is not None:
                return Round(complex(*edge.points[0]), edge.radius, 0, math.tau)
            ends = edge.points
        return (
            Straight(complex(*ends[0]), complex(*ends[1])) if len(ends) == 2 else None
        )

    def _dimension_after(
        self, rule: Dimension, mine: Shape, is_split: bool
    ) -> Dimension | None:
        if self.shape.id not in rule.items:
            return rule
        if isinstance(self.shape, Curve | Conic):
            return None
        if isinstance(self.shape, Line) and len(rule.items) == 1:
            # Its length, which is still the one from far end to far end.
            return self._about_far_ends(rule) if is_split else None
        if rule.label and rule.kind in {"distance", "diameter"}:
            return self._with_label_kept(rule, mine)
        return rule

    def _with_label_kept(self, rule: Dimension, mine: Shape) -> Dimension:
        """Its label counts from the middle of the first of two lines, which moved."""
        old = self.shape
        if not (rule.label and isinstance(old, Line) and isinstance(mine, Line)):
            return rule
        # An axis has no middle, so there it is always that of the line.
        first, *others = sorted(rule.items, key=lambda id: id in SKETCH_AXES)
        if first != old.id or not {*others} <= self.lines | SKETCH_AXES:
            return rule
        cuts = [cut for cut in (self.before, self.after) if cut]
        ends = dict(zip(self.new_ids.points, cuts, strict=False))

        def middle(line: Line) -> complex:
            a, b = (
                ends[id].place if id in ends else complex(*self.solved.points[id])
                for id in (line.start, line.end)
            )
            return (a + b) / 2

        label = complex(*rule.label) + middle(old) - middle(mine)
        return rule.model_copy(update={"label": _spot(label)})

    def _about_far_ends[T: (LevelConstraint, Dimension)](self, rule: T) -> T:
        assert isinstance(self.shape, Line)
        ends = [self.shape.start, self.shape.end]
        return rule.model_copy(update={"items": ends})

    def _follow(
        self, sketch: Sketch, points: Sequence[Point]
    ) -> dict[str, list[list[str]]]:
        """The picked areas under the names they have now, for the steps where any of
        them changed."""
        if not self.picks or self.shape.construction:
            return {}
        radii = dict(self.solved.radii)
        if isinstance(self.flat, Round):
            radii |= {
                self.shape.id: self.flat.radius,
                self.new_ids.shape: self.flat.radius,
            }
        now = Place(
            {**self.solved.points, **{point.id: point.at for point in points}},
            radii,
            self.solved.rhos,
        )
        try:
            before = find_areas(self.old, self.solved)
            after = find_areas(sketch, now)
        except SketchError:
            return {}  # The build says what is wrong.
        found = {
            step: _names_after(before, after, names)
            for step, names in self.picks.items()
        }
        return {step: names for step, names in found.items() if names is not None}


def touching(flat: Bent | Bow, other: Flat | None) -> float | None:
    """Where along a curve something touches it that goes on past its own ends."""
    if isinstance(other, Straight):
        way = other.end - other.start
        found = flat.turns(way)

        def off(t: float) -> float:
            return abs(cross(way, flat.at(t) - other.start)) / abs(way)

    elif isinstance(other, Round):
        feet = flat.feet(other.center)
        found = [it.real for it in feet if abs(it.imag) < 1e-9]

        def off(t: float) -> float:
            return abs(abs(flat.at(t) - other.center) - other.radius)

    else:
        return None
    there = [min(max(t, 0.0), 1.0) for t in found if -1e-6 < t < 1 + 1e-6]
    best = min(there, key=off, default=None)
    return best if best is not None and off(best) < TOUCH else None


def _names_after(
    before: SketchAreas, after: SketchAreas, names: Sequence[Sequence[str]]
) -> list[list[str]] | None:
    """What these areas are called now, or None if that is no different.

    Areas that became one are followed if all of them were picked. If only some were,
    nobody can say what was meant. Those keep their old name, so the step is flagged.
    Raises `SketchError` if that name fits another area now, as nobody would notice.
    """
    into: dict[int, list[int]] = {}
    for index, name in enumerate(names):
        try:
            area = before.find(name)
            if place := before.inside(area):
                into.setdefault(after.at(place), []).append(index)
        except AreaLost:
            continue
    called: list[list[str] | None] = [[*name] for name in names]
    followed: set[int] = set()
    for area, those in into.items():
        parts = {before.find(names[index]) for index in those}
        if not after.is_made_of(area, [before.areas[part].size for part in parts]):
            continue
        followed |= {*those}
        name = after.areas[area].around
        try:
            is_same = len(those) == 1 and after.find(names[those[0]]) == area
        except AreaLost:
            is_same = False
        if is_same:
            continue
        called[those[0]] = [*name]
        for index in those[1:]:
            called[index] = None
    for index, name in enumerate(names):
        if index in followed or not _is_another(before, after, name):
            continue
        raise SketchError(
            f"Without that piece, a solid would be built on a bigger area by the same "
            f"name ({', '.join(name)}). Take that area out of the solid first."
        )
    left = [name for name in called if name is not None]
    return None if left == [[*name] for name in names] else left


def _is_another(before: SketchAreas, after: SketchAreas, name: Sequence[str]) -> bool:
    """Whether this name fits something else after the change."""
    try:
        size = before.areas[before.find(name)].size
        return not after.is_made_of(after.find(name), [size])
    except AreaLost:
        return False


def as_areas(names: Sequence[Sequence[str]]) -> list[Area]:
    return [Area(around=[*name]) for name in names]


def _items_of(rule: Constraint | Dimension) -> set[str]:
    """Everything a constraint or dimension is about."""
    items = {*rule.items}
    if isinstance(rule, SymmetryConstraint):
        items.add(rule.about)
    if isinstance(rule, PolygonConstraint) and rule.center:
        items.add(rule.center)
    return items


def _tied_to(sketch: Sketch, id: str) -> set[str]:
    """All that hangs together with a shape, through shapes and constraints."""
    there = {it.id for it in (*sketch.points, *sketch.shapes)}
    groups = [{shape.id, *points_of(shape)} for shape in sketch.shapes]
    rules = (*sketch.constraints, *sketch.dimensions)
    groups += [_items_of(rule) & there for rule in rules]
    tied = {id}
    while near := [group for group in groups if group & tied]:
        groups = [group for group in groups if not group & tied]
        tied = tied.union(*near)
    return tied


def _write_down(sketch: Sketch, solved: Place, tied: set[str]) -> Sketch:
    """The sketch with these things drawn where they were solved to be. Otherwise they
    could jump, now that less holds them. The rest is left alone, as someone else could
    be changing that."""
    points: list[Point] = []
    for point in sketch.points:
        at = solved.points.get(point.id)
        if point.id in tied and at and abs(complex(*at) - complex(*point.at)) > MOVED:
            point = point.model_copy(update={"at": _spot(complex(*at))})
        points.append(point)
    shapes: list[Shape] = []
    for shape in sketch.shapes:
        if isinstance(shape, Circle) and shape.id in tied:
            radius = solved.radii[shape.id]
            if abs(radius - shape.radius) > MOVED:
                shape = shape.model_copy(update={"radius": round(radius, 6)})
        shapes.append(shape)
    return sketch.model_copy(update={"points": points, "shapes": shapes})


def _spot(place: complex) -> Spot:
    return round(place.real, 6) + 0.0, round(place.imag, 6) + 0.0


def _handle(way: complex) -> Spot | None:
    return _spot(way) if abs(way) >= 1e-6 else None
