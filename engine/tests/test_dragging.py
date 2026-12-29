"""Dragging parts that joints hold: the solver, the page's messages, and Python."""

import itertools
import math
import subprocess
import sys
import weakref
from collections.abc import Collection, Iterable, Mapping, Sequence
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from build123d import Plane
from dormant import dormant, only_awake
from joint_speed import chain, frame, hinge, linkage

import everydaycad as ecad
from everydaycad import message_types as mt
from everydaycad.assembling import Assembly
from everydaycad.dragging import Carry, Drag, Spot, Trail
from everydaycad.format import FormatError
from everydaycad.format_types import EcadDocument, Joint, Part, PartPlace, Revolute
from everydaycad.joint_desk import JointDesk
from everydaycad.joints import (
    LOOSE,
    TIGHT,
    Frame,
    Link,
    Mechanism,
    Pose,
    _least,
    give_way,
    matrix,
    quaternions,
)
from everydaycad.placing import DRAWN, moving
from everydaycad.worker import _tie

close = pytest.approx
DOWN = np.array([0, 0, -1.0])
EXAMPLE = Path(__file__).parents[2] / "examples" / "four-bar.ecad.json"

type At = tuple[float, float]


def drawn(mechanism: Mechanism) -> Pose:
    return mechanism.pose([DRAWN] * mechanism.count)


def grab(
    mechanism: Mechanism, pose: Pose, part: int, at: At, trail: Trail | None = None
) -> tuple[Drag, Spot]:
    away = np.array([*at, 0.0]) - pose.at[part]
    spot = Spot(matrix(pose.turn[part]).T @ away)
    return Drag(mechanism, pose, part, spot, trail), spot


def follow(drag: Drag, spot: Spot, path: Iterable[At]) -> list[Pose]:
    """Where it is after each move of a mouse that looks straight down."""
    poses: list[Pose] = []
    for at in path:
        spot.towards(np.array([*at, 7.0]), DOWN)
        for _ in range(30):
            if drag.pull():
                break
        else:
            raise AssertionError("It never settles.")
        assert drag.mechanism.gap(drag.pose) < 1e-6
        poses.append(drag.pose)
    return poses


def circle(center: At, radius: float, start: float, end: float, steps: int):
    """Angles are in degrees."""
    for angle in np.radians(np.linspace(start, end, steps)):
        x, y = center
        yield x + radius * math.cos(angle), y + radius * math.sin(angle)


def line(start: At, end: At, steps: int) -> list[At]:
    return [
        (start[0] + t * (end[0] - start[0]), start[1] + t * (end[1] - start[1]))
        for t in np.linspace(0, 1, steps)
    ]


def parallelogram(off: float = 0) -> Mechanism:
    """Two cranks of 30 mm that stand upright, with a rod of 100 mm between them."""
    return Mechanism(
        4,
        [
            hinge(0, 1, frame(0, 0), frame(0, 0)),
            hinge(1, 2, frame(0, 30), frame(0, 30)),
            hinge(2, 3, frame(100, 30), frame(100 + off, 30)),
            hinge(3, 0, frame(100, 0), frame(100, 0)),
        ],
        {0},
    )


def press() -> Mechanism:
    """A crank of 30 mm and a rod of 90 mm that push a piston, all in one line."""
    along = np.column_stack([[0, 1.0, 0], [0, 0, 1.0], [1.0, 0, 0]])
    side = Frame(np.array([120.0, 0, 0]), along)
    links = [
        hinge(0, 1, frame(0), frame(0)),
        hinge(1, 2, frame(30), frame(30)),
        hinge(2, 3, frame(120), frame(120)),
        Link("slide", "slider", 0, 3, side, side),
    ]
    return Mechanism(4, links, {0})


def angle(mechanism: Mechanism, pose: Pose, joint: int) -> float:
    return math.degrees(mechanism.value(pose, joint, "angle"))


