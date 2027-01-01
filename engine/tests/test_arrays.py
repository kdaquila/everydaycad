"""Arrays: every copy is in its place, keeps its name, and follows the original."""

from collections.abc import Sequence
from math import cos, pi, sin

import pytest

import everydaycad as ecad
from everydaycad import format_types as ft
from everydaycad.api import Array, Extrude, Model, Part
from everydaycad.changes import compare
from everydaycad.format import check, kind_of, parse, to_text
from everydaycad.measure import volume
from everydaycad.rebuild import rebuild
from everydaycad.repeating import closure, renamed, spread
from everydaycad.shapes import NameLost, find, find_shapes

WIDE, DEEP, HIGH = 100, 60, 10
PLATE = WIDE * DEEP * HIGH
HOLE = pi * 3**2 * HIGH
PEG = pi * 3**2 * 5
type Spot = tuple[float, float]


def plate() -> tuple[Model, Part, Extrude]:
    model = ecad.new("Test")
    part = model.add_part("Plate")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(WIDE, DEEP, at=(-WIDE / 2, -DEEP / 2))
    return model, part, part.extrude(sketch, HIGH, name="Base")


def with_hole(at: Spot = (-40, -20)) -> tuple[Model, Part, Extrude]:
    model, part, _ = plate()
    sketch = part.add_sketch("Spot")
    sketch.circle(6, at=at)
    return model, part, part.cut(sketch, name="Hole")


def with_peg(at: Spot = (-40, -20)) -> tuple[Model, Part, Extrude]:
    model, part, base = plate()
    sketch = part.add_sketch("Spot", on=base.top)
    sketch.circle(6, at=at)
    return model, part, part.extrude(sketch, 5, name="Peg")


def size_of(model: Model, part: str = "plate") -> float:
    built = model.rebuild()
    assert [str(problem) for problem in model.problems] == []
    assert built.parts[part].shape.is_valid
    return volume(built.parts[part].shape)


def problem(model: Model) -> tuple[str, str]:
    [found] = model.problems
    return found.where.rpartition("steps/")[2], found.message


def spots(model: Model, array: str, start: Sequence[float]) -> dict[str, Spot]:
    """Where each copy puts a point of the original."""
    copies = model.rebuild().arrays[array].copies
    places = {it.id: it.placing.point((*start, 0)) for it in copies}
    return {id: (round(x, 6), round(y, 6)) for id, (x, y, _) in places.items()}


# Where the copies go


def test_a_line_by_an_axis_an_edge_or_three_distances():
    model, part, hole = with_hole()
    row = part.array_line(hole, "X", 20, count=5, name="Row")
    assert size_of(model) == pytest.approx(PLATE - 5 * HOLE)
    assert spots(model, "row", (0, 0))["5"] == (80, 0)
    row.remove()
    part.array_line(hole, "base/l2 & base/top", 10, count=3, name="Row")
    assert spots(model, "row", (0, 0)) == {"2": (0, 10), "3": (0, 20)}
    model.arrays["row"].remove()
    part.array_line(hole, by=(80, 40, 0), count=3, to_last=True, name="Row")
    assert spots(model, "row", (0, 0)) == {"2": (40, 20), "3": (80, 40)}


def test_a_line_both_ways_has_the_original_in_the_middle():
    model, part, hole = with_hole((0, 0))
    row = part.array_line(hole, "X", 15, count=3, both_ways=True, name="Row")
    three = spots(model, "row", (0, 0))
    assert three == {"2": (15, 0), "3": (-15, 0)}
    row.count = 5
    assert size_of(model) == pytest.approx(PLATE - 5 * HOLE)
    assert spots(model, "row", (0, 0)) == {**three, "4": (30, 0), "5": (-30, 0)}
    row.reverse = True  # It makes no difference.
    assert spots(model, "row", (0, 0))["4"] == (30, 0)
    row.to_last = True
    row.distance = 80
    assert spots(model, "row", (0, 0))["5"] == (-40, 0)
    row.by = (40, 20, 0)
    assert spots(model, "row", (0, 0)) == {
        "2": (10, 5),
        "3": (-10, -5),
        "4": (20, 10),
        "5": (-20, -10),
    }
    row.count = 1
    assert row.copies == []


