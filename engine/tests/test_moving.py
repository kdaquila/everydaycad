"""Moving, turning and copying some of a sketch in one piece."""

import math

import pytest

import everydaycad as ecad
from everydaycad import format_types as ft
from everydaycad import message_types as mt
from everydaycad.api import Drawn, Sketch
from everydaycad.format import FormatError, check
from everydaycad.motion import look_at
from everydaycad.relations import SketchError
from everydaycad.sketch_desk import SketchDesk


@pytest.fixture
def sketch() -> Sketch:
    return ecad.new("Moving").add_sketch("Outline")


def places(sketch: Sketch) -> dict[str, tuple[float, float]]:
    return {point.id: point.at for point in sketch.data.points}


def near(a: tuple[float, float], b: tuple[float, float]) -> bool:
    return math.dist(a, b) < 1e-5


def loose_rectangle(sketch: Sketch, at: tuple[float, float] = (10, 5)):
    """One that is only tied to itself."""
    shape = sketch.rectangle(60, 30, at=at)
    for rule in [*sketch.constraints.values()]:
        if "origin" in rule.items:
            sketch.remove_constraint(rule.id)
    for size in [*sketch.data.dimensions]:
        if "origin" in size.items:
            sketch.remove_dimension(size.id)
    return shape


# Moving


def test_moves_by_exactly_this_much(sketch: Sketch):
    shape = loose_rectangle(sketch)
    before = places(sketch)
    sketch.move(shape, (12.5, -3))
    for id, (x, y) in places(sketch).items():
        assert near((x, y), (before[id][0] + 12.5, before[id][1] - 3))


def test_a_formula_can_say_how_far(sketch: Sketch):
    shape = loose_rectangle(sketch, (10, 5))
    sketch._model.set_variable("gap", 4)
    sketch.move(shape, ("gap * 2", "-gap"))
    assert near(places(sketch)["p1"], (18, 1))


def test_what_holds_it_is_named_and_nothing_changes(sketch: Sketch):
    shape = sketch.rectangle(60, 30, at=(10, 5))
    before = places(sketch)
    with pytest.raises(SketchError, match=r"held by d3 \(horizontal\)\.") as caught:
        sketch.move(shape, (5, 0))
    assert caught.value.clashing == ["d3"]
    assert places(sketch) == before


def test_what_hangs_on_it_comes_along(sketch: Sketch):
    shape = loose_rectangle(sketch)
    hole = sketch.circle(8, at=(100, 100))
    for size in [*sketch.data.dimensions]:
        if "origin" in size.items:
            sketch.remove_dimension(size.id)
    beside = sketch.circle(4, at=(-50, 0))
    line = sketch.shape(shape.bottom_line)
    assert isinstance(line, ft.Line)
    circle = sketch.shape(hole.circle_id)
    assert isinstance(circle, ft.Circle)
    sketch.coincident(circle.center, line.end)
    was = places(sketch)[circle.center]
    others = places(sketch)[f"p{int(circle.center[1:]) + 1}"]
    sketch.move(shape, (7, 9))
    assert near(places(sketch)[circle.center], (was[0] + 7, was[1] + 9))
    assert places(sketch)[f"p{int(circle.center[1:]) + 1}"] == others
    assert beside.circle_id in {shape.id for shape in sketch.data.shapes}


def test_a_line_stretches_what_it_is_joined_to(sketch: Sketch):
    path = sketch.path([(0, 10), (20, 10), (20, 40), (0, 40)])
    for rule in [*sketch.constraints]:
        sketch.remove_constraint(rule)
    for size in [*sketch.dimensions]:
        sketch.remove_dimension(size)
    sketch.move(path.shapes[1], (5, 0))
    now = places(sketch)
    assert [now[id] for id in path.points] == [(0, 10), (25, 10), (25, 40), (0, 40)]


# Turning


def turned(at: tuple[float, float], about: tuple[float, float], degrees: float):
    angle = math.radians(degrees)
    x, y = at[0] - about[0], at[1] - about[1]
    return (
        about[0] + math.cos(angle) * x - math.sin(angle) * y,
        about[1] + math.sin(angle) * x + math.cos(angle) * y,
    )


