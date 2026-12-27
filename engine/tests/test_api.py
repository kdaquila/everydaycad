"""Editing, saving copies, and measuring through the Python API."""

import hashlib
import math
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from itertools import pairwise
from pathlib import Path
from typing import cast

import pytest

import everydaycad as ecad
from everydaycad import format
from everydaycad import format_types as ft
from everydaycad.api import Sketch
from everydaycad.format import FormatError, to_text
from everydaycad.format_types import Curve, Line, Revolute


def plate(length: float = 60) -> ecad.Model:
    model = ecad.new("Test")
    model.set_variable("length", length)
    part = model.add_part("Plate")
    sketch = part.add_sketch("Outline")
    sketch.rectangle("length", 40)
    part.extrude(sketch, 8)
    return model


def ids(model: ecad.Model) -> list[str]:
    return [*model.parts, *model.steps, *model.sketches["outline"].dimensions]


def saved(tmp_path: Path, name: str = "plate.ecad.json") -> Path:
    return plate().save(tmp_path / name)


def test_a_copy_gets_the_next_number_and_the_original_is_untouched(tmp_path: Path):
    original = saved(tmp_path)
    before = original.read_bytes()
    model = ecad.open(original)
    model.set_variable("length", 90)
    copy = model.save()

    assert original.read_bytes() == before
    assert copy == tmp_path / "plate-2.ecad.json"
    again = ecad.open(copy)
    assert again.file.based_on is not None
    assert again.file.based_on.file == "plate.ecad.json"
    assert again.file.based_on.sha256 == hashlib.sha256(before).hexdigest()
    assert ids(again) == ids(ecad.open(original))
    assert again.parts["plate"].size == (90, 40, 8)


def test_numbers_already_taken_are_skipped(tmp_path: Path):
    original = saved(tmp_path)
    saved(tmp_path, "plate-2.ecad.json")
    assert ecad.open(original).save().name == "plate-3.ecad.json"
    assert ecad.open(tmp_path / "plate-2.ecad.json").save().name == "plate-4.ecad.json"
    saved(tmp_path, "plate-9.ecad.json")
    assert ecad.open(original).save().name == "plate-10.ecad.json"


def test_saving_twice_makes_two_files_each_based_on_the_last(tmp_path: Path):
    model = ecad.open(saved(tmp_path))
    model.save()
    model.set_variable("length", 70)
    model.save()
    third = ecad.open(tmp_path / "plate-3.ecad.json")
    assert third.file.based_on is not None
    assert third.file.based_on.file == "plate-2.ecad.json"


def test_agents_saving_at_once_get_a_file_each(tmp_path: Path):
    original = saved(tmp_path)
    models = [ecad.open(original) for _ in range(8)]
    with ThreadPoolExecutor(8) as pool:
        paths = list(pool.map(ecad.Model.save, models))
    assert len(set(paths)) == 8


def test_replacing_a_file_has_to_be_asked_for_by_name(tmp_path: Path):
    original = saved(tmp_path)
    before = original.read_bytes()
    model = ecad.open(original)
    model.set_variable("length", 90)
    with pytest.raises(FileExistsError, match="overwrite=True"):
        model.save(original)
    with pytest.raises(ValueError, match="Give the path"):
        model.save(overwrite=True)
    assert original.read_bytes() == before

    assert model.save(original, overwrite=True) == original
    assert ecad.open(original).variables == {"length": 90}
    assert ecad.open(original).file.based_on is None  # it isn't a copy


def test_a_file_changed_by_someone_else_is_not_replaced(tmp_path: Path):
    original = saved(tmp_path)
    model = ecad.open(original)
    theirs = ecad.open(original)
    theirs.set_variable("length", 75)
    theirs.save(original, overwrite=True)
    with pytest.raises(ValueError, match="changed by something else"):
        model.save(original, overwrite=True)
    assert ecad.open(original).variables == {"length": 75}


