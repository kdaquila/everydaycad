"""Planes, axes, points and coordinate systems: every way to place them, and what is
built on them. The numbers are worked out by hand."""

import json
import re
from collections.abc import Callable
from math import cos, pi, radians, sin, sqrt
from pathlib import Path
from typing import Any

import pytest

import everydaycad as ecad
from everydaycad import format
from everydaycad.api import Extrude, Part

HALF = sqrt(0.5)


def near(*values: float) -> object:
    return pytest.approx(values, abs=1e-6)


def problems(model: ecad.Model) -> list[str]:
    return [f"{problem.where}: {problem.message}" for problem in model.problems]


@pytest.fixture
def model() -> ecad.Model:
    return ecad.new("Test")


@pytest.fixture
def part(model: ecad.Model) -> Part:
    return model.add_part("Block")


@pytest.fixture
def slab(part: Part) -> Extrude:
    """100 x 60 x 30, with a corner on the origin. l1 is its front, l2 its right."""
    outline = part.add_sketch("Outline")
    outline.rectangle(100, 60)
    return part.extrude(outline, 30, name="Slab")


@pytest.fixture
def rod(part: Part, slab: Extrude) -> Extrude:
    """Radius 5 and 20 high, on top of the slab at (30, 20)."""
    outline = part.add_sketch("Rod outline", on=slab.top)
    outline.circle(10, at=(30, 20))
    return part.extrude(outline, 20, name="Rod")


RIM = "rod/o1 & rod/top"


# Planes


def test_a_plane_at_a_distance(model: ecad.Model, slab: Extrude):
    model.set_variable("gap", 12)
    above = model.add_plane("Above", slab.top, offset="gap")
    assert above.origin == (0, 0, 42)
    assert above.normal == (0, 0, 1)
    # The front faces -Y, so 5 back is 5 into the slab.
    inside = model.add_plane("Inside", "slab/l1", offset=-5, at=(10, 0))
    assert inside.origin == (10, 5, 0)
    # It leans about the point that is that far out.
    leaning = model.add_plane("Leaning", slab.top, offset=10, toward_x=90)
    assert leaning.origin == (0, 0, 40)
    assert leaning.normal == near(1, 0, 0)
    leaning.lean(toward_x=0)
    assert leaning.origin == (0, 0, 40)
    leaning.put_on("XY")
    assert leaning.origin == (0, 0, 10)


def test_a_plane_halfway_between(model: ecad.Model, slab: Extrude):
    middle = model.add_plane("Middle", between=(slab.top, slab.bottom))
    assert middle.origin == near(0, 0, 15)
    assert middle.normal == (0, 0, 1)
    turned = model.add_plane("Turned", between=(slab.bottom, slab.top))
    assert turned.origin == near(0, 0, 15)
    assert turned.normal == (0, 0, -1)


def test_a_plane_halfway_in_a_corner(model: ecad.Model, slab: Extrude):
    # The front faces -Y and the right side +X. They meet at x = 100, y = 0, and the
    # solid between them is halved by the line that goes back and to the left.
    plane = model.add_plane("Miter", between=("slab/l1", "slab/l2"))
    assert plane.normal == near(-HALF, -HALF, 0)
    x, y, _ = plane.origin
    assert x + y == pytest.approx(100)
    inside = (100 - 20, 20, 7)
    out = [a - b for a, b in zip(inside, plane.origin, strict=True)]
    assert sum(a * b for a, b in zip(out, plane.normal, strict=True)) == pytest.approx(
        0, abs=1e-9
    )


