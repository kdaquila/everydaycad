"""Adding constraints on purpose, what they are refused for, and what holds a thing."""

import math
from pathlib import Path

import pytest

import everydaycad as ecad
from everydaycad import format_types as ft
from everydaycad.api import Model, Part, Sketch
from everydaycad.formulas import Formulas
from everydaycad.relations import SketchError
from everydaycad.solver import check


def blank() -> Sketch:
    return ecad.new("Test").add_sketch("Outline", on="XY")


type Spot = tuple[float, float]


def lines(sketch: Sketch, *ends: tuple[Spot, Spot]) -> list[str]:
    return [sketch._line(sketch._point(*a), sketch._point(*b)) for a, b in ends]


def circle(sketch: Sketch, size: float, at: tuple[float, float]) -> str:
    """One that only has a size, and lies wherever it is drawn."""
    made = sketch.circle(size, at=at)
    for id in list(sketch.dimensions):
        if id != made.diameter_id and int(id[1:]) > int(made.diameter_id[1:]):
            sketch.remove_dimension(id)
    return made.circle_id


def center(sketch: Sketch, circle: str) -> tuple[float, float]:
    shape = sketch.shape(circle)
    assert shape.kind == "circle"
    return spot(sketch, shape.center)


def spot(sketch: Sketch, point: str) -> tuple[float, float]:
    return next(p.at for p in sketch.data.points if p.id == point)


def start(sketch: Sketch, line: str) -> str:
    shape = sketch.shape(line)
    assert shape.kind == "line"
    return shape.start


def way(sketch: Sketch, line: str) -> tuple[float, float]:
    shape = sketch.shape(line)
    assert shape.kind == "line"
    (ax, ay), (bx, by) = spot(sketch, shape.start), spot(sketch, shape.end)
    return bx - ax, by - ay


def test_adds_each_kind():
    sketch = blank()
    a, b = lines(sketch, ((0, 0), (30, 2)), ((0, 10), (20, 14)))
    assert sketch.horizontal(a) == "c1"
    assert way(sketch, a)[1] == 0
    sketch.parallel(a, b)
    assert way(sketch, b)[1] == pytest.approx(0, abs=1e-6)
    sketch.equal(a, b)
    assert way(sketch, a)[0] == pytest.approx(way(sketch, b)[0])
    assert [rule.kind for rule in sketch.constraints.values()] == [
        "horizontal",
        "parallel",
        "equal",
    ]

    c, d = lines(sketch, ((50, 0), (52, 30)), ((60, 0), (90, 3)))
    sketch.vertical(c)
    sketch.perpendicular(c, d)
    assert way(sketch, d)[1] == pytest.approx(0, abs=1e-6)
    point = sketch._point(40, 40)
    sketch.midpoint(point, c)
    assert spot(sketch, point)[0] == pytest.approx(spot(sketch, "p5")[0])
    assert check(sketch.data, Formulas([])).repeated == []


def test_coincident_covers_what_is_picked():
    sketch = blank()
    one, two = circle(sketch, 20, (3, 1)), circle(sketch, 8, (30, 5))
    sketch.coincident(one, two)
    assert center(sketch, one) == pytest.approx(center(sketch, two))
    a, b = lines(sketch, ((50, 0), (70, 0)), ((80, 3), (99, 5)))
    sketch.coincident(a, b)
    (ax, ay), (bx, by) = way(sketch, a), way(sketch, b)
    assert ax * by == pytest.approx(ay * bx, abs=1e-4)
    on = sketch._point(-9, 9)
    sketch.coincident(on, one)
    assert math.dist(spot(sketch, on), center(sketch, one)) == pytest.approx(10)
    sketch.coincident(on, "origin")
    assert spot(sketch, on) == (0, 0)


def test_mirrors_and_touches():
    sketch = blank()
    (axis,) = lines(sketch, ((0, -20), (0, 20)))
    left, right = sketch._point(-10, 3), sketch._point(12, 5)
    sketch.vertical(axis)
    sketch.symmetric(left, right, about=axis)
    (ax, ay), (bx, by) = spot(sketch, left), spot(sketch, right)
    x = spot(sketch, "p1")[0]
    assert (ax + bx) / 2 == pytest.approx(x)
    assert ay == pytest.approx(by)

    (line,) = lines(sketch, ((40, 0), (80, 0)))
    round = circle(sketch, 10, (60, 7))
    sketch.tangent(line, round)
    dx, dy = way(sketch, line)
    x, y = center(sketch, round)
    sx, sy = spot(sketch, start(sketch, line))
    off = abs(dx * (y - sy) - dy * (x - sx)) / math.hypot(dx, dy)
    assert off == pytest.approx(5)


