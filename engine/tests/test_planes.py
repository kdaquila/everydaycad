"""Planes that lean, and what is built on them. The numbers are worked out by hand."""

import json
from collections.abc import Callable
from math import cos, hypot, radians, sin, tan
from pathlib import Path

import pytest

import everydaycad as ecad
from everydaycad import format
from everydaycad.api import Extrude, Part, Plane, Rectangle
from everydaycad.drawing import draw_plane
from everydaycad.format_types import DistanceExtent, LeanPlace
from everydaycad.merge import merge
from everydaycad.worker import Build, pack


def block() -> tuple[ecad.Model, Part, Extrude, Rectangle]:
    """100 x 60 x 30, with a corner on the origin."""
    model = ecad.new("Test")
    part = model.add_part("Block")
    outline = part.add_sketch("Outline")
    shape = outline.rectangle(100, 60)
    return model, part, part.extrude(outline, 30, name="Block"), shape


def near(*values: float) -> object:
    return pytest.approx(values, abs=1e-6)


def leaning(plane: Plane) -> LeanPlace:
    assert isinstance(plane.data.place, LeanPlace)
    return plane.data.place


def problems(model: ecad.Model) -> list[str]:
    return [f"{problem.where}: {problem.message}" for problem in model.problems]


def test_a_tuning_pin_that_leans_5_degrees():
    model, _, base, _ = block()
    model.set_variable("pin_lean", 5)
    pin = model.add_part("Tuning pin")
    plane = pin.add_plane("Pin plane", base.top, toward_x="pin_lean", at=(40, 20))
    outline = pin.add_sketch("Pin outline", on=plane)
    outline.circle(7)
    pin.extrude(outline, 60, name="Tuning pin")

    # A 60 mm pin that leans 5 degrees reaches 60 sin 5 = 5.2293 to the side, and
    # 60 cos 5 = 59.7717 up. It starts at (40, 20) on top of a block of 30.
    assert plane.origin == (40, 20, 30)
    assert plane.normal == (0.087156, 0, 0.996195)
    assert pin.face("tuning-pin/top").center == near(45.229345, 20, 89.771682)
    assert pin.volume == pytest.approx(3.5**2 * 3.14159265 * 60)

    model.set_variable("pin_lean", 0)
    assert pin.face("tuning-pin/top").center == near(40, 20, 90)


def test_a_bridge_pin_that_leans_two_ways():
    model, bridge, base, _ = block()
    pin = model.add_part("Bridge pin")
    plane = pin.add_plane(
        "Bridge pin plane", base.top, toward_x=20, toward_y=10, at=(70, 30)
    )
    outline = pin.add_sketch("Bridge pin outline", on=plane)
    outline.circle(2)
    pin.extrude(outline, 15, back=5, name="Bridge pin")
    hole = bridge.add_sketch("Hole outline", on=plane)
    hole.circle(2)
    bridge.cut(hole, 5, reverse=True, name="Hole")

    # tan 20 = 0.363970 and tan 10 = 0.176327, so it faces along
    # (0.363970, 0.176327, 1), which is 1.078686 long.
    # 15 mm of that is (5.061296, 2.451966, 13.905795).
    assert plane.normal == near(0.337420, 0.163464, 0.927053)
    top = pin.face("bridge-pin/top").center
    assert top == near(75.061296, 32.451967, 43.905795)
    # From the front it leans 20 degrees, and from the side 10, whichever comes first.
    x, y, z = plane.normal
    assert (x / z, y / z) == near(tan(radians(20)), tan(radians(10)))
    # A cut goes the way the plane faces unless it is turned round, as from XY.
    assert bridge.volume < 100 * 60 * 30 - 15
    assert ecad.distance(bridge.face("hole/bottom"), pin.face("bridge-pin/bottom")) == 0


@pytest.mark.parametrize(
    ("on", "facing"),
    [
        ("XY", (sin(radians(30)), 0, cos(radians(30)))),
        ("XZ", (sin(radians(30)), -cos(radians(30)), 0)),
        ("YZ", (cos(radians(30)), sin(radians(30)), 0)),
        ("block/bottom", (sin(radians(30)), 0, -cos(radians(30)))),
        ("block/l2", (cos(radians(30)), sin(radians(30)), 0)),
    ],
)
def test_leaning_from_each_plane_and_from_a_face(on: str, facing: tuple[float, ...]):
    model, *_ = block()
    plane = model.add_plane("Plane", on, toward_x=30)
    assert plane.normal == near(*facing)


