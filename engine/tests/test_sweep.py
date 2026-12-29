"""Sweeps. Each volume is worked out by hand: an area times how far its middle goes."""

import json
from collections import Counter
from collections.abc import Sequence
from dataclasses import replace
from math import cos, hypot, pi, sin, tan, tau
from pathlib import Path
from typing import Any, Literal

import pytest
from build123d import Vector, import_step
from dormant import dormant

import everydaycad as ecad
from everydaycad import Helix, format
from everydaycad import format_types as ft
from everydaycad.api import Part, PathPoint, Sketch, Sweep
from everydaycad.changes import compare
from everydaycad.drawing import draw
from everydaycad.format import parse, to_text
from everydaycad.measure import volume
from everydaycad.merge import merge
from everydaycad.rebuild import rebuild

type Flat = tuple[float, float]


def near(value: float, rel: float = 1e-6) -> Any:
    return pytest.approx(value, rel=rel, abs=1e-6)


def size(part: Part, draws: bool = True) -> float:
    built = part._model.rebuild()
    assert [str(problem) for problem in built.problems] == []
    solid = built.parts[part.id]
    assert solid.raw.is_valid and solid.shape.is_valid
    assert all(solid.names.values())  # Every face has a name.
    exact = volume(solid.shape)
    if not draws:  # It takes seconds for a long coil.
        return exact
    # As the app draws it. Open CASCADE once crashed on measuring what it had drawn.
    drawn = draw(part.id, solid).part
    assert drawn.volume == near(exact)
    assert all(face.triangles for face in drawn.faces)
    assert all(edge.points > 1 for edge in drawn.edges)
    return exact


def problem(model: ecad.Model) -> format.Problem:
    [only] = model.problems
    return only


def names(part: Part) -> set[str]:
    """Those of the faces, which all have to last."""
    assert all(face.lasting for face in part.faces)
    return {face.name.removeprefix("pipe/") for face in part.faces}


def sides(part: Part) -> dict[str, int]:
    """How many faces have each name."""
    return Counter(
        face.name.split(" (")[0].removeprefix("pipe/") for face in part.faces
    )


def edges(part: Part) -> set[str]:
    return {edge.name.replace("pipe/", "") for edge in part.edges if edge.lasting}


def pipe(
    *corners: Flat | PathPoint, closed: bool = False, wide: float = 4, **how: Any
) -> tuple[ecad.Model, Part, Sketch, Sketch, Sweep]:
    """A square rod, with its middle on the path, which is seen from the front and
    starts upwards from 0, 0. l1 of the outline is at the front, l2 on the right."""
    model = ecad.new("Test")
    part = model.add_part("Pipe")
    outline = model.add_sketch("Outline")
    outline.rectangle(wide, wide, at=(-wide / 2, -wide / 2))
    route = model.add_sketch("Route", on="XZ")
    route.path(corners, closed=closed)
    return model, part, outline, route, part.sweep(outline, route, name="Pipe", **how)


def coil(
    helix: Helix, across: float = 2, at: Flat = (10, 0), inner: float = 0
) -> tuple[ecad.Model, Part, Sweep]:
    model = ecad.new("Test")
    part = model.add_part("Coil")
    wire = part.add_sketch("Wire", on="XZ")
    wire.circle(across, at)
    if inner:
        wire.circle(inner, at)
    return model, part, part.sweep(wire, helix, name="Pipe")


# Along lines and curves


def test_a_straight_path():
    _, part, _, _, sweep = pipe((0, 0), (0, 30))
    assert size(part) == near(16 * 30)
    sides = {f"l{n}(s1)" for n in range(1, 5)}
    assert names(part) == {"start", "end", *sides}
    assert {f"p{n}(s1)" for n in range(1, 5)} < edges(part)
    assert sweep.side("l1") == "pipe/l1(s1)"
    assert part.face(sweep.start).center == near_place(0, 0, 0)
    assert part.face(sweep.end).center == near_place(0, 0, 30)


def near_place(*at: float) -> Any:
    return pytest.approx(at, abs=1e-6)