def test_a_spot_follows_the_mouse_and_stops_where_the_joints_do():
    crank = Mechanism(2, [hinge(0, 1, frame(0), frame(0))], {0})
    drag, spot = grab(crank, drawn(crank), 1, (30, 0))
    follow(drag, spot, circle((0, 0), 30, 0, 170, 40))
    assert drag.left() < 0.01
    # Far outside, the nearest place is where the mouse's line crosses the circle.
    for pose, (x, y) in zip(
        follow(drag, spot, circle((0, 0), 95, 170, 400, 60)),
        circle((0, 0), 95, 170, 400, 60),
        strict=True,
    ):
        off = angle(crank, pose, 0) - math.degrees(math.atan2(y, x))
        assert math.remainder(off, 360) == close(0, abs=0.05)


@pytest.mark.parametrize("off", [0, dormant(1e-7), dormant(0.008)])
def test_it_goes_through_folds_without_folding_over(off: float):
    """Also when sizes only fit up to rounding."""
    bars = parallelogram(off)
    pose = bars.together(drawn(bars))
    assert pose
    drag, spot = grab(bars, pose, 1, (0, 30))
    for there in follow(drag, spot, circle((0, 0), 30, 90, 90 + 720, 80)):
        apart = angle(bars, there, 0) + angle(bars, there, 3)
        assert math.remainder(apart, 360) == close(0, abs=0.1)


@pytest.mark.parametrize("steps", [dormant(40), dormant(57), 91])
def test_it_remembers_the_way_out_of_a_fold(steps: int):
    """Stopped at 180 degrees and let go, the next drag carries on."""
    bars = parallelogram()
    drag, spot = grab(bars, drawn(bars), 1, (0, 30))
    follow(drag, spot, circle((0, 0), 30, 90, 0, steps))
    after, spot = grab(bars, drag.pose, 1, (30, 0), drag.trail)
    follow(after, spot, circle((0, 0), 30, 0, -60, 20))
    assert angle(bars, after.pose, 0) == close(-150, abs=0.1)
    assert angle(bars, after.pose, 3) == close(150, abs=0.1)


def test_a_piston_turns_its_crank_all_the_way_round():
    """At both ends the crank and rod are in one line, and nothing says which way."""
    engine = press()
    drag, spot = grab(engine, drawn(engine), 3, (120, 0))
    turned = 0.0
    last = 0.0
    for _ in range(2):
        # The mouse goes further than the piston can.
        path = [*line((120, 0), (50, 0), 25), *line((50, 0), (135, 0), 25)]
        for pose in follow(drag, spot, path):
            now = angle(engine, pose, 0)
            turned += math.remainder(now - last, 360)
            last = now
    assert abs(turned) == close(720, abs=5)


def test_a_part_out_of_reach_stays_still_and_comes_back():
    arm = chain(10)
    drag, spot = grab(arm, drawn(arm), 9, (160, 0))
    follow(drag, spot, line((160, 0), (120, 60), 20))
    out = follow(drag, spot, line((120, 60), (400, 200), 20))
    # It is stretched out towards the mouse.
    held = drag.pose.at[9] + matrix(drag.pose.turn[9]) @ np.array([0, 0, 0])
    assert math.atan2(held[1], held[0]) == close(math.atan2(200, 400), abs=1e-3)
    assert np.linalg.norm(held) == close(160, abs=1e-3)
    # Little moves of the mouse out there do little.
    for pose in follow(drag, spot, [(400, 200.1), (400, 199.9), (400.1, 200)] * 3):
        assert np.abs(arm.between(out[-1], pose)).max() < 0.1
    back = follow(drag, spot, line((400, 200), (90, 60), 60))
    steps = [np.abs(arm.between(a, b)).max() for a, b in itertools.pairwise(back)]
    assert max(steps) < 40
    assert drag.left() < 0.01


def test_what_is_near_moves_and_the_rest_hardly():
    arm = chain(20)
    drag, spot = grab(arm, drawn(arm), 19, (360, 0))
    follow(drag, spot, line((360, 0), (358, 8), 5))
    by = np.linalg.norm(drag.pose.at - drawn(arm).at, axis=1)
    assert by[19] > 5
    assert by[:10].max() < 1.5


