"""Rigid groups, which hold parts together as one: file, Python, merging and the app."""

import math
from collections.abc import Sequence
from pathlib import Path

import pytest
from dormant import dormant
from test_dragging import Hand, places
from test_gltf import Glb

import everydaycad as ecad
from everydaycad import format
from everydaycad.api import Part
from everydaycad.changes import compare
from everydaycad.format import Stuck, to_text
from everydaycad.versions import merge

close = pytest.approx


def machine() -> ecad.Model:
    """A base with a shaft that turns on it, and a gear, a key and a lid that nothing
    holds."""
    model = ecad.new("Machine")
    model.set_variable("width", 20)
    for at, name in enumerate(("Base", "Shaft", "Gear", "Key", "Lid")):
        part = model.add_part(name)
        sketch = part.add_sketch(f"{name} outline")
        sketch.rectangle("width", 10, at=(60 * at, 0))
        part.extrude(sketch, 3, name=f"{name} plate")
    base, shaft, *_ = model.parts.values()
    model.add_revolute("Pin", base, shaft, at=(60, 0, 0), direction=(0, 0, 1))
    return model


def those(model: ecad.Model, *names: str) -> list[Part]:
    return [model.parts[name] for name in names]


def apart(first: Part, second: Part) -> list[float]:
    """Where three spots on the second part are, seen from the first one."""
    by = second._placing.then(first._placing.undone)
    spots = [(0.0, 0, 0), (100, 0, 0), (0, 100, 0)]
    return [each for spot in spots for each in by.point(spot)]


def test_what_turns_one_part_turns_all_of_them():
    model = machine()
    shaft, gear, key = those(model, "Shaft", "Gear", "Key")
    gear.turn(30, "X")
    gear.move((0, 0, 5))
    was = [apart(shaft, it) for it in (gear, key)]
    group = model.add_rigid_group("Wheel", [shaft, gear, key])
    assert (group.id, [it.id for it in group.parts]) == (
        "wheel",
        ["shaft", "gear", "key"],
    )
    for angle in (90, 200, 777):
        model.joints["Pin"].drive(angle=angle)
        assert model.joints["Pin"].angle == close((angle + 180) % 360 - 180)
        assert [apart(shaft, it) for it in (gear, key)] == [
            close(it, abs=1e-6) for it in was
        ]
    x, y, _ = key._placing.point((180, 0, 0))  # 120 mm from the pin.
    turn = math.radians(777)
    assert (x, y) == close((60 + 120 * math.cos(turn), 120 * math.sin(turn)))
    assert not model.problems


def test_moving_or_dragging_one_takes_the_others_along():
    model = machine()
    gear, key, lid = those(model, "Gear", "Key", "Lid")
    model.add_rigid_group("Loose ones", [key, gear])
    was = apart(gear, key)
    gear.move((10, 3, 0))
    key.turn(40, "Y")
    assert key.drag((180, 0, 0), (190, 5, 20)) == close(0)
    assert apart(gear, key) == close(was, abs=1e-6)
    assert gear.moved != (0, 0, 0)
    assert lid.moved == (0, 0, 0)
    gear.put_back()
    assert apart(gear, key) == close(was, abs=1e-6)
    assert key.moved == close((0, 0, 0), abs=1e-6)


def test_a_part_that_a_joint_holds_can_be_pulled_by_any_of_its_group():
    model = machine()
    shaft, gear, key = those(model, "Shaft", "Gear", "Key")
    model.add_rigid_group("Wheel", [gear, shaft, key])
    was = apart(shaft, key)
    turn = math.radians(50)
    goal = (60 + 120 * math.cos(turn), 120 * math.sin(turn), 0)
    assert key.drag((180, 0, 0), goal) == close(0, abs=0.01)
    assert model.joints["Pin"].angle == close(50, abs=0.01)
    assert apart(shaft, key) == close(was, abs=1e-6)
    with pytest.raises(Stuck, match='Part "key" can\'t go there'):
        key.move((0, 0, 5))


