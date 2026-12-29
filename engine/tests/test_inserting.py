"""Parts that are copies of a part in another document.

Those in the same document are in `test_linked_copies.py`."""

import json
from pathlib import Path

import pytest

import everydaycad as ecad
from everydaycad import format
from everydaycad.apart import rename
from everydaycad.format_types import AlongAxis, Insert
from everydaycad.memory import Memory
from everydaycad.merge import merge
from everydaycad.rebuild import rebuild


def add_bar(model: ecad.Model, document: str, name: str = "Bar") -> ecad.Part:
    """A bar of 40 by 10 by 5 mm, with a hole through one end."""
    part = model.add_part(name, document=document)
    sketch = part.add_sketch(f"{name} outline")
    sketch.rectangle("length", 10)
    part.extrude(sketch, 5, name=f"{name} plate")
    drawn = part.add_sketch(f"{name} hole outline", on=f"{part.id}-plate/top")
    drawn.circle(4, at=(5, 5))
    part.cut(drawn, name=f"{name} hole")
    return part


@pytest.fixture
def model() -> ecad.Model:
    model = ecad.new("Bars")
    model.set_variable("length", 40)
    model.add_document("Machine")
    add_bar(model, "bars")
    return model


def test_a_copy_has_the_shape_of_the_original_and_follows_it(model: ecad.Model):
    bar = model.parts["bar"]
    first = model.insert_part(bar, document="machine")
    second = model.insert_part("bar", document="machine")
    assert (first.id, first.name) == ("bar-2", "Bar")
    assert (second.id, second.name) == ("bar-3", "Bar 2")
    assert model.problems == []
    assert first.volume == pytest.approx(bar.volume)
    second.move((0, 20, 0))
    model.set_variable("length", 60)
    assert first.size == second.size == pytest.approx((60, 10, 5))
    assert second.moved == (0, 20, 0)
    assert bar.moved == (0, 0, 0)
    assert first.original is not None
    assert first.original.id == "bar"
    assert [copy.id for copy in bar.copies] == ["bar-2", "bar-3"]


def test_the_place_of_the_original_does_not_count(model: ecad.Model):
    model.parts["bar"].move((100, 0, 0))
    copy = model.insert_part("bar", document="machine")
    assert copy.moved == (0, 0, 0)


def test_faces_edges_and_corners_have_the_names_of_the_original(model: ecad.Model):
    bar = model.parts["bar"]
    copy = model.insert_part(bar, document="machine")
    for own, there in (
        (bar.faces, copy.faces),
        (bar.edges, copy.edges),
        (bar.corners, copy.corners),
    ):
        assert [copy.called(it) for it in own] == [it.name for it in there]
    assert copy.face("bar-2/bar-plate/top").area == bar.face("bar-plate/top").area
    assert copy.edge(copy.called("bar-plate/p1")).length == pytest.approx(5)
    with pytest.raises(ValueError, match="isn't a copy"):
        bar.called("bar-plate/top")


def test_building_on_a_copy_leaves_the_original_alone(model: ecad.Model):
    bar = model.parts["bar"]
    copy = model.insert_part(bar, document="machine")
    before = bar.volume
    copy.fillet(copy.called("bar-plate/p1"), 2, name="Soft")
    drawn = copy.add_sketch("Pin outline", on=copy.called("bar-plate/top"))
    drawn.circle(6, at=(30, 5))
    copy.extrude(drawn, 4, name="Pin")
    assert model.problems == []
    assert bar.volume == pytest.approx(before)
    assert copy.size[2] == pytest.approx(9)
    names = {face.name for face in copy.faces}
    assert "soft/side(bar-2/bar-plate/p1)" in names
    # A copy of that has all of it.
    model.add_document("Works")
    third = model.insert_part(copy, document="works")
    assert third.volume == pytest.approx(copy.volume)
    assert "bar-3/soft/side(bar-3/bar-2/bar-plate/p1)" in {f.name for f in third.faces}
    model.set_variable("length", 50)
    assert model.problems == []
    assert third.size[0] == pytest.approx(50)


