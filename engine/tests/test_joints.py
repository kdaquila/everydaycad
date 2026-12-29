"""Joints: the solver, the file, and Python."""

import itertools
import json
import math
from collections.abc import Callable
from multiprocessing import Pipe
from pathlib import Path
from typing import Any

import numpy as np
import pytest

import everydaycad as ecad
from everydaycad import format
from everydaycad.api import Joint, JointPlace, Model, Part
from everydaycad.changes import compare
from everydaycad.format_types import EcadFile, PartPlace
from everydaycad.measure import Edge, Face
from everydaycad.message_types import Shapes
from everydaycad.worker import Build, _Desk

close = pytest.approx
EXAMPLES = Path(__file__).parents[2] / "examples"
FREE = {
    "rigid": 0,
    "revolute": 1,
    "slider": 1,
    "cylindrical": 2,
    "pin-slot": 2,
    "planar": 3,
    "ball": 3,
}


def bar(model: Model, name: str, long: float | str, at: float = 0) -> Part:
    """A flat bar with a hole at 0 and one at its length, called `name/a` and `/b`."""
    part = model.add_part(name)
    sketch = part.add_sketch(f"{name} outline")
    sketch.rectangle(f"{long} + 10", 10, at=(-5, at - 5))
    plate = part.extrude(sketch, 3, name=f"{name} plate")
    holes = part.add_sketch(f"{name} holes", on=plate.top)
    holes.circle(5, at=(0, at))
    holes.circle(5, at=(long, at))
    part.cut(holes, name=f"{name} hole")
    return part


def rim(part: Part, hole: int, side: str = "bottom") -> Edge:
    """The rim of one of its holes."""
    return part.edge(f"{part.id}-hole/o{hole} & {part.id}-plate/{side}")


def flat(part: Part, side: str) -> Face:
    return part.face(f"{part.id}-plate/{side}")


def pinned(model: Model, name: str, a: Edge, b: Edge) -> Joint:
    parts = [model.parts[it.name.partition("-")[0]] for it in (a, b)]
    return model.add_revolute(name, parts[0], parts[1], (a, b))


def four_bar(rod: float | str = 90) -> tuple[Model, list[Part]]:
    """Frame, crank, rod and rocker, each drawn at the origin."""
    model = ecad.new("Four-bar")
    model.set_variable("rod", rod)
    frame, crank = bar(model, "Frame", 100), bar(model, "Crank", 30)
    link, rocker = bar(model, "Rod", "rod"), bar(model, "Rocker", 60)
    rocker.move((100, 0, 0))
    crank.turn(60, about=(0, 0, 0))
    rocker.turn(100, about=(100, 0, 0))
    pinned(model, "O", rim(frame, 1, "top"), rim(crank, 1))
    pinned(model, "C", rim(frame, 2, "top"), rim(rocker, 1))
    pinned(model, "A", rim(crank, 2, "top"), rim(link, 1))
    pinned(model, "B", rim(link, 2), rim(rocker, 2, "top"))
    model.joints["O"].drive(angle=60)
    return model, [frame, crank, link, rocker]


def off(joint: Joint) -> float:
    """How far apart the two places of a joint are, by the parts where they are now."""
    model = joint._model
    seats = model.rebuild().joints[joint.id]
    a, b = (
        part._placing.point(tuple(seat.origin))
        for part, seat in zip(joint.parts, seats, strict=True)
    )
    return math.dist(a, b)


def places(model: Model) -> list[PartPlace | None]:
    return [part.place for home in model.file.documents for part in home.parts]


def again(model: Model) -> Model:
    """As it is once it was saved and opened."""
    file, problems = format.parse(format.to_text(model.file).encode())
    assert not problems
    return Model(file)


# The kinds


def two_plates(model: Model | None = None) -> tuple[Model, Part, Part]:
    model = model or ecad.new("Plates")
    return model, bar(model, "One", 40), bar(model, "Two", 40)


ADD: dict[str, Callable[..., Joint]] = {
    "rigid": Model.add_rigid,
    "revolute": Model.add_revolute,
    "slider": Model.add_slider,
    "cylindrical": Model.add_cylindrical,
    "pin-slot": Model.add_pin_slot,
    "planar": Model.add_planar,
    "ball": Model.add_ball,
}


