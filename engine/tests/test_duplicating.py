"""Copies of parts together with the joints between them."""

import json
import math
from typing import Any

import pytest
from dormant import dormant

import everydaycad as ecad
from everydaycad import format
from everydaycad.api import Document, Joint, JointPlace, Part
from everydaycad.format_types import JointPlace as PlaceOfJoint
from everydaycad.merge import merge

close = pytest.approx


def bar(model: ecad.Model, name: str, document: str, at: float = 0) -> Part:
    """40 by 10 by 5 mm, with a pin hole at one end and a rounded edge."""
    part = model.add_part(name, document=document)
    sketch = part.add_sketch(f"{name} outline")
    box = sketch.rectangle(40, 10, at=(0, at))
    plate = part.extrude(sketch, 5, name=f"{name} plate")
    hole = part.add_sketch(f"{name} hole outline", on=plate.top)
    hole.circle(4, at=(5, at + 5))
    part.cut(hole, name=f"{name} hole")
    part.fillet(f"{plate.side(box.right_line)} & {plate.top}", 1, name=f"{name} round")
    return part


def rim(part: Part, side: str = "top") -> str:
    """The edge around the hole, on a copy as well."""
    own = part.original or part
    [edge] = [
        edge.name
        for edge in own.edges
        if f"{own.id}-hole/" in edge.name and f"{own.id}-plate/{side}" in edge.name
    ]
    return part.called(edge) if part.original else edge


@pytest.fixture
def model() -> ecad.Model:
    """A frame with a hammer and a jack on it, each on a hinge, and tied together. The
    jack is a copy from another document."""
    model = ecad.new("Action")
    model.add_document("Library")
    model.set_variable("reach", 60)
    bar(model, "Frame", "action")
    hammer = bar(model, "Hammer", "action", at=20)
    hammer.material, hammer.note = "wood", "Along the grain"
    jack = model.insert_part(
        bar(model, "Bar", "library"), document="action", name="Jack"
    )
    frame = model.parts["frame"]
    swing = model.add_revolute(
        "Hammer hinge",
        frame,
        hammer,
        (JointPlace("frame-plate/top", offset=("reach / 2", 0, 0)), rim(hammer)),
        limits=(-30, 50),
    )
    lift = model.add_revolute("Jack hinge", hammer, jack, (rim(hammer), rim(jack)))
    model.add_motion_link("Lift", swing, lift, "20 / 40", reverse=True)
    assert model.problems == []
    return model


def action(model: ecad.Model) -> Document:
    return model.documents["action"]


def spot(part: Part) -> tuple[float, float, float]:
    """The middle of the part, where it is now."""
    x, y, z = part._middle()
    return x, y, z


def places_of(joint: Joint) -> list[PlaceOfJoint]:
    assert joint.data.places
    return joint.data.places


def apart(one: Part, other: Part) -> tuple[float, ...]:
    return tuple(b - a for a, b in zip(spot(one), spot(other), strict=True))


def test_a_mix_of_parts_moves_like_the_originals(model: ecad.Model):
    swing = model.joints["hammer-hinge"]
    swing.drive(angle=10)
    made = action(model).duplicate_parts(["hammer", "jack"], (0, 0, 25))
    assert model.problems == []
    hammer, jack = made.parts["hammer"], made.parts["jack"]
    assert [it.name for it in (hammer, jack)] == ["Hammer 2", "Jack 2"]
    assert (hammer.material, hammer.note) == ("wood", "Along the grain")
    # The jack follows the bar in the library, and the hammer has steps of its own.
    assert jack.original is not None
    assert jack.original.id == "bar"
    assert hammer.original is None
    assert len(hammer.steps) == len(model.parts["hammer"].steps) == 5
    new = made.joints["hammer-hinge"]
    assert new.name == "Hammer hinge 2"
    assert new.limits == (-30, 50)
    assert new.angle == close(10)
    assert made.links["lift"].ratio == "20 / 40"
    assert made.links["lift"].reverse
    assert [it.id for it in made.links["lift"].joints] == [
        new.id,
        made.joints["jack-hinge"].id,
    ]
    for old, copy in (("hammer", hammer), ("jack", jack)):
        assert apart(model.parts[old], copy) == close((0, 0, 25), abs=1e-6)
    # Driving both the same leaves them just as far apart, and neither moves the other.
    before = spot(model.parts["jack"])
    new.drive(angle=40)
    assert spot(model.parts["jack"]) == close(before)
    swing.drive(angle=40)
    assert apart(model.parts["jack"], jack) == close((0, 0, 25), abs=1e-6)
    with pytest.raises(format.Stuck, match="limits"):
        new.drive(angle=60)


