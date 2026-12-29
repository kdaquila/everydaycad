"""Deleting a piece between crossings. Every place and size was worked out by hand."""

import random
from itertools import pairwise
from math import cos, sin, sqrt, tau
from typing import Any

import pytest
from dormant import dormant

import everydaycad as ecad
from everydaycad import flat, format
from everydaycad import format_types as ft
from everydaycad.api import Part, Sketch
from everydaycad.motion import look_at
from everydaycad.trim import NewIds, trim

ENOUGH = 2e-5  # mm. Places in a file are rounded.


def drawing() -> tuple[ecad.Model, Part, Sketch]:
    model = ecad.new("Trims")
    part = model.add_part("Plate")
    return model, part, part.add_sketch("Outline")


def near(value: Any) -> Any:
    return pytest.approx(value, rel=1e-7, abs=1e-5)


def at(sketch: Sketch, point: str) -> tuple[float, float]:
    return next(it.at for it in sketch.data.points if it.id == point)


def ends(sketch: Sketch, shape: str) -> list[Any]:
    found = sketch.shape(shape)
    assert not isinstance(found, ft.Circle)
    return [near(at(sketch, found.start)), near(at(sketch, found.end))]


def held_to(sketch: Sketch, rule: str) -> str:
    found = sketch.constraints[rule]
    assert found.kind == "coincident"
    return found.items[1]


def ids(things: Any) -> list[str]:
    return [it.id for it in things]


# What is left


def test_an_end_goes_and_the_new_one_stays_on_what_cut_it():
    _, _, sketch = drawing()
    sketch.path([(0, 0), (40, 0)])
    sketch.path([(30, -10), (30, 10)])
    result = sketch.trim("l1", (38, 1))
    assert result.shapes == ["l1"]
    assert ends(sketch, "l1") == [(0, 0), (30, 0)]
    assert ids(sketch.data.points) == ["p1", "p3", "p4", "p5"]  # p2 went with it
    [rule] = result.constraints
    assert held_to(sketch, rule) == "l2"
    # It follows the other line, and slides along it.
    sketch.drag("l2", (35, 5), at=(30, 5))
    assert at(sketch, result.ends[0])[0] == near(at(sketch, "p3")[0])


def test_a_piece_in_the_middle_leaves_two():
    _, _, sketch = drawing()
    sketch.path([(0, 0), (40, 0)])
    sketch.path([(10, -10), (10, 10)])
    sketch.path([(30, -10), (30, 10)])
    result = sketch.trim("l1", (20, 0))
    assert result.shapes == ["l1", "l4"]
    assert ends(sketch, "l1") == [(0, 0), (10, 0)]
    assert ends(sketch, "l4") == [(30, 0), (40, 0)]
    assert [held_to(sketch, rule) for rule in result.constraints] == ["l2", "l3"]
    assert ids(sketch.data.shapes) == ["l1", "l4", "l2", "l3"]


def test_a_circle_becomes_an_arc():
    _, _, sketch = drawing()
    circle = sketch.circle(20)
    sketch.path([(-20, 5), (20, 5)])
    x = sqrt(75)
    result = sketch.trim(circle.circle_id, (0, 10))
    assert result.shapes == [circle.circle_id]
    assert sketch.shape(circle.circle_id).kind == "arc"
    assert ends(sketch, circle.circle_id) == [(-x, 5), (x, 5)]
    assert circle.diameter_id in sketch.dimensions
    # The other way round, over the place where a circle starts.
    _, _, sketch = drawing()
    circle = sketch.circle(20)
    sketch.path([(5, -20), (5, 20)])
    sketch.trim(circle.circle_id, (10, 0))
    assert ends(sketch, circle.circle_id) == [(5, x), (5, -x)]


def test_an_arc():
    _, _, sketch = drawing()
    arc = sketch.arc((10, 0), (-10, 0), 10)
    sketch.path([(0, 0), (20, 20)])
    sketch.path([(0, 0), (-20, 20)])
    half = 10 / sqrt(2)
    result = sketch.trim(arc.arc_id, (0, 10))
    assert ends(sketch, arc.arc_id) == [(10, 0), (half, half)]
    assert ends(sketch, result.shapes[1]) == [(-half, half), (-10, 0)]
    assert arc.radius_id in sketch.dimensions