def test_an_arc_both_ways():
    model, part, hole = with_hole((20, 0))
    arc = part.array_circle(hole, "Z", count=3, angle=90, both_ways=True, name="Arc")
    side = 20 * cos(pi / 4)
    found = spots(model, "arc", (20, 0))
    assert found["2"] == pytest.approx((side, side))
    assert found["3"] == pytest.approx((side, -side))
    # 45 degrees is 15.7 mm there, so 2 fit on each side at 7 mm.
    arc.distance = 7
    assert arc.copies == [2, 3, 4, 5]
    assert spots(model, "arc", (20, 0))["5"] == pytest.approx(
        (20 * cos(0.7), -20 * sin(0.7))
    )
    arc.distance = 16
    assert "only 15.71 mm each way" in problem(model)[1]
    with pytest.raises(ValueError, match="both ways needs an angle"):
        arc.angle = None


@pytest.mark.parametrize("count", [4, "holes * 2"])
def test_both_ways_needs_an_odd_count(count: ecad.api.Size):
    model, part, hole = with_hole((0, 0))
    model.set_variable("holes", 2)
    row = part.array_line(hole, "X", 10, count=count, both_ways=True, name="Row")
    odd = "Both ways needs an odd count, such as 3 or 5."
    assert problem(model) == ("row/shape/count", odd)
    row.remove()
    part.array_circle(hole, "Y", count=count, angle=90, both_ways=True, name="Arc")
    assert problem(model) == ("arc/shape/count", odd)


def test_a_grid_both_ways_with_fillets_on_an_original_and_on_a_copy():
    model, part, peg = with_peg((0, 0))
    row = part.array_line(peg, "X", 20, count=3, both_ways=True, name="Row")
    grid = part.array_line(row, "Y", 20, count=3, both_ways=True, skip=[3], name="Grid")
    assert size_of(model) == pytest.approx(PLATE + 6 * PEG)
    assert spots(model, "grid", (0, 0)) == {"2": (0, 20), "3": (0, -20)}
    top = "peg/o1 & peg/top"
    part.fillet(top, 0.5, name="All")
    grid.bring_back(3)
    size_of(model)
    assert len([it for it in part.faces if it.name.startswith("all/")]) == 9


def test_a_fillet_on_a_copy_stays_there_when_the_count_grows():
    model, part, peg = with_peg((0, 0))
    row = part.array_line(peg, "X", 15, count=3, both_ways=True, name="Row")
    part.fillet(f"{row.called(peg.top, 3)} & {row.called('peg/o1', 3)}", 1, name="One")
    before = size_of(model)
    row.count = 5
    assert size_of(model) == pytest.approx(before + 2 * PEG)
    [face] = [it for it in part.faces if it.name.startswith("one/")]
    assert face.center[0] == pytest.approx(-15)


def test_a_full_circle_and_an_arc():
    model, part, hole = with_hole((20, 0))
    ring = part.array_circle(hole, "Z", count=6, name="Ring")
    assert size_of(model) == pytest.approx(PLATE - 6 * HOLE)
    assert spots(model, "ring", (20, 0))["4"] == (-20, 0)
    # 90 degrees is 31.4 mm there, so 3 more fit at 10 mm.
    ring.distance = 10
    ring.angle = 90
    assert ring.copies == [2, 3, 4]
    step = 10 / 20
    assert spots(model, "ring", (20, 0))["2"] == pytest.approx(
        (20 * cos(step), 20 * sin(step))
    )
    ring.angle = None  # As many as fit, with the same between all of them.
    assert len(ring.copies) + 1 == int(2 * pi * 20 / 10)


@pytest.mark.parametrize("align", [True, False])
def test_a_curve_starts_where_the_original_is(align: bool):
    model, part, peg = with_peg((-20, -20))
    way = part.add_sketch("Way")
    way.path([(-40, -20), (0, -20), (0, 20)])
    part.array_curve(peg, way, count=4, align=align, name="Row")
    size_of(model)
    # 20 mm are left of the first line, and all 40 of the second.
    assert spots(model, "row", (-20, -20)) == {
        "2": (0, -20),
        "3": (0, 0),
        "4": (0, 20),
    }
    turned = model.rebuild().arrays["row"].copies[-1].placing.turned
    if align:
        assert turned
        assert turned[0] == pytest.approx(90)
        assert turned[1] == pytest.approx((0, 0, 1))
    else:
        assert turned is None


