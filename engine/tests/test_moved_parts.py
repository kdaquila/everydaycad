"""Parts that aren't where they were drawn: everything that looks at them goes by where
they are, and nothing that builds them does."""

import json
import math
from multiprocessing import Pipe
from pathlib import Path

import numpy as np
import pytest
from test_exporting import gaps, read_solids, read_stl, volume_of
from test_gltf import Glb

import everydaycad as ecad
from everydaycad import format
from everydaycad.api import Model, Part
from everydaycad.changes import compare
from everydaycad.drawing import draw
from everydaycad.format_types import EcadFile, PartPlace, Turn
from everydaycad.merge import merge
from everydaycad.message_types import Measure, Measured, Thing
from everydaycad.placing import Placing
from everydaycad.worker import Answer, Build, Question, _Desk

close = pytest.approx
PLATES = Path(__file__).parents[2] / "examples" / "two-plates.ecad.json"


@pytest.fixture
def model() -> Model:
    return ecad.new("Box")


@pytest.fixture
def box(model: Model) -> Part:
    """40 x 20 x 10, with a corner at 0, 0, 0 and a hole of 6 at (10, 10)."""
    part = model.add_part("Box")
    outline = part.add_sketch("Outline")
    outline.rectangle(40, 20)
    body = part.extrude(outline, 10, name="Body")
    hole = part.add_sketch("Hole outline", on=body.top)
    hole.circle(6, at=(10, 10))
    part.cut(hole, None, name="Hole")
    return part


def corners_of(part: Part) -> list[tuple[float, float, float]]:
    return sorted(corner.at for corner in part.corners)


def test_moving_and_turning(box: Part):
    assert box.moved == (0, 0, 0) and box.turned is None
    box.move((5, 0, "1 mm + 1 mm"))
    box.move((0, 1, 0))
    assert box.moved == (5, 1, 2)
    box.turn(90)  # about its middle, which is now at 25, 11, 7
    assert box.turned == (90, (0, 0, 1))
    assert corners_of(box)[0] == (15, -9, 2) and corners_of(box)[-1] == (35, 31, 12)
    box.turn(-90, about=(25, 11, 7))
    assert box.moved == close((5, 1, 2)) and box.turned is None
    box.put_back()
    assert box._part.place is None

    box.turn(180, around=(0, 2, 0), about=(0, 0, 0))
    assert box.turned == (180, (0, 1, 0))
    assert corners_of(box)[0] == (-40, 0, -10)
    box.place(moved=(1, 2, 3), turned=(30, "X"))
    assert box.moved == (1, 2, 3) and box.turned == (30, (1, 0, 0))
    box.place()
    assert box._part.place is None


def test_what_isnt_a_direction(box: Part):
    for wrong in ("W", (0, 0, 0), (1, 2), (0, math.inf, 0)):
        with pytest.raises(ValueError, match="direction"):
            box.turn(30, around=wrong)  # pyrefly: ignore
    assert box._part.place is None


def test_measuring_goes_by_where_the_part_is(model: Model, box: Part):
    other = model.add_part("Other")
    outline = other.add_sketch("Other outline")
    outline.rectangle(40, 20)
    other.extrude(outline, 10, name="Other body")
    assert len(model.overlaps()) == 1
    other.move((50, 0, 0))
    assert ecad.distance(box, other) == 10
    assert not model.overlaps()
    other.turn(30, "Z")
    side, wall = other.face("other-body/l1"), box.face("body/l1")
    assert ecad.angle(side, wall) == 30
    assert side.normal == close((0.5, -math.sqrt(3) / 2, 0), abs=1e-6)
    assert close(70) == other.solid.bounding_box().center().X
    # What it is doesn't change.
    assert other.size == (40, 20, 10) and other.volume == 8000

    box.turn(90, "X", about=(0, 0, 0))
    [hole] = [face for face in box.faces if face.kind == "cylinder"]
    assert hole.center == (7, -5, 10) and hole.radius == 3
    rim = box.edge("hole/o1 & body/top")
    assert rim.center == (10, -10, 10) and rim.ends == []
    assert box.edge("body/l1 & body/top").ends == [(0, -10, 0), (40, -10, 0)]


def test_nothing_is_built_again_and_names_stay(model: Model, box: Part):
    built, names = model.rebuild(), [face.name for face in box.faces]
    box.turn(37, (1, 2, 3))
    box.move((900, 0, 0))
    assert model.rebuild() is built
    assert [face.name for face in box.faces] == names


