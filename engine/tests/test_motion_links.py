"""Motion Links, which tie joints to each other: solver, file, Python and slider."""

import math
from collections.abc import Sequence
from pathlib import Path

import numpy as np
import pytest
from dormant import dormant
from joint_speed import frame, hinge, linkage
from test_dragging import Hand, circle, drawn, follow, grab, line
from test_limits import drive, limited, met

import everydaycad as ecad
from everydaycad import message_types as mt
from everydaycad.changes import compare
from everydaycad.dragging import Drag, Spot
from everydaycad.format import Stuck, to_text
from everydaycad.joints import (
    Array,
    Frame,
    Key,
    Link,
    Mechanism,
    Motion,
    Pose,
    matrix,
    quaternions,
)
from everydaycad.versions import merge

close = pytest.approx
ALONG_X = Frame(np.zeros(3), np.array([[0, 0, -1], [0, 1, 0], [1, 0, 0]], float).T)
"""With its z along x."""


def tied(count: int, links: Sequence[Link], *ties: tuple[Key, Key, float]) -> Mechanism:
    motions = [Motion(f"m{at}", *tie) for at, tie in enumerate(ties)]
    made = Mechanism(count, links, {0}, motions)
    return made.tied(drawn(made))


def gears(ratio: float) -> Mechanism:
    """Two on part 0, 60 mm apart."""
    pins = [hinge(0, 1, frame(0), frame(0)), hinge(0, 2, frame(60), frame(60))]
    return tied(3, pins, ((0, "angle"), (1, "angle"), ratio))


def rack() -> Mechanism:
    """20 mm for each radian."""
    slide = Link("slide", "slider", 0, 2, ALONG_X, ALONG_X)
    pin = hinge(0, 1, frame(0), frame(0))
    return tied(3, [pin, slide], ((0, "angle"), (1, "distance"), 20))


def screw(pitch: float) -> Mechanism:
    nut = Link("nut", "cylindrical", 0, 1, frame(0), frame(0))
    return tied(2, [nut], ((0, "angle"), (0, "distance"), pitch / math.tau))


def degrees(pose: Pose) -> list[float]:
    """With full turns counted."""
    return [math.degrees(it) for it in pose.angles]


# Dragging


@pytest.mark.parametrize(
    ("held", "ratio"),
    [
        (1, -40),
        *(dormant(*it) for it in ((0, 2), (0, -0.5), (0, -40), (1, -0.5), (1, 2))),
    ],
)
def test_dragging_a_gear_turns_the_other_one_over_several_turns(
    ratio: float, held: int
):
    pair = gears(ratio)
    middle = (60 * held, 0)
    drag, spot = grab(pair, drawn(pair), held + 1, (middle[0] + 20, 0))
    out = follow(drag, spot, circle(middle, 20, 0, 720, 120))
    start = [0.0, 0.0]
    for pose in out:
        now = degrees(pose)
        assert now[1] == close(ratio * now[0], abs=1e-4)
        assert abs(now[held] - start[held]) < 10, "It jumped."
        assert drag.mechanism.gap(pose) < 1e-6
        start = now
    assert start[held] == close(720, abs=0.1)
    follow(drag, spot, circle(middle, 20, 720, 0, 120))
    assert degrees(drag.pose)[held] == close(0, abs=0.1)


def test_a_rack_and_its_pinion_move_each_other():
    pair = rack()
    drag, spot = grab(pair, drawn(pair), 1, (20, 0))
    follow(drag, spot, circle((0, 0), 20, 0, 400, 67))
    assert pair.value(drag.pose, 1, "distance") == close(
        20 * math.radians(400), abs=0.1
    )
    drag, spot = grab(pair, drawn(pair), 2, (0, 0))
    follow(drag, spot, line((0, 0), (300, 0), 50))
    assert degrees(drag.pose)[0] == close(math.degrees(300 / 20), abs=0.1)


