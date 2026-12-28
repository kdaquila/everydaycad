"""Conic curves: parts of ellipses, parabolas and hyperbolas."""

import math
from itertools import pairwise

import pytest

import everydaycad as ecad
from everydaycad import format_types as ft
from everydaycad import measure
from everydaycad.api import Sketch
from everydaycad.flat import Bow, Straight, meet, read_shapes
from everydaycad.format import check, parse, to_text
from everydaycad.relations import SketchError

ROUND = math.sqrt(2) - 1
"""The rho of a quarter of a circle."""


@pytest.fixture
def sketch() -> Sketch:
    return ecad.new("Conic").add_part("Part").add_sketch("Outline")


def conic(sketch: Sketch, id: str) -> ft.Conic:
    found = sketch.shape(id)
    assert isinstance(found, ft.Conic)
    return found


def bow(sketch: Sketch, id: str) -> Bow:
    result = sketch._model.rebuild().sketches[sketch.id]
    found = read_shapes(sketch.data, result.solved, guides=True)[id]
    assert isinstance(found, Bow)
    return found


def spot(shape: Bow, t: float) -> tuple[float, float]:
    place = shape.at(t)
    return place.real, place.imag


def lies_on(part: Bow, whole: Bow) -> bool:
    places = [part.at(t) for t in (0, 0.25, 0.5, 0.75, 1)]
    return all(abs(whole.at(whole.nearest(at)) - at) < 1e-5 for at in places)


def quarter(sketch: Sketch, rho: float = ROUND) -> None:
    """An area with a conic from one axis to the other."""
    made = sketch.conic((10, 0), (0, 10), (10, 10), rho)
    sketch.path([made.end, (0, 0), made.start])


# As flat shapes


@pytest.mark.parametrize("rho", [0.05, 0.3, ROUND, 0.4999, 0.5, 0.5001, 0.7, 0.95])
def test_sums_about_a_conic(rho: float):
    shape = Bow(1 + 2j, 9 + 8j, 12 - 3j, rho / (1 - rho))
    middle = (shape.start + shape.end) / 2
    assert shape.at(0.5) == pytest.approx(middle + (shape.corner - middle) * rho)

    step = 1e-5
    for t in (0.1, 0.4, 0.8):
        way = (shape.at(t + step) - shape.at(t - step)) / (2 * step)
        assert shape.way(t) == pytest.approx(way, rel=1e-6)
        bend = (shape.way(t + step) - shape.way(t - step)) / (2 * step)
        assert shape.bend(t) == pytest.approx(bend, rel=1e-5, abs=1e-5)
        beside = shape.at(t) + 0.01 * shape.way(t) / abs(shape.way(t)) * 1j
        assert shape.nearest(beside) == pytest.approx(t, abs=1e-6)

    # Against many short lines.
    count = 20000
    places = [shape.at(0.2 + 0.5 * n / count) for n in range(count + 1)]
    pairs = pairwise(places)
    size = sum((a.conjugate() * b).imag for a, b in pairs) / 2
    assert shape.swept(0.2, 0.7) == pytest.approx(size, rel=1e-6)
    assert lies_on(shape.part(0.2, 0.7), shape)


def test_where_a_conic_meets_others():
    shape = Bow(10 + 0j, 10 + 10j, 10j, ROUND / (1 - ROUND))
    [hit] = meet(shape, Straight(0j, 20 + 20j))
    assert hit.place == pytest.approx(complex(1, 1) * 10 / math.sqrt(2))
    [hit] = meet(shape, Bow(0j, 10 + 0j, 10 + 10j, 1))
    assert abs(hit.place) == pytest.approx(10)


# In solids


def test_a_quarter_of_a_circle(sketch: Sketch):
    quarter(sketch)
    [area] = sketch.areas
    assert area.size == pytest.approx(25 * math.pi)
    part = sketch._model.parts["Part"]
    body = part.extrude(sketch, 4)
    assert part.volume == pytest.approx(100 * math.pi, rel=1e-6)
    assert sketch._model.problems == []
    assert any(face.name == f"{body.id}/k1" for face in part.faces)


@pytest.mark.parametrize("rho", [0.2, 0.5, 0.8])
def test_a_solid_is_as_big_as_its_area(sketch: Sketch, rho: float):
    quarter(sketch, rho)
    part = sketch._model.parts["Part"]
    part.extrude(sketch, 4)
    assert part.volume == pytest.approx(sketch.areas[0].size * 4, rel=1e-6)


def test_a_tapered_one(sketch: Sketch):
    quarter(sketch)
    model = sketch._model
    part = model.parts["Part"]
    part.extrude(sketch, 4, taper=10)
    assert model.problems == []
    straight = 25 * math.pi * 4
    assert straight * 0.7 < part.volume < straight


