"""Documents, variables, joints, steps and the name of the file, by way of the API."""

from pathlib import Path

import pytest

import everydaycad as ecad
from everydaycad import format
from everydaycad.api import Extrude, Fillet, Sketch


def box(name: str = "Box") -> ecad.Model:
    model = ecad.new(name)
    model.set_variable("wide", 20, note="Fits the shelf")
    part = model.add_part(name)
    outline = part.add_sketch("Outline")
    outline.rectangle("wide", "wide / 2")
    part.extrude(outline, "wide * 2")
    return model


def test_a_copied_document_stands_by_itself():
    model = box()
    copy = model.documents["Box"].duplicate("Lid")
    assert [*model.documents] == ["box", "lid"]
    assert [(part.id, part.volume) for part in copy.parts] == [("box-2", 8000)]
    assert [step.id for step in copy.steps] == ["outline-2", "box-2"]
    copy.parts[0].remove("remove")
    assert model.parts["box"].volume == 8000
    assert model.problems == []


def test_with_two_documents_a_new_part_needs_to_know_which():
    model = box()
    lid = model.add_document("Lid")
    with pytest.raises(ValueError, match=r"Say which document.*box, lid"):
        model.add_part("Top")
    for number, document in enumerate((lid, "lid", "Lid")):
        assert model.add_part(f"Top {number}", document=document).name
    assert len(lid.parts) == 3
    with pytest.raises(ecad.NotFound, match='no document "cover"'):
        model.add_sketch("Outline", document="cover")
    with pytest.raises(ValueError, match="isn't in this model"):
        model.add_part("Top", document=box().documents["box"])


def test_a_document_goes_with_all_that_is_in_it_but_not_the_last_one():
    model = box()
    old = model.documents["box"]
    with pytest.raises(ValueError, match="only document"):
        old.remove()
    model.add_document("Lid")
    gone = old.remove()
    assert (gone.parts, gone.steps) == (["box"], ["outline", "box"])
    assert [*model.documents] == ["lid"]
    with pytest.raises(ValueError, match="isn't in this model any more"):
        old.rename("Again")
    with pytest.raises(ValueError, match="isn't in this model any more"):
        model.add_part("Top", document=old)


def test_every_formula_follows_a_renamed_variable():
    model = box()
    model.set_variable("deep", "wide + 2 * wide")
    model.rename_variable("wide", "width")
    assert dict(model.variables) == {"width": 20, "deep": "width + 2 * width"}
    assert dict(model.variable_notes) == {"width": "Fits the shelf"}
    assert model.parts["box"].volume == 8000
    for name, message in (
        ("deep", "is a variable"),
        ("mm", "already use"),
        ("1a", "name"),
    ):
        with pytest.raises(ValueError, match=message):
            model.rename_variable("width", name)
    assert [*model.variables] == ["width", "deep"]


def test_a_variable_goes_once_nothing_uses_it():
    model = box()
    with pytest.raises(ValueError, match='used by step "outline", step "box"'):
        model.remove_variable("wide")
    model.set_variable("spare", 1)
    model.remove_variable("spare")
    assert [*model.variables] == ["wide"]
    with pytest.raises(ecad.NotFound):
        model.remove_variable("spare")


def test_an_empty_note_takes_it_away():
    model = box()
    model.set_variable("wide", 30)
    assert model.variable_notes["wide"] == "Fits the shelf"
    model.set_variable("wide", 30, note="")
    assert dict(model.variable_notes) == {}
    sketch = model.sketches["outline"]
    [size, _] = sketch.data.dimensions
    sketch.set_dimension(size.id, 5, note="Tight")
    sketch.set_dimension(size.id, 6)
    assert size.note == "Tight"
    sketch.set_dimension(size.id, 6, note="")
    assert size.note is None
    format.to_text(model.file)