def test_a_sharp_turn_is_cut_at_an_angle():
    model, part, _, _, sweep = pipe((0, 0), (0, 30), (20, 30))
    assert size(part) == near(16 * 50)
    assert len(part.faces) == 8  # The front is one flat face, and so is the back.
    assert part.face("pipe/l2(s1)").area == near(4 * 28)  # on the inside
    assert part.face("pipe/l4(s1)").area == near(4 * 32)
    assert sweep.side("l2", "route/l2") == "pipe/l2(s2)"
    # It is held by the file, and not by what is in memory.
    again = rebuild(parse(to_text(model.file))[0])
    assert volume(again.parts["pipe"].shape) == near(800)


def test_a_rounded_turn_goes_round_the_outside():
    _, part, _, _, sweep = pipe((0, 0), (0, 30), (20, 30), round_corners=True)
    # What is on the outside of the path turns around it, and what is on the inside
    # ends where the two sides meet.
    assert size(part) == near(16 * 50 - 2 * 8 * 1 + pi / 2 * 8 * 1)
    turn = sweep.side("l4", "route/l1", to="route/l2")
    assert turn == "pipe/l4(s1-s2)" == sweep.side("l4", "route/l2", to="route/l1")
    assert part.face(turn).area == near(pi / 2 * 2 * 4)
    assert part.face(turn).kind == "cylinder"
    sweep.round_corners = False
    assert size(part) == near(16 * 50)


@pytest.mark.parametrize("angle", [1, 45, 120, 150])
@pytest.mark.parametrize("is_round", [False, True])
def test_turns_of_any_angle(angle: float, is_round: bool):
    way = angle / 180 * pi
    end = (40 * sin(way), 40 + 40 * cos(way))
    model = ecad.new("Test")
    part = model.add_part("Pipe")
    outline = model.add_sketch("Outline")
    outline.circle(3)
    route = model.add_sketch("Route", on="XZ")
    route.path([(0, 0), (0, 40), end])
    part.sweep(outline, route, round_corners=is_round, name="Pipe")
    half = 2 / 3 * 1.5**3  # what one half of the circle holds, times how far off it is
    lost = half * (way - 2 * tan(way / 2)) if is_round else 0
    assert size(part) == near(pi * 1.5**2 * 80 + lost, 1e-4)
    assert len(part.faces) == 5 if is_round else 4


def test_a_path_that_is_not_flat():
    """Lines of two sketches and the edge of another part, in any order."""
    model = ecad.new("Test")
    block = model.add_part("Block")
    base = model.add_sketch("Base", on=model.add_plane("Up", offset=30))
    base.rectangle(20, 25)
    block.extrude(base, 5, name="Block")
    part = model.add_part("Pipe")
    outline = model.add_sketch("Outline")
    outline.circle(4)
    route = model.add_sketch("Route", on="XZ")
    route.path([(0, 0), (0, 30), (20, 30)])
    edge = block.edge("block/l2 & block/bottom")
    sweep = part.sweep(outline, [edge, "route/l2", "route/l1"], name="Pipe")
    assert size(part) == near(4 * pi * 75)
    assert sweep.path == ("block/bottom & block/l2", "route/l2", "route/l1")
    assert part.face(sweep.end).center == near_place(20, 25, 30)
    sweep.round_corners = True
    size(part)
    assert {"o1(s1-s2)", "o1(s2-s3)"} < names(part)


def test_a_smooth_bend():
    model = ecad.new("Test")
    part = model.add_part("Pipe")
    outline = model.add_sketch("Outline")
    outline.circle(6)
    outline.circle(4)
    route = model.add_sketch("Route", on="XZ")
    route.path([(0, 0), (0, 30)])
    route.arc((10, 40), (0, 30), 10)
    part.sweep(outline, route, name="Pipe")
    assert size(part) == near(pi * 5 * (30 + 5 * pi))
    assert part.face("pipe/o1(s2)").kind == "torus"
    assert len(part.faces) == 6


def test_a_curve():
    points = [
        PathPoint(0, 0, "free", ahead=(0, 20)),
        PathPoint(30, 40, "free", behind=(0, -20)),
        (30, 60),
    ]
    _, part, _, _, _ = pipe(*points)
    size(part)
    assert len(part.faces) == 8
    assert part.face("pipe/end").center == near_place(30, 0, 60)


@pytest.mark.parametrize("is_round", [False, True])
def test_a_closed_path_has_no_ends(is_round: bool):
    """The outline is in the middle of a side."""
    corners = [(0, -20), (0, 20), (60, 20), (60, -20)]
    _, part, _, _, _ = pipe(*corners, closed=True, round_corners=is_round)
    lost = 4 * (pi / 2 * 8 - 2 * 8) if is_round else 0
    assert size(part) == near(16 * 200 + lost)
    assert len(part.faces) == (14 if is_round else 10)
    assert not {"start", "end"} & names(part)


