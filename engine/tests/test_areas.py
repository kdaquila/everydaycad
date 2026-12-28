"""Areas of a sketch: finding them, picking them, and what comes out. Every volume here
was worked out by hand."""

import random
from math import acos, asin, pi, sqrt
from typing import Any, cast

import pytest
from dormant import only_awake

import everydaycad as ecad
from everydaycad.api import Part, Sketch
from everydaycad.areas import find_areas


def drawing() -> tuple[ecad.Model, Part, Sketch]:
    model = ecad.new("Areas")
    part = model.add_part("Plate")
    return model, part, part.add_sketch("Outline")


def names(sketch: Sketch) -> list[tuple[str, ...]]:
    return [tuple(area.around) for area in sketch.areas]


def sizes(sketch: Sketch) -> list[float]:
    return sorted(area.size for area in sketch.areas)


def near(value: Any) -> Any:
    return pytest.approx(value, rel=1e-9, abs=1e-6)


def cross(sketch: Sketch) -> None:
    """A flat and an upright rectangle over each other, like a plus."""
    sketch.rectangle(60, 20, at=(0, 20))
    sketch.rectangle(20, 60, at=(20, 0))


# Finding them


def test_two_rectangles_that_cross_make_five_areas():
    _, _, sketch = drawing()
    cross(sketch)
    assert sizes(sketch) == near([400] * 5)
    assert len(set(names(sketch))) == 5
    assert sketch.area_at((30, 30)).around == ["l1", "l6", "l3", "l8"]
    assert sketch.area_at((10, 30)).around == ["l1", "-l8", "l3", "l4"]


def test_two_circles_that_cross():
    _, part, sketch = drawing()
    sketch.circle(20)
    sketch.circle(20, at=(10, 0))
    lens = 2 * 100 * acos(10 / 20) - 10 / 2 * sqrt(4 * 100 - 100)
    assert sizes(sketch) == near([lens, 100 * pi - lens, 100 * pi - lens])
    part.extrude(sketch, 3, areas=[sketch.area_at((5, 0))])
    assert part.volume == near(3 * lens)
    assert len(part.faces) == 4


def test_a_line_through_a_circle():
    _, part, sketch = drawing()
    sketch.circle(20)
    sketch.path([(-20, 5), (20, 5)])
    cap = 100 * acos(0.5) - 5 * sqrt(75)
    part.extrude(sketch, 2, areas=[["-l1", "o1"]])
    assert sizes(sketch) == near([cap, 100 * pi - cap])
    assert part.volume == near(2 * (100 * pi - cap))


def test_an_arc():
    _, part, sketch = drawing()
    sketch.arc((10, 0), (0, 10), 10)
    sketch.path([(0, 10), (0, 0), (10, 0)])
    sketch.path([(0, 0), (20, 20)])
    assert sizes(sketch) == near([12.5 * pi] * 2)
    part.extrude(sketch, 4, areas=[sketch.area_at((8, 1))])
    assert part.volume == near(50 * pi)


def test_a_curve_cut_in_half():
    """The curve goes up 0.75 of its handles. What is under it is 0.6 of the box."""
    _, part, sketch = drawing()
    point = ecad.PathPoint
    ends = [point(0, 0, ahead=(0, 20)), point(30, 0, behind=(0, 20), type="free")]
    sketch.path(ends)
    sketch.path([(0, 0), (30, 0)])
    sketch.path([(15, -10), (15, 30)])
    assert sizes(sketch) == near([180, 180])
    step = part.extrude(sketch, 5, areas=[sketch.area_at((20, 5))])
    assert part.volume == near(900)
    assert part.face(step.side("s1")).area > 5 * 15
    assert part.size == near((15, 15, 5))


def test_shapes_inside_each_other():
    _, part, sketch = drawing()
    sketch.rectangle(40, 40)
    sketch.circle(20, at=(20, 20))
    sketch.circle(10, at=(20, 20))
    assert sizes(sketch) == near([25 * pi, 75 * pi, 1600 - 100 * pi])
    assert names(sketch) == [("l1", "l2", "l3", "l4"), ("o1",), ("o2",)]
    plate = part.extrude(sketch, 1, areas=[["o1"]])
    assert part.volume == near(75 * pi)
    plate.pick_areas([["o1"], ["o2"]])  # The line between them goes away.
    assert part.volume == near(100 * pi)
    assert len(part.faces) == 3
    plate.pick_areas([["l1", "l2", "l3", "l4"], ["o2"]])  # That is in two pieces.
    assert total(part) == near(1600 - 75 * pi)
    plate.pick_areas(None)  # Whole, where every other outline is a hole.
    assert total(part) == near(1600 - 75 * pi)


