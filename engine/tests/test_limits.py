"""Joints that stop at their limits: the solver, the file, Python and the slider."""

import itertools
import math
from collections.abc import Sequence
from dataclasses import replace

import numpy as np
import pytest
from dormant import only_awake
from joint_speed import chain, frame, hinge, linkage
from test_dragging import (
    Hand,
    angle,
    circle,
    drawn,
    follow,
    grab,
    line,
    parallelogram,
    press,
)

import everydaycad as ecad
from everydaycad import message_types as mt
from everydaycad.changes import compare
from everydaycad.format import FormatError, Stuck
from everydaycad.format_types import Limits, OtherJoint
from everydaycad.joints import Mechanism, Pose, Value, _pressed

close = pytest.approx
UP = (0, 0, 1)


def limited(
    mechanism: Mechanism, ends: dict[int, tuple[float, float]], what: Value = "angle"
) -> Mechanism:
    """The same with limits on some of its joints, in degrees or mm."""
    links = list(mechanism.links)
    for number, (low, high) in ends.items():
        if what == "angle":
            low, high = math.radians(low), math.radians(high)
        links[number] = replace(links[number], limits={what: (low, high)})
    return Mechanism(mechanism.count, links, mechanism.still)


def angles(mechanism: Mechanism, pose: Pose) -> list[float]:
    return [angle(mechanism, pose, it) for it in range(len(mechanism.links))]


# Dragging


def test_a_hinge_stops_at_its_limits_and_leaves_them_again():
    arm = limited(Mechanism(2, [hinge(0, 1, frame(0), frame(0))], {0}), {0: (-45, 90)})
    drag, spot = grab(arm, drawn(arm), 1, (30, 0))
    out = follow(drag, spot, circle((0, 0), 30, 0, 170, 40))
    assert angle(arm, out[-1], 0) == close(90, abs=1e-6)
    assert max(angle(arm, it, 0) for it in out) <= 90 + 1e-6
    # It goes along as soon as the mouse is back inside.
    follow(drag, spot, circle((0, 0), 30, 170, 80, 20))
    assert angle(arm, drag.pose, 0) == close(80, abs=0.01)
    follow(drag, spot, circle((0, 0), 30, 80, -100, 9))
    assert angle(arm, drag.pose, 0) == close(-45, abs=1e-6)


def test_limits_can_be_more_than_half_a_turn_apart():
    """There is only a narrow gap, that a fast mouse could leap over."""
    arm = Mechanism(2, [hinge(0, 1, frame(0), frame(0))], {0})
    arm = limited(arm, {0: (-5, 350)})
    drag, spot = grab(arm, drawn(arm), 1, (30, 0))
    follow(drag, spot, circle((0, 0), 30, 0, 349, 30))
    assert angle(arm, drag.pose, 0) == close(349, abs=0.01)
    follow(drag, spot, circle((0, 0), 30, 349, 380, 3))
    assert angle(arm, drag.pose, 0) == close(350, abs=1e-6)


def test_the_rest_goes_on_when_one_joint_is_at_its_limit():
    """An arm of two bars. With the elbow at its limit, the shoulder still turns."""
    links = [hinge(0, 1, frame(0), frame(0)), hinge(1, 2, frame(40), frame(40))]
    arm = limited(Mechanism(3, links, {0}), {1: (0, 60)})
    drag, spot = grab(arm, drawn(arm), 2, (80, 0))
    follow(drag, spot, line((80, 0), (0, 30), 15))
    assert angle(arm, drag.pose, 1) == close(60, abs=1e-5)
    # The nearest that the end can get to it, all the way round.
    reach = 40 * math.sqrt(3)
    path = [*circle((0, 0), 30, 90, 270, 20)]
    for pose, (x, y) in zip(follow(drag, spot, path), path, strict=True):
        assert angle(arm, pose, 1) == close(60, abs=1e-5)
        end = math.degrees(math.atan2(y, x)) - 30
        assert math.remainder(angle(arm, pose, 0) - end, 360) == close(0, abs=0.1)
    assert drag.left() == close(reach - 30, abs=0.01)
    follow(drag, spot, line((0, -30), (0, -75), 10))
    assert drag.left() < 0.01
    assert angle(arm, drag.pose, 1) < 59