def test_a_ring():
    model = ecad.new("Test")
    part = model.add_part("Ring")
    outline = model.add_sketch("Outline", on="XZ")
    outline.rectangle(4, 4, at=(18, -2))
    route = model.add_sketch("Route")
    route.circle(40)
    part.sweep(outline, route, name="Pipe")
    assert size(part) == near(16 * 20 * tau)
    assert len(part.faces) == 4


def test_the_outline_can_be_beside_the_path():
    model = ecad.new("Test")
    part = model.add_part("Pipe")
    outline = model.add_sketch("Outline")
    outline.circle(4, at=(-6, 0))
    route = model.add_sketch("Route", on="XZ")
    route.path([(0, 0), (0, 30), (20, 30)])
    sweep = part.sweep(outline, route, name="Pipe")
    assert size(part) == near(4 * pi * (50 + 12))  # It goes round the outside.
    sweep.round_corners = True
    assert size(part) == near(4 * pi * (50 + 3 * pi))


@pytest.mark.parametrize("middle", [-3, -1, 0, 2, 3])
def test_half_a_disc_round_a_turn(middle: float):
    """Open CASCADE breaks some of these, unless the arc is cut where it turns."""
    model = ecad.new("Test")
    part = model.add_part("Pipe")
    outline = model.add_sketch("Outline")
    outline.arc((3, 0), (-3, 0), 3)
    arc = outline.data.shapes[0]
    assert isinstance(arc, ft.Arc)
    outline.path([arc.end, arc.start])
    route = model.add_sketch("Route", on="XZ")
    route.path([(middle, 0), (middle, 20), (middle - 20, 20)])
    part.sweep(outline, route, round_corners=True, name="Pipe")
    size(part)
    # The flat side is one face, and nothing is outside the turn at 3.
    faces = {"start", "end", "a1(s1)", "a1(s2)", "l1(s1)"}
    assert names(part) == faces | ({"a1(s1-s2)"} if middle < 3 else set())


@pytest.mark.parametrize(
    ("at", "way"),
    [
        *(((-1.4, 0), 1), ((-1.5, 0), -1)),
        *(dormant((0, 0), 1), dormant((4, 1), -1)),
        *(dormant((1, 1), -1), dormant((-1.5, 0), 1)),
        *(dormant((0, 0), -1), dormant((1, 1), 1)),
        *(dormant((-1.4, 0), -1), dormant((4, 1), 1)),
    ],
)
def test_a_circle_anywhere_round_a_turn(at: Flat, way: int):
    """It stays a good solid. One that is off the middle comes in halves there."""
    model = ecad.new("Test")
    part = model.add_part("Pipe")
    outline = model.add_sketch("Outline")
    outline.circle(10)
    outline.circle(3, at)
    route = model.add_sketch("Route", on="XZ")
    route.path([(0, 0), (0, 20), (20 * way, 20), (20 * way, 40)])
    areas = [outline.area_at(at)] if abs(at[0]) > 3 else None
    part.sweep(outline, route, round_corners=True, areas=areas, name="Pipe")
    size(part)
    others = [face.name for face in part.faces if not face.lasting]
    assert all(name.startswith("pipe/o2(s") and "-" in name for name in others)
    if at == (0, 0):
        assert others == []


def test_a_path_that_follows_a_variable():
    model, part, _, route, sweep = pipe((0, 0), (0, 30), (20, 30))
    model.set_variable("rise", 30)
    route.dimension("l1", value="rise")
    route.horizontal("l2")
    route.coincident("p1", "origin")
    rim = part.edge("pipe/end & pipe/l4(s2)")
    part.fillet(rim, 0.5, name="Rim")
    before = size(part)
    model.set_variable("rise", 45)
    assert size(part) == near(before + 16 * 15)
    # A turn that isn't there any more takes nothing else with it.
    sweep.round_corners = True
    size(part)
    assert part.face("rim/side(pipe/end+pipe/l4(s2))").area > 0


