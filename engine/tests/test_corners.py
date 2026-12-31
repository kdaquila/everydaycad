"""Sketches that are tied to corners of parts, and to own planes, axes, points and
coordinate systems."""

import json
from pathlib import Path

import pytest

import everydaycad as ecad
from everydaycad.api import Part, Sketch
from everydaycad.relations import SketchError
from everydaycad.since import SINCE, needed_by

CORNER = "plate/l2 & plate/l3 & plate/top"


def near(at: object) -> object:
    return pytest.approx(at, abs=1e-6)


class Plate:
    """A plate 40 by 20, and a circle in a sketch on XY that nothing holds yet."""

    def __init__(self) -> None:
        self.model = ecad.new("Plate")
        for name, value in {"wide": 40, "deep": 20, "lean": 0}.items():
            self.model.set_variable(name, value)
        self.part: Part = self.model.add_part("Plate")
        outline = self.part.add_sketch("Outline")
        outline.rectangle("wide", "deep")
        self.part.extrude(outline, 5, name="Plate")

    def dot(self, x: float, y: float, on: str = "XY") -> tuple[Sketch, str]:
        sketch = self.part.add_sketch("Dot", on=on)
        circle = sketch.circle(2, at=(x, y))
        sizes = [it.id for it in sketch.data.dimensions if it.kind != "diameter"]
        rules = [it.id for it in sketch.data.constraints]
        for id in (*sizes, *rules):
            sketch.remove_items(id)
        [center] = [it.id for it in sketch.data.points]
        assert circle
        return sketch, center

    def change(self, **values: float) -> None:
        for name, value in values.items():
            self.model.set_variable(name, value)


@pytest.fixture
def plate() -> Plate:
    return Plate()


def sides(sketch: Sketch) -> dict[str, str | None]:
    return {it.kind: it.side for it in sketch.data.dimensions if it.kind != "diameter"}


def test_a_point_on_a_corner_goes_along_with_it(plate: Plate):
    sketch, center = plate.dot(37, 18)
    sketch.coincident(center, CORNER)
    assert sketch.places[center] == near((40, 20))
    plate.change(wide=55, deep=12)
    assert plate.model.problems == []
    assert sketch.places[center] == near((55, 12))
    # Seen from the side, it is as high as it lies.
    side, middle = plate.dot(3, 9, on="XZ")
    side.coincident(middle, CORNER)
    x, y = side.places[middle]
    assert (abs(x), abs(y)) == near((55, 5))


def test_a_lost_corner_is_flagged_and_the_sketch_stays(plate: Plate):
    rounded = plate.part.fillet("plate/p1", 4, name="Round")
    sketch, center = plate.dot(37, 18)
    rule = sketch.coincident(center, CORNER)
    rounded.data.groups[0].edges = ["plate/p3"]
    [problem] = plate.model.problems
    assert problem.where.endswith(f"dot/constraints/{rule}")
    assert "corner" in problem.message
    assert sketch.places[center] == near((40, 20))


def test_a_corner_cannot_be_projected(plate: Plate):
    sketch, _ = plate.dot(37, 18)
    with pytest.raises(SketchError, match="Only lines, circles, arcs"):
        sketch.project(CORNER)


@pytest.mark.parametrize("wide", [43, 60, 20, 300])
@pytest.mark.parametrize("x", [42, 37])
def test_horizontal_to_a_corner_stays_on_its_side(plate: Plate, x: float, wide: float):
    sketch, center = plate.dot(x, 25)
    size = sketch.dimension(center, CORNER, kind="horizontal")
    sketch.dimension(CORNER, center, kind="vertical")
    assert sides(sketch) == {"horizontal": "x" if x > 40 else "-x", "vertical": "y"}
    plate.change(wide=wide, deep=50)
    assert plate.model.problems == []
    assert sketch.places[center] == near((wide + x - 40, 55))
    sketch.set_dimension(size, 7, side="-x")
    assert sketch.places[center] == near((wide - 7, 55))


def test_a_side_that_cannot_be_is_flagged(plate: Plate):
    """A level line can't turn round, so its end can't go to where the size says."""
    sketch = plate.part.add_sketch("Held", on="XY")
    sketch.path([(30, 25), (42, 25)])
    sketch.remove_items(*[it.id for it in sketch.data.dimensions])
    start, end = (it.id for it in sketch.data.points)
    sketch.dimension(start, "y-axis", value=30)
    sketch.dimension(end, CORNER, kind="horizontal")
    plate.change(wide=45)
    assert plate.model.problems == []
    plate.change(wide=20)
    [problem] = plate.model.problems
    assert sketch.id in problem.where


