"""Joining whole parts, cutting one with another, and keeping what they share."""

from typing import Any, cast

import pytest

import everydaycad as ecad
from everydaycad import format, removing
from everydaycad.api import BuildError, Combining, Part
from everydaycad.changes import compare
from everydaycad.format_types import EcadFile

close = pytest.approx


def box(
    model: ecad.Model,
    name: str,
    size: tuple[float, float, float],
    at: tuple[float, float] = (0, 0),
    document: str | None = None,
) -> Part:
    part = model.add_part(name, document=document)
    sketch = part.add_sketch(f"{name} outline")
    sketch.rectangle(size[0], size[1], at=at)
    part.extrude(sketch, size[2], name=f"{name} slab")
    return part


@pytest.fixture
def model() -> ecad.Model:
    """A box of 20 by 20 by 10, and a peg of 4 by 4 by 30 through the middle of it."""
    model = ecad.new("Test")
    box(model, "Box", (20, 20, 10))
    box(model, "Peg", (4, 4, 30), at=(8, 8))
    return model


def said(model: ecad.Model) -> list[str]:
    return [problem.message for problem in model.problems]


def names(part: Part) -> set[str]:
    return {name for face in part.faces for name in face.names}


@pytest.mark.parametrize(
    ("operation", "volume"), [("join", 4320), ("cut", 3840), ("intersect", 160)]
)
def test_one_part_is_used_on_another(
    model: ecad.Model, operation: Combining, volume: float
):
    a, peg = model.parts["box"], model.parts["peg"]
    step = a.combine(peg, operation)
    assert model.problems == []
    assert a.volume == close(volume)
    assert list(model.rebuild().parts) == ["box"]
    assert peg.used_by and peg.used_by.id == step.id == "combine-1"
    assert "peg-slab/l1" in names(a)
    with pytest.raises(BuildError, match='used up by "combine-1"'):
        _ = peg.volume
    step.remove()
    assert (a.volume, peg.volume) == (close(4000), close(480))


def test_names_from_before_go_on_and_new_ones_can_be_built_on(model: ecad.Model):
    a, peg = model.parts["box"], model.parts["peg"]
    a.fillet("box-slab/p1", 2)
    a.combine(peg)
    a.fillet(["peg-slab/p1", "box-slab/p3"], 1)
    top = a.add_sketch("Hole outline", on="peg-slab/top")
    top.circle(2, at=(10, 10))
    a.cut(top, 5, name="Hole")
    model.extrudes["peg-slab"].resize(25)
    assert model.problems == []
    assert a.face("peg-slab/top").center[2] == close(25)


def test_a_part_that_is_kept_has_its_own_names_on_the_other(model: ecad.Model):
    a, peg = model.parts["box"], model.parts["peg"]
    step = a.combine([peg], keep=True)
    assert peg.used_by is None
    assert peg.volume == close(480)
    assert step.called("peg-slab/top") == "combine-1/from(peg-slab/top)"
    edge = step.called(peg.edge("peg-slab/l1 & peg-slab/top"))
    assert edge == "combine-1/from(peg-slab/l1) & combine-1/from(peg-slab/top)"
    fillet = a.fillet(edge, 1)
    assert model.problems == []
    assert "peg-slab/top" not in names(a)
    assert step.dependents == model.steps["peg-slab"].dependents[1:] == [fillet.id]
    peg.fillet("peg-slab/p1", 1)  # It goes on by itself.
    assert a.volume < 4320 - 0.1


def test_flush_faces_become_one_unless_the_lines_are_kept(model: ecad.Model):
    a, more = model.parts["box"], box(model, "More", (20, 5, 10), at=(0, 20))
    step = a.combine(more)
    assert len(a.faces) == 6
    assert {"box-slab/top", "more-slab/top"} <= set(a.face("box-slab/top").names)
    step.keep_lines = True
    assert len(a.faces) > 6
    step.operation = "cut"
    assert not step.keep_lines
    with pytest.raises(ValueError, match="Only a join"):
        step.keep_lines = True