def test_several_areas_and_a_hole():
    model = ecad.new("Test")
    part = model.add_part("Pipe")
    outline = model.add_sketch("Outline")
    outline.rectangle(10, 4, at=(-5, -2))
    outline.circle(2, at=(3, 0))
    outline.rectangle(4, 4, at=(5, -2))
    route = model.add_sketch("Route", on="XZ")
    route.path([(0, 0), (0, 20), (30, 20)])
    areas = [outline.area_at((-3, 0)), outline.area_at((7, 0))]
    part.sweep(outline, route, areas=areas, name="Pipe")
    # Each area goes as far as its own middle does.
    whole = 40 * 50 + 16 * (50 - 2 * 7) - pi * (50 - 2 * 3)
    assert size(part) == near(whole)


# Adding and cutting


def rail(cut: bool, **how: Any) -> tuple[ecad.Model, Part, Sweep]:
    """A groove or a bead along two edges of the top of a block."""
    model = ecad.new("Test")
    part = model.add_part("Block")
    base = part.add_sketch("Base")
    base.rectangle(40, 30)
    part.extrude(base, 10, name="Block")
    outline = part.add_sketch("Outline", on="XZ")
    outline.rectangle(4, 4, at=(-2, 8))
    along = ["block/l4 & block/top", "block/l3 & block/top"]
    return model, part, part.sweep(outline, along, cut=cut, name="Pipe", **how)


def test_cutting_and_adding_along_edges():
    model, part, sweep = rail(cut=True)
    inside = 2 * 2 * (30 + 40) - 2 * 2 * 2  # its quarter that is in the block
    assert size(part) == near(12000 - inside)
    assert part.face("pipe/l1(s1)").area > 0
    sweep.operation = "add"
    model.problems  # noqa: B018
    added = 16 * 70 - inside
    assert size(part) == near(12000 + added)


def test_a_cut_that_misses():
    model, part, _, _, _ = pipe((0, 0), (0, 30))
    far = part.add_sketch("Far")
    far.circle(2, at=(50, 0))
    way = part.add_sketch("Way", on="XZ")
    way.path([(50, 0), (50, 10)])
    part.sweep(far, way, cut=True)
    assert "misses the part" in problem(model).message


# What can't be swept


def why(*corners: Flat | PathPoint, **how: Any) -> format.Problem:
    return problem(pipe(*corners, **how)[0])


def test_what_is_wrong_with_a_path():
    start = "documents/main/steps/pipe"
    off = why((5, 1), (5, 30))
    assert "has to start in the plane" in off.message and off.where.endswith("/pipe")
    lean = why((0, 0), (1, 30))
    assert '"route/l1" is 1.91 degrees off' in lean.message
    assert lean.where.removeprefix(start).endswith("path/items/s1")
    short = why((0, 0), (0, 30), (3, 30), (3, 0))
    assert '"route/l2" is too short' in short.message
    assert "beside the start" not in short.message
    # Only the far end is in the plane of the outline.
    far = why((0, -5), (0, 30), (40, 30), (40, 0))
    assert "The outline is 38 mm beside the start of the path." in far.message
    back = why((0, 0), (0, 30), (20, 30), (20, 10), (-20, 10))
    assert "run into itself" in back.message


def test_a_bend_that_is_too_tight():
    model, _, _, route, _ = pipe((0, 0), (0, 30))
    route.arc((1.5, 31.5), (0, 30), 1.5)
    model.sweeps["Pipe"].follow(route)
    found = problem(model)
    assert '"route/a1" bends too tightly' in found.message
    assert "radius gets down to 1.5 mm" in found.message
    assert "2 mm to the inside" in found.message


def test_a_sharp_turn_beside_a_curve_needs_rounding():
    model = ecad.new("Test")
    part = model.add_part("Pipe")
    outline = model.add_sketch("Outline")
    outline.circle(4)
    route = model.add_sketch("Route", on="XZ")
    route.path([(0, 0), (0, 30)])
    route.arc((0, 30), (20, 50), 20)
    sweep = part.sweep(outline, route, name="Pipe")
    message = problem(model).message
    if "sharp turn" in message:
        assert "Choose rounded turns" in message
    sweep.round_corners = True
    size(part)


def test_pieces_that_do_not_meet():
    model, part, outline, route, _ = pipe((0, 0), (0, 30))
    route.path([(0, 31), (0, 50)])
    model.sweeps["Pipe"].follow(route)
    assert problem(model).where.endswith(("/pipe", "/s1", "/s2"))
    route.path([(0, 30), (20, 30)])
    model.sweeps["Pipe"].follow(["route/l1", "route/l3"])
    assert size(part) == near(16 * 50)
    # Three at one place.
    route.path([(0, 30), (-20, 30)])
    model.sweeps["Pipe"].follow(["route/l1", "route/l3", "route/l4"])
    assert "s" in problem(model).message
    assert outline.id


