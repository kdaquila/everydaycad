"""Extrudes that end at a percentage of their sketch.

Each volume is worked out by hand.
"""

import json
from collections.abc import Callable
from math import pi, sqrt
from pathlib import Path
from typing import Any

import pytest
from build123d import GeomType, import_step

import everydaycad as ecad
from everydaycad import PathPoint, Width, changes, format
from everydaycad import format_types as ft
from everydaycad.api import Extrude, Part, Sketch
from everydaycad.measure import volume

ROUND = sqrt(0.5) / (1 + sqrt(0.5))  # the rho of a quarter of an ellipse


def near(value: float) -> Any:
    return pytest.approx(value, rel=1e-7)


def scaled(area: float, height: float, percent: float) -> float:
    """The volume of anything that gets to this size in proportion."""
    end = percent / 100
    return area * height * (1 + end + end**2) / 3


def size(part: Part) -> float:
    built = part._model.rebuild()
    assert [str(problem) for problem in built.problems] == []
    solid = built.parts[part.id]
    assert solid.raw.is_valid and solid.shape.is_valid
    assert all(solid.names.values())  # Every face has a name.
    return volume(solid.shape)


def names(part: Part) -> set[str]:
    return {face.name.partition("/")[2] for face in part.faces}


def problem(model: ecad.Model) -> tuple[str, str]:
    """The field it is at, and what it says."""
    [only] = model.problems
    return only.where.partition("steps/")[2], only.message


def arch(sketch: Sketch) -> float:
    sketch.path([(-20, 20), (-20, 0), (20, 0), (20, 20)])
    sketch.arc((20, 20), (-20, 20), 20)
    return 40 * 20 + pi * 20**2 / 2


def ellipse(sketch: Sketch, wide: float = 20, high: float = 10) -> float:
    ends = [(wide, 0), (0, high), (-wide, 0), (0, -high)]
    corners = [(wide, high), (-wide, high), (-wide, -high), (wide, -high)]
    for start, end, corner in zip(ends, [*ends[1:], ends[0]], corners, strict=True):
        sketch.conic(start, end, corner, ROUND)
    return pi * wide * high


def ring(sketch: Sketch) -> float:
    sketch.circle(20)
    sketch.circle(8, at=(3, 0))
    return pi * (10**2 - 4**2)


def drop(sketch: Sketch) -> float:
    """With a curve that has no handle in its corner."""
    sketch.path([(0, 0), PathPoint(30, 0, ahead=(0, 10))], closed=True)
    return 180


def drawn(draw: Callable[[Sketch], float]) -> tuple[ecad.Model, Part, Sketch, float]:
    model = ecad.new("Test")
    part = model.add_part("Plate")
    sketch = part.add_sketch("Base")
    return model, part, sketch, draw(sketch)


def plate() -> tuple[ecad.Model, Part, Extrude]:
    model = ecad.new("Test")
    part = model.add_part("Plate")
    base = part.add_sketch("Base")
    base.rectangle(80, 60, at=(-40, -30))
    return model, part, part.extrude(base, 20, name="Plate")


FULL = 80 * 60 * 20


@pytest.mark.parametrize("percent", [90, 110])
@pytest.mark.parametrize("draw", [arch, ellipse, ring, drop])
def test_it_ends_at_a_part_of_its_size(draw: Callable[[Sketch], float], percent: float):
    _, part, sketch, area = drawn(draw)
    push = part.extrude(sketch, 10, end_size=percent, name="Push")
    assert size(part) == near(scaled(area, 10, percent))
    assert part.face(push.top).area == near(area * (percent / 100) ** 2)
    # The names are those of an ordinary one.
    found = names(part)
    push.end_size = None
    assert names(part) == found


def test_every_cross_section_of_an_ellipse_is_an_exact_one():
    model, part, sketch, _ = drawn(ellipse)
    part.extrude(sketch, 10, end_size=80, name="Push")
    solid = model.rebuild().parts[part.id].shape
    sides = [it for it in solid.faces() if it.geom_type == GeomType.BSPLINE]
    assert len(sides) == 4
    for side in sides:
        for along in (0, 0.2, 0.7, 1):
            for up in (0, 0.3, 1):
                at = side.position_at(along, up)
                grown = 1 - 0.2 * at.Z / 10
                off = (at.X / (20 * grown)) ** 2 + (at.Y / (10 * grown)) ** 2
                assert off == pytest.approx(1, abs=1e-12)