def test_a_curve_keeps_its_shape():
    _, _, sketch = drawing()
    sketch.path([(0, 0), ecad.PathPoint(30, 20, ahead=(10, 0)), (60, 0)])
    sketch.path([(20, -10), (20, 30)])
    before = flat.read_shapes(sketch.data, place(sketch))["s1"]
    result = sketch.trim("s1", (5, 1))
    after = flat.read_shapes(sketch.data, place(sketch))["s1"]
    for part in range(11):
        spot = after.at(part / 10)
        assert abs(before.at(before.nearest(spot)) - spot) < ENOUGH
    assert at(sketch, result.ends[0])[0] == near(20)
    # The middle point had handles of the same length, which these aren't any more.
    assert next(p.type for p in sketch.data.points if p.id == "p2") == "smooth"


def test_a_loop_is_cut_off_and_the_rest_stays_joined():
    _, _, sketch = drawing()
    sketch.path(
        [
            ecad.PathPoint(0, 0, "free", ahead=(60, 40)),
            ecad.PathPoint(20, 0, "free", behind=(-60, 40)),
        ]
    )
    curve = flat.read_shapes(sketch.data, place(sketch))["s1"]
    top = curve.at(0.5)
    ids = NewIds(("p8", "p9", "p10", "p11"), "s9", ("c7", "c8", "c9", "c10"))
    spot = (top.real, top.imag)
    found = trim(sketch.data, [], {}, "s1", spot, ids)
    assert found
    assert found.loose == []
    result = sketch.trim("s1", spot)
    assert len(result.shapes) == 2
    assert len(result.ends) == 1
    first, second = (sketch.shape(id) for id in result.shapes)
    assert isinstance(first, ft.Curve)
    assert isinstance(second, ft.Curve)
    assert first.end == second.start == result.ends[0]


def test_ending_on_a_line_counts_as_crossing_it():
    _, _, sketch = drawing()
    sketch.path([(0, 0), (40, 0)])
    sketch.path([(15, 0), (15, 20)])
    tie = sketch.coincident("p3", "l1")
    result = sketch.trim("l1", (30, 0))
    # Held to the point that is there. That it is on the line goes without saying now.
    assert held_to(sketch, result.constraints[0]) == "p3"
    assert result.lost == [tie]


def test_a_corner_from_two_crossing_lines():
    _, _, sketch = drawing()
    sketch.path([(0, 0), (40, 0)])
    sketch.path([(30, -10), (30, 20)])
    [end] = sketch.trim("l1", (38, 0)).ends
    result = sketch.trim("l2", (30, -8))
    assert held_to(sketch, result.constraints[0]) == end
    assert len(result.lost) == 1  # The first end was on the line. Now they meet.
    sketch.drag(end, (33, 3))
    assert at(sketch, end) == near(at(sketch, result.ends[0]))


def test_construction_lines_cut_and_can_be_cut():
    _, _, sketch = drawing()
    sketch.path([(0, 0), (40, 0)])
    sketch.path([(30, -10), (30, 10)], construction=True)
    assert held_to(sketch, sketch.trim("l1", (38, 0)).constraints[0]) == "l2"
    sketch.trim("l2", (30, 8))
    line = sketch.shape("l2")
    assert line.construction
    assert ends(sketch, "l2") == [(30, -10), (30, 0)]


def test_an_end_stays_on_the_curve_it_was_cut_against():
    _, _, sketch = drawing()
    sketch.path([(0, 0), (40, 0)])
    sketch.path(
        [ecad.PathPoint(20, -10, "free", ahead=(9, 9)), (30, 10)],
    )
    result = sketch.trim("l1", (39, 0))
    [end] = result.ends
    [tie] = result.constraints
    assert sketch.constraints[tie].items == (end, "s1")

    def off() -> float:
        curve = flat.read_shapes(sketch.data, place(sketch))["s1"]
        at = complex(*place(sketch).points[end])
        return abs(curve.at(curve.nearest(at)) - at)

    assert off() < 1e-6
    [start, *_] = [it.id for it in sketch.data.points if it.at == (20, -10)]
    sketch.drag(start, (24, -14))
    assert off() < 1e-6