@pytest.mark.parametrize("lean", [-180, -120, -90, 0, 45, 90, 135, 180])
def test_one_lean_can_go_all_the_way_round(lean: float):
    model = ecad.new("Test")
    x = model.add_plane("X", toward_x=lean)
    y = model.add_plane("Y", toward_y=lean)
    s, c = sin(radians(lean)), cos(radians(lean))
    assert x.normal == near(s, 0, c)
    assert tuple(x.exact.x_dir) == near(c, 0, -s)
    assert tuple(x.exact.y_dir) == near(0, 1, 0)
    assert y.normal == near(0, s, c)
    assert tuple(y.exact.x_dir) == near(1, 0, 0)
    assert tuple(y.exact.y_dir) == near(0, c, -s)


def test_leaning_from_an_edge_goes_by_the_face_that_is_named():
    model, part, base, shape = block()
    right = base.side(shape.right_line)
    edge = f"{right} & {base.top}"
    top = model.add_plane("Top", edge, face=base.top, toward_y=30, at=(10, 0))
    side = model.add_plane("Side", edge, face=right)

    # With the top on its left, the edge goes from the front to the back.
    assert top.origin == (100, 10, 30)
    assert tuple(top.exact.x_dir) == near(0, 1, 0)
    assert top.normal == near(-0.5, 0, 0.866025)
    # With the side on its left, it comes back the other way.
    assert side.origin == (100, 60, 30)
    assert tuple(side.exact.x_dir) == near(0, -1, 0)
    assert side.normal == (1, 0, 0)
    assert problems(model) == []

    # The upright edge at the second corner is named after that corner.
    upright = model.add_plane("Upright", "block/p2", face="block/l1", toward_y=90)
    assert upright.origin[:2] == (100, 0)
    assert upright.normal == near(-1, 0, 0)
    assert part.edge("block/p2").length == 30


def test_the_edge_of_a_hole_has_the_face_on_its_left_too():
    model, part, base, _ = block()
    hole = part.add_sketch("Hole outline", on=base.top)
    shape = hole.rectangle(20, 20, at=(40, 20))
    cut = part.cut(hole, name="Hole")
    edge = f"{cut.side(shape.right_line)} & {base.top}"
    plane = model.add_plane("Plane", edge, face=base.top)
    assert plane.origin == (60, 40, 30)
    assert tuple(plane.exact.y_dir) == near(1, 0, 0)  # away from the hole


def test_leaning_from_a_line_of_a_sketch():
    model = ecad.new("Test")
    row = model.add_sketch("Row", on="XZ")
    shape = row.rectangle(40, 10, at=(5, 2))
    row.rename_shape(shape.right_line, "pin row")
    plane = model.add_plane("Plane", row.line_name("pin row"), toward_y=90)
    # That line goes up from (45, 0, 2), and the sketch faces -Y. Left of it is -X.
    assert leaning(plane).on == "row/l2"
    assert plane.origin == (45, 0, 2)
    assert tuple(plane.exact.x_dir) == near(0, 0, 1)
    assert plane.normal == near(-1, 0, 0)

    row.set_dimension(shape.width_id, 50)
    assert plane.origin == (55, 0, 2)


def test_a_plane_can_lean_from_another():
    model = ecad.new("Test")
    first = model.add_plane("First", toward_x=20, at=(10, 0))
    second = model.add_plane("Second", first, toward_x=25, at=(10, 0))
    assert leaning(second).on == "first/plane"
    assert second.normal == near(sin(radians(45)), 0, cos(radians(45)))
    assert second.origin == near(10 + 10 * cos(radians(20)), 0, -10 * sin(radians(20)))
    first.lean(toward_x=65)
    assert second.normal == near(1, 0, 0)


def test_a_cut_through_everything_from_a_plane_goes_both_ways():
    model, part, *_ = block()
    plane = part.add_plane("Plane", at=(50, 30), toward_x=0.001)
    middle = part.add_plane("Middle", plane, toward_x=0.0)
    outline = part.add_sketch("Hole outline", on=middle)
    outline.rectangle(10, 10)
    part.cut(outline)
    assert part.volume == pytest.approx(100 * 60 * 30 - 10 * 10 * 30, rel=1e-6)
    assert problems(model) == []


def test_a_plane_follows_the_face_it_is_on():
    model, _, base, _ = block()
    plane = model.add_plane("Plane", base.top, toward_x=5, at=(40, 20))
    assert plane.origin == (40, 20, 30)
    base.data.extent = DistanceExtent(kind="distance", distance=45)
    assert plane.origin == (40, 20, 45)
    assert hypot(*plane.normal) == pytest.approx(1)