def test_level_lines_hold_it_and_can_let_it_turn(sketch: Sketch):
    shape = loose_rectangle(sketch)
    with pytest.raises(SketchError, match="held by") as caught:
        sketch.turn(shape, 30)
    level = [r.id for r in sketch.constraints.values() if r.kind in LEVEL]
    assert caught.value.clashing == level
    assert sketch.let_turn(shape) == level
    before = places(sketch)
    sketch.turn(shape, 30)
    for id, at in places(sketch).items():
        assert near(at, turned(before[id], (40, 20), 30))
    # It is still a rectangle of the same size, that can move and turn.
    assert len(sketch.freedoms) == 3
    sketch.set_dimension(shape.width_id, 80)
    assert not sketch._model.problems


LEVEL = {"horizontal", "vertical"}


@pytest.mark.parametrize("degrees", [90, 180, -270, 720.5])
def test_turns_as_far_as_asked(sketch: Sketch, degrees: float):
    shape = loose_rectangle(sketch)
    sketch.let_turn(shape)
    before = places(sketch)
    sketch.turn(shape, degrees)
    for id, at in places(sketch).items():
        assert near(at, turned(before[id], (40, 20), degrees))


def test_turns_about_what_is_tied_down(sketch: Sketch):
    shape = sketch.rectangle(60, 30, at=(10, 5))
    gone = sketch.let_turn(shape)
    assert all(rule.startswith("c") for rule in gone)
    before = places(sketch)
    sketch.turn(shape, 45)
    for id, at in places(sketch).items():
        assert near(at, turned(before[id], (10, 5), 45))


def test_turns_about_a_place(sketch: Sketch):
    shape = loose_rectangle(sketch)
    sketch.let_turn(shape)
    before = places(sketch)
    sketch.turn(shape, -20, about=(0, 0))
    for id, at in places(sketch).items():
        assert near(at, turned(before[id], (0, 0), -20))


def test_a_tie_to_something_else_goes_only_if_it_has_to(sketch: Sketch):
    shape = loose_rectangle(sketch)
    guide = sketch.path([(-20, 0), (-20, 50)]).shapes[0]
    for rule in [*sketch.constraints.values()]:
        if shape.left_line in rule.items:
            sketch.remove_constraint(rule.id)
    sketch.perpendicular(shape.bottom_line, shape.left_line)
    for rule in [*sketch.constraints.values()]:
        if guide not in rule.items and rule.kind in LEVEL:
            sketch.remove_constraint(rule.id)
    if not sketch.held_by(guide):
        sketch.vertical(guide)
    tie = sketch.parallel(guide, shape.left_line)
    assert sketch.let_turn(shape) == [tie]
    sketch.turn(shape, 10)


def test_a_slanted_dimension_stays_a_size(sketch: Sketch):
    """One that is measured across, from corner to corner."""
    shape = loose_rectangle(sketch)
    sketch.remove_dimension(shape.width_id)
    corners = [sketch.data.points[0].id, sketch.data.points[2].id]
    size = ft.Dimension(id="d9", kind="horizontal", items=corners, value=60)
    sketch.data.dimensions.append(size)
    assert "d9" not in sketch.let_turn(shape)
    assert sketch.data.dimensions[-1].kind == "distance"
    sketch.turn(shape, 30)
    sketch.set_dimension("d9", 90)
    assert not sketch._model.problems
    sketch._put(sketch._motion().start)
    bottom = [*places(sketch).values()][:2]
    assert math.isclose(math.dist(*bottom), 90, abs_tol=1e-5)


def test_curves_turn_with_their_handles(sketch: Sketch):
    leaf = sketch.path(
        [(0, 10), ecad.PathPoint(30, 20, ahead=(0, 10)), (0, 40)], closed=True
    )
    for rule in [*sketch.constraints]:
        sketch.remove_constraint(rule)
    for size in [*sketch.dimensions]:
        sketch.remove_dimension(size)
    sketch.turn(leaf, 90)
    curve = sketch.shape(leaf.shapes[1])
    assert isinstance(curve, ft.Curve)
    assert curve.start_handle
    assert near(curve.start_handle, (-10, 0))


# Copying


def test_a_copy_keeps_its_shape_and_no_ties(sketch: Sketch):
    shape = sketch.rectangle(60, 30, at=(10, 5))
    sketch.rename_shape(shape.top_line, "rim")
    other = sketch.copy(shape, by=(100, 0))
    assert not {other.bottom_line, other.width_id} & {shape.bottom_line, shape.width_id}
    assert sketch.dimensions[other.width_id] == 60
    assert sketch.shape(other.top_line).name is None
    assert not any(
        "origin" in rule.items
        for rule in [*sketch.data.constraints[-4:], *sketch.data.dimensions[-2:]]
    )
    sketch.move(other, (3, 4))
    now = places(sketch)
    assert near(now["p5"], (now["p1"][0] + 103, now["p1"][1] + 4))
    sketch.set_dimension(other.width_id, 20)
    assert sketch.dimensions[shape.width_id] == 60
    assert not check(sketch._model.file)