def test_a_lost_edge_says_what_there_is():
    model, _, sweep = rail(cut=True)
    file = json.loads(to_text(model.file))
    path = file["documents"][0]["steps"][-1]["path"]
    path["items"][1]["on"] = "block/l9 & block/top"
    found = rebuild(parse(json.dumps(file))[0])
    [only] = found.problems
    assert only.where.endswith(f"steps/{sweep.id}/path/items/s2/on")
    assert only.choices and only.choices[0].kind == "edge"


# Along a helix


def test_a_coil():
    _, part, sweep = coil(Helix("Z", 5, 1.5))
    assert size(part) == near(pi * 10 * tau * 1.5, 1e-5)
    # It is made in quarter turns. Those don't show, and only the ends can be used.
    assert sides(part) == {"o1": 6, "start": 1, "end": 1}
    assert edges(part) == {"o1 & start", "end & o1"}
    assert len(part.edges) == 2
    assert part.face(sweep.end).center == near_place(-10, 0, 7.5)
    assert sweep.side("o1") == "pipe/o1"
    # By its height it is the same.
    sweep.follow(Helix("Z", 5, height=7.5))
    assert part.face(sweep.end).center == near_place(-10, 0, 7.5)


@pytest.mark.parametrize("left", [False, True])
@pytest.mark.parametrize("reverse", [False, True])
def test_which_way_a_coil_goes(left: bool, reverse: bool):
    helix = Helix("Z", 8, 1.25, left_handed=left, reverse=reverse)
    _, part, sweep = coil(helix)
    assert sweep.path == helix
    side, up = (-1 if left else 1), (-1 if reverse else 1)
    # Seen from where it goes, a right-handed one turns against the clock.
    assert part.face(sweep.end).center == near_place(0, 10 * side * up, 10 * up)


@pytest.mark.parametrize("turns", [8, dormant(50)])
def test_a_long_coil_keeps_all_its_turns(turns: int):
    """As one piece, Open CASCADE leaves whole turns out of 50 without a word."""
    _, part, _ = coil(Helix("Z", 3, turns))
    assert size(part, draws=False) == near(pi * 10 * tau * turns, 1e-5)
    assert sides(part) == {"o1": 4 * turns, "start": 1, "end": 1}


@pytest.mark.dormant  # `test_a_step_file` has one too.
def test_a_hollow_coil():
    _, part, _ = coil(Helix("Z", 5, 2), across=3, inner=2)
    assert size(part) == near(pi * (1.5**2 - 1) * 10 * tau * 2, 1e-5)
    assert sides(part) == {"o1": 8, "o2": 8, "start": 1, "end": 1}


def test_the_edges_along_a_coil_are_whole():
    model = ecad.new("Test")
    part = model.add_part("Coil")
    wire = part.add_sketch("Wire", on="XZ")
    wire.rectangle(2, 2, at=(9, -1))
    part.sweep(wire, Helix("Z", 5, 3), name="Pipe")
    assert size(part) == near(4 * 10 * tau * 3, 1e-5)
    assert len(part.edges) == 12
    assert all(edge.lasting for edge in part.edges)
    inner = min(edge.length for edge in part.edges if edge.length > 10)
    assert inner == near(3 * hypot(9 * tau, 5), 1e-4)


def threaded(on: Literal["XZ", "YZ"], start: float, turns: float, *, is_nut: bool):
    model = ecad.new("Test")
    part = model.add_part("Part")
    base = part.add_sketch("Base")
    if is_nut:
        base.rectangle(16, 16, at=(-8, -8))
        base.circle(10)
        part.extrude(base, 4.5, areas=[base.area_at((7, 7))])
    else:
        base.circle(10)
        part.extrude(base, 4.5)
    before = part.volume
    tooth = part.add_sketch("Tooth", on=on)
    tip, foot = (6, 4.6) if is_nut else (4.1, 5.4)
    tooth.path(
        [(tip, start), (foot, start - 0.5), (foot, start + 0.5)],
        closed=True,
    )
    part.sweep(tooth, Helix("Z", 1.5, turns), cut=True, name="Thread")
    return part, before - size(part, draws=False)