def test_a_lost_face_is_flagged_with_what_there_is():
    model, part, base, _ = block()
    plane = model.add_plane("Plane", base.top, toward_x=5)
    sketch = model.add_sketch("Sketch", on=plane)
    sketch.circle(5)
    groove = part.add_sketch("Groove outline", on=base.top)
    groove.rectangle(10, 60, at=(45, 0))
    cut = part.cut(groove, 5, name="Groove")
    assert problems(model) == []

    steps = model.file.documents[0].steps
    steps.append(steps.pop(steps.index(plane.data)))
    steps.append(steps.pop(steps.index(sketch.data)))
    first, second = model.problems
    assert first.where == "documents/test/steps/plane/place/on"
    assert '"block/top" is now 2 faces' in first.message
    assert first.choices[0].name.startswith("block/top[near ")
    assert cut.bottom in [choice.name for choice in first.choices]
    assert str(second) == (
        'Step Sketch (documents/test/steps/sketch): Plane "plane" has a problem. '
        "Fix that first."
    )
    with pytest.raises(ecad.BuildError, match="is now 2 faces"):
        _ = plane.normal

    plane.put_on(first.choices[0].name)
    assert problems(model) == []


def test_a_lost_edge_is_flagged_with_straight_edges():
    model, _, base, shape = block()
    edge = f"{base.side(shape.right_line)} & {base.top}"
    plane = model.add_plane("Plane", edge, face=base.top)
    leaning(plane).on = "block/l2 & block/l4"
    [lost] = model.problems
    assert lost.where.endswith("plane/place/on")
    assert {choice.kind for choice in lost.choices} == {"edge"}
    assert len(lost.choices) == 12

    plane.put_on(edge, face=base.bottom)
    [wrong] = model.problems
    assert wrong.where.endswith("plane/place/face")
    assert [choice.name for choice in wrong.choices] == ["block/l2", "block/top"]


def test_a_round_face_or_edge_holds_no_plane():
    model = ecad.new("Test")
    part = model.add_part("Rod")
    outline = part.add_sketch("Outline")
    circle = outline.circle(10)
    rod = part.extrude(outline, 20)
    side = rod.side(circle.circle_id)
    model.add_plane("A", side)
    model.add_plane("B", f"{side} & {rod.top}", face=rod.top)
    a, b = problems(model)
    assert "isn't flat, so no plane can lean from it" in a
    assert "only lean from a straight edge of a flat face" in b


def test_a_line_that_is_gone_is_flagged():
    model = ecad.new("Test")
    row = model.add_sketch("Row")
    shape = row.rectangle(40, 10)
    plane = model.add_plane("Plane", row.line_name(shape.top_line))
    row.data.shapes.pop(2)
    [problem] = [p for p in model.problems if "/plane/" in p.where]
    assert problem.where == "documents/test/steps/plane/place/on"
    assert 'no straight line "l3". There is: l1, l2, l4.' in problem.message
    assert leaning(plane).on == "row/l3"


def test_what_uses_a_plane_keeps_it():
    model, part, base, _ = block()
    plane = part.add_plane("Plane", base.top)
    sketch = model.add_sketch("Sketch", on=plane)
    with pytest.raises(ValueError, match='still used by step "sketch"'):
        plane.remove()
    with pytest.raises(ValueError, match='still used by step "plane"'):
        base.remove()
    sketch.put_on("XY")
    plane.remove()
    assert list(model.planes) == []


def test_bad_planes_are_refused():
    model, _, base, _ = block()
    add = model.add_plane
    with pytest.raises(ValueError, match="between -90 and 90"):
        add("A", toward_x=90, toward_y=1)
    with pytest.raises(ValueError, match="from -180 to 180"):
        add("A", toward_x=181)
    with pytest.raises(ValueError, match="needs an angle"):
        add("A", toward_x="5 mm")
    with pytest.raises(ValueError, match="which of its two faces"):
        add("A", f"block/l1 & {base.top}")
    assert list(model.planes) == []


@pytest.mark.parametrize(
    ("place", "where", "message"),
    [
        ({"on": "block/p1"}, "place/face", "Say which one"),
        ({"on": "XY", "face": "block/top"}, "place/face", "Leave it out"),
        ({"on": "XY", "toward_x": 100, "toward_y": 1}, "place", "between -90 and 90"),
        ({"on": "XY", "toward_x": "tilt"}, "place/toward_x", 'called "tilt"'),
        ({"on": "XY", "at": ["gap", 0]}, "place/at/item 1", 'called "gap"'),
        ({"on": "block/plane"}, "place/on", "isn't a plane"),
        ({"on": "gone/top"}, "place/on", 'no step "gone"'),
        ({"on": "plane/plane"}, "place/on", "can't use itself"),
    ],
)
def test_a_plane_that_makes_no_sense_is_reported(
    place: dict[str, object], where: str, message: str
):
    model, *_ = block()
    plane = model.add_plane("Plane")
    fields = {**plane.data.model_dump(), "place": {"kind": "lean", **place}}
    text = format.to_text(model.file)
    raw = json.loads(text)
    raw["documents"][0]["steps"][-1] = {k: v for k, v in fields.items() if v}
    _, found = format.parse(json.dumps(raw))
    [problem] = found
    assert problem.where == f"documents/test/steps/plane/{where}"
    assert message in problem.message