def test_the_middle_leaves_holes_out_and_a_point_can_be_picked():
    model, part, sketch, area = drawn(ring)
    push = part.extrude(sketch, 10, end_size=50, name="Push")
    assert size(part) == near(scaled(area, 10, 50))

    def top() -> tuple[float, float]:
        box = model.rebuild().parts[part.id].shape.faces().sort_by()[-1].bounding_box()
        return round(box.min.X, 5), round(box.max.X, 5)

    assert top() == (-5, 5)
    push.about = "p2"  # the center of the hole
    assert push.about == "base/p2"
    assert size(part) == near(scaled(area, 10, 50))
    assert top() == (-3.5, 6.5)
    push.about = None
    assert top() == (-5, 5)


def test_several_areas_have_their_own_middles_or_share_a_point():
    model, part, sketch, _ = drawn(lambda sketch: 0)
    sketch.circle(10, at=(-20, 0))
    sketch.circle(10, at=(20, 0))
    middle = sketch.point((0, 0))
    push = part.extrude(sketch, 10, end_size=60)

    def centers() -> list[float]:
        tops = model.rebuild().parts[part.id].shape.faces().group_by()[-1]
        return sorted(round(top.center().X, 6) for top in tops)

    assert size(part) == near(2 * scaled(pi * 25, 10, 60))
    assert centers() == [-20, 20]
    push.about = middle
    assert size(part) == near(2 * scaled(pi * 25, 10, 60))
    assert centers() == [-12, 12]


@pytest.mark.parametrize("reverse", [False, True])
def test_both_ways_both_ends_have_that_size(reverse: bool):
    model, part, sketch, area = drawn(ring)
    part.extrude(sketch, 10, back=5, end_size=80, reverse=reverse, name="Push")
    assert size(part) == near(scaled(area, 15, 80))
    ends = model.rebuild().parts[part.id].shape.faces().sort_by()
    assert [ends[0].area, ends[-1].area] == [near(area * 0.64)] * 2
    assert {"o1", "o1(back)", "o2", "o2(back)"} < names(part)


def test_after_widths_it_goes_on_from_the_sketch():
    model, part, sketch, area = drawn(arch)
    push = part.extrude(sketch, 10, end_size=80, widths=[Width(4, out=0)])
    assert size(part) == near(area * 4 + scaled(area, 6, 80))
    push.widths = [Width(4, out=2)]
    assert "ledge(w2)" in names(part)
    push.widths = [Width(10, out=2)]
    where, why = problem(model)
    assert where == "extrude-1/end_size" and "nothing is left" in why


def test_a_width_that_ends_as_drawn_runs_into_what_is_scaled():
    """The two have an edge in common, which is a spline on one side only."""
    _, part, sketch, area = drawn(ellipse)
    widths = [Width(out=1, taper=45)]
    push = part.extrude(sketch, 10, end_size=80, widths=widths, name="Push")
    with_both = size(part)
    assert "ledge(w1)" not in names(part)
    push.end_size = None
    after = area * 9
    assert with_both - scaled(area, 9, 80) == pytest.approx(
        size(part) - after, abs=1e-4
    )


# What stops it


@pytest.mark.parametrize("percent", [50, 150])
def test_through_all_it_has_that_size_where_it_comes_out(percent: float):
    _, part, base = plate()
    sketch = part.add_sketch("Spot", on=base.top)
    sketch.circle(20)
    hole = part.cut(sketch, end_size=percent, name="Hole")
    assert size(part) == near(FULL - scaled(pi * 100, 20, percent))
    hole.resize(up_to="next")
    assert size(part) == near(FULL - scaled(pi * 100, 20, percent))
    hole.resize()
    hole.widths = [Width(5, diameter=40)]
    cut = pi * 400 * 5 + scaled(pi * 100, 15, percent)
    assert size(part) == near(FULL - cut)
    hole.widths = [Width(20, diameter=40)]
    where, why = problem(part._model)
    assert where == "hole/widths" and "nothing is left" in why