def test_they_are_used_where_joints_have_put_them(model: ecad.Model):
    """At a slanted place, flush faces still are, and moving things later changes
    nothing."""
    a, cap = model.parts["box"], box(model, "Cap", (20, 20, 5), at=(50, 7))
    a.move((3, 200, 7))
    a.turn(33, around=(1, 2, 3))
    for number, (side, other) in enumerate(
        (("top", "bottom"), ("l1", "l1"), ("l2", "l2")), 1
    ):
        on = a.face(f"box-slab/{side}"), cap.face(f"cap-slab/{other}")
        model.add_align(f"Fit {number}", a, cap, on, reverse=side == "top")
    before = cap.moved
    a.combine(cap)
    assert model.problems == []
    assert (a.volume, len(a.faces)) == (close(6000), 6)
    a.move((50, 0, 0))
    assert a.volume == close(6000)
    a.steps["combine-1"].remove()
    assert cap.volume == close(2000)
    # It comes back where it is on the whole, and not where it was.
    assert cap.moved == close((before[0] + 50, *before[1:]))
    assert model.problems == []


def test_what_is_about_a_part_that_is_used_up_rests(model: ecad.Model):
    a, peg = model.parts["box"], model.parts["peg"]
    arm = box(model, "Arm", (4, 30, 4), at=(8, 8))
    peg.material, peg.note = "brass", "Turned"
    peg.add_note("Look", "peg-slab/top")
    arm.move((0, 0, 30))
    pin = model.add_revolute("Pin", peg, arm, on=peg.edge("peg-slab/l1 & peg-slab/top"))
    model.add_rigid_group("Both", [a, peg])
    step = a.combine(peg)
    assert model.problems == []
    assert arm.moved == (0, 0, 0)  # where the pin had put it
    arm.move((5, 5, 5))  # Nothing holds it now.
    assert arm.moved == close((5, 5, 5))
    assert [it.id for it in a.notes.values()] == []
    for refused in (
        lambda: peg.move((1, 0, 0)),
        lambda: model.add_rigid_group("More", [peg, arm]),
        lambda: model.add_revolute("Again", peg, arm, on="Z"),
        lambda: arm.combine(peg),
        lambda: peg.combine(arm),
    ):
        with pytest.raises(ValueError, match='used up by "combine-1"'):
            refused()
    with pytest.raises(ValueError, match='is off, as "combine-1" used up a part'):
        pin.drive(angle=10)
    gone = step.remove()
    assert gone.back == ["peg"]
    assert model.joints["pin"].id == pin.id
    assert (peg.material, peg.note, len(peg.notes)) == ("brass", "Turned", 1)


def test_a_joint_can_sit_on_what_came_along(model: ecad.Model):
    a, arm = model.parts["box"], box(model, "Arm", (4, 30, 4), at=(8, 8))
    a.combine(model.parts["peg"])
    on = a.face("peg-slab/top"), arm.face("arm-slab/bottom")
    model.add_rigid("Glue", a, arm, on)
    assert model.problems == []
    assert arm.face("arm-slab/bottom").center[2] == close(30)


@pytest.mark.parametrize(
    ("operation", "size", "at", "message"),
    [
        ("cut", (5, 5, 5), (90, 0), "doesn't reach into the part"),
        ("cut", (5, 5, 5), (20, 0), "doesn't reach into the part"),
        ("cut", (40, 40, 40), (-9, -9), "cuts the whole part away"),
        ("intersect", (5, 5, 5), (90, 0), "share nothing, so nothing is left"),
        ("intersect", (40, 40, 40), (-9, -9), "so this changes nothing"),
        ("join", (5, 5, 5), (2, 2), "joining it changes nothing"),
        ("join", (5, 5, 5), (90, 0), "doesn't touch the part"),
        ("join", (5, 5, 5), (20, 20), "only at an edge"),
    ],
)
def test_what_can_not_be_is_refused_in_plain_words(
    operation: Combining,
    size: tuple[float, float, float],
    at: tuple[float, float],
    message: str,
):
    model = ecad.new("Test")
    a, tool = box(model, "Box", (20, 20, 10)), box(model, "Tool", size, at=at)
    a.combine(tool, operation)
    [problem] = model.problems
    assert problem.where == "documents/test/steps/combine-1/others/item 1/part"
    assert "Tool" in problem.message
    assert message in problem.message
    assert {*model.rebuild().parts} == {"box", "tool"}  # Both are still there.


def test_a_round_face_that_only_touches_is_refused():
    """Open CASCADE gives a solid with a wrong volume for this."""
    model = ecad.new("Test")
    a, rod = box(model, "Box", (20, 20, 20)), model.add_part("Rod")
    outline = rod.add_sketch("Rod outline")
    outline.circle(10, at=(25, 10))
    rod.extrude(outline, 20, name="Rod body")
    a.combine(rod)
    assert len(said(model)) == 1