def test_a_loop_stops_where_any_of_its_joints_does():
    bars = limited(parallelogram(), {3: (-30, 30)})
    drag, spot = grab(bars, drawn(bars), 1, (0, 30))
    follow(drag, spot, circle((0, 0), 30, 90, 180, 20))
    assert abs(angle(bars, drag.pose, 0)) == close(30, abs=1e-4)
    follow(drag, spot, circle((0, 0), 30, 180, 100, 20))
    assert angle(bars, drag.pose, 0) == close(10, abs=0.05)


def test_a_slide_stops_a_crank():
    """The crank pushes a piston that can only go in by 20 mm."""
    engine = limited(press(), {3: (-20, 5)}, "distance")
    drag, spot = grab(engine, drawn(engine), 1, (30, 0))
    follow(drag, spot, circle((0, 0), 30, 0, 150, 60))
    assert engine.value(drag.pose, 3, "distance") == close(-20, abs=1e-6)
    drag, spot = grab(engine, drag.pose, 3, (100, 0), drag.trail)
    follow(drag, spot, line((100, 0), (30, 0), 20))
    assert engine.value(drag.pose, 3, "distance") == close(-20, abs=1e-6)
    follow(drag, spot, line((30, 0), (110, 0), 20))
    assert engine.value(drag.pose, 3, "distance") == close(-10, abs=0.01)


def test_past_its_limit_it_can_only_go_back():
    arm = limited(Mechanism(2, [hinge(0, 1, frame(0), frame(0))], {0}), {0: (20, 90)})
    drag, spot = grab(arm, drawn(arm), 1, (30, 0))
    follow(drag, spot, circle((0, 0), 30, 0, -60, 10))
    assert angle(arm, drag.pose, 0) == close(0, abs=1e-5)
    follow(drag, spot, circle((0, 0), 30, 0, 50, 10))
    assert angle(arm, drag.pose, 0) == close(50, abs=0.01)


@pytest.mark.parametrize("seed", only_awake((3,), range(12)))
def test_random_drags_keep_to_limits_and_never_stick(seed: int):
    chance = np.random.default_rng(seed)
    free = Mechanism(10, linkage(), {0}) if seed % 2 else chain(8)
    start = angles(free, drawn(free))
    ends = {
        it: (start[it] - chance.uniform(0, 40), start[it] + chance.uniform(0, 40))
        for it in range(len(start))
        if chance.random() < 0.6
    }
    machine = limited(free, ends)
    pose = drawn(machine)
    part = int(chance.integers(1, machine.count))
    home = (float(pose.at[part][0]), float(pose.at[part][1]))
    drag, spot = grab(machine, pose, part, home)
    at = np.array(home)
    for _ in range(20):
        at = at + chance.normal(0, 8, 2)
        follow(drag, spot, [(at[0], at[1])])
        assert not machine.past(drag.pose, 1e-5)
        # Nothing it could still do brings it closer: a fresh start finds no more.
        left = drag.left()
        again, same = grab(machine, drag.pose, part, home)
        same._arm = spot._arm
        follow(again, same, [(at[0], at[1])])
        assert again.left() > left - 0.05
    follow(drag, spot, line((at[0], at[1]), home, 60))
    assert drag.left() < 0.5


def test_a_push_into_a_corner():
    """Of two walls, only the ones that hold a pull back count."""
    walls = np.array([[1.0, 0], [0, 1.0]])
    assert _pressed(walls, np.array([-1.0, -1])) == [0, 1]
    assert _pressed(walls, np.array([-1.0, 1])) == [0]
    assert _pressed(walls, np.array([1.0, 1])) == []
    leaning = np.array([[1.0, 0], [-0.6, 0.8]])
    # Along the second wall it gets away from the first, or into it as well.
    assert _pressed(leaning, np.array([1.0, -1.0])) == [1]
    assert _pressed(leaning, np.array([0.2, -1.0])) == [0, 1]


# Python