def test_a_plane_through_three_points(model: ecad.Model, part: Part, slab: Extrude):
    a = part.corner("slab/l1 & slab/l4 & slab/bottom")
    b = part.corner("slab/l1 & slab/l2 & slab/bottom")
    c = part.corner("slab/l3 & slab/l4 & slab/top")
    plane = model.add_plane("Slope", through=(a, b, c))
    assert plane.origin == (0, 0, 0)
    # From (0, 0, 0) to (100, 0, 0) and (0, 60, 30).
    length = sqrt(60**2 + 30**2)
    assert plane.normal == near(0, -30 / length, 60 / length)
    assert tuple(plane.exact.x_dir) == near(1, 0, 0)

    plane.place(through=(a, b, a))
    assert "These three points are in one line" in problems(model)[0]


def test_a_plane_square_to_a_line(model: ecad.Model, part: Part, slab: Extrude):
    edge = part.edge("slab/l1 & slab/top")
    plane = model.add_plane("Cross", square_to=edge, through=edge)
    assert plane.origin == (50, 0, 30)
    assert plane.normal == (1, 0, 0)
    sketch = part.add_sketch("Slot", on=plane)
    sketch.circle(10)
    part.cut(sketch)
    assert part.volume == pytest.approx(100 * 60 * 30 - 100 * pi * 25 / 4)


def test_a_plane_that_touches_a_rod(model: ecad.Model, rod: Extrude):
    plane = model.add_plane("Touch", touching="rod/o1", angle=30)
    turned = radians(30)
    assert plane.normal == near(cos(turned), sin(turned), 0)
    # Halfway up the rod, which goes from 30 to 50.
    assert plane.origin == near(30 + 5 * cos(turned), 20 + 5 * sin(turned), 40)
    assert tuple(plane.exact.y_dir) == near(0, 0, 1)
    plane.place(touching=rod.top)
    [lost] = model.problems
    assert "isn't round" in lost.message
    assert [choice.name for choice in lost.choices] == ["rod/o1"]


# Axes


@pytest.mark.parametrize(
    ("along", "at", "direction"),
    [
        ("Z", (0, 0, 0), (0, 0, 1)),
        ("slab/l1 & slab/top", (50, 0, 30), (1, 0, 0)),
        ("slab/l3 & slab/top", (50, 60, 30), (1, 0, 0)),
        ("slab/l2 & slab/top", (100, 30, 30), (0, 1, 0)),
        ("slab/l1 & slab/l2", (100, 0, 15), (0, 0, 1)),
        ("rod/o1", (30, 20, 40), (0, 0, 1)),
        ("rod/o1 & rod/top", (30, 20, 50), (0, 0, 1)),
        ("rod-outline/o1", (30, 20, 30), (0, 0, 1)),
        # A line of a sketch goes from its start to its end: l3 is the far side.
        ("outline/l3", (50, 60, 0), (-1, 0, 0)),
    ],
)
@pytest.mark.usefixtures("rod")
def test_an_axis_along_something(
    model: ecad.Model, along: str, at: Any, direction: Any
):
    axis = model.add_axis("Hinge", along)
    assert problems(model) == []
    assert axis.at == near(*at)
    assert axis.direction == near(*direction)
    axis.place(along, reverse=True)
    assert axis.at == near(*at)
    assert axis.direction == near(*(-it for it in direction))


def test_other_axes(model: ecad.Model, part: Part, rod: Extrude):
    corner = part.corner("slab/l1 & slab/l4 & slab/bottom")
    through = model.add_axis("Through", through=(corner, part.edge(RIM)))
    length = sqrt(30**2 + 20**2 + 50**2)
    assert through.at == (0, 0, 0)
    assert through.direction == near(30 / length, 20 / length, 50 / length)

    square = model.add_axis("Square", square_to="slab/l2", through=corner)
    assert square.direction == near(1, 0, 0)

    # The front faces -Y and the top +Z: -Y x Z is -X.
    meeting = model.add_axis("Meeting", where=("slab/l1", "slab/top"))
    assert meeting.direction == near(-1, 0, 0)
    assert meeting.at == near(0, 0, 30)

    meeting.place(where=("slab/bottom", rod.top))
    assert "These two are parallel" in problems(model)[0]


# Points