@pytest.mark.parametrize("is_conic", [False, True])
def test_what_is_tied_to_a_curve_stays_on_the_part_where_it_is(is_conic: bool):
    _, _, sketch = drawing()
    if is_conic:
        curve = sketch.conic((0, 0), (60, 0), (30, 50), 0.5).conic_id
    else:
        first = ecad.PathPoint(0, 0, "free", ahead=(20, 35))
        last = ecad.PathPoint(60, 0, "free", behind=(-20, 35))
        [curve] = sketch.path([first, last]).shapes
    for x in (25, 35):
        sketch.path([(x, -5), (x, 60)])
    dots = [sketch.path([(x, 40), (x, 50)]).points[0] for x in (10, 30, 50)]
    ties = [sketch.coincident(dot, curve) for dot in dots]
    top = sketch.path([(0, 70), (12, 75)]).shapes[0]
    touch = sketch.tangent(top, curve)
    result = sketch.trim(curve, (30, 26))
    first, second = result.shapes
    # The tangent line touches it on the left, as it goes up there.
    assert {*ties, touch} & {*result.lost} == {ties[1]}
    assert sketch.constraints[ties[0]].items == (dots[0], first)
    assert sketch.constraints[ties[2]].items == (dots[2], second)
    assert first in sketch.constraints[touch].items
    assert len(result.constraints) == 2
    shapes = flat.read_shapes(sketch.data, place(sketch))
    for end, id in zip(result.ends, (first, second), strict=True):
        at = complex(*place(sketch).points[end])
        assert abs(shapes[id].at(shapes[id].nearest(at)) - at) < 1e-6


@pytest.mark.parametrize(
    ("spot", "message"), [((20, 0), "right where"), ((20.000001, 0), "right where")]
)
def test_says_when_two_pieces_are_as_near(spot: tuple[float, float], message: str):
    _, _, sketch = drawing()
    sketch.path([(0, 0), (40, 0)])
    sketch.path([(20, -10), (20, 10)])
    before = sketch.data.model_copy(deep=True)
    with pytest.raises(ecad.SketchError, match=message):
        sketch.trim("l1", spot)
    assert sketch.data == before


def test_nothing_crosses():
    _, _, sketch = drawing()
    sketch.path([(0, 0), (40, 0), (40, 30)])
    with pytest.raises(ecad.SketchError, match="all one piece"):
        sketch.trim("l1", (10, 0))
    sketch.circle(10, at=(60, 60))
    sketch.path([(50, 65), (70, 65)])  # touches it at one place
    with pytest.raises(ecad.SketchError, match="all one piece"):
        sketch.trim("o1", (60, 55))


# Constraints and dimensions


def test_what_is_still_true_stays():
    _, _, sketch = drawing()
    sketch.path([(0, 0), (40, 0)])
    sketch.path([(0, 20), (40, 20)])
    sketch.path([(30, -10), (30, 10)])
    kept = [
        sketch.horizontal("l1"),
        sketch.parallel("l1", "l2"),
        sketch.perpendicular("l1", "l3"),
    ]
    gone = [sketch.equal("l1", "l2")]
    sketch.data.dimensions.append(
        ft.Dimension(id="d1", kind="distance", items=["l1"], value=40)
    )
    sketch.data.dimensions.append(
        ft.Dimension(id="d2", kind="distance", items=["l1", "l2"], value=20)
    )
    result = sketch.trim("l1", (38, 0))
    assert result.lost == [*gone, "d1"]
    assert [*sketch.constraints] == [*kept, *result.constraints]
    assert [*sketch.dimensions] == ["d2"]


def test_the_far_ends_of_two_halves_stay_level_and_as_far_apart():
    _, _, sketch = drawing()
    sketch.path([(0, 0), (40, 0)])
    sketch.path([(10, -10), (10, 10)])
    sketch.path([(30, -10), (30, 10)])
    level = sketch.horizontal("l1")
    sketch.data.dimensions.append(
        ft.Dimension(id="d1", kind="distance", items=["l1"], value=40)
    )
    result = sketch.trim("l1", (20, 0))
    assert result.lost == []
    assert sketch.constraints[level].items == ["p1", "p2"]
    assert sketch.data.dimensions[0].items == ["p1", "p2"]


def test_a_polygon_isnt_one_any_more():
    _, _, sketch = drawing()
    polygon = sketch.polygon(4, side=20)
    sketch.path([(0, -40), (0, 40)])
    result = sketch.trim(polygon.lines[0], (5, -10))
    assert any(rule not in sketch.constraints for rule in result.lost)
    assert sketch.loose


