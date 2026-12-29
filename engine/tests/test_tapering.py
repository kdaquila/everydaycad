"""Extrudes whose width changes along the way. Each volume is worked out by hand."""

import json
import re
from collections.abc import Callable
from itertools import pairwise
from math import (
    acos,
    asin,
    atan2,
    cos,
    degrees,
    hypot,
    pi,
    radians,
    sin,
    sqrt,
    tan,
)
from pathlib import Path
from typing import Any

import pytest

import everydaycad as ecad
from everydaycad import Width, changes, format
from everydaycad import format_types as ft
from everydaycad.api import Extrude, Part, Sketch
from everydaycad.measure import volume
from everydaycad.merge import SIDES, merge
from everydaycad.rebuild import rebuild


def near(value: float) -> Any:
    return pytest.approx(value, rel=1e-6)


def cone(low: float, high: float, height: float) -> float:
    """The volume of a rod that goes from one radius to another."""
    return pi * height * (low**2 + low * high + high**2) / 3


def block(wide: float, deep: float, height: float, taper: float) -> float:
    """The volume of a block whose four sides lean in."""
    lean = 2 * tan(radians(taper))
    ends = [(wide - lean * at) * (deep - lean * at) for at in (0, height / 2, height)]
    return height * (ends[0] + 4 * ends[1] + ends[2]) / 6


def size(part: Part) -> float:
    built = part._model.rebuild()
    assert [str(problem) for problem in built.problems] == []
    solid = built.parts[part.id]
    assert solid.raw.is_valid and solid.shape.is_valid
    assert all(solid.names.values())  # Every face has a name.
    return volume(solid.shape)


def names(part: Part) -> set[str]:
    return {face.name.partition("/")[2] for face in part.faces}


def problem(model: ecad.Model) -> tuple[str, str]:
    """The field it is at, and what it says."""
    [only] = model.problems
    return only.where.partition("steps/")[2], only.message


def plate(high: float = 20) -> tuple[ecad.Model, Part, Extrude]:
    model = ecad.new("Test")
    part = model.add_part("Plate")
    base = part.add_sketch("Base")
    base.rectangle(60, 40)
    return model, part, part.extrude(base, high, name="Plate")


def spot(part: Part, plate: Extrude, across: Any = 6, name: str = "Spot") -> Sketch:
    sketch = part.add_sketch(name, on=plate.top)
    sketch.circle(across, at=(20, 20))
    return sketch


FULL = 60 * 40 * 20


# Holes


def test_a_counterbore():
    _, part, base = plate()
    hole = part.cut(spot(part, base), widths=[Width(5, diameter=11)], name="Hole")
    assert size(part) == near(FULL - pi * (5.5**2 * 5 + 3**2 * 15))
    ledge = part.face(hole.ledge("w1"))
    assert ledge.area == near(pi * (5.5**2 - 3**2))
    assert part.face(hole.side("o1")).area == near(2 * pi * 3 * 15)
    assert part.face(hole.side("o1", hole.widths[0])).area == near(2 * pi * 5.5 * 5)
    assert hole.ledge("w1") == "hole/ledge(w1)"
    assert hole.side("o1", "w1") == "hole/o1(w1)"


def test_a_countersink():
    _, part, base = plate()
    hole = part.cut(spot(part, base), widths=[Width(diameter=12, taper=45)])
    assert size(part) == near(FULL - cone(6, 3, 3) - pi * 9 * 17)
    # It gets to the hole by itself, so nothing is flat.
    assert "ledge(w1)" not in names(part)
    hole.widths = [Width(2, diameter=12, taper=45)]  # and now it stops before
    assert size(part) == near(FULL - cone(6, 4, 2) - pi * 9 * 18)
    assert "ledge(w2)" in names(part)


def test_a_counterbore_with_a_countersink_under_it():
    _, part, base = plate()
    widths = [Width(4, diameter=14), Width(diameter=10, taper=45)]
    part.cut(spot(part, base), widths=widths)
    assert size(part) == near(FULL - pi * 49 * 4 - cone(5, 3, 2) - pi * 9 * 14)