def test_a_screw_is_turned_and_pulled():
    nut = screw(1.25)
    drag, spot = grab(nut, drawn(nut), 1, (20, 0))
    follow(drag, spot, circle((0, 0), 20, 0, 720, 120))
    assert nut.value(drag.pose, 0, "distance") == close(2 * 1.25, abs=0.01)
    # Pulled along, it goes round by itself, and its spot is back after each turn.
    spot = Spot(np.array([20, 0, 0.0]) - nut.middle(1))
    drag = Drag(nut, drawn(nut), 1, spot)
    for far in np.linspace(0, 15, 31):
        spot.towards(np.array([20, 0, far]))
        while not drag.pull():
            pass
    assert nut.value(drag.pose, 0, "distance") == close(15, abs=0.63)
    assert nut.gap(drag.pose) < 1e-6


def test_a_stop_on_one_joint_stops_the_other():
    pair = limited(gears(-2), {1: (-90, 90)})
    pair = Mechanism(3, pair.links, {0}, gears(-2).motions)
    drag, spot = grab(pair, drawn(pair), 1, (20, 0))
    follow(drag, spot, circle((0, 0), 20, 0, 80, 40))
    assert degrees(drag.pose) == close([45, -90], abs=1e-3)
    follow(drag, spot, circle((0, 0), 20, 80, 10, 40))
    assert degrees(drag.pose) == close([10, -20], abs=0.1)


def test_parts_that_no_link_ties_stay_where_they_are():
    pins = [*gears(-1).links, hinge(0, 3, frame(120), frame(120))]
    three = tied(4, pins, ((0, "angle"), (1, "angle"), -1))
    drag, spot = grab(three, drawn(three), 1, (20, 0))
    follow(drag, spot, circle((0, 0), 20, 0, 400, 100))
    assert drag.pose.turn[3] == close(np.array([1, 0, 0, 0]))
    assert three.freedom(drag.pose).count == 2


def test_a_gear_drives_a_linkage_and_the_other_way_round():
    """A four-bar and more, whose crank has a gear on it."""
    bars = [*linkage(), hinge(0, 10, frame(-50, 100), frame(-50, 100))]
    train = tied(11, bars, ((0, "angle"), (13, "angle"), -3))
    start = drawn(train)
    there, share = train.reach(start, 13, {"angle": math.radians(-600)})
    assert share == 1
    assert degrees(there) == close([200, -600], abs=1e-6)
    assert train.gap(there) < 1e-6
    there, share = train.reach(start, 0, {"angle": math.radians(400)})
    assert share == 1
    assert degrees(there) == close([400, -1200], abs=1e-6)


def test_a_link_that_locks_what_it_ties_is_found():
    """Two joints of one four-bar can't keep a fixed ratio."""
    stuck = tied(10, linkage(), ((0, "angle"), (3, "angle"), 2))
    assert stuck.locking(drawn(stuck)) == [0]
    assert gears(2).locking(drawn(gears(2))) == []


@pytest.mark.dormant
@pytest.mark.parametrize("seed", range(4))
def test_random_drags_of_a_gear_train_never_jump(seed: int):
    chance = np.random.default_rng(seed)
    count = 5
    pins = [hinge(0, at + 1, frame(60 * at), frame(60 * at)) for at in range(count)]
    ratios = chance.choice([-3, -0.4, 0.5, 2.5], count - 1)
    ties: list[tuple[Key, Key, float]] = [
        ((at, "angle"), (at + 1, "angle"), float(by)) for at, by in enumerate(ratios)
    ]
    train = tied(count + 1, pins, *ties)
    held = int(chance.integers(count))
    middle: Array = np.array([60.0 * held, 0, 0])
    spot = Spot(middle + np.array([20, 0, 0]) - train.middle(held + 1))
    drag = Drag(train, drawn(train), held + 1, spot)
    wanted = 0.0
    for _ in range(300):
        wanted += float(chance.normal(3, 12))
        turn = matrix(quaternions(np.array([0, 0, math.radians(wanted)])))
        spot.towards(middle + turn @ np.array([20, 0, 0]))
        while not drag.pull(0.006):
            pass
        now = degrees(drag.pose)
        assert now[held] == close(wanted, abs=0.1)
        for at, by in enumerate(ratios):
            assert now[at + 1] == close(by * now[at], abs=1e-3 * max(1, abs(now[at])))


# Python and the file


