"""Revolves of a full cross section, which the axis goes through. Each side of the axis
is half of a ring, so together they are as much as half of the section all the way
round."""

from collections.abc import Callable, Sequence
from math import pi
from pathlib import Path
from typing import Any

import pytest
from build123d import import_step

import everydaycad as ecad
from everydaycad import format
from everydaycad import format_types as ft
from everydaycad.api import Part, Revolve, Sketch
from everydaycad.measure import volume
from everydaycad.shapes import find_shapes

type Draw = Callable[[Sketch], object]

BLOCK = [(-10, 0), (10, 0), (10, 5), (-10, 5)]
"""l1 is below, l2 right, l3 on top and l4 left. The axis goes through l1 and l3."""


def near(value: float) -> Any:
    return pytest.approx(value, rel=1e-6, abs=1e-6)


def knob(draw: Draw | Sequence[tuple[float, float]], angle: float | None, **how: Any):
    model = ecad.new("Test")
    part = model.add_part("Knob")
    sketch = part.add_sketch("Side", on="XZ")
    if callable(draw):
        draw(sketch)
    else:
        sketch.path(draw, closed=True)
    around = how.pop("around", "Z")
    around = sketch.line_name(around) if around.startswith("l") else around
    return model, part, sketch, part.revolve(sketch, around, angle, name="Knob", **how)


def size(part: Part) -> float:
    built = part._model.rebuild()
    assert [str(problem) for problem in built.problems] == []
    solid = built.parts[part.id]
    assert solid.raw.is_valid and solid.shape.is_valid
    assert all(solid.names.values())
    return volume(solid.shape)


def faces(part: Part) -> set[str]:
    solid = part._model.rebuild().parts[part.id]
    return {face.name.replace("knob/", "") for face in find_shapes(solid).faces}


def dome(sketch: Sketch) -> None:
    sketch.path([(-10, 0), (10, 0)])
    sketch.arc((10, 0), (-10, 0), 10)


def half_dome(sketch: Sketch) -> None:
    sketch.path([(0, 10), (0, 0), (10, 0)])
    sketch.arc((10, 0), (0, 10), 10)


def ball(sketch: Sketch) -> None:
    sketch.circle(20, at=(0, 0))


def half_ball(sketch: Sketch) -> None:
    sketch.path([(0, 10), (0, -10)])
    sketch.arc((0, -10), (0, 10), 10)


def holes(sketch: Sketch) -> None:
    """One that the axis goes through, and one on each side."""
    sketch.path(BLOCK, closed=True)
    sketch.circle(2, at=(0, 2.5))
    sketch.circle(2, at=(5, 2.5))
    sketch.circle(2, at=(-5, 2.5))


def half_holes(sketch: Sketch) -> None:
    sketch.path([(0, 1.5), (0, 0), (10, 0), (10, 5), (0, 5), (0, 3.5)])
    sketch.arc((0, 1.5), (0, 3.5), 1)
    sketch.circle(2, at=(5, 2.5))


HALVES = {
    "block": (BLOCK, [(0, 0), (10, 0), (10, 5), (0, 5)]),
    "dome": (dome, half_dome),
    "ball": (ball, half_ball),
    "holes": (holes, half_holes),
    "notch": (
        [
            (-10, 0),
            (0, 3),
            (10, 0),
            (10, 8),
            (4, 8),
            (4, 5),
            (-4, 5),
            (-4, 8),
            (-10, 8),
        ],
        [(0, 3), (10, 0), (10, 8), (4, 8), (4, 5), (0, 5)],
    ),
}


@pytest.mark.parametrize("name", HALVES)
def test_the_same_as_half_of_it_all_the_way_round(name: str, tmp_path: Path):
    section, half = HALVES[name]
    model, part, _, step = knob(section, 180)
    _, other, _, _ = knob(half, None)
    whole = size(other)
    assert size(part) == near(whole)
    solid, its = (it._model.rebuild().parts["knob"].shape for it in (part, other))
    assert len(solid.solids()) == 1
    # No seam: not even where a dome goes on over the axis.
    assert len(solid.faces()) == len(its.faces())
    assert solid.area == near(its.area)

    model.export(tmp_path / "part.step")
    back = import_step(tmp_path / "part.step")
    assert back.is_valid
    assert back.volume == near(whole)

    step.resize(90)
    assert size(part) == near(whole / 2)