def test_a_tapered_hole_only_as_deep_as_it_is_told():
    _, part, base = plate()
    hole = part.cut(spot(part, base), 8, taper=10)
    end = 3 - 8 * tan(radians(10))
    assert size(part) == near(FULL - cone(3, end, 8))
    assert part.face(hole.bottom).area == near(pi * end**2)
    hole.taper = -10  # wider as it goes
    assert size(part) == near(FULL - cone(3, 6 - end, 8))
    hole.taper = None
    assert size(part) == near(FULL - pi * 9 * 8)
    assert "taper" not in json.loads(format.to_text(hole._model.file))


# Things that stick out


def test_a_tapered_pin_with_a_collar():
    model, part, base = plate()
    pin = part.extrude(spot(part, base), 20, taper=3, widths=[Width(4, out=2)])
    end = 3 - 16 * tan(radians(3))
    assert size(part) == near(FULL + pi * 25 * 4 + cone(3, end, 16))
    assert part.face(pin.top).center[2] == near(40)
    model.set_variable("lean", 3)
    pin.taper = "lean * 2"
    pin.widths = [Width("lean", out="lean / 2")]
    end = 3 - 17 * tan(radians(6))
    assert size(part) == near(FULL + pi * 4.5**2 * 3 + cone(3, end, 17))


@pytest.mark.parametrize("taper", [5, -5])
def test_a_tapered_block(taper: float):
    model = ecad.new("Test")
    part = model.add_part("Block")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(30, 20)
    made = part.extrude(sketch, 12, taper=taper, name="Block")
    assert size(part) == near(block(30, 20, 12, taper))
    lean = tan(radians(taper))
    assert part.face("block/l1").area == near((30 - 12 * lean) * 12 * sqrt(1 + lean**2))
    assert names(part) == {"l1", "l2", "l3", "l4", "top", "bottom"}
    assert part.edge("block/p1").name == part.edge("block/l1 & block/l4").name
    made.resize(12, back=6)  # leans the same way on both sides of the sketch
    assert size(part) == near(block(30, 20, 12, taper) + block(30, 20, 6, taper))
    assert part.face("block/l1(back)").center[2] < 0 < part.face("block/l1").center[2]
    made.data.reverse = True
    assert size(part) == near(block(30, 20, 12, taper) + block(30, 20, 6, taper))
    assert part.face(made.bottom).center[2] == near(-12)