def arm(limits: tuple[float | str, float | str] | None = (-30, 120)) -> ecad.Model:
    model = ecad.new("Arm")
    model.set_variable("reach", 120)
    for name, x in (("Base", 0), ("Arm", 0)):
        part = model.add_part(name)
        sketch = part.add_sketch(f"{name} outline")
        sketch.rectangle(40, 10, at=(x - 5, -5))
        part.extrude(sketch, 3, name=f"{name} plate")
    base, turning = model.parts.values()
    on = (base.face("base-plate/top"), turning.face("arm-plate/bottom"))
    model.add_revolute("Pin", base, turning, on, limits=limits)
    return model


def test_driving_and_moving_in_python_keep_to_limits():
    model = arm()
    pin = model.joints["Pin"]
    part = model.parts["arm"]
    pin.drive(angle=120)
    with pytest.raises(Stuck, match="go from -30° to 120°"):
        pin.drive(angle=121)
    with pytest.raises(Stuck, match="can't go there"):
        part.turn(20)
    assert pin.angle == close(120)
    part.turn(-140)
    assert pin.angle == close(-20)
    with pytest.raises(ValueError, match="Swap them"):
        pin.limits = (20, 0)
    pin.limits = (0, 270)
    assert pin.angle == close(0)
    pin.drive(angle=-90)  # The same as 270.
    assert pin.angle == close(270)
    assert not model.problems


def test_limits_a_full_turn_apart_stop_nothing():
    pin = arm((0, 360)).joints["Pin"]
    for wanted in (-90, 170):
        pin.drive(angle=wanted)
        assert pin.angle == close(wanted)


def test_a_new_joint_starts_inside_its_limits():
    model = arm((10, "reach / 2"))
    assert model.joints["Pin"].angle == close(10)
    model.joints["Pin"].drive(angle=60)
    model.set_variable("reach", 80)
    assert model.joints["Pin"].angle == close(40)
    place = model.parts["arm"]._part.place
    model.documents["Arm"].settle()
    assert model.parts["arm"]._part.place != place


ON = ("base-plate/top", "arm-plate/bottom")


def test_every_kind_has_the_limits_that_make_sense():
    model = arm()
    model.joints["Pin"].remove()
    model.parts["arm"].put_back()
    parts = model.parts["base"], model.parts["arm"]
    slider = model.add_slider("Drawer", *parts, ON, slide_limits=(5, None))
    assert slider.distance == close(5)
    slider.drive(distance=500)
    with pytest.raises(Stuck, match="start at 5 mm"):
        slider.drive(distance=4)
    slider.slide_limits = (0, "reach")
    assert slider.distance == close(120)
    with pytest.raises(ValueError, match="doesn't turn"):
        slider.limits = (0, 1)
    slider.remove()
    sleeve = model.add_cylindrical("S", *parts, ON, limits=(0, 90), slide_limits=(0, 9))
    assert (sleeve.limits, sleeve.slide_limits) == ((0, 90), (0, 9))
    sleeve.drive(angle=90, distance=9)
    sleeve.remove()
    slot = model.add_pin_slot("Slot", *parts, ON, slide_limits=(-3, 3))
    slot.drive(distance=-3)
    slot.remove()
    flat = model.add_planar("Flat", *parts, ON, limits=(-10, 10))
    with pytest.raises(ValueError, match="doesn't slide one way"):
        flat.slide_limits = (0, 1)
    with pytest.raises(ValueError, match="two sizes"):
        model.add_revolute("P", *parts, ON, limits=(0, None))  # pyrefly: ignore
    flat.remove()
    rigid = model.add_rigid("R", *parts, ON)
    assert isinstance(rigid.data, OtherJoint)
    rigid.data.limits = Limits(min=0, max=90)
    assert "A rigid joint doesn't turn" in str(model.problems)


def test_what_holds_a_joint_outside_its_limits_is_named():
    model = arm()
    model.joints["Pin"].drive(angle=60)
    model.add_rigid("Glue", model.parts["base"], model.parts["arm"], ON, stay=True)
    model.joints["Pin"].limits = (-10, 10)
    [problem] = model.problems
    assert problem.where == "documents/arm/joints/pin"
    assert "holds this one at 60°" in problem.message.replace("joints hold", "holds")


def test_changes_say_limits_in_words():
    before, after = arm(), arm()
    for model in (before, after):
        model.joints["Pin"].remove()
        parts = model.parts["base"], model.parts["arm"]
        model.add_slider("Drawer", *parts, ON, slide_limits=(0, None))
    after.joints["Drawer"].slide_limits = (0, "reach")
    [change] = compare(before.file, after.file)
    wanted = 'Slide limits of joint "Drawer" changed from 0 or more to (0, "reach")'
    assert change.text == f"{wanted} mm."