def test_a_new_size_moves_nothing():
    model = machine()
    shaft, gear = those(model, "Shaft", "Gear")
    model.add_rigid_group("Wheel", [shaft, gear])
    model.joints["Pin"].drive(angle=70)
    was = apart(shaft, gear), gear.moved, gear.turned
    model.set_variable("width", 35)
    assert (apart(shaft, gear), gear.moved, gear.turned) == was
    assert not model.rebuild().problems


def test_joints_on_any_of_its_parts_hold_the_whole_group():
    """A bar on two pins, each on another part of the same group."""
    model = machine()
    base, shaft, gear, key = those(model, "Base", "Shaft", "Gear", "Key")
    model.add_rigid_group("Wheel", [shaft, gear])
    model.add_revolute("Far pin", gear, key, at=(120, 0, 0), direction=(0, 0, 1))
    assert model.documents["machine"].loose().count == 2
    model.joints["Far pin"].drive(angle=30)
    model.joints["Pin"].drive(angle=-45)
    assert model.joints["Far pin"].angle == close(30)
    model.add_rigid_group("Still", [base, key])
    # Two hinges between two bodies: they can't turn any more.
    assert model.documents["machine"].loose().count == 0


def test_groups_that_share_a_part_hold_together():
    model = machine()
    shaft, gear, key, lid = those(model, "Shaft", "Gear", "Key", "Lid")
    model.add_rigid_group("One", [shaft, gear])
    model.add_rigid_group("Two", [key, lid])
    was = lid.moved
    model.joints["Pin"].drive(angle=20)
    assert lid.moved == was
    bridge = model.add_rigid_group("Bridge", [gear, key])
    then = apart(shaft, lid)
    model.joints["Pin"].drive(angle=100)
    assert apart(shaft, lid) == close(then, abs=1e-6)
    assert lid.moved != was
    bridge.parts = [gear, shaft]
    was = lid.moved
    model.joints["Pin"].drive(angle=0)
    assert lid.moved == was


def test_a_group_with_a_grounded_part_stays():
    model = machine()
    base, shaft, gear, lid = those(model, "Base", "Shaft", "Gear", "Lid")
    model.add_rigid_group("Frame", [lid, base])
    model.add_revolute("Top pin", lid, gear, at=(120, 0, 0), direction=(0, 0, 1))
    assert format.staying(model.file.documents[0]) == {"base", "lid"}
    assert not lid.grounded  # That says only what is said about the part itself.
    model.joints["Top pin"].drive(angle=60)
    assert (lid.moved, base.moved) == ((0, 0, 0), (0, 0, 0))
    lid.move((7, 0, 0))  # By hand it goes, with all that hangs on it.
    assert (base.moved, shaft.moved) == (close((7, 0, 0)), close((7, 0, 0)))
    assert model.joints["Top pin"].angle == close(60)
    shaft.grounded = True
    base.grounded = False
    model.joints["Pin"].drive(angle=90)
    assert shaft.moved == close((7, 0, 0))
    assert base.turned
    assert lid.turned


def test_a_joint_inside_a_group_waits():
    model = machine()
    base, shaft, gear = those(model, "Base", "Shaft", "Gear")
    pin = model.joints["Pin"]
    pin.drive(angle=25)
    group = model.add_rigid_group("Frame", [base, shaft])
    assert pin.angle == close(25)
    assert not model.problems
    with pytest.raises(Stuck, match='rigid group "Frame" holds both parts'):
        pin.drive(angle=30)
    assert model.documents["machine"].loose().count == 0
    pin.limits = (0, 10)
    [problem] = model.problems
    assert problem.where.endswith("/joints/pin")
    assert "outside its limits" in problem.message
    pin.limits = None
    group.remove()
    pin.drive(angle=30)
    assert shaft.turned
    model.add_rigid_group("Frame", [base, shaft, gear])
    count = len(model.joints)
    with pytest.raises(ValueError, match=r'rigid group "Frame".*Nothing was added'):
        model.add_revolute("New", shaft, gear, at=(0, 0, 0), direction=(0, 0, 1))
    assert len(model.joints) == count


