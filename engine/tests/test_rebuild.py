"""Steps become solids with named faces, and what can't be built is said."""

import time
from collections.abc import Callable
from math import hypot, pi
from pathlib import Path

import pytest
from dormant import dormant

import everydaycad as ecad
from everydaycad.api import Part, Sketch
from everydaycad.format import parse, read, to_text
from everydaycad.format_types import (
    Area,
    Dimension,
    DistanceExtent,
    FaceExtent,
    OpenExtent,
    Revolute,
)
from everydaycad.measure import volume
from everydaycad.rebuild import rebuild

EXAMPLES = Path(__file__).parents[2] / "examples"


def plate() -> tuple[ecad.Model, Part]:
    """60 x 40 x 8, with a corner on the origin."""
    model = ecad.new("Test")
    part = model.add_part("Plate")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(60, 40)
    part.extrude(sketch, 8, name="Plate")
    return model, part


def names(part: Part) -> dict[str, float]:
    return {name: face.area for face in part.faces for name in face.names}


def problems(model: ecad.Model) -> list[str]:
    return [f"{problem.where}: {problem.message}" for problem in model.problems]


def test_the_two_plates_example():
    file, _ = read(EXAMPLES / "two-plates.ecad.json")
    built = rebuild(file)
    hole = pi * 3**2 * 4
    volumes = {id: part.shape.volume for id, part in built.parts.items()}
    assert built.problems == []
    assert volumes == pytest.approx(
        {"base": 60 * 40 * 4 - hole, "arm": 20 * 70 * 4 - hole}
    )


def test_the_bracket_example():
    file, _ = read(EXAMPLES / "bracket.ecad.json")
    built = rebuild(file)
    assert built.problems == []
    # A round corner takes a square away, and gives a quarter of a circle back.
    corners = (1 - pi / 4) * (2 * 5**2 + 2 * 10**2) * 8
    volume = built.parts["plate"].shape.volume
    assert volume == pytest.approx(60 * 40 * 8 - pi * 3**2 * 8 - corners)


def test_the_swing_arm_example():
    file, _ = read(EXAMPLES / "swing-arm.ecad.json")
    built = rebuild(file)
    assert built.problems == []
    # Half a circle, a straight part, and the curve. That has its handles straight out,
    # so it covers 3/5 of a box as deep as they are long.
    outline = pi * 6**2 / 2 + 12 * 50 + 12 * 8 * 3 / 5
    assert volume(built.parts["arm"].shape) == pytest.approx(outline * 4)


@pytest.mark.parametrize(
    ("plane", "size"),
    [("XY", (2, 3, 5)), ("XZ", (2, 5, 3)), ("YZ", (5, 2, 3))],
)
def test_each_plane(plane: str, size: tuple[float, float, float]):
    part = ecad.new("Test").add_part("Block")
    sketch = part.add_sketch("Outline", on=plane)
    sketch.rectangle(2, 3)
    part.extrude(sketch, 5, name="Block")
    facing = {"XY": (0, 0, 1), "XZ": (0, -1, 0), "YZ": (1, 0, 0)}[plane]
    [top] = [face for face in part.faces if face.names == ["block/top"]]
    assert part.size == size
    assert top.normal == facing


@pytest.mark.parametrize(
    ("side", "low", "high"),
    [
        # x goes along world Z crossed with the way the face looks, then y goes up.
        ("top", (1, 2, 8), (4, 6, 18)),
        ("bottom", (1, -6, -10), (4, -2, 0)),
        ("l1", (1, -10, 2), (4, 0, 6)),
        ("l2", (60, 1, 2), (70, 4, 6)),
        ("l3", (-4, 40, 2), (-1, 50, 6)),
        ("l4", (-10, -4, 2), (0, -1, 6)),
    ],
)
def test_a_sketch_on_each_face_of_a_plate(
    side: str, low: tuple[float, ...], high: tuple[float, ...]
):
    model, _ = plate()
    post = model.add_part("Post")
    sketch = post.add_sketch("Post outline", on=f"plate/{side}")
    sketch.rectangle(3, 4, at=(1, 2))
    post.extrude(sketch, 10, name="Post")
    box = post.solid.bounding_box()
    assert tuple(box.min) == pytest.approx(low, abs=1e-6)
    assert tuple(box.max) == pytest.approx(high, abs=1e-6)


