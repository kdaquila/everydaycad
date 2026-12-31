"""Makes one point of two ends, and takes a point apart that several shapes share.

The page asks for both by way of `sketch_desk.py`, so this is the only place that knows
how. What names a point elsewhere in the file is in `renaming.py`, and in
`web/src/state/edits.ts`.
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass

from everydaycad import bending
from everydaycad.copying import points_of
from everydaycad.flat import handle_of, lined_up, partner_of
from everydaycad.format_types import (
    Circle,
    Conic,
    Constraint,
    Curve,
    Dimension,
    PairConstraint,
    PolygonConstraint,
    Shape,
    Sketch,
    SymmetryConstraint,
    Variable,
)
from everydaycad.mirroring import keep_mirrored
from everydaycad.motion import look_at, says_nothing_new, try_new
from everydaycad.outside import Outside
from everydaycad.relations import Place, SketchError
from everydaycad.trim import has_jumped, tied_to, write_down

type Rule = Constraint | Dimension

FIELDS = ("start", "end", "center", "corner")
"""Where a shape can have a point."""
TIE = "c1000000"
"""Holds the two ends together while it is tried. No sketch gets this far."""


@dataclass(frozen=True)
class Joined:
    sketch: Sketch
    place: Place
    """Where everything is then."""
    lost: list[str]
    """The constraints and dimensions that went, as they say nothing any more, or
    something twice."""


@dataclass(frozen=True)
class Separated:
    sketch: Sketch
    place: Place
    lost: list[str]
    ends: dict[str, str]
    """The new points, each with the shape that got it."""


def join(
    sketch: Sketch,
    variables: Sequence[Variable],
    outside: Outside,
    kept: str,
    gone: str,
) -> Joined:
    """Bring two ends together, and make them one point, called `kept`. Raises
    `SketchError` if they can't be."""
    _check_ends(sketch, kept, gone)
    ties = [it for it in sketch.constraints if _is_tie(it, kept, gone)]
    before = _with(sketch, [it for it in sketch.constraints if it not in ties])
    tie = PairConstraint(id=TIE, kind="coincident", items=(kept, gone))
    tied = _with(before, [*before.constraints, tie])
    try:
        # What hangs together with them moves just as far as with a constraint.
        place = try_new(tied, [TIE], variables, outside).start
    except SketchError as error:
        others = [it for it in _rules(before) if it.id in error.clashing]
        if TIE not in error.clashing:
            raise
        names = ", ".join(f"{it.id} ({it.kind})" for it in others)
        why = f"This would clash with {names}." if others else "These can't meet."
        raise SketchError(why, [it.id for it in others]) from error
    near = tied_to(tied, kept)
    shown = write_down(_as_shown(before, place), place, near)
    new = _one_type(shown, place, kept, gone)
    new = new.model_copy(
        update={
            "points": [it for it in new.points if it.id != gone],
            "shapes": [_with_point(it, gone, kept) for it in new.shapes],
        }
    )
    rules, sizes = _follow(new, kept, gone)
    new = new.model_copy(update={"constraints": rules, "dimensions": sizes})
    there = look_at(new, variables, outside).start
    if has_jumped(place, there):
        raise SketchError("As one point, these would move the rest of the sketch.")
    new = _without_repeats(new, before, kept, gone, variables, outside)
    left = {it.id for it in _rules(new)}
    lost = [it.id for it in _rules(sketch) if it.id not in left]
    return Joined(new, there, lost)


