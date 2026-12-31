"""The side lines of cylinders and cones, which a sketch beside them can use."""

import math
from pathlib import Path

import pytest
from build123d import Plane, Vector

import everydaycad as ecad
from everydaycad import format_types as ft
from everydaycad.api import NotFound, Part, Rectangle, Sketch
from everydaycad.relations import SketchError
from everydaycad.shapes import find_face
from everydaycad.sides import side_lines
from everydaycad.since import needed_by
from everydaycad.told import OnSide, read_side


class Head:
    """A round head on a thinner stem, and a sketch beside it."""

    def __init__(self) -> None:
        self.model = ecad.new("Bolt")
        self.part: Part = self.model.add_part("Bolt")
        low = self.part.add_sketch("Low")
        low.circle(8)
        self.stem = self.part.extrude(low, 30, name="Stem")
        self.outline = self.part.add_sketch("Outline", on=self.stem.top)
        self.round = self.outline.circle(20)
        self.head = self.part.extrude(self.outline, 12, name="Head")
        self.side: Sketch = self.part.add_sketch("Side", on="XZ")

    def ends(self, name: str) -> list[tuple[float, float]]:
        """Of the line that this is in the sketch, once it is projected there."""
        id = self.side.project(name)
        [line] = [it for it in self.side.data.shapes if it.id == id]
        assert isinstance(line, ft.Line)
        places = self.side.places
        found = [places[line.start], places[line.end]]
        self.side.remove_items(id)
        return found


@pytest.fixture
def head() -> Head:
    return Head()


def near(at: object, off: float = 1e-6) -> object:
    return pytest.approx(at, abs=off)


def test_both_sides_have_a_name_and_go_as_far_as_the_face(head: Head):
    assert head.side.side_lines("head/o1") == ["head/o1[side x]", "head/o1[side -x]"]
    assert head.ends("head/o1[side x]") == [near((10, 30)), near((10, 42))]
    assert head.ends("head/o1[side -x]") == [near((-10, 30)), near((-10, 42))]
    assert head.ends("stem/o1[side x]") == [near((4, 0)), near((4, 30))]


def test_the_flats_of_a_head_follow_its_size_and_place(head: Head):
    """Measured from its sides and from its rims, both seen from beside it."""
    side = head.side
    low, high = "head/o1 & head/bottom", "head/o1 & head/top"
    boxes, kept = list[Rectangle](), set[str]()
    for x, name in ((4, "x"), (-12, "-x")):
        boxes.append(box := side.rectangle(8, 8, at=(x, 36)))
        side.remove_items(*[it.id for it in side.data.dimensions if it.id not in kept])
        [left, right, upper, _] = box.corners
        inner, outer = (left, right) if name == "x" else (right, left)
        side.dimension(inner, "y-axis", value=4)
        side.dimension(outer, f"head/o1[side {name}]", value=2)
        side.dimension(left, low, value=6)
        side.dimension(upper, high, value=2)
        kept = {it.id for it in side.data.dimensions}
    assert side.freedoms == []
    head.part.cut(side, 200, back=200, name="Flats")
    assert head.model.problems == []

    def flats() -> tuple[float, float, float, float]:
        built = {side.places[id] for box in boxes for id in box.corners}
        across, up = zip(*built, strict=True)
        return min(across), max(across), min(up), max(up)

    assert flats() == near((-12, 12, 36, 44))
    head.outline.set_dimension(head.round.diameter_id, 23)
    head.head.resize(15)
    head.stem.resize(25)
    assert head.model.problems == []
    assert flats() == near((-13.5, 13.5, 31, 42))
    [wide, deep, _] = head.part.size
    assert (wide, deep) == (near(23, 1e-4), near(23, 1e-4))


def test_a_name_can_say_it_in_other_words(head: Head):
    for words in ("x", "x and y", "x and -y", "x and y and z"):
        assert head.ends(f"head/o1[side {words}]")[0] == near((10, 30))
    for words, there in (("y", "toward x and -x, not y"), ("z", "not z")):
        with pytest.raises(SketchError, match=there):
            head.side.project(f"head/o1[side {words}]")
    assert read_side("head/o1[near cut/l1][side -x and y]") == OnSide(
        "head/o1[near cut/l1]", "-x and y"
    )
    assert read_side("head/o1[side w]") is None