def test_a_failed_save_leaves_nothing_behind(tmp_path: Path):
    model = plate()
    with pytest.raises(ValueError, match="say where"):
        model.save()
    with pytest.raises(ValueError, match=r"\.ecad\.json"):
        model.save(tmp_path / "plate.json")
    step = model.steps["plate"]
    step.data.name = ""
    with pytest.raises(FormatError):
        model.save(tmp_path / "plate.ecad.json")
    assert list(tmp_path.iterdir()) == []


def test_changing_the_data_directly_changes_the_part():
    model = plate()
    part = model.parts["plate"]
    assert part.volume == 60 * 40 * 8
    extent = model.extrudes["plate"].data.extent
    assert extent.kind == "distance"
    extent.distance = 10
    model.sketches["outline"].set_dimension("d2", "length / 3")
    assert part.size == (60, 20, 10)


def test_bad_values_are_refused_before_anything_changes():
    model = plate()
    before = to_text(model.file)
    sketch = model.sketches["outline"]
    part = model.parts["plate"]
    changes: list[Callable[[], object]] = [
        lambda: model.set_variable("length", "lenght + 1"),
        lambda: model.set_variable("mm", 1),
        lambda: model.set_variable("length", "length * 2"),
        lambda: sketch.set_dimension("d1", "3 deg"),
        lambda: sketch.set_dimension("d9", 3),
        lambda: sketch.rectangle(5, "wide"),
        lambda: sketch.circle(5, at=("wide", 0)),
        lambda: sketch.circle(0),
        lambda: sketch.rectangle(-5, 5),
        lambda: sketch.rectangle(5, float("nan")),
        lambda: part.extrude(sketch, 0),
        lambda: part.extrude(sketch, "wide"),
        lambda: part.cut(sketch, -1),
        lambda: part.extrude(sketch, 1, name=""),
        lambda: part.add_sketch("Side", on="top"),
        lambda: part.rename(""),
        lambda: model.set_variable("my width", 3),
        lambda: model.parts["plat"],
    ]
    for change in changes:
        with pytest.raises((ValueError, KeyError)) as error:
            change()
        assert "pydantic" not in str(error.value)
        assert "\n" not in str(error.value)
    assert to_text(model.file) == before


@pytest.mark.parametrize(
    ("at", "value", "center"),
    [
        ((-20, 0), 20, (-20, 0)),
        (("-length / 2", 0), "length / 2", (-30, 0)),
        (("5 - length", 0), "-(5 - length)", (-55, 0)),
        ((12, -3), 12, (12, -3)),
    ],
)
def test_places_left_of_and_below_the_origin(
    at: tuple[float | str, float | str], value: float | str, center: tuple[float, float]
):
    model = plate()
    pin = model.add_part("Pin")
    sketch = pin.add_sketch("Pin outline")
    sketch.circle(4, at=at)
    pin.extrude(sketch, 1)
    [top] = [face for face in pin.faces if face.names == ["pin/top"]]
    assert sketch.dimensions["d2"] == value  # d1 is the diameter
    assert top.center == (*center, 1)


def test_ids_from_a_shape_name_its_sides():
    model = plate()
    part = model.parts["plate"]
    sketch = part.add_sketch("Hole outline", on="plate/top")
    hole = sketch.circle(6, at=(30, 20))
    cut = part.cut(sketch)
    [side] = [
        face for face in part.faces if face.names == [f"{cut.id}/{hole.circle_id}"]
    ]
    assert side.kind == "cylinder"
    assert sketch.dimensions[hole.diameter_id] == 6


def test_a_hinge_is_stored(tmp_path: Path):
    model = plate()
    arm = model.add_part("Arm")
    joint = model.add_revolute(
        "Pin",
        model.parts["plate"],
        arm,
        at=("length", 0, 8),
        direction=(0, 0, 1),
        limits=(-90, "length"),
    )
    assert joint.parts == ("plate", "arm")
    [stored] = ecad.open(model.save(tmp_path / "a.ecad.json")).file.documents[0].joints
    assert stored == Revolute.model_validate(joint.model_dump())