def test_names_that_people_gave_do_not_come_along(model: ecad.Model):
    outline = model.sketches["bar-outline"]
    outline.rename_shape("l1", "front")
    copy = model.insert_part("bar", document="machine")
    names = {name for face in copy.faces for name in face.names}
    assert "bar-2/bar-plate/l1" in names
    assert not any("front" in name for name in names)


def test_copies_can_be_joined(model: ecad.Model):
    first = model.insert_part("bar", document="machine")
    second = model.insert_part("bar", document="machine")
    hole = "bar-hole/o1 & bar-plate/top"
    base = "bar-hole/o1 & bar-plate/bottom"
    joint = model.add_revolute(
        "Pin", first, second, on=(first.called(hole), second.called(base))
    )
    assert model.problems == []
    joint.drive(angle=90)
    assert joint.angle == pytest.approx(90)
    assert second.moved[2] == pytest.approx(5)
    model.set_variable("length", 70)
    assert model.problems == []


def test_documents_can_each_have_a_part_of_the_other(model: ecad.Model):
    plate = add_bar(model, "machine", "Plate")
    first = model.insert_part("bar", document="machine")
    second = model.insert_part(plate, document="bars")
    # By way of a copy too: only what a copy itself needs counts.
    third = model.insert_part(first, document="bars")
    assert model.problems == []
    model.set_variable("length", 55)
    for part in (first, second, third):
        assert part.size == pytest.approx((55, 10, 5))
    with pytest.raises(ValueError, match="as neither could be built first"):
        model.inserts[first.id].original = third
    assert model.problems == []


def test_a_file_that_goes_in_circles_opens_and_says_so(model: ecad.Model):
    plate = add_bar(model, "machine", "Plate")
    first = model.insert_part("bar", document="machine")
    second = model.insert_part(first, document="bars")
    data = json.loads(format.to_text(model.file))
    data["documents"][1]["steps"][-1]["original"] = second.id
    file, problems = format.parse(json.dumps(data))
    assert [it.where for it in problems] == [
        "documents/bars/steps/bar-3/original",
        "documents/machine/steps/bar-2/original",
    ]
    assert '"Bar" in "Machine" is a copy of "Bar 2"' in problems[0].message
    built = rebuild(file)
    assert set(built.parts) == {"bar", plate.id}
    assert built.problems == problems


def test_the_original_can_be_in_a_later_document():
    model = ecad.new("Machine")
    model.set_variable("length", 40)
    model.add_document("Bars")
    add_bar(model, "bars")
    copy = model.insert_part("bar", document="machine")
    assert copy.size == pytest.approx((40, 10, 5))


def test_deleting_an_original_names_its_copies(model: ecad.Model):
    model.add_document("Works")
    copy = model.insert_part("bar", document="machine")
    model.insert_part(copy, document="works")
    bar = model.parts["bar"]
    with pytest.raises(ValueError, match='part "bar-2" in document "machine"'):
        bar.remove()
    with pytest.raises(ValueError, match='part "bar-3" in document "works"'):
        model.documents["bars"].remove()
    removed = bar.remove(dependents="remove")
    assert removed.parts == ["bar", "bar-2", "bar-3"]
    assert [*model.parts] == [*model.steps] == []


def test_a_copy_that_stays_without_its_original_is_flagged(model: ecad.Model):
    add_bar(model, "bars", "Rod")
    copy = model.insert_part("bar", document="machine")
    removed = model.parts["bar"].remove(dependents="keep")
    [problem] = removed.broken
    assert problem.where == "documents/machine/steps/bar-2/original"
    assert "isn't in this file any more" in problem.message
    with pytest.raises(ecad.BuildError):
        _ = copy.volume
    model.inserts["bar-2"].original = "rod"
    assert model.problems == []
    assert copy.volume == pytest.approx(model.parts["rod"].volume)


def test_a_document_can_go_and_leave_its_copies(model: ecad.Model):
    model.insert_part("bar", document="machine")
    removed = model.documents["bars"].remove(dependents="keep")
    assert [it.where for it in removed.broken] == [
        "documents/machine/steps/bar-2/original"
    ]
    model = ecad.new("Bars")
    model.set_variable("length", 40)
    model.add_document("Machine")
    model.insert_part(add_bar(model, "bars"), document="machine")
    assert model.documents["bars"].remove(dependents="remove").parts == ["bar", "bar-2"]