@pytest.mark.parametrize("kind", ADD)
def test_each_kind_brings_two_faces_together(kind: str):
    model, one, two = two_plates()
    two.turn(40, (1, 2, 3))
    two.move((30, 50, 20))
    joint = ADD[kind](model, "J", one, two, (flat(one, "top"), flat(two, "bottom")))
    assert (joint.kind, joint.data.kind) == (kind, kind)
    assert model.problems == []
    assert model.documents["Plates"].loose().count == FREE[kind]
    assert one.moved == (0, 0, 0)
    if kind != "ball":  # The faces look at each other.
        assert flat(two, "bottom").normal == close((0, 0, -1))
        assert flat(two, "bottom").center[2] == close(3)
    if kind != "planar":
        assert off(joint) == close(0, abs=1e-8)
    assert places(again(model)) == places(model)


@pytest.mark.parametrize("kind", ["revolute", "slider", "cylindrical", "pin-slot"])
def test_what_a_joint_can_be_driven_to(kind: str):
    model, one, two = two_plates()
    joint = ADD[kind](model, "J", one, two, (flat(one, "top"), flat(two, "bottom")))
    start = flat(two, "bottom").center
    if kind == "slider":
        assert joint.angle is None
        with pytest.raises(ValueError, match="no angle"):
            joint.drive(angle=3)
    else:
        joint.drive(angle=35)
        assert joint.angle == close(35)
    if kind == "revolute":
        assert joint.distance is None
        with pytest.raises(ValueError, match="no distance"):
            joint.drive(distance=3)
        return
    joint.drive(distance="12 + 0.5")
    assert joint.distance == close(12.5)
    now = flat(two, "bottom").center
    way = (1, 0, 0) if kind == "pin-slot" else (0, 0, 1)
    assert [b - a for a, b in zip(start, now, strict=True)] == close(
        [12.5 * each for each in way], abs=1e-8
    )
    assert kind == "slider" or joint.angle == close(35)
    with pytest.raises(ValueError, match="Say where to"):
        joint.drive()


def test_a_joint_that_can_slide_starts_with_its_places_together():
    model, one, two = two_plates()
    two.move((0, 0, 20))
    two.turn(25, about=(0, 0, 0))
    joint = model.add_cylindrical("J", one, two, (rim(one, 1, "top"), rim(two, 1)))
    assert (joint.angle, joint.distance) == close((25, 0))


def test_a_slider_crank():
    model = ecad.new("Engine")
    block, crank = bar(model, "Block", 150), bar(model, "Crank", 30)
    rod, piston = bar(model, "Rod", 80), bar(model, "Piston", 20)
    crank.turn(40, about=(0, 0, 0))
    pinned(model, "Main", rim(block, 1, "top"), rim(crank, 1))
    pinned(model, "Big end", rim(crank, 2, "top"), rim(rod, 1))
    pinned(model, "Small end", rim(rod, 2, "top"), rim(piston, 1))
    # The piston can't get as far as the end of the block, so this can't start with
    # its two places together. It only has to fit.
    along = ("block-plate/l2", "piston-plate/l2")
    at = JointPlace(rim(block, 2, "top"), z=along[0], x="Z", offset=(6, 0, 0))
    on = (at, JointPlace(rim(piston, 1), z=along[1], x="Z"))
    bore = model.add_slider("Bore", block, piston, on)
    assert model.problems == []
    assert model.documents["Engine"].loose().count == 1
    for angle in range(-180, 180, 90):
        model.joints["Main"].drive(angle=angle)
        turned = math.radians(angle)
        reach = 30 * math.cos(turned)
        reach += math.sqrt(80**2 - (30 * math.sin(turned)) ** 2)
        assert bore.distance == close(reach - 150)
        assert piston.moved[:2] == close((reach, 0), abs=1e-8)
        assert piston.turned is None
    with pytest.raises(ecad.Stuck):
        bore.drive(distance=0)