def test_every_name_points_to_the_copy(model: ecad.Model):
    made = action(model).duplicate_parts(["hammer", "jack"], (0, 0, 25))
    own = {it.id for it in model.parts["hammer"].steps.values()}
    for step in made.parts["hammer"].steps.values():
        texts = format.strings(step.data.model_dump())
        used = {id for _, key, text in texts for id in format.steps_used(key, text)}
        assert own.isdisjoint(used)
    first, second = places_of(made.joints["jack-hinge"])
    assert first.at and second.at
    assert {it.split("/")[0] for it in first.at.on.split(" & ")} == {
        "hammer-hole-2",
        "hammer-plate-2",
    }
    assert all(it.startswith("jack-2/bar-") for it in second.at.on.split(" & "))
    ids = [it.id for d in model.file.documents for it in (*d.steps, *d.joints)]
    assert len(ids) == len(set(ids))
    # So the original can go, or change, and the copy stays as it is.
    volume = made.parts["hammer"].volume
    model.extrudes["hammer-plate"].resize(9)
    assert made.parts["hammer"].volume == close(volume)
    model.parts["hammer"].remove("remove")
    assert model.problems == []


def grouped() -> tuple[ecad.Model, Document]:
    """A rotor of three parts on a stand of two, and a key that turns on the rotor."""
    model = ecad.new("Action")
    names = ("Frame", "Base", "Shaft", "Gear", "Blade", "Key")
    frame, base, shaft, gear, blade, key = (
        bar(model, name, "action", 20 * at) for at, name in enumerate(names)
    )
    model.add_rigid_group("Stand", [frame, base])
    model.add_rigid_group("Rotor", [shaft, gear, blade], note="Pressed on")
    model.add_revolute("Turning", base, shaft, at=(5, 45, 0), direction=(0, 0, 1))
    model.add_revolute("Hub", blade, key, at=(5, 85, 0), direction=(0, 0, 1))
    return model, action(model)


def held(model: ecad.Model) -> dict[str, list[str]]:
    return {
        it.name: [part.id for part in it.parts] for it in model.rigid_groups.values()
    }


def test_a_whole_group_gets_a_copy_that_moves_on_its_own():
    model, home = grouped()
    made = home.duplicate_parts(["shaft", "gear", "blade"], (0, 0, 30))
    assert held(model)["Rotor 2"] == ["shaft-2", "gear-2", "blade-2"]
    assert made.rigid_groups["Rotor"].id == "rotor-2"
    assert made.rigid_groups["Rotor"].data.note == "Pressed on"
    assert [*made.joints] == ["turning"]
    before = [spot(model.parts[id]) for id in ("gear", "gear-2", "blade-2")]
    made.joints["Turning"].drive(angle=40)
    after = [spot(model.parts[id]) for id in ("gear", "gear-2", "blade-2")]
    assert after[0] == close(before[0])
    assert after[1] != close(before[1])
    assert after[2] != close(before[2])
    assert math.dist(*after[1:]) == close(math.dist(*before[1:]))
    assert model.problems == []