def test_a_line_of_the_curve_that_is_split_and_joined_again():
    model, part, peg = with_peg((-20, -20))
    way = part.add_sketch("Way")
    way.path([(-40, -20), (0, -20), (0, 20)])
    row = part.array_curve(peg, way, count=4, name="Row")
    before = size_of(model)
    done = way.split("l2", at=(0, 5))
    assert not done.broken
    assert not done.reshaped
    shape = row.data.shape
    assert shape.kind == "curve"
    path = shape.path
    assert [item.on for item in path] == ["way/l1", "way/l2", "way/l3"]
    assert len({item.id for item in path}) == 3
    assert size_of(model) == pytest.approx(before)
    assert done.point
    assert not way.close_gap(done.point).reshaped
    assert [item.on for item in shape.path] == ["way/l1", "way/l2"]


def test_a_closed_curve_is_gone_around_once():
    model, part, peg = with_peg((20, 0))
    way = part.add_sketch("Way")
    way.circle(40)
    part.array_curve(peg, way, distance=30, name="Row")
    assert size_of(model) == pytest.approx(PLATE + 4 * PEG)
    assert spots(model, "row", (20, 0))["3"] == (-20, 0)


def test_a_stair_that_turns():
    model, part, peg = with_peg((20, 0))
    stair = part.array_transform(
        peg, count=4, by=(0, 0, -1), around="Z", angle=30, name="Stair"
    )
    size_of(model)
    last = model.rebuild().arrays["stair"].copies[-1].placing
    assert last.point((20, 0, 0)) == pytest.approx((0, 20, -3))
    with pytest.raises(ValueError, match="both axis and angle"):
        stair.angle = None


def test_points_of_a_sketch():
    model, part, peg = with_peg((0, 0))
    dots = part.add_sketch("Dots")
    for at in ((0, 0), (20, 0), (0, 20), (-30, 10)):
        dots.point(at)
    dots.path([(-40, -20), (-30, -20)])  # Its ends don't count.
    row = part.array_points(peg, dots, "p1", skip=["p3"], name="Row")
    assert row.copies == ["p2", "p4"]
    assert size_of(model) == pytest.approx(PLATE + 3 * PEG)
    assert row.called("peg/top", "p4") == "row/p4(peg/top)"
    assert part.face("row/p4(peg/top)").center[:2] == pytest.approx((-30, 10))


def test_arrays_of_arrays_make_a_grid():
    model, part, peg = with_peg()
    row = part.array_line(peg, "X", 20, count=5, name="Row")
    grid = part.array_line(row, "Y", 20, count=3, name="Grid")
    assert size_of(model) == pytest.approx(PLATE + 15 * PEG)
    corner = part.face("grid/3(row/5(peg/top))")
    assert corner.center == pytest.approx((40, 20, 15))
    row.skip(5)
    assert size_of(model) == pytest.approx(PLATE + 12 * PEG)
    grid.skip(2)
    assert size_of(model) == pytest.approx(PLATE + 8 * PEG)


# How deep they go


def test_a_cut_goes_through_the_part_wherever_it_is():
    model, part, base = plate()
    step = part.add_sketch("Step", on=base.top)
    step.rectangle(40, DEEP, at=(10, -DEEP / 2))
    part.extrude(step, 20, name="Block")
    hole = part.add_sketch("Spot")
    hole.circle(6, at=(-20, 0))
    cut = part.cut(hole, name="Hole")
    before = PLATE + 40 * DEEP * 20
    part.array_line(cut, "X", 50, count=2)
    assert size_of(model) == pytest.approx(before - HOLE - 3 * HOLE)


def test_a_face_that_it_goes_up_to_comes_along_if_that_is_repeated():
    model, part, base = plate()
    low = part.add_sketch("Low", on=base.top)
    low.rectangle(8, 8, at=(-44, -24))
    block = part.extrude(low, 5, name="Block")
    hole = part.add_sketch("Spot")
    hole.circle(6, at=(-40, -20))
    cut = part.cut(hole, up_to=block.top, name="Hole")
    lift = part.array_transform([block, cut], count=2, by=(20, 0, 0))
    assert size_of(model) == pytest.approx(PLATE + 2 * (64 * 5 - HOLE * 1.5))
    lift.by = (20, 0, -1)
    size_of(model)


def test_copies_of_a_cut_can_miss_the_part_but_not_all_of_them():
    model, part, hole = with_hole((40, 0))
    row = part.array_line(hole, "X", 200, count=2, name="Row")
    assert problem(model) == ("row", 'None of the copies of "Hole" meet the part.')
    row.distance = -5
    assert problem(model)[0] == "row/shape/distance"
    row.distance = 200
    row.remove()
    part.array_line(hole, "X", 20, count=6, reverse=True)
    assert size_of(model) == pytest.approx(PLATE - 5 * HOLE)


