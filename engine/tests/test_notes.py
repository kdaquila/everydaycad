"""Notes stay on their spot when sizes change, or say that it is gone."""

import json
import math
from dataclasses import replace
from multiprocessing import Pipe
from pathlib import Path

import pytest
from build123d import Plane, Rectangle, Vector
from dormant import dormant

import everydaycad as ecad
from everydaycad import format
from everydaycad.api import Model, Part
from everydaycad.changes import compare
from everydaycad.format_types import EcadFile, Extrude, Note, NoteSpot
from everydaycad.merge import merge
from everydaycad.spots import _turned
from everydaycad.worker import Build, _Desk

PLATES = Path(__file__).parents[2] / "examples" / "two-plates.ecad.json"


@pytest.fixture
def model() -> Model:
    """The base is 60 x 40 x 4, with a 6 mm hole at (50, 20)."""
    return ecad.open(PLATES)


@pytest.fixture
def base(model: Model) -> Part:
    return model.parts["base"]


def near(place: tuple[float, float, float], *expected: float) -> bool:
    return math.dist(place, expected) < 0.002


def test_a_spot_stays_beside_what_it_was_nearest_to(model: Model, base: Part):
    hole = base.add_note("rounder here", "base/top", (46, 20, 4))
    corner = base.add_note("sharp", "base/top", (59, 1, 4))
    edge = base.add_note("nick", base.edge("base/l1 & base/top"), (55, 0, 4))
    wall = base.add_note("rough", "base-hole/o1", (47, 20, 1))
    point = base.add_note("tip", "base/l1 & base/l2 & base/top")
    whole = base.add_note("sand it", "base/l4")
    assert [hole.id, corner.id] == ["rounder-here", "sharp"]
    assert hole.data.spot.measured_from == "base/top & base-hole/o1"
    assert hole.data.spot.offset == [-4, 0, 0]
    assert hole.data.spot.facing == (0, 0, 1)
    assert corner.data.spot.offset == [-1, 1, 0]
    assert edge.data.spot.offset == [5]
    assert whole.data.spot.offset is None

    model.set_variable("length", 90)
    model.set_variable("pin", 7)
    assert near(hole.at, 76, 20, 4)
    assert near(corner.at, 89, 1, 4)
    assert near(edge.at, 85, 0, 4)
    assert near(wall.at, 76.5, 20, 1)  # The hole is wider now.
    assert near(point.at, 90, 0, 4)
    assert whole.at[0] == 0
    assert hole.on.name == "base/top"
    assert model.problems == []


def test_a_side_that_turns_takes_its_spot_along():
    model = ecad.new("Turning")
    part = model.add_part("Wedge")
    sketch = part.add_sketch("Outline")
    drawn = sketch.path([(0, 0), (40, 0), (40, 30)], closed=True)
    step = part.extrude(sketch, 10)
    side = step.side(drawn.shapes[1])
    note = part.add_note("here", side, (40, 10, 6))
    sketch.data.points[1].at = (30, 0)
    # 10 mm along the side from the corner that is still at its foot, and 6 up.
    along = 10 / math.hypot(10, 30)
    assert near(note.at, 30 + 10 * along, 30 * along, 6)


def leaning_plate(tilt: float) -> tuple[Model, Part]:
    """60 x 40 x 10 with a hole in the middle, on a plane that leans over."""
    model = ecad.new("Leaning")
    model.set_variable("tilt", f"{tilt} deg")
    part = model.add_part("Plate")
    plane = part.add_plane("Tilted", "XY", toward_x="tilt")
    outline = part.add_sketch("Outline", on=plane)
    outline.rectangle(60, 40, at=(0, 0))
    part.extrude(outline, 10, name="Plate")
    hole = part.add_sketch("Hole outline", on=plane)
    hole.circle(6, at=(30, 20))
    part.cut(hole, name="Plate cut")
    return model, part


def leaned(
    place: tuple[float, float, float], tilt: float
) -> tuple[float, float, float]:
    """Where a point of the level plate goes when it leans."""
    x, y, z = place
    a = math.radians(tilt)
    return x * math.cos(a) + z * math.sin(a), y, z * math.cos(a) - x * math.sin(a)


@pytest.mark.parametrize("start", [5, 0, dormant(-5), dormant(30)])
def test_a_spot_leans_along_with_its_face(start: float):
    model, part = leaning_plate(start)
    spots = {"plate/top": (38, 20, 10), "plate/bottom": (30, 28, 0)}
    notes = {
        part.add_note(name, name, leaned(at, start)): at for name, at in spots.items()
    }
    found = 0
    for tilt in (30, 5, 1, 0, -1, -5, -30):
        model.set_variable("tilt", f"{tilt} deg")
        for note, at in notes.items():
            # It may be lost if the turn could be meant in two ways, but never wrong.
            if note.problem is None:
                found += 1
                assert near(note.at, *leaned(at, tilt)), (tilt, note.id)
    assert found == 14


