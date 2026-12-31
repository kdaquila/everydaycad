"""Distances to something outside a sketch stay on their side of it."""

import json
from collections.abc import Callable
from pathlib import Path

import pytest

import everydaycad as ecad
from everydaycad.api import Part, Rectangle, Sketch
from everydaycad.outside import Fixed
from everydaycad.relations import Place, SketchError
from everydaycad.since import SINCE, used_in
from everydaycad.whichside import sides_in

LOW, HIGH = "head/o1 & head/bottom", "head/o1 & head/top"


def near(at: object, off: float = 1e-5) -> object:
    return pytest.approx(at, abs=off)


class Head:
    """A round head, 20 across and 12 high, with its middle at `shift`."""

    def __init__(self) -> None:
        self.model = ecad.new("Bolt")
        for name, value in {"across": 20, "high": 12, "low": 30, "shift": 0}.items():
            self.model.set_variable(name, value)
        self.part: Part = self.model.add_part("Bolt")
        stem = self.part.add_sketch("Stem")
        stem.circle(8, at=("shift", 0))
        self.stem = self.part.extrude(stem, "low", name="Stem")
        outline = self.part.add_sketch("Outline", on=self.stem.top)
        outline.circle("across", at=("shift", 0))
        self.part.extrude(outline, "high", name="Head")
        self.side = self.part.add_sketch("Side", on="XZ")

    def change(self, **values: float) -> None:
        for name, value in values.items():
            self.model.set_variable(name, value)


class Plate:
    """A plate 40 wide, with a sketch on it. It starts at 0, 0."""

    def __init__(self) -> None:
        self.model = ecad.new("Plate")
        self.model.set_variable("wide", 40)
        self.part: Part = self.model.add_part("Plate")
        outline = self.part.add_sketch("Outline")
        outline.rectangle("wide", 20)
        self.plate = self.part.extrude(outline, 5, name="Plate")
        self.sketch = self.part.add_sketch("Beside", on="XY")
        self.right = "plate/l2 & plate/top"

    def widen(self, wide: float) -> None:
        self.model.set_variable("wide", wide)


def flat_box(sketch: Sketch, x: float, y: float, size: float = 8) -> Rectangle:
    """A square that can still be moved and get another size."""
    had = {it.id for it in sketch.data.dimensions}
    box = sketch.rectangle(size, size, at=(x, y))
    sketch.remove_items(*[it.id for it in sketch.data.dimensions if it.id not in had])
    return box


def around(sketch: Sketch, box: Rectangle) -> tuple[float, float, float, float]:
    across, up = zip(*(sketch.places[id] for id in box.corners), strict=True)
    return min(across), max(across), min(up), max(up)


def sides(sketch: Sketch) -> list[str | None]:
    return [it.side for it in sketch.data.dimensions]


SIZES = [
    {"across": 26},
    {"across": 12},
    {"across": 26, "shift": 30},
    {"across": 12, "shift": 30},
    {"low": 50},
    {"low": 10},
    {"high": 40},
]


@pytest.mark.parametrize("now", SIZES)
def test_mirrored_flats_stay_two_past_the_sides(now: dict[str, float]):
    head = Head()
    side = head.side
    right = flat_box(side, 4, 36)
    [inner, outer, upper, _] = right.corners
    side.dimension(inner, "y-axis", value=4)
    side.dimension(outer, "head/o1[side x]", value=2)
    side.dimension(inner, LOW, value=6)
    side.dimension(upper, HIGH, value=2)
    left = side.mirror(right, "y-axis")
    assert sides(side) == [None, "x", "z", "z"]
    assert side.freedoms == []
    head.part.cut(side, 200, back=200, name="Flats")
    assert around(side, right) == near((4, 12, 36, 44))
    head.change(**now)
    assert head.model.problems == []
    is_now = {"across": 20, "high": 12, "low": 30, "shift": 0} | now
    edge = is_now["shift"] + is_now["across"] / 2 + 2
    low, high = is_now["low"] + 6, is_now["low"] + is_now["high"] + 2
    assert around(side, right) == near((4, edge, low, high))
    assert around(side, left) == near((-edge, -4, low, high))


@pytest.mark.parametrize("shift", [70, 10])
def test_flats_on_both_sides_go_along_with_the_head(shift: float):
    head = Head()
    head.change(shift=40)
    side = head.side
    boxes = list[Rectangle]()
    for x, name in ((4, "x"), (-12, "-x")):
        boxes.append(box := flat_box(side, 40 + x, 36))
        inner, outer = box.corners[:2] if name == "x" else box.corners[1::-1]
        side.dimension(inner, outer, value=8)
        side.dimension(outer, f"head/o1[side {name}]", value=2)
        side.dimension(inner, LOW, value=6)
        side.dimension(box.corners[2], HIGH, value=2)
    head.change(shift=shift, across=26)
    assert head.model.problems == []
    assert around(side, boxes[0]) == near((shift + 7, shift + 15, 36, 44))
    assert around(side, boxes[1]) == near((shift - 15, shift - 7, 36, 44))