def test_measuring_a_broken_part_says_what_to_fix():
    model = plate()
    part = model.parts["plate"]
    hole = part.add_sketch("Hole outline", on="plate/nowhere")
    hole.circle(5, at=(9, 9))
    assert part.volume == 60 * 40 * 8  # nothing uses that sketch yet
    part.cut(hole)
    with pytest.raises(ecad.BuildError, match="hole-outline/on: There is no face"):
        print(part.volume)


def test_only_problems_a_part_depends_on_stop_it(tmp_path: Path):
    model = plate()
    base = model.parts["plate"]
    arm = model.add_part("Arm")
    sketch = arm.add_sketch("Arm outline", on=model.extrudes["plate"].top)
    sketch.rectangle(5, 5)
    push = arm.extrude(sketch, 3)
    assert push.data.extent.kind == "distance"
    push.data.extent.distance = -3
    assert base.volume == 60 * 40 * 8
    with pytest.raises(ecad.BuildError, match="steps/arm: The distance"):
        print(arm.volume)

    push.data.extent.distance = 3
    model.sketches["outline"].data.dimensions[0].value = -1
    with pytest.raises(ecad.BuildError, match="steps/outline"):
        print(arm.volume)  # it stands on the plate


def test_measuring_an_empty_part():
    with pytest.raises(ecad.BuildError, match="Nothing makes it yet"):
        print(plate().add_part("Arm").volume)


def test_finding_things_by_id_or_name():
    model = plate()
    assert model.parts["Plate"].id == "plate"
    assert model.sketches["Outline"].id == "outline"
    with pytest.raises(KeyError, match='no part "Plat"') as error:
        print(model.parts["Plat"])
    assert str(error.value) == 'There is no part "Plat". There is: plate.'
    model.add_part("Plate")
    with pytest.raises(KeyError, match="Use an id: plate, plate-2"):
        print(model.parts["Plate"])
    assert "nothing" not in model.parts


def test_lookups_cannot_be_written_to():
    model = plate()
    with pytest.raises(TypeError, match="Use set_variable"):
        model.variables["length"] = 9
    with pytest.raises(TypeError, match="Use set_dimension"):
        model.sketches["outline"].dimensions["d1"] = 9


def test_things_from_elsewhere_are_refused():
    model, other = plate(), plate()
    part = model.parts["plate"]
    with pytest.raises(ValueError, match='"outline" isn\'t in this model'):
        part.extrude(other.sketches["outline"], 3)
    with pytest.raises(ValueError, match='"plate" isn\'t in this model'):
        model.add_revolute(
            "Pin", part, other.parts["plate"], at=(0, 0, 0), direction=(0, 0, 1)
        )
    away = model.add_part("Away").add_sketch("Away outline")
    away.remove()
    with pytest.raises(ValueError, match="isn't in this model"):
        part.extrude(away, 3)
    model.file.documents += ecad.new("Second").file.documents
    second = model.add_part("Far", document="second")
    with pytest.raises(ValueError, match="in another document"):
        second.extrude(model.sketches["outline"], 3)


def test_renaming_keeps_the_id():
    model = plate()
    model.parts["plate"].rename("Base")
    model.steps["plate"].rename("Base push")
    assert model.parts["Base"].id == "plate"
    assert model.steps["Base push"].id == "plate"
    assert model.parts["plate"].volume == 60 * 40 * 8


