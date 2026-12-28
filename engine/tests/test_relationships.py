"""Relationships between two parts: solver, file, Python and the page's messages."""

import json
import math
from collections.abc import Callable
from pathlib import Path

import numpy as np
import pytest
from test_dragging import Hand

import everydaycad as ecad
from everydaycad import message_types as mt
from everydaycad.changes import compare
from everydaycad.dragging import Drag, Spot
from everydaycad.format import parse, to_text
from everydaycad.format_types import PartPlace
from everydaycad.joints import Array, Frame, Link, Mechanism, Pose, TieKind, matrix
from everydaycad.placing import DRAWN, Placing
from everydaycad.versions import merge

close = pytest.approx


# The solver


def anywhere(rng: np.random.Generator, count: int) -> Pose:
    turns = rng.normal(size=(count, 4))
    return Pose(
        rng.normal(size=(count, 3)) * 40,
        turns / np.linalg.norm(turns, axis=1, keepdims=True),
    )


def somewhere(rng: np.random.Generator) -> Frame:
    pose = anywhere(rng, 1)
    return Frame(pose.at[0], matrix(pose.turn[0]))


KINDS: list[tuple[TieKind, float | None, float | None, tuple[int, int]]] = [
    ("flush", None, None, (2, 1)),
    ("in-line", None, None, (1, 1)),
    ("point", None, None, (0, 3)),
    ("point-on-line", None, None, (1, 3)),
    ("point-on-flat", None, None, (2, 3)),
    ("line-on-flat", math.pi / 2, None, (2, 2)),
    ("parallel", None, None, (3, 1)),
    ("leaning", 0.7, None, (3, 2)),
    ("touching", None, 12.0, (2, 1)),
]


@pytest.mark.parametrize(("kind", "lean", "away", "left"), KINDS)
def test_each_kind_holds_what_it_should_from_anywhere(
    kind: TieKind, lean: float | None, away: float | None, left: tuple[int, int]
):
    rng = np.random.default_rng(5)
    link = Link("it", kind, 0, 1, somewhere(rng), somewhere(rng), {}, lean, away)
    pair = Mechanism(2, [link], {0})
    pose = anywhere(rng, 2)
    rows, small = pair.rows(pose), 1e-6
    for column in range(rows.shape[1]):
        step: Array = np.zeros(rows.shape[1])
        step[column] = small
        ahead, back = (
            pair._off(pair._see(pair.moved(pose, by))) for by in (step, -step)
        )
        assert rows[:, column] == close((ahead - back) / (2 * small), abs=1e-6)
    for _ in range(8):
        there = pair.together(anywhere(rng, 2))
        assert there is not None
        assert pair.gap(there) < 1e-6
        assert pair.left_between(there, 0) == left


def test_dragging_leaves_what_is_free_and_stops_where_it_is_held():
    """A block that lies on a table: it slides and turns there, and never lifts."""
    flat = Frame(np.zeros(3), np.eye(3))
    table = Mechanism(2, [Link("on", "flush", 0, 1, flat, flat)], {0})
    pose = table.pose([DRAWN] * 2)
    table = table.tied(pose)
    start = np.array([10.0, 0, 0])
    spot = Spot(start - table.middle(1))
    drag = Drag(table, pose, 1, spot)
    for step in range(1, 31):
        spot.towards(start + np.array([step, step / 2, step]))
        while not drag.pull():
            pass
        assert table.gap(drag.pose) < 1e-6
    held = matrix(drag.pose.turn[1]) @ start + drag.pose.at[1]
    assert held == close((40, 15, 0), abs=0.05)


# In Python


def plate(
    model: ecad.Model, name: str, hole: float = 0, size: tuple[float, float] = (60, 40)
) -> ecad.Part:
    part = model.add_part(name)
    outline = part.add_sketch(f"{name} outline")
    outline.rectangle(*size)
    if hole:
        outline.circle(hole, at=(size[0] / 2, size[1] / 2))
    part.extrude(outline, 10, name=name)
    return part


