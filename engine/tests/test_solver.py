"""Solving sketches of lines and circles."""

import math
import random
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from typing import Any

import pytest
import sketches
from pydantic import TypeAdapter
from sketches import Drawing, every_kind, flips, worst
from threadpoolctl import threadpool_info, threadpool_limits

from everydaycad.equations import one_thread
from everydaycad.format_types import Constraint, Dimension, Shape, Sketch
from everydaycad.formulas import Formulas
from everydaycad.relations import drawn
from everydaycad.solver import SketchError, SolvedSketch, check, solve

LINES = {f"l{n}": (f"p{n}", f"p{n % 4 + 1}") for n in range(1, 5)}
SQUARE = [("horizontal", "l1"), ("vertical", "l2"), ("horizontal", "l3")]
SQUARE += [("vertical", "l4"), ("coincident", "p1 origin")]


def sketch(
    points: list[tuple[float, float]],
    lines: dict[str, tuple[str, str]],
    rules: list[tuple[str, str]],
    sizes: list[tuple[str, str, float | str]],
    circles: dict[str, tuple[str, float]] | None = None,
) -> Sketch:
    shapes: list[dict[str, Any]] = [
        {"id": id, "kind": "line", "start": a, "end": b} for id, (a, b) in lines.items()
    ]
    shapes += [
        {"id": id, "kind": "circle", "center": center, "radius": radius}
        for id, (center, radius) in (circles or {}).items()
    ]
    constraints = [
        {"id": f"c{n}", "kind": kind, "items": items.split()}
        for n, (kind, items) in enumerate(rules, 1)
    ]
    for rule in constraints:
        if rule["kind"] == "symmetric":
            *rule["items"], rule["about"] = rule["items"]
    dimensions = [
        {"id": f"d{n}", "kind": kind, "items": items.split(), "value": value}
        for n, (kind, items, value) in enumerate(sizes, 1)
    ]
    return Sketch.model_validate(
        {
            "id": "s",
            "name": "S",
            "kind": "sketch",
            "on": "XY",
            "points": [{"id": f"p{n}", "at": at} for n, at in enumerate(points, 1)],
            "shapes": TypeAdapter(list[Shape]).validate_python(shapes),
            "constraints": TypeAdapter(list[Constraint]).validate_python(constraints),
            "dimensions": TypeAdapter(list[Dimension]).validate_python(dimensions),
        }
    )


def rectangle(
    w: float,
    h: float,
    *sizes: tuple[str, str, float | str],
    x: float = 0,
    y: float = 0,
    rules: list[tuple[str, str]] = SQUARE,
) -> Sketch:
    corners = [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]
    return sketch(corners, LINES, rules, list(sizes))


def solved(sketch: Sketch) -> SolvedSketch:
    return solve(sketch, Formulas())


@pytest.mark.parametrize("start", [(60, 40), (1, 900), (0.1, 0.1)])
@pytest.mark.parametrize("size", [(80, 40), (0.1, 5000)])
@pytest.mark.parametrize("place", [(0, 0), (7, -300)])
def test_a_rectangle_takes_its_size_and_never_flips(
    start: tuple[float, float], size: tuple[float, float], place: tuple[float, float]
):
    w, h = size
    drawn = rectangle(
        *start, ("distance", "l1", w), ("distance", "l2", h), x=place[0], y=place[1]
    )
    points = solved(drawn).points
    assert points["p1"] == pytest.approx((0, 0), abs=1e-6)
    assert points["p3"] == pytest.approx((w, h), abs=1e-6)


def test_what_is_free_stays_where_it_is():
    points = solved(rectangle(60, 40, ("distance", "l1", 80))).points
    assert points["p3"] == pytest.approx((80, 40))


def test_distances_from_the_origin_keep_their_side():
    drawn = sketch(
        [(-1, 3)],
        {},
        [],
        [("horizontal", "origin p1", 20), ("vertical", "p1 origin", 5)],
    )
    assert solved(drawn).points["p1"] == pytest.approx((-20, 5))


def test_a_repeated_constraint_is_fine():
    drawn = rectangle(60, 40, ("distance", "l1", 80), ("distance", "l3", 80))
    assert solved(drawn).points["p3"] == pytest.approx((80, 40))