def total(part: Part) -> float:
    return sum(solid.volume for solid in part.solid.solids())


def test_a_circle_that_touches_a_side_from_inside():
    model, part, sketch = drawing()
    sketch.rectangle(40, 20)
    sketch.circle(20, at=(20, 10))
    middle = 100 * pi
    side = (800 - middle) / 2
    assert sizes(sketch) == near([side, side, middle])
    plate = part.extrude(sketch, 2, areas=[sketch.area_at((1, 10))])
    assert part.volume == near(2 * side)
    plate.pick_areas([sketch.area_at((20, 10)), sketch.area_at((39, 10))])
    assert part.volume == near(2 * (side + middle))
    assert not model.problems


def test_only_a_corner_in_common_is_refused():
    model, part, sketch = drawing()
    cross(sketch)
    left, below = sketch.area_at((10, 30)), sketch.area_at((30, 10))
    part.extrude(sketch, 2, areas=[left, below], name="Plate")
    [problem] = model.problems
    assert problem.where.endswith("/plate/areas")
    assert "(20, 20)" in problem.message


def test_areas_side_by_side_become_one():
    _, part, sketch = drawing()
    cross(sketch)
    places = [(10, 30), (30, 30), (50, 30)]
    plate = part.extrude(sketch, 2, areas=[sketch.area_at(at) for at in places])
    assert part.volume == near(60 * 20 * 2)
    assert len(part.faces) == 6
    assert part.face(plate.side("l1")).area == near(120)


def test_lines_on_top_of_each_other():
    _, part, sketch = drawing()
    sketch.rectangle(20, 20)
    sketch.rectangle(20, 10, at=(20, 5))
    assert sizes(sketch) == near([200, 400])
    small = part.extrude(sketch, 1, areas=[sketch.area_at((30, 10))])
    assert part.volume == near(200)
    # The side there has the name of both lines.
    assert part.face(small.side("l2")).area == part.face(small.side("l8")).area


# Losing them


def test_a_picked_area_follows_its_sketch():
    model, part, sketch = drawing()
    model.set_variable("wide", 60)
    sketch.rectangle("wide", 20, at=(0, 20))
    sketch.rectangle(20, 60, at=(20, 0))
    part.extrude(sketch, 1, areas=[sketch.area_at((50, 30))], name="Plate")
    assert part.volume == near(400)
    model.set_variable("wide", 100)
    assert part.volume == near(60 * 20)
    model.set_variable("wide", 30)  # Now it ends inside the other one.
    [problem] = model.problems
    assert problem.where == "documents/areas/steps/plate/areas"


def test_a_new_line_through_a_picked_area_is_never_guessed():
    model, part, sketch = drawing()
    sketch.rectangle(40, 20)
    plate = part.extrude(sketch, 1, name="Plate")
    assert part.volume == near(800)
    sketch.path([(10, -5), (10, 25)])
    [problem] = model.problems
    assert problem.where.endswith("/plate/areas")
    with pytest.raises(ecad.BuildError):
        _ = part.volume
    plate.pick_areas([sketch.area_at((20, 10))])
    assert part.volume == near(600)


def test_a_loose_end_inside_changes_nothing_that_was_picked():
    model, part, sketch = drawing()
    sketch.rectangle(40, 20)
    part.extrude(sketch, 1, areas=sketch.areas)
    sketch.path([(10, -5), (10, 5)])
    assert model.problems == []
    assert part.volume == near(800)


def test_a_line_that_floats_in_an_area_may_be_an_open_hole():
    _, _, sketch = drawing()
    sketch.rectangle(40, 20)
    sketch.path([(10, 5), (20, 5), (20, 10)])
    [area] = sketch.areas
    assert area.problem