def test_a_motion_link_on_a_joint_inside_a_group_says_why_it_rests():
    model = machine()
    base, shaft, gear = those(model, "Base", "Shaft", "Gear")
    model.add_revolute("Axle", base, gear, at=(120, 0, 0), direction=(0, 0, 1))
    pin, axle = model.joints["Pin"], model.joints["Axle"]
    model.add_motion_link("Gears", pin, axle, 2)
    group = model.add_rigid_group("Frame", [base, shaft])
    [problem] = model.problems
    assert problem.where.endswith("/links/gears")
    assert '"Frame"' in problem.message
    axle.drive(angle=40)
    group.remove()
    assert not model.problems


@pytest.mark.parametrize("ratio", [50, dormant(-200)])
def test_a_gear_on_a_shaft_keeps_up_at_a_high_ratio(ratio: float):
    """With a rigid joint in place of the group it falls behind here."""
    model = machine()
    base, shaft, gear, key = those(model, "Base", "Shaft", "Gear", "Key")
    model.add_revolute("Axle", base, gear, at=(120, 0, 0), direction=(0, 0, 1))
    pin, axle = model.joints["Pin"], model.joints["Axle"]
    model.add_motion_link("Gears", pin, axle, ratio)
    model.add_rigid_group("Wheel", [gear, key])
    was = apart(gear, key)
    for angle in range(5, 65, 5):
        turn = math.radians(angle)
        goal = (60 + 10 * math.cos(turn), 10 * math.sin(turn), 0)
        spot = shaft._placing.point((70, 0, 0))
        assert shaft.drag(spot, goal) < 0.1
    assert axle.angle == close(ratio * (pin.angle or 0), abs=0.1)
    assert apart(gear, key) == close(was, abs=1e-6)


def test_a_relationship_works_on_a_group():
    model = machine()
    base, gear, key = those(model, "Base", "Gear", "Key")
    model.add_rigid_group("Pair", [gear, key])
    was = apart(gear, key)
    tops = base.face("base-plate/top"), key.face("key-plate/bottom")
    model.add_align("On top", base, key, tops)
    assert key.moved[2] == close(3)
    assert apart(gear, key) == close(was, abs=1e-6)
    assert not model.problems


@pytest.mark.parametrize(
    ("names", "message"),
    [
        (["Gear"], "at least two"),
        (["Gear", "Gear"], "at least two"),
        ([], "at least two"),
    ],
)
def test_what_can_not_be_a_group(names: Sequence[str], message: str):
    model = machine()
    text = to_text(model.file)
    with pytest.raises(ValueError, match=message):
        model.add_rigid_group("No", those(model, *names))
    assert to_text(model.file) == text


def test_parts_of_two_documents_can_not_be_one_group():
    model = machine()
    other = model.add_part("Stranger", document=model.add_document("Other"))
    with pytest.raises(ValueError, match="same document"):
        model.add_rigid_group("No", [model.parts["Gear"], other])


def test_a_file_with_a_wrong_group_opens_and_says_so():
    model = machine()
    group = model.add_rigid_group("Pair", those(model, "Gear", "Key"))
    for parts, said in (
        (["gear", "keyy"], 'Did you mean "key"'),
        (["gear"], "two"),
        (["gear", "gear"], "gear"),
    ):
        group.data.parts = parts
        assert any(
            "/rigid_groups/pair" in it.where and said in it.message
            for it in model.problems
        )
        model.joints["Pin"].drive(angle=10)  # The rest still works.


def test_saving_and_leaving_out(tmp_path: Path):
    model = machine()
    text = to_text(model.file)
    assert "rigid_groups" not in text
    group = model.add_rigid_group("Pair", those(model, "Gear", "Key"), note="Glued")
    model.save(tmp_path / "it.ecad.json")
    again = ecad.open(tmp_path / "it.ecad.json").rigid_groups["Pair"]
    assert (again.note, [it.id for it in again.parts]) == ("Glued", ["gear", "key"])
    group.remove()
    assert to_text(model.file) == text
    with pytest.raises(ValueError, match="any more"):
        group.rename("Gone")


