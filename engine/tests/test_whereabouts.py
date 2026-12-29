"""`Joint.where`: the numbers that another program needs to move the parts as we do."""

import itertools
import math
from collections.abc import Sequence
from pathlib import Path
from typing import get_args

import numpy as np
import pytest
from test_gltf import Glb, in_scene
from test_joints import EXAMPLES, bar, four_bar, places, rim, two_plates
from test_relationships import pin, plate, plates

import everydaycad as ecad
from everydaycad.api import Joint, JointPlace, Part, Relationship
from everydaycad.freeing import Turns
from everydaycad.joints import TieKind
from everydaycad.placing import Placing, moving, turning
from everydaycad.whereabouts import KINDS as KINDS_OF_SIDES
from everydaycad.whereabouts import JointWhere, RelationshipWhere

close = pytest.approx

KINDS = [
    ("", None),
    ("", "z"),
    ("", "x"),
    ("y", None),
    ("z", "z"),
    ("y", "y"),
    ("x", "z"),
    ("z", "y"),
    ("y", "x"),
    ("xy", "z"),
    ("yz", "x"),
    ("", "free"),
    ("xz", None),
    ("xz", "free"),
    ("xz", "z"),
]
"""What is free, for every kind with a name, some along other axes, and custom ones."""


def there(joint: Joint) -> JointWhere:
    found = joint.where
    assert found is not None, joint.problem
    return found


def held(relationship: Relationship) -> RelationshipWhere:
    found = relationship.where
    assert found is not None, relationship.problem
    return found


def by_the_numbers(where: JointWhere, angle: float, distance: float) -> Placing:
    """How the second part moves if the first one stays, from the numbers alone."""
    turned = turning(angle, where.axis, where.at) if where.axis else Placing()
    if not distance:
        return turned
    [way] = where.slides
    return turned.then(moving([distance * each for each in way]))


def assert_same(a: Placing, b: Placing) -> None:
    """To a rounding: `angle` has 6 digits, which counts for more 100 mm away."""
    for spot in ((0, 0, 0), (100, 0, 0), (0, 100, 0), (0, 0, 100)):
        assert a.point(spot) == close(b.point(spot), abs=1e-5)


def joined(
    slides: str, turns: Turns, *, over: bool, swapped: bool, copies: bool
) -> Joint:
    """A joint between two parts that were moved and turned, at places that lean."""
    model, one, two = two_plates()
    rims = ["one-hole/o1 & one-plate/top", "two-hole/o2 & two-plate/bottom"]
    sides = ["one-plate/l1", "two-plate/top"]
    if copies:
        home = model.add_document("Machine")
        one, two = (model.insert_part(it, document=home) for it in (one, two))
        rims = [it.called(rim) for it, rim in zip((one, two), rims, strict=True)]
        sides = [it.called(side) for it, side in zip((one, two), sides, strict=True)]
    one.move((30, -20, 10))
    one.turn(35, around=(1, 2, 3))
    two.move((5, 60, -15))
    two.turn(-70, around=(3, -1, 1))
    on = (
        JointPlace(one.edge(rims[0]), z=one.face(sides[0]), turn=20, offset=(3, 1, -2)),
        JointPlace(two.edge(rims[1]), z=two.face(sides[1]), turn=-55, offset=(0, 4, 5)),
    )
    pair = (one, two, on)
    if swapped:  # The part that stays is the second one of the joint.
        pair = (two, one, on[::-1])
    return model.add_joint("J", *pair, slides=slides, turns=turns, flip=over)


