"""Documents, variables, joints, steps and the name of the file, by way of the API."""

from pathlib import Path

import pytest

import everydaycad as ecad
from everydaycad import format
from everydaycad.api import Extrude, Fillet, Sketch

pytestmark = pytest.mark.usefixtures("nobody_else_saves")


def box(name: str = "Box") -> ecad.Model:
    model = ecad.new(name)
    model.set_variable("wide", 20, note="Fits the shelf")
    part = model.add_part(name)
    outline = part.add_sketch("Outline")
    outline.rectangle("wide", "wide / 2")
    part.extrude(outline, "wide * 2", name="Box")
    return model


def test_a_copied_document_stands_by_itself():
    model = box()
    copy = model.documents["Box"].duplicate("Lid")
    assert [*model.documents] == ["box", "lid"]
    assert [(part.id, part.volume) for part in copy.parts.values()] == [("box-2", 8000)]
    assert [*copy.steps] == ["outline-2", "box-2"]
    copy.parts["Box"].remove("remove")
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
    assert not size.note
    format.to_text(model.file)


def test_steps_come_as_what_they_are():
    model = box()
    part = model.parts["box"]
    part.fillet("box/l1 & box/top", 1, name="Box fillet")
    kinds = [type(step) for step in part.steps.values()]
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
    cut = part.cut(hole, name="Box cut")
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
    with pytest.raises(ValueError, match="nothing to add to or cut"):
        cut.put_in(other)
    lid = other.add_sketch("Lid")
    lid.rectangle(5, 5)
    other.extrude(lid, 2, name="Other")
    with pytest.raises(ValueError, match="nothing to add to or cut"):
        cut.put_in(other)  # made after the cut
    late = part.add_sketch("Late")
    late.rectangle(1, 1)
    last = part.cut(late, name="Box cut")
    last.put_in(other)
    assert [*other.steps][-1] == last.id
    assert other.volume == 48
    made = model.extrudes["box"]
    for change in (
        lambda: made.put_in(other),
        lambda: setattr(made, "operation", "cut"),
        lambda: setattr(cut, "operation", "new"),
        lambda: setattr(cut, "reverse", "yes"),
    ):
        text = format.to_text(model.file)
        with pytest.raises(ValueError, match=r"makes part|is a step|True or False"):
            change()
        assert format.to_text(model.file) == text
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


def test_a_pin_that_becomes_a_hole_goes_into_the_face():
    model = box()
    part = model.parts["box"]
    outline = part.add_sketch("Pin", on=model.extrudes["box"].top)
    outline.rectangle(2, 2, at=(5, 5))
    pin = part.extrude(outline, 5, name="Box add")
    assert part.volume == 8020
    pin.operation = "cut"
    assert part.volume == 7980
    pin.operation = "add"
    assert part.volume == 8020
    # Whoever turned it round meant that.
    pin.reverse = True
    pin.operation = "cut"
    assert pin.reverse


def test_a_formula_can_place_a_point_of_a_path():
    model = box()
    part = model.add_part("Wedge")
    sketch = part.add_sketch("Side")
    sketch.path([(0, 0), ("wide", 0), ("wide", "wide / 2")], closed=True)
    part.extrude(sketch, 1)
    assert part.volume == 100
    model.set_variable("wide", 40)
    assert part.volume == 400
    assert model.work_out("wide / 4 + 1") == 11
    with pytest.raises(ecad.FormulaError):
        sketch.path([(0, 0), ("wdie", 0)])
    assert len(sketch.data.points) == 3


def test_a_face_can_be_what_an_extrude_goes_up_to():
    model = box()
    lid = model.add_part("Lid")
    sketch = lid.add_sketch("Lid outline")
    sketch.rectangle(5, 5, at=(30, 0))
    step = lid.extrude(sketch, up_to=model.parts["box"].face("box/top"), name="Lid")
    assert lid.volume == 1000
    step.resize(up_to=model.parts["box"].face("box/top"))
    assert lid.volume == 1000


def test_a_removed_sketch_takes_nothing_more():
    model = box()
    sketch = model.add_sketch("Spare")
    circle = sketch.circle(5)
    sketch.remove()
    for change in (
        lambda: sketch.point((1, 1)),
        lambda: sketch.path([(0, 0), (1, 1)]),
        lambda: sketch.rename_shape(circle.circle_id, "rim"),
        lambda: sketch.put_on("XZ"),
        lambda: sketch.drag(circle.circle_id, (3, 3)),
    ):
        with pytest.raises(ValueError, match="any more"):
            change()