def test_names_what_clashes():
    drawn = rectangle(60, 40, ("distance", "l1", 80), ("distance", "l3", 70))
    with pytest.raises(SketchError, match=r"at once: .*d1.*d2"):
        solved(drawn)


@pytest.mark.parametrize(
    ("rule", "expected"),
    [
        (("coincident", "p3 l1"), {"p3": (5, 0)}),
        (("midpoint", "p3 l1"), {"p3": (5, 0)}),
    ],
)
def test_other_ways_to_place_a_point(
    rule: tuple[str, str], expected: dict[str, tuple[float, float]]
):
    fixed = [("coincident", "p1 origin"), ("horizontal", "l1"), rule]
    drawn = sketch(
        [(0, 0), (10, 0), (5, 1), (5, -3)],
        {"l1": ("p1", "p2")},
        fixed,
        [("distance", "l1", 10)],
    )
    found = solved(drawn).points
    for id, at in expected.items():
        assert found[id] == pytest.approx(at, abs=1e-6)


def test_symmetry():
    rules = [("coincident", "p1 origin"), ("horizontal", "l1")]
    rules += [("symmetric", "p3 p4 l1")]
    drawn = sketch([(0, 0), (9, 0), (5, 1), (4, -3)], {"l1": ("p1", "p2")}, rules, [])
    points = solved(drawn).points
    assert points["p3"] == pytest.approx((points["p4"][0], -points["p4"][1]))


def test_lines_can_follow_each_other():
    rules = [("coincident", "p1 origin"), ("horizontal", "l1"), ("equal", "l1 l2")]
    rules += [("perpendicular", "l1 l2"), ("parallel", "l1 l3"), ("parallel", "l2 l4")]
    drawn = rectangle(9, 8, ("distance", "l1", 20), rules=rules)
    assert solved(drawn).points["p3"] == pytest.approx((20, 20))


def test_circles():
    circles = {"o1": ("p1", 3.0), "o2": ("p2", 5.0)}
    rules = [("equal", "o1 o2")]
    drawn = sketch([(0, 0), (20, 0)], {}, rules, [("diameter", "o1", 8)], circles)
    assert solved(drawn).radii == pytest.approx({"o1": 4, "o2": 4})


@pytest.mark.parametrize(
    ("size", "message"),
    [
        (("distance", "l1", 0), "d1 has to be more than 0"),
        (("horizontal", "origin p1", -5), "d1 is -5 mm, and can't be less than 0"),
        (("distance", "l1", "3 deg"), "d1: This needs a length"),
        (("angle", "l1 l2", "9 mm"), "d1: This needs an angle"),
        (("distance", "p1 plate/l1", 5), "d1 can't be solved yet"),
    ],
)
def test_refuses_a_dimension(size: tuple[str, str, float | str], message: str):
    with pytest.raises(SketchError, match=message):
        solved(rectangle(60, 40, size))


def test_refuses_a_line_that_turned_round():
    rules = [("coincident", "p1 origin"), ("coincident", "p2 p3")]
    drawn = sketch(
        [(0, 0), (9, 0), (-3, 0)],
        {"l1": ("p1", "p2")},
        rules,
        [("horizontal", "origin p3", 5), ("vertical", "origin p3", 0)],
    )
    with pytest.raises(SketchError, match="l1 would turn right round"):
        solved(drawn)


def test_solves_every_kind_from_a_rough_drawing():
    """Everything is drawn a little off, and has to be pulled into place."""
    for number, drawing in enumerate(sketches.every_kind()):
        chance = random.Random(number)
        drawing.points = {
            id: (x + chance.uniform(-0.4, 0.4), y + chance.uniform(-0.4, 0.4))
            for id, (x, y) in drawing.points.items()
        }
        rough = drawing.sketch()
        assert sketches.worst(rough, drawn(rough)) > 0.01
        assert sketches.worst(rough, solved(rough)) < 1e-8