def test_through_all_from_a_plane_it_has_that_size_on_both_sides():
    _, part, sketch, _ = drawn(lambda sketch: 0)
    sketch.rectangle(80, 60, at=(-40, -30))
    part.extrude(sketch, 20, back=10)
    hole = part.add_sketch("Hole")
    hole.circle(20)
    part.cut(hole, end_size=50)
    assert size(part) == near(80 * 60 * 30 - scaled(pi * 100, 30, 50))


def far(model: ecad.Model, part: Part) -> float:
    """How high it gets."""
    return model.rebuild().parts[part.id].raw.bounding_box().max.Z


@pytest.mark.parametrize("percent", [50, 300])
def test_up_to_a_slanted_face_the_farthest_place_has_that_size(percent: float):
    model = ecad.new("Test")
    wall = model.add_part("Wall")
    outline = wall.add_sketch("Side", on="XZ")
    outline.path([(-40, 30), (40, 50), (40, 80), (-40, 80)], closed=True)
    under = wall.extrude(outline, 100, back=100).side("l1")
    rod = model.add_part("Rod")
    sketch = rod.add_sketch("Circle")
    sketch.circle(20)
    push = rod.extrude(sketch, up_to=under, end_size=percent)
    size(rod)
    # The face goes up by 1 in 4, and is 40 mm up in the middle.
    farthest = 40 + 10 * percent / 100 / 4
    assert far(model, rod) == pytest.approx(farthest, abs=1e-5)
    push.resize(up_to="next")
    size(rod)
    assert far(model, rod) == pytest.approx(farthest, abs=1e-5)


def test_wider_than_the_face_leaves_room_for_at_the_sketch():
    # At its end size, the outline at the sketch would be on both sides of the face.
    model = ecad.new("Test")
    wall = model.add_part("Wall")
    outline = wall.add_sketch("Side", on="XZ")
    outline.path([(-100, -50), (100, 150), (100, 300), (-100, 300)], closed=True)
    under = wall.extrude(outline, 100, back=100).side("l1")
    rod = model.add_part("Rod")
    sketch = rod.add_sketch("Circle")
    sketch.circle(40)
    push = rod.extrude(sketch, up_to=under, end_size=300)
    size(rod)
    assert far(model, rod) == pytest.approx(110, abs=1e-4)  # 50, and the 60 of its end
    push.resize(up_to="next")
    size(rod)
    assert far(model, rod) == pytest.approx(110, abs=1e-4)


@pytest.mark.parametrize("up_to", [None, "next"])
def test_a_cut_that_gets_narrower_than_a_hole(up_to: str | None):
    """Nothing is around its end, so it ends where the sketch would come out."""
    model = ecad.new("Test")
    part = model.add_part("Plate")
    base = part.add_sketch("Base")
    base.rectangle(80, 60, at=(-40, -30))
    plate = part.extrude(base, 20)
    hole = part.add_sketch("Hole", on=plate.top)
    hole.circle(19)
    part.cut(hole)
    before = size(part)
    sketch = part.add_sketch("Sketch", on=plate.top)
    sketch.circle(20)
    cut = part.cut(sketch, end_size=90, up_to=up_to)
    # From 10 mm to 9.5, which is halfway down.
    gone = pi * 10 * (10**2 + 10 * 9.5 + 9.5**2) / 3 - pi * 9.5**2 * 10
    assert before - size(part) == pytest.approx(gone, abs=1e-4)
    if not up_to:
        sketch_2 = part.add_sketch("Sink", on=plate.top)
        sketch_2.circle(18)
        cut.remove()
        part.cut(sketch_2, end_size=90, widths=[Width(depth=3, diameter=30)])
        assert before - size(part) == pytest.approx(pi * 3 * (15**2 - 9.5**2), abs=1e-4)