def test_a_sketch_has_to_say_plane():
    model = ecad.new("Test")
    model.add_plane("Plane")
    model.add_sketch("Sketch", on="plane/top")
    assert problems(model) == [
        'documents/test/steps/sketch/on: "plane" is a plane, so write "plane/plane".'
    ]


def test_a_formula_that_leans_too_far_is_flagged():
    model = ecad.new("Test")
    model.set_variable("tilt", 5)
    model.add_plane("Plane", toward_x="tilt", toward_y=5)
    model.set_variable("tilt", 95)
    [problem] = model.problems
    assert "between -90 and 90" in problem.message


def test_the_file_leaves_out_what_is_not_there(tmp_path: Path):
    model, _, base, _ = block()
    model.add_plane("Flat", base.top)
    model.add_plane("Pin", base.top, toward_x=5, at=("4 cm", 20), description="A guess")
    text = format.to_text(model.file)
    assert '"place": { "kind": "lean", "on": "block/top" }' in text
    assert (
        '"place": { "kind": "lean", "on": "block/top", "at": ["4 cm", 20], '
        '"toward_x": 5 }'
    ) in text
    path = model.save(tmp_path / "pins.ecad.json")
    again = ecad.open(path)
    assert format.to_text(again.file).endswith(text[2:])
    assert again.planes["Pin"].origin == (40, 20, 30)


def test_changes_to_planes_read_well():
    def said(change: Callable[[ecad.Model], object]) -> list[str]:
        before, after = block()[0], block()[0]
        for model in (before, after):
            model.set_variable("tilt", 5)
            model.add_plane("Pin", "block/top", toward_x="tilt", at=(40, 20))
        change(after)
        return [str(change) for change in ecad.compare(before, after)]

    assert said(lambda m: m.planes["pin"].lean(5, 3)) == [
        'Lean of plane "Pin" changed from "tilt" toward x to 5 degrees toward x and '
        "3 degrees toward y."
    ]
    assert said(lambda m: m.planes["pin"].lean(8)) == [
        'Lean of plane "Pin" toward x changed from "tilt" to 8 degrees.'
    ]
    assert said(lambda m: m.planes["pin"].put_on("XY")) == [
        'Plane "Pin" is now measured from XY at (40, 20) mm instead of block/top at '
        "(40, 20) mm."
    ]
    assert said(lambda m: m.set_variable("tilt", 6)) == [
        "Variable tilt changed from 5 to 6 degrees."
    ]
    assert said(lambda m: m.add_plane("Other", "block/p1", face="block/l1")) == [
        'Added plane "Other", leaning 0 degrees from block/p1 on block/l1.'
    ]


def test_combining_planes():
    def made() -> ecad.Model:
        model = ecad.new("Test")
        row = model.add_sketch("Row")
        row.rectangle(40, 10)
        model.add_plane("Pin", toward_x=5)
        return model

    base, ours, theirs = made(), made(), made()
    ours.planes["pin"].lean(toward_y=3)
    theirs.add_plane("Other", "row/l1", toward_y=2)
    both, conflicts = merge(base.file, ours.file, theirs.file)
    assert not conflicts
    assert both
    assert leaning(ecad.Model(both).planes["pin"]).toward_y == 3
    assert ecad.Model(both).planes["other"].normal == near(0, 0.034899, 0.999391)

    # One takes the line away while the other leans a plane from it.
    ours.sketches["row"].data.shapes.pop(0)
    for rule in ("constraints", "dimensions"):
        rows = getattr(ours.sketches["row"].data, rule)
        rows[:] = [each for each in rows if "l1" not in each.items]
    both, conflicts = merge(base.file, ours.file, theirs.file)
    assert both is None
    [conflict] = conflicts
    assert "Other" in str(conflict)


def test_the_page_hears_where_planes_are():
    model = ecad.new("Test")
    plane = model.add_plane("Plane", at=(1, 2), toward_x=90)
    shape = draw_plane("plane", plane.exact)
    assert shape.plane.at == (1, 2, 0)
    assert shape.plane.y == near(0, 1, 0)
    build = Build("a.ecad.json", "r", b"")
    assert b'"planes"' not in pack(build, [], [])
    assert b'"planes"' in pack(build, [], [], [], [shape])