def test_a_quarter_turns_into_half_a_ball(sketch: Sketch):
    quarter(sketch)
    part = sketch._model.parts["Part"]
    part.revolve(sketch, around="Y")
    assert sketch._model.problems == []
    assert part.volume == pytest.approx(2 / 3 * math.pi * 1000, rel=1e-6)


def test_one_that_bulges_over_the_axis_cant_turn(sketch: Sketch):
    made = sketch.conic((1, 0), (1, 20), (-8, 10), 0.5)
    sketch.path([made.end, (10, 10), made.start])
    sketch._model.parts["Part"].revolve(sketch, around="Y")
    assert any("axis" in str(problem) for problem in sketch._model.problems)


# In a sketch


def test_the_file_keeps_it(sketch: Sketch):
    quarter(sketch)
    text = to_text(sketch._model.file)
    file, problems = parse(text)
    assert not problems and check(file) == []
    assert to_text(file) == text


def test_it_follows_its_points(sketch: Sketch):
    made = sketch.conic((10, 0), (0, 10), (10, 10))
    assert sketch.freedoms == []
    sketch.remove_items(*sketch.dimensions, *sketch.constraints)
    assert len(sketch.freedoms) == 6
    sketch.drag(made.corner, (20, 20))
    assert conic(sketch, made.conic_id).rho == 0.5
    assert bow(sketch, made.conic_id).at(0.5) == pytest.approx(12.5 + 12.5j)


def test_rho_can_be_changed(sketch: Sketch):
    made = sketch.conic((10, 0), (0, 10), (10, 10))
    sketch.set_rho(made.conic_id, 0.8)
    assert conic(sketch, made.conic_id).rho == 0.8
    for wrong in (0, 1, math.nan):
        with pytest.raises(ValueError, match="rho"):
            sketch.set_rho(made.conic_id, wrong)
    [line] = sketch.path([(0, 0), (5, 5)]).shapes
    with pytest.raises(ValueError, match="isn't a conic"):
        sketch.set_rho(line, 0.4)


def test_what_makes_no_curve_is_refused(sketch: Sketch):
    before = sketch.data.model_dump()
    with pytest.raises(ValueError, match="in line"):
        sketch.conic((0, 0), (10, 0), (5, 0))
    with pytest.raises(ValueError, match="end where it starts"):
        sketch.conic((0, 0), (0, 0), (5, 0))
    assert sketch.data.model_dump() == before


def test_a_curve_goes_on_smoothly_from_it(sketch: Sketch):
    made = sketch.conic((10, 0), (0, 10), (10, 10))
    path = sketch.path([made.end, ecad.PathPoint(-20, 20, ahead=(-5, 5))])
    sketch.set_point_type(made.end, "smooth")
    curve = sketch.shape(path.shapes[0])
    assert isinstance(curve, ft.Curve) and curve.start_handle
    assert curve.start_handle[0] < 0
    assert curve.start_handle[1] == pytest.approx(0)


def test_trimming_leaves_the_rest_where_it_was(sketch: Sketch):
    made = sketch.conic((10, 0), (0, 10), (10, 10), 0.7)
    before = bow(sketch, made.conic_id)
    sketch.path([(0, 0), (20, 10)])
    sketch.path([(0, 0), (10, 20)])
    sketch.trim(made.conic_id, spot(before, 0.5))
    left = [it for it in sketch.data.shapes if isinstance(it, ft.Conic)]
    assert len(left) == 2
    assert all(lies_on(bow(sketch, shape.id), before) for shape in left)
    # The corner that nothing uses any more is gone.
    assert made.corner not in {point.id for point in sketch.data.points}
    assert check(sketch._model.file) == []


def test_a_point_on_it_makes_two(sketch: Sketch):
    made = sketch.conic((10, 0), (0, 10), (10, 10), 0.6)
    before = bow(sketch, made.conic_id)
    sketch.split(made.conic_id, spot(before, 0.3))
    left = [it.id for it in sketch.data.shapes if isinstance(it, ft.Conic)]
    assert len(left) == 2
    assert all(lies_on(bow(sketch, id), before) for id in left)
    assert made.corner not in {point.id for point in sketch.data.points}
    with pytest.raises(SketchError, match="isn't between two lines"):
        sketch.close_gap(conic(sketch, left[0]).end)