def test_a_group_loses_the_parts_that_go():
    model = machine()
    gear, key, lid = those(model, "Gear", "Key", "Lid")
    group = model.add_rigid_group("Three", [gear, key, lid])
    assert key.remove("remove").rigid_groups == []
    assert [it.id for it in group.parts] == ["gear", "lid"]
    assert lid.remove("remove").rigid_groups == ["three"]
    assert not model.rigid_groups
    assert model.file.documents[0].rigid_groups is None
    assert not model.problems


def test_a_copy_of_a_document_has_groups_of_its_own():
    model = machine()
    model.add_rigid_group("Pair", those(model, "Gear", "Key"))
    copy = model.documents["machine"].duplicate()
    [group] = copy.rigid_groups.values()
    assert group.id != "pair"
    assert {it.id for it in group.parts} <= {*copy.parts}
    assert not model.problems


def test_changes_say_groups_in_words():
    before, after = machine(), machine()
    group = after.add_rigid_group("Pair", those(after, "Gear", "Key"))
    [said] = [str(it) for it in compare(before.file, after.file)]
    assert said == 'Added rigid group "Pair", which holds gear and key together.'
    before = ecad.Model(after.file.model_copy(deep=True))
    group.parts = those(after, "Key", "Lid", "Gear")
    [said] = [str(it) for it in compare(before.file, after.file)]
    assert said == 'Rigid group "Pair" now holds lid.'


def test_both_sides_can_add_a_group_or_change_one():
    base, ours, theirs = machine(), machine(), machine()
    ours.add_rigid_group("Pair", those(ours, "Gear", "Key"))
    theirs.add_rigid_group("Pair", those(theirs, "Key", "Lid"))
    file, conflicts = merge(base.file, ours.file, theirs.file)
    assert file
    assert not conflicts
    groups = {it.id: it.parts for it in file.documents[0].rigid_groups or []}
    assert groups == {"pair": ["key", "lid"], "pair-2": ["gear", "key"]}


def test_a_group_and_a_move_of_one_of_its_parts_clash():
    """Put together, the group would hold its parts in a way that nobody asked for."""
    base, ours, theirs = machine(), machine(), machine()
    ours.add_rigid_group("Pair", those(ours, "Gear", "Key"))
    theirs.parts["Gear"].move((5, 0, 0))
    _, conflicts = merge(base.file, ours.file, theirs.file)
    assert conflicts
    theirs.parts["Key"].move((5, 0, 0))  # Both the same way is fine.
    file, conflicts = merge(base.file, ours.file, theirs.file)
    assert file
    assert not conflicts


def test_a_group_is_one_thing_in_gltf(tmp_path: Path):
    model = machine()
    model.add_rigid_group("Wheel", those(model, "Shaft", "Gear"))
    model.export(tmp_path / "it.glb")
    glb = Glb(tmp_path / "it.glb")
    assert glb.children("base") == ["shaft"]
    assert glb.children("shaft") == ["gear"]


def test_the_app_drags_a_group():
    model = machine()
    model.add_rigid_group("Wheel", those(model, "Gear", "Shaft"))
    hand = Hand(model)
    hand.hold("gear", (120, 0, 0))
    found = places(hand.pull(ray={"from": [60, 500, 300], "way": [0, 0, -2]}))
    gear, shaft = found["gear"], found["shaft"]
    assert gear and gear.turned and shaft and shaft.turned
    assert gear.turned.angle == close(90, abs=0.01)
    assert shaft.turned.angle == close(90, abs=0.01)
    model = machine()
    model.add_rigid_group("Still", those(model, "Base", "Lid"))
    model.add_rigid_group("Free", those(model, "Gear", "Key"))
    looked = Hand(model).look()
    assert (looked.grounded, looked.freedoms) == (["base", "lid"], 1 + 6)
    assert looked.loose == ["shaft", "gear", "key"]