def test_parts_can_hang_together_by_one_another(model: ecad.Model):
    a = model.parts["box"]
    far = box(model, "Far", (4, 4, 4), at=(24, 0))
    near = box(model, "Near", (4, 4, 4), at=(20, 0))
    step = a.combine([far, near])
    assert model.problems == []
    assert a.volume == close(4128)
    step.use(near)
    assert [it.id for it in step.parts] == ["near"]
    assert (a.volume, far.volume) == (close(4064), close(64))


def test_a_whole_can_be_used_up_too(model: ecad.Model):
    base = box(model, "Base", (40, 40, 2))
    a, peg = model.parts["box"], model.parts["peg"]
    a.move((0, 0, 2))
    a.combine(peg)  # Which stays where it is, so 2 lower than drawn on the box.
    base.combine(a)
    assert model.problems == []
    assert "peg-slab/top" in names(base)
    base.move((0, 0, 100))
    assert peg.moved == close((0, 0, 100))
    model.steps["combine-2"].remove()
    assert a.moved == close((0, 0, 102))
    assert a.volume == close(4000 + 16 * 20)


def test_using_a_kept_part_where_it_is_now_has_to_be_asked_for(model: ecad.Model):
    a, peg = model.parts["box"], model.parts["peg"]
    step = a.combine(peg, "cut", keep=True)
    peg.move((100, 0, 0))
    assert a.volume == close(3840)
    peg.move((-91, 0, 0))
    step.place_again()
    assert a.volume == close(4000 - 3 * 4 * 10)
    step.keep = False
    with pytest.raises(ValueError, match="Only parts that are kept"):
        step.place_again()


def test_a_file_that_makes_no_sense_is_explained(model: ecad.Model):
    a, peg = model.parts["box"], model.parts["peg"]
    third = box(model, "Third", (4, 4, 4))

    def problems(**change: Any) -> list[str]:
        file = model.file.model_dump(mode="json", exclude_none=True)
        step = {"id": "c", "name": "C", "kind": "combine", "part": "box"}
        step |= {"operation": "join", "others": [{"part": "peg"}], **change}
        file["documents"][0]["steps"] += [step, *change.pop("more", [])]
        step.pop("more", None)
        return [it.message for it in format.check(EcadFile.model_validate(file))]

    assert problems() == []
    assert "itself" in problems(others=[{"part": a.id}])[0]
    assert "twice" in problems(others=[{"part": peg.id}] * 2)[0]
    assert 'no part "pegs"' in problems(others=[{"part": "pegs"}])[0]
    later = {"id": "f", "name": "F", "kind": "fillet", "part": "peg"}
    later |= {"groups": [{"edges": ["peg-slab/p1"], "radius": 1}]}
    assert 'Build on part "box"' in problems(more=[later])[0]
    again = {"id": "d", "name": "D", "kind": "combine", "part": third.id}
    again |= {"operation": "join", "others": [{"part": "peg"}]}
    assert 'Use part "box"' in problems(more=[again])[0]


def test_arguments_are_checked_before_anything_is_added(model: ecad.Model):
    a, peg = model.parts["box"], model.parts["peg"]
    for wrong in (
        lambda: a.combine(a),
        lambda: a.combine([]),
        lambda: a.combine(peg, cast("Any", "add")),
        lambda: a.combine(peg, "cut", keep_lines=True),
    ):
        with pytest.raises(ValueError):
            wrong()
    assert not model.combines


def test_what_was_built_on_it_goes_with_the_step(model: ecad.Model):
    a, peg = model.parts["box"], model.parts["peg"]
    step = a.combine(peg)
    a.fillet("box-slab/p1", 1, name="Own")
    a.fillet("peg-slab/p1", 1, name="On peg")
    assert step.dependents == ["on-peg"]
    # Without the peg there is nothing to combine.
    assert model.steps["peg-slab"].dependents == ["combine-1", "on-peg"]
    home = model.file.documents[0]
    assert removing.plan(home, parts={"box"}).back == ["peg"]
    assert removing.plan(home, parts={"peg"}).back == []


def test_a_copy_has_its_own_of_what_was_used_up(model: ecad.Model):
    a = model.parts["box"]
    a.combine(model.parts["peg"])
    a.fillet("peg-slab/p1", 1)
    made = model.documents["test"].duplicate_parts([a], (50, 0, 0))
    assert model.problems == []
    copy = made.parts["box"]
    assert copy.volume == close(a.volume)
    assert made.parts["peg"].used_by
    assert copy.moved == (50, 0, 0)
    model.extrudes["peg-slab"].resize(20)
    assert copy.volume > a.volume + 1