def test_a_plain_distance_to_a_corner_has_no_side(plate: Plate):
    sketch, center = plate.dot(43, 24)
    size = sketch.dimension(center, CORNER)
    assert sides(sketch) == {"distance": None}
    with pytest.raises(ValueError, match="has no side"):
        sketch.set_dimension(size, 5, side="x")
    sketch.data.dimensions[-1].side = "x"
    [problem] = plate.model.problems
    assert "only a distance to a line outside" in problem.message


def test_a_size_of_0_has_no_side(plate: Plate):
    sketch, center = plate.dot(42, 25)
    size = sketch.dimension(center, CORNER, kind="horizontal")
    sketch.set_dimension(size, 0)
    plate.change(wide=70)
    assert plate.model.problems == []
    assert sketch.places[center][0] == near(70)
    other, middle = plate.dot(70, 30)
    other.dimension(middle, CORNER, kind="horizontal")
    assert sides(other) == {"horizontal": None}


def test_a_size_that_was_0_gets_its_side_with_the_new_one(plate: Plate):
    sketch, center = plate.dot(40, 25)
    size = sketch.dimension(center, CORNER, kind="horizontal", value=0)
    assert sides(sketch) == {"horizontal": None}
    sketch.set_dimension(size, 5)
    off = sketch.places[center][0] - 40
    assert abs(off) == near(5)
    assert sides(sketch) == {"horizontal": "x" if off > 0 else "-x"}
    for wide in (60, 36, 5):
        plate.change(wide=wide)
        assert plate.model.problems == []
        assert sketch.places[center][0] == near(wide + off)


def test_an_older_file_gets_sides_at_the_first_change(tmp_path: Path):
    plate = Plate()
    sketch, center = plate.dot(42, 25)
    sketch.dimension(center, CORNER, kind="horizontal")
    sketch.data.dimensions[-1].side = None
    path = tmp_path / "plate.ecad.json"
    plate.model.save(path)
    model = ecad.open(path)
    model.save()
    assert '"side"' not in path.read_text(encoding="utf-8")
    model.sketches["dot"].circle(3, at=(90, 90))
    kept = json.loads(model.sketches["dot"].data.model_dump_json())["dimensions"]
    assert "x" in [it["side"] for it in kept]
    model.set_variable("wide", 60)
    assert model.sketches["dot"].places[center][0] == near(62)


# Own planes, axes, points and coordinate systems


def test_an_upright_plane_is_a_line(plate: Plate):
    plate.part.add_plane("Wall", "YZ", offset="wide / 2")
    sketch, center = plate.dot(23, 8)
    sketch.dimension(center, "wall/plane", value=3)
    sketch.dimension(center, "origin", kind="vertical")
    assert sides(sketch) == {"distance": "x", "vertical": None}
    for wide in (60, 10, 200):
        plate.change(wide=wide)
        assert plate.model.problems == []
        assert sketch.places[center] == near((wide / 2 + 3, 8))


@pytest.mark.parametrize(
    ("words", "why"),
    [({"offset": 3}, "same way"), ({"toward_x": 30}, "leans"), ({"toward_x": 180}, "")],
)
def test_other_planes_say_why_not(plate: Plate, words: dict[str, float], why: str):
    plate.part.add_plane("Other", "XY", **words)  # pyrefly: ignore
    sketch, center = plate.dot(23, 8)
    with pytest.raises(SketchError, match=why or "same way"):
        sketch.coincident(center, "other/plane")


def test_a_plane_that_starts_to_lean_is_flagged(plate: Plate):
    plate.part.add_plane("Wall", "YZ", toward_y="lean")
    sketch, center = plate.dot(23, 8)
    sketch.coincident(center, "wall/plane")
    assert plate.model.problems == []
    plate.change(lean=10)
    [problem] = plate.model.problems
    assert "leans" in problem.message


def test_an_axis_is_a_line_or_the_point_where_it_goes_through(plate: Plate):
    plate.part.add_axis("Edge", "plate/l3 & plate/top")
    plate.part.add_axis("Pin", "plate/p3")
    sketch, center = plate.dot(23, 27)
    sketch.dimension(center, "edge/axis", value=7)
    assert sides(sketch) == {"distance": "y"}
    other, middle = plate.dot(3, 4)
    other.coincident(middle, "pin/axis")
    plate.change(wide=70, deep=33)
    assert plate.model.problems == []
    assert sketch.places[center][1] == near(40)
    assert other.places[middle] == near((70, 33))


