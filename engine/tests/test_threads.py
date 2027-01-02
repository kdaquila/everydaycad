"""Threads that are marked on round faces: where they are, on copies too, and how they
show."""

import json
import math
from pathlib import Path
from typing import Any, get_args

import numpy as np
import pytest
from test_gltf import Glb
from test_picture import pixels

import everydaycad as ecad
from everydaycad import drawing, format
from everydaycad import format_types as ft
from everydaycad.api import AnyStep, Part
from everydaycad.changes import compare
from everydaycad.measure import FaceThread, volume
from everydaycad.memory import Memory
from everydaycad.meshing import cut_into_triangles, read_mesh
from everydaycad.rebuild import rebuild
from everydaycad.thread_pattern import (
    SMOOTHEST,
    lay_threads,
    lean_at,
    light_at,
    pictures,
    uphill,
)
from everydaycad.threads import COMMON, sizes_for

ROD = "rod/o1"


def rod(across: float | str = 6, high: float = 30) -> tuple[ecad.Model, Part]:
    model = ecad.new("Test")
    model.set_variable("wide", 6)
    part = model.add_part("Bolt")
    sketch = part.add_sketch("Outline")
    sketch.circle(across)
    part.extrude(sketch, high, name="Rod")
    return model, part


def plate(holes: float = 5) -> tuple[ecad.Model, Part, AnyStep]:
    """With a hole near its left end."""
    model = ecad.new("Test")
    model.set_variable("thick", 10)
    part = model.add_part("Plate")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(60, 20)
    top = part.extrude(sketch, "thick", name="Plate").top
    return model, part, part.hole(top, (10, 10), holes, name="Hole")


def threads(part: Part) -> dict[str, list[FaceThread]]:
    return {face.name: face.threads for face in part.faces if face.threads}


def problem(model: ecad.Model) -> tuple[str, str]:
    [found] = model.problems
    return found.where.rpartition("steps/")[2], found.message


# Sizes


def test_the_table_and_the_file_format_have_the_same_sizes():
    assert [*COMMON] == [*get_args(ft.ThreadSize.__value__)]
    assert COMMON["M6"].pitch == 1
    assert COMMON["M10"].pitch == 1.5


@pytest.mark.parametrize(
    ("across", "is_hole", "sizes"),
    [
        (6, False, ["M6"]),
        (5.8, False, ["M6"]),
        (6.5, False, []),
        (8, False, ["M8"]),
        (5, True, ["M6", "M5"]),  # the drill for M6, or M5 at its full width
        (4.2, True, ["M5"]),
        (6, True, ["M6"]),
        (8.5, True, ["M10"]),
        (50, True, []),
    ],
)
def test_what_fits(across: float, is_hole: bool, sizes: list[str]):
    assert sizes_for(across, is_hole) == sizes


@pytest.mark.parametrize("is_hole", [True, False])
def test_every_size_fits_what_is_drawn_for_it(is_hole: bool):
    for size in COMMON.values():
        assert sizes_for(size.usual(is_hole), is_hole)[0] == size.name
        assert size.name in sizes_for(size.width, is_hole)


def test_python_says_what_fits():
    _, part = rod(8)
    assert ecad.thread_sizes(part.face(ROD)) == ["M8"]
    with pytest.raises(ValueError, match="isn't round"):
        ecad.thread_sizes(part.face("rod/top"))


# On one face


def test_a_rod_with_a_thread_stays_a_plain_cylinder(tmp_path: Path):
    model, part = rod()
    before = volume(part.solid)
    plain = model.export(tmp_path / "plain.stl").read_bytes()
    thread = part.thread(ROD, "M6")
    assert model.problems == []
    assert volume(part.solid) == before
    assert model.export(tmp_path / "thread.stl").read_bytes() == plain
    assert threads(part) == {ROD: [FaceThread("M6", 1, False, 30, thread.id)]}
    assert model.threads[thread.id].size == "M6"
    assert (thread.face, thread.pitch, thread.length) == (ROD, 1, None)