def test_names_last_through_a_cut_and_a_join():
    _, part = plate()
    pocket = part.add_sketch("Pocket outline", on="plate/top")
    pocket.rectangle(10, 10, at=(5, 5))
    part.cut(pocket, 3, name="Pocket")
    tab = part.add_sketch("Tab outline")
    tab.rectangle(20, 40, at=(60, 0))
    part.extrude(tab, 8, name="Tab")

    found = names(part)
    assert part.volume == pytest.approx(80 * 40 * 8 - 10 * 10 * 3)
    assert found["pocket/bottom"] == pytest.approx(100)
    assert found["plate/top"] == pytest.approx(80 * 40 - 100)
    assert found["tab/top"] == found["plate/top"]  # they lie flush, so became one
    assert "plate/l2" not in found  # inside the solid now
    assert "pocket/top" not in found


def test_a_name_that_no_longer_fits_one_face_is_refused():
    model, part = plate()
    groove = part.add_sketch("Groove outline", on="plate/top")
    groove.rectangle(10, 40, at=(25, 0))
    part.cut(groove, 3, name="Groove")
    part.add_sketch("Lost", on="plate/top")
    part.add_sketch("Typo", on="plate/topp")
    part.add_sketch("Sketch", on="outline/top")
    assert problems(model) == [
        'documents/test/steps/lost/on: "plate/top" is now 2 faces: '
        "plate/top[near plate/l2], plate/top[near plate/l4]. Pick one.",
        'documents/test/steps/typo/on: There is no face "plate/topp" at this point. '
        'Did you mean "plate/top"? There is: plate/bottom, plate/l1, plate/l2, '
        "plate/l3, plate/l4, plate/top.",
        'documents/test/steps/sketch/on: There is no face "outline/top" at this point. '
        "There is: groove/bottom, groove/l2, groove/l4, plate/bottom, plate/l1, "
        "plate/l2, plate/l3, plate/l4, plate/top.",
    ]


def choices(model: ecad.Model) -> dict[str, list[str]]:
    """What there is to pick from, for each name that is lost."""
    return {
        p.where.removeprefix("documents/test/steps/"): [it.name for it in p.choices]
        for p in model.problems
    }


def test_a_lost_face_comes_with_what_there_is_to_pick_from():
    model, part = plate()
    peg = part.add_sketch("Peg outline", on="plate/top")
    peg.circle(4, at=(5, 5))
    part.extrude(peg, 5, name="Peg")
    groove = part.add_sketch("Groove outline", on="plate/top")
    groove.rectangle(10, 40, at=(25, 0))
    part.cut(groove, 3, name="Groove")
    lost = part.add_sketch("Lost", on="plate/top")
    lost.circle(4, at=(50, 5))
    part.extrude(lost, 5, name="Post")
    [found, follows] = model.problems
    assert found.where == "documents/test/steps/lost/on"
    assert follows.message == 'Sketch "lost" has a problem. Fix that first.'
    names = [choice.name for choice in found.choices]
    # The pieces of the face it was on come first.
    assert set(names[:2]) == {"plate/top[near plate/l2]", "plate/top[near plate/l4]"}
    assert "groove/bottom" in names
    assert "peg/o1" not in names  # It is round, so it can't hold a sketch.
    assert {(choice.kind, choice.part) for choice in found.choices} == {
        ("face", "plate")
    }
    for name in names:  # Each of them does what it says.
        lost.put_on(name)
        assert not any(p.where.endswith("/lost/on") for p in model.problems)
    lost.put_on("plate/top[near plate/l2]")
    assert model.problems == []
    with pytest.raises(ValueError):
        lost.put_on("nowhere")
    assert lost.on == "plate/top[near plate/l2]"