def test_the_line_stays_the_same_when_the_sketch_is_turned_over(head: Head):
    back = head.part.add_plane("Back", "XZ", toward_x=180)
    other = head.part.add_sketch("From behind", on=back)
    line = other.path([(3, 0), (3, 9)]).shapes[0]
    other.coincident(line, "head/o1[side x]")
    built = head.model.rebuild()
    fixed = built.places[other.id].outside["head/o1[side x]"]
    plane = built.places[other.id].plane
    at = plane.origin + plane.x_dir * fixed.points[0][0]
    assert near(0) == at.X - 10


@pytest.mark.parametrize("toward", [22.4, 22.5, 22.6, 30, 44, 46, 59])
def test_a_saved_name_holds_while_the_sketch_turns(toward: float):
    """At 22.5 degrees the word for it changes. What was saved before still fits."""
    head = Head()
    lean = head.part.add_plane("Lean", "XZ", toward_x=20)
    beside = head.part.add_sketch("Beside", on=lean)
    line = beside.path([(9, 0), (9, 9)]).shapes[0]
    beside.coincident(line, "head/o1[side x]")
    data = lean.data.place
    assert isinstance(data, ft.LeanPlace)
    data.toward_x = toward
    assert head.model.problems == []
    assert beside.places["p1"][0] == near(10)
    data.toward_x = 61
    [problem] = head.model.problems
    assert "not x" in problem.message
    data.toward_x = 90 + toward / 100
    assert len(head.model.problems) == 1


def test_words_change_by_a_hair_but_the_name_still_fits():
    for turn in (22.4999999, 22.5, 22.5000001):
        way = math.cos(math.radians(turn)), math.sin(math.radians(turn)), 0.0
        assert OnSide("a/o1", "x").is_way(way)
        assert OnSide("a/o1", "x and y").is_way(way)
        assert not OnSide("a/o1", "-x").is_way(way)
        assert not OnSide("a/o1", "-x and -y").is_way(way)


def test_along_the_axis_there_are_none(head: Head):
    top = head.part.add_sketch("Top", on=head.head.top)
    assert top.side_lines("head/o1") == []
    with pytest.raises(SketchError, match="has no side lines"):
        top.project("head/o1[side x]")
    with pytest.raises(SketchError, match="Only a cylinder or a cone"):
        head.side.project("head/top[side x]")


# Cones


def cone(taper: float) -> tuple[ecad.Model, Part]:
    """10 mm of radius at its foot, and its wall leans by so many degrees."""
    model = ecad.new("Cone")
    part = model.add_part("Cone")
    outline = part.add_sketch("Outline", on="XY")
    outline.circle(20)
    part.extrude(outline, 30, taper=taper, name="Cone")
    return model, part


@pytest.mark.parametrize("taper", [-60, -30, 15, 10])
def test_both_sides_of_a_leaning_cone_until_they_are_gone(taper: float):
    """Both lines move round towards the same side of the axis, and still each name is
    only for its own one."""
    model, part = cone(taper)
    solid = model.rebuild().parts[part.id]
    face = find_face("cone/o1", [solid])
    slope = abs(math.tan(math.radians(taper)))
    gone = 0
    for lean in range(2, 91, 4):  # from straight down to straight from the side
        for sign in (1, -1):
            turn = math.radians(lean * sign)
            out = Vector(0, -math.sin(turn), math.cos(turn))
            plane = Plane((3, 4, 5), x_dir=(1, 0, 0), z_dir=out)
            lines = side_lines(plane, face)
            part_way = slope * abs(math.cos(turn)) / abs(math.sin(turn))
            if part_way >= 1:
                assert lines == []
                gone += 1
                continue
            assert len(lines) == 2
            assert lines[0].toward.dot(lines[1].toward) == near(-1)
            for line in lines:
                fit = [
                    word
                    for word in ("x", "-x")
                    if OnSide("cone/o1", word).is_way(
                        (line.toward.X, line.toward.Y, line.toward.Z)
                    )
                ]
                [(start, end)] = line.stretches
                assert fit == ["x" if start.X > 0 else "-x"]
                # The surface faces square to the way that the sketch looks.
                middle = (start + end) * 0.5
                assert abs(face.normal_at(middle).dot(out)) < 1e-9
                assert face.distance_to(middle) < 1e-6
                assert abs(end.Z - start.Z) == near(30)
    assert gone


