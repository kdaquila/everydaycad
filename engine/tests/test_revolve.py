"""Revolves. Each volume is worked out by hand, mostly with Pappus: an area that turns
makes as much as it holds times how far its middle goes."""

from math import cos, pi, radians, sin
from pathlib import Path
from typing import Any

import pytest
from build123d import Vertex, import_step
from dormant import dormant

import everydaycad as ecad
from everydaycad import format
from everydaycad import format_types as ft
from everydaycad.api import Part, PathPoint, Revolve, Sketch
from everydaycad.changes import compare
from everydaycad.format import parse, to_text
from everydaycad.measure import volume
from everydaycad.rebuild import rebuild
from everydaycad.shapes import find, find_shapes

type Flat = tuple[float, float]


def near(value: float) -> Any:
    return pytest.approx(value, rel=1e-6, abs=1e-6)


def size(part: Part) -> float:
    built = part._model.rebuild()
    assert [str(problem) for problem in built.problems] == []
    solid = built.parts[part.id]
    assert solid.raw.is_valid and solid.shape.is_valid
    assert all(solid.names.values())  # Every face has a name.
    return volume(solid.shape)


def problem(model: ecad.Model) -> format.Problem:
    [only] = model.problems
    return only


def turned(
    *corners: Flat, angle: float | None = None, on: str = "XZ", **how: Any
) -> tuple[ecad.Model, Part, Sketch, Revolve]:
    """A shape seen from the front, in x and z, turned around z. l1 goes from the first
    corner to the second."""
    model = ecad.new("Test")
    part = model.add_part("Vase")
    sketch = part.add_sketch("Side", on=on)
    sketch.path(corners, closed=True)
    return model, part, sketch, part.revolve(sketch, "Z", angle, **how, name="Vase")


def ring(angle: float | None = None, **how: Any):
    """10 wide from 10 to 20, and 5 high, so its middle is at 15."""
    return turned((10, 0), (20, 0), (20, 5), (10, 5), angle=angle, **how)


RING = 50 * 15 * 2 * pi


def at(radius: float, z: float, degrees: float) -> tuple[float, float, float]:
    turn = radians(degrees)
    return radius * cos(turn), radius * sin(turn), z


def center_line(sketch: Sketch, start: Flat, end: Flat) -> str:
    [line] = sketch.path([start, end], construction=True).shapes
    return f"{sketch.id}/{line}"


def half_disc(sketch: Sketch, off: float = 0) -> ft.Arc:
    """To the right of the axis, and 10 high. Its ends can be a tiny bit off that."""
    sketch.arc((off, -5), (-off, 5), 5)
    [arc] = [it for it in sketch.data.shapes if isinstance(it, ft.Arc)]
    sketch.path([arc.end, arc.start])
    return arc


def check(part: Part, faces: dict[str, tuple[float, float, float]]) -> None:
    """Each name finds the one face at its place, and there are no others."""
    solid = part._model.rebuild().parts[part.id]
    found = find_shapes(solid).faces
    assert {face.name for face in found} == {f"vase/{name}" for name in faces}
    for name, place in faces.items():
        face = found[find("face", f"vase/{name}", found)]
        there = [it.name for it in found if it.shape.distance_to(Vertex(*place)) < 1e-6]
        assert there == [face.name], f"{name} isn't at {place}"


def edges(part: Part) -> set[str]:
    return {edge.name for edge in part.edges if edge.lasting}


# How far it turns, and what everything is called


def test_a_full_turn_has_sides_only():
    _, part, _, _ = ring()
    assert size(part) == near(RING)
    sides = {"l1": at(15, 0, 0), "l2": (20, 0, 2), "l3": (15, 0, 5), "l4": (10, 0, 2)}
    check(part, sides)
    # An edge goes round where two sides meet. Where the turn closes there is none.
    assert len(part.edges) == 4
    assert edges(part) == {"vase/p1", "vase/p2", "vase/p3", "vase/p4"}


@pytest.mark.parametrize("angle", [0.5, 1, 90, 180, 200, 359, 359.99])
def test_part_of_a_turn_has_ends_too(angle: float):
    _, part, _, _ = ring(angle)
    assert size(part) == near(RING * angle / 360)
    half = angle / 2
    check(
        part,
        {
            "l1": at(15, 0, half),
            "l2": at(20, 2, half),
            "l3": at(15, 5, half),
            "l4": at(10, 2, half),
            "start": at(15, 2, 0),
            "end": at(15, 2, angle),
        },
    )
    assert len(edges(part)) == 12