def test_a_step_that_a_copy_needs_can_not_just_go(model: ecad.Model):
    copy = model.insert_part("bar", document="machine")
    copy.fillet(copy.called("bar-hole/o1 & bar-plate/top"), 0.5, name="Soft")
    with pytest.raises(ValueError, match="breaking something else"):
        model.steps["bar-hole"].remove()
    assert model.problems == []


def test_a_copy_of_something_that_is_not_right_can_not_be_measured(model: ecad.Model):
    copy = model.insert_part("bar", document="machine")
    model.file.variables[0].value = 40
    model.steps["bar-hole-outline"].data.on = "bar-plate/l9"  # type: ignore[union-attr]
    with pytest.raises(ecad.BuildError):
        _ = copy.volume


def test_a_copy_of_an_empty_part_says_so(model: ecad.Model):
    empty = model.add_part("Empty", document="bars")
    model.insert_part(empty, document="machine")
    [problem] = model.problems
    assert problem.where == "documents/machine/steps/empty-2/original"
    assert "has no shape" in problem.message


def test_planes_do_not_come_along(model: ecad.Model):
    model.parts["bar"].add_plane("Middle", on="bar-plate/top", offset=5)
    copy = model.insert_part("bar", document="machine")
    copy.add_sketch("Drawing", on="bar-2/middle/plane")
    [problem] = model.problems
    assert "don't come along" in problem.message


def test_it_looks_like_the_original_until_it_has_a_look_of_its_own(model: ecad.Model):
    from everydaycad.looks import dressed

    bar = model.parts["bar"]
    bar.material, bar.color = "steel", "#c0392b"
    copy = model.insert_part(bar, document="machine")
    seen = dressed(model.file)["bar-2"]
    assert (seen.material, seen.color) == ("steel", "#c0392b")
    copy.color = "#112233"
    seen = dressed(model.file)["bar-2"]
    assert (seen.material, seen.color) == ("steel", "#112233")
    copy.color, copy.material = None, "brass"
    seen = dressed(model.file)["bar-2"]
    assert (seen.material, seen.color) == ("brass", None)


def test_exports_have_each_copy_in_its_own_place(model: ecad.Model, tmp_path: Path):
    model.parts["bar"].material = "brass"
    first = model.insert_part("bar", document="machine")
    second = model.insert_part("bar", document="machine")
    second.move((0, 30, 0))
    path = tmp_path / "machine.glb"
    model.export(path, parts=[first, second])
    data = path.read_bytes()
    gltf = json.loads(data[20 : 20 + int.from_bytes(data[12:16], "little")])
    assert [node["name"] for node in gltf["nodes"]] == ["Bar", "Bar 2"]
    assert gltf["nodes"][1]["translation"] == pytest.approx([0, 0, -0.03])
    assert [it["name"] for it in gltf["materials"]] == ["brass"]
    model.export(tmp_path / "machine.step", parts=[first, second])
    text = (tmp_path / "machine.step").read_text()
    assert "'Bar 2'" in text
    model.export(tmp_path / "machine.stl", parts=[first, second])
    model.picture(tmp_path / "machine.png", size=(320, 240), parts=[first, second])


def test_saving_keeps_it_and_other_files_stay_as_they_were(
    model: ecad.Model, tmp_path: Path
):
    before = format.to_text(model.file)
    assert "insert" not in before
    model.insert_part("bar", document="machine", description="The left one.")
    model.save(tmp_path / "bars.ecad.json")
    again = ecad.open(tmp_path / "bars.ecad.json")
    assert again.problems == []
    assert again.parts["bar-2"].volume == pytest.approx(model.parts["bar"].volume)
    assert again.inserts["bar-2"].description == "The left one."