def test_an_added_copy_that_touches_nothing_is_named_and_can_be_skipped():
    model, part, peg = with_peg()
    row = part.array_line(peg, "X", 30, count=5, name="Row")
    where, message = problem(model)
    assert where == "row"
    assert message.startswith("Copy 5 doesn't touch the part. Skip it")
    row.skip(5)
    assert size_of(model) == pytest.approx(PLATE + 4 * PEG)


# The original leads


def test_a_fillet_goes_on_every_copy_from_before_and_from_after():
    sizes: list[float] = []
    for is_first in (True, False):
        model, part, peg = with_peg()
        if is_first:
            part.fillet("peg/o1 & peg/top", 1, name="Soft")
        row = part.array_line(peg, "X", 20, count=5, name="Row")
        if not is_first:
            part.fillet("peg/o1 & peg/top", 1, name="Soft")
        one = (size_of(model) - PLATE) / 5
        assert one < PEG - 1
        names = {it.name for it in find_shapes(model.rebuild().parts["plate"]).faces}
        assert "soft/side(row/3(peg/o1)+row/3(peg/top))" in names
        # And through a grid, with those on the copies of the row.
        part.array_line(row, "Y", 20, count=3, name="Grid")
        assert size_of(model) == pytest.approx(PLATE + 15 * one)
        sizes.append(size_of(model))
    assert sizes[0] == pytest.approx(sizes[1])


def test_a_chamfer_on_a_copy_is_only_there():
    model, part, hole = with_hole()
    row = part.array_line(hole, "X", 20, count=3, name="Row")
    before = size_of(model)
    edge = row.called("hole/o1 & base/top", 2)
    assert edge == "row/2(hole/o1) & base/top"
    part.chamfer(edge, 1)
    one = before - size_of(model)
    part.chamfer("hole/o1 & base/bottom", 1)
    assert before - size_of(model) == pytest.approx(4 * one)


def test_an_edge_with_a_size_of_its_own_on_a_copy_keeps_it():
    model, part, peg = with_peg()
    part.array_line(peg, "X", 20, count=2, name="Row")
    soft = part.fillet("peg/o1 & peg/top", 1, name="Soft")
    soft.add_edges("row/2(peg/o1) & row/2(peg/top)", 2)
    size_of(model)
    faces = model.rebuild().parts["plate"].names
    small, large = (
        next(it.area for it, own in faces.items() if name in own)
        for name in (
            "soft/side(peg/o1+peg/top)",
            "soft/side(row/2(peg/o1)+row/2(peg/top))",
        )
    )
    assert large > small * 1.5


def test_a_copy_that_has_no_such_edge_goes_without():
    model, part, hole = with_hole((-40, 0))
    part.array_line(hole, "X", 20, count=5, name="Row")
    slot = part.add_sketch("Slot")
    slot.rectangle(12, 12, at=(-6, -6))
    part.cut(slot, name="Slot cut")  # There is nothing left of number 3.
    before = size_of(model)
    part.chamfer("hole/o1 & base/top", 1)
    ring = pi * (4**2 + 4 * 3 + 3**2) / 3 - pi * 3**2
    assert before - size_of(model) == pytest.approx(4 * ring)


# Names


def test_names_stay_with_their_copy_when_others_come_and_go():
    model, part, hole = with_hole()
    row = part.array_line(hole, "X", 15, count=4, name="Row")

    def at(copy: int) -> float:
        solid = model.rebuild().parts["plate"]
        name = f"row/{copy}(hole/o1) & base/top"
        edges = find_shapes(solid).edges
        return edges[find("edge", name, edges)].shape.arc_center.X

    assert at(3) == pytest.approx(-10)
    row.count = 6
    assert at(3) == pytest.approx(-10)
    row.skip(2)
    assert at(3) == pytest.approx(-10)
    row.distance = 20
    assert at(3) == pytest.approx(0)
    row.count = 2
    row.bring_back()
    with pytest.raises(NameLost):
        at(3)


def test_what_is_on_a_copy_that_is_gone_says_so():
    model, part, hole = with_hole()
    row = part.array_line(hole, "X", 15, count=4, name="Row")
    part.chamfer("row/4(hole/o1) & base/top", 1, name="Bevel")
    size_of(model)
    row.count = 3
    where, message = problem(model)
    assert where == "bevel/groups/item 1/edges/item 1"
    assert 'no edge "row/4(hole/o1) & base/top"' in message
    row.count = 4
    size_of(model)