def test_a_pitch_of_its_own_follows_a_variable():
    model, part = rod(7)
    model.set_variable("turn", 1.2)
    part.thread(ROD, pitch="turn / 2", left_handed=True)
    [[thread]] = threads(part).values()
    assert (thread.size, thread.pitch, thread.left_handed) == (None, 0.6, True)
    model.set_variable("turn", 2)
    [[thread]] = threads(part).values()
    assert thread.pitch == 1


def test_only_part_of_a_face():
    model, part = rod()
    top = part.thread(ROD, "M6", length=8, start="rod/top")
    bottom = part.thread(ROD, "M6", length=22, start="rod/bottom")
    assert model.problems == []  # they just touch
    [found] = threads(part).values()
    assert [(it.length, it.step) for it in found] == [(8, top.id), (22, bottom.id)]
    marks = model.rebuild().threads[part.id]
    ends = [sorted((it.at[2], it.at[2] + it.way[2] * it.length)) for it in marks]
    assert ends == [pytest.approx([22, 30]), pytest.approx([0, 22])]


def test_the_start_can_be_a_chamfer():
    model, part = rod()
    part.chamfer("rod/o1 & rod/top", 0.5, name="Tip")
    tip = next(it.name for it in part.faces if it.name.startswith("tip/"))
    part.thread(ROD, "M6", length=10, start=tip)
    assert model.problems == []
    [mark] = model.rebuild().threads[part.id]
    assert mark.at[2] == pytest.approx(29.5)


def test_changing_it():
    _model, part = rod()
    thread = part.thread(ROD, "M6")
    thread.set_length(10, "rod/top")
    thread.set_length(12)
    assert (thread.length, thread.start) == (12, "rod/top")
    thread.resize(pitch=0.75)
    thread.left_handed = True
    [[found]] = threads(part).values()
    assert found == FaceThread(None, 0.75, True, 12, thread.id)
    thread.set_length(None)
    thread.resize("M6")
    assert (thread.size, thread.data.pitch, thread.data.reach) == ("M6", None, None)


@pytest.mark.parametrize(
    ("fields", "message"),
    [
        ({}, "Give a common size"),
        ({"size": "M6", "pitch": 1}, "and not both"),
        ({"size": "M7"}, "size has to be"),
        ({"pitch": 0}, "more than 0"),
        ({"size": "M6", "length": 5}, "together with start"),
        ({"size": "M6", "start": "rod/top"}, "together with start"),
        ({"size": "M6", "length": 0, "start": "rod/top"}, "more than 0"),
    ],
)
def test_what_python_refuses(fields: dict[str, Any], message: str):
    model, part = rod()
    with pytest.raises(ValueError, match=message):
        part.thread(ROD, **fields)
    assert "thread" not in {step.data.kind for step in model.steps.values()}


def test_a_size_that_does_not_fit_any_more():
    model, part = rod("wide")
    thread = part.thread(ROD, "M6")
    assert model.problems == []
    model.set_variable("wide", 8)
    message = "M6 doesn't fit this face, which is 8 mm wide. M8 does."
    assert problem(model) == (f"{thread.id}/size", message)


def test_longer_than_the_face():
    model, part = rod()
    thread = part.thread(ROD, "M6", length=31, start="rod/top")
    where, message = problem(model)
    assert where == f"{thread.id}/reach/distance"
    assert message == "This face is only 30 mm long. Make this shorter."


def test_a_face_that_is_not_round():
    model, part = rod()
    thread = part.thread("rod/top", "M6")
    [found] = model.problems
    assert found.where.endswith(f"{thread.id}/face")
    assert "isn't a round face" in found.message
    assert [it.name for it in found.choices] == [ROD]


def test_a_start_that_is_not_at_an_end():
    model, part, _ = plate()
    hole = next(it.name for it in part.faces if it.kind == "cylinder")
    thread = part.thread(hole, "M6", length=5, start="plate/l1")
    [found] = model.problems
    assert found.where.endswith(f"{thread.id}/reach/face")
    assert {it.name for it in found.choices} == {"plate/top", "plate/bottom"}


