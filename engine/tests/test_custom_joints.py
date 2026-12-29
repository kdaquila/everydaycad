"""Joints by what they leave free: every mix of slides and turns, whether or not it has
a name, in the solver, the file, Python, and the page's messages."""

import itertools
import math
from pathlib import Path
from typing import Any, Literal

import numpy as np
import pytest
from test_dragging import Hand
from test_gltf import Glb
from test_joints import again, bar, flat, off, rim, two_plates
from test_relationships import ask, plate

import everydaycad as ecad
from everydaycad import format
from everydaycad.api import JointPlace
from everydaycad.assembling import Assembly, is_nearer_over, over, seat_of
from everydaycad.changes import compare
from everydaycad.format_types import EcadDocument, PartPlace
from everydaycad.freeing import (
    WAYS,
    Turns,
    axes_of,
    free_in,
    half_round,
    is_all_free,
    named,
    turned_over,
)
from everydaycad.joints import Frame, matrix
from everydaycad.versions import merge

close = pytest.approx
AROUND = {"x": (1, 0, 0), "y": (0, 1, 0), "z": (0, 0, 1)}
TURNS: tuple[Turns, ...] = (None, "x", "y", "z", "free")
SLIDES = [
    "".join(it) for count in range(4) for it in itertools.combinations(WAYS, count)
]
MIXES = [
    (slides, turns)
    for slides, turns in itertools.product(SLIDES, TURNS)
    if not is_all_free(slides, turns)
]


def written(slides: str, turns: Turns) -> dict[str, Any]:
    """What the file has for a joint with just this free."""
    if it := named(slides, turns):
        z = {} if it.z_is == "z" else {"z_is": it.z_is}
        x = {} if it.x_is == "x" else {"x_is": it.x_is}
        return {"kind": it.kind, **z, **x}
    found: dict[str, Any] = {"kind": "custom"}
    if slides:
        found["slides"] = [*slides]
    if turns:
        found["turns_around"] = turns
    return found


def somewhere(rng: np.random.Generator) -> Frame:
    turn = rng.normal(size=4)
    return Frame(rng.normal(size=3) * 30, matrix(turn / np.linalg.norm(turn)))


def two_parts(slides: str, turns: Turns, place: PartPlace | None) -> EcadDocument:
    here = {"at": {"kind": "point", "on": "origin"}}
    joint = {"id": "j", "name": "J", "parts": ["a", "b"], "places": [here, here]}
    parts: list[dict[str, Any]] = [{"id": "a", "name": "A"}, {"id": "b", "name": "B"}]
    parts[1]["place"] = place and place.model_dump()
    joints = [{**joint, **written(slides, turns)}]
    return EcadDocument.model_validate(
        {"id": "d", "name": "D", "parts": parts, "steps": [], "joints": joints}
    )


def test_every_mix_holds_all_but_what_it_says():
    rng = np.random.default_rng(3)
    for slides, turns in MIXES:
        seats = somewhere(rng), somewhere(rng)
        place = PartPlace.model_validate(
            {"moved": (20, -30, 10), "turned": {"around": (1, 2, 3), "angle": 100}}
        )
        document = two_parts(slides, turns, place)
        joint = document.joints[0]
        assert "".join(free_in(joint)[0]) == slides
        assert free_in(joint)[1] == turns
        made = Assembly(document, {"j": seats}, {})
        assert made.problems == [], (slides, turns)
        turning = 0 if turns is None else 3 if turns == "free" else 1
        assert made.left_between("j") == (len(slides), turning), (slides, turns)
        a, b = (
            (
                np.array(at.point(seat.at.tolist())),
                np.column_stack([at.way(way) for way in seat.ways.T.tolist()]),
            )
            for at, seat in zip(made.placings.values(), seats, strict=True)
        )
        gap = (b[0] - a[0]) @ a[1]
        for number, way in enumerate(WAYS):
            if way not in slides:
                assert gap[number] == close(0, abs=1e-6), (slides, turns, way)
            if turns in {None, way}:
                along = a[1][:, number] @ b[1][:, number]
                assert along == close(1, abs=1e-6), (slides, turns, way)