def disc(diameter: float, height: float, at: tuple[float, float]) -> Part:
    part = ecad.new("Test").add_part("Disc")
    sketch = part.add_sketch("Outline")
    sketch.circle(diameter, at=at)
    part.extrude(sketch, height, name="Disc")
    return part


def test_pieces_that_nothing_tells_apart_are_not_offered():
    part = disc(40, 8, (0, 0))
    groove = part.add_sketch("Groove outline", on="XZ")
    groove.circle(6, at=(0, 8))
    part.cut(groove, name="Groove")
    part.add_sketch("Lost", on="disc/top")
    [problem] = part._model.problems
    assert problem.message == (
        '"disc/top" is now 2 faces, and nothing tells them apart. Use another face.'
    )
    assert [choice.name for choice in problem.choices] == ["disc/bottom"]


def test_joining_flush_faces_never_breaks_a_solid():
    # The hole touches the plane of the disc's seam, and the volume came out negative.
    part = disc(12, 5, (0, 0))
    slot = part.add_sketch("Slot outline", on="YZ")
    slot.circle(4, at=(2, 4.5))
    part.cut(slot, name="Slot")
    assert part.volume == pytest.approx(473.83, abs=0.01)
    assert part.solid.is_valid
    assert part.face("disc/bottom").area == pytest.approx(36 * pi)


def test_a_solid_that_open_cascade_breaks_is_a_problem():
    # This lost the volume of the rod instead of adding it, with no error.
    part = disc(8, 4, (6, 5))
    rod = part.add_sketch("Rod outline", on="YZ")
    rod.circle(3, at=(5, 5.5))
    part.extrude(rod, 8, name="Rod")
    assert "makes a broken solid here" in problems(part._model)[0]


def test_a_named_side_is_picked_by_its_id():
    model, part = plate()
    model.sketches["outline"].data.shapes[0].name = "felt seat"
    lost = part.add_sketch("Lost", on="plate/gone")
    assert "plate/l1" in choices(model)["lost/on"]
    lost.put_on("plate/felt seat")
    assert lost.on == "plate/l1"
    assert model.problems == []


def test_only_faces_from_before_the_step_can_be_picked():
    model, part = plate()
    part.add_sketch("Lost", on="plate/round")
    more = part.add_sketch("More outline", on="plate/l2")
    more.rectangle(10, 5)
    part.extrude(more, 5, name="More")
    [names] = choices(model).values()
    assert len(names) == 6
    assert all(name.startswith("plate/") for name in names)


def test_a_face_of_a_step_that_is_gone_or_comes_later_can_be_picked_again():
    model, part = plate()
    part.add_sketch("Gone", on="wing/top")
    part.add_sketch("Early", on="late/top")
    late = part.add_sketch("Late outline", on="plate/top")
    late.circle(5, at=(9, 9))
    part.extrude(late, 5, name="Late")
    found = choices(model)
    assert set(found) == {"gone/on", "early/on"}
    assert all(len(names) == 6 for names in found.values())


def test_a_round_face_can_be_swapped_for_a_flat_one():
    model = ecad.new("Test")
    part = model.add_part("Disc")
    sketch = part.add_sketch("Outline")
    sketch.circle(40)
    part.extrude(sketch, 8, name="Disc")
    part.add_sketch("Label", on="disc/o1")
    assert choices(model) == {"label/on": ["disc/bottom", "disc/top"]}


def test_a_face_that_waits_for_another_step_is_not_picked_again():
    model, part = plate()
    boss = part.add_sketch("Boss outline", on="plate/top")
    boss.circle(20, at=(30, 20))
    push = part.extrude(boss, 5, name="Boss")
    hole = part.add_sketch("Hole outline", on=push.top)
    hole.circle(5, at=(30, 20))
    push.data.extent = OpenExtent(kind="next")
    [boss_problem, hole_problem] = problems(model)
    assert "boss: Some of this misses everything" in boss_problem
    assert hole_problem.endswith('outline: Step "boss" has a problem. Fix that first.')
    assert choices(model)["hole-outline"] == []