def test_what_a_name_on_a_copy_is_made_of():
    inside = {"peg", "row"}

    def on(name: str) -> str | None:
        return renamed(name, inside, "grid", "3")

    assert on("base/top") is None
    assert on("peg/l1 & base/top") == "grid/3(peg/l1) & base/top"
    assert on("row/2(peg/l1) & peg/top") == "grid/3(row/2(peg/l1)) & grid/3(peg/top)"
    assert (
        on("soft/side(peg/l1+peg/top) & peg/l2[near peg/p1, base/l1]")
        == "soft/side(grid/3(peg/l1)+grid/3(peg/top)) & grid/3(peg/l2)"
        "[near grid/3(peg/p1), base/l1]"
    )
    # On a copy of another array, which this one doesn't repeat.
    assert on("other/2(peg/top)") is None
    assert spread(["peg/p1"], [("row", {"peg"}, ["2"]), ("grid", inside, ["2"])]) == {
        "peg/p1": "peg/p1",
        "row/2(peg/p1)": "peg/p1",
        "grid/2(peg/p1)": "peg/p1",
        "grid/2(row/2(peg/p1))": "peg/p1",
    }


def test_what_the_names_are_names_of():
    model, part, peg = with_peg()
    part.array_line(peg, "X", 20, count=3, name="Row")
    document = model.file.documents[0]
    assert kind_of(document, "row/2(peg/top)") == "face"
    assert kind_of(document, "row/2(peg/l9)") is None
    steps = {step.id: step for step in document.steps}
    array = steps["row"]
    assert isinstance(array, ft.Array)
    assert closure(steps, array) == {"peg"}


# What can't be repeated


def test_what_cant_be_repeated_says_why():
    model, part, peg = with_peg()
    soft = part.fillet("peg/o1 & peg/top", 1, name="Soft")
    row = part.array_line(peg, "X", 20, count=2, name="Row")
    for what, why in (
        (soft, "One on the original goes on every copy by itself"),
        ("base", "makes the part itself"),
        ([peg, row], '"row" brings "peg" along already'),
    ):
        with pytest.raises(ValueError, match=why):
            part.array_line(what, "Y", 20, count=2)
    with pytest.raises(ValueError, match="either count or distance"):
        part.array_circle(peg, "Z")
    with pytest.raises(ValueError, match="either axis and distance or by"):
        part.array_line(peg, count=2)
    assert [*model.arrays] == ["row"]


@pytest.mark.parametrize(
    ("count", "why"),
    [
        (2.5, "a whole number, and this is 2.5"),
        (0, "1 or more"),
        (5000, "5,000, and an array can have up to 1,000"),
    ],
)
def test_counts_that_make_no_sense(count: float, why: str):
    model, part, hole = with_hole()
    part.array_line(hole, "X", 1, count=count, name="Row")
    where, message = problem(model)
    assert where == "row/shape/count"
    assert why in message


def test_deleting_one_of_several_leaves_the_array():
    model, part, hole = with_hole()
    sketch = part.add_sketch("Other")
    sketch.circle(4, at=(-40, 0))
    other = part.cut(sketch, name="Other hole")
    row = part.array_line([hole, other], "X", 20, count=3, name="Row")
    other.remove()
    assert [step.id for step in row.repeats if not isinstance(step, Part)] == ["hole"]
    size_of(model)
    assert hole.dependents == ["row"]
    hole.remove(dependents="remove")
    assert [*model.arrays] == []


# Whole parts


def pegs(count: ecad.api.Size = 4) -> tuple[Model, Part, Array]:
    model = ecad.new("Test")
    peg = model.add_part("Peg")
    sketch = peg.add_sketch("Round")
    sketch.circle(6, at=(20, 0))
    peg.extrude(sketch, 10, name="Rod")
    model.set_variable("many", 4)
    return model, peg, model.array_circle(peg, "Z", count=count, name="Ring")


def test_each_copy_of_a_part_is_a_linked_part():
    model, peg, ring = pegs()
    assert [*model.parts] == ["peg", "peg-2", "peg-3", "peg-4"]
    [third] = ring.parts_of(3)
    assert third.name == "Peg 3"
    assert tuple(third.solid.center()) == pytest.approx((-20, 0, 5))
    peg.fillet("rod/o1 & rod/top", 1, name="Soft")
    assert size_of(model, "peg-3") == pytest.approx(size_of(model, "peg"))
    edge = third.edge("peg-3/rod/o1 & peg-3/rod/bottom")
    assert edge.center
    assert edge.center[:2] == pytest.approx((-20, 0))
    file, problems = parse(to_text(model.file))
    assert not problems
    assert rebuild(file).parts.keys() == model.parts.keys()