def test_a_copied_polygon_keeps_its_middle(sketch: Sketch):
    nut = sketch.polygon(6, across=10)
    other = sketch.copy(nut, by=(30, 0))
    rules = sketch.data.constraints
    centers = [it.center for it in rules if isinstance(it, ft.PolygonConstraint)]
    assert centers == [nut.center, other.center]
    assert nut.center != other.center
    assert len(set(other.lines) | set(nut.lines)) == 12


def test_a_list_gives_a_list_back(sketch: Sketch):
    a, b = sketch.circle(5), sketch.circle(9, at=(20, 0))
    copies = sketch.copy([a.circle_id, b.circle_id], by=(0, 30))
    assert len(set(copies) | {a.circle_id, b.circle_id}) == 4


def test_a_copy_goes_into_another_sketch(sketch: Sketch):
    model = sketch._model
    model.set_variable("wide", 30)
    shape = sketch.rectangle("wide", 20)
    other = model.add_part("Other").add_sketch("Other", on="XZ")
    taken = other.circle(4).center
    copy = sketch.copy(shape, by=(5, 0), to=other)

    assert not set(copy.corners) & {taken}
    assert len(other.data.shapes) == 5
    assert len(sketch.data.shapes) == 4
    here, there = places(sketch), places(other)
    x, y = here[shape.corners[0]]
    assert near(there[copy.corners[0]], (x + 5, y))
    assert other.dimensions[copy.width_id] == 30
    model.set_variable("wide", 40)
    assert other.dimensions[copy.width_id] == 40
    assert check(model.file) == []


def test_a_copy_stays_in_its_model(sketch: Sketch):
    circle = sketch.circle(5).circle_id
    other = ecad.new("Other").add_part("Part").add_sketch("Other")
    with pytest.raises(ValueError, match="another model"):
        sketch.copy(circle, to=other)


def test_something_that_is_not_there(sketch: Sketch):
    for change in (
        lambda: sketch.move("l9", (1, 1)),
        lambda: sketch.turn("l9", 5),
        lambda: sketch.copy("l9"),
        lambda: sketch.copy("origin"),
        lambda: sketch.move([], (1, 1)),
    ):
        with pytest.raises(SketchError):
            change()


# For the page


def asked(sketch: Sketch, **more: object) -> dict[str, object]:
    data = sketch.data.model_dump(exclude_none=True)
    return {"id": 1, "sketch": data, "variables": [], **more}


def test_the_page_turns_by_the_handle(sketch: Sketch):
    shape = loose_rectangle(sketch)
    items = [shape.bottom_line, shape.right_line, shape.top_line, shape.left_line]
    desk = SketchDesk()

    def hold() -> mt.TurnHeld:
        message = asked(sketch, kind="hold_turn", items=items)
        held = desk.answer(mt.HoldTurn.model_validate(message))
        assert isinstance(held, mt.TurnHeld)
        return held

    held = hold()
    assert not held.can_turn
    assert len(held.held_by) == 4
    assert held.fix
    assert len(held.fix.add) == 3
    sketch.let_turn(shape)
    held = hold()
    assert held.can_turn
    assert near(held.about, (40, 20))
    for angle in (10, 95, -40, 0):
        turn = desk.answer(mt.Turn(kind="turn", id=2, angle=angle))
        assert isinstance(turn, mt.Turned)
        assert math.isclose(turn.angle, angle, abs_tol=1e-9)
        for id, at in turn.place.points.items():
            assert near(at, turned(places(sketch)[id], (40, 20), angle))
    # Back where it was, nothing is anywhere else.
    assert not turn.place.points


def test_the_page_shifts_by_what_was_typed(sketch: Sketch):
    shape = sketch.rectangle(60, 30, at=(10, 5))
    items = [shape.bottom_line, shape.right_line, shape.top_line, shape.left_line]
    desk = SketchDesk()

    def shift(**more: object) -> mt.Shifted:
        message = asked(sketch, kind="shift", items=items, **more)
        shifted = desk.answer(mt.Shift.model_validate(message))
        assert isinstance(shifted, mt.Shifted)
        return shifted

    held = shift(by=["2 * 3", 0])
    assert held.place is None
    assert held.held_by == ["d3"]
    sketch.remove_dimension("d3")
    moved = shift(by=["2 * 3", 0])
    assert moved.place
    assert near(moved.place.points["p1"], (16, 5))
    with pytest.raises(FormatError, match="length"):
        shift(by=["30 deg", 0])