def test_an_outline_inside_another_is_a_hole_and_inside_that_solid_again():
    part = ecad.new("Test").add_part("Rings")
    sketch = part.add_sketch("Outline")
    for diameter in (10, 40, 30, 20):  # in any order
        sketch.circle(diameter)
    part.extrude(sketch, 1)
    assert part.volume == pytest.approx(pi * (20**2 - 15**2 + 10**2 - 5**2))


@pytest.mark.parametrize(
    ("areas", "volume"),
    [
        ([["o1"]], pi * 25),
        ([["l1", "l2", "l3", "l4"]], 400 - pi * 25),
        ([["l1", "l2", "l3", "l4"], ["o1"]], 400),
    ],
)
def test_picking_areas(areas: list[list[str]], volume: float):
    part = ecad.new("Test").add_part("Block")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(20, 20)
    sketch.circle(10, at=(10, 10))
    step = part.extrude(sketch, 1)
    step.data.areas = [Area(around=around) for around in areas]
    assert part.volume == pytest.approx(volume)


def test_lines_drawn_in_any_direction_make_an_outline():
    model, part = plate()
    lines = model.sketches["outline"].data.shapes
    for line in lines[1:3]:
        assert line.kind == "line"
        line.start, line.end = line.end, line.start
    model.extrudes["plate"].data.areas = [Area(around=["l1", "-l2", "-l3", "l4"])]
    assert part.volume == pytest.approx(60 * 40 * 8)
    assert names(part)["plate/l2"] == pytest.approx(40 * 8)


def test_points_held_together_close_an_outline():
    model, _ = plate()
    text = to_text(model.file)
    text = text.replace('"start": "p2"', '"start": "p5"').replace(
        '{ "id": "p3"', '{ "id": "p5", "at": [50, 1] },\n            { "id": "p3"'
    )
    text = text.replace(
        '{ "id": "c2"',
        '{ "id": "c9", "kind": "coincident", "items": ["p2", "p5"] },\n{ "id": "c2"',
    )
    built = rebuild(parse(text)[0])
    assert built.problems == []
    assert built.parts["plate"].shape.volume == pytest.approx(60 * 40 * 8)


def test_a_cut_by_distance_from_a_plane_and_the_other_way():
    model, part = plate()
    sketch = part.add_sketch("Slot outline")
    sketch.rectangle(10, 10, at=(5, 5))
    step = part.cut(sketch, 2, name="Slot")
    assert part.volume == pytest.approx(60 * 40 * 8 - 200)
    assert names(part)["slot/top"] == pytest.approx(100)
    step.data.reverse = True
    assert "cut misses the part" in problems(model)[0]


@pytest.mark.parametrize("reverse", [False, True])
def test_an_extrude_that_goes_both_ways(reverse: bool):
    model = ecad.new("Test")
    model.set_variable("rail", 6)
    part = model.add_part("Rail")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(60, 10)
    step = part.extrude(
        sketch, "rail / 2", back="rail / 6", reverse=reverse, name="Rail"
    )
    low, high = (-3, 1) if reverse else (-1, 3)
    assert part.face(step.top).center == pytest.approx((30, 5, high))
    assert part.face(step.top).normal == (0, 0, 1)
    assert part.face(step.bottom).center == pytest.approx((30, 5, low))
    assert part.edge("rail/p1").length == pytest.approx(4)
    model.set_variable("rail", 12)
    assert part.size == (60, 10, 8)
    model.file.variables[0].value = -1
    assert "has to be more than 0" in problems(model)[0]


def test_going_back_nowhere_is_a_problem():
    model, _ = plate()
    model.extrudes["plate"].data.extent = DistanceExtent(
        kind="distance", distance=8, back=0
    )
    assert "other way has to be more than 0. Leave it out" in problems(model)[0]