def test_a_spot_on_a_peg_leans_along_and_keeps_its_side():
    model = ecad.new("Peg")
    model.set_variable("tilt", "0 deg")
    part = model.add_part("Peg")
    plane = part.add_plane("Tilted", "XY", toward_x="tilt")
    outline = part.add_sketch("Outline", on=plane)
    outline.circle(20, at=(0, 0))
    part.extrude(outline, 30, name="Peg")
    note = part.add_note("here", "peg/o1", (10, 0, 14))
    for tilt in (30, -30):
        model.set_variable("tilt", f"{tilt} deg")
        assert near(note.at, *leaned((10, 0, 14), tilt))
    model.set_variable("tilt", "80 deg")  # Its ends could have been swapped.
    assert "turned too far" in (note.problem or "")


def test_a_face_that_could_have_turned_two_ways_loses_its_spot():
    top = ecad.open(PLATES).parts["base"].face("base/top")
    slope = Vector(1, 0, 1).normalized()
    side = Vector(0, 1, 1).normalized()

    def turned(was: Vector, now: Vector) -> Vector | None:
        plane = Plane((0, 0, 0), z_dir=now)
        face = replace(top, exact=plane * Rectangle(10, 10).face())
        return _turned(Vector(0, 1, 0), was, face)

    assert turned(slope, side) is None
    assert turned(Vector(0, 0, 1), Vector(0, 0, -1)) is None
    assert turned(Vector(0, 0, 1), slope) == Vector(0, 1, 0)


def test_a_click_just_past_a_curve_still_counts():
    model = ecad.new("Ring")
    part = model.add_part("Ring")
    outline = part.add_sketch("Outline")
    outline.rectangle(100, 100, at=(0, 0))
    part.extrude(outline, 10, name="Ring")
    hole = part.add_sketch("Hole outline")
    hole.circle(60, at=(50, 50))
    part.cut(hole, name="Ring cut")
    note = part.add_note("here", "ring/top", (50, 85, 10))
    note.data.spot.offset = [0, 29.97, 0]  # The hole is drawn with straight pieces.
    assert near(note.at, 50, 80, 10)
    note.data.spot.offset = [0, 29.5, 0]
    assert note.problem


@pytest.mark.parametrize("operation", ["resize", "split", "remove"])
def test_a_spot_that_is_gone_is_flagged_and_can_be_pinned_again(
    model: Model, base: Part, operation: str
):
    note = base.add_note("rounder here", "base/top", (46.5, 20, 4))
    match operation:
        case "resize":  # The hole swallows it.
            model.set_variable("pin", 9)
            said = "doesn't reach that spot"
        case "split":
            groove = base.add_sketch("Groove outline", on="base/top")
            groove.rectangle(5, 40, at=(20, 0))
            base.cut(groove, 1)
            said = "is now 2 faces"
        case _:
            model.steps["base-hole"].remove()
            said = "it was measured from is gone"
    assert note.problem and said in note.problem
    [problem] = model.problems
    assert problem.where == "documents/two-plates/notes/rounder-here/spot"
    assert said in problem.message
    with pytest.raises(ValueError, match=said):
        _ = note.at
    # The part itself is fine.
    assert base.volume > 0

    note.done = True
    assert model.problems == []
    note.done = False
    note.pin(base.face("base/l1"), (5, 0, 2))
    assert note.problem is None and model.problems == []
    assert near(note.at, 5, 0, 2)


def test_a_part_that_cant_be_built_is_the_first_thing_to_fix(model: Model, base: Part):
    base.add_note("deburr", "base-hole/o1")
    hole = model.extrudes["base-hole"].data
    hole.reverse = False  # Now it goes up, away from the plate.
    built, lost = model.problems
    assert "misses the part" in built.message
    assert lost.message == 'Part "base" has a problem. Fix that first.'


def test_a_new_line_never_gets_the_id_of_one_that_a_note_is_on(
    model: Model, base: Part
):
    boss = base.add_sketch("Boss outline", on="base/top")
    circle = boss.circle(5, at=(10, 10))
    step = base.extrude(boss, 3, name="Boss")
    note = base.add_note("taller", step.side(circle.circle_id))
    boss.data.shapes.clear()
    boss.data.dimensions.clear()
    assert boss.circle(8, at=(12, 12)).circle_id == "o2"
    assert note.problem
    step.remove()
    boss.remove()
    assert format.new_id(model.file, "step", "Boss") == "boss-2"