def test_the_middle_moves_as_a_whole(sketch: Sketch):
    shape = loose_rectangle(sketch)
    items = [shape.bottom_line, shape.right_line, shape.top_line, shape.left_line]
    drag = look_at(sketch.data, []).grab_middle(items)
    assert drag.can_move
    x, y = drag.at
    moved = drag.pull((x + 8, y + 3))
    before = places(sketch)
    for id, at in moved.points.items():
        assert near(at, (before[id][0] + 8, before[id][1] + 3))


def test_a_middle_that_is_held_says_by_what(sketch: Sketch):
    shape = sketch.rectangle(60, 30, at=(10, 5))
    items = [shape.bottom_line, shape.right_line, shape.top_line, shape.left_line]
    drag = look_at(sketch.data, []).grab_middle(items)
    assert not drag.can_move
    assert {"d3", "d4"} <= set(drag.held_by)


def untied(sketch: Sketch) -> None:
    """Without its ties to the origin."""
    for rule in [*sketch.constraints.values()]:
        if "origin" in rule.items:
            sketch.remove_constraint(rule.id)
    for size in [*sketch.data.dimensions]:
        if "origin" in size.items:
            sketch.remove_dimension(size.id)


def furthest(sketch: Sketch) -> float:
    return max(math.dist((0, 0), at) for at in places(sketch).values())


@pytest.mark.parametrize("angle", [30, 180, 360, -400])
def test_turning_one_end_of_a_slot_throws_nothing_far_away(
    sketch: Sketch, angle: float
):
    slot = sketch.slot((0, 0), (30, 10), 12)
    untied(sketch)
    # Its rules partly repeat each other, so there are ways to go that hardly matter.
    sketch.turn(slot.start_arc, angle)
    assert furthest(sketch) < 100


def test_moving_one_end_of_a_slot_throws_nothing_far_away(sketch: Sketch):
    slot = sketch.slot((0, 0), (30, 10), 12)
    untied(sketch)
    arc = next(it for it in sketch.data.shapes if it.id == slot.end_arc)
    assert isinstance(arc, ft.Arc)
    sketch.move([arc.start, arc.end], (3, 5))
    assert furthest(sketch) < 100


def test_a_level_slot_that_is_let_turn_really_can(sketch: Sketch):
    slot = sketch.slot((0, 0), (30, 0), 12)
    # Its level dimension to the origin resists only after the first bit. Taking out the
    # tie at one end is enough, and then it turns about the other.
    assert len(sketch.let_turn(slot)) == 1
    sketch.turn(slot, 25)
    assert not sketch.let_turn(slot)


def test_a_level_dimension_to_the_origin_is_named(sketch: Sketch):
    path = sketch.path([(0, 0), (40, 0), (40, 20), (0, 20)], closed=True)
    bottom, right, top, left = path.shapes
    sketch.coincident("p1", "origin")
    for other in (right, left):
        sketch.perpendicular(bottom, other)
    sketch.parallel(bottom, top)
    sketch.data.dimensions += [
        ft.Dimension(id="d1", kind="horizontal", items=["origin", "p2"], value=40),
        ft.Dimension(id="d2", kind="distance", items=[bottom], value=40),
    ]
    with pytest.raises(SketchError, match="d1"):
        sketch.turn(path, 10)
    assert sketch.let_turn(path) == ["d1"]
    sketch.turn(path, 10)


def test_no_more_goes_than_has_to(sketch: Sketch):
    shape = sketch.polygon(6, across=20)
    side = shape.lines[2]
    gone = sketch.let_turn(side)
    assert len(gone) == 1
    assert shape.size_id not in gone
    sketch.turn(side, 30)


def test_a_handle_stays_in_line_with_what_moved_beside_it(sketch: Sketch):
    bend = ecad.PathPoint(20, 0, type="free", ahead=(8, 0))
    sketch.path([(0, 0), bend, (40, 20)])
    sketch.data.points[1].type = "smooth"
    sketch.move("p1", (0, -20))
    curve = next(it for it in sketch.data.shapes if isinstance(it, ft.Curve))
    assert curve.start_handle
    x, y = curve.start_handle
    assert math.isclose(x, y, abs_tol=1e-5)
    assert math.isclose(math.hypot(x, y), 8, abs_tol=1e-5)