@pytest.mark.parametrize("seed", only_awake((1,), range(12)))
def test_random_drags_never_come_apart_or_leap(seed: int):
    chance = np.random.default_rng(seed)
    machine = Mechanism(10, linkage(), {0})
    pose = drawn(machine)
    part = int(chance.integers(1, 10))
    at = pose.at[part][:2] + chance.normal(0, 5, 2)
    drag, spot = grab(machine, pose, part, (at[0], at[1]))
    for _ in range(30):
        at = at + chance.normal(0, 6, 2)
        before = drag.left()
        spot.towards(np.array([*at, 0]), DOWN)
        start = drag.left()
        drag.pull()
        assert drag.left() <= start + 1e-9, before
        assert machine.gap(drag.pose) < 1e-6


def test_moving_one_of_two_grounded_parts_goes_as_far_as_it_can():
    """The crank of 30 mm and the rod of 90 mm are between two parts that stay."""
    links = [
        hinge(0, 1, frame(0), frame(0)),
        hinge(1, 2, frame(30), frame(30)),
        hinge(2, 3, frame(100, 40), frame(100, 40)),
    ]
    bars = Mechanism(4, links, {0, 3})
    carry = Carry(bars, drawn(bars), 3)
    goal = moving((-20, 0, 0))
    while not carry.to(goal):
        pass
    assert carry.off(goal) < 1e-9
    assert bars.gap(carry.pose) < 1e-6
    far = moving((300, 0, 0))
    for _ in range(100):
        if carry.to(far):
            break
    reach = np.linalg.norm(carry.pose.at[3])
    assert reach == close(30 + math.hypot(70, 40), abs=0.5)


type Pin = tuple[str, str, float, float]
"""The two parts that it goes through, and where."""


def assembly(
    grounded: Collection[str],
    pins: Sequence[Pin],
    places: Mapping[str, PartPlace | None] | None = None,
) -> Assembly:
    ids = sorted({part for a, b, _, _ in pins for part in (a, b)})
    parts = [
        Part(
            id=id,
            name=id,
            grounded=id in grounded or None,
            place=(places or {}).get(id),
        )
        for id in ids
    ]
    joints: list[Joint] = [
        Revolute(
            id=f"{a}-{b}",
            name=f"{a}-{b}",
            kind="revolute",
            parts=[a, b],
            at=(x, y, 0),
            direction=(0, 0, 1),
        )
        for a, b, x, y in pins
    ]
    document = EcadDocument(id="d", name="D", parts=parts, steps=[], joints=joints)
    seats = {f"{a}-{b}": (frame(x, y), frame(x, y)) for a, b, x, y in pins}
    return Assembly(document, seats, {})


@pytest.mark.parametrize("is_arm_first", [False, True])
def test_a_grounded_part_never_leaves_what_hangs_on_it(is_arm_first: bool):
    """The arm could go anywhere with the base, but the links to the post can't."""
    links: list[Pin] = [("base", "a", 0, 0), ("a", "b", 60, 80), ("b", "post", 120, 0)]
    arm: Pin = ("base", "arm", 0, -20)
    pins = [arm, *links] if is_arm_first else [*links, arm]
    grip = assembly({"base", "post"}, pins).hold("base", (0, 0, 0))
    for far in (-30, -200):
        for _ in range(60):
            is_there = grip.pull((far, 0, 0), budget=0.006)
            now = grip.placings
            for a, b, x, y in pins:
                at = (x, y, 0)
                assert now[a].point(at) == close(now[b].point(at), abs=1e-6)
            if is_there:
                break
        else:
            raise AssertionError("It never settles.")
        assert grip.placings["base"].moved[0] == close(max(far, -80), abs=0.5)
    # It stopped where the links are stretched.
    assert grip.off == close(120, abs=0.5)


def test_the_way_out_of_a_fold_stays_known_when_it_is_held_again():
    """As when the file changes twice before the next pull. Old drags don't pile up."""
    pins: list[Pin] = [("base", "left", 0, 0), ("left", "rod", 0, 30)]
    pins += [("rod", "right", 100, 30), ("right", "base", 100, 0)]
    grip = assembly({"base"}, pins).hold("left", (0, 30, 0))
    while not grip.pull((30, 0, 0)):  # All in one line.
        pass
    first = weakref.ref(grip)
    for _ in range(3):
        now = assembly({"base"}, pins, grip.places)
        grip = now.hold("left", (0, 30, 0), last=grip)
    assert first() is None
    while not grip.pull((0, -30, 0)):
        pass
    assert grip.placings["right"].point((100, 30, 0)) == close((100, -30, 0), abs=0.01)