def test_flip_and_a_place_of_its_own():
    model, one, two = two_plates()
    faces = (flat(one, "top"), flat(two, "top"))
    joint = model.add_rigid("Same way", one, two, faces, flip=False)
    assert flat(two, "top").normal == close((0, 0, 1))
    joint.remove()
    assert flat(two, "top").center[2] == close(3)
    joint = model.add_rigid("Facing", one, two, faces)
    assert flat(two, "top").normal == close((0, 0, -1))
    joint.remove()
    far = (0, 0, 7)
    on = JointPlace(rim(two, 1), z=flat(two, "top"), turn=90, offset=far)
    model.add_rigid("Own", one, two, (JointPlace(rim(one, 1, "top"), z="Z"), on))
    # 7 mm above the bottom of the second one is on top of the first.
    assert flat(two, "bottom").center[2] == close(3 - 7)
    assert two._placing.point((40, 0, 0))[1] == close(-40)


def test_one_place_is_shared_as_drawn():
    model, one, two = two_plates()
    ucs = model.add_ucs("Hinge", model.add_point("P", at=(10, 0, 5)))
    two.move((0, 0, 30))
    joint = model.add_revolute("J", one, two, ucs)
    assert two.moved == (0, 0, 0)  # That is where the place is the same for both.
    joint.drive(angle=90)
    assert two._placing.point((10, 0, 5)) == close((10, 0, 5))
    with pytest.raises(ValueError, match="nothing to flip"):
        model.add_rigid("K", one, two, ucs, flip=True)


# Parts that stay where they are


def test_parts_that_stay_as_drawn_share_one_place():
    model, one, two = two_plates()
    for part in (one, two):
        part.move((5, 6, 7))
    before = places(model)
    joint = model.add_rigid("J", one, two, (rim(one, 1), rim(two, 2)), stay=True)
    assert len(joint.data.places or ()) == 1
    assert places(model) == before
    assert model.problems == []


@pytest.mark.parametrize("kind", ADD)
@pytest.mark.parametrize("over", [False, True])
def test_moved_parts_stay_where_they_are(kind: str, over: bool):
    model, one, two = two_plates()
    one.turn(20, (1, 2, 3))
    two.turn(20, (1, 2, 3))
    if over:  # Upside down, around a line in its own plane.
        two.turn(180, tuple(two._placing.way((1, 0, 0))))
    two.turn(33, tuple(two._placing.way((0, 0, 1))))
    two.move((30, 50, 20))
    spots = [(0, 0, 0), (7, 8, 9)]
    before = [part._placing.point(it) for part in (one, two) for it in spots]
    on = (flat(one, "top"), flat(two, "top"))
    joint = ADD[kind](model, "J", one, two, on, stay=True)
    assert model.problems == []
    assert off(joint) == close(0, abs=1e-8)
    after = [part._placing.point(it) for part in (one, two) for it in spots]
    for was, now in zip(before, after, strict=True):
        assert now == close(was, abs=1e-8)
    assert places(again(model)) == places(model)


def test_a_place_that_points_elsewhere_is_measured_from_the_origin():
    model, one, two = two_plates()
    two.move((30, 0, 0))
    before = places(model)
    side = two.face("two-plate/l1")
    joint = model.add_rigid("J", one, two, (flat(one, "top"), side), stay=True)
    second = (joint.data.places or [])[1]
    assert getattr(second.at, "on", None) == "origin"
    assert places(model) == before
    assert off(joint) == close(0, abs=1e-9)


def test_a_ball_stays_at_any_angle():
    model, one, two = two_plates()
    two.turn(30, (1, 1, 0))
    two.move((3, 4, 25))
    before = places(model)
    joint = model.add_ball("J", one, two, (rim(one, 1), rim(two, 2)), stay=True)
    assert model.problems == []
    assert places(model) == before
    assert off(joint) == close(0, abs=1e-8)


def test_what_cannot_stay():
    model, one, two = two_plates()
    two.turn(33, (1, 2, 3))
    before = model.file.model_copy(deep=True)
    on = (flat(one, "top"), flat(two, "top"))
    with pytest.raises(ValueError, match=r"can't stay as they are.*Nothing was added"):
        model.add_rigid("J", one, two, on, stay=True)
    with pytest.raises(ValueError, match="on each of them"):
        model.add_rigid("J", one, two, flat(one, "top"), stay=True)
    assert model.file == before