def test_renaming_follows_a_file_that_was_renamed(tmp_path: Path):
    model = box()
    model.save(tmp_path / "box.ecad.json")
    other = ecad.open(tmp_path / "box.ecad.json")
    model.rename_file("case")
    assert other.rename_file("crate") == tmp_path / "crate.ecad.json"
    assert [path.name for path in tmp_path.glob("*.json")] == ["crate.ecad.json"]
    assert model.rename_file("crate").name == "crate.ecad.json"


def test_one_change_can_be_undone_without_losing_later_ones(tmp_path: Path):
    path = tmp_path / "box.ecad.json"
    model = box()
    model.set_variable("deep", 1)
    model.save(path, by="A")
    other = ecad.open(path)
    other.set_variable("deep", 2)
    other.save(by="B", note="Deeper")
    model = ecad.open(path)
    model.set_variable("wide", 50)
    model.save(by="A")
    [change] = [version for version in ecad.history(path) if version.by == ["B"]]
    change.undo().save(by="A")
    assert dict(ecad.open(path).variables) == {"wide": 50, "deep": 1}

    model = ecad.open(path)
    model.set_variable("wide", 60)
    model.save(by="A")
    [_, _, wider, *_] = ecad.history(path)
    with pytest.raises(ecad.ConflictError, match="variables/wide/value"):
        wider.undo()
    first = ecad.history(path)[-1]
    with pytest.raises(ecad.MissingVersion):
        first.undo()


def counterbored() -> tuple[ecad.Model, Extrude]:
    model = box()
    model.set_variable("head", 6)
    part = model.parts["box"]
    outline = part.add_sketch("Hole outline", on=model.extrudes["box"].top)
    outline.circle(3, at=(5, 5))
    widths = [ecad.Width("head / 2", diameter="head", taper="head / 6")]
    return model, part.cut(outline, name="Hole", widths=widths)


def test_widths_follow_a_renamed_variable_and_a_copied_document():
    model, hole = counterbored()
    part = model.parts["box"]
    part.add_note("Deep enough?", hole.ledge("w1"))
    floor = part.add_sketch("On the ledge", on=hole.ledge("w1"))
    floor.point((5, 7))
    volume = part.volume
    with pytest.raises(ValueError, match='used by step "hole"'):
        model.remove_variable("head")
    model.rename_variable("head", "screw")
    [width] = hole.widths
    assert (width.depth, width.diameter) == ("screw / 2", "screw")
    assert width.taper == "screw / 6"
    assert part.volume == volume

    copy = model.documents["box"].duplicate()
    assert copy.parts["Box"].volume == volume
    assert model.sketches["on-the-ledge-2"].on == "hole-2/ledge(w1)"
    assert [note.data.spot.on for note in copy.parts["Box"].notes.values()] == [
        "hole-2/ledge(w1)"
    ]
    assert model.problems == []


def test_a_hole_with_widths_can_become_a_pin_and_go_back():
    model, hole = counterbored()
    part = model.parts["box"]
    volume = part.volume
    hole.resize(8)
    hole.operation = "add"
    assert part.volume > 8000
    assert model.problems == []
    hole.operation = "cut"
    hole.resize()
    assert part.volume == pytest.approx(volume)


def test_measuring_with_widths_never_gives_an_old_result():
    """Measurements keep what was built, and only copy what is asked for."""
    model, hole = counterbored()
    part = model.parts["box"]
    volume, before = part.volume, model.rebuild()
    for change in (
        lambda: setattr(hole, "taper", 2),
        lambda: setattr(hole, "widths", [ecad.Width(4, diameter=7)]),
        lambda: model.set_variable("head", 7),
        lambda: setattr(hole, "widths", []),
        lambda: model.extrudes["box"].resize(30),
    ):
        change()
        assert (
            part.volume
            == ecad.Model(model.file.model_copy(deep=True)).parts["box"].volume
        )
    assert part.volume != volume
    assert before.parts["box"].raw.volume == pytest.approx(
        volume
    )  # first looked at now


def test_the_widths_a_step_has_are_not_a_list_to_change():
    _, hole = counterbored()
    with pytest.raises(AttributeError):
        hole.widths.append(ecad.Width(1, out=1))  # pyrefly: ignore[missing-attribute]
    kept = hole.widths
    hole.widths = [*kept, ecad.Width(2, out=0.5)]
    assert [width.id for width in hole.widths] == ["w1", "w2"]
