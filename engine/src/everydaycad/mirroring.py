"""Mirrors shapes of a sketch across a line, and keeps curves like their mirror image.

Constraints hold the points of the copy. Nothing solves the handles of a curve, so those
are written down again whenever something moved. The same as
`web/src/sketch/mirroring.ts`, which `edits.python.test.ts` checks. A place is x + yi
here, as in `flat.py`.
"""

from collections.abc import Callable, Collection, Mapping
from dataclasses import dataclass

from everydaycad import bending
from everydaycad.copying import points_of
from everydaycad.flat import SIDES, Side, handle_of, unit
from everydaycad.format_types import (
    Arc,
    Circle,
    Curve,
    Line,
    PairConstraint,
    Shape,
    Sketch,
    SymmetryConstraint,
)
from everydaycad.projecting import keep_projected
from everydaycad.relations import AXIS_ENDS, ORIGIN, SketchError, segments

type Places = Mapping[str, complex]

FIXED = {ORIGIN: 0j} | {id: complex(*at) for id, at in AXIS_ENDS.items()}

ON = 1e-4  # mm, how near the line a point counts as on it
SAME = 1e-5  # mm, how far a handle can be off before it is written down again


@dataclass(frozen=True)
class Mirror:
    """An endless line to mirror across."""

    at: complex
    way: complex
    """With a length of 1."""

    def place(self, place: complex) -> complex:
        return self.at + self.handle(place - self.at)

    def handle(self, handle: complex) -> complex:
        return self.way * self.way * handle.conjugate()

    def off(self, place: complex) -> float:
        return abs(self.place(place) - place) / 2


def mirror_across(sketch: Sketch, places: Places, about: str) -> Mirror | None:
    """The line with this id, an axis, or an edge outside that `places` has too. None if
    it isn't there or has no length."""
    ends = segments(sketch).get(about, (f"{about}|0", f"{about}|1"))
    start, end = (FIXED.get(id, places.get(id)) for id in ends)
    if start is None or end is None or not unit(end - start):
        return None
    return Mirror(start, unit(end - start))


# Making a copy


def add_mirrored(
    sketch: Sketch,
    places: Places,
    items: Collection[str],
    about: str,
    new_id: Callable[[str], str],
) -> dict[str, str]:
    """Add the mirror image of these points and shapes, and hold it there. Gives back
    the new id for each old one.

    Points on the line are in both, so what is open there gets closed. What is its own
    mirror image, such as a circle around a point on the line, stays as it is. Raises
    `SketchError` if there is nothing else.
    """
    mirror = mirror_across(sketch, places, about)
    if mirror is None:
        raise SketchError("That line can't be found, or has no length.")
    chosen = [shape for shape in sketch.shapes if shape.id in items]
    twins = {
        point.id: point.id
        for point in sketch.points
        if mirror.off(places[point.id]) < ON
    }
    own = [shape for shape in chosen if _is_own_image(sketch, places, mirror, shape)]
    for shape in own:
        if not isinstance(shape, Circle):
            twins.setdefault(shape.start, shape.end)
            twins.setdefault(shape.end, shape.start)
    copied = [shape for shape in chosen if shape not in own]
    alone = [
        point.id
        for point in sketch.points
        if point.id in items and point.id not in twins
    ]
    if not copied and not alone:
        raise SketchError("This is its own mirror image across that line.")
    needed = {*alone, *(point for shape in copied for point in points_of(shape))}

    for point in [point for point in sketch.points if point.id in needed]:
        if point.id in twins:
            continue
        there = mirror.place(places[point.id])
        at = round(there.real, 6) + 0.0, round(there.imag, 6) + 0.0
        twins[point.id] = new_id("p")
        sketch.points.append(point.model_copy(update={"id": twins[point.id], "at": at}))
    ids = {id: twins[id] for id in twins if id in needed or id in items}
    ids |= {shape.id: shape.id for shape in own}
    for shape in copied:
        ids[shape.id] = new_id(shape.id.rstrip("0123456789"))
        sketch.shapes.append(_image(shape, ids[shape.id], twins, mirror))

    held: set[str] = set()

    def hold(a: str, b: str) -> None:
        sketch.constraints.append(
            SymmetryConstraint(
                id=new_id("c"), kind="symmetric", items=(a, b), about=about
            )
        )

    for shape in copied:
        if not isinstance(shape, Line):
            hold(shape.id, ids[shape.id])
            held.update(points_of(shape))
    on_line = _held_on(sketch, about)
    for point in [point.id for point in sketch.points if point.id in needed]:
        twin = twins[point]
        if point in held:
            continue
        if twin != point:
            hold(point, twin)
            held.update((point, twin))
        elif point not in on_line:
            sketch.constraints.append(
                PairConstraint(id=new_id("c"), kind="coincident", items=(point, about))
            )
    _free_where_bent(sketch, places, mirror, {id for id in needed if twins[id] == id})
    return ids


def _image(shape: Shape, id: str, twins: Mapping[str, str], mirror: Mirror) -> Shape:
    update: dict[str, object] = {"id": id, "name": None}
    if isinstance(shape, Circle | Arc):
        update["center"] = twins[shape.center]
    if not isinstance(shape, Circle):
        ends = twins[shape.start], twins[shape.end]
        # Arcs go counter-clockwise, so in the mirror they start at the other end.
        update["start"], update["end"] = ends[::-1] if isinstance(shape, Arc) else ends
    copy = shape.model_copy(update=update)
    if isinstance(shape, Curve) and isinstance(copy, Curve):
        for side in SIDES:
            own = bending.own_handle((shape, side))
            mirrored = None if own is None else mirror.handle(own)
            copy = bending.with_handle(copy, side, mirrored)
    return copy