@pytest.mark.parametrize("on", ["XZ", dormant("YZ")])
# `test_a_thread_is_cut_into_a_rod` has a rod that is awake.
@pytest.mark.parametrize("is_nut", [dormant(False), True])
def test_a_thread_through_both_ends(on: Literal["XZ", "YZ"], is_nut: bool):
    """With longer pieces Open CASCADE cut nothing at all here, and said nothing."""
    part, all_of_it = threaded(on, -2.25, 6, is_nut=is_nut)
    # Three turns of it are inside, whatever the ends look like.
    depth = 1 if is_nut else 0.9
    middle = 5 + depth / 3 if is_nut else 5 - depth / 3
    width = depth / (1.4 if is_nut else 1.3)
    assert all_of_it == near(depth * width / 2 * tau * middle * 3, 4e-3)

    # The round face is a strip for each turn, and Open CASCADE ends each one at its
    # seam. That doesn't show, so the long edges on both sides are whole.
    between = [edge.name.partition("[")[0].split(" & ") for edge in part.edges]
    assert not [names for names in between if len(names) == 2 and names[0] == names[1]]
    long = [edge for edge in part.edges if edge.length > 50]
    assert len(long) == 3
    assert all(edge.lasting for edge in long)


def test_a_rod_through_the_coil_that_was_there_first():
    model = ecad.new("Test")
    part = model.add_part("Screw")
    ridge = part.add_sketch("Ridge", on="YZ")
    ridge.path([(7, 0), (4.8, -0.5), (4.8, 0.5)], closed=True)
    part.sweep(ridge, Helix("Z", 2.6, 4), name="Thread")
    alone = part.volume
    core = part.add_sketch("Core")
    core.circle(10)
    part.extrude(core, 7)
    # Only the foot of the ridge is in the rod: a strip for each turn that it is in.
    shared = alone + 7 * 25 * pi - size(part)
    foot = 0.2 * (0.5 + 0.5 * 2 / 2.2)
    assert shared == near(foot * tau * 4.9 * 7 / 2.6, 0.04)


def test_two_areas_along_a_helix_stay_apart():
    model, part, _ = coil(Helix("Z", 5, 1.5))
    model.sketches["Wire"].circle(2, (10, 2.5))
    assert not model.problems
    size(part)
    model, part, _ = coil(Helix("Z", 4, 3))
    model.sketches["Wire"].circle(2, (10, 3))
    assert "two areas run into each other" in problem(model).message


def test_a_thread_is_cut_into_a_rod():
    model = ecad.new("Test")
    part = model.add_part("Rod")
    base = part.add_sketch("Base")
    base.circle(20)
    part.extrude(base, 20, name="Rod")
    tooth = part.add_sketch("Tooth", on="XZ")
    tooth.path([(9, 6), (11, 5), (11, 7)], closed=True)
    part.sweep(tooth, Helix("Z", 3, 2), cut=True, name="Pipe")
    left = size(part)
    assert 6200 < left < 2000 * pi
    assert part.face("pipe/start").area > 0


@pytest.mark.parametrize(
    ("helix", "message"),
    [
        (Helix("Z", 1.9, 3), "turns run into each other"),
        (Helix("Z", 5, 201), "200 turns at most"),
        (Helix("Y", 5, 3), "doesn't lie in the plane"),
    ],
)
def test_what_is_wrong_with_a_helix(helix: Helix, message: str):
    model, _, _ = coil(helix)
    assert message in problem(model).message


def test_a_helix_beside_its_axis():
    model, _, _ = coil(Helix("Z", 5, 3), at=(1, 0))
    assert "can't touch or cross it" in problem(model).message
    # Less than a turn has nothing to run into.
    model, part, _ = coil(Helix("Z", 0.5, 0.5))
    size(part)


def test_a_helix_that_follows_a_variable():
    model, part, sweep = coil(Helix("Z", 5, 2))
    model.set_variable("pitch", 5)
    model.set_variable("count", 2)
    sweep.follow(Helix("Z", "pitch", "count"))
    assert part.face(sweep.end).center == near_place(10, 0, 10)
    model.set_variable("count", 3.5)
    assert part.face(sweep.end).center == near_place(-10, 0, 17.5)
    model.set_variable("count", 0)
    found = problem(model)
    assert found.where.endswith("path/turns")
    assert "more than 0" in found.message