@pytest.mark.parametrize(("slides", "turns"), KINDS)
def test_moving_the_second_part_by_the_numbers(slides: str, turns: Turns):
    for number, (over, swapped) in enumerate(
        itertools.product((False, True), repeat=2)
    ):
        joint = joined(slides, turns, over=over, swapped=swapped, copies=number > 1)
        first, second = joint.parts
        where = there(joint)
        assert len(where.slides) == len(slides)
        assert (where.axis is None) == (turns in {None, "free"})

        # What it can be driven to.
        start = {"angle": joint.angle, "distance": joint.distance}
        steps = {"angle": 25.0, "distance": -7.0}
        by = {what: step for what, step in steps.items() if start[what] is not None}
        if by:
            was = first._placing, second._placing
            joint.drive(**{it: (start[it] or 0) + step for it, step in by.items()})
            wanted = by_the_numbers(where, by.get("angle", 0), by.get("distance", 0))
            now = was[1].then(wanted).then(was[0].undone).then(first._placing)
            assert_same(second._placing, now)

        # It can go every way that is given, and leaves its place in no other.
        assert joint.left == (len(slides), {None: 0, "free": 3}.get(turns, 1))
        loose = first if swapped else second
        for way in there(joint).slides:
            before, (x, y, z) = loose._placing, way
            by = (4 * x, 4 * y, 4 * z)
            loose.move(by)
            assert_same(loose._placing, before.then(moving(by)))
        where = there(joint)
        if where.axis:
            before = loose._placing
            loose.turn(30, around=where.axis, about=where.at)
            assert_same(loose._placing, before.then(turning(30, where.axis, where.at)))


def side_by_side(where: JointWhere) -> tuple[np.ndarray, np.ndarray]:
    first, second = (
        np.column_stack([side.x, side.y, side.z])
        for side in (where.first, where.second)
    )
    for ways in (first, second):
        assert np.allclose(ways.T @ ways, np.eye(3), atol=1e-9)
        assert np.linalg.det(ways) == close(1)
    return first, second


@pytest.mark.parametrize(("slides", "turns"), [("x", "z"), ("y", "x"), ("z", "y")])
def test_the_two_places_give_the_angle_and_the_distance(slides: str, turns: Turns):
    """So the other program can also start from the places, without our numbers."""
    for over, swapped in itertools.product((False, True), repeat=2):
        joint = joined(slides, turns, over=over, swapped=swapped, copies=False)
        joint.drive(angle=40, distance=6)
        where = there(joint)
        assert where.axis is not None
        first, second = side_by_side(where)
        assert where.first.at != where.second.at == where.at
        apart = np.subtract(where.second.at, where.first.at)
        assert apart @ where.slides[0] == close(6)
        assert np.linalg.norm(apart) == close(6)
        assert where.slides[0] == getattr(where.first, slides)
        assert where.axis == getattr(where.first, str(turns))
        turn = turning(40, where.axis)
        for a, b in zip(first.T, second.T, strict=True):
            assert turn.way(a.tolist()) == close(tuple(b), abs=1e-9)


def test_limits_are_numbers_in_the_same_direction():
    model, one, two = two_plates()
    model.set_variable("far", 30)
    on = rim(one, 1, "top"), rim(two, 1)
    pin = model.add_cylindrical(
        "Pin", one, two, on, limits=(0, "far * 9"), slide_limits=(None, "far / 2")
    )
    where = there(pin)
    assert where.limits == (0, 270)
    assert where.slide_limits == (None, 15)
    pin.drive(angle=200, distance=15)
    assert pin.angle == close(200)
    apart = np.subtract(there(pin).second.at, there(pin).first.at)
    assert apart @ where.slides[0] == close(15)

    # These stop nothing, as nothing counts full turns.
    pin.limits, pin.slide_limits = (-180, 180), None
    assert there(pin).limits is there(pin).slide_limits is None