@pytest.mark.parametrize(
    "corners",
    [
        [(0, 0), (40, 3), (30, 35)],
        [(0, 0), (50, 0), (50, 20), (0, 20)],
        [(0, 0), (30, -4), (55, 20), (30, 52), (-8, 30)],
        [(0, 0), (20, 5), (28, 25), (10, 38), (-12, 30), (-25, 9)],
        [(0, 0), (-8, 30), (30, 52), (55, 20), (30, -4)],
    ],
)
def test_makes_a_drawn_shape_regular(corners: list[tuple[float, float]]):
    sketch = blank()
    points = [sketch._point(*at) for at in corners]
    sides = [
        sketch._line(a, b) for a, b in zip(points, points[1:] + points[:1], strict=True)
    ]
    sketch.regular(sides)
    sizes = [math.hypot(*way(sketch, side)) for side in sides]
    assert sizes == pytest.approx([sizes[0]] * len(sides), abs=1e-5)
    assert sizes[0] > 5
    # It is still about where it was drawn.
    for point, at in zip(points, corners, strict=True):
        assert math.dist(spot(sketch, point), at) < 40


def test_a_clash_names_the_others_and_changes_nothing():
    sketch = blank()
    box = sketch.rectangle(40, 20)
    before = sketch.data.model_copy(deep=True)
    with pytest.raises(SketchError, match="would clash with") as caught:
        sketch.equal(box.bottom_line, box.right_line)
    assert {box.width_id, box.height_id} <= set(caught.value.clashing)
    assert "Nothing was changed" in str(caught.value)
    assert sketch.data == before


def test_what_is_held_already_is_refused():
    sketch = blank()
    box = sketch.rectangle(40, 20)
    before = sketch.data.model_copy(deep=True)
    for again in (
        lambda: sketch.parallel(box.bottom_line, box.top_line),
        lambda: sketch.equal(box.bottom_line, box.top_line),
        lambda: sketch.horizontal(box.bottom_line),
    ):
        with pytest.raises(SketchError, match="already"):
            again()
    assert sketch.data == before


def test_what_only_happens_to_be_true_is_added():
    sketch = blank()
    a, b = lines(sketch, ((0, 0), (30, 0)), ((0, 10), (30, 10)))
    sketch.parallel(a, b)
    sketch.equal(a, b)
    with pytest.raises(SketchError, match="already"):
        sketch.parallel(b, a)


def test_what_makes_no_sense_is_refused():
    sketch = blank()
    a, b = lines(sketch, ((0, 0), (30, 0)), ((0, 10), (30, 10)))
    with pytest.raises(SketchError, match="tangent"):
        sketch.tangent(a, b)
    with pytest.raises(SketchError, match="l9"):
        sketch.equal(a, "l9")
    assert not sketch.constraints
    with pytest.raises(KeyError):
        sketch.remove_constraint("c4")


def test_removing_one_leaves_everything_where_it_is():
    sketch = blank()
    a, b = lines(sketch, ((0, 0), (30, 2)), ((0, 10), (20, 14)))
    sketch.horizontal(a)
    tie = sketch.equal(a, b)
    before = [point.at for point in sketch.data.points]
    sketch.remove_constraint(tie)
    assert [point.at for point in sketch.data.points] == before
    assert list(sketch.constraints) == ["c1"]


def test_says_what_holds_something():
    sketch = blank()
    box = sketch.rectangle(40, 20)
    far = start(sketch, box.top_line)
    held = sketch.held_by(far)
    assert {box.width_id, box.height_id} <= set(held)
    sketch.remove_dimension(box.height_id)
    assert sketch.held_by(far) == []


def test_what_does_not_matter_is_not_named():
    sketch = blank()
    box = sketch.rectangle(40, 20)
    other = sketch.circle(10, at=(100, 50))
    held = set(sketch.held_by(start(sketch, box.top_line)))
    assert other.diameter_id not in held


# Outside the sketch


def plate_with_sketch() -> tuple[Model, Sketch]:
    model = ecad.new("Test")
    part = model.add_part("Plate")
    base = part.add_sketch("Base", on="XY")
    base.rectangle(40, 20)
    base.circle(6, at=(20, 10))
    plate = part.extrude(base, 5, name="Plate")
    return model, part.add_sketch("More", on=plate.top)