# The file, and names in it


def test_what_check_finds():
    model, _, _, _, _ = pipe((0, 0), (0, 30))

    def said(path: dict[str, Any]) -> str:
        file = json.loads(to_text(model.file))
        file["documents"][0]["steps"][-1]["path"] = path
        return " ".join(str(it) for it in parse(json.dumps(file))[1])

    def along(*on: str) -> dict[str, Any]:
        items = [{"id": f"s{n}", "on": it} for n, it in enumerate(on, 1)]
        return {"kind": "along", "items": items}

    helix = {"kind": "helix", "axis": "Z", "pitch": 3}
    assert said(along("route/l1")) == ""
    assert 'no line or curve "l7"' in said(along("route/l7"))
    assert "in the path twice" in said(along("route/l1", "route/l1"))
    twice = along("route/l1", "route/l1")
    twice["items"][1]["id"] = "s1"
    assert 'have the id "s1"' in said(twice)
    assert "x-axis" in said(along("route/x-axis"))
    assert "either turns or height" in said(helix)
    assert "but not both" in said({**helix, "turns": 2, "height": 3})
    assert "more than 0" in said({**helix, "turns": 0})
    assert "more than 0" in said({**helix, "pitch": -1, "height": 3})


def test_a_new_piece_never_gets_an_old_name():
    model, part, _, route, sweep = pipe((0, 0), (0, 30), (20, 30))
    part.fillet("pipe/end & pipe/l4(s2)", 0.5, name="Rim")
    route.path([(20, 30), (20, 60)])
    sweep.follow(["route/l3", "route/l1"])
    path = sweep.data.path
    assert isinstance(path, ft.AlongPath)
    assert [item.id for item in path.items] == ["s3", "s1"]
    sweep.follow(route)
    assert isinstance(sweep.data.path, ft.AlongPath)
    ids = {item.on: item.id for item in sweep.data.path.items}
    assert ids["route/l1"] == "s1" and len({*ids.values()}) == 3
    assert model.sweeps


def test_names_that_people_gave():
    _, part, outline, _, sweep = pipe((0, 0), (0, 30), (20, 30))
    outline.rename_shape("l1", "Front")
    assert sweep.side("Front", "route/l1") == "pipe/l1(s1)"
    assert part.face("pipe/Front(s1)").name == "pipe/l1(s1)"


def test_a_copy_keeps_the_names():
    model, _, _, _, _ = pipe((0, 0), (0, 30), (20, 30))
    other = model.add_document("Other")
    copy = model.insert_part("pipe", document=other)
    face = next(it for it in copy.faces if it.name.endswith("/pipe/l2(s2)"))
    step = face.name.partition("/")[0]
    copy.fillet(f"{step}/pipe/p1(s2)", 0.5)
    size(copy)


def test_the_route_knows_what_needs_it():
    _, _, _, route, sweep = pipe((0, 0), (0, 30))
    assert route.dependents == [sweep.id]


def test_code_that_makes_no_sense():
    model, part, outline, route, sweep = pipe((0, 0), (0, 30))
    new = model.add_part("New")
    nothing: list[str] = []
    for path, message in (
        (nothing, "at least one"),
        (["route/l1", "route/l1"], "twice"),
        (["pipe/end"], "isn't an edge"),
        (Helix("Z", 3), "either turns or height"),
        (Helix("Z", 3, 2, height=5), "not both"),
        (Helix("Z", 0, 2), "more than 0"),
        (Helix("Z", 2, 0), "more than 0"),
    ):
        with pytest.raises(ValueError, match=message):
            new.sweep(outline, path)
    with pytest.raises(ValueError, match="nothing to cut"):
        new.sweep(outline, route, cut=True)
    with pytest.raises(ValueError, match="isn't in the path"):
        sweep.side("l1", "route/l9")
    with pytest.raises(ValueError, match="no corners"):
        new.sweep(outline, Helix("Z", 3, 2), round_corners=True)
    assert len(part.faces) == 6 and new.id


def test_what_a_change_says():
    model, _, _, route, sweep = pipe((0, 0), (0, 30))
    before = model.file.model_copy(deep=True)
    route.path([(0, 30), (20, 30)])
    sweep.follow(route)
    sweep.round_corners = True
    said = [str(it) for it in compare(before, model.file)]
    assert any("route/l1, route/l2, with rounded turns" in it for it in said)
    sweep.follow(Helix("Y", 3, height=9, left_handed=True))
    said = [str(it) for it in compare(before, model.file)]
    helix = "a left-handed helix around Y, with a pitch of 3 mm and a height of 9 mm"
    assert any(helix in it for it in said)