def test_360_degrees_is_a_full_turn():
    _, part, _, _ = ring(360)
    assert size(part) == near(RING)
    assert len(part.faces) == 4
    _, part, _, _ = ring(360, both_ways=True)
    assert len(part.faces) == 4


@pytest.mark.parametrize(
    ("how", "start", "end"),
    [
        ({}, 0, 80),
        ({"reverse": True}, 0, -80),
        ({"both_ways": True}, -40, 40),
        # Half each way is the same from either side.
        ({"both_ways": True, "reverse": True}, -40, 40),
    ],
)
def test_which_way_it_turns(how: dict[str, bool], start: float, end: float):
    """By the right-hand rule: from x to y, around z."""
    _, part, _, _ = ring(80, **how)
    assert size(part) == near(RING * 80 / 360)
    middle = (start + end) / 2
    check(
        part,
        {
            "l1": at(15, 0, middle),
            "l2": at(20, 2, middle),
            "l3": at(15, 5, middle),
            "l4": at(10, 2, middle),
            "start": at(15, 2, start),
            "end": at(15, 2, end),
        },
    )


@pytest.mark.parametrize("angle", [None, 100])
def test_a_line_on_the_axis_makes_no_side(angle: float | None):
    _, part, _, _ = turned((0, 0), (10, 0), (10, 5), (0, 5), angle=angle)
    share = (angle or 360) / 360
    assert size(part) == near(pi * 100 * 5 * share)
    half = (angle or 0) / 2
    sides = {"l1": at(5, 0, half), "l2": at(10, 2, half), "l3": at(5, 5, half)}
    ends = {"start": at(5, 2, 0), "end": at(5, 2, angle or 0)} if angle else {}
    check(part, sides | ends)
    assert ("vase/end & vase/start" in edges(part)) == bool(angle)


@pytest.mark.parametrize("angle", [None, 100])
def test_a_point_on_the_axis(angle: float | None):
    _, part, _, _ = turned((0, 0), (10, 0), (0, 12), angle=angle)
    share = (angle or 360) / 360
    assert size(part) == near(pi * 100 * 12 / 3 * share)
    assert {it.name for it in part.faces} >= {"vase/l1", "vase/l2"}
    # One that only touches it there, from the side.
    _, part, _, _ = turned((0, 5), (10, 0), (10, 10), angle=angle)
    assert size(part) == near(50 * 20 / 3 * 2 * pi * share)
    assert len(part.faces) == (3 if angle is None else 5)


def test_balls_and_rings_of_arcs_and_circles():
    model = ecad.new("Test")
    part = model.add_part("Ball")
    sketch = part.add_sketch("Half", on="XZ")
    arc = half_disc(sketch)
    part.revolve(sketch, "Z", name="Ball")
    assert size(part) == near(4 / 3 * pi * 125)
    assert [face.name for face in part.faces] == [f"ball/{arc.id}"]

    tire = model.add_part("Tire")
    around = tire.add_sketch("Around", on="XZ")
    circle = around.circle(10, at=(20, 0))
    around.circle(6, at=(20, 0))
    tire.revolve(around, "Z", name="Tire")
    assert size(tire) == near(2 * pi * 20 * pi * (25 - 9))
    assert f"tire/{circle.circle_id}" in {face.name for face in tire.faces}


def test_curves():
    model = ecad.new("Test")
    part = model.add_part("Vase")
    sketch = part.add_sketch("Side", on="XZ")
    ends = (
        PathPoint(0, 0, "free", ahead=(9, 0)),
        PathPoint(0, 10, "free", behind=(4, 3)),
    )
    drawn = sketch.path(ends, closed=True)
    step = part.revolve(sketch, "Z", 90)
    quarter = size(part)
    assert {face.name for face in part.faces} == {
        *(step.start, step.end, step.side(drawn.shapes[0])),
    }
    step.resize()
    assert size(part) == near(4 * quarter)