def test_a_cut_that_goes_both_ways():
    _, part = plate()
    middle = part.add_sketch("Slot outline", on="XZ")
    middle.rectangle(10, 4, at=(5, 2))
    slot = part.cut(middle, 1, back=15, name="Slot")  # XZ faces away from the plate
    assert part.volume == pytest.approx(60 * 40 * 8 - 10 * 4 * 15)
    assert part.face(slot.bottom).center == pytest.approx((10, 15, 4))
    with pytest.raises(ValueError, match="Give the distance as well"):
        part.cut(middle, back=5)


def test_an_add_has_to_touch_and_to_add_something():
    model, part = plate()
    inner = part.add_sketch("Inner outline")
    inner.rectangle(10, 10, at=(5, 5))
    step = part.extrude(inner, 3)
    assert "adds nothing" in problems(model)[0]
    step.remove()
    far = part.add_sketch("Far outline")
    far.rectangle(10, 40, at=(70, 0))
    far.rectangle(5, 40, at=(60, 0))  # this one touches
    part.extrude(far, 8)
    assert "doesn't touch the part" in problems(model)[0]


@pytest.mark.parametrize(
    ("operation", "low", "high", "said"),
    [
        ("add", -1, 0.5, None),
        ("add", 0, 0.002, None),
        ("add", -1, 0, "adds nothing"),
        ("add", -2, -1, "adds nothing"),
        ("cut", -0.5, 1, None),
        ("cut", -0.002, 1, None),
        ("cut", 0, 1, "misses the part"),
        ("cut", 1, 2, "misses the part"),
    ],
)
@pytest.mark.parametrize("round", [False, True])
@pytest.mark.parametrize("size", [5, dormant(1000), 20_000])
def test_a_tiny_change_counts_whatever_the_size_of_the_part(
    size: float, round: bool, operation: str, low: float, high: float, said: str | None
):
    """A block of 1 x 1 mm, with its ends this far above the top of the part."""
    model = ecad.new("Test")
    part = model.add_part("Big")
    outline = part.add_sketch("Outline")
    if round:
        outline.circle(size)
    else:
        outline.rectangle(size, size, at=(-size / 2, -size / 2))
    part.extrude(outline, size)
    block = part.add_sketch("Block", on="XZ")
    block.rectangle(1, high - low, at=(0, size + low))
    if operation == "add":
        part.extrude(block, 1, reverse=True)
    else:
        part.cut(block, 1, reverse=True)
    found = problems(model)
    assert len(found) == (1 if said else 0)
    assert said is None or said in found[0]


@pytest.mark.parametrize("reverse", [False, True])
def test_a_cut_through_all_from_a_plane_goes_both_ways(reverse: bool):
    model = ecad.new("Test")
    part = model.add_part("Shaft")
    outline = part.add_sketch("Outline", on="XZ")
    outline.circle(20)
    part.extrude(outline, 100)
    slot = part.add_sketch("Slot outline")
    slot.rectangle(30, 10, at=(-15, -50))
    part.cut(slot, reverse=reverse)
    assert model.problems == []
    assert part.volume == pytest.approx(pi * 100 * 90)


def test_a_cut_through_all_from_a_face_goes_one_way():
    _, part = plate()
    pocket = part.add_sketch("Pocket outline", on="plate/top")
    pocket.rectangle(20, 20, at=(5, 5))
    floor = part.cut(pocket, 5, name="Pocket")
    post = part.add_sketch("Post outline", on="plate/top")
    post.rectangle(5, 5, at=(40, 20))
    part.extrude(post, 10, name="Plate add")
    hole = part.add_sketch("Hole outline", on=floor.bottom)
    hole.rectangle(2, 2, at=(8, 8))
    part.cut(hole, name="Plate cut")
    assert part.volume == pytest.approx(60 * 40 * 8 - 2000 + 250 - 4 * 3)


def test_a_flush_face_that_was_cut_away_loses_its_name():
    model, part = plate()
    wing = part.add_sketch("Wing outline")
    wing.rectangle(20, 40, at=(60, 0))
    top = part.extrude(wing, 8, name="Wing").top
    assert names(part)["wing/top"] == names(part)["plate/top"]
    slice = part.add_sketch("Slice outline")
    slice.rectangle(20, 40, at=(60, 0))
    part.cut(slice, name="Plate cut")
    part.add_sketch("Lost", on=top)
    assert "wing/top" not in names(part)
    assert part.size == (60, 40, 8)
    assert len(part.faces) == 6
    assert 'no face "wing/top"' in problems(model)[0]


