"""Parts that are copies of a part in the same document, and the order that needs."""

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

import everydaycad as ecad
from everydaycad import format
from everydaycad import rebuild as module
from everydaycad.apart import rename
from everydaycad.api import Extrude
from everydaycad.format_types import DistanceExtent, EcadFile, Insert
from everydaycad.memory import Memory
from everydaycad.merge import merge
from everydaycad.order import Order
from everydaycad.rebuild import Rebuild, rebuild

BLOCK = 20 * 10 * 5


def add_block(model: ecad.Model, name: str, x: float = 0) -> ecad.Part:
    """20 by 10 by 5 mm, from x on."""
    part = model.add_part(name)
    sketch = part.add_sketch(f"{name} outline")
    sketch.rectangle(20, 10, at=(x, 0))
    part.extrude(sketch, 5, name=f"{name} body")
    return part


def put_on(
    part: ecad.Part, on: str, name: str, at: tuple[float, float] = (5, 5)
) -> Extrude:
    """A pin of 2 mm thick and 3 mm high on a face, which can be one of another part."""
    drawn = part.add_sketch(f"{name} outline", on=on)
    drawn.circle(2, at=at)
    return part.extrude(drawn, 3, name=name)


def copied(model: ecad.Model) -> ecad.Model:
    return ecad.Model(model.file.model_copy(deep=True))


def names_of(built: Rebuild, part: str) -> list[list[str]]:
    return [*built.parts[part].names.values()]


@pytest.fixture
def model() -> ecad.Model:
    model = ecad.new("Bench")
    add_block(model, "Arm")
    return model


# Following


def test_a_copy_follows_what_its_original_gets_later(model: ecad.Model):
    arm = model.parts["arm"]
    copy = model.insert_part(arm)
    assert (copy.id, copy.name) == ("arm-2", "Arm 2")
    assert copy.original is not None
    assert copy.original.id == "arm"
    assert [it.id for it in arm.copies] == ["arm-2"]
    # These steps come after the copy in the list.
    put_on(arm, "arm-body/top", "Pin")
    arm.fillet("arm-body/p1", 2, name="Soft")
    assert model.problems == []
    assert copy.volume == pytest.approx(arm.volume)
    assert copy.size == pytest.approx((20, 10, 8))
    assert copy.called("pin/top") in {it.name for it in copy.faces}


def test_the_copy_keeps_steps_of_its_own(model: ecad.Model):
    arm = model.parts["arm"]
    copy = model.insert_part(arm)
    copy.fillet(copy.called("arm-body/p1"), 2, name="Soft")
    own = copy.volume - BLOCK
    put_on(copy, copy.called("arm-body/top"), "Pin")
    assert arm.volume == pytest.approx(BLOCK)
    more = put_on(arm, "arm-body/top", "Peg", at=(14, 5))
    peg = arm.volume - BLOCK
    assert model.problems == []
    assert copy.volume == pytest.approx(BLOCK + own + 2 * peg)
    more.remove()
    assert model.problems == []
    assert copy.volume == pytest.approx(BLOCK + own + peg)


def test_a_copy_of_a_copy_has_what_both_got(model: ecad.Model):
    arm = model.parts["arm"]
    second = model.insert_part(arm)
    third = model.insert_part(second)
    put_on(second, second.called("arm-body/top"), "Pin")
    put_on(arm, "arm-body/bottom", "Foot", at=(14, -5))
    assert model.problems == []
    pin = second.volume - arm.volume
    assert pin > 0
    assert third.volume == pytest.approx(second.volume)
    assert {"arm-3/pin/top", "arm-3/arm-2/foot/top"} <= {it.name for it in third.faces}


def test_the_original_can_come_later_in_the_list(model: ecad.Model):
    copy = model.insert_part("arm")
    put_on(copy, copy.called("arm-body/top"), "Pin")
    [home] = model.file.documents
    home.parts.reverse()
    first = [it for it in home.steps if it.part == copy.id]
    home.steps[:] = [*first, *(it for it in home.steps if it.part != copy.id)]
    again = copied(model)
    assert again.problems == []
    assert again.parts["arm-2"].volume == pytest.approx(copy.volume)


# Every step sees the parts as they are at its place in the list