# The slider


def met(hand: Hand, **more: object) -> mt.JointMet:
    ask = {
        "kind": "meet_joint",
        "id": 1,
        "document": hand.sent(),
        "seats": hand.seats,
        "joint": "pin",
        "stays": False,
        "was": hand.seats[0].on,
        **more,
    }
    reply = hand.desk.answer(mt.MeetJoint.model_validate(ask))
    assert isinstance(reply, mt.JointMet)
    return reply


def drive(hand: Hand, angle: float, is_play: bool = False) -> mt.JointDriven:
    reply = hand.desk.answer(
        mt.DriveJoint(
            kind="drive_joint", id=2, to=mt.JointValues(angle=angle), is_play=is_play
        )
    )
    assert isinstance(reply, mt.JointDriven)
    return reply


def turned(parts: Sequence[mt.PartAt], id: str = "arm") -> float:
    place = next(it.place for it in parts if it.id == id)
    if not place or not place.turned:
        return 0
    return place.turned.angle * math.copysign(1, place.turned.around[2])


def hand_with(model: ecad.Model) -> Hand:
    hand = Hand(model)
    for seat in hand.seats:
        if ends := model.rebuild().limits.get(seat.id, {}).get("angle"):
            seat.turns = mt.JointRange(min=ends[0], max=ends[1])
    return hand


def test_the_slider_turns_a_joint_as_far_as_its_limits():
    hand = hand_with(arm())
    with pytest.raises(FormatError, match="No joint is open"):
        drive(hand, 10)
    at = met(hand).at
    assert at and at.angle == close(0)
    reply = drive(hand, 50)
    assert (reply.at.angle, reply.is_there) == (close(50), True)
    assert turned(reply.parts) == close(50)
    assert drive(hand, 200).at.angle == close(120)
    # What is played is gone after that.
    assert drive(hand, 0, is_play=True).at.angle == close(0)
    again = met(hand, to={"angle": 70})
    assert again.at and again.at.angle == close(70)
    assert turned(again.parts) == close(70)


def test_the_slider_of_a_joint_that_leaves_its_parts():
    model = arm(None)
    model.joints["Pin"].drive(angle=40)
    hand = hand_with(model)
    stayed = met(hand, stays=True, was=None)
    assert stayed.at and stayed.at.angle == close(0)
    assert stayed.parts == []
    assert stayed.places and stayed.places[1]["turn"] == close(-40)
    assert turned(drive(hand, 15).parts) == close(55)
    # One that was there before keeps its 0, as its limits count from there.
    kept = met(hand, stays=True)
    assert kept.at and kept.at.angle == close(40)
    assert kept.parts == []


def test_the_slider_moves_a_loop_and_stops_where_it_does():
    """The rocker of a four-bar only sways, and the crank goes round and round."""
    model = ecad.open("../examples/four-bar.ecad.json")
    model.joints["main-pin"].limits = None
    hand = hand_with(model)
    first = met(hand, joint="main-pin").at
    assert first and first.angle
    start = first.angle
    for by in range(20, 740, 20):
        reply = drive(hand, start + by, is_play=True)
        assert reply.is_there
        assert reply.at.angle == close(start + by)
    rocker = next(id for id in model.joints if "rocker" in id)
    now = met(hand, joint=rocker).at
    assert now and now.angle is not None
    far = drive(hand, now.angle + 170)
    assert not far.is_there
    assert far.at.angle and far.at.angle < now.angle + 170
    back = drive(hand, now.angle)
    assert back.is_there


def test_a_long_arm_bends_as_far_as_all_its_limits():
    free = chain(10)
    machine = limited(free, dict.fromkeys(range(9), (-20, 20)))
    drag, spot = grab(machine, drawn(machine), 9, (160, 0))
    poses = follow(drag, spot, line((160, 0), (0, 60), 20))
    assert not machine.past(drag.pose, 1e-5)
    steps = [np.abs(machine.between(a, b)).max() for a, b in itertools.pairwise(poses)]
    assert max(steps) < 60