def test_a_sketch_on_flush_faces_that_overlap():
    model, part = plate()
    wing = part.add_sketch("Wing outline")
    wing.rectangle(40, 40, at=(40, 0))
    push = part.extrude(wing, 8, name="Wing")
    for name in ("plate/top", push.top):
        part.add_sketch("On top", on=name)
    assert model.problems == []
    assert names(part)["wing/top"] == pytest.approx(80 * 40)


def test_parts_with_the_same_name_keep_their_own_faces():
    model = ecad.new("Legs")
    for index, height in enumerate((10, 30)):
        leg = model.add_part("Leg")
        sketch = leg.add_sketch("Leg")
        shape = sketch.rectangle(10, 10, at=(50 * index, 0))
        push = leg.extrude(sketch, height)
        peg = leg.add_sketch("Peg", on=push.top)
        peg.circle(4, at=(50 * index + 5, 5))
        leg.extrude(peg, 5)
        assert leg.size == (10, 10, height + 5)
        [side] = [f for f in leg.faces if push.side(shape.right_line) in f.names]
        assert side.normal == (1, 0, 0)
        with pytest.raises(ValueError, match='conic "l99"'):
            push.side("l99")


def test_joint_sizes_are_worked_out():
    model, part = plate()
    arm = model.add_part("Arm")
    model.set_variable("low", 10)
    joint = model.add_revolute(
        "Pin", part, arm, at=(0, 0, 0), direction=(0, 0, 1), limits=("low", "5 deg")
    )
    assert problems(model) == [
        "documents/test/joints/pin/limits: min is more than max. Swap them."
    ]
    assert isinstance(joint.data, Revolute)
    joint.data.at = ("1 +", "5 deg", 0)
    assert joint.data.limits
    joint.data.limits.min = "5 mm"
    assert problems(model) == [
        "documents/test/joints/pin/at/item 1: The formula stops too early.",
        "documents/test/joints/pin/at/item 2: "
        "This needs a length, but the result is an angle.",
        "documents/test/joints/pin/limits/min: "
        "This needs an angle, but the result is a length.",
    ]
    assert part.volume == 60 * 40 * 8  # a joint doesn't shape it


def test_a_formula_that_makes_no_number_is_a_problem_and_not_a_crash():
    model, _ = plate()
    model.set_variable("a", 1)
    model.file.variables[0].value = "sin(1e400)"
    assert "doesn't work out to a number" in problems(model)[0]