def test_other_parts_are_seen_as_they_were_in_the_list(model: ecad.Model):
    """The copy lets the last step of the arm be built early, but what comes before that
    in the list still doesn't see it."""
    arm = model.parts["arm"]
    model.insert_part(arm)
    lid = model.add_part("Lid")
    outline = lid.add_sketch("Lid outline", on="XY")
    outline.circle(2, at=(10, 5))
    lid.extrude(outline, up_to="arm-body/top", name="Lid body")
    top = arm.add_sketch("Cut outline", on="arm-body/top")
    top.rectangle(20, 10)
    arm.cut(top, 1, name="Cut")
    assert model.problems == []
    assert arm.size[2] == pytest.approx(4)
    assert lid.size[2] == pytest.approx(5)


def test_two_parts_can_use_each_other_if_no_copy_needs_itself(model: ecad.Model):
    """The arm uses the copy of a lid, which was built on the arm before that."""
    arm = model.parts["arm"]
    lid = model.add_part("Lid")
    put_on(lid, "arm-body/top", "Knob")  # is a part of its own
    copy = model.insert_part(lid)
    assert model.problems == []
    drawn = arm.add_sketch("Pin outline", on="arm-body/top")
    drawn.circle(2, at=(5, 5))
    arm.extrude(drawn, up_to=copy.called("knob/top"), name="Pin")
    assert model.problems == []
    assert Order(model.file).in_circles == frozenset()
    assert arm.volume > BLOCK


def test_the_order_is_that_of_the_list_unless_a_copy_needs_another(model: ecad.Model):
    add_block(model, "Lid", 30)
    order = Order(model.file)
    assert order.building() == [*range(len(order.steps))]
    model.insert_part("arm")
    put_on(model.parts["lid"], "lid-body/top", "Knob")
    put_on(model.parts["arm"], "arm-body/top", "Pin")
    order = Order(model.file)
    assert [order.steps[it].id for it in order.building()] == [
        *("arm-outline", "arm-body", "lid-outline", "lid-body"),
        *("pin-outline", "pin", "arm-2", "knob-outline", "knob"),
    ]


# Circles


def through_a_sketch(model: ecad.Model, copy: ecad.Part) -> None:
    put_on(model.parts["arm"], copy.called("arm-body/top"), "Pin")


def through_a_combine(model: ecad.Model, copy: ecad.Part) -> None:
    copy.move((10, 0, 0))
    model.parts["arm"].combine(copy, name="Pin")


def through_a_kept_part(model: ecad.Model, copy: ecad.Part) -> None:
    copy.move((10, 0, 0))
    model.parts["arm"].combine(copy, "cut", keep=True, name="Pin")


def through_an_edge(model: ecad.Model, copy: ecad.Part) -> None:
    arm = model.parts["arm"]
    drawn = arm.add_sketch("Pin outline", on="arm-body/top")
    drawn.circle(2, at=(5, 5))
    drawn.project(copy.called("arm-body/l1 & arm-body/top"))
    arm.extrude(drawn, 3, name="Pin")


def through_a_face_to_reach(model: ecad.Model, copy: ecad.Part) -> None:
    arm = model.parts["arm"]
    drawn = arm.add_sketch("Pin outline", on="XY")
    drawn.circle(2, at=(5, 5))
    arm.extrude(drawn, up_to=copy.called("arm-body/top"), name="Pin")


def through_a_plane(model: ecad.Model, copy: ecad.Part) -> None:
    plane = model.add_plane("Level", on=copy.called("arm-body/top"), offset=1)
    put_on(model.parts["arm"], plane.plane, "Pin")


@pytest.mark.parametrize(
    "build",
    [
        through_a_sketch,
        through_a_combine,
        through_a_kept_part,
        through_an_edge,
        through_a_face_to_reach,
        through_a_plane,
    ],
)
def test_a_copy_that_its_original_needs_is_refused(
    model: ecad.Model, build: Callable[[ecad.Model, ecad.Part], object]
):
    copy = model.insert_part("arm")
    build(model, copy)
    [problem, *others] = format.check(model.file)
    assert others == []
    assert problem.where == "documents/bench/steps/arm-2/original"
    assert problem.message == (
        '"Arm 2" can\'t be a copy of "Arm", as neither could be built first: "Arm" '
        'needs "Arm 2" for "Pin".'
    )
    built = rebuild(model.file)
    assert set(built.parts) == {"arm"}
    assert built.parts["arm"].shape.volume == pytest.approx(BLOCK)