def test_a_mirrored_circle_can_be_cut_and_isnt_mirrored_any_more():
    _, _, sketch = drawing()
    sketch.path([(0, -30), (0, 30)], construction=True)
    sketch.circle(20, at=(-30, 0))
    sketch.circle(20, at=(30, 0))
    rule = sketch.symmetric("o1", "o2", "l1")
    sketch.path([(30, -20), (30, 20)])
    result = sketch.trim("o2", (40, 0))
    assert result.lost == [rule]


def test_an_arc_that_mirrors_itself_stays_where_it_is():
    _, _, sketch = drawing()
    sketch.path([(0, -30), (0, 30)], construction=True)
    sketch.arc((20, 0), (-20, 0), 20)
    rule = sketch.symmetric("a1", "a1", "l1")
    sketch.path([(10, 5), (10, 30)])
    result = sketch.trim("a1", (19, 6))
    assert rule in result.lost
    assert ends(sketch, "a1") == [(10, sqrt(300)), (-20, 0)]


def test_nothing_jumps_when_a_constraint_goes():
    _, _, sketch = drawing()
    sketch.path([(0, 0), (40, 0)])
    sketch.path([(0, 20), (30, 20)])
    sketch.path([(20, -10), (20, 30)])
    sketch.equal("l1", "l2")
    # Drawn elsewhere than where that puts it.
    next(p for p in sketch.data.points if p.id == "p2").at = (44, 0)
    before = place(sketch).points
    sketch.trim("l1", (38, 0))
    after = place(sketch).points
    for id in after.keys() & before.keys():
        assert after[id] == near(before[id])


# What is built on it


def crossed() -> tuple[ecad.Model, Part, Sketch]:
    """A square of 40, with an upright line through it at 10 and another at 30."""
    model, part, sketch = drawing()
    sketch.rectangle(40, 40)
    sketch.path([(10, -10), (10, 50)])
    sketch.path([(30, -10), (30, 50)])
    return model, part, sketch


def test_a_picked_area_stays_when_loose_ends_go():
    model, part, sketch = crossed()
    step = part.extrude(sketch, 5, areas=[sketch.area_at((20, 20))])
    sketch.trim("l5", (10, 45))
    sketch.trim("l5", (10, -5))
    assert part.volume == near(20 * 40 * 5)
    # The top line is cut on the left of it, and then on the right.
    names = step.areas
    sketch.trim("l3", (5, 40))
    sketch.trim("l3", (35, 40))
    assert step.areas == names
    assert part.volume == near(20 * 40 * 5)
    assert model.problems == []


def test_the_half_that_solids_are_built_on_keeps_the_id():
    model, part, sketch = drawing()
    sketch.rectangle(40, 40)
    for x in (10, 20, 30):
        sketch.path([(x, -10), (x, 50)])
    step = part.extrude(sketch, 5, areas=[sketch.area_at((35, 20))])
    before = part.face(step.side("l1")).center
    result = sketch.trim("l1", (15, 0))
    assert result.shapes == ["l8", "l1"]
    assert ends(sketch, "l1") == [(20, 0), (40, 0)]
    assert part.face(f"{step.id}/l1").center == near(before)
    assert model.problems == []


def test_an_area_beside_the_other_half_gets_its_new_name():
    model, part, sketch = drawing()
    sketch.rectangle(40, 40)
    for x in (10, 20, 30):
        sketch.path([(x, -10), (x, 50)])
    step = part.extrude(
        sketch, 5, areas=[sketch.area_at((5, 20)), sketch.area_at((35, 20))]
    )
    result = sketch.trim("l1", (15, 0))
    assert result.shapes == ["l1", "l8"]
    assert step.areas is not None
    assert "l1" in step.areas[0]
    assert "l8" in step.areas[1]
    assert part.volume == near(2 * 10 * 40 * 5)
    assert model.problems == []


def test_areas_that_become_one_are_followed_if_all_were_picked():
    model, part, sketch = crossed()
    step = part.extrude(
        sketch, 5, areas=[sketch.area_at((5, 20)), sketch.area_at((20, 20))]
    )
    sketch.trim("l5", (10, 20))
    assert step.areas is not None
    assert len(step.areas) == 1
    assert part.volume == near(30 * 40 * 5)
    assert model.problems == []


def test_an_area_that_grew_is_flagged_and_never_guessed():
    model, part, sketch = crossed()
    step = part.extrude(sketch, 5, areas=[sketch.area_at((20, 20))])
    names = step.areas
    sketch.trim("l5", (10, 20))
    assert step.areas == names
    [problem] = model.problems
    assert problem.where.endswith("/areas")
    assert "Pick again" in problem.message