def test_only_what_nothing_uses_can_be_removed():
    model = plate()
    part = model.parts["plate"]
    hole = part.add_sketch("Hole outline", on=model.extrudes["plate"].top)
    hole.circle(5, at=(9, 9))
    cut = part.cut(hole, name="Hole")
    with pytest.raises(
        ValueError, match='"plate" is still used by step "hole-outline"'
    ):
        model.steps["plate"].remove()
    with pytest.raises(ValueError, match='still used by step "hole"'):
        hole.remove()
    with pytest.raises(
        ValueError, match='Part "plate" is still used by step "outline"'
    ):
        part.remove()
    for step in (cut, hole, model.steps["plate"], model.steps["outline"]):
        step.remove()
    part.remove()
    assert not model.steps
    assert not model.parts


def test_a_part_that_was_added_to_cannot_lose_its_first_step():
    model = plate()
    part = model.parts["plate"]
    tab = part.add_sketch("Tab outline")
    tab.rectangle(10, 40, at=("length", 0))
    part.extrude(tab, 8, name="Tab")
    with pytest.raises(ValueError, match='still used by step "tab"'):
        model.steps["plate"].remove()


def test_removing_a_dimension_keeps_the_size():
    model = plate()
    sketch = model.sketches["outline"]
    model.set_variable("length", 500)
    sketch.remove_dimension("d1")
    assert list(sketch.dimensions) == ["d2"]
    assert model.parts["plate"].size == (500, 40, 8)


def test_notes_on_parts_and_dimensions(tmp_path: Path):
    model = plate()
    base = model.add_part("Other", note="Bought")
    assert base.note == "Bought"
    model.parts["plate"].note = "Birch"
    sketch = model.sketches["outline"]
    sketch.set_dimension("d2", 40, note="Fits the tray")
    sketch.set_dimension("d2", 41)
    model.save(tmp_path / "noted.ecad.json")
    again = ecad.open(tmp_path / "noted.ecad.json")
    assert again.parts["plate"].note == "Birch"
    dimension = again.sketches["outline"].data.dimensions[1]
    assert (dimension.value, dimension.note) == (41, "Fits the tray")
    again.parts["plate"].note = None
    assert again.parts["plate"].note is None


@pytest.mark.parametrize(
    ("name", "message"),
    [
        ("", "needs some text"),
        (" seat", "only between words"),
        ("a & b", "mean something"),
        ("Top", "ends of an extrude"),
        ("l3", "looks like an id"),
        ("seat2", "looks like an id"),
    ],
)
def test_names_that_a_line_cannot_have(name: str, message: str):
    model = plate()
    sketch = model.sketches["outline"]
    with pytest.raises(ValueError, match=message):
        sketch.name_shape("l1", name)
    assert sketch.shape("l1").name is None
    if name:  # a file can say it all the same, and still opens
        sketch.shape("l1").name = name
        assert message in str(model.problems[0])


def test_lines_are_found_by_id_or_name():
    sketch = plate().sketches["outline"]
    sketch.name_shape("l1", "felt seat")
    assert sketch.shape("felt seat").id == "l1"
    sketch.name_shape("felt seat", None)
    assert sketch.shape("l1").name is None
    with pytest.raises(ValueError, match="There is: l1, l2"):
        sketch.shape("felt seat")


def test_there_are_no_lines_to_keep_in_a_new_part():
    model = ecad.new("Test")
    part = model.add_part("Plate")
    sketch = part.add_sketch("Outline")
    sketch.circle(10)
    with pytest.raises(ValueError, match="nothing to join yet"):
        part.extrude(sketch, 5, keep_lines=True)


def test_sizes_come_before_places():
    sketch = plate().parts["plate"].add_sketch("More")
    shape = sketch.rectangle(5, 6, at=(1, 2))
    assert (shape.width_id, shape.height_id) == ("d1", "d2")
    assert dict(sketch.dimensions) == {"d1": 5, "d2": 6, "d3": 1, "d4": 2}


def test_a_write_right_after_opening_is_noticed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    original = saved(tmp_path)
    parse = format.parse

    def slow(data: str | bytes) -> object:
        with original.open("a") as file:
            file.write("\n")
        return parse(data)

    monkeypatch.setattr(format, "parse", slow)
    model = ecad.open(original)
    with pytest.raises(ValueError, match="changed by something else"):
        model.save(original, overwrite=True)