def test_a_flat_along_the_rod_says_no_end():
    model, part = rod()
    cutter = part.add_sketch("Flat")
    cutter.rectangle(10, 10, at=(2, -5))
    part.cut(cutter, name="Side")
    [flat] = [it.name for it in part.faces if it.name.startswith("side/")]
    part.thread(ROD, "M6", length=5, start=flat)
    [found] = model.problems
    assert "isn't at an end" in found.message


def test_a_face_that_is_gone_is_flagged_and_nothing_is_guessed():
    model, part = rod()
    thread = part.thread(ROD, "M6")
    thread.data.face = "rod/o9"
    [found] = model.problems
    assert found.where.endswith(f"{thread.id}/face")
    assert [it.name for it in found.choices] == [ROD]
    assert model.rebuild().threads == {}


def test_a_split_face_is_flagged():
    """Two walls of a slot that a cut makes from one hole have the same name."""
    model, part = rod(20)
    slot = part.add_sketch("Slot")
    slot.rectangle(40, 4, at=(-20, -2))
    part.cut(slot, name="Slot")
    thread = part.thread(ROD, "M20")
    [found] = model.problems
    assert found.where.endswith(f"{thread.id}/face")
    assert len(found.choices) == 2
    # A piece of it can be picked, and then only that has a thread.
    thread.data.face = found.choices[0].name
    assert [*threads(part)] == [found.choices[0].name]


def test_a_face_that_is_cut_in_two_later_keeps_its_thread():
    model, part = rod(20)
    part.thread(ROD, "M20")
    slot = part.add_sketch("Slot")
    slot.rectangle(40, 4, at=(-20, -2))
    part.cut(slot, name="Slot")
    assert model.problems == []
    assert len(threads(part)) == 2


def test_the_same_place_twice():
    model, part = rod()
    part.thread(ROD, "M6", name="First")
    second = part.thread(ROD, pitch=2, length=5, start="rod/top")
    where, message = problem(model)
    assert where == f"{second.id}/face"
    assert 'a thread on this face already from "First"' in message


@pytest.mark.parametrize(
    ("change", "where"),
    [
        ({"pitch": 1}, "/pitch"),
        ({"face": "rod/o1 & rod/top"}, "/face"),
        ({"reach": {"face": "rod/top", "distance": -1}}, "/reach/distance"),
        ({"face": "gone/o1"}, "/face"),
    ],
)
def test_what_the_check_of_a_file_finds(change: dict[str, Any], where: str):
    model, part = rod()
    thread = part.thread(ROD, "M6")
    data = json.loads(format.to_text(model.file))
    data["documents"][0]["steps"][-1] |= change
    _, found = format.parse(json.dumps(data))
    assert any(it.where.endswith(f"{thread.id}{where}") for it in found)


def test_a_thread_needs_a_size_or_a_pitch():
    model, part = rod()
    thread = part.thread(ROD, "M6")
    thread.data.size = None
    assert problem(model)[0] == thread.id


def test_the_file_is_the_same_after_it_was_read():
    model, part = rod()
    part.thread(ROD, "M6", length="2 * 5", start="rod/top", left_handed=True)
    text = format.to_text(model.file)
    assert '"reach"' in text
    file, found = format.parse(text)
    assert not found
    assert format.to_text(file) == text


def test_what_changed_is_said_in_words():
    model, part = rod()
    old = format.parse(format.to_text(model.file))[0]
    thread = part.thread(ROD, "M6", name="Thread")
    middle = format.parse(format.to_text(model.file))[0]
    [added] = compare(old, middle)
    assert str(added).endswith("which puts M6 on rod/o1.")
    thread.left_handed = True
    thread.set_length(10, "rod/top")
    thread.resize(pitch=2)
    said = {str(it) for it in compare(middle, model.file)}
    assert 'Thread "Thread" is now left-handed.' in said
    assert 'Thread "Thread" now goes for 10 mm from rod/top.' in said