# The page's messages


def places(reply: mt.PartPulled) -> dict[str, mt.PartPlace | None]:
    return {it.id: it.place for it in reply.places}


def seat(plane: Plane) -> mt.SketchPlane:
    return mt.SketchPlane(at=(*plane.origin,), x=(*plane.x_dir,), y=(*plane.y_dir,))


class Hand:
    """Drags parts of a model as the page does."""

    def __init__(self, model: ecad.Model) -> None:
        self.desk = JointDesk()
        self.document = model.file.documents[0]
        built = model.rebuild()
        self.seats = [
            mt.JointSeat(
                id=id,
                on=(seat(on[0]), seat(on[1])),
                tie=_tie(built.ties.get(id)),
            )
            for id, on in built.joints.items()
        ]

    def sent(self) -> dict[str, object]:
        document = self.document.model_copy(update={"steps": []})
        return document.model_dump(mode="json", exclude_none=True)

    def look(self) -> mt.JointsLooked:
        ask = mt.LookJoints(
            kind="look_joints", id=1, document=self.sent(), seats=self.seats
        )
        reply = self.desk.answer(ask)
        assert isinstance(reply, mt.JointsLooked)
        return reply

    def hold(self, part: str, at: Sequence[float]) -> None:
        """At a spot on the part as it was drawn."""
        start = next(it.place for it in self.document.parts if it.id == part)
        ask = mt.HoldPart(
            kind="hold_part",
            id=1,
            document=self.sent(),
            seats=self.seats,
            part=part,
            at=(at[0], at[1], at[2]),
            start=mt.PartPlace.model_validate(start.model_dump()) if start else None,
        )
        assert self.desk.answer(ask).reply_to == 1

    def pull(self, **way: object) -> mt.PartPulled:
        for _ in range(200):
            ask = mt.PullPart.model_validate({"kind": "pull_part", "id": 2, **way})
            reply = self.desk.answer(ask)
            assert isinstance(reply, mt.PartPulled)
            if reply.is_there:
                return reply
        raise AssertionError("It never gets there.")


@pytest.fixture(scope="module")
def four_bar() -> ecad.Model:
    return ecad.open(EXAMPLE)


def test_the_page_drags_by_a_ray(four_bar: ecad.Model):
    hand = Hand(four_bar)
    looked = hand.look()
    assert looked.freedoms == 1
    assert looked.loose == ["crank", "rod", "rocker"]
    assert looked.grounded == ["base"]
    hand.hold("crank", (30, 0, 3))
    now = hand.pull(ray={"from": [0, 500, 300], "way": [0, 0, -2]})
    assert now.off == close(470, abs=0.01)
    found = places(now)
    assert set(found) == {"base", "crank", "rod", "rocker"}
    crank = found["crank"]
    assert found["base"] is None
    assert crank and crank.turned
    assert crank.turned.angle == close(90, abs=0.01)


def test_the_page_moves_and_turns_by_amounts(four_bar: ecad.Model):
    hand = Hand(four_bar)
    hand.hold("crank", (15, 0, 0))
    turned = hand.pull(shift={"around": [0, 0, 1], "angle": 45})
    crank = places(turned)["crank"]
    assert crank and crank.turned
    assert crank.turned.angle == close(105, abs=1e-6)
    assert turned.off < 1e-6
    # Only x is asked for, so y goes wherever the pin takes it.
    hand.hold("crank", (15, 0, 0))
    moved = hand.pull(shift={"x": -3.5})
    crank = places(moved)["crank"]
    assert moved.off < 1e-6
    assert crank and crank.turned
    assert 15 * math.cos(math.radians(crank.turned.angle)) == close(4, abs=1e-6)
    assert hand.pull(shift={"z": 5}).off > 1


def test_a_grounded_part_takes_the_others_along(four_bar: ecad.Model):
    hand = Hand(four_bar)
    before = {it.id: it.place for it in hand.document.parts}
    hand.hold("base", (50, 0, 0))
    found = places(hand.pull(shift={"x": 10, "y": 0, "z": 4}))
    for id, place in found.items():
        old = before[id]
        x, y, z = (old.moved if old and old.moved else None) or (0, 0, 0)
        assert place and place.moved == close((x + 10, y, z + 4))