def test_names_go_by_one_direction_of_the_places():
    assert named("", None) == ("rigid", "z", "x")
    assert named("", "x") == ("revolute", "x", "x")
    assert named("y", None) == ("slider", "y", "x")
    assert named("x", "x") == ("cylindrical", "x", "x")
    assert named("z", "x") == ("pin-slot", "x", "z")
    assert named("xz", "y") == ("planar", "y", "x")
    assert named("", "free") == ("ball", "z", "x")
    assert len([it for it in MIXES if named(*it)]) == 20
    for slides, turns in MIXES:
        joint = two_parts(slides, turns, None).joints[0]
        assert sorted(axes_of(joint)) == ["x", "y", "z"]
        frame = seat_of(joint, Frame(np.zeros(3), np.eye(3)))
        assert np.linalg.det(frame.ways) == close(1)


@pytest.mark.parametrize("turns", [None, "x", "y", "z"])
def test_turning_a_place_over_in_the_file_is_what_the_solver_does(turns: Turns):
    model, one, two = two_plates()
    on = rim(one, 1, "top"), JointPlace(rim(two, 2), turn=20, offset=(1, 2, 3))
    joint = model.add_joint("J", one, two, on, slides="", turns=turns, flip=False)
    places = joint.data.places
    assert places
    _, before = model.rebuild().joints["j"]
    wanted = over(joint.data, seat_frame(before))
    places[1] = turned_over(places[1], turns)
    _, after = model.rebuild().joints["j"]
    assert seat_frame(after).at == close(wanted.at, abs=1e-9)
    assert seat_frame(after).ways == close(wanted.ways, abs=1e-9)


def seat_frame(plane: Any) -> Frame:
    from everydaycad.assembling import frame_of

    return frame_of(plane)


def test_a_joint_goes_the_nearer_way_and_leaves_what_is_free():
    model, one, two = two_plates()
    two.move((25, 7, 60))
    two.turn(10, around="Z", about=(25, 7, 60))
    on = flat(one, "top"), flat(two, "bottom")
    joint = model.add_joint("J", one, two, on, slides="xy", turns="z")
    assert joint.kind == "planar"
    assert (joint.slides, joint.turns, joint.left) == ("xy", "z", (2, 1))
    places = joint.data.places
    assert places
    assert places[1].reverse, "The two faces looked at each other already."
    assert two._placing.moved == close((25, 7, 3), abs=1e-6)
    assert two._placing.way((1, 0, 0)) == close(
        (math.cos(math.radians(10)), math.sin(math.radians(10)), 0), abs=1e-6
    )
    joint.remove()
    # Turned over on purpose, the lid lies on its other side.
    joint = model.add_joint("J", one, two, on, slides="xy", turns="z", flip=False)
    assert two._placing.way((0, 0, 1)) == close((0, 0, -1), abs=1e-6)


def test_the_nearer_way_for_what_turns_around_x():
    """x has to point the other way there, which `reverse` never does."""
    model, one, two = two_plates()
    two.turn(170, around="Z")
    on = rim(one, 1, "top"), rim(two, 1, "top")
    joint = model.add_joint("Tilt", one, two, on, turns="x")
    assert (joint.kind, joint.turns) == ("revolute", "x")
    assert joint.data.places
    assert joint.data.places[1].turn == 180
    assert two._placing.way((1, 0, 0)) == close((-1, 0, 0), abs=1e-6)
    assert '"z_is": "x"' in format.to_text(model.file)
    seats = model.rebuild().joints["tilt"]
    now = [it._placing for it in (one, two)]
    assert not is_nearer_over(joint.data, seats, now)
    joint.drive(angle=30)
    assert joint.angle == close(30)
    assert off(joint) == close(0, abs=1e-6)


@pytest.mark.parametrize("turns", ["x", "y", "z"])
@pytest.mark.parametrize("tilt", [0, 20])
def test_two_faces_that_meet_are_near_0(turns: Turns, tilt: float):
    model, one, two = two_plates()
    two.move((25, 7, 60))
    if turns and tilt:
        two.turn(tilt, around=AROUND[turns], about=(25, 7, 60))
    on = flat(one, "top"), flat(two, "bottom")
    joint = model.add_joint("J", one, two, on, turns=turns, limits=(-30, 30))
    assert joint.angle is not None
    assert abs(joint.angle) == close(tilt, abs=1e-6)
    way = two._placing.way((0, 0, 1))
    assert way[2] == close(1 if turns == "z" else math.cos(math.radians(tilt)))

    model.file.documents[0].parts[1].place = PartPlace(moved=(25, 7, 60))
    places = joint.data.places
    assert places
    places[1] = places[1].model_copy(update={"reverse": False, "turn": 0.0})
    met = ask(Hand(model), "j", nearest=True)
    turned = turned_over(places[1], turns) if met.flips else places[1]
    if met.halves:
        turned = half_round(turned, turns)
    places[1] = turned
    assert joint.angle == close(0, abs=1e-6), "The page is told the same."