def test_corners_stay_corners():
    """An outline moves out by the same amount all along, with its corners sharp."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    sketch.path([(0, 0), (30, 0), (0, 40)], closed=True)
    part.extrude(sketch, 10, widths=[Width(4, out=2)])
    # Its lines are 10 from its middle, and then 12.
    assert size(part) == near(600 * 6 + 600 * 1.2**2 * 4)


def test_a_hole_in_the_outline_does_the_opposite():
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(40, 40)
    sketch.circle(20, at=(20, 20))
    part.extrude(sketch, 10, taper=5, widths=[Width(3, out=1)])
    first = (42 * 42 - pi * 81) * 3
    lean = tan(radians(5))
    rest = block(40, 40, 7, 5) - cone(10, 10 + 7 * lean, 7)
    assert size(part) == near(first + rest)


def test_a_slot_with_round_ends():
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    sketch.slot((0, 0), (20, 0), 10)
    part.extrude(sketch, 6, taper=10)
    end = 5 - 6 * tan(radians(10))
    assert size(part) == near(20 * (5 + end) * 6 + cone(5, end, 6))


def test_two_areas_at_once():
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    sketch.circle(10)
    sketch.circle(8, at=(20, 0))
    step = part.extrude(sketch, 6, widths=[Width(2, out=1)])
    assert size(part) == near(pi * (25 * 4 + 36 * 2 + 16 * 4 + 25 * 2))
    step.widths = [Width(2, out=6)]  # and now they meet, and are one
    [far, big, small] = 20, 11, 10
    overlap = (
        -sqrt(
            (-far + big + small)
            * (far + small - big)
            * (far - small + big)
            * (far + small + big)
        )
        / 2
    )
    for one, other in ((big, small), (small, big)):
        overlap += one**2 * acos((far**2 + one**2 - other**2) / (2 * far * one))
    assert size(part) == near(pi * 41 * 4 + (pi * (121 + 100) - overlap) * 2)
    step.widths = [Width(2, diameter=12)]  # for both
    assert size(part) == near(pi * (41 * 4 + 2 * 36 * 2))
    sketch.rectangle(10, 10, at=(40, 40))
    where, what = problem(model)
    assert where.endswith("/diameter") and "circle" in what


# Up to something


def test_up_to_a_face_and_through_all():
    _, part, base = plate()
    hole = part.cut(spot(part, base), taper=2, widths=[Width(5, diameter=11)])
    lean = tan(radians(2))
    expected = FULL - pi * 5.5**2 * 5 - cone(3, 3 - 15 * lean, 15)
    assert size(part) == near(expected)
    hole.resize(up_to=base.bottom)
    assert size(part) == near(expected)
    hole.resize(up_to="next")
    assert size(part) == near(expected)


def test_up_to_a_leaning_face():
    """The sides stop at the face, wherever that is by then."""
    model = ecad.new("Test")
    roof = model.add_part("Roof")
    front = roof.add_sketch("Front", on="XZ")
    drawn = front.path([(-40, 20), (40, 40), (40, 60), (-40, 60)], closed=True)
    above = roof.extrude(front, 50, back=50)
    under = above.side(drawn.shapes[0])
    post = model.add_part("Post")
    foot = post.add_sketch("Foot")
    foot.circle(20)
    made = post.extrude(foot, up_to=under, taper=5)
    # The cone, cut by the plane z = 30 + x / 4. Its slices up to there, added up.
    lean, steps = tan(radians(5)), 400
    total = 0.0
    for row in range(steps):
        x = -10 + 20 * (row + 0.5) / steps
        for column in range(steps):
            y = -10 + 20 * (column + 0.5) / steps
            far = sqrt(x * x + y * y)
            total += max(0, min(30 + x / 4, (10 - far) / lean)) * (20 / steps) ** 2
    assert size(post) == pytest.approx(total, rel=1e-3)
    assert post.face(made.top).area > 0
    made.widths = [Width(45, out=1)]  # deeper than the face is
    assert problem(model)[0].endswith("widths")


def test_through_all_from_the_middle_goes_both_ways():
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Base")
    sketch.rectangle(40, 40, at=(-20, -20))
    part.extrude(sketch, 10, back=10)
    hole = part.add_sketch("Hole")
    hole.circle(10)
    part.cut(hole, taper=5)
    end = 5 - 10 * tan(radians(5))
    assert size(part) == near(40 * 40 * 20 - 2 * cone(5, end, 10))


def test_through_all_only_counts_what_is_in_the_way():
    """The part is tall elsewhere, and by then the hole has closed up."""
    model, part, _ = plate(10)
    corner = part.add_sketch("Corner")
    corner.rectangle(10, 10, at=(50, 30))
    part.extrude(corner, 50, back=40, name="Plate add")
    hole = part.add_sketch("Hole")
    hole.circle(6, at=(20, 20))
    before = size(part)
    part.cut(hole, taper=5, name="Plate cut")
    end = 3 - 10 * tan(radians(5))
    assert size(part) == near(before - cone(3, end, 10))
    top = part.add_sketch("From the top", on="plate/top")
    top.circle(6, at=(40, 20))
    part.cut(top, taper=5, widths=[Width(2, diameter=8)], name="Plate cut")
    end = 3 - 8 * tan(radians(5))
    more = pi * 16 * 2 + cone(3, end, 8)
    assert size(part) == near(before - cone(3, 3 - 10 * tan(radians(5)), 10) - more)
    assert model.problems == []


def test_widths_that_end_right_at_what_stops_them():
    _, part, base = plate()
    hole = part.cut(spot(part, base), 20, widths=[Width(20, diameter=11)])
    by_distance = size(part), names(part)
    hole.resize(up_to=base.bottom)
    assert (near(by_distance[0]), by_distance[1]) == (size(part), names(part))


@pytest.mark.parametrize("is_round", [True, False])
def test_a_face_that_cuts_through_a_width(is_round: bool):
    model = ecad.new("Test")
    roof = model.add_part("Roof")
    front = roof.add_sketch("Front", on="XZ")
    drawn = front.path([(-40, 20), (40, 40), (40, 60), (-40, 60)], closed=True)
    above = roof.extrude(front, 50, back=50, name="Roof")
    post = model.add_part("Post")
    foot = post.add_sketch("Foot")
    if is_round:
        foot.circle(20)
    else:
        foot.rectangle(20, 20, at=(-10, -10))
    under = above.side(drawn.shapes[0])
    made = post.extrude(foot, up_to=under, widths=[Width(29, out=5)], name="Post")
    assert problem(model)[0] == "post/widths"
    made.widths = [Width(26, out=5)]
    assert size(post) > 0


def test_up_to_a_round_face_that_the_far_edge_just_touches():
    model = ecad.new("Test")
    rod = model.add_part("Rod")
    end = rod.add_sketch("End", on="XZ")
    end.circle(100, at=(0, 80))
    side = rod.extrude(end, 60, back=60).side("o1")
    post = model.add_part("Post")
    foot = post.add_sketch("Foot")
    foot.circle(20)
    post.extrude(foot, up_to=side, taper=-30, widths=[Width(3, diameter=30)])
    assert size(post) == pytest.approx(35505.7061, rel=1e-6)


# What can't be done


def outline(*around: tuple[float, float]) -> tuple[ecad.Model, Part, Sketch]:
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    sketch.path([*around], closed=True)
    return model, part, sketch


def test_a_taper_that_closes_up_says_how_far_it_goes():
    model, part, sketch = outline((0, 0), (30, 0), (30, 20), (0, 20))
    part.extrude(sketch, 20, taper=30, name="Part")
    where, what = problem(model)
    assert where == "part/taper"
    assert "17.3 mm" in what  # 10 / tan(30°)


def test_a_width_that_closes_up_says_what_works():
    model, part, sketch = outline((0, 0), (30, 0), (30, 20), (0, 20))
    step = part.extrude(
        sketch, 20, widths=[Width(2, out=1), Width(3, out=-11)], name="Part"
    )
    where, what = problem(model)
    assert where == "part/widths/w2/out"
    assert "about 10 mm" in what or "about 9.9" in what
    step.widths = [Width(12, out=1), Width(9, out=-1)]
    assert problem(model) == (
        "part/widths",
        "The widths go 21 mm deep together, and all of this only 20 mm.",
    )


def test_a_width_that_runs_into_itself():
    # A U whose gap is 4 wide.
    around = ((0, 0), (24, 0), (24, 20), (14, 20), (14, 5), (10, 5), (10, 20), (0, 20))
    model, part, sketch = outline(*around)
    step = part.extrude(sketch, 10, widths=[Width(2, out=3)], name="Part")
    assert problem(model)[0] == "part/widths/w1/out"
    step.widths = [Width(2, out=1.5)]
    assert size(part) > 0


@pytest.mark.parametrize(
    ("width", "field"),
    [
        (Width(diameter=12), "depth"),  # nothing says how deep
        (Width(diameter=12, taper=-45), "taper"),  # leans away from the hole
        (Width(0, diameter=12), "depth"),
        (Width(5, diameter=-1), "diameter"),
        (Width(5, diameter=12, taper=95), "taper"),
        (Width(5, diameter="gone"), "diameter"),
    ],
)
def test_the_problem_is_at_the_field(width: Width, field: str):
    model, part, base = plate()
    hole = part.cut(spot(part, base), name="Hole")
    # As the page does it: into the file, wrong or not.
    hole.data.widths = [
        ft.Width(id="w1", depth=width.depth, diameter=width.diameter, taper=width.taper)
    ]
    assert problem(model)[0] == f"hole/widths/w1/{field}"


def test_out_and_diameter_do_not_go_together():
    _, part, base = plate()
    with pytest.raises(ValueError, match="diameter"):
        part.cut(spot(part, base), widths=[Width(5, out=2, diameter=11)])


def test_closing_up_before_something_stops_it_is_about_the_taper():
    model, _, _ = plate()
    other = model.add_part("Other")
    low = model.add_plane("Low", "XY", offset=-25)
    under = other.add_sketch("Under", on=low)
    under.circle(20, at=(20, 20))
    step = other.extrude(under, up_to="next", taper=30, name="Other")
    assert problem(model)[0] == "other/taper"
    step.resize(up_to="plate/bottom")
    assert problem(model)[0] == "other/taper"


# Names last


def test_a_width_keeps_its_names_when_others_come_and_go():
    model, part, base = plate()
    hole = part.cut(spot(part, base), widths=[Width(5, diameter=11)], name="Hole")
    part.chamfer(["hole/o1(w1) & plate/top"], 0.5, name="Rim")
    lid = model.add_part("Lid")
    on = lid.add_sketch("On ledge", on=hole.ledge("w1"))
    on.circle(8)
    lid.extrude(on, 3, name="Lid")
    first = hole.widths[0]
    hole.widths = [Width(2, diameter=16), first]
    assert [it.id for it in hole.widths] == ["w2", "w1"]
    # The rim is on another width now, so the chamfer says that its edge is gone.
    assert any("rim" in str(it).lower() for it in model.problems)
    assert not any("on-ledge" in str(it) for it in model.problems)
    hole.widths = [first]
    assert model.problems == []
    hole.widths = [Width(5, diameter=11)]  # a new one never takes an old name
    assert hole.widths[0].id != "w1"
    assert {it.where.split("/")[3] for it in model.problems} == {
        "rim",
        "on-ledge",
        "lid",
    }


def test_an_edge_between_two_sides_of_a_width():
    _, part, sketch = outline((0, 0), (30, 0), (30, 20), (0, 20))
    step = part.extrude(sketch, 20, taper=5, widths=[Width(4, out=2)], name="Part")
    corner = [step.side("l1", "w1"), step.side("l2", "w1")]
    blend = part.fillet([" & ".join(corner), "part/p1"], 1, name="Soft")
    before = 34 * 24 * 4 + block(30, 20, 16, 5)
    assert 0 < before - size(part) < 0.3 * 20 * 2
    for edge in ("part/l1(w1) & part/l2(w1)", "part/p1"):
        assert part.face(blend.side(edge)).area > 0
    assert blend.side("part/l2(w1) & part/l1(w1)") == "soft/side(part/p2(w1))"


def test_every_change_is_said_in_words():
    model, part, base = plate()
    hole = part.cut(spot(part, base), name="Hole")
    before = format.parse(format.to_text(model.file))[0]
    hole.widths = [Width(5, diameter=11), Width(diameter=8, taper=45)]
    hole.taper = 2
    text = "\n".join(map(str, changes.compare(before, model.file)))
    assert "taper" in text and "2 degrees" in text
    assert "diameter 11 mm for 5 mm" in text
    assert "diameter 8 mm with a taper of 45 degrees" in text


def test_saved_opened_and_exported(tmp_path: Path):
    model, part, base = plate()
    part.cut(spot(part, base), taper=1, widths=[Width(5, diameter=11)])
    whole = size(part)
    path = tmp_path / "plate.ecad.json"
    model.save(path)
    again = ecad.open(path)
    assert size(again.parts["plate"]) == near(whole)
    assert rebuild(again.file).problems == []
    data = json.loads(path.read_text(encoding="utf-8"))
    [cut] = [it for it in data["documents"][0]["steps"] if "widths" in it]
    assert cut["widths"] == [{"id": "w1", "depth": 5, "diameter": 11}]


def test_a_new_width_gets_an_id_of_its_own_in_the_document():
    _, part, base = plate()
    part.cut(spot(part, base), widths=[Width(5, diameter=11)])
    more = part.add_sketch("More", on=base.top)
    more.circle(6, at=(45, 20))
    step = part.cut(more, widths=[Width(5, diameter=11)])
    assert [it.id for it in step.widths] == ["w2"]


def test_a_formula_that_does_not_work_out_is_refused_right_away():
    _, part, base = plate()
    with pytest.raises(ValueError, match="gone"):
        part.cut(spot(part, base), widths=[Width(5, out="gone")])


@pytest.mark.parametrize("face", ["ledge(w1)", "tip(o1(w1))"])
def test_merging_what_builds_on_a_width_that_is_gone(face: str):
    model, part, base = plate()
    part.cut(spot(part, base), widths=[Width(5, diameter=11)], name="Hole")
    text = format.to_text(model.file)
    old, ours, theirs = (format.parse(text)[0] for _ in range(3))
    hole = next(it for it in ours.documents[0].steps if it.id == "hole")
    assert isinstance(hole, ft.Extrude)
    hole.widths = None
    on = part.add_sketch("On ledge", on="hole/ledge(w1)")
    on.circle(8, at=(20, 20))
    theirs = format.parse(
        format.to_text(model.file).replace("hole/ledge(w1)", f"hole/{face}")
    )[0]
    for one, other in ((ours, theirs), (theirs, ours)):
        merged, conflicts = merge(old, one, other)
        assert merged is None and len(conflicts) == 1
        key = conflicts[0].key
        for side in SIDES:
            merged, left = merge(old, one, other, {key: side})
            assert merged and not left
            has = {it.id for it in merged.documents[0].steps}
            [step] = [it for it in merged.documents[0].steps if it.id == "hole"]
            assert isinstance(step, ft.Extrude)
            assert ("on-ledge" in has) == bool(step.widths)


def test_names_on_a_width_sort_like_the_others():
    text = "soft/side(hole/o9+hole/ledge(w1))"
    assert format.in_order(text, ["hole"]) == "soft/side(hole/ledge(w1)+hole/o9)"


# Curves without a handle in a corner


def arch(sketch: Sketch, handle: float = 0) -> None:
    """Straight sides that go on into two curves, as the pen draws it. 40 wide, with
    sides of 20, and its top at 40. The curves start toward the end of the other
    handle, 8 in and 20 up."""
    way = handle * 8 / hypot(8, 20), handle * 20 / hypot(8, 20)
    right: Any = (40, 20)
    left: Any = (0, 20)
    if handle:
        right = ecad.PathPoint(40, 20, ahead=(-way[0], way[1]), type="free")
        left = ecad.PathPoint(0, 20, behind=way, type="free")
    top = ecad.PathPoint(20, 40, ahead=(-12, 0))
    sketch.path([(0, 0), (40, 0), right, top, left], closed=True)


ARCH = 1344  # its area
CURVE = 29.728137269  # how long one of its curves is, added up from 200,000 pieces
TURN = atan2(8, 20)  # at the corner where a curve starts


def wider_arch(high: float, taper: float) -> float:
    """What moves out adds its length, the corners, and what the curves turn."""
    lean = tan(radians(taper))
    corners = 2 * tan(pi / 4) + 2 * tan(TURN / 2) + (pi / 2 - TURN)
    around = 80 + 2 * CURVE
    return ARCH * high + around * lean * high**2 / 2 + corners * lean**2 * high**3 / 3


def new_arch(high: float, handle: float = 0) -> tuple[ecad.Model, Part, Extrude]:
    model = ecad.new("Test")
    part = model.add_part("Arch")
    sketch = part.add_sketch("Outline")
    arch(sketch, handle)
    return model, part, part.extrude(sketch, high, name="Arch")


def test_an_arch_whose_curves_start_in_a_corner():
    model, part, step = new_arch(100)
    before = names(part)
    corner = part.edge("arch/l2 & arch/s1").name
    assert size(part) == near(ARCH * 100)
    step.taper = -5
    assert size(part) == near(wider_arch(100, 5))
    # The curves keep their names, and go on with a flat bit up to the corner.
    assert names(part) == before | {"tip(s1)", "tip(s2)"}
    assert part.edge("arch/s1 & arch/tip(s1)").name
    # The corner itself keeps its name too.
    assert part.edge(corner).name == corner
    step.taper = 5
    # The arch is what all its tangents have in common. This was added up from those,
    # each moved in.
    assert size(part) == near(82520.5867)
    assert names(part) == before
    assert part.edge("arch/l2 & arch/s1").name == corner
    step.taper = 7
    where, what = problem(model)
    assert where == "arch/taper"
    # Its top has a radius of 1.5 * 12² / 20, and then nothing is round there.
    assert "87.8 mm" in what and 10.8 / tan(radians(7)) == pytest.approx(
        87.96, abs=0.01
    )


def test_an_arch_with_widths_that_goes_both_ways():
    _, part, step = new_arch(10)
    step.resize(10, back=6)
    step.taper = -10
    assert size(part) == near(wider_arch(10, 10) + wider_arch(6, 10))
    assert {"s1(back)", "tip(s1(back))"} <= names(part)
    step.taper = None
    step.resize(10)
    step.widths = [Width(4, out=2)]
    moved = ARCH + 2 * (80 + 2 * CURVE)
    moved += 4 * (2 + 2 * tan(TURN / 2) + pi / 2 - TURN)
    assert size(part) == near(ARCH * 6 + moved * 4)


def test_an_arch_as_a_hole():
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(80, 80, at=(-20, -20))
    arch(sketch)
    part.extrude(sketch, 20, taper=5)  # The hole gets wider.
    assert size(part) == near(block(80, 80, 20, 5) - wider_arch(20, 5))


def test_an_arch_cut_right_through_a_part():
    """The cut goes on past the part, so its sides are cut off somewhere in between."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Base")
    sketch.rectangle(100, 100, at=(-30, -30))
    base = part.extrude(sketch, 20)
    outline = part.add_sketch("Arch", on=base.top)
    arch(outline)
    part.cut(outline, taper=-1)
    assert size(part) == near(100 * 100 * 20 - wider_arch(20, 1))