def test_what_a_joint_cannot_sit_on():
    model, one, two = two_plates()
    axis = model.add_axis("Line", "Z")
    with pytest.raises(ValueError, match="JointPlace"):
        model.add_revolute("J", one, two, axis)  # pyrefly: ignore
    with pytest.raises(ValueError, match="two different parts"):
        model.add_rigid("J", one, one, "origin")
    with pytest.raises(ValueError, match="with on, or with at"):
        model.add_revolute("J", one, two)
    two.move((1, 0, 0))
    with pytest.raises(ValueError, match="was moved"):
        model.add_revolute("J", one, two, at=(0, 0, 0), direction=(0, 0, 1))
    swapped = (flat(two, "bottom"), flat(one, "top"))
    with pytest.raises(ValueError, match="This side of the joint is part"):
        model.add_rigid("J", one, two, swapped)
    assert not model.joints


# Moving


def test_a_four_bar_goes_round():
    model, [frame, *_] = four_bar()
    assert model.problems == []
    home = model.documents["Four-bar"]
    loose = home.loose()
    assert (loose.count, loose.idle, loose.clashing) == (1, [], [])
    assert loose.parts == ["crank", "rod", "rocker"]
    joints = [*model.joints.values()]
    before = places(model)
    for angle in [*range(60, 180, 60), *range(-180, 60, 60), 60]:
        model.joints["O"].drive(angle=angle)
        assert max(map(off, joints)) < 1e-8
        assert frame.moved == (0, 0, 0)
    flat = [(it and it.moved, it and it.turned and it.turned.angle) for it in before]
    now = [
        (it and it.moved, it and it.turned and it.turned.angle) for it in places(model)
    ]
    for old, new in zip(flat[1:], now[1:], strict=True):
        assert new[0] == close(old[0], abs=1e-7)
        assert new[1] == close(old[1], abs=1e-7)


def test_moving_one_part_takes_the_others_along():
    model, [frame, crank, _, rocker] = four_bar()
    joints = [*model.joints.values()]
    crank.turn(20, about=(0, 0, 0))
    assert max(map(off, joints)) < 1e-8
    assert model.joints["O"].angle is not None
    before = places(model)
    with pytest.raises(ecad.Stuck, match=r'Part "crank" can\'t go there.*"O"'):
        crank.move((0, 0, 5))
    assert places(model) == before
    # The one that is grounded takes everything with it.
    frame.move((0, 0, 50))
    assert max(map(off, joints)) < 1e-8
    assert rocker.moved[2] == close(50 + 3)


def test_the_first_part_stays_unless_another_is_grounded():
    model, one, two = two_plates()
    assert (one.grounded, two.grounded) == (True, False)
    two.grounded = True
    assert (one.grounded, two.grounded) == (False, True)
    two.move((0, 0, 40))
    model.add_rigid("J", one, two, (flat(one, "top"), flat(two, "bottom")))
    assert two.moved == (0, 0, 40)
    assert flat(one, "top").center[2] == close(40)
    assert places(again(model)) == places(model)
    two.grounded = False
    assert one.grounded
    one.grounded = False
    assert not one.grounded and model.file.documents[0].parts[0].grounded is False
    assert model.documents["Plates"].loose().count == 6
    one.grounded = two.grounded = True
    assert one.grounded and two.grounded


def test_nothing_grounded_moves_as_one():
    model, one, two = two_plates()
    one.grounded = False
    model.add_revolute("J", one, two, (rim(one, 1, "top"), rim(two, 1)))
    two.move((0, 0, 40))
    assert one.moved == close((0, 0, 40))
    assert off(model.joints["J"]) < 1e-8


def test_a_changed_size_brings_the_others_along():
    model, _ = four_bar()
    before = places(model)
    joints = [*model.joints.values()]
    model.set_variable("rod", 97)
    assert model.problems == []
    assert max(map(off, joints)) < 1e-8
    assert places(model) == before  # The file still has where they started.
    where = model.parts["rocker"].turned
    # It is worked out from the file, so opening it gives the very same.
    assert again(model).parts["rocker"].turned == where
    model.documents["Four-bar"].settle()
    assert places(model) != before
    assert model.parts["rocker"].turned == where
    assert again(model).parts["rocker"].turned == where


