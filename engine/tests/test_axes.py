"""Constraints and dimensions on the axes of a sketch, which have no ends."""

import math
from typing import Literal

import pytest

import everydaycad as ecad
from everydaycad import format, merge
from everydaycad import format_types as ft
from everydaycad.api import Sketch
from everydaycad.changes import compare
from everydaycad.format import FormatError, check, parse, to_text
from everydaycad.formulas import Formulas
from everydaycad.motion import look_at
from everydaycad.relations import SketchError, inside
from everydaycad.solver import check as look_with_planegcs
from everydaycad.solver import solve

type Spot = tuple[float, float]


@pytest.fixture
def sketch() -> Sketch:
    return ecad.new("Axes").add_sketch("Outline", on="XY")


def line(sketch: Sketch, a: Spot, b: Spot) -> str:
    return sketch._line(sketch._point(*a), sketch._point(*b))


def four_sides(sketch: Sketch) -> list[str]:
    """One corner is on the origin, and the first side leans up from there."""
    corners = [(0, 0), (65, 16), (27, 24), (-12, 20)]
    points = [sketch._point(*at) for at in corners]
    sketch.coincident(points[0], "origin")
    ends = zip(points, [*points[1:], points[0]], strict=True)
    return [sketch._line(a, b) for a, b in ends]


def spot(sketch: Sketch, id: str) -> Spot:
    return next(it.at for it in sketch.data.points if it.id == id)


def ends(sketch: Sketch, id: str) -> tuple[Spot, Spot]:
    found = sketch.shape(id)
    assert found.kind == "line"
    return spot(sketch, found.start), spot(sketch, found.end)


def lean(sketch: Sketch, id: str) -> float:
    """Which way a line points, in degrees from the x axis."""
    (ax, ay), (bx, by) = ends(sketch, id)
    return math.degrees(math.atan2(by - ay, bx - ax))


def near(value: float) -> object:
    return pytest.approx(value, abs=2e-5)


def the(sketch: Sketch, id: str) -> ft.Dimension:
    return next(it for it in sketch.data.dimensions if it.id == id)


def lone_circle(sketch: Sketch, radius: float, at: Spot) -> str:
    made = sketch.circle(radius * 2, at=at)
    for size in [*sketch.data.dimensions]:
        if size.id != made.diameter_id:
            sketch.remove_dimension(size.id)
    return made.circle_id


# Angles


def test_the_angle_of_a_side_to_an_axis(sketch: Sketch):
    bottom, *_ = four_sides(sketch)
    assert sketch.held_by(bottom) == []

    angle = sketch.dimension(bottom, "x-axis")
    size = the(sketch, angle)
    assert size.kind == "angle"
    assert size.value == near(math.degrees(math.atan2(16, 65)))

    sketch.set_dimension(angle, 30)
    sketch._put(sketch._motion().start)
    assert lean(sketch, bottom) == near(30)
    # It can still get longer, and only that.
    end = sketch.drag("p2", (90, 0))
    assert math.degrees(math.atan2(end[1], end[0])) == near(30)
    assert spot(sketch, "p1") == (0, 0)


@pytest.mark.parametrize(
    ("to", "axis", "inside", "beside"),
    [
        ((30, 10), "x-axis", 18.434949, 161.565051),
        ((30, 10), "y-axis", 71.565051, 108.434949),
        ((-30, 10), "x-axis", 18.434949, 161.565051),
        ((-10, -30), "y-axis", 18.434949, 161.565051),
        ((-10, -30), "x-axis", 71.565051, 108.434949),
    ],
)
@pytest.mark.parametrize("is_first", [True, False])
def test_it_is_the_smaller_angle_wherever_the_line_goes(
    sketch: Sketch, to: Spot, axis: str, inside: float, beside: float, is_first: bool
):
    leaning = line(sketch, (0, 0), to)
    items = (axis, leaning) if is_first else (leaning, axis)
    before = lean(sketch, leaning)
    first = sketch.dimension(*items)
    assert the(sketch, first).value == near(inside)
    assert lean(sketch, leaning) == near(before)
    sketch.remove_dimension(first)
    second = sketch.dimension(*items, beside=True)
    assert the(sketch, second).value == near(beside)
    assert lean(sketch, leaning) == near(before)


def test_an_angle_can_be_a_formula_and_turns_the_line_its_own_way(sketch: Sketch):
    leaning = line(sketch, (5, 5), (-25, 15))
    sketch._model.set_variable("slope", 40)
    sketch.dimension(leaning, "x-axis", value="slope")
    assert lean(sketch, leaning) == near(140)