def test_building_again_only_does_what_changed(model: ecad.Model):
    copy = model.insert_part("bar", document="machine")
    copy.fillet(copy.called("bar-plate/p1"), 2, name="Soft")
    memory = Memory()
    first = rebuild(model.file, memory=memory)
    second = rebuild(model.file, memory=memory)
    assert second.parts["bar-2"] is first.parts["bar-2"]
    model.set_variable("length", 55)
    third = rebuild(model.file, memory=memory)
    fresh = rebuild(model.file)
    for id, solid in fresh.parts.items():
        assert third.parts[id].shape.volume == pytest.approx(solid.shape.volume)
        assert [*third.parts[id].names.values()] == [*solid.names.values()]


def test_a_duplicated_document_has_copies_of_the_same_originals(model: ecad.Model):
    copy = model.insert_part("bar", document="machine")
    copy.fillet(copy.called("bar-plate/p1"), 2, name="Soft")
    model.documents["machine"].duplicate()
    assert model.problems == []
    assert [it.id for it in model.parts["bar"].copies] == ["bar-2", "bar-3"]
    assert model.fillets["soft-2"].edges == ["bar/bar-plate/p1"]


def test_copies_follow_what_gets_another_id(model: ecad.Model):
    copy = model.insert_part("bar", document="machine")
    copy.fillet(copy.called("bar-plate/p1"), 2, name="Soft")
    model.add_document("Works")
    last = model.insert_part(copy, document="works")
    last.fillet(last.called(copy.called("bar-plate/p2")), 1, name="Softer")
    here = ("documents", "bars")
    rename(
        model.file,
        {
            (*here, "parts", "bar"): "rod",
            (*here, "steps", "bar-plate"): "rod-plate",
            (*here, "steps", "bar-outline", "points", "p1"): "p71",
            (*here, "steps", "bar-outline", "points", "p2"): "p72",
            ("documents", "machine", "steps", "bar-2"): "left",
        },
    )
    assert format.check(model.file) == []
    assert model.fillets["soft"].edges == ["left/rod-plate/p71"]
    assert model.fillets["softer"].edges == ["bar-3/left/rod-plate/p72"]
    step = model.file.documents[1].steps[0]
    assert isinstance(step, Insert)
    assert step.original == "rod"
    assert ecad.Model(model.file).problems == []


def test_names_within_names_follow_other_ids_too(model: ecad.Model):
    """What the engine calls it after that has to be what the file says."""
    copy = model.insert_part("bar", document="machine")
    edges = [copy.called(f"bar-plate/{id}") for id in ("p1", "p2")]
    copy.fillet(edges, 2, name="Soft")
    model.parts["bar"].fillet("bar-plate/p3", 2, name="Round")
    names = [face.name for face in copy.faces]
    [corner] = [it for it in names if it.startswith("bar-2/round/")]
    copy.add_sketch("On it", on="bar-2/bar-plate/top")
    copy.add_axis("Here", corner)
    rename(
        model.file,
        {
            ("documents", "bars", "steps", "bar-outline", "points", "p1"): "p91",
            ("documents", "bars", "steps", "bar-outline", "points", "p3"): "p93",
            ("documents", "bars", "steps", "round"): "rounded",
        },
    )
    again = ecad.Model(model.file)
    assert again.problems == []
    place = model.axes["here"].data.place
    assert isinstance(place, AlongAxis)
    assert place.on == corner.replace("round/", "rounded/").replace("p3", "p93")
    assert place.on in {it.name for it in again.parts["bar-2"].faces}


def test_an_id_that_a_copy_still_mentions_is_not_used_again(model: ecad.Model):
    copy = model.insert_part("bar", document="machine")
    copy.fillet(copy.called("bar-plate/p1"), 2, name="Soft")
    model.parts["bar"].remove(dependents="keep")
    assert format.new_id(model.file, "part", "Bar") == "bar-3"
    assert format.new_id(model.file, "step", "Bar plate") == "bar-plate-2"


def copied(model: ecad.Model) -> ecad.Model:
    return ecad.Model(model.file.model_copy(deep=True))