def separate(
    sketch: Sketch,
    variables: Sequence[Variable],
    outside: Outside,
    point: str,
    new_id: Callable[[], str],
) -> Separated:
    """Give every shape at a point one of its own, in the same spot. The first one
    keeps the point, with all that holds it."""
    uses = _uses(sketch, point)
    if len(uses) < 2:
        raise SketchError(f"Only one line ends at {point}, so there is nothing to do.")
    apart = {shape for shape, _ in uses}
    drawings = {it.id: it.drawing for it in sketch.shapes}
    held = [drawing for shape, _ in uses if (drawing := drawings[shape])]
    if len({*held}) < len(held):
        message = f"{point} is in a drawing that is held as one piece. Let go of it"
        raise SketchError(f"{message} first.")
    place = look_at(sketch, variables, outside).start
    # Less will hold them, and then they would go back to where they were drawn.
    new = write_down(_as_shown(sketch, place), place, tied_to(sketch, point))
    new = _with_own_handles(new, place, [point])
    new = bending.with_type(new, point, "corner")
    ends: dict[str, str] = {}
    points, shapes = [*new.points], {it.id: it for it in new.shapes}
    first = next(it for it in new.points if it.id == point)
    for shape, field in uses[1:]:
        id = new_id()
        ends[id] = shape
        points.append(first.model_copy(update={"id": id}))
        shapes[shape] = shapes[shape].model_copy(update={field: id})
    new = new.model_copy(update={"points": points, "shapes": [*shapes.values()]})
    for id in (point, *ends):
        new = bending.with_type(new, id, bending.type_of(new, id))
    # A polygon goes round from one side to the next.
    new = _with(
        new,
        [
            it
            for it in new.constraints
            if not (isinstance(it, PolygonConstraint) and len(apart & {*it.items}) > 1)
        ],
    )
    try:
        there = look_at(new, variables, outside).start
    except SketchError:
        # Two curves can only be tangent at an end that they share.
        smooth = [
            it
            for it in new.constraints
            if not (it.kind == "tangent" and apart.issuperset(it.items))
        ]
        new = _with(new, smooth)
        there = look_at(new, variables, outside).start
    if has_jumped(place, there):
        raise SketchError("Taken apart, these would move the rest of the sketch.")
    left = {it.id for it in _rules(new)}
    lost = [it.id for it in _rules(sketch) if it.id not in left]
    return Separated(new, there, lost, ends)


def is_end(sketch: Sketch, point: str) -> bool:
    return bool(bending.ends_at(sketch, point))


def _check_ends(sketch: Sketch, a: str, b: str) -> None:
    if a == b:
        raise SketchError("These are one point already.")
    for id in (a, b):
        if not is_end(sketch, id):
            raise SketchError(f"{id} isn't the end of a line, arc, curve or conic.")
    for shape in sketch.shapes:
        if isinstance(shape, Curve) or not {a, b} <= {*points_of(shape)}:
            continue  # A curve can end where it starts.
        if not isinstance(shape, Circle) and {a, b} == {shape.start, shape.end}:
            called = "conic curve" if isinstance(shape, Conic) else shape.kind
            these = f"the two ends of one {called}"
        else:
            these = f"both points of the same {shape.kind}"
        raise SketchError(f"These are {these}, so they can't be one point.")


def _is_tie(rule: Constraint, a: str, b: str) -> bool:
    return rule.kind == "coincident" and {*rule.items} == {a, b}


def _with(sketch: Sketch, constraints: list[Constraint]) -> Sketch:
    return sketch.model_copy(update={"constraints": constraints})


def _rules(sketch: Sketch) -> list[Rule]:
    return [*sketch.constraints, *sketch.dimensions]


def _complex(place: Place) -> dict[str, complex]:
    return {id: complex(*at) for id, at in place.points.items()}


def _as_shown(sketch: Sketch, place: Place) -> Sketch:
    """With the handles that curves have there, not those that were written."""
    return keep_mirrored(lined_up(sketch, place), _complex(place))


def _uses(sketch: Sketch, point: str) -> list[tuple[str, str]]:
    """The shapes that are drawn with a point, and what it is to each."""
    return [
        (shape.id, field)
        for shape in sketch.shapes
        for field in FIELDS
        if getattr(shape, field, None) == point
    ]


def _with_point(shape: Shape, old: str, new: str) -> Shape:
    swaps = {it: new for it in FIELDS if getattr(shape, it, None) == old}
    return shape.model_copy(update=swaps) if swaps else shape


# What curves do there


def _with_own_handles(sketch: Sketch, place: Place, points: Sequence[str]) -> Sketch:
    """Write down the handles that automatic points had worked out."""
    there, new = _complex(place), sketch
    for point in points:
        for shape, side in bending.ends_at(sketch, point):
            if isinstance(shape, Curve):
                handle = handle_of(sketch, there, (shape, side))
                now = bending.curve_in(new, shape.id)
                new = bending.with_shape(new, bending.with_handle(now, side, handle))
    return new


def _partners(sketch: Sketch, points: Sequence[str]) -> dict[tuple[str, str], str]:
    """What goes on from each end at these points, where that is one thing."""
    return {
        (shape.id, side): partner[0].id
        for point in points
        for shape, side in bending.ends_at(sketch, point)
        if (partner := partner_of(sketch, (shape, side)))
    }