def test_a_differently_spelled_path_is_the_same_file(tmp_path: Path):
    original = saved(tmp_path)
    (tmp_path / "sub").mkdir()
    same = tmp_path / "sub" / ".." / "plate.ecad.json"
    model = ecad.open(original)
    model.save(same, overwrite=True)
    assert ecad.open(original).file.based_on is None


def test_bad_data_is_a_problem_and_not_a_crash():
    model = plate()
    model.steps["plate"].data.name = ""
    assert "name" in str(model.problems[0])
    with pytest.raises(ecad.BuildError):
        print(model.parts["plate"].volume)


def test_an_id_in_place_of_a_sketch_is_explained():
    model = plate()
    before = to_text(model.file)
    part = model.parts["plate"]
    id = cast(Sketch, "outline")
    for change in (lambda: part.extrude(id, 3), lambda: part.cut(id)):
        with pytest.raises(TypeError, match="Pass the sketch itself"):
            change()
    assert to_text(model.file) == before


def test_a_change_right_before_replacing_is_noticed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    path = plate().save(tmp_path / "plate.ecad.json")
    model = ecad.open(path)
    write_text = format.write_text

    def late(text: str, target: Path, check: Callable[[], None]) -> None:
        path.write_text("someone else's work")
        write_text(text, target, check)

    monkeypatch.setattr(format, "write_text", late)
    with pytest.raises(ValueError, match="changed by something else"):
        model.save(path, overwrite=True)
    assert path.read_text() == "someone else's work"


def test_what_is_loose_can_be_dragged():
    model = ecad.new("Loose")
    model.set_variable("wide", 60)
    plate = model.add_part("Plate")
    sketch = plate.add_sketch("Outline")
    made = sketch.rectangle("wide", 40)
    plate.extrude(sketch, 2)
    assert sketch.freedoms == []
    assert sketch.loose == []
    assert sketch.drag("p3", (70, 70)) == (60, 40)

    sketch.remove_dimension(made.height_id)
    assert sketch.freedoms == [["p3", "p4"]]
    assert sketch.loose == ["p3", "p4", "l2", "l3", "l4"]
    before = model.file.model_dump()
    assert len(sketch.sway(0).frames) == 21
    assert model.file.model_dump() == before

    # It stays where it was left, and the solid follows.
    assert sketch.drag("l3", (200, 55)) == (30, 55)
    assert [point.at for point in sketch.data.points][:2] == [(0, 0), (60, 0)]
    assert plate.size == (60, 55, 2)
    model.set_variable("wide", 80)
    assert plate.size == (80, 55, 2)


def test_a_sketch_says_what_clashes():
    model = ecad.new("Clash")
    sketch = model.add_part("Plate").add_sketch("Outline")
    made = sketch.rectangle(60, 40)
    top = ft.Dimension(id="d9", kind="distance", items=[made.top_line], value=50)
    sketch.data.dimensions.append(top)
    with pytest.raises(ecad.SketchError) as caught:
        _ = sketch.loose
    assert {"d9", made.width_id} <= set(caught.value.clashing)
    sketch.data.constraints.clear()
    sketch.data.dimensions[:] = [
        ft.Dimension(id="d1", kind="distance", items=["p1", "p77"], value=5)
    ]
    with pytest.raises(ecad.SketchError, match="no point or shape"):
        sketch.drag("p1", (1, 1))


def test_an_arc_is_solved_but_not_built_yet():
    model = ecad.new("Arc")
    plate = model.add_part("Plate")
    sketch = plate.add_sketch("Outline")
    sketch.data.points = [
        ft.Point(id=f"p{n}", at=at) for n, at in enumerate([(0, 0), (9, 0), (0, 9)], 1)
    ]
    arc = ft.Arc(id="a1", kind="arc", center="p1", start="p2", end="p3")
    sketch.data.shapes.append(arc)
    assert "a1" in sketch.loose
    plate.extrude(sketch, 2)
    assert "a1 can't be built yet: arc" in str(model.problems[0])