def test_sketches_and_extrudes_go_by_the_part_as_it_was_drawn(model: Model, box: Part):
    box.move((0, 0, 500))
    lid = model.add_part("Lid")
    outline = lid.add_sketch("Lid outline", on="body/top")
    outline.rectangle(5, 5)
    lid.extrude(outline, 3, name="Lid body")
    assert lid.face("lid-body/top").center[2] == 13


def test_exact_after_any_turn(box: Part):
    drawn = {corner.name: corner.at for corner in box.corners}
    box.turn(77.7, (3, -2, 5), about=(400, 300, -200))
    placing = Placing.of(box._part.place)
    for corner in box.corners:
        x, y, z = placing.point(drawn[corner.name])
        exact = corner.exact
        assert math.dist((x, y, z), (exact.X, exact.Y, exact.Z)) < 1e-9


def test_notes_come_along(model: Model, box: Part):
    note = box.add_note("rounder", "body/top", (30, 10, 10))
    box.turn(90, "X", about=(0, 0, 0))
    box.move((0, 0, 7))
    assert note.at == (30, -10, 17) and note.view == (0, -1, 0)
    assert note.on.name == "body/top"
    before = note.data.spot.model_copy()
    note.pin("body/top", (30, -10, 17))
    assert note.data.spot == before  # so it doesn't matter when it is pinned
    with pytest.raises(ValueError, match=r"is \(30.0, -10.0, 17.0\)"):
        note.pin("body/top", (30, 5, 17))
    assert not model.problems


def test_a_picture_shows_it_in_its_place(model: Model, box: Part, tmp_path: Path):
    # The same box, turned a quarter and moved, or drawn that way.
    twin = ecad.new("Twin")
    part = twin.add_part("Twin")
    outline = part.add_sketch("Outline")
    outline.rectangle(20, 40, at=(10, 0))
    body = part.extrude(outline, 10, name="Body")
    hole = part.add_sketch("Hole outline", on=body.top)
    hole.circle(6, at=(20, 10))
    part.cut(hole, None, name="Hole")
    box.turn(90, about=(0, 0, 0))
    box.move((30, 0, 0))

    def seen(of: Model, **how: object) -> bytes:
        return of.picture(tmp_path / "a.png", size=(300, 200), **how).read_bytes()  # pyrefly: ignore

    assert corners_of(box) == corners_of(part)
    for view in ("top", "front"):
        assert seen(model, view=view) == seen(twin, view=view)
    cut = {"x": 20}
    assert seen(model, view="right", cut=cut) == seen(twin, view="right", cut=cut)


def test_a_cut_along_a_face_goes_by_where_it_is(model: Model, box: Part):
    box.move((0, 0, 100))
    assert close(110) == model._flat("body/top").origin.Z


def test_a_cut_along_a_plane_goes_along_with_its_part(model: Model, box: Part):
    plane = box.add_plane("Middle", "YZ", offset=20)
    corner = box.add_ucs("Corner")
    apart = model.add_plane("Apart", "YZ", offset=20)
    box.turn(90, about=(0, 0, 0))
    box.move((0, 0, 5))
    for on in (plane, "middle/plane"):
        cut = model._flat(on)
        assert tuple(cut.origin) == close((0, 20, 5))
        assert tuple(cut.z_dir) == close((0, 1, 0), abs=1e-12)
    assert tuple(model._flat(corner).origin) == close((0, 0, 5))
    assert tuple(model._flat(apart).origin) == close((20, 0, 0))
    # What is built on it stays as drawn.
    assert tuple(plane.exact.origin) == close((20, 0, 0))


def test_step_and_stl_have_it_in_its_place(model: Model, box: Part, tmp_path: Path):
    box.turn(33, (1, 2, 3))
    box.move((100, 0, 0))
    expected = box.solid.bounding_box()
    [solid] = read_solids(model.export(tmp_path / "a.step"))
    assert solid.volume == close(box.volume)
    found = solid.bounding_box()
    assert [*found.min, *found.max] == close([*expected.min, *expected.max], abs=1e-5)
    triangles = read_stl(model.export(tmp_path / "a.stl", fineness="fine"))
    assert not gaps(triangles)
    assert volume_of(triangles) == close(box.volume, rel=1e-3)
    low, high = triangles.min(axis=(0, 1)), triangles.max(axis=(0, 1))
    assert [*low, *high] == close([*expected.min, *expected.max], abs=0.02)