def test_a_fillet_on_the_flat_bit_of_a_curve_stays_when_it_is_saved(tmp_path: Path):
    model, part, step = new_arch(20)
    step.taper = -10
    part.chamfer("arch/tip(s1) & arch/top", 0.5, name="Arch chamfer")
    assert not model.problems
    model.save(tmp_path / "arch.ecad.json")
    again = ecad.open(tmp_path / "arch.ecad.json")
    assert not again.problems


def test_a_corner_with_a_tight_curve_goes_as_wide_as_the_rest():
    _, part, step = new_arch(100, handle=0.05)
    step.taper = -5
    assert size(part) == pytest.approx(wider_arch(100, 5), rel=1e-3)


def test_a_curve_that_bends_out_right_at_a_corner():
    """When this gets wider, the corner opens, but the curve folds over right beside it.
    What folds is cut off, where the flat bit up to the corner crosses the rest."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    end = ecad.PathPoint(40, 40, behind=(-10, -20), type="free")
    sketch.path([(0, 0), (40, 0), end, (0, 40)], closed=True)
    step = part.extrude(sketch, 10, taper=5)
    # Added up from the area that is far enough from all of the outline.
    assert size(part) == pytest.approx(14106.4013, rel=1e-6)
    step.taper = -5
    assert size(part) == pytest.approx(15517.8334, rel=1e-5)
    assert "s1" in names(part)


def test_a_curve_that_bends_out_from_a_tiny_handle():
    """That is no straight line and no corner, so it can't go on past where it folds."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    start = ecad.PathPoint(40, 0, ahead=(-0.004472, 0.008944), type="free")
    end = ecad.PathPoint(40, 40, behind=(-10, -20), type="free")
    sketch.path([(0, 0), start, end, (0, 40)], closed=True)
    step = part.extrude(sketch, 10, taper=-5)
    assert "nothing is left of s1 after about 2." in problem(model)[1]
    step.resize(2)
    assert size(part) > 0