def test_a_cone_that_leans_too_much_is_flagged():
    model, part = cone(-60)
    lean = part.add_plane("Lean", "XZ", toward_y=0.5)
    beside = part.add_sketch("Beside", on=lean)
    line = beside.path([(9, 0), (19, 9)]).shapes[0]
    beside.coincident(line, "cone/o1[side x]")
    data = lean.data.place
    assert isinstance(data, ft.LeanPlace)
    for toward in (0.5, 10, 25, -25):
        data.toward_y = toward
        assert model.problems == [], toward
    for toward in (30.001, 45, 80):
        data.toward_y = toward
        [problem] = model.problems
        assert "has no side lines" in problem.message


def test_a_pointed_cone_goes_up_to_its_point():
    model = ecad.new("Spike")
    part = model.add_part("Spike")
    outline = part.add_sketch("Outline", on="XZ")
    outline.path([(0, 0), (10, 0), (0, 25)], closed=True)
    part.revolve(outline, "Z", name="Spike")
    beside = part.add_sketch("Beside", on="XZ")
    [spike] = [it for it in part.faces if beside.side_lines(it)]
    ids = beside.project(beside.side_lines(spike))
    places = [beside.places[it.id] for it in beside.data.points]
    assert len(ids) == 2
    assert sorted(places) == [near(at) for at in [(-10, 0), (0, 25), (0, 25), (10, 0)]]


# What is cut away


def cut_at(head: Head, size: tuple[float, float], at: tuple[float, float]) -> None:
    """Straight through, from the front."""
    front = head.part.add_sketch("Front", on="XZ")
    front.rectangle(*size, at=at)
    head.part.cut(front, 200, back=200, name="Cut")
    steps = head.model.file.documents[0].steps
    steps.sort(key=lambda it: it.id == head.side.id)


def test_a_line_that_is_cut_later_keeps_what_is_tied_to_it(head: Head):
    line = head.side.path([(15, 0), (15, 9)]).shapes[0]
    head.side.dimension(line, "head/o1[side x]", value=5)
    cut_at(head, (4, 4), (8, 34))
    assert head.model.problems == []
    assert head.side.places["p1"][0] == near(15)
    head.outline.set_dimension(head.round.diameter_id, 22)
    assert head.model.problems == []
    assert head.side.places["p1"][0] == near(16)
    assert head.side.side_lines("head/o1") == ["head/o1[side x]", "head/o1[side -x]"]
    # Now it is in two pieces, and Project can't tell which.
    with pytest.raises(SketchError, match="a dimension to it does work"):
        head.side.project("head/o1[side x]")
    assert head.ends("head/o1[side -x]") == [near((-11, 30)), near((-11, 42))]


def test_a_projected_line_that_falls_apart_is_flagged(head: Head):
    head.side.project("head/o1[side x]")
    cut_at(head, (4, 4), (8, 34))
    [problem] = head.model.problems
    assert "several pieces" in problem.message


def test_a_side_that_is_cut_short_is_as_short(head: Head):
    cut_at(head, (4, 20), (8, 36))
    assert head.ends("head/o1[side x]") == [near((10, 30)), near((10, 36))]
    assert head.ends("head/o1[side -x]") == [near((-10, 30)), near((-10, 42))]


def test_a_side_that_is_gone_is_flagged(head: Head):
    line = head.side.path([(15, 0), (15, 9)]).shapes[0]
    head.side.dimension(line, "head/o1[side x]", value=5)
    cut_at(head, (4, 40), (8, 20))
    [problem] = head.model.problems
    assert "toward x was cut away" in problem.message
    assert head.side.side_lines("head/o1") == ["head/o1[side -x]"]


def test_half_a_bar_still_has_the_sides_where_it_ends():
    model = ecad.new("Half")
    part = model.add_part("Half")
    outline = part.add_sketch("Outline")
    arc = outline.arc((10, 0), (-10, 0), 10)
    outline.path([arc.end, arc.start])
    solid = part.extrude(outline, 7, name="Half")
    beside = part.add_sketch("Beside", on="XZ")
    assert len(beside.side_lines(solid.side(arc.arc_id))) == 2