def test_parts_both_ways_keep_their_place_when_the_count_grows():
    model = ecad.new("Test")
    peg = model.add_part("Peg")
    sketch = peg.add_sketch("Round")
    sketch.circle(6)
    peg.extrude(sketch, 5, name="Peg")
    row = model.array_line(peg, "X", 10, count=3, both_ways=True, name="Row")

    def middles() -> dict[str, float]:
        model.rebuild()
        parts = model.parts.items()
        return {id: round(it.solid.center().X, 6) for id, it in parts}

    three = middles()
    assert three == {"peg": 0, "peg-2": 10, "peg-3": -10}
    row.count = 5
    assert middles() == {**three, "peg-4": 20, "peg-5": -20}


def test_the_parts_follow_the_count_and_keep_their_numbers():
    model, _, ring = pegs("many")
    model.set_variable("many", 2)
    assert [*model.parts] == ["peg", "peg-2"]
    model.set_variable("many", 4)
    assert [*model.parts] == ["peg", "peg-2", "peg-3", "peg-4"]
    ring.skip(3)
    assert [*model.parts] == ["peg", "peg-2", "peg-4"]
    ring.bring_back(3)
    assert [*model.parts] == ["peg", "peg-2", "peg-3", "peg-4"]
    # To delete a copy is to skip it.
    model.parts["peg-2"].remove(dependents="remove")
    assert ring.skipped == [2]
    size_of(model, "peg-3")


def test_a_copy_with_something_of_its_own_stays_and_says_so():
    model, _, ring = pegs()
    model.parts["peg-4"].material = "steel"
    ring.count = 2
    assert [*model.parts] == ["peg", "peg-2", "peg-4"]
    where, message = problem(model)
    assert where == "peg-4"
    assert "doesn't make copy 4 any more" in message
    ring.count = 4
    size_of(model, "peg-4")
    assert model.parts["peg-4"].material == "steel"


def spots_of(model: Model) -> list[tuple[float, ...]]:
    middles = [part.solid.center() for part in model.parts.values()]
    return [tuple(round(it, 3) for it in middle) for middle in middles]


def test_an_array_of_parts_goes_by_where_they_are_now():
    model = ecad.new("Test")
    peg = model.add_part("Peg")
    sketch = peg.add_sketch("Round")
    sketch.circle(6)
    peg.extrude(sketch, 10, name="Rod")
    peg.move((20, 0, 0))
    ring = model.array_circle(peg, "Z", count=4, name="Ring")
    assert spots_of(model) == [(20, 0, 5), (0, 20, 5), (-20, 0, 5), (0, -20, 5)]
    # One that goes somewhere by itself stays off by as much when the original moves.
    model.parts["peg-3"].move((0, 0, 7))
    peg.move((10, 0, 0))
    assert spots_of(model) == [(30, 0, 5), (0, 30, 5), (-30, 0, 12), (0, -30, 5)]
    ring.count = 2
    assert [*model.parts] == ["peg", "peg-2", "peg-3"]
    assert "doesn't make copy 3 any more" in problem(model)[1]
    model.parts["peg-3"].remove(dependents="remove")
    peg.put_back()
    peg.turn(90, "Y", about=(0, 0, 0))
    assert spots_of(model) == [(5, 0, 0), (-5, 0, 0)]


def test_an_axis_on_a_part_that_moved():
    model = ecad.new("Test")
    base = model.add_part("Base")
    sketch = base.add_sketch("Square")
    sketch.rectangle(10, 10)
    block = base.extrude(sketch, 10, name="Block")
    peg = model.add_part("Peg")
    sketch = peg.add_sketch("Round")
    sketch.circle(6)
    peg.extrude(sketch, 10, name="Rod")
    base.turn(90, "Z", about=(0, 0, 0))
    row = model.array_line(peg, "block/l1 & block/top", 20, count=3, name="Row")
    assert spots_of(model)[2:] == [(0, 20, 5), (0, 40, 5)]
    base.put_back()
    assert spots_of(model)[2:] == [(20, 0, 5), (40, 0, 5)]
    row.remove(dependents="remove")
    lines = model.add_sketch("Lines")
    lines.path([(0, 0), (30, 0), (30, 30)])
    base.move((0, 0, 50))
    model.array_curve(peg, lines, count=3)
    assert spots_of(model)[2:] == [(30, 0, 5), (30, 30, 5)]
    assert block.id