def test_some_of_a_group_go_into_it_if_it_leads_to_the_ground():
    model, home = grouped()
    made = home.duplicate_parts(["gear", "blade"], (0, 0, 30))
    assert held(model)["Rotor"] == ["shaft", "gear", "blade", "gear-2", "blade-2"]
    assert not made.rigid_groups
    away = apart(model.parts["shaft"], model.parts["gear-2"])
    model.joints["turning"].drive(angle=90)
    turned = apart(model.parts["shaft"], model.parts["gear-2"])
    assert turned == close((-away[1], away[0], away[2]), abs=1e-6)
    assert model.problems == []


@pytest.mark.dormant  # The comparison in the page has the same copies.
def test_what_holds_the_rest_of_a_group_gets_joints_of_its_own():
    model, home = grouped()
    made = home.duplicate_parts(["shaft", "gear"], (0, 0, 30))
    assert held(model)["Rotor"] == ["shaft", "gear", "blade"]
    assert held(model)["Rotor 2"] == ["shaft-2", "gear-2"]
    assert [*made.joints] == ["turning"]


@pytest.mark.dormant  # The comparison in the page has one part alone too.
def test_one_part_alone_gets_no_group():
    model, home = grouped()
    before = held(model)
    assert not home.duplicate_parts(["shaft"], (0, 0, 30)).rigid_groups
    assert held(model) == before


@pytest.mark.dormant  # `test_copies_do_not_keep_the_originals_from_moving` is harder.
def test_a_copy_in_the_group_needs_no_joint_that_would_stop_it():
    model, home = grouped()
    model.add_revolute(
        "Far end",
        model.parts["base"],
        model.parts["blade"],
        at=(5, 45, 0),
        direction=(0, 0, 1),
    )
    made = home.duplicate_parts(["blade"], (30, 0, 0))
    assert not made.joints
    assert held(model)["Rotor"][-1] == "blade-2"
    model.joints["turning"].drive(angle=40)
    assert model.problems == []


def test_outside_names_groups_as_well():
    model, home = grouped()
    made = home.duplicate_parts(["gear", "blade"], (0, 0, 30), outside=False)
    assert held(model)["Rotor 2"] == ["gear-2", "blade-2"]
    assert made.rigid_groups["rotor"].id == "rotor-2"
    home.duplicate_parts(["gear"], (0, 0, 60), outside=["Rotor"])
    home.duplicate_parts(["gear"], (0, 0, 90), outside=[model.rigid_groups["rotor"]])
    assert held(model)["Rotor"][3:] == ["gear-3", "gear-4"]
    with pytest.raises(ValueError, match=r"Those that do: \['turning', 'rotor'\]"):
        home.duplicate_parts(["shaft"], (0, 0, 9), outside=["Stand"])
    model.joints["turning"].rename("Rotor")
    model.add_rigid("Rotor", model.parts["base"], model.parts["key"], "base-plate/top")
    with pytest.raises(ValueError, match="a joint and a rigid group"):
        home.duplicate_parts(["key"], (0, 0, 9), outside=["rotor"])


@pytest.mark.dormant  # The comparison in the page has the same copies.
def test_copies_of_what_a_group_keeps_still():
    model, home = grouped()
    # The base stays as the frame does, so its copy is held to that.
    home.duplicate_parts(["base"], (0, 0, 30))
    assert held(model)["Stand"] == ["frame", "base", "base-2"]
    assert not model.parts["base-2"].grounded
    # A whole stand stays by itself, and what is on it has that to hang on.
    made = home.duplicate_parts(["frame", "base", "shaft"], (0, 0, 60), outside=False)
    assert made.parts["frame"].grounded
    assert model.parts["frame"].grounded
    before = spot(made.parts["base"])
    made.joints["turning"].drive(angle=30)
    assert spot(made.parts["base"]) == close(before)
    assert model.problems == []