# Distances


@pytest.mark.parametrize(
    ("axis", "at", "to"),
    [
        ("x-axis", (12, 7), (12, 20)),
        ("x-axis", (12, -7), (12, -20)),
        ("y-axis", (12, 7), (20, 7)),
        ("y-axis", (-12, 7), (-20, 7)),
    ],
)
def test_the_distance_of_a_point_stays_on_its_side(
    sketch: Sketch, axis: str, at: Spot, to: Spot
):
    point = sketch._point(*at)
    size = sketch.dimension(axis, point)
    assert the(sketch, size).items == [point, axis]
    assert the(sketch, size).value == 7 if axis == "x-axis" else 12
    sketch.set_dimension(size, 20)
    assert sketch._motion().start.points[point] == near_spot(to)


def near_spot(at: Spot) -> object:
    return pytest.approx(at, abs=2e-5)


@pytest.mark.parametrize("order", ["line first", "axis first"])
def test_the_distance_of_a_line_keeps_it_parallel(sketch: Sketch, order: str):
    level = line(sketch, (-10, -9), (30, -9))
    items = (level, "x-axis") if order == "line first" else ("x-axis", level)
    size = sketch.dimension(*items, value=15)
    assert the(sketch, size).kind == "distance"
    assert [y for _, y in ends(sketch, level)] == [near(-15), near(-15)]
    assert len(sketch.freedoms) == 2


def test_an_axis_can_be_the_middle_of_a_diameter(sketch: Sketch):
    point = sketch._point(12, 7)
    size = sketch.dimension(point, "y-axis", kind="diameter")
    assert the(sketch, size).value == near(24)
    sketch.set_dimension(size, 50)
    assert sketch._motion().start.points[point] == near_spot((25, 7))


def test_a_file_can_name_the_axis_first(sketch: Sketch):
    level = line(sketch, (0, 9), (30, 9))
    sketch.data.dimensions.append(
        ft.Dimension(id="d1", kind="distance", items=["x-axis", level], value=4)
    )
    place = solve(sketch.data, Formulas([]))
    assert [place.points[id][1] for id in ("p1", "p2")] == [near(4), near(4)]


def test_the_distance_of_a_circle_is_from_its_center(sketch: Sketch):
    ring = lone_circle(sketch, 5, (20, 30))
    sketch.dimension(ring, "y-axis", value=12)
    found = sketch.shape(ring)
    assert found.kind == "circle"
    assert spot(sketch, found.center) == near_spot((12, 30))


# Constraints


def test_a_point_on_an_axis_slides_along_it(sketch: Sketch):
    point = sketch._point(12, 7)
    tie = sketch.coincident(point, "x-axis")
    assert spot(sketch, point) == near_spot((12, 0))
    # It has no ends, so this can go as far as it likes.
    assert sketch.drag(point, (-5000, 30)) == near_spot((-5000, 0))
    sketch.coincident(point, "y-axis")
    assert spot(sketch, point) == near_spot((0, 0))
    assert sketch.freedoms == []
    assert tie in sketch.held_by(point)


def test_a_line_in_line_with_an_axis(sketch: Sketch):
    upright = line(sketch, (3, 5), (1, 40))
    sketch.coincident(upright, "y-axis")
    assert [x for x, _ in ends(sketch, upright)] == [near(0), near(0)]


@pytest.mark.parametrize("is_first", [True, False])
@pytest.mark.parametrize(
    ("kind", "axis", "leans"),
    [
        ("parallel", "x-axis", 0),
        ("parallel", "y-axis", 90),
        ("perpendicular", "x-axis", 90),
        ("perpendicular", "y-axis", 0),
    ],
)
def test_parallel_and_perpendicular(
    sketch: Sketch,
    kind: Literal["parallel", "perpendicular"],
    axis: str,
    leans: float,
    is_first: bool,
):
    leaning = line(sketch, (10, 10), (40, 35))
    items = (axis, leaning) if is_first else (leaning, axis)
    getattr(sketch, kind)(*items)
    assert lean(sketch, leaning) == near(leans)
    # Its length stays, as it turned.
    assert math.dist(*ends(sketch, leaning)) == near(math.hypot(30, 25))
    level = sketch.horizontal if leans == 0 else sketch.vertical
    with pytest.raises(SketchError, match="holds that already"):
        level(leaning)