@pytest.mark.parametrize("how", [{}, {"reverse": True}, {"both_ways": True}])
@pytest.mark.parametrize("angle", [0.5, 120, 179.9, 180])
def test_sides_that_differ(angle: float, how: dict[str, bool]):
    # 6 wide on the left and 10 on the right.
    _, part, _, _ = knob([(-6, 0), (10, 0), (10, 5), (-6, 5)], angle, **how)
    assert size(part) == near((36 + 100) * pi * 5 * angle / 360)


def test_a_hole_on_one_side_and_a_ring_that_differs(tmp_path: Path):
    def draw(sketch: Sketch) -> None:
        sketch.path([(-8, 0), (10, 0), (10, 5), (-8, 5)], closed=True)
        for x in (5, -5):  # Together a ring inside of it, that nothing opens.
            sketch.circle(2, at=(x, 2.5))
        sketch.circle(1, at=(8, 2.5))

    model, part, _, _ = knob(draw, 180)
    whole = (64 + 100) * pi * 5 / 2 - 2 * pi**2 * 5 - pi**2 * 8 / 4
    assert size(part) == near(whole)
    assert {"o1", "o3"} <= faces(part)
    model.export(tmp_path / "part.step")
    assert import_step(tmp_path / "part.step").volume == near(whole)


def test_a_ring_from_two_halves_is_in_a_step_file(tmp_path: Path):
    """It used to make an empty file, and nothing said so."""
    model = ecad.new("Test")
    part = model.add_part("Knob")
    for x in (5, -5):
        sketch = part.add_sketch(f"Side {x}", on="XZ")
        sketch.circle(2, at=(x, 0))
        part.revolve(sketch, "Z", 180)
    assert size(part) == near(2 * pi**2 * 5)
    model.export(tmp_path / "part.step")
    assert import_step(tmp_path / "part.step").volume == near(2 * pi**2 * 5)


def test_an_area_that_comes_apart_into_more_than_two():
    # Two legs on the left, and a bar on the right.
    corners = [(-10, 0), (5, 0), (5, 10), (-10, 10), (-10, 8), (-2, 8), (2, 5)]
    _, part, _, _ = knob([*corners, (-2, 2), (-10, 2)], 90)
    assert len(part._model.rebuild().parts["knob"].shape.solids()) == 3
    left = 2 * (100 * pi * 2) + 2 * _cone(2, 1.5)
    right = 25 * pi * 10 - (2 * _cone(2, 1.5))
    assert size(part) == near((left + right) / 4)


def _cone(radius: float, height: float) -> float:
    return pi * radius**2 * height / 3


def test_a_cut_and_an_add():
    _, part, _, _ = knob([(-20, 0), (20, 0), (20, 9), (-20, 9)], 180)
    whole = 400 * pi * 9
    slot = part.add_sketch("Slot", on="XZ")
    slot.path([(-5, 6), (5, 6), (5, 9), (-5, 9)], closed=True)
    cut = part.revolve(slot, "Z", 180, cut=True, name="Slot")
    assert size(part) == near(whole - 25 * pi * 3)
    cut.resize(90, both_ways=True)
    assert size(part) == near(whole - 25 * pi * 3 / 2)
    top = part.add_sketch("Top", on="XZ")
    top.path([(-15, 9), (15, 9), (15, 11), (-15, 11)], closed=True)
    part.revolve(top, "Z", 180, name="Top")
    assert size(part) == near(whole - 25 * pi * 3 / 2 + 225 * pi * 2)


@pytest.mark.parametrize("how", [{}, {"both_ways": True}])
@pytest.mark.parametrize("angle", [None, 180.1, 270])
def test_over_180_degrees(angle: float | None, how: dict[str, bool]):
    if angle is None:
        how = {}
    model, _, _, step = knob(BLOCK, angle, **how)
    [found] = model.problems
    assert "crosses its axis" in found.message
    assert "180 degrees are enough" in found.message
    step.resize(180)
    assert model.problems == []