# On copies


def hole_of(part: Part) -> str:
    return next(it.name for it in part.faces if it.kind == "cylinder")


@pytest.mark.parametrize("first", ["thread", "array"])
def test_an_array_takes_the_thread_along(first: str):
    model, part, hole = plate()
    name = hole_of(part)
    if first == "thread":
        part.thread(name, "M6")
    row = part.array_line(hole, "X", 15, count=4, skip=[3])
    if first == "array":
        part.thread(name, "M6")
    assert model.problems == []
    on = threads(part)
    assert [*on] == [name, f"{row.id}/2({name})", f"{row.id}/4({name})"]
    assert all(it == on[name] for it in on.values())


def test_a_thread_on_a_copy_is_only_there():
    model, part, hole = plate()
    name = hole_of(part)
    row = part.array_line(hole, "X", 15, count=3)
    part.thread(f"{row.id}/2({name})", "M6")
    assert model.problems == []
    assert [*threads(part)] == [f"{row.id}/2({name})"]


def test_an_array_of_an_array():
    model, part, hole = plate(holes=2.5)
    name = hole_of(part)
    row = part.array_line(hole, "X", 15, count=2)
    part.thread(name, "M3")
    part.array_line(row, "Y", 5, count=2)
    assert model.problems == []
    assert len(threads(part)) == 4


def test_a_hole_through_a_thicker_place_is_threaded_all_the_way():
    model, part, _ = plate()
    block = part.add_sketch("Block")
    block.rectangle(20, 20, at=(40, 0))
    part.extrude(block, 25, name="Block")
    round = part.add_sketch("Round")
    round.circle(5, at=(20, 10))
    through = part.cut(round, name="Through")
    part.thread("through/o1", "M6")
    part.array_line(through, "X", 30, count=2)
    assert model.problems == []
    assert sorted(it.length for [it] in threads(part).values()) == [10, 25]


def test_a_mirror_turns_the_hand_round():
    model, part, hole = plate()
    middle = part.add_plane("Middle", "YZ", offset=30)
    part.mirror(middle, hole)
    part.thread(hole_of(part), "M6")
    assert model.problems == []
    assert [it.left_handed for [it] in threads(part).values()] == [False, True]


@pytest.mark.parametrize("first", ["thread", "mirror"])
def test_the_mirror_of_a_whole_part(first: str):
    model, part, _ = plate()
    name = hole_of(part)
    if first == "thread":
        part.thread(name, "M6")
    mirror = part.mirror("YZ")
    if first == "mirror":
        part.thread(name, "M6")
    assert model.problems == []
    on = threads(part)
    assert {name: it.left_handed for name, [it] in on.items()} == {
        name: False,
        f"{mirror.id}/2({name})": True,
    }


def test_a_kept_part_brings_its_thread_through_a_combine_and_a_mirror():
    model = ecad.new("Test")
    peg = model.add_part("Peg")
    circle = peg.add_sketch("Circle")
    ring = circle.circle(6, at=(20, 0))
    peg.thread(
        peg.extrude(circle, 30, name="Rod").side(ring.circle_id), "M6", name="Screw"
    )
    base = model.add_part("Base")
    outline = base.add_sketch("Base outline")
    outline.rectangle(40, 20, at=(0, -10))
    base.extrude(outline, 5)
    base.combine(peg, keep=True)
    base.mirror("YZ")
    assert model.problems == []
    found = [it for face in base.faces for it in face.threads]
    assert [(it.size, it.step) for it in found] == [("M6", "screw")] * len(found)
    assert {it.left_handed for it in found} == {True, False}


def test_a_rod_that_is_mirrored_onto_itself_keeps_its_hand():
    model, part = rod()
    part.thread(ROD, "M6")
    arm = part.add_sketch("Arm")
    arm.rectangle(20, 2, at=(0, -1))
    part.extrude(arm, 2, name="Handle")
    part.mirror("YZ")
    assert model.problems == []
    assert {it.left_handed for on in threads(part).values() for it in on} == {False}