@pytest.mark.parametrize("angle", [None, 90])
def test_two_areas_and_a_hole(angle: float | None):
    model = ecad.new("Test")
    part = model.add_part("Vase")
    sketch = part.add_sketch("Side", on="XZ")
    sketch.rectangle(10, 10, at=(5, 0))
    sketch.rectangle(4, 4, at=(8, 3))
    sketch.rectangle(3, 3, at=(5, 20))
    step = part.revolve(sketch, "Z", angle)
    share = (angle or 360) / 360
    whole = (100 * 10 - 16 * 10 + 9 * 6.5) * 2 * pi
    assert size(part) == near(whole * share)
    assert len(part.faces) == (12 if angle is None else 16)
    step.pick_areas([["l9", "l10", "l11", "l12"]])
    assert size(part) == near(9 * 6.5 * 2 * pi * share)


# What it turns around


def test_a_line_of_its_sketch():
    model, part, sketch, step = ring()
    step.turn_around(sketch.line_name("l4"))
    assert step.axis == f"{sketch.id}/l4"
    assert size(part) == near(pi * 100 * 5)
    assert {it.name for it in part.faces} == {"vase/l1", "vase/l2", "vase/l3"}
    step.turn_around(center_line(sketch, (0, 0), (0, 9)))
    assert size(part) == near(RING)
    assert parse(to_text(model.file))[1] == []


def test_the_way_of_a_line_is_the_way_it_turns():
    _, part, sketch, step = ring(90)
    step.turn_around(center_line(sketch, (0, 0), (0, 9)))
    assert part.face(step.end).center[1] > 1
    step.turn_around(center_line(sketch, (0, 9), (0, 0)))
    assert part.face(step.end).center[1] < -1


def test_an_edge_an_axis_and_a_ucs():
    model = ecad.new("Test")
    block = model.add_part("Block")
    base = block.add_sketch("Base")
    base.rectangle(20, 20)
    slab = block.extrude(base, 5)
    edge = block.edge(f"{slab.side('l1')} & {slab.side('l4')}")  # It goes up at 0, 0.
    axis = model.add_axis("Middle", square_to="XY", through="origin")
    ucs = model.add_ucs("Frame", "origin")
    vase = model.add_part("Vase")
    side = vase.add_sketch("Side", on="XZ")
    side.rectangle(10, 5, at=(10, 0))
    step = vase.revolve(side, edge)
    for around in (edge, axis, ucs, "Z"):
        step.turn_around(around)
        assert size(vase) == near(RING), around


def test_it_adds_and_cuts():
    model = ecad.new("Test")
    part = model.add_part("Pulley")
    side = part.add_sketch("Side", on="XZ")
    side.rectangle(20, 10)
    wheel = part.revolve(side, "Z", name="Pulley")
    groove = part.add_sketch("Groove", on="XZ")
    groove.rectangle(4, 4, at=(16, 3))
    cut = part.revolve(groove, "Z", cut=True)
    disc = pi * 400 * 10
    assert size(part) == near(disc - 16 * 18 * 2 * pi)
    assert (wheel.data.operation, cut.data.operation) == ("new", "cut")
    hub = part.add_sketch("Hub", on="XZ")
    hub.rectangle(5, 6, at=(0, 10))
    part.revolve(hub, "Z", 90)
    assert size(part) == near(disc - 16 * 18 * 2 * pi + pi * 25 * 6 / 4)
    cut.resize(180)
    assert size(part) == near(disc - 16 * 18 * pi + pi * 25 * 6 / 4)


def test_a_cut_from_a_face():
    """A round groove into the top of a block."""
    model = ecad.new("Test")
    part = model.add_part("Block")
    base = part.add_sketch("Base")
    base.rectangle(20, 20)
    slab = part.extrude(base, 10)
    bowl = part.add_sketch("Bowl", on=slab.top)
    bowl.rectangle(3, 20, at=(10, 0))
    cut = part.revolve(bowl, bowl.line_name("l4"), 180, cut=True)
    half = pi * 9 * 20 / 2
    assert "adds nothing" not in str(model.problems)
    results: list[float] = []
    for reverse in (False, True):
        cut.data.reverse = reverse
        found = model.rebuild()
        solid = volume(found.parts["block"].shape) if not found.problems else 4000
        results.append(4000 - solid)
    assert sorted(results) == [0, near(half)]  # One way misses the block.


# Names that last