def find_edge(model: Model, *wanted: tuple[float, float, float]) -> str:
    """The straight edge around the top or side of the plate with these ends."""
    part = next(iter(model.parts.values()))
    for edge in part.edges:
        if edge.ends and {tuple(round(n, 6) for n in at) for at in edge.ends} == {
            *wanted
        }:
            return edge.name
    raise AssertionError("There is no such edge.")


def round_edge(part: Part) -> str:
    """The top of the hole."""
    return next(
        edge.name
        for edge in part.edges
        if edge.center and edge.radius == 3 and edge.center[2] == 5
    )


def test_ties_to_edges_outside():
    model, sketch = plate_with_sketch()
    part = next(iter(model.parts.values()))
    xs = sorted({corner.at[0] for corner in part.corners})
    ys = sorted({corner.at[1] for corner in part.corners})
    side = find_edge(model, (xs[0], ys[0], 5), (xs[1], ys[0], 5))
    upright = find_edge(model, (xs[1], ys[1], 0), (xs[1], ys[1], 5))
    hole = round_edge(part)

    point = sketch._point(3, 3)
    sketch.coincident(point, upright)  # It goes through the sketch there.
    assert spot(sketch, point) == pytest.approx((xs[1], ys[1]))
    on = sketch._point(7, 4)
    sketch.coincident(on, side)
    assert spot(sketch, on)[1] == pytest.approx(ys[0])
    (line,) = lines(sketch, ((0, 8), (20, 12)))
    sketch.parallel(line, side)
    assert way(sketch, line)[1] == pytest.approx(0, abs=1e-6)
    rim = sketch._point(21, 14)
    sketch.coincident(rim, hole)
    round = model.rebuild().places[sketch.id].outside[hole]
    assert math.dist(spot(sketch, rim), round.points[0]) == pytest.approx(3)

    assert model.problems == []
    assert point not in sketch.loose
    assert on in sketch.loose
    sketch.drag(on, (25, 30))
    assert spot(sketch, on) == pytest.approx((25, ys[0]))


def test_what_is_tied_to_a_lost_edge_stays_put():
    model, sketch = plate_with_sketch()
    part = next(iter(model.parts.values()))
    hole = round_edge(part)
    rim = sketch._point(21, 14)
    tie = sketch.coincident(rim, hole)
    at = spot(sketch, rim)

    base = model.sketches["base"]
    base.data.shapes = [s for s in base.data.shapes if s.kind != "circle"]
    base.data.dimensions = [d for d in base.data.dimensions if d.id in {"d1", "d2"}]
    (problem,) = [p for p in model.problems if "more" in p.where]
    assert problem.where.endswith(f"constraints/{tie}")
    assert model.rebuild().sketches["more"].solved.points[rim] == pytest.approx(at)
    # It can still be moved, and the lost tie taken out.
    assert rim in sketch.loose
    sketch.remove_constraint(tie)
    assert spot(sketch, rim) == pytest.approx(at)

    with pytest.raises(SketchError, match="can't be found"):
        sketch.coincident(rim, hole)


def test_saves_and_opens(tmp_path: Path):
    model, sketch = plate_with_sketch()
    part = next(iter(model.parts.values()))
    hole = round_edge(part)
    sketch.coincident(sketch._point(21, 14), hole)
    model.save(tmp_path / "test.ecad.json")
    again = ecad.open(tmp_path / "test.ecad.json").sketches["more"]
    (rule,) = again.constraints.values()
    assert rule.items == ("p1", hole)


def test_what_is_tied_keeps_its_size_if_it_can():
    sketch = blank()
    (wall, slanted) = lines(sketch, ((0, 0), (0, 40)), ((10, 60), (40, 90)))
    # Without a size of its own, a circle could also grow until it touches.
    sketch.data.points.append(ft.Point(id="p90", at=(30, 20)))
    sketch.data.shapes.append(ft.Circle(id="o1", kind="circle", center="p90", radius=5))
    sketch.tangent("o1", wall)
    assert sketch.data.shapes[-1].model_dump()["radius"] == pytest.approx(5)
    assert spot(sketch, "p90")[0] == pytest.approx(
        spot(sketch, start(sketch, wall))[0] + 5
    )
    sketch.horizontal(slanted)
    assert abs(way(sketch, slanted)[0]) == pytest.approx(math.hypot(30, 30))