def _is_own_image(sketch: Sketch, places: Places, mirror: Mirror, shape: Shape) -> bool:
    def is_same(a: str, b: str) -> bool:
        return abs(mirror.place(places[a]) - places[b]) < 2 * ON

    if isinstance(shape, Circle):
        return is_same(shape.center, shape.center)
    is_turned = is_same(shape.start, shape.end) and is_same(shape.end, shape.start)
    if isinstance(shape, Arc):
        return is_turned and is_same(shape.center, shape.center)
    is_along = is_same(shape.start, shape.start) and is_same(shape.end, shape.end)
    if isinstance(shape, Line):
        return is_turned or is_along
    out, back = (handle_of(sketch, places, (shape, side)) for side in SIDES)
    first = is_along and abs(mirror.handle(out) - out) < 2 * ON
    if first and abs(mirror.handle(back) - back) < 2 * ON:
        return True
    return is_turned and abs(mirror.handle(out) - back) < 2 * ON


def _held_on(sketch: Sketch, about: str) -> set[str]:
    """The points that are on this line anyway."""
    held = set(segments(sketch).get(about, ()))
    for rule in sketch.constraints:
        if rule.kind in {"coincident", "midpoint"} and about in rule.items:
            held.update(rule.items)
    return held


def _free_where_bent(
    sketch: Sketch, places: Places, mirror: Mirror, shared: set[str]
) -> None:
    """A curve that doesn't cross the line squarely can't go on smoothly into its mirror
    image. It keeps its shape, and the point there becomes a free one."""
    for point in sketch.points:
        if point.id not in shared or point.type not in bending.IN_LINE:
            continue
        for shape, side in bending.ends_at(sketch, point.id):
            if isinstance(shape, Curve):
                handle = handle_of(sketch, places, (shape, side))
                if abs(mirror.handle(handle) + handle) > SAME:
                    point.type = "free"


# Keeping curves alike


def keep_mirrored(sketch: Sketch, places: Places, lead: Collection[str] = ()) -> Sketch:
    """Give every curve that mirrors another one the handles and types of points that
    go with it. The first of the two leads, unless only the second is in `lead`.

    `places` can have what is outside too, as `|0` and `|1`. A curve that is mirrored
    across anything else keeps the handles that it has. The handles of what is projected
    come from its edge, and that leads too.
    """
    sketch = keep_projected(sketch, places)
    projected = [it.items[0] for it in sketch.constraints if it.kind == "projected"]
    curves = {shape.id for shape in sketch.shapes if isinstance(shape, Curve)}
    waiting = [
        rule
        for rule in sketch.constraints
        if isinstance(rule, SymmetryConstraint) and curves.issuperset(rule.items)
    ]
    done = {*lead, *projected}
    while waiting:
        # One that is right already comes first, so that it reaches all of a row.
        rule = next((it for it in waiting if done & {*it.items}), waiting[0])
        waiting.remove(rule)
        a, b = rule.items
        if b in done and a not in done:
            a, b = b, a
        done |= {a, b}
        if mirror := mirror_across(sketch, places, rule.about):
            sketch = _made_alike(sketch, places, mirror, a, b)
    # The next time nothing leads, and that shouldn't change anything.
    return keep_mirrored(sketch, places) if lead else sketch


def _made_alike(
    sketch: Sketch, places: Places, mirror: Mirror, a: str, b: str
) -> Sketch:
    first, second = bending.curve_in(sketch, a), bending.curve_in(sketch, b)
    image = mirror.place(places[first.start])
    start, end = (places[id] for id in (second.start, second.end))
    is_crossed = abs(image - end) < abs(image - start)
    types = {point.id: point.type for point in sketch.points}
    for side in SIDES:
        first, second = bending.curve_in(sketch, a), bending.curve_in(sketch, b)
        other: Side = bending.far_side(side) if is_crossed else side
        here = first.start if side == "start" else first.end
        there = second.start if other == "start" else second.end
        handle = bending.own_handle((first, side))
        if here == there and types[here] in bending.IN_LINE and handle:
            # It is joined to its mirror image, and goes straight across the line.
            handle = (handle - mirror.handle(handle)) / 2
            if abs(handle) < bending.NOTHING:
                sketch = bending.with_type(sketch, here, "free")
                handle = bending.own_handle((first, side))
            elif _is_off(first, side, handle):
                sketch = bending.with_shape(
                    sketch, bending.with_handle(first, side, handle)
                )
                second = bending.curve_in(sketch, b)
        if types[there] != types[here]:
            sketch = bending.with_type(sketch, there, types[here])
        wanted = None if handle is None else mirror.handle(handle)
        if wanted is None and types[here] == "automatic":
            # What is worked out goes by the line beside it, which may not be mirrored.
            bare = bending.with_handle(second, other, None)
            trial = bending.with_shape(sketch, bare)
            worked = mirror.handle(handle_of(trial, places, (first, side)))
            if abs(handle_of(trial, places, (bare, other)) - worked) > SAME:
                wanted = worked
        if _is_off(second, other, wanted):
            sketch = bending.with_shape(
                sketch, bending.with_handle(second, other, wanted)
            )
    return sketch


def _is_off(curve: Curve, side: Side, wanted: complex | None) -> bool:
    now = bending.own_handle((curve, side))
    if now is None or wanted is None:
        return now is not wanted
    return abs(now - wanted) > SAME
