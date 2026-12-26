"""Editing, saving copies, and measuring through the Python API."""

import hashlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

import everydaycad as ecad
from everydaycad.format import FormatError, to_text
from everydaycad.format_types import Extrude, Revolute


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
    step.name = ""
    with pytest.raises(FormatError):
        model.save(tmp_path / "plate.ecad.json")
    assert list(tmp_path.iterdir()) == []


def test_changing_the_data_directly_changes_the_part():
    model = plate()
    part = model.parts["plate"]
    assert part.volume == 60 * 40 * 8
    step = model.steps["plate"]
    assert isinstance(step, Extrude)
    assert step.extent.kind == "distance"
    step.extent.distance = 10
    model.sketches["outline"].set_dimension("d2", "length / 3")
    assert part.size == (60, 20, 10)


def test_bad_values_are_refused_before_anything_changes():
    model = plate()
    before = to_text(model.file)
    sketch = model.sketches["outline"]
    for change in (
        lambda: model.set_variable("length", "lenght + 1"),
        lambda: model.set_variable("mm", 1),
        lambda: model.set_variable("length", "length * 2"),
        lambda: sketch.set_dimension("d1", "3 deg"),
        lambda: sketch.set_dimension("d9", 3),
        lambda: sketch.rectangle(5, "wide"),
        lambda: sketch.circle(5, at=("wide", 0)),
    ):
        with pytest.raises(ValueError):
            change()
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
    assert next(iter(sketch.dimensions.values())) == value
    assert top.center == (*center, 1)


def test_ids_from_a_shape_name_its_sides():
    model = plate()
    part = model.parts["plate"]
    sketch = part.add_sketch("Hole outline", on="plate/top")
    hole = sketch.circle(6, at=(30, 20))
    cut = part.cut(sketch)
    [side] = [face for face in part.faces if face.names == [f"{cut.id}/{hole.circle}"]]
    assert side.kind == "cylinder"
    assert sketch.dimensions[hole.diameter] == 6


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


def test_measuring_a_broken_model_says_what_to_fix():
    model = plate()
    part = model.parts["plate"]
    part.add_sketch("Lost", on="plate/nowhere")
    with pytest.raises(ecad.BuildError, match="steps/lost: There is no face") as error:
        print(part.volume)
    assert error.value.problems == model.problems


def test_measuring_an_empty_part():
    with pytest.raises(ecad.BuildError, match="Nothing makes it yet"):
        print(plate().add_part("Arm").volume)