@pytest.mark.parametrize("angle", [None, 200])
def test_names_survive_edits_to_the_sketch(angle: float | None):
    _, part, sketch, step = ring(angle)
    before = {face.name for face in part.faces}
    lines = edges(part)
    step.resize(angle)
    sketch.data.points[1].at = (40, -3)  # wider, and no longer level
    assert size(part) > 0
    assert {face.name for face in part.faces} == before
    assert edges(part) == lines
    # Up to the axis: its side goes, and the others stay.
    for point in (sketch.data.points[0], sketch.data.points[3]):
        point.at = (0, point.at[1])
    size(part)
    assert {face.name for face in part.faces} == before - {"vase/l4"}
    # And away again.
    for point in (sketch.data.points[0], sketch.data.points[3]):
        point.at = (3, point.at[1])
    size(part)
    assert {face.name for face in part.faces} == before


def test_a_later_step_keeps_its_face_and_edge():
    """What lies on a revolve stays on it, however that turns."""
    model, part, side, step = ring()
    top = part.add_sketch("Top", on=step.side("l3"))
    top.circle(2, at=(15, 0))
    pin = part.extrude(top, 4, name="Pin")
    rim = part.edge("vase/l2 & vase/l3")
    model.add_axis("Rim", rim)
    for angle in (None, 300, 200, None):
        step.resize(angle, both_ways=angle is not None)
        side.data.points[2].at = (25, 7)
        side.data.points[3].at = (10, 7)
        assert size(part) > 0
        assert part.face(pin.top).center[2] == near(11)
        side.data.points[2].at = (20, 5)
        side.data.points[3].at = (10, 5)


def test_a_new_corner_leaves_the_other_names():
    _, part, sketch, _ = ring()
    sketch.data.points.append(ft.Point(id="p9", at=[23, 2]))
    shape = next(it for it in sketch.data.shapes if it.id == "l2")
    assert isinstance(shape, ft.Line)
    end, shape.end = shape.end, "p9"
    sketch.data.shapes.append(ft.Line(id="l9", kind="line", start="p9", end=end))
    size(part)
    assert {it.name for it in part.faces} == {
        f"vase/{id}" for id in ("l1", "l2", "l3", "l4", "l9")
    }


def test_a_side_goes_by_the_name_of_its_line():
    model, part, sketch, step = ring()
    shape = next(it for it in sketch.data.shapes if it.id == "l2")
    shape.name = "rim"
    assert part.face("vase/rim").name == part.face(step.side("rim")).name
    for name in ("start", "end", "Top"):
        shape.name = name
        assert "is what the ends of" in model.problems[0].message


# Points in a file are rounded


@pytest.mark.parametrize("angle", [None, 90])
@pytest.mark.parametrize("off", [1e-6, -1e-6, 4e-6, -4e-6, 1e-8])
def test_all_but_on_the_axis_is_on_it(off: float, angle: float | None):
    share = (angle or 360) / 360
    _, part, _, _ = turned((off, 0), (8, 0), (8, 4), (-off, 6), angle=angle)
    # A disc 4 high, with a cone 2 high on it.
    assert size(part) == pytest.approx(pi * 64 * (4 + 2 / 3) * share, rel=1e-5)
    assert len(part.faces) == (3 if angle is None else 5)
    model = ecad.new("Test")
    ball = model.add_part("Ball")
    sketch = ball.add_sketch("Half", on="XZ")
    half_disc(sketch, off)
    ball.revolve(sketch, "Z", angle)
    assert size(ball) == pytest.approx(4 / 3 * pi * 125 * share, rel=1e-5)


# What goes wrong, in words


@pytest.mark.parametrize("on_the_other_side", [1e-3, 5])
def test_an_area_that_crosses_the_axis(on_the_other_side: float):
    model, part, _, _ = turned((-on_the_other_side, 0), (10, 0), (10, 5), (0, 5))
    found = problem(model)
    assert found.where.endswith("/steps/vase")
    assert "crosses its axis" in found.message
    assert part.id not in model.rebuild().parts