def machine() -> ecad.Model:
    """A base with two gears, a rack, and a screw."""
    model = ecad.new("Machine")
    model.set_variable("teeth", 20)
    for at, name in enumerate(("Base", "Small", "Big", "Rack", "Screw")):
        part = model.add_part(name)
        sketch = part.add_sketch(f"{name} outline")
        sketch.rectangle(20, 10, at=(60 * at, 0))
        part.extrude(sketch, 3, name=f"{name} plate")
    base, small, big, bar, bolt = model.parts.values()
    base.grounded = True
    model.add_revolute("Pin", base, small, at=(60, 0, 0), direction=(0, 0, 1))
    model.add_revolute("Axle", base, big, at=(120, 0, 0), direction=(0, 0, 1))
    model.add_slider("Rail", base, bar, ecad.JointPlace("origin", z="X"))
    model.add_cylindrical("Thread", base, bolt, ecad.JointPlace("origin"))
    return model


def test_gears_in_python():
    model = machine()
    pin, axle = model.joints["Pin"], model.joints["Axle"]
    link = model.add_motion_link("Gears", pin, axle, "teeth / 40", reverse=True)
    assert (link.joints[0].id, link.moves) == ("pin", ("turn", "turn"))
    pin.drive(angle=90)
    assert axle.angle == close(-45)
    pin.drive(angle=90 + 720)  # Two turns more.
    assert (pin.angle, axle.angle) == (close(810), close(-405))
    model.set_variable("teeth", 80)  # Nothing moves until the next time.
    assert (pin.angle, axle.angle) == (close(810), close(-405))
    pin.drive(angle=820)
    assert axle.angle == close(-425)
    axle.limits = (-70, 70)
    with pytest.raises(Stuck):
        pin.drive(angle=130)
    assert not model.problems
    link.reverse, link.ratio = False, 1
    axle.drive(angle=-60)
    assert pin.angle == close(825)


@pytest.mark.parametrize("change", [{"ratio": 3}, {"reverse": True}])
def test_a_new_ratio_leaves_the_parts_where_the_joints_have_them(
    change: dict[str, object],
):
    model = machine()
    pin, axle = model.joints["Pin"], model.joints["Axle"]
    link = model.add_motion_link("Gears", pin, axle, 2)
    # The file is behind: the joint only allows another angle by now.
    pin.limits = (30, 60)
    was = pin.angle, axle.angle
    assert was == (close(30), close(60))
    for name, value in change.items():
        setattr(link, name, value)
    assert (pin.angle, axle.angle) == (close(30), close(60))


@pytest.mark.parametrize("ratio", [dormant(-0.5), 7.3])
def test_turning_step_by_step_counts_full_turns(ratio: float):
    model = machine()
    pin, axle = model.joints["Pin"], model.joints["Axle"]
    model.add_motion_link("Gears", pin, axle, ratio)
    for angle in [*range(0, 800, 70), *range(800, -500, -70)]:
        pin.drive(angle=angle)
        assert (pin.angle, axle.angle) == (close(angle), close(ratio * angle))
    pin.drive(angle=-180)
    pin.drive(angle=-185)
    assert axle.angle == close(-185 * ratio)
    # It goes on from there by its own angle, by the other one, and by hand.
    pin.drive(angle=(pin.angle or 0) - 300)
    axle.drive(angle=(axle.angle or 0) - 300)
    at = -485 - 300 / ratio
    assert (pin.angle, axle.angle) == (close(at), close(at * ratio))
    was = math.radians(at)
    spot = (60 + 10 * math.cos(was), 10 * math.sin(was), 0)
    for by in (20, 40):
        there = was + math.radians(by)
        goal = (60 + 10 * math.cos(there), 10 * math.sin(there), 0)
        model.parts["Small"].drag(spot, goal)
        spot = goal
    assert (pin.angle, axle.angle) == (
        close(at + 40, abs=1e-2),
        close((at + 40) * ratio, abs=0.1),
    )