def test_points(model: ecad.Model, part: Part, rod: Extrude):
    outline = model.sketches["outline"]
    for at, expected in [
        ("origin", (0, 0, 0)),
        ((1, 2, 3), (1, 2, 3)),
        ("slab/l1 & slab/l2 & slab/top", (100, 0, 30)),
        (part.corner("slab/l1 & slab/l2 & slab/top"), (100, 0, 30)),
        (part.edge("slab/l1 & slab/top"), (50, 0, 30)),
        (part.edge(RIM), (30, 20, 50)),
        (part.face("rod/o1"), (30, 20, 40)),
        ("slab/bottom", (50, 30, 0)),
        (outline.line_name("l2"), (100, 30, 0)),
        (outline.point_name("p3"), (100, 60, 0)),
        ("rod-outline/o1", (30, 20, 30)),
    ]:
        point = model.add_point("Tip", at)
        assert problems(model) == []
        assert point.at == near(*expected), at

    model.set_variable("up", 4)
    point = part.add_point("Measured", on=rod.top, at=(3, "up"), offset=6)
    assert point.at == (3, 4, 56)
    assert ecad.distance(point, part.face(rod.top)) == pytest.approx(
        sqrt(6**2 + (sqrt(27**2 + 16**2) - 5) ** 2)
    )


def test_points_where_things_meet(model: ecad.Model, rod: Extrude):
    slope = model.add_plane("Slope", "XY", toward_x=45, at=(100, 0))
    # That plane is where x + z = 100, and the rod stands at (30, 20).
    point = model.add_point("Hit", where=("rod/o1", slope))
    assert point.at == near(30, 20, 70)
    point.place(where=("slab/l1 & slab/top", "slab/l1 & slab/l2"))
    assert point.at == near(100, 0, 30)
    point.place(where=("rod/o1", "X"))
    assert "pass 20 mm apart" in problems(model)[0]
    point.place(where=("rod/o1", "slab/l1"))
    assert "never goes through" in problems(model)[0]
    point.place(where=("rod/o1", "Z"))
    assert "parallel" in problems(model)[0]


# Coordinate systems


def test_a_ucs(model: ecad.Model, part: Part, rod: Extrude):
    ucs = model.add_ucs("Wrist", part.edge(RIM))
    assert (ucs.origin, ucs.x, ucs.y, ucs.z) == (
        *((30, 20, 50), (1, 0, 0)),
        *((0, 1, 0), (0, 0, 1)),
    )
    # z out of the right side, x up.
    ucs.place("slab/l2", z="slab/l2", x="Z")
    assert ucs.origin == near(100, 30, 15)
    assert ucs.z == near(1, 0, 0)
    assert ucs.x == near(0, 0, 1)
    assert ucs.y == near(0, -1, 0)
    # Turned over, x stays. Then a quarter turn about the new z, -X, takes Z to Y.
    ucs.place("slab/l2", z="slab/l2", x="Z", reverse=True, turn=90, offset=(1, 2, 3))
    assert ucs.z == near(-1, 0, 0)
    assert ucs.x == near(0, 1, 0)
    assert ucs.y == near(0, 0, -1)
    assert ucs.origin == near(100 - 3, 30 + 1, 15 - 2)

    ucs.place(rod.top, z=rod.top, x="Z")
    assert "x goes the same way as z" in problems(model)[0]


def test_a_sketch_on_a_ucs(model: ecad.Model, part: Part, slab: Extrude):
    corner = "slab/l1 & slab/l2 & slab/top"
    ucs = part.add_ucs("Corner", corner, z="slab/l2")
    sketch = part.add_sketch("Peg", on=ucs)
    sketch.circle(10, at=(20, -15))
    peg = part.extrude(sketch, 8)
    # On the right side, x goes toward +Y and y goes up.
    assert part.face(peg.top).center == near(108, 20, 15)
    assert part.volume == pytest.approx(100 * 60 * 30 + 8 * pi * 25)
    hole = part.add_sketch("Hole", on=ucs)
    hole.circle(4, at=(20, -15))
    part.cut(hole)
    assert part.volume == pytest.approx(100 * 60 * 30 + 8 * pi * 25 - 108 * pi * 4)