def test_a_bigger_area_by_the_same_name_is_refused():
    _, part, sketch = drawing()
    sketch.circle(50, at=(30.25, 56.02))
    bent = ecad.PathPoint
    sketch.path(
        [
            bent(44.46, 18.84, "free", ahead=(50, 58)),
            bent(63.64, 23.83, "free", behind=(-39, 44)),
        ]
    )
    sketch.path(
        [
            bent(50.86, 42.2, "free", ahead=(-18, -44)),
            bent(64.09, 77.44, "free", behind=(-41, -46)),
        ]
    )
    [area] = [it for it in sketch.areas if it.around == ["o1", "-s1", "o1", "-s2"]]
    part.extrude(sketch, 1, areas=[area])
    before = sketch.data.model_copy(deep=True)
    with pytest.raises(ecad.SketchError, match="bigger area by the same name"):
        sketch.trim("o1", (49.57, 40.154))
    assert sketch.data == before


def test_a_plane_only_moves_if_the_start_of_its_line_goes():
    model, part, sketch = drawing()
    sketch.path([(0, 0), (100, 0), (100, 20), (0, 20)], closed=True)
    sketch.path([(20, -10), (20, 30)])
    sketch.path([(40, -10), (40, 30)])
    # Only the half at the end is built on, which would give that one the id.
    part.extrude(sketch, 5, areas=[sketch.area_at((70, 10))])
    plane = part.add_plane("Lean", on=sketch.line_name("l1"), toward_x=0)
    result = sketch.trim("l1", (30, 0))
    assert result.shapes[0] == "l1"
    assert result.moved == []
    assert plane.origin == near((0, 0, 0))
    assert model.problems == []

    _, part, sketch = drawing()
    sketch.path([(0, 0), (100, 0)])
    sketch.path([(20, -10), (20, 30)])
    plane = part.add_plane("Lean", on=sketch.line_name("l1"), toward_x=0)
    result = sketch.trim("l1", (5, 0))
    assert result.moved == [plane.id]
    assert plane.origin == near((20, 0, 0))


def test_a_rounded_corner_keeps_its_name():
    model, part, sketch = crossed()
    part.extrude(sketch, 5, areas=[sketch.area_at((20, 20))])
    edge = next(
        it
        for it in part.edges
        if it.name.count("/") == 2 and "top" not in it.name and "bottom" not in it.name
    )
    before = edge.name, edge.ends
    sketch.trim("l5", (10, 45))
    sketch.trim("l5", (10, -5))
    assert sorted(part.edge(before[0]).ends) == [near(at) for at in sorted(before[1])]
    assert model.problems == []


def test_the_file_can_be_saved_and_opened(tmp_path: Any):
    model, part, sketch = crossed()
    part.extrude(sketch, 5, areas=[sketch.area_at((20, 20))])
    sketch.trim("l1", (20, 0))
    sketch.circle(10, at=(60, 0))
    sketch.path([(60, -20), (60, 20)])
    sketch.trim("o1", (55, 0))
    model.save(tmp_path / "trims.ecad.json")
    again = ecad.open(tmp_path / "trims.ecad.json")
    assert format.to_text(again.file) == format.to_text(model.file)


# At random


def place(sketch: Sketch) -> Any:
    return look_at(sketch.data, sketch._model.file.variables).start