def test_an_arc_that_only_bulges_over_the_axis():
    model = ecad.new("Test")
    part = model.add_part("Vase")
    sketch = part.add_sketch("Side", on="XZ")
    sketch.circle(10, at=(5, 0))  # It just touches.
    step = part.revolve(sketch, "Z")
    assert size(part) == near(2 * pi * 5 * pi * 25)
    sketch.data.dimensions[0].value = 10.2
    assert "crosses its axis" in problem(model).message
    sketch.data.dimensions[0].value = 9.8
    step.resize(90)
    assert size(part) == near(pi / 2 * 5 * pi * 4.9**2)


def test_areas_on_both_sides_are_fine():
    model = ecad.new("Test")
    part = model.add_part("Vase")
    sketch = part.add_sketch("Side", on="XZ")
    sketch.rectangle(4, 4, at=(3, 0))
    sketch.rectangle(4, 4, at=(-7, 10))
    part.revolve(sketch, "Z", 90)
    assert size(part) == near(2 * 16 * 5 * pi / 2)


def test_an_axis_that_is_not_in_the_plane():
    model, part, _, step = ring()
    step.turn_around("Y")
    found = problem(model)
    assert found.where.endswith("/steps/vase/axis")
    assert "doesn't lie in the plane of the sketch" in found.message
    step.turn_around("X")  # That lies in it, along the bottom.
    assert size(part) == near(pi * 25 * 10)


def test_an_axis_beside_the_plane():
    model = ecad.new("Test")
    beside = model.add_point("Beside", on="XY", at=(0, 3))
    axis = model.add_axis("Off", square_to="XY", through=beside)
    part = model.add_part("Vase")
    sketch = part.add_sketch("Side", on="XZ")
    sketch.rectangle(5, 5, at=(5, 0))
    part.revolve(sketch, axis)
    assert "doesn't lie in the plane of the sketch" in problem(model).message


def test_a_lost_axis_comes_with_choices():
    model = ecad.new("Test")
    block = model.add_part("Block")
    base = block.add_sketch("Base")
    base.rectangle(20, 20)
    slab = block.extrude(base, 5)
    side = block.add_sketch("Side again", on="XZ")
    side.rectangle(5, 5, at=(5, 0))
    step = block.revolve(side, block.edge(f"{slab.side('l1')} & {slab.side('l4')}"))
    assert size(block)
    step.data.axis = f"{slab.id}/l1 & {slab.id}/l9"
    lost = problem(model)
    assert lost.where.endswith(f"/steps/{step.id}/axis")
    names = [choice.name for choice in lost.choices]
    assert f"{slab.id}/p1" in names
    step.turn_around(f"{slab.id}/p1")
    assert model.problems == []


def test_an_axis_that_is_nothing():
    model, _, sketch, step = ring()
    for axis, message in {
        f"{sketch.id}/l99": "l99",
        f"{sketch.id}/p1": "",
        "gone/axis": "gone",
    }.items():
        step.data.axis = axis
        found = problem(model)
        assert found.where.endswith("/steps/vase/axis"), found
        assert message in found.message


def test_a_lost_area():
    model, part, _, step = ring()
    step.pick_areas([["l1", "l2", "l3", "l4"]])
    assert step.data.areas
    step.data.areas[0].around = ["l1", "l2"]
    assert "/areas" in problem(model).where
    step.pick_areas(None)
    assert size(part) == near(RING)


@pytest.mark.parametrize(
    ("angle", "message"),
    [(0, "more than 0"), (0.0005, "at least 0.001"), (361, "at most")],
)
def test_an_angle_that_cannot_be(angle: float, message: str):
    model, part, _, step = ring()
    model.set_variable("turn", 90)
    step.resize("turn")
    assert size(part) == near(RING / 4)
    model.set_variable("turn", angle)
    assert message in problem(model).message
    if angle != 0.0005:
        with pytest.raises(ValueError, match="more than 0, and at most 360"):
            step.resize(angle)
    with pytest.raises(ValueError, match="Give the angle"):
        step.resize(both_ways=True)


def test_angles_can_have_units_and_formulas():
    model, part, _, step = ring(90)
    model.set_variable("holes", 5)
    step.resize("360 / holes")
    assert size(part) == near(RING / 5)
    step.resize("30 deg * 2")
    assert size(part) == near(RING / 6)