def _one_type(sketch: Sketch, place: Place, kept: str, gone: str) -> Sketch:
    """The type that both have as one point. Curves look as they did. Where a pair that
    went on smoothly is still a pair, such as with a construction line that ends there
    now, it goes on doing so. Two that only meet now make a corner."""
    after = sketch.model_copy(
        update={"shapes": [_with_point(it, gone, kept) for it in sketch.shapes]}
    )
    pairs = {id: _partners(sketch, [id]) for id in (kept, gone)}
    types = {bending.type_of(sketch, id) for id, pair in pairs.items() if pair}
    if len(types) == 1 and _partners(after, [kept]) == pairs[kept] | pairs[gone]:
        [type] = types
    else:
        sketch = _with_own_handles(sketch, place, [kept, gone])
        sketch = bending.with_type(sketch, kept, "corner")
        sketch = bending.with_type(sketch, gone, "corner")
        is_bent = {bending.type_of(sketch, id) for id in (kept, gone)} != {"corner"}
        type = "free" if is_bent else "corner"
    return bending.with_type(sketch, kept, type)


# What was held


def _follow(
    sketch: Sketch, kept: str, gone: str
) -> tuple[list[Constraint], list[Dimension]]:
    """The constraints and dimensions about the point that stays, without those that
    are about nothing any more, and those that are there twice."""
    ends = {
        shape.id: {shape.start, shape.end}
        for shape in sketch.shapes
        if not isinstance(shape, Circle)
    }

    def follow[T: (Constraint, Dimension)](rules: Sequence[T]) -> list[T]:
        found: list[T] = []
        seen: list[object] = []
        for rule in rules:
            new = _about(rule, kept, gone)
            if new is None or (
                new.kind == "coincident"
                and any(kept in ends.get(id, ()) for id in new.items if id != kept)
                and kept in new.items
            ):
                continue
            if (
                new.kind == "midpoint"
                and new.items[0] == kept
                and kept in ends.get(new.items[1], ())
            ):
                message = "One of these is held in the middle of a line that ends "
                raise SketchError(f"{message}at the other.", [rule.id])
            says = _said(new)
            if kept in new.items and says in seen:
                continue
            seen.append(says)
            found.append(new)
        return found

    rules = [_on_the_line(it, kept, gone) for it in sketch.constraints]
    return follow(rules), follow(sketch.dimensions)


def _on_the_line(rule: Constraint, kept: str, gone: str) -> Constraint:
    """What is its own mirror image is on the line."""
    if isinstance(rule, SymmetryConstraint) and {*rule.items} == {kept, gone}:
        items = (kept, rule.about)
        return PairConstraint(id=rule.id, kind="coincident", items=items)
    return rule


def _about[T: (Constraint, Dimension)](rule: T, kept: str, gone: str) -> T | None:
    if isinstance(rule, PolygonConstraint):
        is_ours = rule.center == gone
        return rule.model_copy(update={"center": kept}) if is_ours else rule
    if gone not in rule.items:
        return rule
    items = [kept if it == gone else it for it in rule.items]
    if len(items) == 2 and items[0] == items[1]:
        return None
    return rule.model_copy(update={"items": type(rule.items)(items)})


def _said(rule: Rule) -> object:
    """What a constraint or dimension says, the same for two that say the same."""
    is_ordered = rule.kind in {"midpoint", "projected", "polygon"}
    items = tuple(rule.items) if is_ordered else frozenset(rule.items)
    if isinstance(rule, Dimension):
        return rule.kind, items, rule.value, rule.reverse, rule.side
    if isinstance(rule, PairConstraint):
        return rule.kind, items, rule.side, rule.toward, rule.touches
    return rule.kind, items, getattr(rule, "about", None)


def _without_repeats(
    sketch: Sketch,
    before: Sketch,
    kept: str,
    gone: str,
    variables: Sequence[Variable],
    outside: Outside,
) -> Sketch:
    """Without what is held by the rest, now that the two are one point. Something that
    said nothing new before that already stays, and so does a size with a formula, as
    that can change."""
    # Two arcs with one center have the same radius once they share an end.
    ours = {kept, *(shape for shape, _ in _uses(sketch, kept))}
    mine = [
        rule
        for rule in _rules(sketch)
        if not ours.isdisjoint(rule.items)
        and not (isinstance(rule, Dimension) and isinstance(rule.value, str))
        and rule.kind != "polygon"
    ]
    for rule in mine:
        if not says_nothing_new(sketch, [rule.id], variables, outside):
            continue
        if says_nothing_new(before, [rule.id], variables, outside):
            continue
        sketch = sketch.model_copy(
            update={
                "constraints": [it for it in sketch.constraints if it.id != rule.id],
                "dimensions": [it for it in sketch.dimensions if it.id != rule.id],
            }
        )
    return sketch