def test_a_circle_by_way_of_others_says_the_way(model: ecad.Model):
    copy = model.insert_part("arm")
    lid = add_block(model, "Lid", 30)
    lid_copy = model.insert_part(lid)
    drawn = lid.add_sketch("Knob outline", on=copy.called("arm-body/top"))
    drawn.rectangle(25, 5, at=(10, 0))
    lid.extrude(drawn, 3, name="Knob")
    put_on(model.parts["arm"], lid_copy.called("lid-body/top"), "Pin")
    first, second = format.check(model.file)
    assert (first.where[-14:], second.where[-14:]) == (
        "arm-2/original",
        "lid-2/original",
    )
    assert first.message.endswith(
        'first: "Arm" needs "Lid 2" for "Pin", and "Lid 2" is a copy of "Lid", and '
        '"Lid" needs "Arm 2" for "Knob".'
    )


def test_another_original_is_refused_if_it_needs_the_copy(model: ecad.Model):
    copy = model.insert_part("arm")
    last = model.insert_part(copy)
    lid = add_block(model, "Lid", 30)
    insert = model.inserts[copy.id]
    with pytest.raises(ValueError, match='"Arm 3" is a copy of "Arm 2"'):
        insert.original = last
    with pytest.raises(ValueError, match="copy of itself"):
        insert.original = copy
    insert.original = lid
    assert model.problems == []
    assert last.size == copy.size == lid.size


def test_what_a_step_can_pick_instead_never_goes_in_circles(model: ecad.Model):
    arm = model.parts["arm"]
    copy = model.insert_part(arm)
    add_block(model, "Lid", 30)
    lid_copy = model.insert_part("lid")
    put_on(arm, "arm-body/top", "Pin")
    model.sketches["pin-outline"].data.on = "arm-body/l9"
    [problem, *_] = [it for it in rebuild(model.file).problems if it.choices]
    parts = {choice.part for choice in problem.choices}
    assert parts == {"arm", "lid", lid_copy.id}
    assert copy.id not in parts


# When something is wrong with the original


def test_the_original_can_be_used_up(model: ecad.Model):
    arm = model.parts["arm"]
    copy = model.insert_part(arm)
    lid = add_block(model, "Lid", 15)
    lid.combine(arm, name="Join")
    assert model.problems == []
    assert "arm" not in rebuild(model.file).parts
    assert copy.volume == pytest.approx(BLOCK)
    # The other way round, the original gets something that needs the copy.
    again = model.insert_part(lid)
    assert again.volume == pytest.approx(lid.volume)
    assert "lid-2/arm-body/l4" in {it.name for it in again.faces}


def test_a_copy_can_use_up_its_original(model: ecad.Model):
    copy = model.insert_part("arm")
    copy.move((10, 0, 0))
    copy.combine(model.parts["arm"], name="Join")
    assert model.problems == []
    assert copy.volume == pytest.approx(1.5 * BLOCK)


def test_a_broken_step_of_the_original_is_left_out_of_the_copy(model: ecad.Model):
    arm = model.parts["arm"]
    copy = model.insert_part(arm)
    put_on(arm, "arm-body/top", "Pin")
    model.sketches["pin-outline"].data.on = "arm-body/l9"
    built = rebuild(model.file)
    assert built.parts[copy.id].shape.volume == pytest.approx(BLOCK)
    with pytest.raises(ecad.BuildError):
        _ = copy.volume


def test_a_copy_of_nothing_says_so(model: ecad.Model):
    empty = model.add_part("Empty")
    model.insert_part(empty)
    [problem] = model.problems
    assert problem.message.startswith('"Empty" has no shape')


# Taking things out


def test_deleting_an_original_takes_its_copies_along(model: ecad.Model):
    arm = model.parts["arm"]
    copy = model.insert_part(arm)
    lid = add_block(model, "Lid", 30)
    # Only the copy uses this sketch of the arm, so it doesn't stay.
    extra = arm.add_sketch("Extra", on="XY")
    extra.circle(2, at=(5, 5))
    copy.cut(extra, name="Hole")
    put_on(lid, copy.called("arm-body/top"), "Knob", at=(35, 5))
    model.add_rigid("Bolt", copy, lid, on=(copy.called("arm-body/p1"), "lid-body/p1"))
    named = 'part "arm-2"(?! in document)'
    with pytest.raises(ValueError, match=named):
        arm.remove()
    kept = copied(model)
    removed = arm.remove("remove")
    assert removed.parts == ["arm", "arm-2"]
    assert removed.joints == ["bolt"]
    assert removed.freed == []
    assert sorted(removed.steps) == sorted(
        ["arm-outline", "arm-body", "arm-2", "extra", "hole", "knob-outline", "knob"]
    )
    assert [*model.steps] == ["lid-outline", "lid-body"]
    assert model.problems == []
    removed = kept.parts["arm"].remove("keep")
    assert removed.freed == ["extra"]
    assert "documents/bench/steps/arm-2/original" in {it.where for it in removed.broken}