def test_a_joint_with_a_problem_says_so_and_gives_no_place():
    model, one, two = two_plates()
    first = model.add_revolute("First", one, two, (rim(one, 1, "top"), rim(two, 1)))
    assert first.problem is None
    clash = model.add_revolute("Clash", one, two, (rim(one, 2, "top"), rim(two, 2)))
    assert clash.problem is None
    model.file.documents[0].joints[1].places[1].offset = (5, 0, 0)  # type: ignore[union-attr, index]
    assert "can't be met" in (clash.problem or "")
    assert clash.where is None
    assert there(first)  # That one still holds.
    clash.remove()
    with pytest.raises(ValueError, match="isn't in this model"):
        _ = clash.where

    # Limits that can't be worked out would look like none.
    first.limits = (0, 90)
    first.data.limits.max = "gone"  # type: ignore[union-attr]
    assert "gone" in (first.problem or "")
    assert first.where is None
    first.limits = None
    assert there(first)

    # A lost face, and a part that a combine used up.
    first.data.places[0].at.on = "one-plate/nothing"  # type: ignore[union-attr, index]
    assert first.problem is not None
    assert first.where is None


def test_a_joint_that_others_hold_outside_its_limits_has_a_problem():
    model, _ = four_bar()
    rocker = model.joints["C"]
    now = rocker.angle or 0
    model.joints["O"].limits = (60, 60)
    rocker.limits = (now + 10, now + 20)
    assert "outside its limits" in (rocker.problem or "")
    assert rocker.where is None


def test_a_joint_that_is_off_says_so():
    model, one, two = two_plates()
    joint = model.add_rigid("Glue", one, two, "origin")
    step = one.combine(two)
    assert joint.where is None
    assert "used up" in (joint.problem or "")
    step.remove()
    assert there(joint)


def test_a_part_that_is_turned_around_nothing_is_a_problem():
    model, one, two = two_plates()
    joint = model.add_revolute("Pin", one, two, (rim(one, 1, "top"), rim(two, 1)))
    two.turn(20, about=(0, 0, 0))
    place = model.file.documents[0].parts[1].place
    assert place is not None
    assert place.turned is not None
    place.turned.around = (0, 0, 0)
    assert "points nowhere" in (joint.problem or "")
    assert joint.where is None


def test_a_broken_step_behind_a_joint_is_a_problem():
    """The face still has its name, but without the cut its middle is elsewhere."""
    model = ecad.new("Row")
    model.set_variable("deep", 5)
    one, two, three, other = (plate(model, it) for it in ("One", "Two", "Three", "Far"))
    notch = one.add_sketch("Notch", on=one.face("one/top"))
    notch.rectangle(30, 80, at=(0, -20))
    one.cut(notch, "deep", name="Notch")
    on = ("one/top", "two/bottom")
    first = model.add_revolute("First", one, two, on)
    second = model.add_revolute("Second", two, three, ("two/top", "three/bottom"))
    three.grounded = True
    apart = model.add_revolute("Apart", three, other, ("three/top", "far/bottom"))
    assert there(first).at == (45, 20, 10)
    model.file.variables[0].name = "gone"
    for joint in (first, second):  # The second one hangs on the first.
        assert "Notch" in (joint.problem or "")
        assert joint.where is None
    assert there(apart)  # Nothing about this one is wrong.


@pytest.mark.parametrize("is_late", [False, True])
def test_joints_on_copies_in_the_same_document(is_late: bool):
    """A copy has the shape of its original after all steps of that, which can come later
    in the list. So a broken one there counts for the joints of the copy."""
    model = ecad.new("Row")
    model.set_variable("deep", 10)
    base, original = plate(model, "Base"), plate(model, "Block")
    copy = model.insert_part(original, name="Copy")
    last = model.insert_part(copy, name="Last")
    notch = original.add_sketch("Notch", on="block/top")
    notch.rectangle(30, 80, at=(0, -20))
    original.cut(notch, "deep", name="Notch")
    home = model.file.documents[0]
    if is_late:
        home.steps.sort(key=lambda step: step.kind != "insert")
    assert model.problems == []

    top, bottom = copy.called("block/top"), copy.called("block/bottom")
    first = model.add_revolute("First", base, copy, ("base/top", bottom))
    second = model.add_revolute("Second", copy, last, (top, last.called(bottom)))
    other = model.add_part("Other")
    outline = other.add_sketch("Other outline")
    outline.rectangle(10, 10)
    other.extrude(outline, 5, name="Other")
    # This one is on neither of its parts, and only goes by the copy.
    spot = model.add_ucs("Spot", copy.face(top))
    by_spot = model.add_revolute("By spot", base, other, spot)
    assert there(by_spot).at == (45, 20, 10)

    for joint in (first, second):
        where, moves = there(joint), joint.parts[1]
        assert where.first.at == close(where.second.at)
        before = moves._placing
        joint.drive(angle=(joint.angle or 0) + 30)
        assert_same(moves._placing, before.then(by_the_numbers(where, 30, 0)))

    model.file.variables[0].name = "gone"
    for joint in (first, second, by_spot):
        assert "Notch" in (joint.problem or "")
        assert joint.where is None