def test_a_rack_and_a_screw_in_python():
    model = machine()
    pin, rail, thread = (model.joints[it] for it in ("Pin", "Rail", "Thread"))
    model.add_motion_link("Rack", rail, pin, 40)
    pin.drive(angle=180)
    assert rail.distance == close(20)
    rail.drive(distance=-100)
    assert pin.angle == close(-900)  # Three turns back.
    model.add_motion_link("Thread pitch", thread, thread, 1.5)
    thread.drive(angle=360 * 4)
    assert thread.distance == close(6)
    thread.drive(distance=0)
    assert (thread.distance, thread.angle) == (close(0), close(0, abs=1e-6))
    with pytest.raises(ValueError, match="turns and slides"):
        model.add_motion_link("Which?", pin, thread, 1)


def test_saving_and_opening_keep_the_position(tmp_path: Path):
    model = machine()
    model.add_motion_link("Gears", model.joints["Pin"], model.joints["Axle"], 0.3)
    model.joints["Pin"].drive(angle=1000)
    model.save(tmp_path / "gears.ecad.json")
    again = ecad.open(tmp_path / "gears.ecad.json")
    assert again.joints["Pin"].angle == close(-80)
    assert again.joints["Axle"].angle == close(-60)
    assert not again.problems
    # It goes on from there, and not from where it was drawn.
    again.joints["Pin"].drive(angle=-70)
    assert again.joints["Axle"].angle == close(-57)


def test_a_file_without_links_stays_as_it_was():
    model = machine()
    text = to_text(model.file)
    assert '"links"' not in text
    pin, axle = model.joints["Pin"], model.joints["Axle"]
    model.add_motion_link("Gears", pin, axle).remove()
    assert to_text(model.file) == text


def test_links_that_can_not_work_say_why():
    model = machine()
    pin, axle, rail = (model.joints[it] for it in ("Pin", "Axle", "Rail"))
    first = model.add_motion_link("One", pin, axle, 2)
    with pytest.raises(ValueError, match=r'"One".*two ways at once'):
        model.add_motion_link("Two", axle, pin, 2)
    assert list(model.links) == ["one"]
    second = model.add_motion_link("Two", axle, pin, 0.5)  # It says the same.
    assert not model.problems
    second.ratio = 3
    [problem] = model.problems
    assert problem.where.endswith("/links/two")
    second.remove()
    with pytest.raises(ValueError, match="can't be 0"):
        first.ratio = 0
    with pytest.raises(ValueError, match="plain number"):
        first.ratio = "3 mm"
    first.data.joints = ("pin", "axel")
    [problem] = model.problems
    assert 'no joint "axel"' in problem.message
    assert 'Did you mean "axle"' in problem.message
    first.data.joints = ("pin", "rail")
    [problem] = model.problems
    assert "slider" in problem.message
    first.data.joints = ("pin", "axle")
    first.data.ratio = "gone / 2"
    [problem] = model.problems
    assert problem.where.endswith("/links/one/ratio")
    pin.drive(angle=10)  # The joints still work.
    assert (axle.angle, rail.distance) == (close(0), close(0))


def test_a_link_goes_with_its_joint_and_with_its_part():
    model = machine()
    pin, axle = model.joints["Pin"], model.joints["Axle"]
    model.add_motion_link("Gears", pin, axle)
    with pytest.raises(ValueError, match='link "gears"'):
        model.parts["small"].remove()
    gone = model.parts["small"].remove("remove")
    assert (gone.joints, gone.links) == (["pin"], ["gears"])
    assert not model.links
    model.add_motion_link("Rack", axle, model.joints["Rail"], 5)
    axle.remove()
    assert not model.links
    assert not model.problems


def test_a_copy_of_a_document_has_links_of_its_own():
    model = machine()
    model.add_motion_link("Gears", model.joints["Pin"], model.joints["Axle"], "teeth")
    copy = model.documents["machine"].duplicate()
    [link] = copy.links.values()
    assert link.id != "gears"
    assert [it.id for it in link.joints] == [
        it for it in copy.joints if it.startswith(("pin", "axle"))
    ]
    assert not model.problems