def pin(model: ecad.Model, name: str, diameter: float) -> ecad.Part:
    part = model.add_part(name)
    outline = part.add_sketch(f"{name} outline")
    outline.circle(diameter)
    part.extrude(outline, 30, name=name)
    return part


def plates() -> tuple[ecad.Model, ecad.Part, ecad.Part]:
    model = ecad.new("Plates")
    base, lid = plate(model, "Base", 6), plate(model, "Lid")
    lid.move((90, 20, 50))
    lid.turn(20, around="Z")
    return model, base, lid


def spot(part: ecad.Part, at: tuple[float, float, float] = (0, 0, 0)):
    """Where a spot of the part is now."""
    return part._placing.point(at)


def test_three_aligns_do_what_a_rigid_joint_does():
    model, base, lid = plates()
    on = base.face("base/top"), lid.face("lid/bottom")
    down = model.add_align("Down", base, lid, on, offset=2)
    assert down.reverse, "Two faces that already look at each other stay so."
    assert down.left == (2, 1)
    side = model.add_align(
        "Side", base, lid, (base.face("base/l1"), lid.face("lid/l1"))
    )
    assert (side.reverse, side.left) == (False, (1, 0))
    end = model.add_align("End", base, lid, (base.face("base/l2"), lid.face("lid/l2")))
    assert end.left == (0, 0)
    assert spot(lid) == close((0, 0, 12), abs=1e-6)
    assert model.problems == []
    assert list(model.relationships) == ["down", "side", "end"]
    assert not model.joints

    model.set_variable("gap", 5)
    down.offset = "gap * 2"
    assert spot(lid) == close((0, 0, 20), abs=1e-6)
    model.set_variable("gap", 1)
    assert spot(lid) == close((0, 0, 12), abs=1e-6)

    # The newest one gets the blame, and the others go on holding.
    top = base.face("base/top"), lid.face("lid/top")
    model.add_align("Wrong", base, lid, top, offset=40)
    [problem] = model.problems
    assert problem.where.endswith("joints/wrong")
    assert '"Down"' in problem.message
    assert spot(lid) == close((0, 0, 12), abs=1e-6)
    model.relationships["Wrong"].remove()
    assert model.problems == []


def test_a_pin_is_centered_in_a_hole_and_turns_there():
    model, base, _ = plates()
    peg = pin(model, "Peg", 6)
    peg.move((3, 7, 40))
    peg.turn(30, around="X")
    held = base.face("base/o1"), peg.face("peg/o1")
    center = model.add_center("In", base, peg, held)
    assert center.left == (1, 1)
    x, y, _ = spot(peg)
    assert (x, y) == close((30, 20), abs=1e-6)


def test_a_tab_goes_halfway_between_two_walls():
    model = ecad.new("Tab")
    slot, tab = plate(model, "Slot"), plate(model, "Tab", size=(10, 40))
    tab.move((3, 5, 20))
    walls = (slot.face("slot/l2"), slot.face("slot/l4"))
    ends = (tab.face("tab/l2"), tab.face("tab/l4"))
    center = model.add_center("Mid", slot, tab, (walls, ends))
    assert center.left == (2, 1)
    assert spot(tab, (5, 0, 0))[0] == close(30, abs=1e-6)
    side = center.data.sides[0]
    assert side.between == ("slot/l2", "slot/l4")


@pytest.mark.parametrize(
    ("reverse", "offset", "far"), [(False, 0, 4), (False, 1, 5), (True, 0, -4)]
)
def test_a_roller_touches_a_flat_face(reverse: bool, offset: float, far: float):
    model, base, _ = plates()
    roll = pin(model, "Roll", 8)
    roll.move((-30, 3, 30))
    roll.turn(80, around="Y")
    on = base.face("base/top"), roll.face("roll/o1")
    touch = model.add_tangent("Touch", base, roll, on, offset=offset, reverse=reverse)
    assert touch.left == (2, 2)
    ends = [spot(roll, (0, 0, z))[2] for z in (0, 30)]
    assert ends == close([10 + far] * 2, abs=1e-6)