def test_a_grid_of_parts():
    model, peg, ring = pegs()
    ring.remove(dependents="remove")
    row = model.array_line(peg, "X", 10, count=3, name="Row")
    grid = model.array_line(row, "Y", 10, count=2, name="Grid")
    assert len(model.parts) == 6
    assert len(grid.parts_of(2)) == 3
    middles = [part.solid.center() for part in model.parts.values()]
    centers = {tuple(round(it) for it in middle) for middle in middles}
    assert centers == {(x, y, 5) for x in (20, 30, 40) for y in (0, 10)}
    row.count = 2
    assert len(model.parts) == 4
    row.remove(dependents="remove")
    assert [*model.parts] == ["peg"]


def test_a_copy_of_a_part_has_its_number_in_its_name():
    model, peg, ring = pegs()
    ring.remove(dependents="remove")
    row = model.array_line(peg, "Z", 50, count=3, skip=[2], name="Row")
    assert [part.name for part in row.parts_of(3)] == ["Peg 3"]
    row.bring_back(2)
    assert [part.name for part in row.parts_of(2)] == ["Peg 2"]
    # A name that is taken is left alone.
    model.add_part("Peg 4")
    row.count = 4
    assert [part.name for part in row.parts_of(4)] == ["Peg 5"]


def test_an_array_can_be_down_to_the_original():
    model, part, hole = with_hole()
    row = part.array_line(hole, "X", 10, count=1)
    assert model.problems == []
    row.count = 3
    row.skip(2, 3)
    assert model.problems == []
    assert row.copies == []


def test_a_new_point_never_takes_the_id_of_one_that_is_skipped():
    _, part, hole = with_hole((-40, -20))
    spots = part.add_sketch("Spots")
    first, second, third = [spots.point((x, -20)) for x in (-40, -20, 0)]
    row = part.array_points(hole, spots, first, skip=[third])
    spots.remove_items(third)
    new = spots.point((20, -20))
    assert new not in {first, second, third}
    assert row.copies == [second, new]


def test_a_problem_in_another_array_is_not_in_the_way():
    _, part, hole = with_hole()
    rows = [part.array_line(hole, "Y", 10, count=2, name="R 1") for _ in range(11)]
    other = next(it for it in rows if it.id.startswith(rows[0].id) and it != rows[0])
    other.data.repeats = ["gone"]
    rows[0].count = 3
    assert rows[0].count == 3


def test_a_fillet_between_the_original_and_a_copy_is_only_there():
    model, part, base = plate()
    sketch = part.add_sketch("B", on=base.top)
    sketch.rectangle(40, 6, at=(-20, -3))
    bar = part.extrude(sketch, 5, name="Bar")
    part.array_circle(bar, "Z", count=5, angle=144, name="Row")
    part.fillet("bar/l1 & row/2(bar/l3)", 0.5, name="F")
    assert model.problems == []
    made = [face.name for face in part.faces if face.name.startswith("f/")]
    assert made == ["f/side(bar/l1+row/2(bar/l3))"]


def test_a_distance_that_no_copy_fits_in_says_so():
    model, part, hole = with_hole((-20, 0))
    part.array_circle(hole, "Z", distance=200, name="Row")
    where, message = problem(model)
    assert where == "row/shape/distance"
    assert "only 125.7 mm" in message


def test_every_choice_can_be_changed_later():
    model, part, hole = with_hole()
    row = part.array_line(hole, "X", 10, count=3, name="Row")
    row.reverse = True
    row.by = (0, 10, 0)
    assert spots(model, "row", (-40, -20)) == {"2": (-40, -10), "3": (-40, 0)}
    row.go_along("X", 30)
    row.to_last = True
    assert spots(model, "row", (-40, -20)) == {"2": (-25, -20), "3": (-10, -20)}
    with pytest.raises(ValueError, match="has no copy 9"):
        row.called(hole.side("o1"), 9)
    row.remove()
    ring = part.array_circle(hole, "Z", count=2, name="Ring")
    ring.go_around("Y")
    assert ring.data.shape.axis == "Y"  # pyrefly: ignore
    ring.remove()
    route = part.add_sketch("Route")
    route.path([(-40, -20), (0, -20)])
    other = part.add_sketch("Other")
    other.path([(-40, -20), (-40, 20)])
    curve = part.array_curve(hole, route, count=2, name="Curve")
    curve.go_along(other)
    assert spots(model, "curve", (-40, -20)) == {"2": (-40, 20)}
    curve.align = False
    assert not curve.align
    curve.remove()
    dots = part.add_sketch("Dots")
    points = [dots.point((x, -20)) for x in (-40, -20)]
    at = part.array_points(hole, dots, points[0])
    at.start_at(points[1])
    assert at.copies == [points[0]]