def test_the_two_ends_of_a_ring_differ_by_order():
    """A band across a ring leaves two pieces with the same shapes around them."""
    _, _, sketch = drawing()
    sketch.circle(40)
    sketch.circle(20)
    sketch.rectangle(60, 4, at=(-30, -2))
    top, bottom = sketch.area_at((0, 15)), sketch.area_at((0, -15))
    left, right = sketch.area_at((-15, 0)), sketch.area_at((15, 0))
    assert sorted(left.around) == sorted(right.around)
    assert len({*map(str, (top.around, bottom.around, left.around, right.around))}) == 4
    assert left.size == near(right.size)
    half = 2 * (asin(0.1) * 400 / 2 + 2 * sqrt(400 - 4) / 2)
    inner = 2 * (asin(0.2) * 100 / 2 + 2 * sqrt(100 - 4) / 2)
    assert left.size == near(half - inner)


def test_areas_that_nothing_tells_apart_cannot_be_picked():
    """A curve like a U cuts a piece off a circle on the left and on the right."""
    model, part, sketch = drawing()
    sketch.circle(20)
    point = ecad.PathPoint
    sketch.path(
        [
            point(-7, 20, ahead=(0, -48), type="free"),
            point(7, 20, behind=(0, -48), type="free"),
        ]
    )
    left, right = sketch.area_at((-9, 0)), sketch.area_at((9, 0))
    assert left.around == right.around
    assert left.problem and right.problem
    part.extrude(sketch, 1, areas=[left])
    [problem] = model.problems
    assert "apart" in problem.message


# Found by an agent that tried to break it


def loop_and_hole(part: Part) -> Sketch:
    """A curve that crosses itself, and a round hole beside it."""
    tool = part.add_sketch("Holes")
    point = ecad.PathPoint
    ends = [point(15, 5, ahead=(25, 20)), point(25, 5, behind=(-25, 20), type="free")]
    tool.path(ends)
    tool.circle(4, at=(5, 5))
    return tool


@pytest.mark.parametrize("in_halves", [False, True])
def test_the_loop_of_a_curve_cuts_and_adds(in_halves: bool):
    """Open CASCADE left it out of a cut without a word."""
    for step in ("cut", "add"):
        _, part, sketch = drawing()
        sketch.rectangle(40, 40)
        part.extrude(sketch, 4)
        tool = loop_and_hole(part)
        if in_halves:
            tool.path([(20, 0), (20, 30)])
        size = sum(area.size for area in tool.areas)
        assert size == pytest.approx(51.843 + 4 * pi, abs=1e-3)
        if step == "cut":
            part.cut(tool, areas=tool.areas)
            assert part.volume == near(4 * (1600 - size))
        else:
            part.extrude(tool, 6, areas=tool.areas)
            assert part.volume == near(4 * 1600 + 2 * size)


@pytest.mark.parametrize(
    ("small", "at", "big"),
    [(5, 52.49992, 100), (2, 499.002, 1000), (20, 19.999992, 20), (2, 500.9995, 1000)],
)
def test_circles_that_only_just_overlap(small: float, at: float, big: float):
    for is_turned in (False, True):
        model, part, sketch = drawing()
        circles = [(small, (at, 0)), (big, (0, 0))]
        for size, place in reversed(circles) if is_turned else circles:
            sketch.circle(size, at=place)
        assert all(area.size > 0 for area in sketch.areas)
        # Below 0.00001 mm, what lies in both is too thin to be anything.
        assert len(sketch.areas) == (2 if small == big else 3)
        part.extrude(sketch, 2)
        assert "touch or cross" in model.problems[0].message


def test_a_tiny_area_far_away():
    for x, y in ((0, 0), (1000, -700), (-973.7, 304.1)):
        for turn in range(20):
            _, _, sketch = drawing()
            way = complex(1, 0) * 1j ** (turn / 5)
            places = [0, 10 * way, 10 * way + 8j * way, 8j * way]
            sketch.path([(x + p.real, y + p.imag) for p in places], closed=True)
            tip = [4 * way, (4.005 - 0.01j) * way, 4.01 * way]
            sketch.path([(x + p.real, y + p.imag) for p in tip])
            small, large = sizes(sketch)
            assert small == pytest.approx(0.01 * 0.01 / 2, rel=0.01)
            assert large == near(80)