def test_own_points_and_the_middle_of_a_coordinate_system(plate: Plate):
    plate.part.add_point("Tip", plate.part.corner(CORNER))
    plate.part.add_ucs("Frame", plate.part.corner(CORNER), offset=(5, 6, 7))
    sketch, center = plate.dot(23, 27)
    sketch.coincident(center, "tip/point")
    other, middle = plate.dot(3, 4)
    other.coincident(middle, "frame/ucs")
    plate.change(wide=70)
    assert plate.model.problems == []
    assert sketch.places[center] == near((70, 20))
    assert other.places[middle] == near((75, 26))


def test_what_goes_on_forever_has_no_ends(plate: Plate):
    plate.part.add_plane("Wall", "YZ", offset=30)
    plate.part.add_axis("Edge", "plate/l3 & plate/top")
    sketch, center = plate.dot(23, 27)
    line = sketch.path([(50, 0), (53, 9)]).shapes[0]
    for name in ("wall/plane", "edge/axis"):
        with pytest.raises(SketchError, match="no ends"):
            sketch.project(name)
        with pytest.raises(SketchError, match="no middle"):
            sketch.midpoint(center, name)
        with pytest.raises(SketchError, match="as long"):
            sketch.equal(line, name)
    sketch.parallel(line, "wall/plane")
    assert plate.model.problems == []


@pytest.mark.parametrize("name", ["wall/axis", "plate/plane"])
def test_a_wrong_kind_says_so(plate: Plate, name: str):
    plate.part.add_plane("Wall", "YZ")
    sketch, center = plate.dot(23, 27)
    with pytest.raises(SketchError, match=r"is a plane|isn't a plane"):
        sketch.coincident(center, name)


def test_what_is_made_later_cannot_hold_it(plate: Plate):
    sketch, center = plate.dot(23, 27)
    plate.part.add_plane("Wall", "YZ", offset=30)
    with pytest.raises(SketchError):
        sketch.coincident(center, "wall/plane")


def test_files_say_that_they_need_a_newer_release(plate: Plate):
    fact = "names: a corner, plane, axis, point or UCS, in a constraint or dimension"
    assert SINCE[fact] == "0.2"
    sketch, center = plate.dot(23, 27)
    assert needed_by(plate.model.file, {fact: "9.9"}) is None
    sketch.coincident(center, CORNER)
    assert needed_by(plate.model.file, {fact: "9.9"}) == "9.9"


def test_it_goes_along_when_the_plane_gets_another_name(plate: Plate):
    wall = plate.part.add_plane("Wall", "YZ", offset=30)
    sketch, center = plate.dot(23, 27)
    sketch.coincident(center, "wall/plane")
    with pytest.raises(ValueError, match="is still used by step"):
        wall.remove()
    wall.rename("Fence")
    assert plate.model.problems == []
    assert sketch.places[center][0] == near(30)


def test_mirroring_goes_across_own_planes_and_axes(plate: Plate):
    plate.part.add_plane("Wall", "YZ", offset="wide / 2")
    plate.part.add_axis("Edge", "plate/l3 & plate/top")
    plate.part.add_axis("Pin", "plate/p3")
    sketch, center = plate.dot(23, 8)
    sketch.circle(2, at=(50, 50))
    other = sketch.data.points[-1].id
    sketch.data.dimensions.clear()
    sketch.data.constraints.clear()
    rule = sketch.symmetric(center, other, "wall/plane")
    assert sum(sketch.places[id][0] for id in (center, other)) == near(40)
    sketch.remove_items(rule)
    sketch.symmetric(center, other, "edge/axis")
    plate.change(deep=30)
    assert plate.model.problems == []
    assert sum(sketch.places[id][1] for id in (center, other)) == near(60)
    # It goes straight through the sketch, so it isn't a line there.
    with pytest.raises(SketchError):
        sketch.symmetric(center, other, "pin/axis")


def test_what_is_refused_does_not_shape_the_sketch(plate: Plate):
    """Also when something else in the sketch goes by the same plane."""
    plate.part.add_plane("Wall", "YZ", offset=30)
    sketch, _ = plate.dot(23, 27)
    line = sketch.path([(50, 0), (53, 9)]).shapes[0]
    start = sketch.data.points[-2].id
    sketch.dimension(start, "wall/plane")
    with pytest.raises(SketchError, match="as long"):
        sketch.equal(line, "wall/plane")
    sketch.parallel(line, "wall/plane")
    # As if someone wrote it by hand.
    rule = sketch.data.constraints[-1]
    sketch.data.constraints[-1] = type(rule).model_validate(
        {**rule.model_dump(), "kind": "equal"}
    )
    before = {it.id: it.at for it in sketch.data.points}
    [problem] = plate.model.problems
    assert "as long" in problem.message
    for id, at in before.items():
        assert sketch.places[id] == near(at)