@pytest.mark.parametrize(
    ("slides", "turns", "around"),
    [("", "x", "X"), ("", "y", "Y"), ("x", "free", "Z"), ("z", "x", "X")],
)
def test_parts_can_stay_tilted_around_what_is_free(
    slides: str, turns: Turns, around: Literal["X", "Y", "Z"]
):
    model, one, two = two_plates()
    two.move((25, 7, 60))
    two.turn(35, around=around)
    if turns == "free":
        two.turn(20, around="X")
    before = two._placing
    on = flat(one, "top"), flat(two, "bottom")
    joint = model.add_joint("J", one, two, on, slides=slides, turns=turns, stay=True)
    assert off(joint) == close(0, abs=1e-6)
    now = two._placing
    assert now.moved == close(before.moved, abs=1e-6)
    assert now.way((1, 2, 3)) == close(before.way((1, 2, 3)), abs=1e-6)


def test_a_custom_joint_is_easy_to_read_and_comes_back():
    model, one, two = two_plates()
    on = rim(one, 1, "top"), rim(two, 1)
    joint = model.add_joint("Float", one, two, on, slides="yx", description="Loose")
    assert joint.kind == "custom"
    assert (joint.slides, joint.turns, joint.left) == ("xy", None, (2, 0))
    assert (joint.limits, joint.slide_limits) == (None, None)
    assert (joint.angle, joint.distance) == (None, None)
    text = format.to_text(model.file)
    assert '"kind": "custom"' in text
    assert '"slides": ["x", "y"]' in " ".join(text.split()).replace("[ ", "[").replace(
        " ]", "]"
    )
    back = again(model).joints["float"]
    assert (back.slides, back.turns, back.description) == ("xy", None, "Loose")
    with pytest.raises(ValueError, match="custom joint can't have limits"):
        model.add_joint("No", one, two, on, slides="xy", limits=(0, 1))
    with pytest.raises(ValueError, match="custom joint can't have slide_limits"):
        model.add_joint("No", one, two, on, slides="xy", slide_limits=(0, 1))
    with pytest.raises(ValueError, match="doesn't turn"):
        joint.limits = (0, 1)
    with pytest.raises(ValueError, match="doesn't slide one way"):
        joint.slide_limits = (0, 1)
    with pytest.raises(ValueError, match="hold nothing"):
        model.add_joint("No", one, two, on, slides="xyz", turns="free")
    with pytest.raises(ValueError, match='not "w"'):
        model.add_joint("No", one, two, on, slides="w")
    assert list(model.joints) == ["float"]


def test_limits_go_with_a_name():
    model, one, two = two_plates()
    on = rim(one, 1, "top"), rim(two, 1)
    joint = model.add_joint(
        *("Slot", one, two, on), slides="y", turns="z", slide_limits=(-3, 3)
    )
    assert (joint.kind, joint.slide_limits) == ("pin-slot", (-3, 3))
    joint.drive(distance=3)
    assert two._placing.moved[1] == close(3)
    with pytest.raises(format.Stuck):
        joint.drive(distance=4)


WRONG: list[tuple[dict[str, Any], str, str]] = [
    ({"kind": "custom", "turns_around": "x"}, "", 'kind "revolute" and z_is "x"'),
    (
        {"kind": "custom", "turns_around": "z", "slides": ["y"]},
        "",
        'kind "pin-slot" and x_is "y"',
    ),
    ({"kind": "custom"}, "", 'kind "rigid"'),
    (
        {"kind": "custom", "turns_around": "free", "slides": [*"xyz"]},
        "",
        "holds nothing",
    ),
    ({"kind": "custom", "slides": [*"xxy"]}, "/slides", "twice"),
    ({"kind": "rigid", "z_is": "x"}, "/z_is", "Leave it out"),
    ({"kind": "slider", "x_is": "y"}, "/x_is", "Only a pin-slot"),
    ({"kind": "pin-slot", "z_is": "x"}, "/x_is", "another direction"),
]