@pytest.mark.parametrize(("start", "end"), [((0, 0), (0, 30)), ((8, 4), (8, 30))])
def test_a_line_exactly_square_to_an_axis_still_turns(
    sketch: Sketch, start: Spot, end: Spot
):
    upright = line(sketch, start, end)
    sketch.parallel(upright, "x-axis")
    assert abs(math.sin(math.radians(lean(sketch, upright)))) < 1e-6


@pytest.mark.parametrize(
    ("axis", "at", "to"),
    [
        ("x-axis", (20, 9), (20, 5)),
        ("x-axis", (200, -30), (200, -5)),
        ("y-axis", (9, 20), (5, 20)),
        ("y-axis", (-40, 200), (-5, 200)),
    ],
)
def test_a_circle_rolls_straight_up_to_an_axis(
    sketch: Sketch, axis: str, at: Spot, to: Spot
):
    ring = lone_circle(sketch, 5, at)
    sketch.tangent(ring, axis)
    assert spot(sketch, _center(sketch, ring)) == near_spot(to)


def test_a_circle_through_the_origin_can_touch_an_axis_there(sketch: Sketch):
    ring = lone_circle(sketch, 5, (4, 3))
    sketch.coincident("origin", ring)
    sketch.tangent(ring, "x-axis")
    found = sketch.shape(ring)
    assert found.kind == "circle"
    assert spot(sketch, found.center) == near_spot((0, 5))


def test_mirrors_points_lines_and_circles_across_an_axis(sketch: Sketch):
    a, b = sketch._point(-10, 5), sketch._point(14, 7)
    sketch.symmetric(a, b, "y-axis")
    (ax, ay), (bx, by) = spot(sketch, a), spot(sketch, b)
    assert (ax, ay) == near_spot((-bx, by))

    c, d = line(sketch, (5, 20), (30, 25)), line(sketch, (6, -22), (31, -24))
    sketch.symmetric(c, d, "x-axis")
    for one, other in zip(ends(sketch, c), ends(sketch, d), strict=True):
        assert one == near_spot((other[0], -other[1]))

    left, right = lone_circle(sketch, 5, (-40, 0)), lone_circle(sketch, 5, (44, 3))
    sketch.symmetric(left, right, "y-axis")
    ax, ay = sketch._motion().start.points[_center(sketch, left)]
    bx, by = sketch._motion().start.points[_center(sketch, right)]
    assert (ax, ay) == near_spot((-bx, by))


def _center(sketch: Sketch, ring: str) -> str:
    found = sketch.shape(ring)
    assert found.kind == "circle"
    return found.center


def test_a_roof_whose_top_is_its_own_mirror_image(sketch: Sketch):
    left, top, right = (sketch._point(*at) for at in [(-20, 0), (2, 15), (22, 1)])
    a, b = sketch._line(left, top), sketch._line(top, right)
    sketch.symmetric(a, b, "y-axis")
    assert spot(sketch, top)[0] == near(0)
    x, y = spot(sketch, left)
    assert spot(sketch, right) == near_spot((-x, y))


# What is refused


@pytest.mark.parametrize(
    ("kind", "items", "why"),
    [
        ("equal", ("l1", "x-axis"), "nothing can be as long"),
        ("midpoint", ("p1", "x-axis"), "no middle"),
        ("symmetric", ("l1", "x-axis", "l2"), "only be the line to mirror across"),
        ("parallel", ("x-axis", "y-axis"), "Nothing can move"),
        ("coincident", ("origin", "x-axis"), "Nothing can move"),
        ("horizontal", ("x-axis",), "Nothing can move"),
        ("symmetric", ("origin", "x-axis", "y-axis"), "Nothing can move"),
        ("horizontal", ("p1", "x-axis"), "needs a line, or a point and a point"),
        ("dimension", ("x-axis", "y-axis"), "Nothing can move"),
        ("dimension", ("origin", "x-axis"), "Nothing can move"),
        ("dimension", ("x-axis",), "no size"),
        ("dimension", ("z-axis", "p1"), "right way|z-axis"),
    ],
)
def test_what_makes_no_sense_is_refused_in_words(
    sketch: Sketch, kind: str, items: tuple[str, ...], why: str
):
    line(sketch, (0, 5), (30, 9))
    line(sketch, (0, 25), (30, 29))
    before = to_text(sketch._model.file)
    with pytest.raises((SketchError, ValueError), match=why):
        getattr(sketch, kind)(*items)
    assert to_text(sketch._model.file) == before


def test_a_side_of_a_polygon_cant_be_an_axis(sketch: Sketch):
    line(sketch, (0, 5), (30, 9))
    line(sketch, (0, 25), (30, 29))
    with pytest.raises((ValueError, SketchError)):
        sketch.regular(["l1", "l2", "x-axis"])