def test_they_build_on_each_other_and_follow(model: ecad.Model, part: Part):
    model.set_variable("wide", 100)
    outline = part.add_sketch("Outline")
    outline.rectangle("wide", 60)
    part.extrude(outline, 30, name="Slab")
    tip = model.add_point("Tip", "slab/l1 & slab/l2 & slab/top")
    axis = model.add_axis("Hinge", through=("origin", tip))
    plane = model.add_plane("Cross", square_to=axis, through=tip)
    ucs = model.add_ucs("Frame", plane, z=plane, x=axis_x(model))
    assert ucs.origin == (100, 0, 30)
    model.set_variable("wide", 40)
    assert ucs.origin == (40, 0, 30)
    assert axis.direction == near(0.8, 0, 0.6)
    assert plane.normal == near(0.8, 0, 0.6)


def axis_x(model: ecad.Model) -> Any:
    return model.add_axis("Sideways", "Y")


# What goes wrong


LOST: list[tuple[str, dict[str, Any], str, set[str]]] = [
    (
        "plane",
        {"kind": "middle", "between": ["XY", "slab/l9"]},
        "between/item 2",
        {"face"},
    ),
    ("axis", {"kind": "along", "on": "slab/l9 & slab/top"}, "on", {"edge"}),
    (
        "point",
        {"kind": "corner", "on": "slab/l9 & slab/l1 & slab/top"},
        "on",
        {"corner"},
    ),
    ("point", {"kind": "center", "on": "rod/o9 & rod/top"}, "on", {"edge"}),
    (
        *("plane", {"kind": "square", "on": "Z"}),
        *("through/on", {"edge"}),
    ),
    (
        "ucs",
        {"at": {"kind": "center", "on": "slab/top"}, "z": "slab/l9 & slab/top"},
        "z",
        {"edge"},
    ),
]


@pytest.mark.parametrize(("kind", "place", "where", "choices"), LOST)
@pytest.mark.usefixtures("rod")
def test_a_lost_name_says_what_else_fits(
    model: ecad.Model, kind: str, place: dict[str, Any], where: str, choices: set[str]
):
    if kind == "plane" and place["kind"] == "square":
        place = {**place, "through": {"kind": "middle", "on": "slab/l9 & slab/top"}}
    data = json.loads(format.to_text(model.file))
    step = {"id": "lost", "name": "Lost", "kind": kind, "place": place}
    data["documents"][0]["steps"].append(step)
    file, found = format.parse(json.dumps(data))
    assert found == []
    [problem] = ecad.Model(file).problems
    assert problem.where == f"documents/test/steps/lost/place/{where}"
    assert {choice.kind for choice in problem.choices} == choices


def test_a_step_that_is_gone_says_what_else_fits(model: ecad.Model, rod: Extrude):
    point = model.add_point("Tip", "rod/o1")
    model.file.documents[0].steps = [
        step for step in model.file.documents[0].steps if step.id != rod.id
    ]
    [problem] = model.problems
    assert problem.where.endswith("tip/place/on")
    assert 'There is no step "rod"' in problem.message
    assert {choice.kind for choice in problem.choices} == {"face"}
    point.place(problem.choices[0].name)
    assert problems(model) == []