@pytest.mark.parametrize(("change", "where", "message"), WRONG)
def test_there_is_one_way_to_write_each(
    change: dict[str, Any], where: str, message: str
):
    here = {"at": {"kind": "point", "on": "origin"}}
    joint = {"id": "j", "name": "J", "parts": ["a", "b"], "places": [here], **change}
    parts = [{"id": it, "name": it} for it in "ab"]
    file = format.EcadFile.model_validate(
        {
            "version": 1,
            "variables": [],
            "documents": [
                {"id": "d", "name": "D", "parts": parts, "steps": [], "joints": [joint]}
            ],
        }
    )
    [problem] = format.check(file)
    assert problem.where == f"documents/d/joints/j{where}"
    assert message in problem.message


def tab_and_slot() -> tuple[ecad.Model, ecad.Part, ecad.Part]:
    model = ecad.new("Slot")
    slot, tab = plate(model, "Slot", size=(60, 40)), plate(model, "Tab", size=(20, 10))
    tab.move((100, 30, 70))
    return model, slot, tab


def test_a_place_halfway_between_two_faces():
    model, slot, tab = tab_and_slot()
    walls = slot.face("slot/l4"), slot.face("slot/l2")
    sides = tab.face("tab/l4"), tab.face("tab/l2")
    joint = model.add_joint("Fit", slot, tab, (walls, JointPlace(sides)))
    assert joint.kind == "rigid"
    first, second = model.rebuild().joints["fit"]
    assert tuple(first.origin) == close((30, 20, 5))
    assert tuple(second.origin) == close((10, 5, 5))
    assert abs(first.z_dir.X) == close(1)
    middle = tab._placing.point((10, 5, 5))
    assert middle == close((30, 20, 5), abs=1e-6)
    text = format.to_text(model.file)
    assert "between" in text
    assert again(model).joints["fit"].kind == "rigid"
    # What is gone is named, with what could be there instead.
    lost = format.parse(text.replace("tab/l2", "tab/l9").encode())[0]
    [problem] = ecad.Model(lost).problems
    assert problem.where.endswith("places/item 2/between/item 2")
    assert {it.part for it in problem.choices} == {"tab"}
    with pytest.raises(ValueError, match="two different"):
        model.add_joint("No", slot, tab, ((walls[0], walls[0]), sides))
    with pytest.raises(ValueError, match="flat"):
        model.add_joint("No", slot, tab, (walls, ("tab/l1 & tab/top", "tab/l2")))


def test_older_functions_sit_halfway_too():
    model, slot, tab = tab_and_slot()
    walls = slot.face("slot/l4"), slot.face("slot/l2")
    joint = model.add_revolute(
        "Turn", slot, tab, (walls, (tab.face("tab/l4"), "tab/l2"))
    )
    assert joint.angle == close(0)
    assert off(joint) == close(0, abs=1e-6)


def test_what_changed_is_said_in_words():
    model, one, two = two_plates()
    before = model.file.model_copy(deep=True)
    on = rim(one, 1, "top"), rim(two, 1)
    joint = model.add_joint("Float", one, two, on, slides="xy")
    said = [str(it) for it in compare(before, model.file)]
    assert any("which slides along x and y" in it for it in said)
    changes: list[dict[str, Any]] = [
        {"slides": ["z"], "turns_around": "x"},
        {"slides": None},
    ]
    for change in changes:
        now = model.file.model_copy(deep=True)
        it = now.documents[0].joints[0]
        for field, value in change.items():
            setattr(it, field, value)
        said += [str(it) for it in compare(model.file, now)]
    assert 'Joint "Float" now slides along z.' in said
    assert 'Joint "Float" now turns around x.' in said
    assert 'Joint "Float" no longer slides.' in said
    joint.remove()
    model.add_joint("Tilt", one, two, on, turns="z")
    now = model.file.model_copy(deep=True)
    now.documents[0].joints[0].z_is = "y"  # pyrefly: ignore
    [change] = compare(model.file, now)
    assert "has y of its places as its z, instead of z" in str(change)


def test_what_both_sides_free_is_asked_about():
    model, one, two = two_plates()
    model.add_joint("J", one, two, (rim(one, 1, "top"), rim(two, 1)), slides="xy")

    def changed(**fields: object):
        file = model.file.model_copy(deep=True)
        for field, value in fields.items():
            setattr(file.documents[0].joints[0], field, value)
        return file

    file, [conflict] = merge(
        model.file, changed(slides=["x", "z"]), changed(turns_around="free")
    )
    assert file is None
    file, left = merge(
        model.file,
        changed(slides=["x", "z"]),
        changed(turns_around="free"),
        {conflict.key: "theirs"},
    )
    assert left == []
    assert file
    joint = ecad.Model(file).joints["j"]
    assert (joint.slides, joint.turns) == ("xy", "free")
    file, left = merge(model.file, changed(slides=["x", "z"]), changed(name="K"))
    assert left == []


