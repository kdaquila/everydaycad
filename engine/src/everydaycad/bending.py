"""Changes what lines and curves do at a point: its type, their handles, and whether a
line is straight.

The same as `web/src/sketch/tools/editing/reshape.ts`, which `edits.python.test.ts`
checks. Every function gives back a new sketch. `places` is where its points really are,
as solved, with x + yi for a place, as in `flat.py`.
"""

from collections.abc import Mapping
from typing import Literal

from everydaycad.flat import (
    REACH,
    SIDES,
    End,
    Side,
    handle_of,
    partner_of,
    point_of,
    unit,
    way_out,
)
from everydaycad.format_types import Circle, Curve, Line, Shape, Sketch
from everydaycad.relations import SketchError, is_tied, without_polygon

type Places = Mapping[str, complex]
type PointType = Literal["corner", "automatic", "symmetric", "smooth", "free"]

NOTHING = 1e-6  # mm. Shorter than this is no length at all.
SHORTEST = 0.02
"""How short a handle beside a straight line can get, as a part of the way to the other
end."""
IN_LINE = {"symmetric", "smooth"}


def with_shape(sketch: Sketch, new: Shape) -> Sketch:
    shapes = [new if shape.id == new.id else shape for shape in sketch.shapes]
    return sketch.model_copy(update={"shapes": shapes})


def with_type(sketch: Sketch, id: str, type: PointType) -> Sketch:
    points = [
        point.model_copy(update={"type": type}) if point.id == id else point
        for point in sketch.points
    ]
    return sketch.model_copy(update={"points": points})


def with_handle(curve: Curve, side: Side, handle: complex | None) -> Curve:
    at = None
    if handle is not None and abs(handle) >= NOTHING:
        at = round(handle.real, 6) + 0.0, round(handle.imag, 6) + 0.0
    return curve.model_copy(update={f"{side}_handle": at})


def far_side(side: Side) -> Side:
    return "end" if side == "start" else "start"


def ends_at(sketch: Sketch, point: str) -> list[End]:
    """Every line, arc and curve that ends at a point."""
    return [
        (shape, side)
        for shape in sketch.shapes
        if not isinstance(shape, Circle)
        for side in SIDES
        if point_of((shape, side)) == point
    ]


def joined_at(sketch: Sketch, a: str, b: str) -> str | None:
    """The point where a curve and one other thing meet, and nothing else does. There a
    handle can keep the two smooth, so that takes no constraint."""
    shapes = {shape.id: shape for shape in sketch.shapes}
    for id, other in ((a, b), (b, a)):
        curve = shapes.get(id)
        if not isinstance(curve, Curve):
            continue
        for side in SIDES:
            partner = partner_of(sketch, (curve, side))
            if partner and partner[0].id == other:
                return point_of((curve, side))
    return None


def type_of(sketch: Sketch, id: str) -> PointType:
    """One that is a corner can still have handles, from another program."""
    type = next(point.type for point in sketch.points if point.id == id)
    if type != "corner":
        return type
    has_handle = any(own_handle(end) is not None for end in ends_at(sketch, id))
    return "free" if has_handle else "corner"


def own_handle(end: End) -> complex | None:
    """The handle that is written down, if any."""
    shape, side = end
    if not isinstance(shape, Curve):
        return None
    own = shape.start_handle if side == "start" else shape.end_handle
    return None if own is None else complex(*own)


def span_of(places: Places, end: End) -> float:
    """How far it is from one end to the other, in a straight line."""
    return abs(places[end[0].end] - places[end[0].start])


def _automatic(sketch: Sketch, places: Places, end: End) -> complex:
    """The handle that an automatic point would give a curve."""
    shape, side = end
    assert isinstance(shape, Curve)
    bare = with_handle(shape, side, None)
    asked = with_shape(with_type(sketch, point_of(end), "automatic"), bare)
    return handle_of(asked, places, (bare, side))


def _with_length(way: complex, length: float) -> complex:
    return unit(way) * length


def _shape(sketch: Sketch, id: str) -> Shape:
    return next(shape for shape in sketch.shapes if shape.id == id)


def curve_in(sketch: Sketch, id: str) -> Curve:
    found = _shape(sketch, id)
    assert isinstance(found, Curve)
    return found


def _is_held(sketch: Sketch, id: str) -> bool:
    """A side of a polygon can be changed by itself, and then it isn't a polygon any
    more, so that doesn't stand in the way."""
    return is_tied(without_polygon(sketch, id), id)


def _is_shaped(sketch: Sketch, id: str) -> bool:
    """Whether something holds the shape of a curve. A mirror image just follows."""
    rules = [rule for rule in sketch.constraints if rule.kind != "symmetric"]
    return is_tied(sketch.model_copy(update={"constraints": rules}), id)