def test_a_mirrored_one_follows(sketch: Sketch):
    made = sketch.conic((10, 0), (0, 10), (10, 10))
    image = sketch.mirror(made, "y-axis")
    assert isinstance(image, ecad.api.Conic)
    assert image.end == made.end
    assert bow(sketch, image.conic_id).at(0.5) == pytest.approx(-7.5 + 7.5j)
    sketch.set_rho(image.conic_id, 0.7)
    assert conic(sketch, made.conic_id).rho == 0.7
    ties = [id for id, it in sketch.constraints.items() if it.kind != "symmetric"]
    sketch.remove_items(*sketch.dimensions, *ties)
    sketch.drag(made.corner, (12, 11))
    assert bow(sketch, image.conic_id).corner == pytest.approx(-12 + 11j)
    with pytest.raises(SketchError, match="there already"):
        sketch.mirror([made, image], "y-axis")


def test_copies_have_points_of_their_own(sketch: Sketch):
    made = sketch.conic((10, 0), (0, 10), (10, 10), 0.3)
    copy = sketch.copy(made, by=(30, 0))
    assert copy.corner != made.corner
    assert bow(sketch, copy.conic_id).corner == pytest.approx(40 + 10j)
    assert conic(sketch, copy.conic_id).rho == 0.3
    sketch.remove_items(copy.conic_id)
    assert copy.corner not in {point.id for point in sketch.data.points}


@pytest.mark.parametrize("rho", [0.01, 0.3, 0.8, 0.95, 0.99])
def test_its_solid_is_measured_right(rho: float):
    part = ecad.new("Cap").add_part("Cap")
    sketch = part.add_sketch("Outline")
    conic = sketch.conic((0, 0), (20, 0), (5, 15), rho)
    sketch.path([conic.start, conic.end])
    step = part.extrude(sketch, 10)
    assert part.volume == pytest.approx(sketch.areas[0].size * 10, rel=1e-6)
    side = part.face(f"{step.id}/{conic.conic_id}")
    edge = part.edge(f"{step.id}/{conic.conic_id} & {step.top}")
    assert side.area == pytest.approx(edge.length * 10, rel=1e-5)


def test_a_moved_solid_is_measured_the_same():
    part = ecad.new("Cap").add_part("Cap")
    sketch = part.add_sketch("Outline")
    conic = sketch.conic((0, 0), (20, 0), (5, 15), 0.95)
    sketch.path([conic.start, conic.end])
    step = part.extrude(sketch, 10)
    name = f"{step.id}/{conic.conic_id}"
    volume, side = part.volume, part.face(name)
    top = part.edge(f"{name} & {step.top}")
    part.move((3, 4, 5))
    part.turn(35, around="X")
    now = part.face(name)
    assert part.volume == volume == pytest.approx(sketch.areas[0].size * 10, rel=1e-6)
    assert now.area == side.area
    assert part.edge(f"{name} & {step.top}").length == top.length
    # Measured where it is now, and not only taken over from before.
    assert measure.area(now.exact) == pytest.approx(side.area, rel=1e-6)
    assert now.center != side.center
    assert sketch.on == "XY" and sketch.data.shapes[0].id == conic.conic_id


def test_curves_can_start_at_points_that_are_there():
    model = ecad.new("Joined")
    model.set_variable("size", 10)
    sketch = model.add_part("Part").add_sketch("Outline")
    first = sketch.conic(("size", 0), (0, "size"), ("size", "size"), ROUND)
    model.set_variable("size", 20)
    second = sketch.arc(first.end, ("-size", 0), "size")
    corner = sketch.point((0, "-size"))
    sketch.conic(second.end, first.start, corner)

    assert second.start == first.end
    assert conic(sketch, "k2").corner == corner
    assert len(sketch.data.points) == 6  # Three, two of the arc, and the corner.
    part = sketch._model.parts["part"]
    part.extrude(sketch, 1)
    parabola = 2 / 3 * 40 * 10
    assert part.solid.volume == pytest.approx(math.pi * 400 / 2 + parabola, rel=1e-3)

    with pytest.raises(ValueError, match='has no point "p99"'):
        sketch.conic("p99", first.end, (3, 3))
    with pytest.raises(ValueError, match="can't end where it starts"):
        sketch.arc(first.end, first.end, 5)


@pytest.mark.parametrize("before", [5, 10])
def test_an_arc_from_points_that_moved_bends_the_right_way(before: float):
    model = ecad.new("Moved")
    model.set_variable("w", before)
    sketch = model.add_part("Part").add_sketch("Outline")
    ends = sketch.point(("w", 0)), sketch.point((0, 40))
    model.set_variable("w", 80)
    joined = sketch.arc(*ends, 60)
    placed = sketch.arc(("w", 0), (0, 40), 60)
    assert model.problems == []
    center = sketch.places[placed.center]
    assert sketch.places[joined.center] == pytest.approx(center, abs=1e-3)