def test_a_copy_has_its_own():
    model, one, two = two_plates()
    on = rim(one, 1, "top"), rim(two, 1)
    model.add_joint("Float", one, two, on, slides="xy")
    home = model.documents["plates"]
    made = home.duplicate_parts([one, two], (0, 100, 0))
    assert [(it.kind, it.slides) for it in made.joints.values()] == [("custom", "xy")]
    # One side stays, and its place goes as far along.
    made = home.duplicate_parts([two], (0, 0, 50), outside=["float"])
    assert model.problems == []
    [joint] = made.joints.values()
    assert (joint.kind, joint.slides, joint.left) == ("custom", "xy", (2, 0))
    [part] = made.parts.values()
    assert part._placing.moved[2] == close(two._placing.moved[2] + 50)


def test_a_copy_of_what_shares_a_place_halfway():
    model = ecad.new("Slot")
    slot, tab = plate(model, "Slot"), plate(model, "Tab")
    halfway = JointPlace((slot.face("slot/l4"), slot.face("slot/l2")))
    joint = model.add_joint("Shared", slot, tab, halfway, slides="xy")
    home = model.documents["slot"]
    with pytest.raises(ValueError, match="halfway between two faces"):
        home.duplicate_parts([tab], (0, 0, 50), outside=["shared"])
    joint.remove()
    # With `stay` it gets a place on each, so that a copy can follow.
    on = halfway, JointPlace((tab.face("tab/l4"), tab.face("tab/l2")))
    joint = model.add_joint("Two", slot, tab, on, slides="xy", stay=True)
    assert len(joint.data.places or ()) == 2
    assert tab._placing.is_drawn
    home.duplicate_parts([tab], (0, 0, 50), outside=["two"])
    assert model.problems == []


def test_a_rigid_group_stills_a_custom_joint():
    model, one, two = two_plates()
    on = rim(one, 1, "top"), rim(two, 1)
    joint = model.add_joint("Float", one, two, on, slides="xy")
    group = model.add_rigid_group("Both", [one, two])
    assert joint.left == (0, 0)
    assert model.problems == []
    group.remove()
    assert joint.left == (2, 0)


def test_the_gltf_file_has_a_hinge_that_goes_around_x(tmp_path: Path):
    model, one, two = two_plates()
    on = rim(one, 1, "top"), rim(two, 1)
    model.add_joint("Tilt", one, two, on, turns="x", limits=(0, 90))
    [hinge] = hinges(model, tmp_path)
    assert hinge["axis"] == close([1, 0, 0])
    assert (hinge["min"], hinge["max"]) == close((0, 90))
    model.joints["tilt"].remove()
    model.add_joint("Float", one, two, on, slides="xy")
    assert hinges(model, tmp_path) == []


def hinges(model: ecad.Model, folder: Path) -> list[dict[str, Any]]:
    path = folder / "it.glb"
    model.export(path)
    nodes = Glb(path).nodes
    return [it["extras"]["hinge"] for it in nodes if "hinge" in it["extras"]]


def test_the_page_hears_which_way_is_nearer_and_what_is_left():
    model, one, two = two_plates()
    two.move((25, 7, 60))
    on = flat(one, "top"), flat(two, "bottom")
    model.add_joint("J", one, two, on, slides="xy", turns="z", flip=False)
    model.file.documents[0].parts[1].place = PartPlace(moved=(25, 7, 60))
    hand = Hand(model)
    met = ask(hand, "j", nearest=True)
    assert met.flips is True
    assert met.left
    assert (met.left.slides, met.left.turns) == (2, 1)
    [part] = [it for it in met.parts if it.id == "two"]
    assert part.place
    assert part.place.moved == close((25, 7, 3), abs=1e-6)
    assert part.place.turned is None


def test_a_long_custom_chain_is_put_together():
    model = ecad.new("Chain")
    parts = [bar(model, name, 40) for name in ("A", "B", "C", "D")]
    for number, (one, two) in enumerate(itertools.pairwise(parts)):
        two.turn(100 + number, around=(1, 2, 3))
        on = rim(one, 2, "top"), rim(two, 1)
        model.add_joint(f"J{number}", one, two, on, slides="xy", turns="x")
    assert model.problems == []
    assert parts[0]._placing.is_drawn
    assert [it.left for it in model.joints.values()] == [(2, 1)] * 3