def test_a_handle_that_ends_at_the_other_end_of_its_curve():
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    bare = ecad.PathPoint(40, 0, type="free")
    top = ecad.PathPoint(40, 30, type="free", behind=(5e-7, -30))
    sketch.path([(0, 0), bare, top, (0, 30)], closed=True)
    part.extrude(sketch, 10, taper=5)
    assert "Make it shorter" in problem(model)[1]


def test_an_arc_beside_a_curve_without_a_handle():
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    sketch.arc((40, 0), (40, 20), 12)
    top = ecad.PathPoint(20, 40, ahead=(-12, 0))
    sketch.path([(40, 20), top, (0, 20), (0, 0), (40, 0)])
    step = part.extrude(sketch, 10, taper=-5)
    # Both added up from an outline of thousands of short lines, each moved.
    assert size(part) == pytest.approx(14829.780, rel=1e-5)
    step.taper = 5
    assert size(part) == pytest.approx(13577.826, rel=1e-5)
    step.resize(10, back=5)  # Then the arc as drawn has another kind of face each way.
    assert size(part) > 0


def bitten(sketch: Sketch) -> None:
    """A block of 40 by 20 with an arc that bends in for its right side."""
    sketch.arc((40, 20), (40, 0), 14)
    sketch.path([(40, 20), (0, 20), (0, 0), (40, 0)])


