"""The Polygon constraint: solving, dragging and swaying."""

import math
import random
from itertools import pairwise

import pytest
from sketches import Drawing

from everydaycad.formulas import Formulas
from everydaycad.motion import Motion
from everydaycad.relations import Place, SketchError
from everydaycad.solver import check, solve


def polygon(
    sides: int, *, clockwise: bool = False, center: bool = True, rough: float = 0
) -> Drawing:
    """20 mm from its center at 5, 3 to its corners p1, p2 and so on. Some of its sides
    run the other way. `rough` is how far off the corners are drawn, for each mm."""
    drawing = Drawing()
    off = random.Random(sides)
    turn = -math.tau / sides if clockwise else math.tau / sides
    corners = [
        drawing.point(
            5 + 20 * (math.cos(0.3 + turn * i) + off.uniform(-rough, rough)),
            3 + 20 * (math.sin(0.3 + turn * i) + off.uniform(-rough, rough)),
        )
        for i in range(sides)
    ]
    lines = [
        drawing.line(*((b, a) if i % 3 == 1 else (a, b)))
        for i, (a, b) in enumerate(pairwise([*corners, corners[0]]))
    ]
    rule: dict[str, object] = {"id": "c1", "kind": "polygon", "items": lines}
    if center:
        rule["center"] = drawing.point(5, 3)
    drawing.constraints.append(rule)
    return drawing


def assert_regular(place: Place, sides: int, *, clockwise: bool = False) -> float:
    """Gives back how far its corners are from the center."""
    corners = [place.points[f"p{i + 1}"] for i in range(sides)]
    x, y = (sum(at[axis] for at in corners) / sides for axis in (0, 1))
    start = math.atan2(corners[0][1] - y, corners[0][0] - x)
    radius = math.dist(corners[0], (x, y))
    turn = -math.tau / sides if clockwise else math.tau / sides
    for i, at in enumerate(corners):
        angle = start + turn * i
        want = x + radius * math.cos(angle), y + radius * math.sin(angle)
        assert math.dist(at, want) < 1e-6
    if center := place.points.get(f"p{sides + 1}"):
        assert math.dist(center, (x, y)) < 1e-6
    assert radius > 1
    return radius


@pytest.mark.parametrize("clockwise", [False, True])
@pytest.mark.parametrize("center", [False, True])
@pytest.mark.parametrize("sides", [3, 4, 5, 6, 7, 12, 40, 100])
def test_it_can_move_turn_and_change_size(sides: int, center: bool, clockwise: bool):
    sketch = polygon(sides, center=center, clockwise=clockwise).sketch()
    found = check(sketch, Formulas())
    assert (found.freedoms, found.repeated) == (4, [])


@pytest.mark.parametrize("clockwise", [False, True])
@pytest.mark.parametrize("sides", [3, 4, 5, 6, 12])
def test_rough_lines_become_regular(sides: int, clockwise: bool):
    drawing = polygon(sides, clockwise=clockwise, rough=0.15)
    place = solve(drawing.sketch(), Formulas())
    assert_regular(place, sides, clockwise=clockwise)


@pytest.mark.parametrize("size", [2, 35, 200])
@pytest.mark.parametrize(
    ("sides", "way"),
    [(3, "side"), (5, "side"), (6, "side"), (4, "across"), (6, "across")],
)
def test_a_side_or_the_distance_across_gives_its_size(sides: int, way: str, size: int):
    drawing = polygon(sides)
    lines = [str(shape["id"]) for shape in drawing.shapes]
    ends = [lines[0]] if way == "side" else [lines[1], lines[1 + sides // 2]]
    drawing.size("distance", size, *ends)
    sketch = drawing.sketch()
    found = check(sketch, Formulas())
    assert (found.freedoms, found.repeated) == (3, [])
    half = math.sin if way == "side" else math.cos
    radius = assert_regular(solve(sketch, Formulas()), sides)
    assert radius == pytest.approx(size / 2 / half(math.pi / sides))


@pytest.mark.parametrize("others", [["l2"], ["l2", "l3"], ["l2", "l3", "l4", "l5"]])
def test_the_polygon_is_not_the_one_that_repeats(others: list[str]):
    drawing = polygon(6)
    for other in others:
        drawing.rule("equal", "l1", other)
    found = check(drawing.sketch(), Formulas())
    assert found.freedoms == 4
    assert "c1" not in found.repeated


def test_a_star_is_refused():
    drawing = polygon(5)
    spots = [2 * math.tau * i / 5 for i in range(5)]
    drawing.points |= {
        f"p{i + 1}": (20 * math.cos(angle), 20 * math.sin(angle))
        for i, angle in enumerate(spots)
    }
    with pytest.raises(SketchError, match="turn right round"):
        solve(drawing.sketch(), Formulas())


@pytest.mark.parametrize("item", ["p1", "p2", "l1", "center"])
@pytest.mark.parametrize("sides", [3, 5, 6])
def test_dragging_it_right_round_keeps_it_regular(sides: int, item: str):
    drawing = polygon(sides)
    motion = Motion(drawing.sketch(), Formulas())
    drag = motion.grab(f"p{sides + 1}" if item == "center" else item)
    for step in range(1, 40):
        angle = 0.3 + step / 6
        drag.pull(((20 + step) * math.cos(angle), (20 + step) * math.sin(angle)))
        assert_regular(drag.place, sides)


def test_swaying_it_keeps_it_regular():
    motion = Motion(polygon(6).sketch(), Formulas())
    assert motion.freedoms == 4
    for freedom in range(4):
        for frame in motion.sway(freedom).frames:
            points = motion.start.points | frame.points
            assert_regular(Place(points, {}), 6)