def test_changes_say_links_in_words():
    before, after = machine(), machine()
    joints = after.joints
    link = after.add_motion_link("Gears", joints["Pin"], joints["Axle"], "teeth / 40")
    said = [str(it) for it in compare(before.file, after.file)]
    assert said == ['Added motion link "Gears", pin with axle, ratio "teeth / 40".']
    before = ecad.Model(after.file.model_copy(deep=True))
    link.reverse = True
    [said] = [str(it) for it in compare(before.file, after.file)]
    assert said == 'Motion link "Gears" now lets its joints go the opposite way.'


def test_both_sides_can_add_a_link():
    base, ours, theirs = machine(), machine(), machine()
    ours.add_motion_link("Gears", ours.joints["Pin"], ours.joints["Axle"], 2)
    theirs.add_motion_link("Gears", theirs.joints["Pin"], theirs.joints["Rail"], 3)
    file, conflicts = merge(base.file, ours.file, theirs.file)
    assert not conflicts
    assert file
    links = {it.id: it.joints for it in file.documents[0].links or []}
    assert links == {"gears": ("pin", "rail"), "gears-2": ("pin", "axle")}


# The app


def hand_with(model: ecad.Model) -> tuple[Hand, list[dict[str, object]]]:
    rates = model.rebuild().rates
    return Hand(model), [{"id": id, "rate": by} for id, by in rates.items()]


def test_the_page_tries_a_link_and_plays_it():
    model = machine()
    model.add_motion_link("Gears", model.joints["Pin"], model.joints["Axle"], -2)
    hand, rates = hand_with(model)
    ask = {"kind": "try_link", "id": 1, "document": hand.sent(), "seats": hand.seats}
    reply = hand.desk.answer(
        mt.TryLink.model_validate({**ask, "links": rates, "link": "gears"})
    )
    assert isinstance(reply, mt.JointMet)
    assert (reply.problems, reply.at and reply.at.angle) == ([], close(0))
    for angle in range(30, 750, 30):
        reply = drive(hand, angle, is_play=True)
        assert reply.is_there
        assert reply.at.angle == close(angle)
        assert {it.id for it in reply.parts} >= {"small", "big"}


def test_a_link_that_is_changed_gets_the_blame_and_not_a_newer_one():
    model = machine()
    pin, axle = model.joints["Pin"], model.joints["Axle"]
    model.add_motion_link("Older", pin, axle, 2)
    model.add_motion_link("Newer", axle, pin, 0.5)
    hand, rates = hand_with(model)
    ask = {"kind": "try_link", "id": 1, "document": hand.sent(), "seats": hand.seats}
    rates[0]["rate"] = 3
    reply = hand.desk.answer(
        mt.TryLink.model_validate({**ask, "links": rates, "link": "older"})
    )
    assert isinstance(reply, mt.JointMet)
    [problem] = reply.problems
    assert problem.where.endswith("/links/older")
    assert '"Newer"' in problem.message


def test_a_screw_by_way_of_another_joint_follows_the_last_slider():
    model = machine()
    pin, thread = model.joints["Pin"], model.joints["Thread"]
    model.add_motion_link("Turn", thread, pin, 1, moves=("turn", "turn"))
    model.add_motion_link("Pull", pin, thread, 5, moves=("turn", "slide"))
    hand, rates = hand_with(model)
    seat = next(it for it in hand.seats if it.id == "thread")
    met(hand, links=rates, joint="thread", was=seat.on)
    for to, at in (
        ({"angle": 90}, (90, 1.25)),
        ({"angle": 90, "distance": 5}, (360, 5)),
        ({"distance": 22.5}, (1620, 22.5)),
    ):
        reply = hand.desk.answer(
            mt.DriveJoint.model_validate(
                {"kind": "drive_joint", "id": 2, "to": to, "is_play": False}
            )
        )
        assert isinstance(reply, mt.JointDriven)
        assert reply.is_there
        assert (reply.at.angle, reply.at.distance) == (close(at[0]), close(at[1]))


def test_the_slider_of_a_linked_joint_moves_the_other_one():
    model = machine()
    model.add_motion_link("Rack", model.joints["Pin"], model.joints["Rail"], 36)
    hand, rates = hand_with(model)
    met(hand, links=rates)
    reply = drive(hand, 370)
    [place] = [it.place for it in reply.parts if it.id == "rack"]
    assert place and place.moved == close((37, 0, 0))