def test_a_sketch_can_start_without_a_part():
    model = plate()
    loose = model.add_sketch("Pin outline", on=model.extrudes["plate"].top)
    loose.circle(5, at=(10, 10))
    assert loose.data.part is None
    assert model.problems == []

    pin = model.add_part("Pin")
    pin.extrude(loose, 20)
    assert pin.size == (5, 5, 20)
    assert pin.face("pin/bottom").center == (10, 10, 8)
    with pytest.raises(ValueError, match="on should be"):
        model.add_sketch("Nowhere", on="top")


def solved(sketch: Sketch) -> dict[str, tuple[float, float]]:
    """Where its points are, after making sure that nothing in it is loose."""
    assert sketch.freedoms == []
    points = sketch._model.rebuild().sketches[sketch.id].solved.points
    return {id: (round(x, 6), round(y, 6)) for id, (x, y) in points.items()}


def sized_sketch() -> tuple[ecad.Model, Sketch]:
    model = ecad.new("Shapes")
    model.set_variable("size", 10)
    return model, model.add_sketch("Outline")


def test_an_arc_bends_the_way_and_as_far_as_asked():
    model, sketch = sized_sketch()
    arc = sketch.arc((0, 0), ("size + 6", 0), "size")
    assert solved(sketch)[arc.center] == (8, 6)
    model.set_variable("size", 26)
    assert solved(sketch)[arc.center] == (16, round((26**2 - 16**2) ** 0.5, 6))

    _, sketch = sized_sketch()
    long = sketch.arc((0, 0), (16, 0), "size", long=True)
    assert solved(sketch)[long.center] == (8, -6)


def test_half_a_circle_follows_its_size():
    model, sketch = sized_sketch()
    arc = sketch.arc((0, 0), ("size", 0), "size / 2")
    model.set_variable("size", 30)
    points = model.rebuild().sketches[sketch.id].solved.points
    assert points[arc.center] == pytest.approx((15, 0), abs=1e-3)


@pytest.mark.parametrize(
    ("sides", "way"),
    [(3, "side"), (4, "across"), (5, "side"), (6, "across"), (6, "side"), (12, "side")],
)
def test_a_polygon_stays_regular_and_level(sides: int, way: str):
    model, sketch = sized_sketch()
    if way == "side":
        shape = sketch.polygon(sides, side="size", at=(5, "size"))
        radius = 15 / math.sin(math.pi / sides)
    else:
        shape = sketch.polygon(sides, across="size", at=(5, "size"))
        radius = 15 / math.cos(math.pi / sides)
    model.set_variable("size", 30)
    points = solved(sketch)
    corners = [
        points[line.start]
        for line in map(sketch.shape, shape.lines)
        if isinstance(line, Line)
    ]
    assert len(corners) == sides
    assert [math.dist(at, (5, 30)) for at in corners] == pytest.approx([radius] * sides)
    assert corners[0][1] == pytest.approx(corners[1][1]) == min(y for _, y in corners)
    lengths = [math.dist(a, b) for a, b in pairwise([*corners, corners[0]])]
    assert lengths == pytest.approx([lengths[0]] * sides)


def test_a_slot_keeps_round_ends_when_its_sizes_change():
    model, sketch = sized_sketch()
    slot = sketch.slot((0, 0), (40, 0), "size")
    model.set_variable("size", 16)
    points = solved(sketch)
    right, left = sketch.shape(slot.right_line), sketch.shape(slot.left_line)
    assert isinstance(right, Line)
    assert isinstance(left, Line)
    assert (points[right.start], points[right.end]) == ((0, -8), (40, -8))
    assert (points[left.start], points[left.end]) == ((40, 8), (0, 8))