def test_what_cant_be_pinned(model: Model, base: Part):
    with pytest.raises(ValueError, match=r"isn't on base/top.*\(46.0, 20.0, 4.0\)"):
        base.add_note("off", "base/top", (46, 20, 9))
    with pytest.raises(ValueError, match="has to say something"):
        base.add_note("  ", "base/top")
    with pytest.raises(ValueError, match='no face "base/l9"'):
        base.add_note("lost", "base/l9")
    with pytest.raises(ValueError, match='no edge "base/l1 & base/l3"'):
        base.add_note("lost", "base/l1 & base/l3")
    with pytest.raises(ValueError):
        base.add_note("other part", "arm/top")
    assert model.notes == {} and model.file.documents[0].notes is None


def test_changing_and_removing(model: Model, base: Part, tmp_path: Path):
    note = base.add_note("rounder here", "base/top", (46, 20, 4), by="Claude")
    path = model.save(tmp_path / "noted.ecad.json", by="Claude")
    line = next(it for it in path.read_text("utf-8").splitlines() if "rounder" in it)
    assert json.loads(line) == {
        "id": "rounder-here",
        "text": "rounder here",
        "spot": {
            "part": "base",
            "kind": "face",
            "on": "base/top",
            "measured_from": "base/top & base-hole/o1",
            "offset": [-4, 0, 0],
            "facing": [0, 0, 1],
        },
        "by": "Claude",
    }
    again = ecad.open(path)
    [found] = again.parts["base"].notes.values()
    assert (found.text, found.by, found.done) == ("rounder here", "Claude", False)
    found.text = "rounder, 3 mm"
    found.done = True
    again.save(by="Claude")
    assert ecad.history(path)[0].changes == [
        'Note "rounder here" now says "rounder, 3 mm".',
        'Note "rounder, 3 mm" is done.',
    ]
    found.remove()
    assert not again.parts["base"].notes
    with pytest.raises(ValueError, match="isn't in this model"):
        found.remove()
    model.file.based_on = again.file.based_on
    note.remove()
    assert format.to_text(model.file) == format.to_text(again.file)


def test_a_close_up_shows_the_spot(model: Model, base: Part, tmp_path: Path):
    top = base.add_note("here", "base/top", (5, 5, 4))
    under = base.add_note("covered", "base/top", (46, 20, 4))  # The arm lies on it.
    wall = base.add_note("rough", "base-hole/o1", (47, 20, 1))
    edge = base.add_note("round it", "base/l1 & base/top", (20, 0, 4))
    assert top.view == (0, 0, 1)
    assert under.view == (0, 0, 1)  # Nothing is open, so straight at it.
    assert edge.view == pytest.approx((0, -math.sqrt(0.5), math.sqrt(0.5)), abs=1e-6)
    model.steps["arm-hole"].remove()
    assert wall.view[2] < 0  # Into the hole at a slant, from below.
    path = model.picture(tmp_path / "x.png", top.view, close_up=top, across=20)
    assert path.stat().st_size > 1000
    assert ecad.distance(top, (5, 5, 6)) == 2


# Two sides


def with_note(file: EcadFile, text: str, on: str = "base/top", **more: object):
    changed = file.model_copy(deep=True)
    id = format.new_id(changed, "note", text)
    spot = NoteSpot(part="base", kind="face", on=on)
    [document] = changed.documents
    note = Note.model_validate({"id": id, "text": text, "spot": spot, **more})
    document.notes = [*(document.notes or []), note]
    return changed


def notes_in(file: EcadFile | None) -> dict[str, str]:
    assert file
    return {note.id: note.text for note in file.documents[0].notes or []}


def test_notes_from_both_sides_stay():
    file, _ = format.read(PLATES)
    both, conflicts = merge(file, with_note(file, "one"), with_note(file, "two"))
    assert not conflicts and notes_in(both) == {"one": "one", "two": "two"}
    both, conflicts = merge(
        file, with_note(file, "same words"), with_note(file, "same words", "base/l1")
    )
    assert not conflicts
    assert notes_in(both) == {"same-words": "same words", "same-words-2": "same words"}
    same = with_note(file, "one")
    both, conflicts = merge(file, same, same)
    assert not conflicts and notes_in(both) == {"one": "one"}