def _to_curve(sketch: Sketch, line: Line) -> Sketch:
    curve = Curve(
        id=line.id,
        name=line.name,
        drawing=line.drawing,
        kind="curve",
        start=line.start,
        end=line.end,
        construction=line.construction,
    )
    return with_shape(without_polygon(sketch, line.id), curve)


def _to_line(sketch: Sketch, curve: Curve) -> Sketch:
    line = Line(
        id=curve.id,
        name=curve.name,
        drawing=curve.drawing,
        kind="line",
        start=curve.start,
        end=curve.end,
        construction=curve.construction,
    )
    return with_shape(sketch, line)


def _bend_at(sketch: Sketch, places: Places, line: Line, point: str) -> Sketch:
    """Bend a line at this point. If its other end is smooth, it goes on from what is
    there."""
    bent = _to_curve(sketch, line)
    side: Side = "end" if line.start == point else "start"
    curve = curve_in(bent, line.id)
    end = curve, side
    partner = partner_of(bent, end)
    if partner is None:
        return bent
    type = type_of(bent, point_of(end))
    handle = _smooth_handle(bent, places, type, partner, span_of(places, end))
    return with_shape(bent, with_handle(curve, side, handle))


def straighten_at(sketch: Sketch, id: str) -> Sketch:
    """Turn curves that nothing bends any more into lines, among those at this point."""
    new = sketch
    for shape, _ in ends_at(sketch, id):
        if not isinstance(shape, Curve) or shape.start_handle or shape.end_handle:
            continue
        ends = shape.start, shape.end
        is_bent = any(type_of(sketch, end) == "automatic" for end in ends)
        if not is_bent and not is_tied(sketch, shape.id):
            new = _to_line(new, shape)
    return new


def _smooth_handle(
    sketch: Sketch, places: Places, type: PointType, partner: End, span: float
) -> complex:
    """The handle that makes a curve go on smoothly from what is on the other side of
    its end."""
    if type not in IN_LINE:
        return 0
    if not isinstance(partner[0], Curve):
        return -way_out(places, partner) * span * REACH
    return -handle_of(sketch, places, partner)


def settle(sketch: Sketch, places: Places) -> Sketch:
    """Keep the handles in line at points that say so, after something beside them
    moved."""
    new = sketch
    for point in sketch.points:
        if point.type not in IN_LINE:
            continue
        for end in ends_at(new, point.id):
            handle, partner = own_handle(end), partner_of(new, end)
            if handle is None or partner is None or isinstance(partner[0], Curve):
                continue
            curve, side = end
            assert isinstance(curve, Curve)
            turned = _with_length(-way_out(places, partner), abs(handle))
            if abs(turned) > NOTHING and abs(turned - handle) > 1e-5:
                new = with_shape(new, with_handle(curve, side, turned))
    return new


def set_handle(
    sketch: Sketch, places: Places, id: str, side: Side, to: complex
) -> Sketch:
    """Move one handle. What the one across the point does follows from the point's
    type."""
    curve = _shape(sketch, id)
    if not isinstance(curve, Curve):
        raise SketchError(f"{id} isn't a curve, so it has no handles. Bend it first.")
    end = curve, side
    point, partner = point_of(end), partner_of(sketch, end)
    was = type_of(sketch, point)
    new = with_shape(sketch, with_handle(curve, side, to))
    if was in {"corner", "free"}:
        return with_type(new, point, "free")
    if abs(to) < NOTHING:
        message = f"The handles at {point} are in line, so they need a length."
        raise SketchError(f'{message} Make the point "free" first.')
    # Pulling at a handle that was worked out makes it your own. It stays in line.
    typed = with_type(new, point, "smooth") if was == "automatic" else new
    if partner is None:
        return typed
    if not isinstance(partner[0], Curve):
        # A straight line or arc holds the direction, so only the length follows.
        way = -way_out(places, partner)
        least = span_of(places, end) * SHORTEST
        along = max(to.real * way.real + to.imag * way.imag, least)
        return with_shape(typed, with_handle(curve, side, _with_length(way, along)))
    was_long = abs(handle_of(sketch, places, partner))
    length = abs(to) if was == "symmetric" else was_long
    # With both ends of one curve at this point, the one that was just set has to stay.
    across = partner[0]
    if across.id == id:
        across = with_handle(curve, side, to)
    other = with_handle(across, partner[1], _with_length(to, -length))
    return with_shape(typed, other)