def test_going_back_and_forth_never_drifts():
    model, _ = four_bar()
    before = places(model)
    for _ in range(4):
        for size in (95, 90):
            model.set_variable("rod", size)
            assert model.problems == []
    assert places(model) == before
    model.documents["Four-bar"].settle()
    assert places(model) == before


def test_places_that_are_only_a_rounding_apart_fit():
    model, _ = four_bar()
    before = [part._placing for part in model.parts.values()]
    model.set_variable("rod", 90.004)
    assert model.problems == []
    after = [part._placing for part in model.parts.values()]
    assert all(
        math.dist(a.moved, b.moved) < 0.05 for a, b in zip(before, after, strict=True)
    )
    assert model.documents["Four-bar"].loose().count == 1


# Problems


def test_joints_that_clash_and_joints_that_do_nothing():
    model, _ = four_bar()
    model.set_variable("rod", 250)
    [problem] = model.problems
    assert problem.where == "documents/four-bar/joints/b"
    assert problem.message.startswith(
        'This can\'t be met together with "O", "C" and "A".'
    )
    loose = model.documents["Four-bar"].loose()
    assert loose.clashing == [["o", "c", "a", "b"]]
    assert model.joints["B"].angle is None
    with pytest.raises(ecad.Stuck, match="has a problem"):
        model.joints["B"].drive(angle=1)
    with pytest.raises(ecad.BuildError, match="can't be met"):
        model.export("never.glb")
    model.set_variable("rod", 90)
    assert model.problems == []

    model, one, two = two_plates()
    pinned(model, "J", rim(one, 1, "top"), rim(two, 1))
    pinned(model, "K", rim(one, 1, "bottom"), rim(two, 1, "bottom")).remove()
    model.add_revolute("L", one, two, (rim(one, 1, "top"), rim(two, 1)))
    assert model.documents["Plates"].loose().idle == ["j", "l"]
    assert model.problems == []


def test_a_lost_name_is_flagged_and_holds_nothing():
    model, one, two = two_plates()
    model.add_revolute("J", one, two, (rim(one, 2, "top"), rim(two, 2)))
    text = format.to_text(model.file).replace("two-hole/o2", "two-hole/o7")
    file, _ = format.parse(text.encode())
    model = Model(file)
    [problem] = model.problems
    assert problem.where == "documents/plates/joints/j/places/item 2/at/on"
    assert {it.part for it in problem.choices} <= {"two"}
    assert model.joints["J"].angle is None
    model.parts["Two"].move((0, 0, 9))  # Nothing holds it.
    assert model.documents["Plates"].loose().count == 0


def test_a_joint_on_the_wrong_part_is_a_problem():
    model, one, two = two_plates()
    model.add_revolute("J", one, two, (rim(one, 1, "top"), rim(two, 1)))
    joint = model.joints["J"].data
    assert joint.places
    joint.places.reverse()
    assert [it.where for it in model.problems][:1] == [
        "documents/plates/joints/j/places/item 1/at/on"
    ]


@pytest.mark.parametrize(
    ("change", "where"),
    [
        ({"places": []}, "places"),
        ({"places": None}, ""),
        ({"kind": "screw"}, "joints"),
        ({"parts": ["one", "one"]}, "parts"),
        ({"places": [{"at": {"kind": "point", "on": "origin"}, "turn": "no"}]}, "turn"),
    ],
)
def test_what_is_written_wrong(change: dict[str, Any], where: str):
    model, one, two = two_plates()
    model.add_slider("J", one, two, "origin")
    data = model.file.model_dump(mode="json", exclude_none=True)
    [joint] = data["documents"][0]["joints"]
    joint |= change
    joint = {name: value for name, value in joint.items() if value is not None}
    data["documents"][0]["joints"] = [joint]

    try:
        _, problems = format.parse(json.dumps(data).encode())
    except format.FormatError as error:
        problems = error.problems
    assert problems
    assert any(where in it.where for it in problems)


# With the rest


def test_removing_what_a_joint_needs():
    model, one, two = two_plates()
    model.add_revolute("J", one, two, (rim(one, 1, "top"), rim(two, 1)))
    with pytest.raises(ValueError, match="joints/j"):
        two.steps["Two hole"].remove(dependents="refuse")
    assert "Two hole" in two.steps
    two.remove(dependents="remove")
    assert not model.joints
    assert model.problems == []