def test_curves_almost_on_top_of_each_other_are_refused_quickly():
    model, part, sketch = drawing()
    point = ecad.PathPoint
    for off in (0, 0.000015):
        ends = [
            point(0, 0, ahead=(300, 400), type="free"),
            point(1000, 0, behind=(-300, 400 + off), type="free"),
        ]
        sketch.path(ends)
    part.extrude(sketch, 1)
    assert "almost on top of each other" in model.problems[0].message


# Asking for them


def test_what_the_api_refuses():
    model, part, sketch = drawing()
    sketch.rectangle(40, 20)
    with pytest.raises(ValueError, match="on l4"):
        sketch.area_at((0, 5))
    with pytest.raises(ValueError, match="isn't inside any area"):
        sketch.area_at((-5, 5))
    with pytest.raises(TypeError, match="areas has to be a list"):
        part.extrude(sketch, 1, areas=cast(Any, sketch.areas[0]))
    with pytest.raises(TypeError, match=r'or a list such as \["l1"'):
        part.extrude(sketch, 1, areas=["l1"])
    with pytest.raises(ValueError, match="empty"):
        part.extrude(sketch, 1, areas=[])
    with pytest.raises(ValueError, match="no line, arc, circle, curve or conic"):
        part.extrude(sketch, 1, areas=[["l9"]])
    assert "plate" not in model.extrudes


def test_a_cut_takes_areas_and_names():
    _, part, sketch = drawing()
    sketch.rectangle(40, 20)
    plate = part.extrude(sketch, 3)
    holes = part.add_sketch("Holes", on=plate.top)
    holes.circle(10, at=(10, 10))
    holes.rename_shape(holes.circle(10, at=(15, 10)).circle_id, "right")
    part.cut(holes, areas=[["-o1", "right"]])
    lens = 2 * 25 * acos(0.5) - 5 / 2 * sqrt(4 * 25 - 25)
    assert part.volume == near(3 * (800 - 25 * pi + lens))


# Random sketches


def random_sketch(seed: int):
    rng = random.Random(seed)
    model, part, sketch = drawing()

    def spot():
        return (round(rng.uniform(0, 100), 2), round(rng.uniform(0, 100), 2))

    for _ in range(rng.randint(1, 3)):
        sketch.circle(round(rng.uniform(20, 70), 2), at=spot())
    for _ in range(rng.randint(1, 3)):
        sketch.path([spot(), spot(), spot()], closed=True)
    ends = [ecad.PathPoint(*spot(), ahead=spot(), type="free") for _ in range(2)]
    sketch.path(ends)
    return rng, model, part, sketch


def inside(outline: list[complex], place: complex) -> bool:
    """How often an outline of many points goes round a place, counted sideways."""
    count = 0
    for a, b in zip(outline, outline[1:] + outline[:1], strict=True):
        if (a.imag > place.imag) != (b.imag > place.imag):
            at = a.real + (place.imag - a.imag) * (b.real - a.real) / (b.imag - a.imag)
            count += at > place.real
    return count % 2 == 1


@pytest.mark.parametrize("seed", only_awake(range(4), range(12)))
def test_random_sketches(seed: int):
    rng, model, part, sketch = random_sketch(seed)
    built = model.rebuild().sketches["outline"]
    found = find_areas(built.source, built.solved)
    good = [area for area in found.areas if not area.problem and area.size > 0.01]
    assert good

    # Every place is in one area at most, and in the one that `at` says.
    for _ in range(100):
        place = complex(rng.uniform(-20, 120), rng.uniform(-20, 120))
        around = []
        for index, area in enumerate(found.areas):
            outlines = [area.region.outside, *area.region.holes]
            loops = [[p for run in o for p in run.points()[:-1]] for o in outlines]
            if inside(loops[0], place) and not any(inside(o, place) for o in loops[1:]):
                around.append(index)
        assert len(around) <= 1
        if around:
            assert found.at((place.real, place.imag)) == around[0]

    # What it makes is as big as the area, and its name finds it again.
    step = part.extrude(sketch, 2, areas=[good[0].around])
    for area in good[:6]:
        step.pick_areas([area.around])
        assert model.problems == []
        assert part.volume == pytest.approx(2 * area.size, rel=1e-6)
        assert part.solid.is_valid