def new_bitten(high: float = 10) -> tuple[Part, Extrude]:
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    bitten(sketch)
    return part, part.extrude(sketch, high, name="Plate")


def test_a_bit_wider_never_makes_a_corner_jump():
    """At 1.92 mm, an arc couldn't go on along its circle, and then it went straight."""
    part, step = new_bitten()
    half = asin(10 / 14)
    area = 40 * 20 - 14**2 * (half - sin(half) * cos(half))
    around = 40 + 40 + 20 + 14 * 2 * half
    # Straight on at each corner, which turns by a right angle or by that and `half`.
    corners = 2 * tan(pi / 4) + 2 * tan((pi / 2 + half) / 2) - half
    for out in (0.01, 1.9, 1.95, 3):
        step.widths = [Width(4, out=out)]
        moved = area + around * out + corners * out**2
        assert size(part) == near(area * 6 + moved * 4)
        tips = [it for it in names(part) if re.match(r"tip\(a1\(w\d\)\)", it)]
        assert len(tips) == 2


def test_a_straight_bit_that_is_too_short_to_see_is_left_out():
    """The curve starts 0.3 degrees off the side below it."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    start = ecad.PathPoint(40, 20, ahead=(-8 * sin(radians(0.3)), 8), type="free")
    top = ecad.PathPoint(20, 40, ahead=(-10, 0))
    end = ecad.PathPoint(0, 20, behind=(0, 8), type="free")
    sketch.path([(0, 0), (40, 0), start, top, end], closed=True)
    step = part.extrude(sketch, 10, name="Plate")
    drawn, before = size(part), names(part)
    sizes: list[float] = []
    for out in (0.002, 0.004, 0.006):
        step.taper = -degrees(atan2(out, 10))
        sizes.append(size(part))
        assert names(part) - before == ({"tip(s1)"} if out > 0.0038 else set())
    grown = [b - a for a, b in pairwise([drawn, *sizes])]
    assert grown == pytest.approx([grown[0]] * 3, rel=1e-3)


def test_a_straight_bit_that_just_got_long_enough_beside_an_arc():
    """The arc starts 0.01 degrees off the side below it."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    sketch.arc((40, 20), (0, 20), 20 / cos(radians(0.01)))
    sketch.path([(0, 20), (0, 0), (40, 0), (40, 20)])
    step = part.extrude(sketch, 10, name="Plate")
    for out in (0.047, 0.063, 0.12):
        step.taper = -degrees(atan2(out, 10))
        assert size(part) > 0