def test_a_joint_on_copies_that_go_in_a_circle_has_a_problem():
    model = ecad.new("Row")
    base, block = plate(model, "Base"), plate(model, "Block")
    one, two = model.insert_part(block, name="One"), model.insert_part(block)
    joint = model.add_revolute("Pin", base, one, ("base/top", one.called("block/top")))
    apart = model.add_revolute("Apart", base, block, ("base/bottom", "block/top"))
    model.inserts[one.id].data.original = two.id
    model.inserts[two.id].data.original = one.id
    assert joint.problem
    assert joint.where is None
    assert there(apart)


def test_an_id_that_is_there_twice_is_an_error():
    model, one, two = two_plates()
    on = rim(one, 1, "top"), rim(two, 1)
    first = model.add_revolute("First", one, two, on)
    second = model.add_ball("Second", one, two, on)
    second.data.id = first.id
    for joint in (first, second):
        with pytest.raises(ecad.BuildError, match="More than one joint"):
            _ = joint.where


def test_a_rigid_group_and_its_joints():
    """The group is one body to the solver, but each part has a place of its own."""
    model, one, two = two_plates()
    three = bar(model, "Three", 40)
    three.move((0, 50, 0))
    model.add_rigid_group("Pair", [two, three])
    joint = model.add_revolute("Pin", one, three, (rim(one, 2, "top"), rim(three, 1)))
    where, before = there(joint), two._placing
    assert where.first.at == where.second.at == where.at == (40, 0, 3)
    joint.drive(angle=joint.angle + 30)  # type: ignore[operator]
    assert_same(two._placing, before.then(by_the_numbers(where, 30, 0)))
    model.add_rigid_group("All", [one, two, three])  # Now it rests, and still fits.
    assert there(joint).axis == where.axis == (0, 0, 1)


def test_reading_changes_nothing():
    model, _ = four_bar()
    model.set_variable("rod", 85)  # Now the file has older places than there are.
    text, was = ecad.format.to_text(model.file), places(model)
    for joint in model.joints.values():
        where = there(joint)
        assert where.first.at == close(where.second.at, abs=1e-6)
        assert where.axis == close((0, 0, 1))
    assert ecad.format.to_text(model.file) == text
    assert places(model) == was


@pytest.mark.parametrize("name", ["two-plates", "four-bar", "swing-arm"])
def test_the_gltf_file_says_the_same(name: str, tmp_path: Path):
    model = ecad.open(EXAMPLES / f"{name}.ecad.json")
    next(iter(model.joints.values())).drive(angle=30)
    assert compare(model, tmp_path) > 0


def test_the_gltf_file_says_the_same_the_other_way_round(tmp_path: Path):
    for over, swapped in itertools.product((False, True), repeat=2):
        joint = joined("", "x", over=over, swapped=swapped, copies=over)
        joint.limits = (-100, 80)
        joint.drive(angle=-65)
        assert compare(joint._model, tmp_path) == 1
        joint.limits = (-200, 200)
        assert compare(joint._model, tmp_path) == 1