def in_the_world(glb: Glb, part: str) -> np.ndarray:
    """Where a part's points end up, in mm with Z up, for any glTF program."""

    def turned(points: np.ndarray, node: dict[str, list[float]]) -> np.ndarray:
        x, y, z, w = node.get("rotation", [0, 0, 0, 1])
        way = np.array((x, y, z))
        return points + 2 * np.cross(way, np.cross(way, points) + w * points)

    points = glb.mesh(part)[0].astype(np.float64)
    at: str | None = part
    while at:
        node = glb.parts[at]
        points = turned(points, node) + node["translation"]
        at = next((it for it in glb.parts if at in glb.children(it)), None)
    return points[:, [0, 2, 1]] * (1000, -1000, 1000)


def test_gltf_turns_the_node_and_leaves_the_mesh(tmp_path: Path):
    model = ecad.open(PLATES)
    model.joints["Pin"].remove()
    base, arm = model.parts["base"], model.parts["arm"]
    drawn = Glb(model.export(tmp_path / "drawn.glb"))
    assert not any("rotation" in node for node in drawn.nodes)
    base.turn(90, "X")
    base.move((0, 0, 40))
    arm.turn(50, (1, 2, 3))
    placed = Glb(model.export(tmp_path / "placed.glb"))
    assert placed.data == drawn.data
    assert placed.parts["base"]["extras"] == drawn.parts["base"]["extras"]
    for part in (base, arm):
        exact = [
            Placing.of(part._part.place).point(it)
            for it in in_the_world(drawn, part.id)
        ]
        assert np.abs(in_the_world(placed, part.id) - exact).max() < 1e-3


def test_a_hinge_that_moves_with_its_parts_stays_the_same(tmp_path: Path):
    model = ecad.open(PLATES)
    drawn = Glb(model.export(tmp_path / "drawn.glb"))
    model.parts["base"].turn(30, "Y", about=(1, 2, 3))  # The arm comes along.
    placed = Glb(model.export(tmp_path / "placed.glb"))
    assert "rotation" not in placed.parts["arm"]
    assert placed.parts["arm"]["translation"] == close(
        drawn.parts["arm"]["translation"]
    )


def test_hinge_limits_count_from_where_the_part_is(tmp_path: Path):
    model = ecad.open(PLATES)
    [joint] = next(iter(model.documents.values())).joints.values()
    joint.limits = (-90, 90)
    joint.drive(angle=30)
    model.parts["base"].turn(50, (1, 2, 3))
    hinge = Glb(model.export(tmp_path / "a.glb")).parts["arm"]["extras"]["hinge"]
    assert (hinge["min"], hinge["max"]) == close((-120, 60))


def test_a_point_goes_along_with_its_part(model: Model, box: Part):
    point = box.add_point("Tip", at=(40, 20, 10))
    apart = model.add_point("Apart", at=(40, 20, 10))
    box.move((100, 0, 0))
    assert ecad.distance(point, box) == 0
    assert ecad.distance(apart, box) == 60
    assert ecad.distance(point, apart) == 100
    assert point.at == (40, 20, 10)


# In the file


def test_a_file_without_moved_parts_is_saved_as_before(tmp_path: Path):
    model = ecad.open(PLATES)
    before = format.to_text(model.file)
    assert before == PLATES.read_text(encoding="utf-8")
    model.parts["base"].move((1, 2, 3))  # The arm comes along.
    text = format.to_text(model.file)
    assert text.count('"place": { "moved": [1, 2, 3] }') == 2
    file, problems = format.parse(text.encode())
    assert not problems and Model(file).parts["arm"].moved == (1, 2, 3)
    model.parts["base"].put_back()
    assert format.to_text(model.file) == before


def placed(place: PartPlace | None, part: str = "arm") -> EcadFile:
    file, _ = format.read(PLATES)
    [found] = [it for it in file.documents[0].parts if it.id == part]
    found.place = place
    return file


def test_what_a_hand_written_place_gets_wrong():
    file = placed(PartPlace(turned=Turn(angle=30, around=(0, 0, 0))))
    [problem] = format.check(file)
    assert problem.where == "documents/two-plates/parts/arm/place/turned/around"
    model = Model(file)
    assert model.problems == [problem]
    with pytest.raises(ecad.BuildError, match="points nowhere"):
        model.export("never.stl")
    model.parts["arm"].put_back()
    assert not model.problems