def test_typing_a_0_beside_a_turn_holds_nothing_in_place(sketch: Sketch):
    shape = loose_rectangle(sketch, at=(0, 0))
    sketch.let_turn(shape)
    sketch.coincident("p1", "origin")
    items = [shape.bottom_line, shape.right_line, shape.top_line, shape.left_line]
    message = asked(sketch, kind="shift", items=items, by=["0", 0], turn="20")
    shifted = SketchDesk().answer(mt.Shift.model_validate(message))
    assert isinstance(shifted, mt.Shifted)
    assert shifted.place


# With dimensions


def sized() -> tuple[ecad.Model, Sketch, list[Drawn]]:
    """A closed shape and a circle beside a guide line, with every kind of size."""
    model = ecad.new("Sized")
    model.set_variable("wide", 40)
    sketch = model.add_part("Sized").add_sketch("Outline")
    path = sketch.path([(0, 0), (40, 0), (40, 20), (10, 25)], closed=True)
    hole = sketch.circle(6, at=(20, 10))
    guide = sketch.path([(-20, -10), (-20, 40)]).shapes[0]
    line = next(it for it in sketch.data.shapes if it.id == guide)
    line.construction = True
    for id in list(sketch.dimensions):
        if id != hole.diameter_id:
            sketch.remove_dimension(id)
    bottom, slant = path.shapes[0], path.shapes[3]
    sketch.dimension(bottom, value="wide", label=(0, -8))
    sketch.dimension(bottom, slant, beside=True, label=(5, 5))
    sketch.dimension(path.points[2], path.points[3], kind="horizontal", label=(0, 9))
    sketch.dimension(hole.circle_id, bottom, value="wide / 4")
    sketch.dimension(hole.circle_id, guide, kind="diameter")
    return model, sketch, [path, hole, guide]


def test_a_copy_has_every_size_inside_it_too():
    model, sketch, things = sized()
    before = sketch.data.model_copy(deep=True).dimensions
    sketch.copy(things, by=(100, 0))
    added = sketch.data.dimensions[len(before) :]
    assert sketch.data.dimensions[: len(before)] == before
    assert len(added) == len(before) == 6
    for old, new in zip(before, added, strict=True):
        assert (new.kind, new.value) == (old.kind, old.value)
        assert (new.reverse, new.label) == (old.reverse, old.label)
        assert not {*new.items} & {*old.items}
    model.set_variable("wide", 50)  # Both follow the variable.
    assert not model.rebuild().problems


def test_sizes_and_their_labels_turn_along():
    model, sketch, things = sized()
    with pytest.raises(SketchError, match=r"held by d4 \(horizontal\)"):
        sketch.turn(things, 90)
    assert sketch.let_turn(things) == ["d4"]
    before = sketch.data.model_copy(deep=True).dimensions
    sketch.turn(things, 90)
    assert not model.rebuild().problems
    for old, new in zip(before, sketch.data.dimensions, strict=True):
        assert new.value == old.value
        if old.label:
            assert new.label
            assert near(new.label, (-old.label[1], old.label[0]))


def test_a_label_stays_when_its_size_is_to_something_else(sketch: Sketch):
    line = sketch.path([(10, 10), (40, 10)])
    size = sketch.dimension("origin", line.points[0], label=(3, 4))
    sketch.turn(line, 30, about=(0, 0))
    assert sketch.data.dimensions[0].id == size
    assert sketch.data.dimensions[0].label == (3, 4)


def test_a_label_stays_when_its_size_is_measured_another_way(sketch: Sketch):
    shape = sketch.path([(0, 0), (40, 0), (40, 30), (0, 30)], closed=True)
    sketch.horizontal(shape.shapes[0])
    sketch.vertical(shape.shapes[1])
    sketch.horizontal(shape.shapes[2])
    sketch.vertical(shape.shapes[3])
    first, _, third, _ = shape.points
    sketch.dimension(first, third, kind="horizontal", label=(0, 25))  # at (20, 40)
    sketch.let_turn(shape)
    [size] = sketch.data.dimensions
    assert size.kind == "distance"
    at = {point.id: point.at for point in sketch.data.points}[size.items[0]]
    assert size.label
    # Its middle is as high as the point.
    assert near((20 + size.label[0], at[1] + size.label[1]), (20, 40))