def test_a_copy_of_a_part_and_a_mirrored_one():
    model, part = rod()
    copy = model.insert_part(part)
    other = part.mirrored_copy("YZ")
    thread = part.thread(ROD, "M6", length=10, start="rod/top")
    assert model.problems == []
    for each, is_left in ((copy, False), (other, True)):
        [[found]] = threads(each).values()
        assert found == FaceThread("M6", 1, is_left, 10, thread.id)


def test_a_combine_takes_threads_along():
    model, part = rod()
    part.thread(ROD, "M6")
    head = model.add_part("Head")
    sketch = head.add_sketch("Head")
    sketch.circle(12)
    head.extrude(sketch, 4, reverse=True, name="Head")
    head.combine(part, "join")
    assert model.problems == []
    [[found]] = threads(head).values()
    assert (found.size, found.length) == ("M6", 30)


def test_a_hole_that_a_threaded_rod_cuts_is_plain():
    model, part = rod()
    part.thread(ROD, "M6")
    block = model.add_part("Block")
    sketch = block.add_sketch("Block")
    sketch.rectangle(20, 20, at=(-10, -10))
    block.extrude(sketch, 10, name="Block")
    block.combine(part, "cut")
    assert model.problems == []
    assert threads(block) == {}


def test_it_goes_along_when_the_part_is_moved():
    _, part = rod()
    part.thread(ROD, "M6", length=10, start="rod/top")
    part.move((5, 5, 5))
    part.turn(90, "X")
    [[found]] = threads(part).values()
    assert found.length == 10


def test_a_thread_cannot_be_repeated_by_itself():
    _, part = rod()
    thread = part.thread(ROD, "M6")
    with pytest.raises(ValueError, match="goes on every copy by itself"):
        part.array_line(thread, "X", 10, count=2)
    with pytest.raises(ValueError, match="goes on the other side by itself"):
        part.mirror("YZ", thread)


def test_building_only_what_changed_gives_the_same_threads():
    model, part, hole = plate()
    name = hole_of(part)
    thread = part.thread(name, "M6")
    part.array_line(hole, "X", 15, count=3)
    memory = Memory()

    def build() -> Any:
        found = rebuild(model.file, memory=memory)
        fresh = rebuild(model.file)
        assert found.problems == fresh.problems
        assert found.threads == fresh.threads
        return found

    first = build()
    thread.left_handed = True
    second = build()
    # The solid didn't change, so it is the very same.
    assert second.parts["plate"] is first.parts["plate"]
    assert second.threads != first.threads
    thread.set_length(4, "plate/top")
    build()
    model.set_variable("thick", 12)
    build()


# The pattern


def laid(part: Part, model: ecad.Model) -> Any:
    face = part.face(ROD).exact
    cut_into_triangles(part.solid, "normal")
    mesh = read_mesh(face)
    assert mesh
    marks = model.rebuild().threads[part.id]
    found = lay_threads(face, mesh, np.hstack((mesh.points, mesh.normals)), marks)
    assert found
    return found


@pytest.mark.parametrize("left", [False, True])
def test_one_turn_goes_up_by_the_pitch(left: bool):
    model, part = rod()
    part.thread(ROD, "M6", left_handed=left)
    found = laid(part, model)
    x, y, z = found.values[:, :3].T
    u, v = found.places.T
    assert u.min() >= 1
    [mark] = model.rebuild().threads[part.id]
    # On a right-handed thread, going around counterclockwise goes up.
    hand = -1 if left else 1
    off = u * mark.way[2] - (z - hand * np.arctan2(y, x) / math.tau)
    assert np.ptp(abs((off - off[0] + 0.5) % 1 - 0.5)) < 1e-6
    # Square and at one scale: a mm along the axis and around.
    assert np.ptp(v) == pytest.approx(6 * math.pi + 30 / (6 * math.pi), rel=1e-6)
    up = uphill(mark, found.values[:, :3])
    assert (up[:, 2] * mark.way[2] > 0.99).all()
    assert abs((up * found.values[:, 3:]).sum(axis=1)).max() < 1e-9