def test_a_drag_goes_on_when_the_joints_change(four_bar: ecad.Model):
    """As when an agent changes a size, and the page takes hold again."""
    hand = Hand(four_bar)
    hand.hold("crank", (30, 0, 3))
    found = places(hand.pull(ray={"from": [0, 500, 300], "way": [0, 0, -1]}))
    longer = ecad.open(EXAMPLE)
    longer.set_variable("rod", 95)
    again = Hand(longer)
    again.desk = hand.desk
    for part in again.document.parts:
        if place := found[part.id]:
            part.place = PartPlace.model_validate(place.model_dump())
    again.hold("crank", (30, 0, 3))
    now = places(again.pull(ray={"from": [0, 500, 300], "way": [0, 0, -1]}))
    crank, rocker = now["crank"], now["rocker"]
    assert crank and crank.turned and rocker
    assert crank.turned.angle == close(90, abs=0.01)
    assert rocker != found["rocker"]


def test_what_does_not_fit_is_said(four_bar: ecad.Model):
    hand = Hand(four_bar)
    with pytest.raises(FormatError, match="Hold a part first"):
        hand.pull(shift={"x": 1})
    gone = mt.HoldPart(
        kind="hold_part",
        id=1,
        document=hand.sent(),
        seats=[],
        part="gone",
        at=(0, 0, 0),
    )
    with pytest.raises(FormatError, match="isn't there"):
        hand.desk.answer(gone)


def test_the_page_asks_where_a_new_joint_puts_the_parts():
    """What the joint leaves free stays where it is, so a slider doesn't slide."""
    model = ecad.new("Plates")
    parts = [model.add_part(name) for name in ("One", "Two")]
    for part in parts:
        sketch = part.add_sketch(f"{part.name} square")
        sketch.rectangle(10, 10)
        part.extrude(sketch, 3, name=f"{part.name} plate")
    one, two = parts
    two.move((30, 5, 20))
    on = (one.face("one-plate/top"), two.face("two-plate/bottom"))
    model.add_slider("J", one, two, on)
    _, kept = model.file.documents[0].parts
    kept.place = PartPlace(moved=(30, 5, 20))  # As the page has it, before the joint.
    hand = Hand(model)
    ask = mt.MeetJoint(
        kind="meet_joint",
        id=1,
        document=hand.sent(),
        seats=hand.seats,
        joint="j",
        stays=False,
    )
    met = hand.desk.answer(ask)
    assert isinstance(met, mt.JointMet)
    assert met.problems == []
    found = {it.id: it.place for it in met.parts}
    assert found["one"] is None
    assert found["two"]
    assert found["two"].moved == close((0, 0, 20))

    # A joint that is only changed leaves its parts as far apart as they were.
    slid = ask.model_copy(deep=True)
    slid.document["parts"][1]["place"] = {"moved": (0, 0, 53)}
    (seat,) = slid.seats
    slid.was = (seat.on[0].model_copy(deep=True), seat.on[1])
    x, y, z = seat.on[0].at
    seat.on[0].at = (x, y, z + 1)  # As with an offset of 1.
    changed = hand.desk.answer(slid)
    assert isinstance(changed, mt.JointMet)
    moved = {it.id: it.place for it in changed.parts}["two"]
    assert moved
    assert moved.moved == close((0, 0, 54))

    ask.document["parts"][1]["place"] = None
    stays = hand.desk.answer(ask.model_copy(update={"stays": True}))
    assert isinstance(stays, mt.JointMet)
    assert stays.parts == []
    assert len(stays.places or []) == 1
    with pytest.raises(FormatError, match="no place yet"):
        hand.desk.answer(ask.model_copy(update={"seats": []}))


def test_the_server_drags_without_the_cad_libraries():
    code = "import sys; import everydaycad.joint_desk; "
    code += "print({'build123d', 'nanocct', 'planegcs'} & set(sys.modules))"
    done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
    assert done.stdout.strip() == "set()", done.stderr


# Python