def test_an_ordinary_edge_that_goes_past_it():
    plate = Plate()
    box = flat_box(plate.sketch, 42, 5)
    plate.sketch.dimension(box.corners[0], plate.right, value=2)
    plate.sketch.dimension(box.corners[1], box.corners[0], value=8)
    assert sides(plate.sketch) == ["x", None]
    for wide in (50, 20, 100):
        plate.widen(wide)
        assert plate.model.problems == []
        assert around(plate.sketch, box)[:2] == near((wide + 2, wide + 10))


def test_a_sketch_that_looks_from_behind_says_the_same():
    plate = Plate()
    back = plate.part.add_plane("Back", "XY", toward_x=180)
    sketch = plate.part.add_sketch("From below", on=back)
    x = plate.model.rebuild().places[sketch.id].plane.x_dir.X
    box = flat_box(sketch, 42 * x, 5)
    sketch.dimension(box.corners[0], plate.right, value=2)
    assert sides(sketch) == ["x"]
    plate.widen(50)
    assert plate.model.problems == []
    assert sketch.places[box.corners[0]][0] == near(52 * x)


def test_a_line_measured_to_a_point_outside_and_level_distances():
    plate = Plate()
    marks = plate.part.add_sketch("Marks")
    marks.circle(4, at=("wide", 5))
    sketch = plate.part.add_sketch("Later")
    line = sketch.path([(43, 0), (43, 9)]).shapes[0]
    sketch.path([(37, 20), (30, 28)])
    middle = marks.point_name(marks.data.shapes[0].center)  # type: ignore[union-attr]
    sketch.remove_items(*[it.id for it in sketch.data.dimensions])
    sketch.vertical(line)
    sketch.dimension(line, middle, value=3)
    end = sketch.data.points[2].id
    sketch.dimension(end, middle, value=3, kind="horizontal")
    assert sides(sketch) == ["x", "-x"]
    for wide in (60, 10):
        plate.widen(wide)
        assert plate.model.problems == []
        assert sketch.places[sketch.data.points[0].id][0] == near(wide + 3)
        assert sketch.places[end][0] == near(wide - 3)


def test_a_slanted_distance_between_points():
    """Nothing but the way it goes says where the point is along its line."""
    plate = Plate()
    marks = plate.part.add_sketch("Marks")
    marks.circle(4, at=("wide", 5))
    sketch = plate.part.add_sketch("Later")
    line = sketch.path([(20, 8), (44, 8)])
    sketch.remove_items(*[it.id for it in sketch.data.dimensions])
    sketch.dimension(line.shapes[0], "x-axis", value=8)
    middle = marks.point_name(marks.data.shapes[0].center)  # type: ignore[union-attr]
    end = sketch.data.points[1].id
    sketch.dimension(end, middle, value=5)
    assert sides(sketch)[-1] in {"x", "x and y"}
    plate.widen(60)
    assert plate.model.problems == []
    assert sketch.places[end] == near((64, 8))


def test_what_cannot_stay_on_its_side_is_flagged():
    head = Head()
    side = head.side
    line = side.path([(4, 50), (12, 50)])
    side.remove_items(*[it.id for it in side.data.dimensions])
    inner, outer = (it.id for it in side.data.points)
    side.dimension(inner, "y-axis", value=4)
    size = side.dimension(outer, "head/o1[side x]", value=2)
    head.change(across=2)
    assert line
    [problem] = head.model.problems
    assert side.id in problem.where
    head.change(across=20)
    assert head.model.problems == []
    side.set_dimension(size, 2, side="-x")
    assert head.model.problems == []
    assert side.places[outer][0] == near(8)


def test_a_file_without_sides_only_gets_them_when_the_sketch_changes(tmp_path: Path):
    plate = Plate()
    box = flat_box(plate.sketch, 42, 5)
    size = plate.sketch.dimension(box.corners[0], plate.right, value=2)
    assert "Dimension.side" in used_in(plate.model.file, SINCE)
    assert SINCE["Dimension.side"] == "0.2"
    plate.sketch.data.dimensions[0].side = None
    path = tmp_path / "plate.ecad.json"
    plate.model.save(path)
    old = path.read_text(encoding="utf-8")
    assert '"side"' not in old

    model = ecad.open(path)
    model.set_variable("wide", 41)
    model.save()
    assert '"side"' not in path.read_text(encoding="utf-8")
    # The edge went past it, so it goes to the other side, as it always did.
    model.set_variable("wide", 50)
    sketch = model.sketches["beside"]
    assert sketch.places[box.corners[0]][0] == near(48)
    model.set_variable("wide", 41)
    changes: list[Callable[[Sketch], object]] = [
        lambda it: it.circle(3, at=(90, 90)),
        lambda it: it.set_dimension(size, 3),
        lambda it: it.move(box, (0, 4)),
        lambda it: it.project("plate/l1 & plate/top"),
        lambda it: it.set_construction(box.top_line),
        lambda it: it.rename_shape(box.top_line, "Lid"),
        lambda it: it.set_label(size, (1, 1)),
    ]
    for change in changes:
        path.write_text(old, encoding="utf-8")
        model = ecad.open(path)
        sketch = model.sketches["beside"]
        change(sketch)
        assert sketch.data.dimensions[0].side == "x"
        model.set_variable("wide", 50)
        assert sketch.places[box.corners[0]][0] > 50
        assert model.problems == []