def test_the_triangles_are_cut_where_a_thread_ends():
    model, part = rod()
    part.thread(ROD, "M6", length=8, start="rod/top")
    found = laid(part, model)
    corners = found.values[found.triangles][..., :3]
    on = found.threaded
    assert corners[on][..., 2].min() == pytest.approx(22)
    assert corners[~on][..., 2].max() == pytest.approx(22)
    ab, ac = corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0]
    out = np.cross(ab, ac)
    area = np.linalg.norm(out, axis=1).sum() / 2
    assert area == pytest.approx(6 * math.pi * 30, rel=0.01)
    # None of them was turned round.
    middle = corners.mean(axis=1) * (1, 1, 0)
    assert ((out * middle).sum(axis=1) > 0).all()


def test_the_pictures_are_what_the_numbers_say():
    normal, shade = pictures()
    [row, *others] = pixels(normal)
    assert all((it == row).all() for it in others)
    wide = len(row)
    leans = np.arctan2(row[:, 0] - 127.5, row[:, 2] - 127.5)
    assert leans == pytest.approx(lean_at((np.arange(wide) + 0.5) / wide), abs=0.01)
    assert shade.startswith(b"\x89PNG")


def test_a_thread_has_flat_sides_and_sharp_edges():
    """Or it looks like wire that is wound around a rod."""
    across = np.arange(1000) / 1000
    leans, light = np.degrees(lean_at(across)), light_at(across)
    is_flat = np.isclose(abs(leans), abs(leans).max())
    assert is_flat.mean() > 0.85
    assert leans[250] == -leans[750] != 0
    # Only a thin line in the root is dark.
    assert light[500] < 0.1
    assert (light > 0.6).mean() > 0.85


def test_what_the_page_gets():
    model, part = rod()
    plain = drawing.draw(part.id, model.rebuild().parts[part.id])
    assert plain.part.threaded is None
    thread = part.thread(ROD, "M6", length=8, start="rod/top")
    built = model.rebuild()
    drawn = drawing.draw(part.id, built.parts[part.id], built.threads[part.id])
    assert drawn.part.threaded
    [face] = [it for it in drawn.part.faces if it.threads]
    assert (face.name, face.threads, face.hollow) == (ROD, [thread.id], None)
    assert drawn.part.key != plain.part.key
    points = drawn.part.points
    last = np.frombuffer(drawn.numbers[-8 * points :], np.float32).reshape(-1, 2)
    heights = np.frombuffer(drawn.numbers[: 12 * points], np.float32).reshape(-1, 3)
    assert (heights[last[:, 0] > 0][:, 2] >= 22 - 1e-5).all()
    assert (last[:, 0] >= 1).sum() == (last[:, 0] > 0).sum() > 0


def test_a_glb_has_it_as_a_second_piece(tmp_path: Path):
    model, part = rod()
    part.material = "polished steel"
    part.thread(ROD, "M6", length=8, start="rod/top", left_handed=True)
    model.add_part("Pin")
    glb = Glb(model.export(tmp_path / "bolt.glb", parts=[part]))
    [mesh] = glb.json["meshes"]
    plain, thread = mesh["primitives"]
    assert "TEXCOORD_1" not in plain["attributes"]
    turns = glb._list(thread["attributes"]["TEXCOORD_1"], np.float32, 2)
    assert np.ptp(turns[:, 0]) == pytest.approx(9, abs=1)
    material = glb.json["materials"][thread["material"]]
    usual = glb.json["materials"][plain["material"]]
    assert "normalTexture" not in usual
    surface = material["pbrMetallicRoughness"]
    shade = surface.pop("baseColorTexture")
    assert surface == {**usual["pbrMetallicRoughness"], "roughnessFactor": SMOOTHEST}
    names = [
        glb.json["images"][it["index"]]["name"]
        for it in (material["normalTexture"], shade)
    ]
    assert names == ["thread normal", "thread shade"]
    assert material["normalTexture"]["texCoord"] == shade["texCoord"] == 1
    counts = [
        glb.json["accessors"][it["indices"]]["count"] // 3 for it in (plain, thread)
    ]
    faces = mesh["extras"]["faces"]
    assert faces[-1]["thread"] == {"size": "M6", "pitch": 1, "left_handed": True}
    assert (faces[-1]["start"], faces[-1]["count"]) == (counts[0], counts[1])
    assert [it["names"] for it in faces].count([ROD]) == 2