def test_copies_in_other_documents_go_on(model: ecad.Model):
    model.add_document("Other")
    whole = model.insert_part("box", document="other", name="Whole")
    peg = model.insert_part("peg", document="other", name="Pin")
    model.parts["box"].combine(model.parts["peg"])
    assert model.problems == []
    assert whole.volume == close(4320)
    assert peg.volume == close(480)  # As it was when it was used up.
    whole.fillet(whole.called("peg-slab/p1"), 1)
    peg.move((0, 0, 8))
    whole.combine(peg, "cut", keep=True)
    assert model.problems == []


def test_what_changed_is_said(model: ecad.Model):
    old = model.file.model_copy(deep=True)
    peg = model.parts["peg"]
    peg.move((1, 0, 0))
    peg.move((-1, 0, 0))
    step = model.parts["box"].combine(peg, "cut")
    [change] = compare(old, model.file)
    assert change.text == (
        'Added combine "Combine 1", which cuts part peg out of part box.'
    )
    old = model.file.model_copy(deep=True)
    step.keep, step.operation = True, "join"
    assert {it.text for it in compare(old, model.file)} == {
        'Combine "Combine 1" now keeps the parts that it uses.',
        'Operation of combine "Combine 1" changed from cut to join.',
    }


def test_only_what_is_there_is_exported(model: ecad.Model, tmp_path: Any):
    from build123d import import_step

    model.parts["box"].combine(model.parts["peg"])
    path = model.export(tmp_path / "all.step")
    assert import_step(str(path)).volume == close(4320)
    assert model.overlaps() == []


def test_what_was_built_on_it_follows_when_it_is_kept_after_all(model: ecad.Model):
    a, peg = model.parts["box"], model.parts["peg"]
    arm = box(model, "Arm", (30, 4, 4))
    peg.move((3, 0, 5))
    step = a.combine(peg)
    top = a.add_sketch("Dimple outline", on="peg-slab/top")
    top.circle(1, at=(13, 10))
    a.cut(top, 2, name="Dimple")
    a.fillet("peg-slab/l1 & peg-slab/top", 0.5, name="Soft")
    note = a.add_note("Look", "peg-slab/top")
    model.add_rigid("Pin", a, arm, ("peg-slab/top", "arm-slab/bottom"))
    text, volume, at = format.to_text(model.file), a.volume, arm.moved
    for _ in range(2):
        step.keep = True
        assert model.problems == []
        assert (a.volume, arm.moved) == (close(volume), close(at))
        assert note.on.name == "combine-1/from(peg-slab/top)"
        step.keep = False
        assert format.to_text(model.file) == text
    step.keep = True
    peg.move((50, 0, 0))
    assert arm.moved == close(at)  # It is on the box, not on the peg.
    assert model.problems == []
    # The peg's own face isn't on the box.
    with pytest.raises(ValueError, match="is on part"):
        model.add_rigid("Two", a, arm, (peg.face("peg-slab/top"), "arm-slab/top"))


def test_what_was_built_on_a_part_is_flagged_when_it_is_left_out(model: ecad.Model):
    a, peg = model.parts["box"], model.parts["peg"]
    pin = box(model, "Pin", (4, 4, 40), at=(2, 2))
    step = a.combine([peg, pin])
    for name, on in ("On peg", "peg-slab/top"), ("On pin", "pin-slab/top"):
        a.add_sketch(name, on=on).circle(1, at=(4, 4))
    step.use(peg)
    [problem] = model.problems
    assert "on-pin" in problem.where


def test_several_parts_count_together(model: ecad.Model):
    a, peg = model.parts["box"], model.parts["peg"]
    around = box(model, "Around", (60, 60, 60), at=(-20, -20))
    inside = box(model, "Inside", (2, 2, 20), at=(9, 9))
    for others in ([around, peg], [peg, around]):
        step = a.combine(others, "intersect")
        assert (model.problems, a.volume) == ([], close(160))
        step.remove()
    for others in ([peg, inside], [inside, peg]):
        for operation, volume in ("cut", 3840), ("join", 4320):
            step = a.combine(others, cast(Combining, operation))
            assert (model.problems, a.volume) == ([], close(volume))
            step.remove()
    a.combine(around, "intersect")
    assert "changes nothing" in said(model)[0]


def test_what_was_grounded_holds_the_whole(model: ecad.Model):
    a, peg = model.parts["box"], model.parts["peg"]
    last = box(model, "Last", (4, 4, 4))
    peg.grounded = True
    step = last.combine(peg)
    assert (a.grounded, last.grounded) == (False, True)
    last.grounded = False
    assert not last.grounded
    step.remove()
    assert peg.grounded