def test_copies_do_not_keep_the_originals_from_moving():
    """Both the frame and the rest of the rotor hold the originals here, so the copies
    could hang on both at once."""
    model = ecad.new("Action")
    frame, bearing, shaft, blade, gear = (
        bar(model, name, "action", 20 * at)
        for at, name in enumerate(("Frame", "Bearing", "Shaft", "Blade", "Gear"))
    )
    model.add_rigid("Press", shaft, gear, "shaft-plate/top")
    model.add_rigid_group("Stand", [frame, bearing])
    model.add_rigid_group("Rotor", [shaft, blade])
    back = model.add_revolute("Back", frame, blade, at=(5, 45, 0), direction=(0, 0, 1))
    model.add_revolute("Front", bearing, gear, at=(5, 45, 0), direction=(0, 0, 1))
    home = action(model)
    # The gear hangs on the shaft that goes in the rotor, and needs no hinge.
    made = home.duplicate_parts(["shaft", "gear"], (0, 30, 0))
    assert held(model)["Rotor"] == ["shaft", "blade", "shaft-2"]
    assert [*made.joints] == ["press"]
    back.drive(angle=20)
    # The bearing goes on the stand, and the shaft turns on that instead.
    made = home.duplicate_parts(["bearing", "shaft", "gear"], (0, 60, 0))
    assert held(model)["Stand"][-1] == made.parts["bearing"].id
    assert made.parts["shaft"].id not in held(model)["Rotor"]
    back.drive(angle=40)
    made.joints["front"].drive(angle=-30)
    assert model.problems == []


@pytest.mark.parametrize("outside", [None, dormant(False), ["One"]])
def test_what_is_one_by_a_part_that_stays_is_one_in_the_copy(outside: Any):
    model = ecad.new("Action")
    frame, shaft, hub, blade = (
        bar(model, name, "action", 20 * at)
        for at, name in enumerate(("Frame", "Shaft", "Hub", "Blade"))
    )
    model.add_rigid_group("One", [shaft, hub])
    model.add_rigid_group("Two", [hub, blade])
    model.add_revolute("Pin", frame, shaft, at=(5, 25, 0), direction=(0, 0, 1))
    made = action(model).duplicate_parts(
        ["shaft", "blade"], (0, 0, 30), outside=outside
    )
    pair = {it.id for it in made.parts.values()}
    if outside == ["One"]:  # The blade goes along with the shaft.
        assert held(model)["One"] == ["shaft", "hub", "shaft-2"]
        assert {*held(model)["Two 2"]} == pair
    else:
        assert [{*it} for name, it in held(model).items() if name[-1] == "2"] == [pair]


def test_a_formula_goes_on_working_on_the_part_that_stays(model: ecad.Model):
    made = action(model).duplicate_parts(["hammer"], (15, 0, 0))
    first, _ = places_of(made.joints["hammer-hinge"])
    assert first.offset == ("reach / 2 + 15", 0, 0)
    model.set_variable("reach", 80)
    assert model.problems == []
    copy, original = made.parts["hammer"], model.parts["hammer"]
    assert apart(original, copy) == close((15, 0, 0), abs=1e-6)


@pytest.mark.parametrize(
    ("turn", "is_first"),
    [(35, True), (35, False), dormant(0, True), dormant(0, False)],
)
def test_it_fits_a_frame_that_was_moved_and_turned(turn: float, is_first: bool):
    model = ecad.new("Rail")
    frame, arm = (bar(model, name, "rail") for name in ("Frame", "Arm"))
    frame.turn(turn, around=(1, 2, 0))
    frame.move((3, 4, 5))
    pair = (frame, arm) if is_first else (arm, frame)
    on = (rim(pair[0]), rim(pair[1], "bottom"))
    model.add_revolute("Pin", *pair, on, limits=(-90, 90))
    model.joints["pin"].drive(angle=20)
    made = action_of(model).duplicate_parts([arm], (7, -8, 30))
    pin = made.joints["pin"]
    assert model.problems == []
    assert pin.limits == (-90, 90)
    assert pin.angle == close(20)
    assert [it.id for it in pin.parts] == [
        "frame" if it is frame else "arm-2" for it in pair
    ]
    copy = made.parts["arm"]
    assert apart(arm, copy) == close((7, -8, 30), abs=1e-6)
    for joint in (pin, model.joints["pin"]):
        joint.drive(angle=-45)
    assert apart(arm, copy) == close((7, -8, 30), abs=1e-6)