@pytest.mark.parametrize("sketches", [6, dormant(60)])
def test_only_the_piece_goes_whatever_is_drawn(sketches: int):
    """Everything else stays where it was, and it can still be solved."""
    chance = random.Random(20)
    trims = 0
    for _ in range(sketches):
        _, _, sketch = drawing()

        def spot() -> tuple[float, float]:
            return round(chance.uniform(0, 100), 2), round(chance.uniform(0, 100), 2)

        for _ in range(3):
            sketch.path([spot(), spot(), spot()])
        for _ in range(2):
            sketch.circle(round(chance.uniform(20, 70), 2), at=spot())
        x, y = spot()
        r, a = chance.uniform(20, 40), chance.uniform(0, tau)
        b = a + chance.uniform(1, 5)
        sketch.arc(
            (x + r * cos(a), y + r * sin(a)), (x + r * cos(b), y + r * sin(b)), r
        )
        sketch.path(
            [
                ecad.PathPoint(*spot(), "automatic"),
                ecad.PathPoint(*spot(), "automatic"),
                ecad.PathPoint(*spot(), ahead=spot()),
                spot(),
            ]
        )
        for shape in sketch.data.shapes:
            if shape.kind == "line" and chance.random() < 0.2:
                sketch.horizontal(shape.id)
        for _ in range(4):
            before = flat.read_shapes(sketch.data, place(sketch))
            id = chance.choice([*before])
            old = before[id]
            t = chance.random()
            try:
                result = sketch.trim(id, (old.at(t).real, old.at(t).imag))
            except ecad.SketchError as error:
                assert "all one piece" in str(error), str(error)
                continue
            trims += 1
            after = flat.read_shapes(sketch.data, place(sketch))
            left = [after[it] for it in result.shapes]
            assert away(old.at(t), left) > ENOUGH
            covered = sum(length(it) for it in left)
            assert covered < length(old)
            for new in left:
                for part in range(21):
                    assert away(new.at(part / 20), [old]) < ENOUGH
            for other in before.keys() - {id}:
                for part in range(21):
                    spot_there = before[other].at(part / 20)
                    assert away(spot_there, [after[other]]) < ENOUGH
    assert trims > 1.6 * sketches


def away(spot: complex, shapes: list[flat.Flat]) -> float:
    return min(abs(it.at(it.nearest(spot)) - spot) for it in shapes)


def length(shape: flat.Flat) -> float:
    return sum(abs(b - a) for a, b in pairwise(shape.at(n / 200) for n in range(201)))


def test_an_angle_and_a_tangent_survive():
    _, _, sketch = drawing()
    sketch.circle(20)
    sketch.path([(-30, 10), (30, 10)])
    touch = sketch.tangent("l1", "o1")
    sketch.path([(20, 0), (20, 30)])
    result = sketch.trim("l1", (28, 10))
    assert touch in sketch.constraints
    assert result.lost == []
    # It is cut where it touches the circle, too.
    result = sketch.trim("l1", (-20, 10))
    assert ends(sketch, "l1") == [(0, 10), (20, 10)]
    assert result.lost == []
    # An angle goes by the way that both lines point, which is the same.
    _, _, sketch = drawing()
    sketch.path([(0, 0), (40, 0)])
    sketch.path([(30, -10), (30, 10)])
    sketch.data.dimensions.append(
        ft.Dimension(id="d1", kind="angle", items=["l1", "l2"], value=90)
    )
    sketch.trim("l1", (38, 0))
    sketch.trim("l2", (30, -8))
    assert [*sketch.dimensions] == ["d1"]


def test_sizes_of_every_kind_after_a_trim():
    model, _, sketch = drawing()
    model.set_variable("gap", 20)
    sketch.path([(0, 5), (40, 5)])
    sketch.path([(0, 5), (30, 35)])
    sketch.path([(30, -10), (30, 10)])
    kept = [
        sketch.dimension("l1", "l2", beside=True, label=(4, 6)),
        sketch.dimension("l1", "origin", kind="distance"),
        sketch.dimension("p4", "l1", value="gap * 1.5"),
    ]
    gone = [sketch.dimension("l1", kind="horizontal")]
    before = {id: sketch.dimensions[id] for id in kept}
    result = sketch.trim("l1", (38, 5))
    assert result.lost == gone
    assert {**sketch.dimensions} == before
    assert not model.rebuild().problems


def test_a_circle_that_becomes_an_arc_keeps_its_diameter_and_place():
    model, _, sketch = drawing()
    circle = sketch.circle(20, at=(30, 10))
    sketch.path([(20, 10), (40, 10)])
    sizes = {**sketch.dimensions}
    result = sketch.trim(circle.circle_id, (30, 20))
    assert result.lost == []
    assert {**sketch.dimensions} == sizes
    assert not model.rebuild().problems


def test_a_label_stays_in_its_place_when_the_middle_of_its_line_moves():
    _, _, sketch = drawing()
    sketch.path([(0, 0), (40, 0)])
    sketch.path([(0, 20), (40, 20)])
    sketch.path([(30, -10), (30, 10)])
    sketch.dimension("l1", "l2", label=(10, 3))  # at (30, 13)
    sketch.trim("l1", (38, 0))
    assert sketch.data.dimensions[0].label == (15, 3)