def test_round_faces_touch_from_outside_and_a_pin_in_its_hole_from_inside():
    model, base, _ = plates()
    thin, roll = pin(model, "Thin", 4), pin(model, "Roll", 8)
    thin.move((29, 20, 0))
    roll.move((-30, 3, 3))
    inside = model.add_tangent(
        "In", base, thin, (base.face("base/o1"), thin.face("thin/o1"))
    )
    x, y, _ = spot(thin)
    assert math.hypot(x - 30, y - 20) == close(1, abs=1e-6)
    assert inside.left == (2, 1)
    model.add_tangent("Out", thin, roll, (thin.face("thin/o1"), roll.face("roll/o1")))
    (x, y, _), (u, v, _) = spot(thin), spot(roll)
    assert math.hypot(x - u, y - v) == close(6, abs=1e-6)
    wide = roll.face("roll/o1"), base.face("base/o1")
    with pytest.raises(ValueError, match="wider than the hole"):
        model.add_tangent("No", roll, base, wide)


def test_an_angle_follows_its_formula_and_works_with_a_hinge():
    model, base, lid = plates()
    model.set_variable("lean", 30)
    edges = (base.edge("base/l1 & base/top"), lid.edge("lid/l1 & lid/bottom"))
    model.add_revolute("Hinge", base, lid, edges)
    tops = base.face("base/top"), lid.face("lid/top")
    angle = model.add_angle("Open", base, lid, tops, "lean")
    assert angle.left == (0, 0)

    def rise() -> float:
        x, y, z = (a - b for a, b in zip(spot(lid, (0, 1, 0)), spot(lid), strict=True))
        return math.degrees(math.atan2(abs(z), math.hypot(x, y)))

    assert rise() == close(30, abs=1e-5)
    model.set_variable("lean", 50)
    assert rise() == close(50, abs=1e-5)
    # Its hinge has no room for it.
    model.joints["Hinge"].limits = (0, 10)
    [problem] = model.problems
    assert "Hinge" in str(problem) or "Open" in str(problem)


@pytest.mark.parametrize(("asked", "turned"), [(180, 180), (30, 30), (0, 0)])
def test_an_angle_between_faces_is_the_one_that_was_asked_for(asked: int, turned: int):
    """Also if the opposite way round would be nearer."""
    model, base, lid = plates()
    if not asked:
        lid.turn(170, around="X")
    tops = base.face("base/top"), lid.face("lid/top")
    lean = model.add_angle("Lean", base, lid, tops, asked)
    assert not lean.reverse
    up = lid._placing.way((0, 0, 1))[2]
    assert up == pytest.approx(math.cos(math.radians(turned)), abs=1e-6)


def test_a_motion_link_and_a_relationship_work_together():
    model = ecad.new("Gears")
    base = plate(model, "Base", 6)
    wheels = [plate(model, name, 6, (20, 20)) for name in ("One", "Two")]
    joints = [
        model.add_revolute(
            f"Pin {wheel.id}",
            base,
            wheel,
            (base.face("base/top"), wheel.face(f"{wheel.id}/bottom")),
        )
        for wheel in wheels
    ]
    model.add_motion_link("Gear", *joints, ratio=-2)
    one = wheels[0]
    sides = base.face("base/l2"), one.face("one/l2")
    angle = model.add_angle("Held", base, one, sides, 30)
    assert angle.left == (0, 0)
    angle.angle = 40
    first, second = (joint.angle for joint in joints)
    assert first is not None
    assert second == close(-2 * first, abs=1e-4)