def test_what_clashes_with_an_axis_is_named(sketch: Sketch):
    leaning = line(sketch, (0, 5), (30, 9))
    level = sketch.horizontal(leaning)
    with pytest.raises(SketchError) as refused:
        sketch.dimension(leaning, "x-axis", value=20, kind="angle")
    assert refused.value.clashing == [level]
    assert "None" not in str(refused.value)
    with pytest.raises(SketchError) as refused:
        sketch.perpendicular(leaning, "x-axis")
    assert refused.value.clashing == [level]


def test_a_right_angle_between_what_is_level_is_explained(sketch: Sketch):
    """The way there goes over the axis, which has no id to name."""
    a, b = line(sketch, (0, 5), (30, 5)), line(sketch, (0, 25), (30, 25))
    first, second = sketch.parallel(a, "x-axis"), sketch.parallel(b, "x-axis")
    with pytest.raises(SketchError) as refused:
        sketch.perpendicular(a, b)
    assert set(refused.value.clashing) == {first, second}


# What the rest does with them


def test_both_solvers_agree_on_what_is_left_to_move(sketch: Sketch):
    bottom, right, top, left = four_sides(sketch)
    ring = lone_circle(sketch, 5, (30, 60))
    sketch.dimension(bottom, "x-axis")
    sketch.perpendicular(left, "x-axis")
    sketch.parallel("x-axis", top)
    sketch.tangent("y-axis", ring)
    sketch.dimension("p2", "y-axis")
    found = look_with_planegcs(sketch.data, Formulas([]))
    assert found.repeated == []
    # The top can go up and down, and get longer. The circle goes up and down.
    assert found.freedoms == len(sketch.freedoms) == 3
    assert right in sketch.loose
    assert bottom not in sketch.loose


def test_an_axis_that_nothing_uses_changes_nothing(sketch: Sketch):
    line(sketch, (3, 4), (5, 6))
    motion = look_at(sketch.data, [])
    assert motion.size == pytest.approx(math.hypot(5, 6))
    assert inside(motion.start).points.keys() == {"p1", "p2"}
    assert "x-axis" not in motion.loose


def test_rattle_keeps_to_an_angle(sketch: Sketch):
    bottom, *_ = four_sides(sketch)
    sketch.dimension(bottom, "x-axis", value=20)
    moved = 0.0
    for number in range(len(sketch.freedoms)):
        for frame in sketch.sway(number).frames:
            x, y = frame.points.get("p2", spot(sketch, "p2"))
            assert math.degrees(math.atan2(y, x)) == near(20)
            moved = max(moved, math.dist((x, y), spot(sketch, "p2")))
    assert moved > 1


def test_a_copy_leaves_its_ties_to_the_axes(sketch: Sketch):
    leaning = line(sketch, (10, 10), (40, 35))
    sketch.dimension(leaning, "x-axis")
    sketch.dimension(leaning)
    copy = sketch.copy(leaning, by=(5, 5))
    held = [it for it in sketch.data.dimensions if copy in it.items]
    assert [it.items for it in held] == [[copy]]


@pytest.mark.parametrize("is_level", [False, True])
def test_a_shape_that_is_let_turn_keeps_its_corners(sketch: Sketch, is_level: bool):
    shape = sketch.rectangle(60, 30, at=(10, 5))
    for rule in [*sketch.data.constraints]:
        if rule.kind in {"horizontal", "vertical"} and rule.items[0] == "l1":
            sketch.remove_constraint(rule.id)
    for size in [*sketch.data.dimensions]:
        if "origin" in size.items:
            sketch.remove_dimension(size.id)
    tie = sketch.horizontal("l1") if is_level else sketch.parallel("l1", "x-axis")
    with pytest.raises(SketchError):
        sketch.turn(shape, 30)
    assert tie in sketch.let_turn(shape)
    sketch.turn(shape, 30)
    assert lean(sketch, "l1") == near(30)
    assert lean(sketch, "l2") == near(120)
    # It is as stiff as it was: it only goes along x and y, and turns.
    assert len(sketch.freedoms) == 3


def test_what_is_deleted_takes_its_ties_along(sketch: Sketch):
    bottom, *_ = four_sides(sketch)
    size = sketch.dimension(bottom, "x-axis")
    assert size in sketch.remove_items(bottom).lost
    assert not sketch.data.dimensions