def test_up_to_a_round_face():
    model = ecad.new("Test")
    bar = model.add_part("Bar")
    sketch = bar.add_sketch("Side", on="XZ")
    sketch.circle(30, at=(0, 40))
    around = bar.extrude(sketch, 50, back=50).side("o1")
    rod = model.add_part("Rod")
    outline = rod.add_sketch("Ellipse")
    ellipse(outline, 8, 6)
    rod.extrude(outline, up_to=around, end_size=120)
    size(rod)
    farthest = 40 - sqrt(15**2 - (8 * 1.2) ** 2)
    assert far(model, rod) == pytest.approx(farthest, abs=1e-5)


# Steps after it, and other programs


def test_a_slanted_cone_can_be_cut_and_rounded_and_exported(tmp_path: Path):
    model, part, sketch, _ = drawn(arch)
    push = part.extrude(sketch, 10, end_size=80, name="Push")
    whole = size(part)
    model.export(tmp_path / "arch.step")
    assert volume(import_step(str(tmp_path / "arch.step"))) == near(whole)
    part.fillet([f"{push.side('a1')} & {push.top}"], 1)
    rounded = size(part)
    assert whole - 30 < rounded < whole
    hole = part.add_sketch("Hole", on=push.top)
    hole.circle(5, at=(0, 15))
    part.cut(hole)
    assert size(part) == near(rounded - pi * 2.5**2 * 10)


# Sizes that don't work, and the file


def test_a_formula_goes_along_with_its_variable():
    model, part, sketch, area = drawn(arch)
    model.set_variable("ratio", 0.9)
    push = part.extrude(sketch, 10, end_size="ratio * 100")
    assert size(part) == near(scaled(area, 10, 90))
    model.set_variable("ratio", 1.1)
    assert size(part) == near(scaled(area, 10, 110))
    model.set_variable("ratio", 0)
    assert problem(model) == (
        "extrude-1/end_size",
        "An end size has to be from 1 to 1000 percent.",
    )
    assert push.end_size == "ratio * 100"
    with pytest.raises(ValueError, match="plain number"):
        push.end_size = "9 mm"


def test_100_percent_is_an_ordinary_extrude():
    _, part, sketch, area = drawn(arch)
    part.extrude(sketch, 10, end_size=100)
    assert size(part) == near(area * 10)


def test_it_has_a_taper_or_an_end_size():
    model, part, sketch, _ = drawn(arch)
    with pytest.raises(ValueError, match="not both"):
        part.extrude(sketch, 10, taper=3, end_size=90)
    with pytest.raises(ValueError, match="end_size too"):
        part.extrude(sketch, 10, about="p1")
    with pytest.raises(ValueError, match="1 to 1000"):
        part.extrude(sketch, 10, end_size=0)
    with pytest.raises(format.NotFound, match='Did you mean "base/p1"'):
        part.extrude(sketch, 10, end_size=90, about="q1")
    push = part.extrude(sketch, 10, taper=3)
    with pytest.raises(ValueError, match="Set taper to None first"):
        push.end_size = 90
    push.taper = None
    push.end_size = 90
    with pytest.raises(ValueError, match="Set end_size to None first"):
        push.taper = 3
    push.data.taper = 3
    assert problem(model)[0] == "extrude-1/end_size"


def test_a_point_that_is_gone_is_a_problem_at_its_field():
    model, part, sketch, _ = drawn(ring)
    push = part.extrude(sketch, 10, end_size=90, about="p2")
    push.data.about = "base/p9"
    where, why = problem(model)
    assert where == "extrude-1/about" and "point of its own sketch" in why


def test_the_file_and_what_changed(tmp_path: Path):
    model, part, sketch, _ = drawn(ring)
    push = part.extrude(sketch, 10, name="Push")
    model.save(tmp_path / "ring.ecad.json")
    before = json.loads((tmp_path / "ring.ecad.json").read_text("utf8"))
    step = before["documents"][0]["steps"][-1]
    assert "end_size" not in step and "about" not in step  # Old files stay the same.
    was = model.file.model_copy(deep=True)
    push.end_size = 90
    push.about = "p1"
    said = [str(it) for it in changes.compare(was, model.file)]
    assert said == [
        'Added end size 90% to extrude "Push".',
        'Added point to scale about base/p1 to extrude "Push".',
    ]
    assert isinstance(push.data, ft.Extrude)