def test_deleting_an_original_while_someone_inserts_it_is_a_choice(model: ecad.Model):
    ours, theirs = copied(model), copied(model)
    ours.parts["bar"].remove(dependents="remove")
    theirs.insert_part("bar", document="machine")
    merged, conflicts = merge(model.file, ours.file, theirs.file)
    assert merged is None
    [conflict] = conflicts
    for side, parts in (("ours", 0), ("theirs", 2)):
        merged, _ = merge(model.file, ours.file, theirs.file, {conflict.key: side})
        assert merged is not None
        assert format.check(merged) == []
        assert sum(len(home.parts) for home in merged.documents) == parts


def test_two_versions_that_go_in_circles_together_are_a_choice(model: ecad.Model):
    add_bar(model, "machine", "Plate")
    left = model.insert_part("bar", document="machine", name="Left")
    right = model.insert_part("plate", document="machine", name="Right")
    ours, theirs = copied(model), copied(model)
    ours.inserts[left.id].original = right.id
    theirs.inserts[right.id].original = left.id
    merged, conflicts = merge(model.file, ours.file, theirs.file)
    assert merged is None
    assert "neither could be built first" in "".join(conflicts[0].why)
    sides = {conflict.key: "ours" for conflict in conflicts}
    merged, left_open = merge(model.file, ours.file, theirs.file, sides)  # type: ignore[arg-type]
    assert merged is not None
    assert left_open == []
    assert format.check(merged) == []


def test_two_copies_added_at_once_are_both_kept(model: ecad.Model):
    add_bar(model, "bars", "Rod")
    ours, theirs = copied(model), copied(model)
    ours.insert_part("bar", document="machine", name="Arm")
    theirs.insert_part("rod", document="machine", name="Arm")
    merged, conflicts = merge(model.file, ours.file, theirs.file)
    assert conflicts == []
    assert merged is not None
    originals = {step.original for _, step in format.inserts_in(merged)}
    assert originals == {"bar", "rod"}


def test_copies_of_two_new_parts_with_one_name_are_both_kept(model: ecad.Model):
    ours, theirs = copied(model), copied(model)
    for side, size in ((ours, 3), (theirs, 7)):
        rod = side.add_part("Rod", document="bars")
        sketch = rod.add_sketch("Rod outline")
        sketch.circle(size)
        rod.extrude(sketch, size, name="Rod body")
        side.insert_part(rod, document="machine")
    merged, conflicts = merge(model.file, ours.file, theirs.file)
    assert conflicts == []
    assert merged is not None
    both = ecad.Model(merged)
    assert both.problems == []
    copies = [part for part in both.parts.values() if part.original]
    volumes = sorted(part.volume for part in copies)
    wanted = [side.parts["rod-2"].volume for side in (ours, theirs)]
    assert volumes == pytest.approx(wanted)


def test_a_width_that_goes_while_a_copy_uses_it_is_a_choice(model: ecad.Model):
    model.extrudes["bar-plate"].widths = [ecad.Width(depth=2, out=3)]
    model.insert_part("bar", document="machine")
    ours, theirs = copied(model), copied(model)
    ours.extrudes["bar-plate"].widths = []
    edge = "bar-2/bar-plate/bottom & bar-2/bar-plate/l1(w1)"
    theirs.parts["bar-2"].fillet(edge, 0.3)
    assert theirs.problems == []
    merged, conflicts = merge(model.file, ours.file, theirs.file)
    assert merged is None
    [conflict] = conflicts
    for side in ("ours", "theirs"):
        merged, _ = merge(model.file, ours.file, theirs.file, {conflict.key: side})
        assert merged is not None
        assert ecad.Model(merged).problems == []


def test_changes_are_said_in_words(model: ecad.Model):
    before = copied(model)
    model.insert_part("bar", document="machine", name="Arm")
    said = [str(change) for change in ecad.compare(before, model)]
    assert any(
        'inserted part "Arm"' in it and "a copy of part bar" in it for it in said
    )


def test_a_copy_that_lost_its_original_says_so(model: ecad.Model):
    copy = model.insert_part("bar", document="machine")
    model.parts["bar"].remove("keep")
    assert copy.original is None
    for ask in (lambda: copy.called("x/top"), lambda: model.inserts[copy.id].original):
        with pytest.raises(ValueError, match="isn't in this file any more"):
            ask()