def test_a_polygon_can_be_built():
    model = ecad.new("Nut")
    part = model.add_part("Nut")
    sketch = part.add_sketch("Outline")
    shape = sketch.polygon(6, side=10)
    sketch.point((3, 0))
    nut = part.extrude(sketch, 5)
    assert part.volume == pytest.approx(5 * 1.5 * 3**0.5 * 100)
    assert part.face(nut.side(shape.lines[0])).normal == pytest.approx((0, -1, 0))


def test_shapes_that_cannot_be_are_refused():
    model, sketch = sized_sketch()
    before = to_text(model.file)
    refused: list[tuple[Callable[[], object], str]] = [
        (lambda: sketch.arc((0, 0), (0, 0), 5), "can't end where it starts"),
        (lambda: sketch.arc((0, 0), (20, 0), 5), "at least 10 mm"),
        (lambda: sketch.polygon(2, side=5), "at least 3"),
        (lambda: sketch.polygon(6, side=0), "more than 0"),
        (lambda: sketch.polygon(6), "either `side` or `across`"),
        (lambda: sketch.polygon(6, side=5, across=9), "either `side` or `across`"),
        (lambda: sketch.polygon(5, across=9), "none are opposite"),
        (lambda: sketch.slot((1, 1), (1, 1), 5), "Use a circle"),
        (lambda: sketch.slot((0, 0), (9, 0), -5), "more than 0"),
    ]
    for draw, message in refused:
        with pytest.raises(ValueError, match=message):
            draw()
    assert to_text(model.file) == before


def test_a_path_has_lines_and_curves():
    model = ecad.new("Test")
    sketch = model.add_sketch("Outline")
    path = sketch.path(
        [
            (0, 0),
            (40, 0),
            ecad.PathPoint(60, 20, ahead=(0, 10)),
            ecad.PathPoint(30, 50, "automatic"),
            ecad.PathPoint(0, 40, "free", behind=(5, 5)),
        ],
        closed=True,
    )
    assert path.points == ["p1", "p2", "p3", "p4", "p5"]
    assert path.shapes == ["l1", "s1", "s2", "s3", "l2"]
    curve = sketch.data.shapes[1]
    assert isinstance(curve, Curve)
    assert (curve.start_handle, curve.end_handle) == (None, (0, -10))
    assert [point.type for point in sketch.data.points[1:4]] == [
        "corner",
        "symmetric",
        "automatic",
    ]
    assert format.parse(to_text(model.file))[1] == []

    more = sketch.path(["p1", (0, -20)], construction=True)
    assert more.points == ["p1", "p6"]
    assert sketch.data.shapes[-1].construction


def test_a_path_that_makes_no_sense_adds_nothing():
    sketch = ecad.new("Test").add_sketch("Outline")
    smooth = ecad.PathPoint(10, 0, "smooth", ahead=(5, 0), behind=(-5, 1))
    for points, why in (
        ([(0, 0)], "more points"),
        ([(0, 0), "p7"], 'no point "p7"'),
        ([(0, 0), smooth], "opposite ways"),
        ([(0, 0), ecad.PathPoint(1, 1)], "needs a handle ahead"),
        ([(0, 0), ecad.PathPoint(1, 1, "automatic", ahead=(1, 0))], "can't have"),
    ):
        with pytest.raises(ValueError, match=why):
            sketch.path(points)
    corner = ecad.PathPoint(1, 1, "corner")
    with pytest.raises(ValueError, match="nothing to close"):
        sketch.path([(0, 0), corner], closed=True)
    assert sketch.data.points == []

    line = sketch.path([(0, 0), (5, 5)])
    first = line.points[0]
    with pytest.raises(ValueError, match="to itself"):
        sketch.path([first, first])
    with pytest.raises(ValueError, match="closed=True goes back"):
        sketch.path([first, (9, 0), (9, 5), first], closed=True)
    assert len(sketch.data.shapes) == 1