def test_only_a_distance_to_something_outside_has_a_side():
    plate = Plate()
    sketch = plate.sketch
    box = flat_box(sketch, 42, 5)
    own = sketch.dimension(box.corners[0], box.corners[1], value=8)
    sketch.dimension(box.corners[0], "y-axis", value=42)
    flat = sketch.dimension(box.corners[0], "plate/l1 & plate/top", value=5)
    assert sides(sketch) == [None, None, "y"]
    with pytest.raises(ValueError, match="has no side"):
        sketch.set_dimension(own, 8, side="x")
    with pytest.raises(ValueError):
        sketch.set_dimension(flat, 5, side="up")
    level = plate.part.add_sketch("Level")
    spot = level.path([(0, 5), (9, 9)])
    level.remove_items(*[it.id for it in level.data.dimensions])
    level.dimension(
        level.data.points[0].id,
        plate.sketch.point_name(box.corners[0]),
        value=0,
        kind="vertical",
    )
    assert spot
    assert sides(level) == [None]


def test_an_edge_that_turns_away_is_flagged():
    """Its side can't say where to go, once that runs along the edge."""
    model = ecad.new("Turned")
    model.set_variable("lean", 0)
    part = model.add_part("Turned")
    first = part.add_sketch("First")
    line = first.path([(0, 0), (20, 0)]).shapes[0]
    first.remove_items(*[it.id for it in first.data.dimensions])
    first.coincident(first.data.points[0].id, "origin")
    other = part.add_sketch("Second")
    dot = other.path([(5, 3), (9, 9)])
    assert dot
    other.remove_items(*[it.id for it in other.data.dimensions])
    other.dimension(other.data.points[0].id, first.line_name(line), value=3)
    assert sides(other) == ["y"]
    first.data.points[1].at = (15, 15)
    assert model.problems == []
    x, y = other.places[other.data.points[0].id]
    assert y > x
    first.data.points[1].at = (0, 20)
    [problem] = model.problems
    assert "runs another way" in problem.message


def test_sides_go_by_the_axes_of_the_document():
    plate = Plate()
    sketch = plate.sketch
    box = flat_box(sketch, 42, 5)
    id = sketch.dimension(box.corners[0], plate.right, value=2)
    fixed = Fixed([(40, 0), (40, 20)], axes=((0, 0, 1), (0, 1, 0)))
    place = Place({box.corners[0]: (35, 5)}, {})
    assert sides_in(sketch.data, {plate.right: fixed}, place) == {id: "-z"}
    assert json.loads(sketch.data.model_dump_json())["dimensions"][0]["side"] == "x"


def test_moving_to_the_other_side_takes_the_side_along():
    """A point that is dragged around something outside."""
    plate = Plate()
    marks = plate.part.add_sketch("Marks")
    marks.circle(4, at=("wide", 5))
    sketch = plate.part.add_sketch("Later")
    sketch.circle(2, at=(50, 5))
    sketch.remove_items(
        *[it.id for it in sketch.data.dimensions if it.kind != "diameter"]
    )
    center = sketch.data.points[0].id
    middle = marks.point_name(marks.data.shapes[0].center)  # type: ignore[union-attr]
    sketch.dimension(center, middle, value=10)
    assert sides(sketch)[-1] == "x"
    sketch.drag(center, (40, 15))
    sketch.drag(center, (30, 5))
    assert sides(sketch)[-1] == "-x"
    plate.widen(41)
    assert plate.model.problems == []
    assert sketch.places[center][0] == near(31, 0.5)


def test_refuses_a_side_that_is_no_way():
    plate = Plate()
    box = flat_box(plate.sketch, 42, 5)
    id = plate.sketch.dimension(box.corners[0], plate.right, value=2)
    with pytest.raises(SketchError):
        plate.sketch.dimension(box.corners[0], plate.right, value=3)
    plate.sketch.data.dimensions[0].side = "y"
    [problem] = plate.model.problems
    assert "runs another way" in problem.message
    assert id in problem.message