def test_mirrors_a_roof_that_meets_on_the_mirror_line():
    sketch = blank()
    low, high, left, right = (
        sketch._point(*at) for at in [(0, 0), (1, 40), (-20, 30), (23, 28)]
    )
    mirror = sketch._line(low, high)
    sides = sketch._line(low, left), sketch._line(low, right)
    sketch.symmetric(*sides, about=mirror)
    assert way_is_mirrored(sketch, left, right, mirror)


def way_is_mirrored(sketch: Sketch, a: str, b: str, mirror: str) -> bool:
    dx, dy = way(sketch, mirror)
    (ax, ay), (bx, by) = spot(sketch, a), spot(sketch, b)
    x, y = spot(sketch, start(sketch, mirror))
    middle = (ax + bx) / 2 - x, (ay + by) / 2 - y
    square = (bx - ax) * dx + (by - ay) * dy
    return abs(square) < 1e-4 and abs(middle[0] * dy - middle[1] * dx) < 1e-4


def test_ends_that_a_mirror_puts_together_leave_the_rest_alone():
    sketch = blank()
    low, high, left, right, apart = (
        sketch._point(*at) for at in [(0, 0), (1, 40), (-20, 30), (23, 28), (2, 1)]
    )
    mirror = sketch._line(low, high)
    sides = sketch._line(low, left), sketch._line(apart, right)
    sketch.symmetric(*sides, about=mirror)
    assert spot(sketch, apart) == pytest.approx(spot(sketch, low), abs=1e-5)
    # planegcs calls that a clash as soon as anything else has to be solved.
    far = sketch._point(100, 0), sketch._point(120, 7)
    sketch.horizontal(*far)
    assert spot(sketch, far[0])[1] == pytest.approx(spot(sketch, far[1])[1])


def test_mirrored_lines_that_share_a_point_keep_it_on_the_mirror():
    sketch = blank()
    low, high, top, left, right = (
        sketch._point(*at) for at in [(0, -20), (0, 40), (30, 10), (-20, 30), (23, 28)]
    )
    mirror = sketch._line(low, high)
    sides = sketch._line(top, left), sketch._line(top, right)
    sketch.symmetric(*sides, about=mirror)
    x, y = way(sketch, mirror)
    (ax, ay), (bx, by) = spot(sketch, low), spot(sketch, top)
    assert (bx - ax) * y - (by - ay) * x == pytest.approx(0, abs=1e-4)
    assert math.dist(spot(sketch, left), spot(sketch, right)) > 1


def test_a_free_line_slides_instead_of_turning_round():
    sketch = blank()
    (line,) = lines(sketch, ((10, 0), (20, 0)))
    sketch.coincident("p2", "origin")
    assert way(sketch, line) == pytest.approx((10, 0))
    assert spot(sketch, "p2") == pytest.approx((0, 0))


def test_a_harmless_loop_of_directions_is_not_the_clash():
    sketch = blank()
    made = sketch.rectangle(40, 20)
    sketch.remove_dimension(made.height_id)
    lines_apart = [made.bottom_line, made.top_line]
    apart = ft.Dimension(id="d9", kind="distance", items=lines_apart, value=20)
    sketch.data.dimensions.append(apart)
    with pytest.raises(SketchError) as caught:
        sketch.equal(made.bottom_line, made.right_line)
    assert {made.width_id, "d9"} <= set(caught.value.clashing)


def test_shares_its_center_with_a_round_edge():
    model, sketch = plate_with_sketch()
    hole = round_edge(next(iter(model.parts.values())))
    ring = circle(sketch, 12, at=(20, 20))
    sketch.coincident(ring, hole)
    round = model.rebuild().places[sketch.id].outside[hole]
    assert center(sketch, ring) == pytest.approx(round.points[0])


def test_an_edge_that_ends_before_the_sketch_does_not_go_through_it():
    model = ecad.new("Test")
    part = model.add_part("Plate")
    base = part.add_sketch("Base")
    base.rectangle(40, 20)
    plate = part.extrude(base, 5)
    leaning = part.add_plane("Leaning", plate.top, toward_x=5, at=(60, 0))
    sketch = part.add_sketch("More", on=leaning)
    point = sketch._point(5, 5)
    with pytest.raises(SketchError, match="goes through it"):
        sketch.coincident(point, f"{plate.id}/l1 & {plate.id}/top")