def test_it_shows_in_realistic_pictures_only(tmp_path: Path):
    model, part = rod()

    def shot(**how: Any) -> np.ndarray:
        model.picture(tmp_path / "it.png", "front", (120, 160), **how)
        return pixels((tmp_path / "it.png").read_bytes())

    plain, real = shot(), shot(realistic=True)
    thread = part.thread(ROD, "M6", length=15, start="rod/top")
    assert (shot() == plain).all()
    right = shot(realistic=True)
    changed = (abs(right - real) > 6).any(axis=2)
    # Much of a white rod is close to white in the light box, with and without.
    assert changed[20:75, 50:70].mean() > 0.4
    assert not changed[90:].any()  # the lower half
    thread.left_handed = True
    left = shot(realistic=True)
    assert (left != right).any()


def test_a_coat_follows_the_thread(tmp_path: Path):
    model, part = rod()
    part.thread(ROD, "M6")
    part.material = model.add_material("Lacquer", base="glossy paint")
    file = model.export(tmp_path / "rod.glb").read_bytes()
    size = int.from_bytes(file[12:16], "little")
    about = json.loads(file[20 : 20 + size])
    coats = {
        it["name"]: it["extensions"]["KHR_materials_clearcoat"]
        for it in about["materials"]
    }
    assert "clearcoatNormalTexture" not in coats["Lacquer"]
    assert coats["Lacquer thread"]["clearcoatNormalTexture"]["texCoord"] == 1
    assert coats["Lacquer thread"]["clearcoatTexture"]["texCoord"] == 1


def test_the_root_is_dark_in_plastic_too(tmp_path: Path):
    """There the color hardly shows, only what it mirrors."""
    model, part = rod()
    part.thread(ROD, "M6")
    part.material = "plastic"
    file = model.export(tmp_path / "rod.glb").read_bytes()
    size = int.from_bytes(file[12:16], "little")
    about = json.loads(file[20 : 20 + size])
    [thread] = [it for it in about["materials"] if it["name"] == "plastic thread"]
    [specular] = thread["extensions"].values()
    shade = thread["pbrMetallicRoughness"]["baseColorTexture"]
    assert specular == {"specularColorTexture": shade}
    assert about["extensionsUsed"] == ["KHR_materials_specular"]


@pytest.mark.parametrize(("per_turn", "shows"), [(6, True), (1.85, False)])
def test_no_stripes_from_far_away(tmp_path: Path, per_turn: float, shows: bool):
    model, part = rod(high=60)
    part.thread(ROD, "M6")
    part.material = "brass"
    wide = 120
    model.picture(
        tmp_path / "it.png",
        "front",
        (wide, wide),
        realistic=True,
        close_up=(0, 0, 30),
        across=wide / per_turn,
    )
    shot = pixels((tmp_path / "it.png").read_bytes())
    down = shot[wide // 4 : -wide // 4, wide // 2].astype(int)
    assert (np.ptp(down, axis=0).max() > 60) == shows


def test_a_mesh_has_no_round_faces(tmp_path: Path):
    model, _part = rod()
    file = model.export(tmp_path / "rod.stl")
    [scan] = model.import_file(file, unit="mm")
    with pytest.raises(ValueError, match="no round faces"):
        scan.thread("rod-2/all", "M6")