def compare(model: ecad.Model, folder: Path) -> int:
    """Every hinge that the file has, from what glTF alone says, with `where`."""
    glb = Glb(model.export(folder / "it.glb"))
    count = 0
    for part, node in glb.parts.items():
        extras = node["extras"]
        hinges = [{"at": [0, 0, 0]} | extras["hinge"]] if "hinge" in extras else []
        hinges += [it for it in extras.get("loops", ()) if "axis" in it]
        for hinge in hinges:
            count += 1
            joint = model.joints[hinge["id"]]
            where = there(joint)
            is_first = joint.parts[0].id == part
            side = where.first if is_first else where.second
            space = in_scene(glb, part)
            assert up(space @ [*hinge["at"], 1]) * 1000 == close(side.at, abs=1e-3)
            sign = -1 if is_first else 1
            assert where.axis is not None
            axis = [sign * each for each in where.axis]
            assert up(space[:3, :3] @ hinge["axis"]) == close(axis, abs=1e-6)
            if where.limits is None:
                assert "min" not in hinge
                continue
            assert joint.angle is not None
            ends = [it - joint.angle for it in where.limits]
            assert (hinge["min"], hinge["max"]) == close(ends, abs=1e-5)
    return count


def up(at: Sequence[float]) -> np.ndarray:
    """From Y up, as in glTF, to Z up."""
    return np.array([at[0], -at[2], at[1]])


# Relationships


def test_what_flat_things_and_lines_hold():
    model, base, lid = plates()
    lid.turn(40, around=(1, 1, 0))
    on = base.face("base/top"), lid.face("lid/bottom")
    flush = held(model.add_align("Flat", base, lid, on, offset=4))
    assert (flush.holds, flush.angle, flush.apart) == ("flush", None, None)
    assert flush.first.way == flush.second.way == (0, 0, 1)
    assert (flush.first.at[2], flush.second.at[2]) == close((14, 14))

    on = base.face("base/l1"), lid.face("lid/l1")
    lean = held(model.add_angle("Lean", base, lid, on, angle=30))
    assert (lean.holds, lean.angle) == ("leaning", close(30))
    assert lean.first.way
    assert lean.second.way
    assert between(lean.first.way, lean.second.way) == close(30)


def test_every_kind_has_its_two_sides():
    assert KINDS_OF_SIDES.keys() == {*get_args(TieKind.__value__)}


def between(a: Sequence[float], b: Sequence[float]) -> float:
    return math.degrees(math.acos(np.dot(a, b)))


def test_a_point_has_no_way_and_can_be_on_either_side():
    for swapped in (False, True):
        model, base, lid = plates()
        parts: tuple[Part, Part] = (lid, base) if swapped else (base, lid)
        corner = lid.corners[0]
        face = base.face("base/top")
        on = (corner, face) if swapped else (face, corner)
        found = held(model.add_align("On", *parts, on))
        point, flat = found.first, found.second
        if not swapped:
            point, flat = flat, point
        assert found.holds == "point-on-flat"
        assert (point.kind, flat.kind) == ("point", "flat")
        assert point.way is None
        assert flat.way == close((0, 0, 1))
        assert point.at[2] == close(10)


def test_round_things_that_touch():
    model = ecad.new("Pins")
    one, two = pin(model, "One", 10), pin(model, "Two", 6)
    two.move((30, 5, 2))
    on = one.face("one/o1"), two.face("two/o1")
    found = held(model.add_tangent("Touch", one, two, on, offset=1))
    assert (found.holds, found.apart) == ("touching", close(9))
    assert math.dist(found.first.at[:2], found.second.at[:2]) == close(9)
    base = plate(model, "Base")
    on = base.face("base/top"), two.face("two/o1")
    base.move((0, 0, -80))
    base.turn(10, around="X")
    lying = model.add_tangent("Lying", base, two, on)
    found = held(lying)
    assert (found.holds, found.angle) == ("line-on-flat", close(90))
    assert (found.first.kind, found.second.kind) == ("flat", "line")
    assert found.first.way
    away = np.subtract(found.second.at, found.first.at)
    assert away @ found.first.way == close(0, abs=1e-6)  # The radius is in already.
    lying.data.sides[1].on = "two/nothing"
    assert lying.problem
    assert lying.where is None