REFUSED: dict[str, Callable[[ecad.Model, ecad.Part, ecad.Part], object]] = {
    "from 0 to 180": lambda m, a, b: m.add_angle(
        "x", a, b, (a.face("base/top"), b.face("lid/top")), 200
    ),
    "has to be a round face": lambda m, a, b: m.add_tangent(
        "x", a, b, (a.face("base/top"), b.face("lid/top"))
    ),
    "two different ones": lambda m, a, b: m.add_center(
        "x", a, b, ((a.face("base/top"), a.face("base/top")), b.face("lid/top"))
    ),
    "measured from something flat": lambda m, a, b: m.add_align(
        "x", a, b, (a.face("base/o1"), b.edge("lid/l1 & lid/top")), offset=3
    ),
}


@pytest.mark.parametrize("message", REFUSED)
def test_what_can_not_be_is_refused_and_changes_nothing(message: str):
    model, base, lid = plates()
    before = to_text(model.file)
    with pytest.raises(ValueError, match=message):
        REFUSED[message](model, base, lid)
    assert to_text(model.file) == before


# The file


def test_messages_call_it_a_relationship():
    model, base, lid = plates()
    model.set_variable("gap", 2)
    faces = base.face("base/top"), lid.face("lid/bottom")
    model.add_align("Down", base, lid, faces, offset="gap")
    with pytest.raises(ValueError, match='used by relationship "down"'):
        model.remove_variable("gap")
    with pytest.raises(ValueError, match="A relationship needs two different parts"):
        model.add_align("Self", base, base, faces)
    with pytest.raises(ValueError, match="halfway between two things"):
        model.add_center("Middle", base, lid, faces)


def test_it_is_easy_to_read_in_the_file_and_comes_back(tmp_path: Path):
    model, base, lid = plates()
    model.add_align(
        "Down", base, lid, (base.face("base/top"), lid.face("lid/bottom")), offset=2
    )
    text = to_text(model.file)
    [joint] = json.loads(text)["documents"][0]["joints"]
    assert joint == {
        "id": "down",
        "name": "Down",
        "kind": "align",
        "parts": ["base", "lid"],
        "sides": [{"on": "base/top"}, {"on": "lid/bottom"}],
        "reverse": True,
        "offset": 2,
    }
    path = tmp_path / "a.ecad.json"
    model.save(path)
    again = ecad.open(path)
    assert to_text(again.file) == text
    assert spot(again.parts["lid"]) == close(spot(lid), abs=1e-6)


def test_a_face_that_is_gone_says_so_and_what_could_be_there():
    model, base, lid = plates()
    model.add_align("Side", base, lid, (base.face("base/l1"), lid.face("lid/l1")))
    text = to_text(model.file).replace('"base/l1"', '"base/gone"')
    file, _ = parse(text)
    [problem] = ecad.Model(file).problems
    assert problem.where.endswith("joints/side/sides/item 1/on")
    assert "gone" in problem.message
    assert {it.part for it in problem.choices} == {"base"}
    assert "base/top" in {it.name for it in problem.choices}


def test_it_goes_with_its_part_and_a_copy_has_its_own():
    model, base, lid = plates()
    model.add_align("Side", base, lid, (base.face("base/l1"), lid.face("lid/l1")))
    [document] = model.documents.values()
    copy = document.duplicate()
    [own] = copy.relationships.values()
    assert own.id != "side"
    made = [step.id for step in copy.data.steps]
    assert (own.data.sides[1].on or "").split("/")[0] in made
    assert model.problems == []
    gone = lid.remove(dependents="remove")
    assert "side" in gone.joints
    assert not document.relationships


def test_changes_say_relationships_in_words():
    model, base, lid = plates()
    before = model.file.model_copy(deep=True)
    side = base.face("base/l1"), lid.face("lid/l1")
    one = model.add_align("Side", base, lid, side, offset=2)
    [added] = [it for it in compare(before, model.file) if it.kind == "added"]
    assert added.text == (
        'Added relationship "Side" between base and lid, which aligns base/l1 with'
        " lid/l1, 2 mm apart."
    )
    before = model.file.model_copy(deep=True)
    one.data.offset, one.data.reverse = 5, True
    assert [it.text for it in compare(before, model.file)] == [
        'Relationship "Side" now holds its parts the opposite way round.',
        'Offset of relationship "Side" changed from 2 to 5 mm.',
    ]