def test_the_sentences():
    here, _ = format.read(PLATES)
    moved = placed(PartPlace(moved=(12, 0, 0.5)))
    turned = placed(PartPlace(moved=(1, 0, 0), turned=Turn(angle=30, around=(0, 0, 1))))
    nowhere = placed(PartPlace(moved=(0, 0, 0), turned=Turn(angle=0, around=(0, 0, 1))))
    [change] = compare(here, moved)
    assert str(change) == (
        'Part "Arm" is now moved by (12, 0, 0.5) mm from where it was drawn.'
    )
    [change] = compare(moved, turned)
    assert str(change) == (
        'Part "Arm" is now turned 30 degrees around (0, 0, 1) and moved by (1, 0, 0) '
        "mm from where it was drawn."
    )
    [change] = compare(turned, here)
    assert str(change) == 'Part "Arm" is back where it was drawn.'
    assert not compare(here, nowhere)


def test_where_a_part_is_counts_as_one_value():
    def placed(place: PartPlace | None, part: str = "arm") -> EcadFile:
        """Without the joint, which would tie the places of the two together."""
        file, _ = format.read(PLATES)
        file.documents[0].joints.clear()
        [found] = [it for it in file.documents[0].parts if it.id == part]
        found.place = place
        return file

    file = placed(None)
    moved = PartPlace(moved=(12, 0, 0))
    turned = PartPlace(turned=Turn(angle=30, around=(0, 0, 1)))
    both, conflicts = merge(file, placed(moved), placed(turned, "base"))
    assert both and not conflicts
    assert [it.place for it in both.documents[0].parts] == [turned, moved]
    both, [conflict] = merge(file, placed(moved), placed(turned))
    assert both is None
    assert str(conflict).startswith("documents/two-plates/parts/arm/place\n")


def test_the_page_gets_the_part_as_drawn_and_measures_it_in_place():
    def tried(z: float) -> tuple[bytes, float | None]:
        model = ecad.open(PLATES)
        model.joints["Pin"].remove()
        model.parts["arm"].add_note("here", "arm/top")
        model.parts["arm"].move((0, 0, z))
        build = Build("a.ecad.json", "r", format.to_text(model.file).encode())
        desk = _Desk(Pipe()[0])
        items = [
            Thing(kind="face", part="arm", name="arm/top"),
            Thing(kind="face", part="base", name="base/top"),
        ]
        measure = Measure(
            kind="measure", id=1, name="a.ecad.json", revision="r", items=items
        )
        reply = desk._do(Question(1, measure, build))
        assert isinstance(reply, Answer) and isinstance(reply.reply, Measured)
        return desk._build(build).message, reply.reply.distance

    drawn, before = tried(0)
    moved, after = tried(25)
    assert drawn == moved
    size = int.from_bytes(drawn[:4], "little")
    assert json.loads(drawn[4 : 4 + size])["notes"]
    assert before is not None and after == close(before + 25)


def test_the_page_gets_the_exact_middle(model: Model):
    # The triangles of a disc don't reach its far sides, so their box is off.
    disc = model.add_part("Disc")
    outline = disc.add_sketch("Outline")
    outline.circle(14, at=(10, 10))
    disc.extrude(outline, 10)
    drawing = draw("disc", model.rebuild().parts["disc"])
    assert tuple(drawing.part.middle) == (10, 10, 5) == disc._middle()


def test_holes_and_mirrored_sketches_go_on_a_moved_part_as_drawn(tmp_path: Path):
    def made(moved: bool) -> Model:
        model = ecad.new("Slab")
        slab = model.add_part("Slab")
        outline = slab.add_sketch("Outline")
        outline.rectangle(40, 20, at=(-20, -10))
        top = slab.extrude(outline, 10, name="Slab").top
        if moved:
            slab.turn(30, (1, 2, 3))
            slab.move((100, 0, 5))
        slab.hole(top, (5, 5), 3, counterbore=(6, 2))
        sketch = slab.add_sketch("Bosses", on=top)
        boss = sketch.circle(4, at=(15, -5))
        sketch.mirror(boss, "y-axis")
        other = slab.add_sketch("Others", on=slab.face("slab/bottom"))
        sketch.copy(boss, by=(0, 0), to=other)
        slab.extrude(sketch, 2)
        return model

    drawn, moved = made(False), made(True)
    assert not moved.problems
    slab, twin = moved.parts["slab"], drawn.parts["slab"]
    assert slab.volume == close(twin.volume, rel=1e-12)
    where = slab._placing
    names = [face.name for face in twin.faces]
    assert [face.name for face in slab.faces] == names
    for name in names:
        there = where.point(twin.face(name).center)
        assert slab.face(name).center == close(there, abs=2e-6)  # both are rounded
    slab.put_back()
    assert format.to_text(moved.file) == format.to_text(drawn.file)