def test_dragging_in_python(four_bar: ecad.Model):
    model = ecad.Model(four_bar.file.model_copy(deep=True))
    crank = model.parts["crank"]
    end = crank.edge("crank-bar/far & crank-bar/top").center
    assert end
    off = crank.drag(end, (0, 80, 6))
    assert off == close(50, abs=0.01)
    assert model.joints["main-pin"].angle == close(90, abs=0.01)
    assert not model.problems


def test_a_part_without_joints_just_goes_there():
    model = ecad.new("Loose")
    part = model.add_part("Box")
    assert part.drag((0, 0, 0), (1, 2, 3)) == 0
    assert part.moved == (1, 2, 3)


# Equations that say the same twice


@pytest.mark.parametrize("least", [TIGHT, LOOSE])
@pytest.mark.parametrize("long", [1, 10, 1000, 1e6])
def test_equations_that_say_the_same_twice_are_solved(long: float, least: float):
    """Rows get long where parts are far apart. What is added to solve them was lost
    next to that. With as many rows as columns or fewer it solves for the rows, and
    otherwise for the columns."""
    chance = np.random.default_rng(1)
    for count in (2, 3) * 10:
        some = long * chance.integers(-3, 4, (2, 6)).astype(float)
        rows = np.concatenate([some] * count + [some[:1] - some[1:]])
        wanted = rows @ chance.normal(size=6)
        step = _least(rows, wanted, np.full(len(rows), least**2))
        assert rows @ step == close(wanted, abs=1e-6 * long)
        assert np.abs(step).max() < 10


def test_equations_of_unlike_sizes_keep_their_own_give():
    square = give_way(np.diag([1.0, 1e12]), 1e-8)
    assert square[0, 0] - 1 == close(1e-8)
    assert square[1, 1] > 1e12


def aligned(places: Sequence[tuple[Any, Any]], ways: Any, leaning: Any) -> Mechanism:
    """A part on a grounded one, by two aligns and an angle of 0. The second places are
    turned about their z."""
    links: list[Link] = []
    for (at, other), kind, turn in zip(
        places, ("flush", "flush", "leaning"), (0.0, 60.0, 60.0), strict=True
    ):
        own = leaning if kind == "leaning" else ways
        on_a = Frame(np.array(at, dtype=float), own)
        on_b = Frame(np.array(other, dtype=float), own @ turned(0, 0, turn))
        lean = 0.0 if kind == "leaning" else None
        links.append(Link(kind, kind, 1, 0, on_a, on_b, lean=lean))
    return Mechanism(2, links, {0})


def turned(*degrees: float) -> Any:
    return matrix(quaternions(np.radians(np.array(degrees))))


def test_two_aligns_and_an_angle_can_be_dragged():
    """One in ten of these stopped with "Singular matrix"."""
    places = [
        ((0, 1, 5), (2, 10, -10)),
        ((-3, -3, -2), (6, 13, -17)),
        ((-3, 0, 3), (13, -5, -10)),
    ]
    mechanism = aligned(places, turned(180, 0, 0), turned(90, 0, 0))
    start = mechanism.together(drawn(mechanism))
    assert start
    chance = np.random.default_rng(3)
    for _ in range(25):
        at, by = chance.integers(-5, 6, 3), 10.0 * chance.integers(-6, 7, 3)
        spot = Spot(at.astype(float))
        drag = Drag(mechanism, start, 1, spot)
        spot.towards(start.at[1] + by)
        assert any(drag.pull() for _ in range(30))
        assert mechanism.gap(drag.pose) < 1e-6
        # It slides along the faces, and can't leave them.
        assert drag.left() == close(abs(by[2] - at[2]), abs=1e-3)


def test_two_aligns_and_an_angle_that_clash_far_away():
    """This stopped with "Singular matrix"."""
    places = [
        ((-2, 2, 2), (-85, -27, -15)),
        ((2, 0, -5), (-94, -26, -15)),
        ((-2, 1, -4), (-93, -29, -7)),
    ]
    mechanism = aligned(places, turned(30, 0, 0), turned(120, 0, 0))
    assert mechanism.settle(drawn(mechanism)) is None
    assert mechanism.together(drawn(mechanism)) is None
    assert mechanism.clashing(drawn(mechanism)) == [0, 1]