def test_both_sides_can_add_one_and_half_of_each_is_asked_about():
    model, base, lid = plates()
    side = base.face("base/l1"), lid.face("lid/l1")
    model.add_align("Side", base, lid, side)
    start = model.file
    ours, theirs = (ecad.Model(start.model_copy(deep=True)) for _ in range(2))
    for each, name, face in ((ours, "Down", "top"), (theirs, "End", "l2")):
        a, b = each.parts["base"], each.parts["lid"]
        on = a.face(f"base/{face}"), b.face(f"lid/{face}")
        each.add_align(name, a, b, on)
    # Each moved the lid, so only where that is has to be chosen.
    _, conflicts = merge(start, ours.file, theirs.file)
    assert [it.key for it in conflicts] == ["documents/plates/parts/lid/place"]
    merged, _ = merge(start, ours.file, theirs.file, {conflicts[0].key: "ours"})
    assert merged
    assert {it.id for it in merged.documents[0].joints} == {"side", "down", "end"}

    ours, theirs = (start.model_copy(deep=True) for _ in range(2))
    ours.documents[0].joints[0].reverse = True  # pyrefly: ignore[missing-attribute]
    theirs.documents[0].joints[0].offset = 3.0  # pyrefly: ignore[missing-attribute]
    merged, conflicts = merge(start, ours, theirs)
    assert merged is None
    assert len(conflicts) == 1

    # Its parts go along with its sides, also if the other one only changes a size.
    ours.documents[0].joints[0].parts = ("lid", "base")
    merged, _ = merge(start, ours, theirs, {conflicts[0].key: "theirs"})
    assert merged
    assert merged.documents[0].joints[0].parts == ("base", "lid")


# The page


def ask(hand: Hand, joint: str, **more: object) -> mt.JointMet:
    reply = hand.desk.answer(
        mt.MeetJoint.model_validate(
            {
                "kind": "meet_joint",
                "id": 1,
                "document": hand.sent(),
                "seats": hand.seats,
                "joint": joint,
                "stays": False,
                **more,
            }
        )
    )
    assert isinstance(reply, mt.JointMet)
    return reply


def test_the_page_hears_where_the_parts_go_and_what_is_left():
    model, base, lid = plates()
    on = base.face("base/top"), lid.face("lid/bottom")
    model.add_align("Down", base, lid, on, reverse=False)
    # As the page has it before OK, with the lid still lying flat.
    data = model.file.documents[0].parts[1]
    data.place = None
    hand = Hand(model)
    plain, nearer = ask(hand, "down"), ask(hand, "down", nearest=True)
    assert plain.left == nearer.left == mt.WaysLeft(slides=2, turns=1)
    assert (plain.flips, nearer.flips) == (None, True)
    (turned,) = [it.place for it in plain.parts if it.id == "lid"]
    assert turned
    assert turned.turned, "It faces the same way, so it had to turn over."
    (moved,) = [it.place for it in nearer.parts if it.id == "lid"]
    assert moved
    assert moved.moved == close((0, 0, 10))
    assert moved.turned is None


def test_dragging_on_the_page_slides_the_lid_along_its_face():
    model, base, lid = plates()
    on = base.face("base/top"), lid.face("lid/bottom")
    model.add_align("Down", base, lid, on)
    hand = Hand(model)
    assert hand.look().freedoms == 3
    hand.hold("lid", (0, 0, 0))
    pulled = hand.pull(shift={"x": 15, "y": 5, "z": 30})
    (place,) = [it.place for it in pulled.places if it.id == "lid"]
    assert place
    now = Placing.of(PartPlace.model_validate(place.model_dump()))
    for at, by in (((0, 0, 0), (15, 5, 0)), ((60, 0, 0), (15, 5, 0))):
        was = spot(lid, at)
        went = [a - b for a, b in zip(now.point(at), was, strict=True)]
        assert went == close(by, abs=0.05), "It turned, or left the face."