def test_a_hundred_holes_build_quickly():
    model, part = plate()
    sketch = part.add_sketch("Holes", on="plate/top")
    for index in range(100):
        sketch.circle(2, at=(3 + 5 * (index % 10), 3 + 3.5 * (index // 10)))
    part.cut(sketch, name="Plate cut")
    start = time.process_time()  # so that what else the computer does isn't counted
    assert model.problems == []
    assert time.process_time() - start < 3  # 0.3 s here, and it once took 9
    assert part.volume == pytest.approx(60 * 40 * 8 - 100 * pi * 8)


def crossing(sketch: Sketch) -> None:
    sketch.circle(10, at=(0, 20))


def loose(sketch: Sketch) -> None:
    sketch.data.shapes.pop()
    sketch.data.constraints[:] = [
        rule for rule in sketch.data.constraints if "l4" not in rule.items
    ]


def branching(sketch: Sketch) -> None:
    sketch._line("p1", "p3")


def flat(sketch: Sketch) -> None:
    sketch.data.dimensions[0].value = 0  # the API refuses it, but a file can say it


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (crossing, "l4 and o1 touch or cross"),
        (loose, "is a loose end"),
        (branching, "3 lines meet at p1"),
        (flat, "d1 has to be more than 0"),
    ],
)
def test_says_why_a_sketch_makes_no_solid(
    change: Callable[[Sketch], None], message: str
):
    model, _ = plate()
    change(model.sketches["outline"])
    assert message in "\n".join(problems(model))


def test_says_what_an_extrude_cannot_do():
    model, _ = plate()
    step = model.extrudes["plate"].data
    step.extent = OpenExtent(kind="all")
    assert "only works for a cut" in problems(model)[0]
    step.extent = OpenExtent(kind="next")
    assert "no other part yet" in problems(model)[0]
    step.extent = FaceExtent(kind="face", face="outline/top")
    assert 'There is no face "outline/top"' in problems(model)[0]


def test_a_broken_step_leaves_the_rest_standing():
    model, part = plate()
    sketch = part.add_sketch("Hole outline", on="plate/top")
    sketch.circle(6, at=(30, 20))
    part.cut(sketch, name="Plate cut")
    model.set_variable("depth", 5)
    sketch.set_dimension("d3", "depth")
    model.file.variables.clear()
    built = model.rebuild()
    assert [problem.where.split("/")[3] for problem in built.problems] == [
        "hole-outline",
        "plate-cut",
    ]
    assert built.parts["plate"].shape.volume == pytest.approx(60 * 40 * 8)


def test_a_bad_variable_is_reported_even_if_nothing_uses_it():
    model, _ = plate()
    model.set_variable("a", 1)
    model.file.variables[0].value = "2 mm + 1 deg"
    assert problems(model) == ["variables/a: You can't add a length and an angle."]


def test_parts_in_two_documents():
    model, _ = plate()
    other = ecad.new("Other")
    block = other.add_part("Block")
    sketch = block.add_sketch("Block outline")
    sketch.circle(10)
    block.extrude(sketch, 2, name="Block")
    model.file.documents += other.file.documents
    assert model.problems == []
    assert model.parts["block"].volume == pytest.approx(pi * 50)
    with pytest.raises(ValueError, match=r"Say which document.*test, other"):
        model.add_part("Third")
    assert model.add_part("Third", document="other").id == "third"


def test_a_sketch_on_a_face_comes_with_its_outline():
    model, part = plate()
    hole = part.add_sketch("Hole outline", on="plate/top")
    hole.circle(6, at=(30, 20))
    part.cut(hole, name="Hole")
    part.add_sketch("On top", on="plate/top")
    part.add_sketch("Behind", on="plate/l3")
    part.add_sketch("In the hole", on="hole/o1")
    places = model.rebuild().places

    def ends(id: str) -> set[tuple[float, float]]:
        edges = places[id].outline
        return {spot for edge in edges if not edge.center for spot in edge.points}

    top = places["on-top"]
    assert tuple(top.plane.origin) == pytest.approx((0, 0, 8))
    assert ends("on-top") == {(0, 0), (60, 0), (60, 40), (0, 40)}
    [ring] = [edge for edge in top.outline if edge.center]
    assert ring.center == (30, 20)
    assert all(hypot(x - 30, y - 20) == pytest.approx(3) for x, y in ring.points)
    # From when its turn came, so without the hole that it makes.
    assert len(places["hole-outline"].outline) == 4
    # Seen from behind, x goes the other way.
    assert ends("behind") == {(0, 0), (-60, 0), (-60, 8), (0, 8)}
    assert places["outline"].outline == []
    assert "in-the-hole" not in places
    assert problems(model) == [
        'documents/test/steps/in-the-hole/on: "hole/o1" isn\'t flat, '
        "so it can't hold a sketch."
    ]


def test_a_sketch_that_cannot_be_solved_still_has_a_place():
    file, _ = read(EXAMPLES / "swing-arm.ecad.json")
    steps = file.documents[0].steps
    arm = next(step for step in steps if step.id == "arm-outline")
    assert arm.kind == "sketch"
    for id, size in (("d98", 5), ("d99", 7)):
        arm.dimensions.append(Dimension(id=id, kind="radius", items=["a1"], value=size))
    built = rebuild(file)
    assert "arm-outline" not in built.sketches
    assert built.places["arm-outline"].plane is not None