def action_of(model: ecad.Model) -> Document:
    return next(iter(model.documents.values()))


@pytest.mark.parametrize("on", ["frame", "arm"])
def test_one_place_for_both_parts_becomes_two(on: str):
    model = ecad.new("Rail")
    frame, arm = (bar(model, name, "rail") for name in ("Frame", "Arm"))
    pin = model.add_revolute("Pin", frame, arm, rim(model.parts[on]), limits=(-9, 60))
    pin.drive(angle=30)
    made = action_of(model).duplicate_parts([arm], (0, 0, 12))
    assert model.problems == []
    copy = made.joints["pin"]
    assert len(copy.data.places or ()) == 2
    assert copy.angle == close(30)
    assert apart(arm, made.parts["arm"]) == close((0, 0, 12), abs=1e-6)
    copy.drive(angle=60)
    pin.drive(angle=60)
    assert apart(arm, made.parts["arm"]) == close((0, 0, 12), abs=1e-6)


def test_a_hinge_in_plain_numbers():
    model = ecad.new("Rail")
    frame, arm = (bar(model, name, "rail") for name in ("Frame", "Arm"))
    model.add_revolute("Pin", frame, arm, at=(5, 5, 0), direction=(0, 0, 1))
    whole = action_of(model).duplicate_parts([frame, arm], (0, 90, 0))
    assert whole.joints["pin"].data.model_dump()["at"] == (5, 5, 0)
    made = action_of(model).duplicate_parts([arm], (0, 0, 12))
    made.joints["pin"].drive(angle=30)
    whole.joints["pin"].drive(angle=30)
    model.joints["pin"].drive(angle=30)
    assert apart(arm, made.parts["arm"]) == close((0, 0, 12), abs=1e-6)
    assert apart(arm, whole.parts["arm"]) == close((0, 90, 0), abs=1e-6)
    slanted = bar(model, "Leaf", "rail")
    model.add_revolute("Slant", frame, slanted, at=(0, 0, 0), direction=(1, 1, 0))
    before = format.to_text(model.file)
    with pytest.raises(ValueError, match="slanted line"):
        action_of(model).duplicate_parts([slanted], (0, 0, 12))
    assert format.to_text(model.file) == before
    alone = action_of(model).duplicate_parts([slanted], (0, 0, 12), outside=False)
    assert alone.joints == {}


def test_the_copy_does_not_hang_on_the_original():
    """Its joint was on a coordinate system of the original."""
    model = ecad.new("Rail")
    frame, arm = (bar(model, name, "rail") for name in ("Frame", "Arm"))
    pivot = arm.add_ucs("Pivot", arm.add_point("Tip", on="arm-plate/top", at=(5, 5)))
    model.add_revolute("One", frame, arm, pivot)
    model.add_revolute("Two", frame, arm, (pivot, pivot))
    made = action_of(model).duplicate_parts([arm], (0, 0, 30))
    was = spot(made.parts["arm"])
    model.extrudes["arm-plate"].resize(9)
    assert spot(made.parts["arm"]) == close(was)
    arm.remove("remove")
    assert model.problems == []
    assert spot(made.parts["arm"]) == close(was)