def test_a_copied_document_has_its_own_joints():
    model, _ = four_bar()
    copy = model.documents["Four-bar"].duplicate("Other")
    assert model.problems == []
    model.joints["o"].drive(angle=100)
    assert copy.joints["O"].angle == close(60)
    assert copy.joints["O"].parts[0].id == "frame-2"
    copy.joints["O"].drive(angle=80)
    assert model.joints["o"].angle == close(100)


def test_renaming_a_line_is_followed():
    model, one, two = two_plates()
    joint = model.add_rigid("J", one, two, (one.face("one-plate/l1"), "two-plate/l3"))
    assert joint.data.places
    assert [it.at and it.at.on for it in joint.data.places] == [
        "one-plate/l1",
        "two-plate/l3",
    ]
    assert joint.data.places[1].z == "two-plate/l3"
    assert model.problems == []


def test_removing_a_joint_leaves_the_parts_where_they_are():
    model, _ = four_bar()
    model.set_variable("rod", 97)
    there = {id: part._placing for id, part in model.parts.items()}
    model.joints["B"].remove()
    model.joints["A"].remove()
    assert {id: part._placing for id, part in model.parts.items()} == there


def moved(model: Model, change: Callable[[Model], object]) -> EcadFile:
    other = again(model)
    change(other)
    return other.file


def test_places_that_joints_tie_are_taken_from_one_side():
    from everydaycad.merge import merge

    model, _ = four_bar()
    base = model.file
    ours = moved(model, lambda it: it.joints["O"].drive(angle=90))
    theirs = moved(model, lambda it: it.joints["O"].drive(angle=30))
    both, [conflict] = merge(base, ours, theirs)
    assert both is None
    both, conflicts = merge(base, ours, theirs, {conflict.key: "theirs"})
    assert both and not conflicts
    assert both == theirs

    # One that nothing ties to them is no part of that.
    loose = again(model)
    bar(loose, "Loose", 10)
    base = loose.file
    ours = moved(loose, lambda it: it.joints["O"].drive(angle=90))
    theirs = moved(loose, lambda it: it.parts["Loose"].move((0, 99, 0)))
    both, conflicts = merge(base, ours, theirs)
    assert both and not conflicts
    assert Model(both).joints["O"].angle == close(90)
    assert Model(both).parts["Loose"].moved == (0, 99, 0)


@pytest.mark.dormant  # The one above has a part that nothing ties to the others.
def test_two_mechanisms_on_one_base_are_apart():
    from everydaycad.merge import merge

    model = ecad.new("Two")
    base, a, b = bar(model, "Base", 50), bar(model, "A", 20), bar(model, "B", 20)
    pinned(model, "P", rim(base, 1, "top"), rim(a, 1))
    pinned(model, "Q", rim(base, 2, "top"), rim(b, 1))
    ours = moved(model, lambda it: it.joints["P"].drive(angle=90))
    theirs = moved(model, lambda it: it.joints["Q"].drive(angle=30))
    both, conflicts = merge(model.file, ours, theirs)
    assert both and not conflicts
    assert Model(both).joints["P"].angle == close(90)
    assert Model(both).joints["Q"].angle == close(30)


def test_what_changed_is_said_in_words():
    model, one, two = two_plates()
    before = again(model).file
    model.add_slider("J", one, two, (flat(one, "top"), flat(two, "bottom")))
    two.grounded = True
    said = [str(it) for it in compare(before, model.file)]
    assert 'Part "Two" now stays in place when joints move others.' in said
    [added] = [it for it in said if 'joint "J"' in it]
    assert added == (
        'Added joint "J" between one and two, at the center of one-plate/top, '
        "z along one-plate/top and at the center of two-plate/bottom, "
        "z along two-plate/bottom, turned round."
    )