@pytest.mark.parametrize("angle", [30, 150, 210, -40])
def test_an_angle_goes_counter_clockwise_from_the_first_line(angle: float):
    drawing = sketches.Drawing()
    near = math.radians(angle + 25)
    start, far = drawing.point(0, 0), drawing.point(9, 0)
    end = drawing.point(9 * math.cos(near), 9 * math.sin(near))
    level = drawing.line(start, far)
    drawing.rule("horizontal", level)
    drawing.size("angle", angle, level, drawing.line(start, end))
    at = solved(drawing.sketch()).points
    (ax, ay), (bx, by) = at[start], at[end]
    found = math.degrees(math.atan2(by - ay, bx - ax))
    assert math.remainder(found - angle, 360) == pytest.approx(0, abs=1e-6)


def test_says_how_much_is_loose_and_what_only_repeats():
    found = check(rectangle(60, 40, ("distance", "l1", 80)), Formulas())
    assert (found.freedoms, found.repeated) == (1, [])
    twice = rectangle(60, 40, ("distance", "l1", 80), ("distance", "l3", 80))
    found = check(twice, Formulas())
    assert found.freedoms == 1
    assert found.repeated in (["d1"], ["d2"])


def test_clashing_ids_are_there_as_data():
    drawn = rectangle(60, 40, ("distance", "l1", 80), ("distance", "l3", 70))
    with pytest.raises(SketchError) as caught:
        solved(drawn)
    assert {"d1", "d2"} <= set(caught.value.clashing) <= {"c2", "c4", "d1", "d2"}


def test_names_lengths_that_make_no_triangle():
    """planegcs only says that it didn't work."""
    drawing = sketches.Drawing()
    p = [drawing.point(*at) for at in ((0, 0), (10, 0), (5, 5), (50, 50), (60, 50))]
    for a, b, size in ((0, 1, 10), (1, 2, 10), (2, 0, 50), (3, 4, 12)):
        drawing.size("distance", size, drawing.line(p[a], p[b]))
    with pytest.raises(SketchError, match="no way to meet all of these: d1, d2, d3"):
        solved(drawing.sketch())


@pytest.mark.parametrize(
    ("kind", "items"),
    [("coincident", "l2 s1"), ("equal", "l2 s1"), ("coincident", "p1 plate/l1")],
)
def test_refuses_what_it_cannot_solve_yet(kind: str, items: str):
    drawing = sketches.Drawing()
    p = [drawing.point(*at) for at in ((0, 0), (9, 0), (9, 9))]
    drawing.curve(p[1], p[2])
    drawing.line(p[0], p[1])
    drawing.rule(kind, *items.split())
    with pytest.raises(SketchError, match=f"c1 can't be solved yet: {kind} on"):
        solved(drawing.sketch())


# What the first review found


@pytest.mark.parametrize("drawn_at", range(-165, 180, 40))
@pytest.mark.parametrize("angle", [0, 30, 90, 180])
def test_an_angle_is_never_taken_the_wrong_way_round(drawn_at: int, angle: int):
    drawing = Drawing()
    corner = drawing.point(0, 0)
    base = drawing.line(corner, drawing.point(20, 0))
    way = math.radians(drawn_at)
    end = drawing.point(20 * math.cos(way), 20 * math.sin(way))
    arm = drawing.line(corner, end)
    drawing.rule("horizontal", base)
    drawing.size("angle", angle, base, arm)
    sketch = drawing.sketch()
    if abs(math.remainder(drawn_at - angle, 360)) > 90:
        with pytest.raises(SketchError, match="would turn right round"):
            solve(sketch, Formulas())
    else:
        assert worst(sketch, solve(sketch, Formulas())) < 1e-6


def rounded_corner(width: float) -> Drawing:
    drawing = Drawing()
    at = [(0, 0), (20, 0), (25, 5), (25, 20), (20, 5)]
    start, a, b, end, center = (drawing.point(*spot) for spot in at)
    floor, wall = drawing.line(start, a), drawing.line(b, end)
    arc = drawing.arc(center, a, b)
    drawing.rule("coincident", start, "origin")
    drawing.rule("horizontal", floor)
    drawing.rule("vertical", wall)
    drawing.rule("tangent", floor, arc)
    drawing.rule("tangent", wall, arc)
    drawing.size("radius", 5, arc)
    drawing.size("horizontal", width, start, end)
    drawing.size("vertical", 20, start, end)
    return drawing