def test_there_is_a_limit_to_the_points(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr("everydaycad.laying.MOST", 3)
    model, part, hole = with_hole((-40, -20))
    spots = part.add_sketch("Spots")
    points = [spots.point((x, -20)) for x in (-40, -20, 0, 20)]
    part.array_points(hole, spots, points[0])
    assert "up to 3" in model.problems[0].message


def test_an_original_that_goes_takes_only_its_own_copies_along():
    model, peg, ring = pegs()
    cap = model.add_part("Cap")
    sketch = cap.add_sketch("Cap round")
    sketch.circle(8, at=(20, 0))
    cap.extrude(sketch, 2, name="Lid")
    ring.use([peg, cap])
    model.rebuild()
    assert len(model.parts) == 8
    cap.remove(dependents="remove")
    model.rebuild()
    assert [*model.parts] == ["peg", "peg-2", "peg-3", "peg-4"]
    assert ring.skipped == []


def test_a_duplicate_of_a_copy_has_a_place_of_its_own():
    model, _, ring = pegs()
    [document] = model.documents.values()
    made = document.duplicate_parts([model.parts["peg-2"]], moved=(0, 0, 50))
    [copy] = made.parts.values()
    ring.remove(dependents="remove")
    assert [*model.parts] == ["peg", copy.id]
    assert tuple(copy.solid.center()) == pytest.approx((0, 20, 55))


def test_a_copy_that_belongs_to_nothing_is_a_problem():
    model, _, _ = pegs()
    step = model.inserts["peg-2"].data
    step.number = 3
    assert "is this copy already" in " ".join(it.message for it in check(model.file))
    step.number = None
    assert any("array and number go together" in it.message for it in check(model.file))


def test_the_history_says_what_every_array_does():
    model, part, peg = with_peg((0, 0))
    dots = part.add_sketch("Dots")
    for at in ((0, 0), (20, 0)):
        dots.point(at)
    way = part.add_sketch("Way")
    way.path([(0, 0), (30, 0)])
    before = parse(to_text(model.file))[0]
    line = part.array_line(peg, "X", 8, count=2, name="Line")
    part.array_line(line, count=2, by=(0, 9, 0), to_last=True, name="By")
    both = {"count": 3, "both_ways": True}
    part.array_line(peg, "X", 8, to_last=True, **both, name="Row")
    part.array_circle(peg, "Z", angle=90, **both, name="Arc")
    part.array_circle(peg, "Z", distance=9, angle=90, skip=[2], name="Circle")
    part.array_curve(peg, way, distance=9, name="Curve")
    part.array_transform(peg, count=2, by=(1, 0, 0), name="Moved")
    part.array_transform(peg, count=2, around="Z", angle=5, name="Turned")
    part.array_points(peg, dots, "p1", name="Points")
    model.array_line(part, "Y", 90, count=2, name="Plates")
    said = [str(it) for it in compare(before, parse(to_text(model.file))[0])]
    assert [text.partition("which ")[2] for text in said if "Added array" in text] == [
        "repeats peg 2 times in a line, 8 mm along X apart.",
        "repeats line 2 times in a line, by (0, 9, 0) mm to the last one.",
        "repeats peg 3 times in a line, 8 mm along X from end to end, both ways.",
        "repeats peg 3 times around Z, over 90 degrees, both ways.",
        "repeats peg one every 9 mm around Z, over 90 degrees, without copy 2.",
        "repeats peg one every 9 mm along way/l1.",
        "repeats peg 2 times, each time by (1, 0, 0) mm.",
        "repeats peg 2 times, each time by 5 degrees around Z.",
        "repeats peg at the points of dots, from p1 on.",
        "repeats plate 2 times in a line, 90 mm along Y apart.",
    ]
    line.count = 3
    after = parse(to_text(model.file))[0]
    assert len(compare(before, after)) == len(said)