def test_the_seam_changes_nothing():
    """Open CASCADE needs an edge where a round face closes, which can be anywhere."""
    for turn in (0, 30, 90, 145):
        plane = Plane.XZ.rotated((0, 0, turn))
        solid = Head()
        built = solid.model.rebuild().parts[solid.part.id]
        lines = side_lines(plane, find_face("head/o1", [built]))
        assert [len(it.stretches) for it in lines] == [1, 1]
        for line in lines:
            [(start, end)] = line.stretches
            assert (end - start).length == near(12)


def test_the_wall_of_a_hole_has_sides_too():
    model = ecad.new("Block")
    part = model.add_part("Block")
    outline = part.add_sketch("Outline")
    outline.rectangle(40, 30, at=(-20, -15))
    ring = outline.circle(10, at=(5, 0))
    block = part.extrude(outline, 9, name="Block")
    beside = part.add_sketch("Beside", on="XZ")
    names = beside.side_lines(block.side(ring.circle_id))
    ids = beside.project(names)
    assert len(ids) == 2
    assert sorted(beside.places[it.id] for it in beside.data.points) == [
        near(at) for at in [(0, 0), (0, 9), (10, 0), (10, 9)]
    ]


# Copies, mirrors, other files


def test_on_a_copy_it_goes_by_the_document(head: Head):
    image = head.part.mirrored_copy("YZ", name="Image")
    beside = head.model.add_sketch("Beside", on="XZ")
    [step] = [it for it in head.model.file.documents[0].steps if it.kind == "insert"]
    names = beside.side_lines(f"{step.id}/head/o1")
    assert names == [f"{step.id}/head/o1[side {it}]" for it in ("x", "-x")]
    ids = beside.project(names)
    assert len(ids) == 2
    assert head.model.problems == []
    assert image.faces


def test_an_imported_pin_has_them(head: Head, tmp_path: Path):
    path = tmp_path / "bolt.step"
    head.model.save(tmp_path / "bolt.ecad.json")
    head.model.export(path)
    other = ecad.new("Other")
    other.save(tmp_path / "other.ecad.json")
    [part] = other.import_file(path)
    beside = other.add_sketch("Beside", on="XZ")
    names = [name for face in part.faces for name in beside.side_lines(face)]
    assert any("round z 0 0 d 20[side x]" in name for name in names)
    assert len(beside.project(names)) == 4
    assert other.problems == []


def test_a_file_that_uses_one_needs_a_newer_release(head: Head):
    assert needed_by(head.model.file) == needed_by(ecad.new("Empty").file)
    head.side.project("head/o1[side x]")
    fact = "names: the side of a round face"
    assert needed_by(head.model.file, {fact: "9.9"}) == "9.9"
    head.side.remove_items(head.side.data.shapes[0].id)
    assert needed_by(head.model.file, {fact: "9.9"}) is None


def test_the_same_side_in_other_words_is_projected_only_once():
    model = ecad.new("Pin")
    pin = model.add_part("Pin")
    outline = pin.add_sketch("Outline")
    outline.circle(20)
    pin.extrude(outline, 12, name="Head")
    side = pin.add_sketch("Side", on="XZ")
    side.project("head/o1[side x]")
    with pytest.raises(SketchError, match="already"):
        side.project("head/o1[side x and y]")
    side.project("head/o1[side -x]")


def test_side_lines_are_those_of_the_part_before_the_sketch_was_made():
    model = ecad.new("Pin")
    pin = model.add_part("Pin")
    outline = pin.add_sketch("Outline")
    outline.circle(20)
    pin.extrude(outline, 12, name="Head")
    side = pin.add_sketch("Side", on="XZ")
    both = side.side_lines("head/o1")
    for at in (6, -26):
        flat = pin.add_sketch("Flat", on="XZ")
        flat.rectangle(20, 40, at=(at, -10))
        pin.cut(flat, 200, back=200)
    volume = pin.volume
    assert side.side_lines("head/o1") == both == ["head/o1[side x]", "head/o1[side -x]"]
    assert len(model.steps) == 7
    assert pin.volume == volume
    assert model.problems == []
    assert flat.data.id
    later = pin.add_sketch("Later", on="XZ")
    with pytest.raises(NotFound):
        later.side_lines("head/o1")


def test_words_that_contradict_each_other_are_no_side():
    assert read_side("head/o1[side x and -x]") is None
    assert read_side("head/o1[side x and x]") is None
    assert read_side("head/o1[side x and -y]")