def set_type(sketch: Sketch, places: Places, id: str, type: PointType) -> Sketch:
    """Give a point another type. Lines beside it become curves if it needs that."""
    ends = ends_at(sketch, id)
    if not any(isinstance(shape, Line | Curve) for shape, _ in ends):
        raise SketchError(f"No line or curve ends at {id}, so it has no type.")
    if type == type_of(sketch, id):
        return sketch
    bendable = {
        shape.id
        for shape, _ in ends
        if isinstance(shape, Line) and not _is_held(sketch, shape.id)
    }
    for shape, _ in ends:
        if isinstance(shape, Curve) and _is_shaped(sketch, shape.id):
            message = f"A constraint or dimension holds {shape.id}, a curve at {id}."
            raise SketchError(f"{message} Take that out first.")
    if type != "corner":
        if type != "free" and len(ends) > 2:
            raise SketchError(f"More than two lines meet at {id}, so none go on.")
        if not bendable and not any(isinstance(shape, Curve) for shape, _ in ends):
            message = f"A constraint or dimension keeps the lines at {id} straight."
            raise SketchError(f"{message} Take that out first.")
    new = sketch
    if type in {"corner", "automatic"}:
        for shape, side in ends:
            now = _shape(new, shape.id)
            if isinstance(now, Curve):
                new = with_shape(new, with_handle(now, side, None))
            elif type == "automatic" and isinstance(now, Line) and now.id in bendable:
                new = _bend_at(new, places, now, id)
        return straighten_at(with_type(new, id, type), id)

    # Start from the handles there are, or else from what an automatic point would do.
    for shape, _ in ends:
        now = _shape(new, shape.id)
        if isinstance(now, Line) and now.id in bendable:
            new = _bend_at(new, places, now, id)
    curves = [end for end in ends_at(new, id) if isinstance(end[0], Curve)]
    handles: list[complex] = []
    for end in curves:
        handle = handle_of(new, places, end)
        if abs(handle) <= NOTHING:
            handle = _automatic(new, places, end)
        if abs(handle) <= NOTHING:
            handle = way_out(places, end) * span_of(places, end) * REACH
        handles.append(handle)
    if type != "free" and len(handles) > 1:
        a, b = handles[:2]
        way = unit(a) - unit(b)
        middle = (abs(a) + abs(b)) / 2
        # Two that point the same way have nothing between them, so the first leads.
        lead = a if abs(way) < 1e-3 else way
        is_even = type == "symmetric"
        handles[0] = _with_length(lead, middle if is_even else abs(a))
        handles[1] = _with_length(lead, -(middle if is_even else abs(b)))
    for (shape, side), handle in zip(curves, handles, strict=True):
        now = _shape(new, shape.id)  # both ends can belong to the same curve
        assert isinstance(now, Curve)
        new = with_shape(new, with_handle(now, side, handle))
    return settle(with_type(new, id, type), places)


def _check_free(sketch: Sketch, id: str) -> None:
    if _is_held(sketch, id):
        message = f"A constraint or dimension holds the shape of {id}."
        raise SketchError(f"{message} Take that out first.")


def straighten(sketch: Sketch, places: Places, id: str) -> Sketch:
    """Turn a curve into a line."""
    curve = _shape(sketch, id)
    if not isinstance(curve, Curve):
        raise SketchError(f"{id} isn't a curve.")
    _check_free(sketch, id)
    return settle(_to_line(sketch, curve), places)


def bend(sketch: Sketch, places: Places, id: str) -> Sketch:
    """Turn a line into a curve, that goes on smoothly where its ends say so."""
    line = _shape(sketch, id)
    if not isinstance(line, Line):
        raise SketchError(f"{id} isn't a straight line.")
    _check_free(sketch, id)
    new = _to_curve(sketch, line)
    for side in SIDES:
        curve = curve_in(new, id)
        end = curve, side
        point = point_of(end)
        type = type_of(sketch, point)
        if type == "automatic":
            continue
        partner, span = partner_of(new, end), span_of(places, end)
        smooth = _smooth_handle(new, places, type, partner, span) if partner else 0
        # It starts out straight, with handles to pull on.
        straight = way_out(places, end) * span * REACH
        handle = smooth if abs(smooth) > NOTHING else straight
        new = with_shape(new, with_handle(curve, side, handle))
        if type == "corner":
            new = with_type(new, point, "free")
    return new


def even_out(sketch: Sketch, places: Places, points: tuple[str, str]) -> Sketch:
    """A symmetric point whose handles aren't equally long any more is a smooth one."""
    new = sketch
    for id in points:
        if type_of(new, id) != "symmetric":
            continue
        curves = [end for end in ends_at(new, id) if isinstance(end[0], Curve)]
        if len(curves) > 1:
            one, other = (abs(handle_of(new, places, end)) for end in curves[:2])
            if abs(one - other) > 1e-5:
                new = with_type(new, id, "smooth")
    return new


def own_handles(
    new: Sketch, was: Sketch, places: Places, point: str, but: str
) -> Sketch:
    """Write down what an automatic point had worked out, for the curve that isn't being
    split."""
    for end in ends_at(was, point):
        now = _shape(new, end[0].id)
        if now.id != but and isinstance(end[0], Curve) and isinstance(now, Curve):
            handle = handle_of(was, places, end)
            new = with_shape(new, with_handle(now, end[1], handle))
    return with_type(new, point, "smooth")