def test_half_of_a_line_keeps_its_angle(sketch: Sketch):
    leaning = line(sketch, (0, 0), (40, 20))
    size = sketch.dimension(leaning, "x-axis")
    sketch.add_point(leaning, at=(20, 10))
    assert {*the(sketch, size).items} == {leaning, "x-axis"}


# In the file


def tied(sketch: Sketch) -> Sketch:
    bottom, *_ = four_sides(sketch)
    sketch.dimension(bottom, "x-axis", value=20)
    sketch.coincident("p4", "y-axis")
    return sketch


def test_a_file_with_axes_reads_back_the_same(sketch: Sketch):
    text = to_text(tied(sketch)._model.file)
    file, problems = parse(text)
    assert problems == []
    assert to_text(file) == text
    assert '["p4", "y-axis"]' in text


def test_a_name_that_is_no_axis_is_refused(sketch: Sketch):
    text = to_text(tied(sketch)._model.file)
    with pytest.raises(FormatError, match="z-axis"):
        parse(text.replace("y-axis", "z-axis"))


def test_the_check_finds_two_fixed_things(sketch: Sketch):
    line(sketch, (0, 5), (30, 9))
    sketch.data.constraints.append(
        ft.PairConstraint(id="c1", kind="parallel", items=("x-axis", "slab/l1"))
    )
    messages = [problem.message for problem in check(sketch._model.file)]
    assert any("Nothing can move" in message for message in messages)


def test_an_axis_is_nothing_outside(sketch: Sketch):
    rules = (*tied(sketch).data.constraints, *sketch.data.dimensions)
    assert not any(format.goes_outside(rule) for rule in rules)


def test_a_change_of_axis_is_seen_and_built_again(sketch: Sketch):
    model = tied(sketch)._model
    before = model.file.model_copy(deep=True)
    first = model.rebuild().sketches[sketch.id].solved.points["p4"]
    rule = next(it for it in sketch.data.constraints if "y-axis" in it.items)
    assert isinstance(rule, ft.PairConstraint)
    rule.items = ("p4", "x-axis")
    second = model.rebuild().sketches[sketch.id].solved.points["p4"]
    assert (first[0], second[1]) == near_spot((0, 0))
    assert abs(second[0]) > 1
    assert compare(before, model.file)


def test_ties_that_two_people_add_are_combined(sketch: Sketch):
    leaning = line(sketch, (10, 10), (40, 35))
    file = sketch._model.file
    ours, theirs = file.model_copy(deep=True), file.model_copy(deep=True)
    for side, item, axis in ((ours, "p1", "x-axis"), (theirs, "p2", "y-axis")):
        step = side.documents[0].steps[0]
        assert isinstance(step, ft.Sketch)
        step.constraints.append(
            ft.PairConstraint(id="c1", kind="coincident", items=(item, axis))
        )
    assert leaning
    merged, conflicts = merge.merge(file, ours, theirs)
    assert merged and not conflicts
    step = merged.documents[0].steps[0]
    assert isinstance(step, ft.Sketch)
    assert {it.items for it in step.constraints} == {
        ("p1", "x-axis"),
        ("p2", "y-axis"),
    }


@pytest.mark.parametrize("axis", ["x-axis", "y-axis"])
@pytest.mark.parametrize("is_backwards", [False, True])
def test_a_shape_that_is_let_turn_keeps_its_angle_to_an_axis(
    sketch: Sketch, axis: str, is_backwards: bool
):
    corners = [(10, 5), (60, 5), (75, 35), (25, 35)]
    if is_backwards:
        corners.reverse()
    if axis == "y-axis":
        corners = [(y, x) for x, y in corners]
    shape = sketch.path(corners, closed=True)
    base, slanted, top, other = shape.shapes
    sketch.parallel(base, axis)
    sketch.parallel(top, base)
    sketch.parallel(slanted, other)
    sketch.dimension(base)
    sketch.dimension(slanted)
    size = sketch.dimension(slanted, axis, label=(9, 4))
    before = lean(sketch, slanted) - lean(sketch, base)
    assert size not in sketch.let_turn(shape)
    held = next(it for it in sketch.data.dimensions if it.id == size)
    assert set(held.items) == {base, slanted}
    # It only goes along x and y, and turns.
    assert len(sketch.freedoms) == 3
    sketch.turn(shape, 20)
    assert math.sin(math.radians(lean(sketch, slanted) - lean(sketch, base))) == near(
        math.sin(math.radians(before))
    )


def test_an_axis_cant_be_dragged(sketch: Sketch):
    line(sketch, (10, 10), (40, 35))
    with pytest.raises(SketchError, match="can't be dragged"):
        sketch.drag("x-axis", (0, 10))