def test_the_api_says_what_does_not_go_together():
    model = ecad.new("Test")
    part = model.add_part("Vase")
    sketch = part.add_sketch("Side", on="XZ")
    sketch.rectangle(5, 5, at=(5, 0))
    with pytest.raises(ValueError, match="nothing to cut"):
        part.revolve(sketch, "Z", cut=True)
    with pytest.raises(ValueError, match="lines to keep"):
        part.revolve(sketch, "Z", keep_lines=True)
    with pytest.raises(TypeError, match="has to be the sketch itself"):
        part.revolve("side", "Z")  # pyrefly: ignore
    step = part.revolve(sketch, "Z", 90, name="Vase")
    assert model.revolves["vase"].end == step.end
    assert not list(model.extrudes)


# With the rest of a file


def test_it_survives_a_file():
    model, part, _, step = ring(80, both_ways=True)
    text = to_text(model.file)
    file, problems = parse(text)
    assert problems == [] and to_text(file) == text
    built = rebuild(file)
    assert volume(built.parts["vase"].shape) == near(size(part))
    assert isinstance(step.data.extent, ft.AngleExtent)


def test_keeping_its_lines():
    """Without them, an add in one plane with the part has no lines there."""
    _, part, _, _ = ring()
    more = part.add_sketch("More", on="XZ")
    more.rectangle(5, 5, at=(20, 0))
    add = part.revolve(more, "Z")
    assert len(part.faces) == 4
    whole = size(part)
    add.data.keep_lines = True
    assert size(part) == near(whole)
    assert len(part.faces) == 6


def test_a_sketch_on_a_leaning_side():
    model = ecad.new("Test")
    wedge = model.add_part("Wedge")
    front = wedge.add_sketch("Front", on="XZ")
    drawn = front.path([(0, 0), (10, 0), (0, 10)], closed=True)
    block = wedge.extrude(front, 10)
    roller = model.add_part("Roller")
    sketch = roller.add_sketch("On it", on=block.side(drawn.shapes[1]))
    sketch.rectangle(2, 3, at=(1, 5))
    roller.revolve(sketch, f"{sketch.id}/l1")
    assert size(roller) == near(pi * 9 * 2)


def test_what_changed_is_said_in_words():
    model, _part, _side, step = ring(90)
    built = model.file.model_copy(deep=True)
    step.resize(60, both_ways=True)
    both = model.file.model_copy(deep=True)
    step.resize()
    step.turn_around("X")

    def said(old: ft.EcadFile, new: ft.EcadFile) -> set[str]:
        return {change.text for change in compare(old, new)}

    assert said(built, both) == {
        'Extent of revolve "Vase" changed from 90 degrees to 60 degrees, half each way.'
    }
    assert said(both, model.file) == {
        'Axis of revolve "Vase" changed from Z to X.',
        'Extent of revolve "Vase" changed from 60 degrees, half each way to all the '
        "way round.",
    }


def test_trimming_follows_the_areas_and_the_axis():
    _, part, side, step = turned((0, 0), (10, 0), (10, 5), (0, 5))
    side.path([(3, 0), (3, 9)])
    step.pick_areas([side.area_at((1, 1))])
    step.turn_around(side.line_name("l4"))
    inside = size(part)
    assert inside == near(9 * pi * 5)
    side.trim("l5", at=(3, 8))  # What sticks out at the top.
    assert size(part) == near(inside)

    # The axis can lose a piece too, and what is left is still where it was.
    axis = center_line(side, (0, -9), (0, 9))
    side.path([(-2, 8), (2, 8)])
    step.turn_around(axis)
    side.trim(axis.removeprefix("side/"), at=(0, 8.5))
    assert step.axis == axis
    assert size(part) == near(inside)


@pytest.mark.parametrize(
    "corners",
    [
        [(0, -5), (8, 0), (0, 5), (2, 0)],
        [(0, -9), (8, -5), (8, 0), (8, 5), (0, 9), (2, 0)],
        [(0, 0), (4, 5), (0, 10), (9, 9), (9, 1)],
    ],
)
def test_a_hollow_inside(corners: list[Flat]):
    _, part, _, step = turned(*corners)
    whole = size(part)
    names = {name for face in part.faces for name in face.names}
    assert names == {f"vase/l{n}" for n in range(1, len(corners) + 1)}
    step.resize(90)
    assert whole == near(4 * size(part))


def test_flush_sides_around_a_hollow_are_one():
    _, part, _, _ = turned((0, -9), (8, -5), (8, 0), (8, 5), (0, 9), (2, 0))
    assert part.face("vase/l2") == part.face("vase/l3")