@pytest.mark.parametrize(
    ("kind", "place", "message"),
    [
        ("plane", {"kind": "lean", "on": "hinge/axis"}, "An axis doesn't fit here"),
        ("axis", {"kind": "along", "on": "outline/p1"}, "has no straight line, arc"),
        ("axis", {"kind": "along", "on": "hinge/ucs"}, 'so write "hinge/axis"'),
        ("point", {"kind": "point", "on": "outline/l1"}, 'has no point "l1"'),
        ("point", {"kind": "point", "on": "slab/top"}, "corner, middle or center"),
        ("point", {"kind": "center", "on": "origin"}, "its kind is point"),
        ("point", {"kind": "corner", "on": "slab/top"}, "all the faces that meet"),
        ("point", {"kind": "middle", "on": "slab/top"}, "straight edge or line"),
        (
            "plane",
            {"kind": "touching", "on": "slab/l1 & slab/top"},
            "isn't a round face",
        ),
        ("plane", {"kind": "middle", "between": ["XY", "XY"]}, "two different ones"),
        (
            "ucs",
            {"at": {"kind": "point", "on": "origin"}, "turn": "3 mm"},
            "needs an angle",
        ),
        (
            "point",
            {"kind": "measured", "on": "XY", "offset": "3 deg"},
            "needs a length",
        ),
    ],
)
@pytest.mark.usefixtures("slab")
def test_what_doesnt_fit_is_a_problem(
    model: ecad.Model, kind: str, place: dict[str, Any], message: str
):
    model.add_axis("Hinge", "Z")
    data = json.loads(format.to_text(model.file))
    step = {"id": "bad", "name": "Bad", "kind": kind, "place": place}
    data["documents"][0]["steps"].append(step)
    file, _ = format.parse(json.dumps(data))
    assert message in "\n".join(problems(ecad.Model(file)))


def test_what_uses_a_problem_says_so(model: ecad.Model, slab: Extrude):
    axis = model.add_axis("Hinge", where=(slab.top, slab.bottom))
    point = model.add_point("Tip", where=(axis, "XY"))
    model.add_ucs("Frame", point)
    assert 'Axis "hinge" has a problem' in problems(model)[1]
    assert 'Point "tip" has a problem' in problems(model)[2]
    with pytest.raises(ecad.BuildError, match="parallel"):
        _ = point.at


def test_bad_words_are_refused(model: ecad.Model, part: Part, slab: Extrude):
    top = slab.top
    pair: Any = ("origin", "origin")
    bad: list[tuple[Callable[[], object], str]] = [
        (lambda: model.add_plane("A", top, between=(top, "XY")), "doesn't go together"),
        (lambda: model.add_plane("A", between=(top,)), "two things in brackets"),  # type: ignore[bad-argument-type]
        (lambda: model.add_plane("A", through=pair), "It takes 3, not 2."),
        (lambda: model.add_plane("A", square_to="Z"), "also needs one point"),
        (lambda: model.add_axis("A"), "Say where it goes"),
        (lambda: model.add_axis("A", "Z", where=("XY", "XZ")), "doesn't go together"),
        (lambda: model.add_point("A", (1, 2)), "what x and y are measured on"),
        (lambda: model.add_point("A", "origin", on=top), "at=(10, 5)"),
        (lambda: model.add_point("A", "slab/l1 & slab/top"), "Pass the edge itself"),
        (lambda: model.add_ucs("A", turn="3 mm"), "needs an angle"),
    ]
    for add, message in bad:
        with pytest.raises(ValueError, match=re.escape(message)):
            add()
    with pytest.raises(TypeError, match=r'has no "angel"\. Did you mean "angle"'):
        model.add_plane("A", touching="slab/l1", angel=3)  # type: ignore[unexpected-keyword]
    with pytest.raises(TypeError, match=r"not 3\."):
        model.add_point("A", 3)  # type: ignore[bad-argument-type]
    assert [*model.planes, *model.axes, *model.points, *model.ucs] == []
    assert part.volume == pytest.approx(180_000)


def test_what_uses_them_keeps_them(model: ecad.Model):
    axis = model.add_axis("Hinge", "Z")
    model.add_plane("Cross", square_to=axis, through="origin")
    with pytest.raises(ValueError, match='still used by step "cross"'):
        axis.remove()