def test_one_note_changed_on_both_sides():
    file = with_note(format.read(PLATES)[0], "one")

    def changed(**fields: object) -> EcadFile:
        other = file.model_copy(deep=True)
        for name, value in fields.items():
            setattr((other.documents[0].notes or [])[0], name, value)
        return other

    both, conflicts = merge(file, changed(done=True), changed(text="two"))
    assert not conflicts and notes_in(both) == {"one": "two"}
    side = NoteSpot(part="base", kind="face", on="base/l1")
    bottom = NoteSpot(part="base", kind="face", on="base/bottom")
    both, [conflict] = merge(file, changed(spot=side), changed(spot=bottom))
    assert both is None
    assert str(conflict) == (
        "documents/two-plates/notes/one/spot\n"
        '  ours: Note "one" is now on base/l1 of part base instead of base/top of part '
        'base.\n  theirs: Note "one" is now on base/bottom of part base instead of '
        "base/top of part base."
    )


def test_a_note_never_stops_the_other_side_from_deleting_what_it_is_on():
    file, _ = format.read(PLATES)
    without = file.model_copy(deep=True)
    steps = without.documents[0].steps
    steps[:] = [step for step in steps if not step.id.startswith("base-hole")]
    noted = with_note(file, "deburr", "base-hole/o1")
    for ours, theirs in ((noted, without), (without, noted)):
        both, conflicts = merge(file, ours, theirs)
        assert not conflicts and both
        assert notes_in(both) == {"deburr": "deburr"}
        assert len(both.documents[0].steps) == len(steps)
        assert [p.where for p in Model(both).problems] == [
            "documents/two-plates/notes/deburr/spot"
        ]


def test_a_note_follows_a_step_that_gets_a_new_id():
    file, _ = format.read(PLATES)

    def with_boss(size: int, text: str) -> EcadFile:
        model = Model(file.model_copy(deep=True))
        part = model.parts["base"]
        sketch = part.add_sketch("Boss outline", on="base/top")
        circle = sketch.circle(size, at=(size, size))
        boss = part.extrude(sketch, 3, name="Boss")
        part.add_note(text, boss.side(circle.circle_id))
        return model.file

    both, conflicts = merge(file, with_boss(5, "ours"), with_boss(9, "theirs"))
    assert not conflicts and both
    model = Model(both)
    assert model.problems == []
    assert model.notes["ours"].data.spot.on.startswith("boss-2/")
    assert isinstance(model.steps["boss-2"].data, Extrude)
    assert model.notes["theirs"].data.spot.on.startswith("boss/")


def test_the_sentences():
    file, _ = format.read(PLATES)
    noted = with_note(file, "one")
    assert [str(change) for change in compare(file, noted)] == [
        'Added note "one" on base/top of part base.'
    ]
    assert [str(change) for change in compare(noted, file)] == ['Removed note "one".']
    assert format.to_text(merge(noted, file, noted)[0] or noted) == format.to_text(file)


def test_what_a_hand_written_note_gets_wrong():
    file = with_note(format.read(PLATES)[0], "one")
    [note] = file.documents[0].notes or []
    whole = note.spot
    for wrong in (
        {"offset": [1, 2, 0]},
        {"measured_from": "base/top & base-hole/o1", "offset": [1, 2, 0]},
        {"kind": "edge", "on": "base/l1 & base/top", "offset": [1]},
    ):
        note.spot = NoteSpot.model_validate(whole.model_dump() | wrong)
        [problem] = format.check(file)
        assert problem.where == "documents/two-plates/notes/one/spot"
        assert Model(file).problems == [problem]
        assert Model(file).notes["one"].problem == problem.message
    note.spot = whole
    file.documents[0].notes = [note, note]
    [problem] = format.check(file)
    assert problem.message.startswith("More than one note has this id.")


def test_a_note_needs_no_rebuild(model: Model, base: Part):
    solid = base.solid
    note = base.add_note("rounder here", "base/top", (46, 20, 4))
    note.text = "flatter"
    assert base.solid is solid
    assert near(note.at, 46, 20, 4)
    model.set_variable("length", 90)
    assert base.solid is not solid


def test_the_page_hears_where_notes_are(model: Model, base: Part):
    base.add_note("rounder here", "base/top", (46, 20, 4))
    lost = base.add_note("gone", "base/l1")
    lost.data.spot.on = "base/l9"
    build = Build("a.ecad.json", "r", format.to_text(model.file).encode())
    message = _Desk(Pipe()[0])._build(build).message
    size = int.from_bytes(message[:4], "little")
    shapes = json.loads(message[4 : 4 + size])
    assert shapes["notes"] == [{"id": "rounder-here", "at": [46, 20, 4]}]
    [problem] = shapes["problems"]
    assert problem["where"] == "documents/two-plates/notes/gone/spot"