@pytest.mark.parametrize("on", ["frame", dormant("arm"), "numbers", dormant("down")])
def test_the_copy_follows_a_variable_like_the_original(on: str):
    model = ecad.new("Rail")
    model.set_variable("reach", 5)
    frame, arm = (bar(model, name, "rail") for name in ("Frame", "Arm"))
    for part in (frame, arm):
        slot = part.add_sketch(f"{part.name} slot", on=f"{part.id}-plate/top")
        slot.circle(2, at=("reach + 10", 5))
        part.cut(slot, name=f"{part.name} slot")
    if on in {"frame", "arm"}:
        [edge] = [
            edge.name
            for edge in model.parts[on].edges
            if f"{on}-slot" in edge.name and f"{on}-plate/top" in edge.name
        ]
        model.add_revolute("Pin", frame, arm, edge)
    else:
        way = (0, 0, 1) if on == "numbers" else (0, -1, 0)
        model.add_revolute("Pin", frame, arm, at=("reach", 5, "reach"), direction=way)
    made = action_of(model).duplicate_parts([arm], (1, 2, 12))
    model.set_variable("reach", 12)
    assert model.problems == []
    assert apart(arm, made.parts["arm"]) == close((1, 2, 12), abs=1e-6)
    for joint in (model.joints["pin"], made.joints["pin"]):
        joint.drive(angle=90)
    assert apart(arm, made.parts["arm"]) == close((1, 2, 12), abs=1e-6)


def test_joints_to_other_parts_can_stay_behind(model: ecad.Model):
    home = action(model)
    made = home.duplicate_parts(["hammer", "jack"], (0, 0, 25), outside=False)
    assert list(made.joints) == ["jack-hinge"]
    assert made.links == {}  # It needs both.
    # The jack hangs on the hammer, and would hang on two of them.
    one = home.duplicate_parts(["hammer"], (0, 0, 50))
    assert list(one.joints) == ["hammer-hinge"]
    assert model.problems == []
    both = home.duplicate_parts(["hammer"], (0, 0, 50), outside=True)
    assert list(both.joints) == ["hammer-hinge", "jack-hinge"]
    named = home.duplicate_parts(["jack"], (0, 0, 50), outside=["Jack hinge"])
    assert list(named.joints) == ["jack-hinge"]
    with pytest.raises(ValueError, match="doesn't hold one of these"):
        home.duplicate_parts(["jack"], (0, 0, 50), outside=["hammer-hinge"])
    with pytest.raises(ValueError, match="which parts"):
        home.duplicate_parts([], (0, 0, 50))


def test_a_whole_mechanism_has_a_ground_of_its_own(model: ecad.Model):
    assert model.parts["frame"].grounded
    made = action(model).duplicate_parts(["frame", "hammer", "jack"], (0, 90, 0))
    assert [it.id for it in action(model).parts.values() if it.grounded] == [
        "frame",
        "frame-2",
    ]
    made.joints["hammer-hinge"].drive(angle=30)
    assert apart(model.parts["frame"], made.parts["frame"]) == close((0, 90, 0))


def test_what_hangs_on_the_ground_itself_stays_with_the_original(model: ecad.Model):
    made = action(model).duplicate_parts(["frame"], (0, 90, 0))
    assert list(made.joints) == []
    assert not made.parts["frame"].grounded


def test_what_says_that_it_stays_does_so_in_the_copy():
    model = ecad.new("Rail")
    frame, arm, post = (bar(model, it, "rail") for it in ("Frame", "Arm", "Post"))
    frame.grounded = post.grounded = True
    model.add_revolute("Pin", frame, arm, at=(5, 5, 0), direction=(0, 0, 1))
    made = action_of(model).duplicate_parts([frame, arm, post], (0, 0, 30))
    assert [it.grounded for it in made.parts.values()] == [True, False, True]


def related(model: ecad.Model) -> tuple[Part, Part, Part]:
    """A slab on a table, with a peg in it."""
    table, slab, peg = (bar(model, it, "rail") for it in ("Table", "Slab", "Peg"))
    slab.move((0, 0, 20))
    peg.move((0, 0, 40))
    model.add_align("Flat", table, slab, ("table-plate/top", "slab-plate/bottom"))
    model.add_align("Side", slab, table, ("slab-plate/l1", "table-plate/l1"))
    model.add_angle("Way", table, slab, ("table-plate/l4", "slab-plate/l5"), 0)
    model.add_center("Peg line", slab, peg, (rim(slab), rim(peg)))
    return table, slab, peg