def test_two_sides_that_do_not_fit():
    """One side takes a piece out of the path, and the other builds on its face."""
    base, *_ = pipe((0, 0), (0, 30), (20, 30))
    ours = parse(to_text(base.file))[0]
    theirs = parse(to_text(base.file))[0]
    [sweep] = [it for it in ours.documents[0].steps if isinstance(it, ft.Sweep)]
    assert isinstance(sweep.path, ft.AlongPath)
    del sweep.path.items[1]
    note = ft.Fillet(
        id="rim",
        name="Rim",
        kind="fillet",
        part="pipe",
        groups=[ft.FilletGroup(edges=["pipe/l1(s2) & pipe/l2(s2)"], radius=0.5)],
    )
    theirs.documents[0].steps.append(note)
    combined, conflicts = merge(base.file, ours, theirs)
    assert combined is None and len(conflicts) == 1


def test_a_step_file(tmp_path: Path):
    _, part, _ = coil(Helix("Z", 5, 2), across=3, inner=2)
    path = part._model.export(tmp_path / "coil.step")
    read = import_step(path)
    assert read.is_valid
    assert volume(read) == near(size(part), 1e-5)


def corners(part: Part) -> Sequence[Vector]:
    return [Vector(*corner.at) for corner in part.corners]


def test_the_outline_does_not_twist_along_a_flat_path():
    points = [
        PathPoint(0, 0, "free", ahead=(0, 30)),
        PathPoint(40, 50, "free", behind=(-10, -30)),
    ]
    _, part, _, _, _ = pipe(*points)
    size(part)
    # A flat path leaves the sides at the front and back flat, 4 mm apart.
    assert {round(it.Y, 5) for it in corners(part)} == {-2.0, 2.0}


def test_a_replaced_helix():
    helix = Helix("Z", 5, 2)
    _, part, sweep = coil(helix)
    sweep.follow(replace(helix, pitch=10))
    assert part.face(sweep.end).center == near_place(10, 0, 20)


def test_a_line_of_the_path_that_is_split_and_joined_again():
    model, part, _, route, sweep = pipe((0, 0), (0, 30), (40, 30))
    before = size(part)
    done = route.split("l2", at=(20, 30))
    assert not done.broken
    assert not done.reshaped
    assert sweep.path == ("route/l1", "route/l2", "route/l3")
    assert size(part) == near(before)
    assert done.point
    assert not route.close_gap(done.point).reshaped
    assert sweep.path == ("route/l1", "route/l2")
    assert size(part) == near(before)
    # In the middle it would fall apart.
    route.split("l1", at=(0, 15))
    assert not model.problems
    assert size(part) == near(before)


def test_two_turns_between_the_same_two_pieces():
    model, part, _, route, sweep = pipe((0, 0), (0, 20))
    route.arc((0, 20), (0, 0), 10)
    sweep.follow(route)
    sweep.round_corners = True
    assert not model.problems
    assert {"l2(s1-s2)", "l2(s2-s1)"} < names(part)
    path = sweep.path
    assert isinstance(path, tuple)
    one, other = path
    for pair in (one, other), (other, one):
        with pytest.raises(
            ValueError, match=r'"pipe/l2\(s1-s2\)" or "pipe/l2\(s2-s1\)"'
        ):
            sweep.side("l2", pair[0], to=pair[1])


@pytest.mark.parametrize(
    ("ahead", "legs"), [(20, True), (21, False), dormant(20, False), dormant(21, True)]
)
def test_a_handle_that_comes_back_the_way_it_went(ahead: float, legs: bool):
    """Open CASCADE makes nothing of a curve that turns by just 180 degrees."""
    foot = 10 if legs else 0
    model, part, _, route, sweep = pipe(
        PathPoint(0, foot, "free", ahead=(0, 20)),
        PathPoint(50, foot, "free", behind=(0, ahead)),
    )
    if legs:
        route.path([(0, 0), (0, foot)])
        route.path([(50, 0), (50, foot)])
        sweep.follow(route)
    assert not model.problems
    size(part)
    assert part.face(sweep.end).area == near(16)