def test_steps_come_as_what_they_are():
    model = box()
    part = model.parts["box"]
    part.fillet("box/l1 & box/top", 1)
    kinds = [type(step) for step in part.steps]
    assert kinds == [Sketch, Extrude, Fillet]
    assert [type(step) for step in model.steps.values()] == kinds
    step = model.steps["box"]
    assert isinstance(step, Extrude)
    assert step.top == "box/top"
    step.note = "From one sheet"
    assert model.extrudes["box"].note == "From one sheet"
    assert step.part
    assert step.part.id == "box"


def test_an_extrude_can_be_changed_into_a_cut_and_back():
    model = box()
    part = model.parts["box"]
    hole = part.add_sketch("Hole", on="XY")
    hole.rectangle(5, 5)
    cut = part.cut(hole)
    assert part.volume == 8000 - 25 * 40
    with pytest.raises(ValueError, match="Only a cut goes through all"):
        cut.operation = "add"
    with pytest.raises(ValueError, match="Only an add"):
        cut.keep_lines = True
    cut.resize(10)
    cut.operation, cut.reverse, cut.keep_lines = "add", True, True
    assert part.volume == 8000 + 250
    cut.operation = "cut"
    assert not cut.keep_lines
    other = model.add_part("Other")
    cut.put_in(other)
    assert other.steps[-1].id == cut.id
    with pytest.raises(ValueError, match="isn't in the same document"):
        cut.put_in(box().parts["box"])


def test_a_sketch_that_is_in_no_part_goes_along_with_what_it_makes():
    model = ecad.new("Two")
    sketch = model.add_sketch("Outline")
    sketch.rectangle(10, 10)
    first, second = model.add_part("First"), model.add_part("Second")
    first.extrude(sketch, 5)
    assert sketch.part
    assert sketch.part.id == "first"
    second.revolve(sketch, "X", 90)
    assert sketch.part.id == "first"


def test_a_joint_can_be_found_again():
    model = box()
    arm = model.add_part("Arm")
    made = model.add_revolute(
        "Pin", model.parts["box"], arm, at=(0, 0, 0), direction=(0, 0, 1)
    )
    joint = model.joints["Pin"]
    assert joint.data is made.data
    joint.rename("Hinge")
    joint.note = "Oil it"
    assert [part.name for part in made.parts] == ["Box", "Arm"]
    assert model.file.documents[0].joints[0].note == "Oil it"
    joint.remove()
    assert not model.joints
    with pytest.raises(ValueError, match="any more"):
        joint.rename("Pin")


def test_a_file_gets_another_name_and_keeps_its_history(tmp_path: Path):
    path = tmp_path / "box.ecad.json"
    model = box()
    with pytest.raises(ValueError, match="Give save a path"):
        model.rename_file("Case")
    model.save(path, by="A")
    other = ecad.open(path)
    model.set_variable("wide", 25)
    assert model.rename_file("Case") == tmp_path / "Case.ecad.json"
    assert not path.exists()
    assert ecad.open(tmp_path / "Case.ecad.json").variables["wide"] == 20
    model.save(by="A")
    assert len(ecad.history(tmp_path / "Case.ecad.json")) == 2
    # Whoever had it open by its old name finds it.
    other.set_variable("deep", 3)
    with pytest.warns(UserWarning, match="wide"):
        assert other.save(by="B").name == "Case.ecad.json"
    assert not path.exists()

    box().save(tmp_path / "lid.ecad.json")
    with pytest.raises(FileExistsError, match="already"):
        other.rename_file("lid.ecad.json")
    for name in ("", ".hidden", "a/b", "a:b"):
        with pytest.raises(ValueError, match="can't start with a dot"):
            other.rename_file(name)
    assert other.path
    assert other.path.name == "Case.ecad.json"


def test_not_finding_something_is_one_kind_of_error():
    model = box()
    sketch = model.sketches["outline"]
    for look in (
        lambda: model.parts["lid"],
        lambda: model.documents["lid"],
        lambda: sketch.shape("l9"),
        lambda: sketch.point_name("p9"),
        lambda: sketch.dimensions["d9"],
    ):
        with pytest.raises(ecad.NotFound, match="no "):
            look()
