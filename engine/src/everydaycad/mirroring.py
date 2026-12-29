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
from everydaycad.flat import SIDES, Side, handle_of, partner_of, point_of, unit
from everydaycad.format_types import (
    Arc,
    Circle,
    Conic,
    Curve,
    Line,
    PairConstraint,
    Shape,
    Size,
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
    mirror image, such as a circle around a point on the line, stays as it is, and so
    does what has its image there already. Raises `SketchError` if there is nothing
    else.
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
    there_already: dict[str, str] = {}
    for shape in chosen:
        # Its own image comes before one that lies on top of it.
        for other in (shape, *sketch.shapes):
            if shape.construction != other.construction:
                continue
            pairs = _is_image(sketch, places, mirror, shape, other)
            if pairs is not None:
                there_already[shape.id] = other.id
                for point, twin in pairs.items():
                    twins.setdefault(point, twin)
                break
    copied = [shape for shape in chosen if shape.id not in there_already]
    alone = [
        point.id
        for point in sketch.points
        if point.id in items and point.id not in twins
    ]
    if not copied and not alone:
        raise SketchError("The mirror image of this is there already.")
    needed = {*alone, *(point for shape in copied for point in points_of(shape))}

    for point in [point for point in sketch.points if point.id in needed]:
        if point.id in twins:
            continue
        there = mirror.place(places[point.id])
        at = round(there.real, 6) + 0.0, round(there.imag, 6) + 0.0
        twins[point.id] = new_id("p")
        sketch.points.append(point.model_copy(update={"id": twins[point.id], "at": at}))
    ids = {id: twins[id] for id in twins if id in needed or id in items}
    ids |= there_already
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
    # What it mirrors is held to it, so it is no drawing by itself.
    update: dict[str, object] = {"id": id, "name": None, "drawing": None}
    if isinstance(shape, Circle | Arc):
        update["center"] = twins[shape.center]
    if isinstance(shape, Conic):
        update["corner"] = twins[shape.corner]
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


def _is_image(
    sketch: Sketch, places: Places, mirror: Mirror, shape: Shape, other: Shape
) -> dict[str, str] | None:
    """Which points of the second shape are those of the first in the mirror, if the
    second is its mirror image."""

    def is_same(a: str, b: str) -> bool:
        return abs(mirror.place(places[a]) - places[b]) < 2 * ON

    match shape, other:
        case Circle(), Circle():
            is_alike = abs(shape.radius - other.radius) < 2 * ON
            pairs = {shape.center: other.center}
            return pairs if is_alike and is_same(shape.center, other.center) else None
        case Arc(), Arc():
            pairs = {
                shape.center: other.center,
                shape.start: other.end,
                shape.end: other.start,
            }
            return pairs if all(is_same(*pair) for pair in pairs.items()) else None
        case (Line(), Line()) | (Curve(), Curve()):
            for ends in ((other.start, other.end), (other.end, other.start)):
                pairs = [(shape.start, ends[0]), (shape.end, ends[1])]
                if not all(is_same(*pair) for pair in pairs):
                    continue
                if isinstance(shape, Curve):
                    sides = SIDES if ends[0] == other.start else SIDES[::-1]
                    if any(
                        abs(
                            mirror.handle(handle_of(sketch, places, (shape, mine)))
                            - handle_of(sketch, places, (other, side))
                        )
                        >= 2 * ON
                        for mine, side in zip(SIDES, sides, strict=True)
                    ):
                        continue
                return dict(pairs)
            return None
        case Conic(), Conic():
            if not _is_same_rho(shape.rho, other.rho):
                return None
            for ends in ((other.start, other.end), (other.end, other.start)):
                points = shape.start, shape.end, shape.corner
                there = dict(zip(points, (*ends, other.corner), strict=True))
                if all(is_same(*pair) for pair in there.items()):
                    return there
            return None
        case _:
            return None


def _is_same_rho(a: Size, b: Size) -> bool:
    if isinstance(a, str) or isinstance(b, str):
        return a == b
    return abs(a - b) <= 1e-6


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
    projected = [it.items[0] for it in sketch.constraints if it.kind == "projected"]
    sketch = _keep_conics(keep_projected(sketch, places), lead, projected)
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
            is_back = a != rule.items[0]
            sketch = _made_alike(sketch, places, mirror, a, b, is_back)
    if not lead:
        return sketch
    # A line beside the original can hold a handle that was pulled on the other side.
    # The next time nothing leads, and that shouldn't change anything.
    return keep_mirrored(bending.settle(sketch, places), places)


def _keep_conics(
    sketch: Sketch, lead: Collection[str], projected: Collection[str]
) -> Sketch:
    """Give every conic that mirrors another one its rho, in the same way. One that is
    projected always has that of its edge."""
    rho = {it.id: it.rho for it in sketch.shapes if isinstance(it, Conic)}
    waiting = [
        rule.items
        for rule in sketch.constraints
        if isinstance(rule, SymmetryConstraint) and rho.keys() >= {*rule.items}
    ]
    if not waiting:
        return sketch
    now, done = dict(rho), {*lead, *projected}
    while waiting:
        a, b = next((it for it in waiting if done & {*it}), waiting[0])
        waiting.remove((a, b))
        if (b in done and a not in done) or (b in projected and a not in projected):
            a, b = b, a
        done |= {a, b}
        if b not in projected:
            now[b] = now[a]
    if now == rho:
        return sketch
    shapes = [
        it.model_copy(update={"rho": now[it.id]}) if isinstance(it, Conic) else it
        for it in sketch.shapes
    ]
    return sketch.model_copy(update={"shapes": shapes})


def leading(sketch: Sketch, id: str, side: Side) -> list[str]:
    """What leads after one handle was pulled: its curve, and the one across the point,
    unless that is the mirror image."""
    curve = bending.curve_in(sketch, id)
    partner = partner_of(sketch, (curve, side))
    if partner is None or any(
        rule.kind == "symmetric" and {*rule.items} == {id, partner[0].id}
        for rule in sketch.constraints
    ):
        return [id]
    return [id, partner[0].id]


def _made_alike(
    sketch: Sketch, places: Places, mirror: Mirror, a: str, b: str, is_back: bool
) -> Sketch:
    """Give b the handles of a. `is_back` if a is the image of b."""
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
        if is_back and types[here] == "automatic":
            wanted = None  # What the image has written there was only worked out.
        elif wanted is None and types[here] == "automatic":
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
        if wanted and types[here] in bending.IN_LINE and here != there:
            sketch = _line_up(sketch, b, other, wanted)
    return sketch


def _line_up(sketch: Sketch, id: str, side: Side, handle: complex) -> Sketch:
    """Keep the curve across the point in line with this handle."""
    curve = bending.curve_in(sketch, id)
    partner = partner_of(sketch, (curve, side))
    if partner is None or not isinstance(partner[0], Curve) or partner[0].id == id:
        return sketch
    now = bending.own_handle(partner) or -handle
    is_even = bending.type_of(sketch, point_of(partner)) == "symmetric"
    wanted = unit(handle) * -(abs(handle) if is_even else abs(now))
    if not _is_off(partner[0], partner[1], wanted):
        return sketch
    return bending.with_shape(
        sketch, bending.with_handle(partner[0], partner[1], wanted)
    )


def _is_off(curve: Curve, side: Side, wanted: complex | None) -> bool:
    now = bending.own_handle((curve, side))
    if now is None or wanted is None:
        return now is not wanted
    return abs(now - wanted) > SAME