def test_relationships_come_along_and_hold_the_copies():
    model = ecad.new("Rail")
    _, slab, peg = related(model)
    home = action_of(model)
    made = home.duplicate_parts([slab, peg], (60, 0, 0))
    assert list(made.relationships) == ["flat", "side", "way", "peg-line"]
    assert list(made.joints) == []
    assert made.left_out == {}
    assert model.problems == []
    line = made.relationships["Peg line"]
    assert line.name == "Peg line 2"
    assert [it.id for it in line.parts] == ["slab-2", "peg-2"]
    names = [it.on for it in line.data.sides]
    own = [rim(it).replace("/", "-2/") for it in (slab, peg)]
    assert names == own
    assert apart(slab, made.parts["slab"]) == close((60, 0, 0), abs=1e-6)
    made.parts["slab"].move((5, 0, 0))
    assert apart(slab, made.parts["slab"]) == close((65, 0, 0), abs=1e-6)
    assert apart(peg, made.parts["peg"]) == close((65, 0, 0), abs=1e-5)


def test_a_relationship_that_would_pull_the_copy_back_stays_out():
    model = ecad.new("Rail")
    _, slab, peg = related(model)
    home = action_of(model)
    lifted = home.duplicate_parts([slab], (0, 0, 30))
    assert list(lifted.relationships) == ["side", "way"]
    assert "something flat" in lifted.left_out["flat"]
    assert apart(slab, lifted.parts["slab"]) == close((0, 0, 30), abs=1e-6)
    beside = home.duplicate_parts([peg], (60, 0, 0))
    assert "a line" in beside.left_out["peg-line"]
    above = home.duplicate_parts([peg], (0, 0, 30))
    assert above.left_out == {}
    before = format.to_text(model.file)
    for outside in (True, ["Flat"]):
        with pytest.raises(ValueError, match=r'Relationship "flat" can\'t come along'):
            home.duplicate_parts([slab], (0, 0, 30), outside=outside)
    assert format.to_text(model.file) == before
    assert model.problems == []


def test_two_points_can_not_hold_a_copy_elsewhere():
    model = ecad.new("Rail")
    table, slab = (bar(model, it, "rail") for it in ("Table", "Slab"))
    spots = [part.add_point("Tip", on=f"{part.id}-plate/top") for part in (table, slab)]
    model.add_align("Tips", table, slab, (spots[0], spots[1]))
    home = action_of(model)
    assert "two points" in home.duplicate_parts([slab], (0, 0, 9)).left_out["tips"]
    here = home.duplicate_parts([slab], (0, 0, 0))
    assert list(here.relationships) == ["tips"]
    assert model.problems == []


def test_round_things_can_go_around_each_other():
    model = ecad.new("Rail")
    pins = [model.add_part(name) for name in ("Sun", "Planet")]
    for number, pin in enumerate(pins):
        outline = pin.add_sketch(f"{pin.name} outline")
        outline.circle(10, at=(10 * number, 0))
        pin.extrude(outline, 5, name=pin.name)
    sun, planet = pins
    faces = [next(it for it in pin.faces if "/o" in it.name) for pin in pins]
    model.add_tangent("Touch", planet, sun, (faces[1], faces[0]))
    home = action_of(model)
    around = home.duplicate_parts([planet], (-10, 10, 3))
    assert list(around.relationships) == ["touch"]
    assert apart(planet, around.parts["planet"]) == close((-10, 10, 3), abs=1e-6)
    away = home.duplicate_parts([sun], (0, 30, 0), outside=False)
    assert away.left_out == {}
    off = home.duplicate_parts([planet], (0, 10, 0))
    assert "don't touch" in off.left_out["touch"]
    assert model.problems == []