@pytest.mark.parametrize(("draw", "out"), [(arch, 1), (bitten, 1), (bitten, -1)])
def test_one_width_that_goes_from_wider_to_narrower(
    draw: Callable[[Sketch], None], out: int
):
    """The corners open on one side of the outline as drawn, and close on the other."""

    def made(*widths: Width) -> Part:
        model = ecad.new("Test")
        part = model.add_part("Part")
        sketch = part.add_sketch("Outline")
        draw(sketch)
        part.extrude(sketch, 20, name="Plate", widths=widths)
        return part

    half = 1 / tan(radians(20))  # as deep as it takes to move by 1 mm
    taper = 20 * out
    one = made(Width(2 * half, out=out, taper=taper))
    two = made(Width(half, out=out, taper=taper), Width(half, taper=taper))
    assert size(one) == near(size(two))
    # Each side is one face all the way, and not one for each half.
    sides = [name for name in names(two) if re.fullmatch(r"[a-z]+\d+\(w2\)", name)]
    assert len(one.faces) == len(two.faces) - len(sides)
    # A corner has one edge of its name, where both sides of the sketch meet.
    corners = [str(edge.name) for edge in one.edges]
    corners = [name for name in corners if re.match(r"plate/p\d+\(w1\)", name)]
    assert corners and not any("[near" in it for it in corners)


def test_a_width_that_is_not_there_is_not_found():
    _, part, base = plate()
    hole = part.cut(spot(part, base), widths=[Width(5, diameter=11)])
    with pytest.raises(ecad.NotFound, match="There is: w1"):
        hole.ledge("w9")
    with pytest.raises(ValueError, match="no name yet"):
        hole.ledge(Width(5, diameter=11))
    hole.widths = None
    assert hole.widths == ()