# Copies of copies, new ids and merging


def test_a_duplicated_document_has_copies_of_its_own_parts(model: ecad.Model):
    copy = model.insert_part("arm")
    last = model.insert_part(copy)
    copy.fillet(copy.called("arm-body/p1"), 2, name="Soft")
    last.fillet(last.called(copy.called("arm-body/p2")), 1, name="Softer")
    other = model.documents["bench"].duplicate()
    assert model.problems == []
    steps = {it.id: it for it in other.data.steps}
    inserts = [it for it in other.data.steps if isinstance(it, Insert)]
    ids = [it.id for it in other.data.parts]
    assert [it.original for it in inserts] == ids[:2]
    model.extrudes["arm-body"].data.extent = DistanceExtent(kind="distance", distance=9)
    volumes = [model.parts[id].volume for id in ids]
    assert volumes[0] == pytest.approx(BLOCK)
    [own] = [it for it in steps if it.startswith("arm-body-")]
    model.extrudes[own].data.extent = DistanceExtent(kind="distance", distance=9)
    assert model.problems == []
    assert model.parts[ids[2]].volume == pytest.approx(last.volume)


def test_duplicating_with_joints_makes_parts_of_their_own(model: ecad.Model):
    arm = model.parts["arm"]
    copy = model.insert_part(arm)
    copy.move((30, 0, 0))
    made = model.documents["bench"].duplicate_parts([arm, copy], (0, 40, 0))
    own, follower = made.parts["arm"], made.parts["arm-2"]
    assert own.original is None
    assert follower.original is not None
    assert follower.original.id == "arm"
    put_on(arm, "arm-body/top", "Pin")
    assert model.problems == []
    assert own.volume == pytest.approx(BLOCK)
    assert follower.volume == pytest.approx(arm.volume)


def test_names_follow_what_gets_another_id(model: ecad.Model):
    arm = model.parts["arm"]
    copy = model.insert_part(arm)
    last = model.insert_part(copy)
    copy.fillet(copy.called("arm-body/p1"), 2, name="Soft")
    last.fillet(last.called(copy.called("arm-body/p2")), 1, name="Softer")
    here = ("documents", "bench")
    rename(
        model.file,
        {
            (*here, "parts", "arm"): "rod",
            (*here, "parts", "arm-2"): "left",
            (*here, "steps", "arm-2"): "left",
            (*here, "steps", "arm-body"): "rod-body",
            (*here, "steps", "arm-outline", "points", "p1"): "p71",
        },
    )
    assert model.fillets["soft"].edges == ["left/rod-body/p71"]
    assert model.fillets["softer"].edges == ["arm-3/left/rod-body/p2"]
    assert copied(model).problems == []


def test_changes_to_the_original_and_to_the_copy_are_combined(model: ecad.Model):
    copy = model.insert_part("arm")
    ours, theirs = copied(model), copied(model)
    put_on(ours.parts["arm"], "arm-body/top", "Pin")
    theirs.parts[copy.id].fillet(copy.called("arm-body/p2"), 2, name="Soft")
    merged, conflicts = merge(model.file, ours.file, theirs.file)
    assert conflicts == []
    assert merged is not None
    both = ecad.Model(merged)
    assert both.problems == []
    assert "arm-2/pin/top" in {it.name for it in both.parts["arm-2"].faces}


def test_two_changes_that_go_in_circles_together_are_a_choice(model: ecad.Model):
    copy = model.insert_part("arm")
    lid = add_block(model, "Lid", 30)
    ours, theirs = copied(model), copied(model)
    ours.inserts[copy.id].original = lid.id
    put_on(theirs.parts["lid"], copy.called("arm-body/top"), "Knob")
    merged, conflicts = merge(model.file, ours.file, theirs.file)
    assert merged is None
    assert "neither could be built first" in str(conflicts[0])


# Only what changed


