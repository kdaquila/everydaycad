"""Solving sketches of lines and circles."""

from typing import Any

import pytest
from pydantic import TypeAdapter

from everydaycad.format_types import Constraint, Dimension, Shape, Sketch
from everydaycad.formulas import Formulas
from everydaycad.solver import SketchError, SolvedSketch, solve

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
        (("horizontal", "origin p1", -5), "d1 is -5, and can't be less than 0"),
        (("distance", "l1", "3 deg"), "d1: This needs a length"),
        (("angle", "l1 l2", 90), "d1 can't be solved yet: angle on l1 and l2"),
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
