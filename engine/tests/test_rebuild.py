"""Steps become solids with named faces, and what can't be built is said."""

from collections.abc import Callable
from math import pi
from pathlib import Path

import pytest

import everydaycad as ecad
from everydaycad.api import Part, Sketch
from everydaycad.format import parse, read, to_text
from everydaycad.format_types import Area, Extrude, FaceExtent, OpenExtent
from everydaycad.rebuild import rebuild

EXAMPLES = Path(__file__).parents[2] / "examples"


def plate() -> tuple[ecad.Model, Part]:
    """60 x 40 x 8, with a corner on the origin."""
    model = ecad.new("Test")
    part = model.add_part("Plate")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(60, 40)
    part.extrude(sketch, 8)
    return model, part


def names(part: Part) -> dict[str, float]:
    return {name: face.area for face in part.faces for name in face.names}


def problems(model: ecad.Model) -> list[str]:
    return [str(problem) for problem in model.problems]


def test_the_two_plates_example():
    file, _ = read(EXAMPLES / "two-plates.ecad.json")
    built = rebuild(file)
    hole = pi * 3**2 * 4
    volumes = {id: part.shape.volume for id, part in built.parts.items()}
    assert built.problems == []
    assert volumes == pytest.approx(
        {"base": 60 * 40 * 4 - hole, "arm": 20 * 70 * 4 - hole}
    )


def test_the_bracket_example_up_to_its_fillet():
    file, _ = read(EXAMPLES / "bracket.ecad.json")
    built = rebuild(file)
    assert [str(problem) for problem in built.problems] == [
        "documents/bracket/steps/round-corners: A fillet can't be built yet."
    ]
    volume = built.parts["plate"].shape.volume
    assert volume == pytest.approx(60 * 40 * 8 - pi * 3**2 * 8)


def test_the_swing_arm_example_says_what_is_missing():
    file, _ = read(EXAMPLES / "swing-arm.ecad.json")
    built = rebuild(file)
    steps = "documents/swing-arm/steps"
    assert [str(problem) for problem in built.problems] == [
        f"{steps}/base-corner: A chamfer can't be built yet.",
        f'{steps}/arm-outline: "a1" can\'t be built yet: arc.',
        f'{steps}/arm: Sketch "arm-outline" has a problem. Fix that first.',
    ]
    assert list(built.parts) == ["base"]


@pytest.mark.parametrize(
    ("plane", "size"),
    [("XY", (2, 3, 5)), ("XZ", (2, 5, 3)), ("YZ", (5, 2, 3))],
)
def test_each_plane(plane: str, size: tuple[float, float, float]):
    part = ecad.new("Test").add_part("Block")
    sketch = part.add_sketch("Outline", on=plane)
    sketch.rectangle(2, 3)
    part.extrude(sketch, 5)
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
    post.extrude(sketch, 10)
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
        'documents/test/steps/lost: "plate/top" is now 2 faces. Pick another.',
        'documents/test/steps/typo: There is no face "plate/topp" at this point. '
        "There is plate/bottom, plate/l1, plate/l2, plate/l3, plate/l4, plate/top.",
        'documents/test/steps/sketch: There is no face "outline/top" at this point. '
        "There is groove/bottom, groove/l2, groove/l4, plate/bottom, plate/l1, "
        "plate/l2, plate/l3, plate/l4, plate/top.",
    ]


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
    step.areas = [Area(around=around) for around in areas]
    assert part.volume == pytest.approx(volume)


def test_lines_drawn_in_any_direction_make_an_outline():
    model, part = plate()
    lines = model.sketches["outline"].step.shapes
    for line in lines[1:3]:
        assert line.kind == "line"
        line.start, line.end = line.end, line.start
    step = model.steps["plate"]
    assert isinstance(step, Extrude)
    step.areas = [Area(around=["l1", "-l2", "-l3", "l4"])]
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
    step.reverse = True
    assert "cut misses the part" in problems(model)[0]


def test_a_part_can_be_in_pieces_until_something_joins_them():
    _, part = plate()
    far = part.add_sketch("Far outline")
    far.rectangle(10, 40, at=(70, 0))
    part.extrude(far, 8)
    assert part.volume == pytest.approx(70 * 40 * 8)
    bridge = part.add_sketch("Bridge outline")
    bridge.rectangle(10, 40, at=(60, 0))
    part.extrude(bridge, 8)
    assert part.volume == pytest.approx(80 * 40 * 8)
    assert len(part.faces) == 6


def crossing(sketch: Sketch) -> None:
    sketch.circle(10, at=(0, 20))


def loose(sketch: Sketch) -> None:
    sketch.step.shapes.pop()
    sketch.step.constraints.pop()


def branching(sketch: Sketch) -> None:
    sketch._line("p1", "p3")


def flat(sketch: Sketch) -> None:
    sketch.set_dimension("d1", 0)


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
    step = model.steps["plate"]
    assert isinstance(step, Extrude)
    step.extent = OpenExtent(kind="all")
    assert "only works for a cut" in problems(model)[0]
    step.extent = OpenExtent(kind="next")
    assert "can't be built yet" in problems(model)[0]
    step.extent = FaceExtent(kind="face", face="outline/top")
    assert "can't be built yet" in problems(model)[0]


def test_a_broken_step_leaves_the_rest_standing():
    model, part = plate()
    sketch = part.add_sketch("Hole outline", on="plate/top")
    sketch.circle(6, at=(30, 20))
    part.cut(sketch)
    model.set_variable("depth", 5)
    step = model.steps["plate"]
    assert isinstance(step, Extrude)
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
    block.extrude(sketch, 2)
    model.file.documents += other.file.documents
    assert model.problems == []
    assert model.parts["block"].volume == pytest.approx(pi * 50)
    with pytest.raises(ValueError, match="Say which document: test, other"):
        model.add_part("Third")
    assert model.add_part("Third", document="other").id == "third"