# Names


BELOW_180 = {"l1(start)", "l1(end)", "l3(start)", "l3(end)", "l2", "l4"}


def named(part: Part) -> set[str]:
    """Without the flat ends."""
    return {name for name in faces(part) if name.split("(")[0] not in {"start", "end"}}


def middle(part: Part, name: str) -> tuple[float, float, float]:
    x, y, z = part.face(name).center
    return round(x, 6) + 0.0, round(y, 6) + 0.0, round(z, 6) + 0.0


def test_which_side_a_name_is_on():
    _, part, _, step = knob(BLOCK, 90)
    assert named(part) == BELOW_180
    # l1 starts on the left.
    first = middle(part, step.side("l1", "start"))
    assert first[0] < 0 < middle(part, step.side("l1", "end"))[0]
    for angle in (10, 179, 45):
        step.resize(angle)
        assert named(part) == BELOW_180
        assert middle(part, "knob/l1(start)")[0] < 0
    step.resize(90)
    assert middle(part, "knob/l1(start)") == first
    # The plain name fits two of them, so it isn't guessed.
    with pytest.raises(ValueError):
        part.face("knob/l1")


def test_names_hold_when_the_axis_turns_round():
    def draw(sketch: Sketch, way: int) -> None:
        sketch.path(BLOCK, closed=True)
        sketch.path([(0, -9 * way), (0, -20 * way)], construction=True)

    found = []
    for way in (1, -1):
        _, part, _, _ = knob(lambda it, way=way: draw(it, way), 90, around="l5")
        assert named(part) == BELOW_180
        found.append(middle(part, "knob/l1(start)"))
    assert found[0][0] == found[1][0] < 0


def test_names_at_180_degrees_hold_on_both_sides_of_it():
    _, part, _, step = knob(BLOCK, 180)
    assert part.face("knob/l1").name == part.face("knob/l1(start)").name
    kept = [face.replace("knob/", "") for face in faces(part)]
    step.resize(170)
    for name in kept:
        assert part.face(f"knob/{name}")


def test_a_circle_goes_by_where_its_halves_are():
    _, part, _, step = knob(ball, 90)
    assert named(part) == {"o1(left)", "o1(right)"}
    assert middle(part, step.side("o1", "left"))[0] < 0
    _, part, _, step = knob(ball, 90, around="X")
    assert named(part) == {"o1(above)", "o1(below)"}
    assert middle(part, step.side("o1", "below"))[2] < 0


def test_between_two_crossings():
    def draw(sketch: Sketch) -> None:
        sketch.path([(4, 8), (4, -8)])
        sketch.arc((4, 8), (4, -8), 9)  # To the left, as far as x = -0.12.

    _, part, _, step = knob(draw, 90)
    assert named(part) == {"a1(start)", "a1(middle)", "a1(end)", "l1"}
    assert middle(part, step.side("a1", "start"))[2] > 0
    assert middle(part, step.side("a1", "end"))[2] < 0


def test_names_of_half_a_section_hold_when_it_becomes_a_full_one():
    model, part, sketch, _ = knob([(0, 0), (10, 0), (10, 5), (0, 5)], 180)
    part.fillet("knob/p3", 1)
    assert size(part) < 100 * pi * 5 / 2
    for point in sketch.data.points:
        if point.at[0] == 0:
            point.at = (-10, point.at[1])
    assert model.problems == []
    assert part.face("knob/l1") and part.face("knob/l3")


def test_a_fillet_holds():
    model, part, sketch, step = knob(BLOCK, 180)
    whole = 100 * pi * 5
    rim = part.fillet("knob/p3", 1)
    rounded = size(part)
    assert whole - 20 * pi < rounded < whole
    step.resize(120)
    assert model.problems == []
    # Below 180 it is on one side only, and there it stays.
    assert size(part) == near(whole * 2 / 3 - (whole - rounded) / 3)
    step.resize(180)
    assert size(part) == near(rounded)

    rim.remove()
    step.resize(90)
    assert part.edge("knob/l1(end) & knob/l2").name == "knob/p2"
    part.fillet("knob/l3(end) & knob/l4", 0.5)
    before = size(part)
    for point in sketch.data.points:  # Wider, and the axis is no longer in the middle.
        point.at = (point.at[0] + 2, point.at[1])
    assert model.problems == []
    assert size(part) != near(before)