def test_a_rounded_corner_stays_on_its_side():
    solved = solve(rounded_corner(6).sketch(), Formulas())
    assert solved.points["p2"] == pytest.approx((1, 0))
    assert solved.points["p5"] == pytest.approx((1, 5))
    with pytest.raises(SketchError):  # No room for it.
        solve(rounded_corner(3).sketch(), Formulas())


def test_names_what_leaves_a_line_no_length():
    drawing = Drawing()
    corners = drawing.rectangle(0, 0, 60, 40)
    drawing.rule("vertical", corners[4])
    with pytest.raises(SketchError) as caught:
        solve(drawing.sketch(), Formulas())
    assert drawing.constraints[-1]["id"] in caught.value.clashing


def test_touching_circles_stay_beside_each_other():
    for first in (0.5, 3, 7, 11):
        drawing = Drawing()
        one = drawing.circle(drawing.point(10, 17), 1.26)
        other = drawing.circle(drawing.point(-1, 17), 6.84)
        drawing.rule("tangent", one, other)
        drawing.size("radius", first, one)
        sketch = drawing.sketch()
        solved = solve(sketch, Formulas())
        assert worst(sketch, solved) < 1e-6
        apart = math.dist(solved.points["p1"], solved.points["p2"])
        assert apart == pytest.approx(sum(solved.radii.values()))


def test_a_contradiction_that_leaves_nothing_to_divide_by():
    drawing = Drawing()
    a, b = drawing.point(-22.6, -18.6), drawing.point(29.1, -21)
    line = drawing.line(a, b)
    circle = drawing.circle(b, 4.24)
    drawing.rule("tangent", line, circle)
    drawing.rule("symmetric", a, b, about=line)
    drawing.rule("midpoint", a, line)
    drawing.rule("coincident", "origin", line)
    with pytest.raises(SketchError):
        solve(drawing.sketch(), Formulas())


@pytest.mark.parametrize("number", range(len(every_kind())))
def test_another_size_is_right_or_refused(number: int):
    chance = random.Random(number)
    for _ in range(12):
        drawing = every_kind()[number]
        if not drawing.dimensions:
            return
        size = chance.choice(drawing.dimensions)
        if size["kind"] == "angle":
            size["value"] = chance.uniform(-180, 360)
        else:
            size["value"] = float(str(size["value"])) * chance.uniform(0.2, 4)
        sketch = drawing.sketch()
        try:
            solved = solve(sketch, Formulas())
        except SketchError:
            continue
        assert worst(sketch, solved) < 1e-6
        assert not flips(sketch, drawn(sketch), solved)


def test_the_maths_library_gets_its_threads_back():
    def threads() -> list[int]:
        return [it["num_threads"] for it in threadpool_info()]

    first, second = Event(), Event()

    @one_thread
    def wait(mine: Event) -> None:
        mine.wait(10)

    # In all other tests it has one from the start.
    with threadpool_limits(2), ThreadPoolExecutor() as pool:
        before = threads()
        one = pool.submit(wait, first)
        other = pool.submit(wait, second)
        first.set()
        one.result()
        second.set()
        other.result()
        assert threads() == before


def test_a_triangle_that_would_fold_up_is_answered_quickly():
    drawing = Drawing()
    a, b = drawing.point(-20.9, -12.1), drawing.point(5.6, -1.4)
    c = drawing.point(-5.9, -29.9)
    one, two = drawing.line(a, b), drawing.line(c, a)
    drawing.rule("coincident", a, drawing.line(b, c))
    drawing.rule("perpendicular", two, one)
    with pytest.raises(SketchError, match="no way to meet all of these: c1, c2"):
        solve(drawing.sketch(), Formulas())


def test_a_rough_line_may_turn_past_a_point_beside_it():
    drawing = Drawing()
    point, end = drawing.point(7.8, -22.2), drawing.point(2.9, 2.5)
    line = drawing.line(drawing.point(-14.9, 4.6), end)
    drawing.rule("vertical", line)
    drawing.size("distance", 18.6, point, line)
    sketch = drawing.sketch()
    solved = solve(sketch, Formulas())
    assert worst(sketch, solved) < 1e-6
    assert not flips(sketch, drawn(sketch), solved)