def test_one_that_holds_nothing_does_not_hold_the_copy():
    """It can't be met with another one, which the copy doesn't have."""
    model = ecad.new("Rail")
    table, slab = (bar(model, it, "rail") for it in ("Table", "Slab"))
    model.add_align("Flat", table, slab, ("table-plate/top", "slab-plate/bottom"))
    tilt = model.add_angle(
        "Tilt", table, slab, ("table-plate/top", "slab-plate/l1"), 90
    )
    tilt.angle = 50
    assert [it.where for it in model.problems] == ["documents/rail/joints/tilt"]
    made = action_of(model).duplicate_parts([slab], (0, 0, 30))
    assert set(made.left_out) == {"flat", "tilt"}
    assert "has a problem" in made.left_out["tilt"]
    assert apart(slab, made.parts["slab"]) == close((0, 0, 30), abs=1e-6)


def test_names_get_the_same_number(model: ecad.Model):
    home = action(model)
    bar(model, "Hammer 2", "action")
    made = home.duplicate_parts(["hammer", "jack"], (0, 0, 25))
    assert [it.name for it in made.parts.values()] == ["Hammer 3", "Jack 3"]
    again = home.duplicate_parts([*made.parts.values()], (0, 0, 25))
    assert [it.name for it in again.parts.values()] == ["Hammer 4", "Jack 4"]
    assert [it.id for it in again.parts.values()] == ["hammer-4", "jack-4"]
    alike = home.duplicate_parts(["hammer", "hammer-2", "jack"], (0, 90, 0))
    names = [it.name for it in alike.parts.values()]
    assert names == ["Hammer 5", "Jack 2", "Hammer 6"]


def test_a_shared_sketch_comes_along_and_a_face_does_not():
    """A sketch of the frame that the arm is made from, on a plane on the frame."""
    model = ecad.new("Rail")
    frame = bar(model, "Frame", "rail")
    plane = frame.add_plane("Above", on="frame-plate/top", offset=3)
    sketch = frame.add_sketch("Both", on=plane)
    sketch.rectangle(8, 6)
    arm = model.add_part("Arm")
    arm.extrude(sketch, 4, name="Arm")
    made = action_of(model).duplicate_parts([arm], (0, 0, 20))
    assert model.problems == []
    assert list(made.steps) == ["above", "both", "arm"]
    assert {it.data.part for it in made.steps.values()} == {"arm-2"}
    assert model.planes["above-2"].data.place.model_dump()["on"] == "frame-plate/top"
    sketch.set_dimension("d1", 30)
    assert arm.size[0] == close(30)
    assert made.parts["arm"].size[0] == close(8)


def test_someone_else_can_do_the_same_meanwhile(model: ecad.Model):
    """Both sets of copies stay whole, each with ids of its own."""
    before = model.file.model_copy(deep=True)
    sides: list[ecad.Model] = []
    for far in (25, 50):
        side = ecad.Model(before.model_copy(deep=True))
        action(side).duplicate_parts(["hammer", "jack"], (0, 0, far))
        sides.append(side)
    merged, conflicts = merge(before, sides[0].file, sides[1].file)
    assert conflicts == []
    assert merged
    both = ecad.Model(merged)
    assert both.problems == []
    home = action(both)
    assert len(home.parts) == 7
    assert len(home.joints) == 6
    assert len(home.links) == 3
    heights = sorted(
        round(spot(it)[2] - spot(both.parts["hammer"])[2], 6)
        for it in home.parts.values()
        if it.name.startswith("Hammer")
    )
    assert heights == [0, 25, 50]
    joints: list[Joint] = [it for it in home.joints.values() if "Hammer" in it.name]
    for joint in joints:
        joint.drive(angle=joint.angle or 0)


def test_the_file_is_saved_and_read_again(model: ecad.Model):
    action(model).duplicate_parts(["frame", "hammer", "jack"], (0, 90, 0))
    text = format.to_text(model.file)
    assert format.to_text(format.parse(text)[0]) == text
    assert json.loads(text)["version"] == 1