@pytest.mark.parametrize("edge", ["knob/p3", "knob/p4"])
def test_what_a_fillet_made_keeps_its_name(edge: str):
    """Whichever side it was on before the two sides became one, and after that."""
    _, part, _, step = knob(BLOCK, 120)
    name = part.fillet(edge, 0.3).side(edge)
    for angle in (120, 180, 90):
        step.resize(angle)
        assert part.face(name)


def test_a_wall_goes_by_both_sides_too():
    _, part, _, _ = knob(BLOCK, 180)
    part.shell(1, "knob/l3", name="Hollow")
    for name in ("p1", "p2"):
        assert part.edge(f"hollow/inside(knob/{name})")
    for name in ("l1(start)", "l1(end)", "l2", "l4"):
        assert part.face(f"hollow/inside(knob/{name})")


def test_what_is_on_a_flat_end_stays_there():
    model, part, _, step = knob([(-6, 0), (10, 0), (10, 5), (-6, 5)], 180)
    end = part.face(step.end).name
    assert end == "knob/end(right)"
    pin = part.add_sketch("Pin", on=end)
    pin.circle(1, at=(-8, 2))
    part.extrude(pin, 2)
    whole = size(part)
    for angle in (179, 90, 180):
        step.resize(angle)
        assert model.problems == []
    assert size(part) == near(whole)


@pytest.mark.parametrize("angle", [90, 180])
@pytest.mark.parametrize("by", [0, 12])
def test_a_line_that_no_longer_crosses_the_axis(angle: float, by: float):
    """It has only one side then, so what goes by either means that."""
    model, part, sketch, _ = knob(BLOCK, angle)
    wanted = "knob/l3(start)"  # At x = 10, as it is drawn from there.
    pin = part.add_sketch("Pin", on=wanted)
    pin.circle(1, at=(6, 1))
    part.extrude(pin, 2)
    assert model.problems == []
    for point in sketch.data.points:
        x, y = point.at
        point.at = (x + by, y) if by else (max(x, 0), y)
    assert model.problems == []
    assert "l3" in faces(part)


def test_it_never_goes_over_to_the_other_side():
    """Here the line still crosses the axis, but one of its sides is cut away."""
    _, part, _, _ = knob(BLOCK, 90)
    gone = part.add_sketch("Gone", on="XY")
    gone.rectangle(20, 20)
    part.cut(gone)
    assert {it for it in faces(part) if it.startswith("l3")} == {"l3(end)"}
    with pytest.raises(ValueError, match="no face"):
        part.face("knob/l3(start)")


def test_a_side_that_is_almost_on_the_axis():
    model, *_ = knob([(-8e-6, 0), (10, 0), (10, 5), (-8e-6, 5)], 180)
    [found] = model.problems
    assert "almost lies on the axis" in found.message


def test_two_lines_in_a_row_that_make_one_cone():
    """Open CASCADE used to put half of that at the wrong place, and the volume was 3%
    too low, though the solid was right."""
    corners = [(7, 2), (3, 6), (-8, 9), (-7, 0), (-2, -9), (12, -3)]
    _, part, _, step = knob(corners, 180)
    whole = size(part)
    step.resize(90)
    assert whole == near(2 * size(part))


def test_the_checks_know_the_names():
    model, _, _, step = knob(BLOCK, 90)
    [document] = model.file.documents
    for item, kind in {
        "l1(start)": "face",
        "l1(middle)": "face",
        "l1(left)": None,
        "l1(w1)": None,
        "end(left)": "face",
        "end(middle)": None,
        "p2": "edge",
        "l1": "face",
    }.items():
        assert format.kind_of(document, f"knob/{item}") == kind, item
    assert isinstance(step, Revolve)
    assert isinstance(step.data, ft.Revolve)