def boxed() -> tuple[Drawing, str, str]:
    """A fixed box of 20 by 15, with its left and right sides."""
    drawing = Drawing()
    corner, *_, bottom, right, _, left = drawing.rectangle(0, 0, 20, 15)
    drawing.rule("coincident", corner, "origin")
    drawing.size("distance", 20, bottom)
    drawing.size("distance", 15, right)
    return drawing, left, right


def test_nothing_passes_a_line_that_does_not_turn():
    drawing, left, right = boxed()
    point = drawing.point(10, 7)
    drawing.size("distance", 30, point, left)
    drawing.size("distance", 10, point, right)
    with pytest.raises(SketchError, match="no way to meet"):
        solve(drawing.sketch(), Formulas())

    drawing, left, right = boxed()
    center = drawing.point(10, 7)
    circle = drawing.circle(center, 3)
    drawing.rule("tangent", circle, right)
    drawing.size("distance", 26, center, left)
    drawing.size("radius", 6, circle)
    with pytest.raises(SketchError, match="no way to meet"):
        solve(drawing.sketch(), Formulas())


def test_a_circle_stays_on_its_side_of_a_line():
    drawing = Drawing()
    point, center = drawing.point(5.6, 2.3), drawing.point(10.3, -3.6)
    line = drawing.line(drawing.point(8, 12.2), drawing.point(24.2, -25))
    drawing.rule("tangent", line, drawing.circle(center, 2.84))
    drawing.size("horizontal", 26.2, center, point)
    sketch = drawing.sketch()
    solved = solve(sketch, Formulas())
    assert worst(sketch, solved) < 1e-6
    (ax, ay), (bx, by) = solved.points["p3"], solved.points["p4"]
    x, y = solved.points[center]
    assert (bx - ax) * (y - ay) - (by - ay) * (x - ax) < 0


def test_the_answer_itself_is_checked():
    drawing = Drawing()
    at = [(18.5, -22.6), (-26.5, 20.3), (-2.7, 26.3), (27.4, 23.6), (-5.8, 3.4)]
    center, start, end, far, other = (drawing.point(*spot) for spot in at)
    drawing.arc(center, start, end)
    drawing.rule("coincident", end, drawing.line(far, start))
    drawing.size("vertical", 21.6, other, end)
    sketch = drawing.sketch()
    try:
        solved = solve(sketch, Formulas())
    except SketchError:
        return
    assert worst(sketch, solved) < 1e-6
    assert not flips(sketch, drawn(sketch), solved)


LEVEL_AND_UPRIGHT: list[tuple[float, float]] = [(0, 0), (30, 0), (40, 10), (40, 30)]
TWO_LINES = {"l1": ("p1", "p2"), "l2": ("p3", "p4")}


@pytest.mark.parametrize(
    ("points", "rule"),
    [
        (LEVEL_AND_UPRIGHT, ("parallel", "l1 l2")),
        ([(0, 0), (30, 0), (0, 20), (30, 20)], ("perpendicular", "l1 l2")),
        (LEVEL_AND_UPRIGHT, ("vertical", "l1")),
        (LEVEL_AND_UPRIGHT, ("horizontal", "l2")),
    ],
)
def test_a_line_can_turn_a_quarter(
    points: list[tuple[float, float]], rule: tuple[str, str]
):
    """At exactly a right angle, no way to turn is better than the other."""
    found = solved(sketch(points, TWO_LINES, [rule], [])).points
    lengths = [math.dist(found[a], found[b]) for a, b in TWO_LINES.values()]
    drawn = [math.dist(points[0], points[1]), math.dist(points[2], points[3])]
    assert lengths == pytest.approx(drawn)


def test_names_every_constraint_that_settles_a_direction():
    rules = [("horizontal", "l1"), ("vertical", "l2"), ("parallel", "l1 l2")]
    with pytest.raises(SketchError) as caught:
        solved(sketch(LEVEL_AND_UPRIGHT, TWO_LINES, rules, []))
    assert caught.value.clashing == ["c1", "c2", "c3"]