def test_changes_read_well(model: ecad.Model, part: Part, rod: Extrude, tmp_path: Path):
    model.set_variable("up", 4)
    path = model.save(tmp_path / "a.ecad.json")
    before = ecad.open(path)
    corner = part.corner("slab/l1 & slab/l2 & slab/top")
    plane = model.add_plane("Above", rod.top, offset="up")
    model.add_plane("Middle", between=("XY", rod.top))
    model.add_plane("Slope", through=("origin", corner, part.edge(RIM)))
    model.add_plane("Touch", touching="rod/o1", angle=30)
    axis = model.add_axis("Hinge", "slab/l1 & slab/top", reverse=True)
    model.add_axis("Out", square_to=rod.top, through="origin")
    model.add_axis("Where", where=("XY", "XZ"))
    model.add_point("Tip", part.edge(RIM))
    model.add_point("Spot", on=rod.top, at=(1, 2), offset=3)
    model.add_point("Hit", where=(axis, "YZ"))
    ucs = model.add_ucs("Frame", corner, z=axis, turn=15, offset=(0, 0, 2))
    said = [change.text for change in ecad.compare(before, model)]
    assert said == [
        'Added plane "Above", leaning 0 degrees from rod/top, "up" out.',
        'Added plane "Middle", halfway between XY and rod/top.',
        'Added plane "Slope", through the origin, the corner of slab/l1 & slab/l2 & '
        "slab/top and the center of rod/o1 & rod/top.",
        'Added plane "Touch", touching rod/o1 at 30 degrees.',
        'Added axis "Hinge", along slab/l1 & slab/top, turned round.',
        'Added axis "Out", square to rod/top through the origin.',
        'Added axis "Where", where XY and XZ meet.',
        'Added point "Tip", at the center of rod/o1 & rod/top.',
        'Added point "Spot", at (1, 2) mm on rod/top, 3 mm out.',
        'Added point "Hit", where hinge/axis meets YZ.',
        'Added UCS "Frame", at the corner of slab/l1 & slab/l2 & slab/top, z along '
        "hinge/axis, turned 15 degrees, moved (0, 0, 2) mm.",
    ]
    model.save()
    before = ecad.open(path)
    axis.place("Z")
    ucs.place(corner, z=axis)
    plane.place(rod.top)
    said = [change.text for change in ecad.compare(before, model)]
    assert said == [
        'Plane "Above" is now measured from rod/top instead of rod/top, "up" out.',
        'Place of axis "Hinge" changed from along slab/l1 & slab/top, turned round to '
        "along Z.",
        'Place of UCS "Frame" changed from at the corner of slab/l1 & slab/l2 & '
        "slab/top, z along hinge/axis, turned 15 degrees, moved (0, 0, 2) mm to at the "
        "corner of slab/l1 & slab/l2 & slab/top, z along hinge/axis.",
    ]


def test_they_survive_saving(model: ecad.Model, tmp_path: Path):
    model.add_axis("Hinge", "Z", reverse=True)
    model.add_ucs("Frame", offset=(1, 2, 3))
    model.add_point("Tip", (1, 2, 3))
    again = ecad.open(model.save(tmp_path / "a.ecad.json"))
    assert again.axes["Hinge"].direction == (0, 0, -1)
    assert again.ucs["Frame"].origin == again.points["Tip"].at == (1, 2, 3)
    assert problems(again) == []


def test_sizes_where_a_point_is_needed_say_what_to_do():
    model = ecad.new("Sizes")
    with pytest.raises(ValueError, match=r'pass that: add_point\("Tip"'):
        model.add_ucs("Frame", (1, 2, 3))  # pyrefly: ignore[bad-argument-type]
    with pytest.raises(ValueError, match=r'pass that: add_point\("Tip"'):
        model.add_plane("Across", square_to="Z", through=(1, 2, 3))  # pyrefly: ignore[bad-argument-type]
