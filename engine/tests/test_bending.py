"""Bending lines, and splitting and joining curves. `edits.python.test.ts` compares the
results with the page's. Here is what they do to the rest."""

import pytest

import everydaycad as ecad
from everydaycad import format
from everydaycad.api import Sketch


def slab() -> tuple[ecad.Model, Sketch]:
    model = ecad.new("Slab")
    part = model.add_part("Slab")
    sketch = part.add_sketch("Outline")
    sketch.path([(0, 0), (40, 0), (40, 30), (0, 30)], closed=True)
    part.extrude(sketch, 10, areas=[["l1", "l2", "l3", "l4"]], name="Slab")
    return model, sketch


def test_a_bent_side_changes_the_solid_and_straightening_brings_it_back():
    model, sketch = slab()
    part = model.parts["slab"]
    sketch.bend("l2")
    assert part.volume == pytest.approx(12000)
    edited = sketch.set_handle("l2", "start", (20, 10))
    assert (edited.shapes, edited.broken) == (["l2"], [])
    assert part.volume > 12100
    sketch.straighten("l2")
    assert part.volume == pytest.approx(12000)


def test_a_smooth_point_bends_the_lines_beside_it():
    model, sketch = slab()
    edited = sketch.set_point_type("p2", "automatic")
    assert sorted(edited.shapes) == ["l1", "l2"]
    assert {sketch.shape(id).kind for id in edited.shapes} == {"curve"}
    assert model.problems == []
    round_one = model.parts["slab"].volume
    assert round_one != pytest.approx(12000)
    sketch.set_point_type("p2", "corner")
    assert {shape.kind for shape in sketch.data.shapes} == {"line"}
    assert model.parts["slab"].volume == pytest.approx(12000)


def test_splitting_a_curve_and_joining_it_again_changes_nothing():
    model, sketch = slab()
    part = model.parts["slab"]
    sketch.bend("l2")
    sketch.set_handle("l2", "start", (20, 10))
    whole = part.volume
    edited = sketch.split("l2", at=(50, 10))
    assert edited.point
    [area] = model.extrudes["slab"].areas or []
    assert set(area) == {"l1", *edited.shapes, "l3", "l4"}
    assert part.volume == pytest.approx(whole, abs=1e-3)
    sketch.close_gap(edited.point)
    assert model.extrudes["slab"].areas == [["l1", "l2", "l3", "l4"]]
    assert part.volume == pytest.approx(whole, abs=1e-3)


def test_what_is_held_stays_as_it_is():
    model, sketch = slab()
    sketch.horizontal("l1")
    sketch.dimension("l2")
    text = format.to_text(model.file)
    for change, message in (
        (lambda: sketch.bend("l1"), "holds the shape"),
        (lambda: sketch.bend("l2"), "holds the shape"),
        (lambda: sketch.set_point_type("p2", "smooth"), "straight"),
        (lambda: sketch.straighten("l3"), "isn't a curve"),
        (lambda: sketch.set_handle("l3", "start", (1, 1)), "Bend it first"),
    ):
        with pytest.raises(ecad.SketchError, match=message):
            change()
    assert format.to_text(model.file) == text


def test_a_guide_is_no_part_of_the_solid():
    model = ecad.new("Plate")
    part = model.add_part("Plate")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(20, 20)
    hole = sketch.circle(10, at=(10, 10))
    part.extrude(sketch, 1)
    assert part.volume < 400
    sketch.set_construction(hole.circle_id)
    assert part.volume == pytest.approx(400)
    sketch.set_construction(hole.circle_id, construction=False)
    assert part.volume < 400


def test_a_label_can_be_put_somewhere_and_back():
    model, sketch = slab()
    size = sketch.dimension("l1")
    sketch.set_label(size, (3, "-8"))
    [dimension] = sketch.data.dimensions
    assert dimension.label == (3, -8)
    sketch.set_label(size, None)
    assert dimension.label is None
    assert model.problems == []


def test_a_curve_that_comes_back_to_its_start_can_be_split():
    sketch = ecad.new("Leaf").add_part("Leaf").add_sketch("Outline")
    start = ecad.PathPoint(0, 0, ahead=(20, 0), type="free")
    end = ecad.PathPoint(0, 0, behind=(0, 20), type="free")
    curve = sketch.path([start, end]).shapes[0]
    assert len(sketch.split(curve, (6, 6)).shapes) == 2