def test_only_what_follows_is_built_again(
    model: ecad.Model, monkeypatch: pytest.MonkeyPatch
):
    copy = model.insert_part("arm")
    copy.fillet(copy.called("arm-body/p1"), 2, name="Soft")
    lid = add_block(model, "Lid", 30)
    model.insert_part(lid)
    memory = Memory()
    rebuild(model.file, memory=memory)
    done: list[str] = []
    change = module._Builder._change

    def counted(
        self: module._Builder,
        step: Any,
        key: Any,
        before: Any,
        build: Callable[[Any], Any],
        *more: Any,
    ) -> Any:
        def noted(solid: Any) -> Any:
            done.append(step.id)
            return build(solid)

        return change(self, step, key, before, noted, *more)

    monkeypatch.setattr(module._Builder, "_change", counted)
    again = rebuild(model.file, memory=memory)
    assert done == []
    put_on(model.parts["arm"], "arm-body/top", "Pin", at=(14, 5))
    now = rebuild(model.file, memory=memory)
    assert done == ["pin", "arm-2", "soft"]
    assert now.parts["lid-2"] is again.parts["lid-2"]
    done.clear()
    model.sketches["lid-outline"].rename_shape("l1", "front")
    rebuild(model.file, memory=memory)
    assert not {"arm-2", "soft"} & {*done}


@pytest.mark.parametrize("faces", [60_000, 1])
def test_building_what_changed_gives_the_same_as_from_scratch(
    model: ecad.Model, faces: int, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr("everydaycad.memory.FACES", faces)
    arm = model.parts["arm"]
    memory = Memory()

    def compare() -> None:
        now, fresh = rebuild(model.file, memory=memory), rebuild(model.file)
        assert [str(it) for it in now.problems] == [str(it) for it in fresh.problems]
        assert [*now.parts] == [*fresh.parts]
        for id, solid in fresh.parts.items():
            assert now.parts[id].shape.volume == pytest.approx(solid.shape.volume)
            assert names_of(now, id) == names_of(fresh, id)

    copy = model.insert_part(arm)
    last = model.insert_part(copy)
    compare()
    put_on(arm, "arm-body/top", "Pin")
    compare()
    copy.fillet(copy.called("arm-body/p1"), 2, name="Soft")
    compare()
    lid = add_block(model, "Lid", 15)
    lid.combine(last, name="Join")
    compare()
    model.steps["join"].remove()
    model.inserts[copy.id].original = lid
    compare()
    through_a_combine(model, model.insert_part(arm))
    compare()


# The rest of the file


def test_joints_groups_and_looks_are_those_of_any_part(
    model: ecad.Model, tmp_path: Path
):
    from everydaycad.looks import dressed

    arm = model.parts["arm"]
    arm.material = "brass"
    copy = model.insert_part(arm)
    third = model.insert_part(arm)
    third.move((0, 30, 0))
    model.add_rigid_group("Pair", [copy, third])
    joint = model.add_revolute(
        "Pin", arm, copy, on=("arm-body/p2", copy.called("arm-body/p1"))
    )
    assert model.problems == []
    joint.drive(angle=90)
    put_on(arm, "arm-body/top", "Knob")
    assert model.problems == []
    assert joint.angle == pytest.approx(90)
    assert dressed(model.file)[copy.id].material == "brass"

    model.export(tmp_path / "bench.step")
    text = (tmp_path / "bench.step").read_text()
    assert all(f"'{name}'" in text for name in ("Arm", "Arm 2", "Arm 3"))
    model.export(tmp_path / "bench.glb")
    data = (tmp_path / "bench.glb").read_bytes()
    gltf = json.loads(data[20 : 20 + int.from_bytes(data[12:16], "little")])
    assert {"Arm", "Arm 2", "Arm 3"} <= {node.get("name") for node in gltf["nodes"]}


def test_saving_keeps_it_and_undoing_brings_back_the_old_shape(
    model: ecad.Model, tmp_path: Path
):
    before = format.to_text(model.file)
    assert "needs" not in json.loads(before)
    model.insert_part("arm")
    model.save(tmp_path / "bench.ecad.json")
    again = ecad.open(tmp_path / "bench.ecad.json")
    assert again.problems == []
    assert again.parts["arm-2"].volume == pytest.approx(BLOCK)
    assert "needs" not in json.loads(format.to_text(again.file))


def test_many_copies_are_put_in_order_quickly(model: ecad.Model):
    """So that a pattern can make a lot of them."""
    for number in range(300):
        model.insert_part("arm", name=f"Arm {number + 2}")
    file: EcadFile = model.file
    order = Order(file)
    assert len(order.building()) == len(order.steps) == 302
    assert order.in_circles == frozenset()
    steps = format.all_steps(file.documents[0], format.homes_of(file))
    assert len(steps) == 302 + 300