@pytest.mark.parametrize("angle", [None, 90])
def test_a_curve_that_ends_on_the_axis_without_a_handle(angle: float | None):
    model = ecad.new("Test")
    knob = model.add_part("Knob")
    side = knob.add_sketch("Knob side", on="XZ")
    side.path([(0, 0), PathPoint(9, 0, "free", ahead=(-6, 0)), (0, 20)], closed=True)
    step = knob.revolve(side, "Z", angle)
    assert not model.problems
    assert knob.volume == pytest.approx(727.054 * (angle or 360) / 360, rel=1e-5)
    assert len(knob.faces) == (2 if angle is None else 4)
    assert knob.face(step.side("s1"))


@pytest.mark.parametrize("angle", [None, dormant(90), 181, dormant(300), 359])
@pytest.mark.parametrize("shape", ["lens", "dome", "ball"])
def test_an_arc_that_ends_on_the_axis_is_the_same_as_step(
    shape: str, angle: float | None, tmp_path: Path
):
    """Open CASCADE used to open a lens as everything around it."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    side = part.add_sketch("Side", on="XZ")
    if shape == "dome":
        side.path([(0, 8), (0, 0), (10, 0), (10, 8)])
        side.arc((10, 8), (0, 8), 10)
    else:
        side.path([(0, -6), (0, 6)])
        side.arc((0, -6), (0, 6), 10 if shape == "lens" else 6)
    part.revolve(side, "Z", angle)
    known = {"lens": 82.932473, "dome": 2797.858667, "ball": 4 / 3 * pi * 6**3}
    assert size(part) == near(known[shape] * (angle or 360) / 360)
    model.export(tmp_path / "part.step")
    back = import_step(tmp_path / "part.step")
    assert back.is_valid
    assert back.volume == near(part.volume)


@pytest.mark.parametrize("angle", [None, 90])
@pytest.mark.parametrize("off", [-4.9e-6, -1e-6, -1e-7, 1e-7, 1e-6, 4.9e-6])
def test_what_touches_the_axis_in_one_place_may_be_a_bit_off(
    off: float, angle: float | None
):
    _, part, _, _ = turned((off, 0), (8, 3), (8, -3), angle=angle)
    part_of = (angle or 360) / 360
    assert size(part) == pytest.approx(256 * pi * part_of, rel=1e-5)
    model = part._model
    ring = model.add_part("Ring")
    side = ring.add_sketch("Ring side", on="XZ")
    side.circle(10, at=(5 + off, 0))
    ring.revolve(side, "Z", angle)
    assert size(ring) == pytest.approx(250 * pi**2 * part_of, rel=1e-5)


def test_an_old_name_that_a_revolve_would_need():
    model = ecad.new("Test")
    part = model.add_part("Plate")
    side = part.add_sketch("Side", on="XZ")
    lines = side.rectangle(10, 5, at=(5, 0))
    with pytest.raises(ValueError, match="ends of a revolve"):
        side.rename_shape(lines.right_line, "start")
    side.shape(lines.right_line).name = "start"
    part.extrude(side, 5)
    assert not model.problems
    part.revolve(side, "Z", 90)
    assert any("ends of a revolve" in str(one) for one in model.problems)


@pytest.mark.parametrize("angle", [None, 90, 180])
def test_points_along_the_axis(angle: float | None):
    """Where lines in a row lie on it."""
    part_of = (angle or 360) / 360
    _, part, _, _ = turned(
        (0, 0), (5, 0), (5, 10), (0, 10), (0, 7), (0, 4), angle=angle
    )
    assert size(part) == near(250 * pi * part_of)
    ends = {"vase/start", "vase/end"} if angle else set()
    names = {name for face in part.faces for name in face.names}
    assert names == {"vase/l1", "vase/l2", "vase/l3"} | ends

    side = ecad.new("Test").add_part("Vase").add_sketch("Side", on="XZ")
    part = side._model.parts["vase"]
    bend = PathPoint(0, 4, "free", ahead=(0, -1))
    side.path([(0, 0), (5, 0), (5, 10), (0, 10), bend], closed=True)
    part.revolve(side, "Z", angle, name="Vase")
    assert size(part) == near(250 * pi * part_of)