def test_the_page_gets_where_the_joints_put_the_parts():
    model, _ = four_bar()

    def shapes() -> Shapes:
        text = format.to_text(model.file).encode()
        message = _Desk(Pipe()[0])._build(Build("a.ecad.json", "r", text)).message
        size = int.from_bytes(message[:4], "little")
        return Shapes.model_validate_json(message[4 : 4 + size])

    assert shapes().placed is None
    model.set_variable("rod", 97)
    found = {it.id: it for it in shapes().placed or []}
    assert found and "frame" not in found
    rocker = model.parts["rocker"]
    assert found["rocker"].place and found["rocker"].was
    assert found["rocker"].place.turned and rocker.turned
    assert found["rocker"].place.turned.angle == close(rocker.turned[0])
    model.set_variable("rod", 250)
    assert [it.where for it in shapes().problems] == ["documents/four-bar/joints/b"]


def test_step_and_glb_have_the_parts_in_place(tmp_path: Path):
    from build123d import import_step

    model, parts = four_bar()
    model.set_variable("rod", 97)
    shape = import_step(model.export(tmp_path / "a.step"))
    found = sorted(tuple(it.center()) for it in shape.solids())
    exact = sorted(tuple(part.solid.center()) for part in parts)
    assert np.array(found) == close(np.array(exact), abs=1e-5)
    assert model.export(tmp_path / "a.glb").stat().st_size


def test_old_hinges_mean_what_they_did():
    for name in ("two-plates", "swing-arm"):
        path = EXAMPLES / f"{name}.ecad.json"
        model = ecad.open(path)
        assert model.problems == []
        assert format.to_text(model.file) == path.read_text(encoding="utf-8")
        found = {(it.kind, it.angle) for it in model.joints.values()}
        assert found == {("revolute", 0)}
        assert places(model) == [None] * len(model.parts)


def chain(first: float | str = 50) -> tuple[Model, list[Part], list[Joint]]:
    """Three bars, each hinged on the one before."""
    model = ecad.new("Arm")
    if isinstance(first, str):
        model.set_variable(first, 50)
    parts = [bar(model, "Base", first), bar(model, "Upper", 80), bar(model, "Hand", 20)]
    joints = [
        pinned(model, f"J{at}", rim(a, 2, "top"), rim(b, 1))
        for at, (a, b) in enumerate(itertools.pairwise(parts))
    ]
    return model, parts, joints


def test_driving_one_joint_leaves_the_others_as_they_are():
    _, parts, (first, second) = chain()
    first.drive(angle=30)
    second.drive(angle=40)
    first.drive(angle=-50)
    assert [first.angle, second.angle] == close([-50, 40])
    first.drive(angle=1e6)  # As quick as any other.
    assert [first.angle, second.angle] == close([-80, 40])
    # Whatever stays, a joint can be the one that moves its first part.
    parts[2].grounded = True
    place = parts[2].moved
    first.drive(angle=10)
    assert [first.angle, second.angle] == close([10, 40]) and parts[2].moved == place
    assert max(off(first), off(second)) < 1e-9


def test_what_hangs_on_a_loop_comes_along_as_it_is():
    model, parts = four_bar()
    arm = bar(model, "Arm", 20)
    # Its first circle is o3, as the joints mention an o1 and an o2.
    hung = pinned(model, "Hung", rim(parts[3], 2, "top"), rim(arm, 3))
    hung.drive(angle=25)
    model.joints["o"].drive(angle=100)
    assert (hung.angle, model.joints["o"].angle) == close((25, 100))
    assert max(map(off, model.joints.values())) < 1e-6


def test_parts_stay_put_when_something_that_held_them_changes():
    def after(change: Callable[[Model], object]) -> list[float]:
        model, _, _ = chain("long")
        model.set_variable("long", 90)
        change(model)
        return [part.moved[0] for part in model.parts.values()][-2:]

    assert after(lambda model: model.parts["base"].remove("remove")) == close([90, 170])
    ground = after(lambda model: setattr(model.parts["upper"], "grounded", True))
    assert ground == close([90, 170])


def test_a_turn_that_is_off_is_no_rounding():
    model = ecad.new("Tilt")
    a, b = bar(model, "A", 40), bar(model, "B", 40)
    model.add_rigid("R", a, b, (flat(a, "top"), flat(b, "bottom")))
    turned = JointPlace(flat(a, "top"), turn=0.5)
    model.add_rigid("S", a, b, (turned, flat(b, "bottom")))
    assert [it.where for it in model.problems] == ["documents/tilt/joints/s"]
