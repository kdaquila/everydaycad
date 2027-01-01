"""Fillets and chamfers: sizes, messages, and never a broken solid."""

import re
from dataclasses import dataclass, replace
from itertools import repeat
from math import pi, radians, sqrt, tan
from typing import IO, Any

import pytest
from build123d import Edge, GeomType, Vertex, export_step, import_step
from dormant import dormant
from nanocct import TopoDS
from test_blend_names import rod
from test_naming_trials import box
from test_tapering import ARCH, CURVE, TURN, arch, new_arch

import everydaycad as ecad
from everydaycad import helper
from everydaycad import rebuild as rebuilding
from everydaycad.api import Extrude, Part, PathPoint
from everydaycad.blend import Group, NotBlended, _helper, bend_after
from everydaycad.blend_reasons import Reason, Search
from everydaycad.blend_ways import Ways, _Rescue, blend
from everydaycad.format import Choice, Problem, parse, to_text
from everydaycad.helper import TookTooLong
from everydaycad.measure import volume
from everydaycad.naming import combine
from everydaycad.places import cubic
from everydaycad.rebuild import Outdated
from everydaycad.shapes import find, find_shapes
from everydaycad.worked import Other

WIDE, DEEP, HIGH = 60, 40, 8


@pytest.fixture(scope="module", autouse=True)
def shared_memory() -> None:
    """Nothing is shared here, as building it is what these test."""


CORNER = 1 - pi / 4
"""What rounding a corner by 1 mm takes away from its square."""


def plate(high: float | str = HIGH) -> tuple[ecad.Model, Part, Extrude]:
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(WIDE, DEEP)
    return model, part, part.extrude(sketch, high, name="Plate")


def disc(radius: float, high: float) -> tuple[ecad.Model, Part]:
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    sketch.circle(2 * radius)
    part.extrude(sketch, high, name="Disc")
    return model, part


def size_of(model: ecad.Model) -> float:
    built = model.rebuild()  # Asking again builds nothing again.
    assert [str(problem) for problem in built.problems] == []
    [part] = built.parts.values()
    assert part.shape.is_valid
    return volume(part.shape)


def problem(model: ecad.Model) -> tuple[str, str]:
    [found] = model.problems
    return found.where.rpartition("steps/")[2], found.message


# Volumes, worked out by hand


def test_round_corners():
    model, part, _ = plate()
    part.fillet(["plate/p1", "plate/p3"], 5)
    expected = WIDE * DEEP * HIGH - 2 * CORNER * 5**2 * HIGH
    assert size_of(model) == pytest.approx(expected, rel=1e-9)


def test_bevelled_corners():
    model, part, _ = plate()
    part.chamfer(["plate/p1", "plate/p3"], 5)
    assert size_of(model) == pytest.approx(WIDE * DEEP * HIGH - 2 * 5**2 / 2 * HIGH)


def test_several_sizes_in_one_step_with_formulas():
    model, part, _ = plate()
    model.set_variable("soft", 4)
    fillet = part.fillet("plate/p1", "soft")
    fillet.add_edges("plate/p2", "soft / 2")
    fillet.add_edges(["plate/p3", "plate/p4"], 6)
    lost = CORNER * (4**2 + 2**2 + 2 * 6**2) * HIGH
    assert size_of(model) == pytest.approx(WIDE * DEEP * HIGH - lost)
    model.set_variable("soft", 8)
    lost = CORNER * (8**2 + 4**2 + 2 * 6**2) * HIGH
    assert size_of(model) == pytest.approx(WIDE * DEEP * HIGH - lost)


def test_every_edge_of_a_box():
    model, part, _ = plate()
    lines = [f"plate/l{at} & plate/{end}" for at in range(1, 5) for end in ENDS]
    part.fillet([*lines, *(f"plate/p{at}" for at in range(1, 5))], 2)
    # A smaller box that everything within 2 mm of it was added to.
    a, b, c = WIDE - 4, DEEP - 4, HIGH - 4
    walls = 2 * 2 * (a * b + b * c + a * c)
    expected = a * b * c + walls + pi * 2**2 * (a + b + c) + 4 / 3 * pi * 2**3
    assert size_of(model) == pytest.approx(expected, rel=1e-6)


ENDS = ("top", "bottom")


def test_the_rim_of_a_disc():
    model, part = disc(10, 6)
    part.fillet("disc/o1 & disc/top", 2)
    inner = 10 - 2
    rounded = pi * (inner**2 * 2 + 2 * inner * pi * 2**2 / 4 + 2 / 3 * 2**3)
    assert size_of(model) == pytest.approx(pi * 10**2 * 4 + rounded, rel=1e-6)

    model, part = disc(10, 6)
    part.chamfer("disc/o1 & disc/top", 2)
    cone = pi * 2 / 3 * (10**2 + 10 * inner + inner**2)
    assert size_of(model) == pytest.approx(pi * 10**2 * 4 + cone, rel=1e-6)


@pytest.mark.parametrize("kind", ["fillet", "chamfer"])
def test_an_inside_corner_gets_more_material(kind: str):
    model, part, base = plate()
    wall = part.add_sketch("Wall outline", on=base.top)
    wall.rectangle(10, DEEP)
    part.extrude(wall, 12, name="Wall")
    getattr(part, kind)("plate/top & wall/l2", 3)
    more = (CORNER if kind == "fillet" else 1 / 2) * 3**2 * DEEP
    solid = WIDE * DEEP * HIGH + 10 * DEEP * 12
    assert size_of(model) == pytest.approx(solid + more, rel=1e-9)


def test_one_pick_takes_all_that_it_runs_on_into():
    model, part, _ = plate()
    part.fillet([f"plate/p{at}" for at in range(1, 5)], 5, name="Corners")
    rim = part.chamfer("plate/l1 & plate/top", 1, name="Rim")
    made = [name for face in part.faces for name in face.names if "rim/" in name]
    assert len(made) == 8
    assert rim.side("plate/l1 & plate/top") in made
    assert "rim/side(plate/top+corners/side(plate/p3))" in made
    # Straight pieces, and a ring that is cut off from each round corner.
    straight = 2 * (WIDE - 10) + 2 * (DEEP - 10)
    cone = pi * 1 / 3 * (5**2 + 5 * 4 + 4**2)
    lost = straight / 2 + pi * 5**2 - cone
    before = WIDE * DEEP * HIGH - 4 * CORNER * 5**2 * HIGH
    assert size_of(model) == pytest.approx(before - lost, rel=1e-6)


def test_a_part_in_two_pieces():
    model, part, _ = plate()
    slot = part.add_sketch("Slot")
    slot.rectangle(4, DEEP, at=(28, 0))
    part.cut(slot)
    part.fillet(["plate/p1", "plate/p2"], 3)
    [built] = model.rebuild().parts.values()
    assert model.problems == []
    assert len(built.shape.solids()) == 2
    expected = (WIDE - 4) * DEEP * HIGH - 2 * CORNER * 9 * HIGH
    assert volume(built.shape) == pytest.approx(expected)


def test_later_steps_find_what_a_fillet_made():
    model, part, _ = plate()
    part.fillet("plate/p1", 5, name="Corner")
    part.chamfer("plate/top & corner/side(plate/p1)", 1, name="Rim")
    [face] = [it for it in part.faces if "corner/side(plate/p1)" in it.names]
    assert face.area == pytest.approx(pi / 2 * 5 * (HIGH - 1))
    assert model.problems == []
    assert to_text(parse(to_text(model.file))[0]) == to_text(model.file)


# What can't be done


def test_too_big():
    model, part, _ = plate()
    fillet = part.fillet("plate/l1 & plate/top", 2, name="Rim")
    fillet.add_edges("plate/l3 & plate/top", 9)
    where, message = problem(model)
    assert where == "rim/groups/item 2/radius"
    assert model.problems[0].about.endswith("rim/groups/item 2/edges/item 1")
    assert message.startswith('"plate/l3 & plate/top" can\'t be rounded by 9 mm. It ')
    works = float(message.rpartition("about ")[2].removesuffix(" mm."))
    assert 6 < works <= 8
    fillet.resize(works, "plate/l3 & plate/top")
    assert model.problems == []
    # The part stays as it was before the step.
    fillet.resize(9)
    [built] = model.rebuild().parts.values()
    assert volume(built.shape) == pytest.approx(WIDE * DEEP * HIGH)


@pytest.fixture
def only_as_it_is(monkeypatch: pytest.MonkeyPatch) -> None:
    """As if there were no other way than on the part as it is. What is advised then
    has to be right too, for the few that no other way can do."""

    def nothing(*_: Any) -> None:
        return None

    monkeypatch.setattr(Ways, "_together", nothing)
    monkeypatch.setattr(_Rescue, "solid", nothing)


@pytest.mark.usefixtures("only_as_it_is")
def test_too_big_only_together():
    model, part, _ = plate()
    edges = ["plate/l1 & plate/top", "plate/l1 & plate/bottom"]
    rim = part.fillet(edges, 5, name="Rim")
    where, message = problem(model)
    assert where == "rim/groups/item 1/radius"
    start = '"plate/l1 & plate/bottom" can\'t be rounded by 5 mm together with the '
    start += "other edges here. All of them work up to about "
    assert message.startswith(start)
    rim.resize(float(message.removeprefix(start).removesuffix(" mm.")))
    assert model.problems == []


FOOT, UPRIGHT = "plate/top & block/l1", "block/p1"


def stand() -> tuple[ecad.Model, Part]:
    """A block on a plate."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    outline = part.add_sketch("Outline")
    outline.rectangle(80, 60)
    slab = part.extrude(outline, 8, name="Plate")
    base = part.add_sketch("Base", on=slab.top)
    base.rectangle(40, 30, at=(20, 15))
    part.extrude(base, 20, name="Block")
    return model, part


@pytest.mark.usefixtures("only_as_it_is")
def test_an_earlier_fillet_in_the_way_can_take_the_edge():
    model, part = stand()
    first = part.fillet(FOOT, 3, name="Soft foot")
    second = part.fillet(["plate/p1", UPRIGHT], "1 + 2", name="Corners")
    where, message = problem(model)
    assert where == "corners/groups/item 1/edges/item 2"
    assert message == (
        f'Open CASCADE can\'t round "{UPRIGHT}" after Soft foot, which ends beside '
        "it. It works if you add this edge to Soft foot instead."
    )
    first.rename("Foot")  # The message isn't remembered by the old name.
    assert "add this edge to Foot instead" in problem(model)[1]
    second.remove_edges(UPRIGHT)
    first.add_edges(UPRIGHT, "1 + 2")
    assert model.problems == []


@pytest.mark.usefixtures("only_as_it_is")
def test_an_earlier_fillet_can_take_the_edge_on_copies_too():
    model = ecad.new("Test")
    part = model.add_part("Part")
    outline = part.add_sketch("Outline")
    outline.rectangle(80, 40)
    slab = part.extrude(outline, 8, name="Plate")
    base = part.add_sketch("Base", on=slab.top)
    base.rectangle(20, 20, at=(10, 10))
    block = part.extrude(base, 20, name="Block")
    part.array_line(block, "X", 35, count=2, name="Blocks")
    foot = part.fillet(FOOT, 3, name="Foot")
    corner = part.fillet(UPRIGHT, 3, name="Corner")
    where, message = problem(model)
    assert where == "corner/groups/item 1/edges/item 1"
    assert message.endswith("It works if you add this edge to Foot instead.")
    corner.remove()
    foot.add_edges(UPRIGHT, 3)
    assert model.problems == []


@pytest.mark.usefixtures("only_as_it_is")
def test_an_earlier_fillet_is_not_advised_if_that_breaks_something():
    """A line that is tied to the edge would lose it."""
    model, part = stand()
    first = part.fillet(FOOT, 3, name="Foot")
    beside = part.add_sketch("Beside", on="XZ")
    line = beside.project(UPRIGHT)
    part.fillet(UPRIGHT, 3, name="Corner")
    where, message = problem(model)
    assert where == "corner/groups/item 1/radius"
    assert message.startswith(f'"{UPRIGHT}" can\'t be rounded by 3 mm. It works up to ')
    # Without that line, it does work.
    beside.remove_items(line)
    assert problem(model)[1].endswith("if you add this edge to Foot instead.")
    assert first.sizes == [(3, [FOOT])]  # It was only tried.


@pytest.mark.usefixtures("only_as_it_is")
def test_another_broken_fillet_does_not_hide_that():
    model, part = stand()
    part.fillet(FOOT, 3, name="Foot")
    part.fillet("plate/l3 & plate/bottom", 50, name="Too big")
    part.fillet(UPRIGHT, 3, name="Corner")
    [_, found] = model.problems
    assert found.message.endswith("It works if you add this edge to Foot instead.")


@pytest.mark.usefixtures("only_as_it_is")
def test_an_earlier_fillet_that_was_stopped_is_tried_again(
    monkeypatch: pytest.MonkeyPatch,
):
    def busy(*args: Any, is_trial: bool = False, **more: Any) -> Any:
        if is_trial:
            error = NotBlended("busy", 0, 0)
            error.ran_out_of_time = True
            raise error
        return blend(*args, **more)

    model, part = stand()
    part.fillet(FOOT, 3, name="Foot")
    part.fillet(UPRIGHT, 3, name="Corner")
    with monkeypatch.context() as patch:
        patch.setattr(rebuilding, "blend", busy)
        assert "instead" not in problem(model)[1]
    model.set_variable("other", 1)  # So that it is built again.
    assert problem(model)[1].endswith("It works if you add this edge to Foot instead.")


def test_a_broken_fillet_is_known_again_when_something_else_helps():
    size = Problem("documents/d/steps/rim/groups/item 1/radius", "Too big.")
    edge = Problem("documents/d/steps/rim/groups/item 2/edges/item 1", "Nothing.")
    assert size.spot == edge.spot == "documents/d/steps/rim/groups"
    # A lost edge has to be picked again, so that is news.
    lost = replace(edge, choices=(Choice("edge", "part", "slab/l1"),))
    assert lost.spot == lost.where


def test_a_size_that_is_far_too_big():
    model, part = stand()
    fillet = part.fillet("plate/l1 & plate/top", 1000)
    start = '"plate/l1 & plate/top" can\'t be rounded by 1000 mm. It works up to about '
    message = problem(model)[1]
    assert message.startswith(start)
    works = float(message.removeprefix(start).removesuffix(" mm."))
    assert 6 < works <= 8
    fillet.resize(works)
    assert model.problems == []


def test_the_size_works_for_edges_that_fail_after_it_too():
    model, part = stand()
    fillet = part.fillet(["block/l1 & block/top", "plate/l1 & plate/top"], 25)
    message = problem(model)[1]
    assert "together with the other edges here. All of them work up to" in message
    fillet.resize(float(message.rpartition("about ")[2].removesuffix(" mm.")))
    assert model.problems == []


@pytest.mark.usefixtures("only_as_it_is")
def test_only_a_step_of_its_own_helps():
    model, part = stand()
    rim = part.chamfer([FOOT, UPRIGHT], 3, name="Rim")
    where, message = problem(model)
    assert where == "rim/groups/item 1/edges/item 2"
    assert message == (
        f'Open CASCADE can\'t bevel "{UPRIGHT}" together with the other edges here. It '
        "works in a step of its own after this one."
    )
    rim.remove_edges(UPRIGHT)
    part.chamfer(UPRIGHT, 3, name="Corner")
    assert model.problems == []


@pytest.mark.parametrize("size", [0.2, 1])
def test_no_size_is_named_where_none_works(size: float):
    """The rim of a cone with a hole down through its foot."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    outline = part.add_sketch("Outline")
    outline.circle(40)
    part.extrude(outline, 14, name="Knob", taper=23.2)
    notch = part.add_sketch("Notch outline")
    notch.circle(10, at=(0, -20))
    part.cut(notch, name="Notch")
    part.fillet("knob/o1 & knob/top", size, name="Rim")
    where, message = problem(model)
    assert where == "rim/groups/item 1/edges/item 1"
    assert message == (
        'Open CASCADE can\'t round "knob/o1 & knob/top" here. No size that was tried '
        "works."
    )


@dataclass
class InTheWay:
    """An earlier fillet that can't take the edge."""

    name: str
    is_guilty: bool

    def can_take(self, others: object) -> bool:
        return False

    def is_in_the_way(self) -> bool:
        return self.is_guilty


def test_an_earlier_step_is_only_named_if_the_edge_works_without_it():
    model, _ = without_room()
    [solid] = model.rebuild().parts.values()
    edges = find_shapes(solid).edges
    edge = edges[find("edge", NO_ROOM, edges)].shape
    group = Group(2, [edge])
    look = Search("chamfer", solid, [group], (0, 0), [(0, 0)], lambda: None)
    ways = [InTheWay("Rim", is_guilty=False), InTheWay("Foot", is_guilty=True)]
    assert look.reason(ways[:1]) == Reason("none")
    assert look.reason(ways) == Reason("none", earlier="Foot")


def test_a_size_is_a_round_one_in_the_unit_of_the_file():
    model, part, _ = plate()
    model.file.unit = "in"
    part.fillet("plate/l1 & plate/top", 9)
    found = re.search(r"up to about ([\d.]+) mm", problem(model)[1])
    assert found
    inches = float(found[1]) / 25.4
    assert inches == pytest.approx(round(inches, 2), abs=1e-9)


def test_two_sizes_that_run_on_into_each_other():
    model, part, _ = plate()
    part.fillet("plate/p1", 5, name="Corner")
    rim = part.fillet("plate/l1 & plate/top", 1, name="Rim")
    rim.add_edges("plate/l4 & plate/top", 2)
    where, message = problem(model)
    assert where.startswith("rim/groups/item ")
    assert "/edges/item 1" in where
    assert "runs on smoothly into an edge with another size" in message


def test_an_edge_that_is_smooth_already():
    model, part, _ = plate()
    part.fillet("plate/p1", 5, name="Corner")
    part.fillet("plate/l1 & corner/side(plate/p1)", 1, name="Again")
    where, message = problem(model)
    assert where == "again/groups/item 1/edges/item 1"
    assert "nothing to be rounded" in message


def test_every_lost_edge_is_flagged_and_can_be_picked_again():
    model, part, _ = plate()
    fillet = part.fillet(["plate/p1", "plate/p9"], 2, name="Corners")
    fillet.add_edges("plate/l9 & plate/top", 1)
    found = model.rebuild().problems
    places = [it.where.rpartition("steps/")[2] for it in found]
    assert places == [
        "corners/groups/item 1/edges/item 2",
        "corners/groups/item 2/edges/item 1",
    ]
    assert all("plate/p2" in [each.name for each in it.choices] for it in found)


@pytest.mark.parametrize(
    ("size", "says"),
    [("0", "more than 0"), ("1 - 3", "more than 0"), ("nothing", "nothing")],
)
def test_a_size_that_is_none(size: str, says: str):
    model, part, _ = plate()
    fillet = part.fillet("plate/p1", 1, name="Corner")
    fillet.data.groups[0].radius = size
    where, message = problem(model)
    assert where == "corner/groups/item 1/radius"
    assert says in message


def test_open_cascade_crashing_is_only_a_problem_of_that_edge():
    """This takes the process along that it is done in."""
    part = combine("add", box("plate", 60, 40, 15), [rod("boss", 3, 6, (10, 0, 15))])
    assert part
    edges = find_shapes(part).edges
    name = "plate/l1 & plate/top[near plate/l2]"
    edge = edges[find("edge", name, edges)].shape
    with pytest.raises(NotBlended) as caught:
        blend("soft", "fillet", part, [Group(3, [edge])])
    assert caught.value.why == "crashed"
    edge = edges[find("edge", "plate/p3", edges)].shape  # and the next one works
    assert blend("soft", "fillet", part, [Group(3, [edge])]).shape.is_valid


@pytest.mark.parametrize("why", ["slow", "busy"])
def test_taking_forever_ends(monkeypatch: pytest.MonkeyPatch, why: str):
    part = box("plate", 20, 20, 8)
    edges = [edge.shape for edge in find_shapes(part).edges]
    blend("soft", "fillet", part, [Group(1, edges)])  # so that the helper is there
    # As if it works all the time, or never gets to.
    times = iter(range(0, 10**9, 1000)) if why == "slow" else repeat(0)

    def worked(_: Other) -> float:
        return next(times)

    monkeypatch.setattr(Other, "worked", worked)
    monkeypatch.setattr("everydaycad.helper.BUSY", 1 if why == "slow" else 0)
    monkeypatch.setattr("everydaycad.blend.PATIENCE", 0.001 - 12 / 20)
    # Each edge that it tries to find out why would start the process again.
    monkeypatch.setattr("everydaycad.blend.BUDGET", 0)
    with pytest.raises(NotBlended) as caught:
        blend("soft", "fillet", part, [Group(1, edges)])
    assert caught.value.why == why
    assert caught.value.ran_out_of_time
    monkeypatch.undo()
    assert blend("soft", "fillet", part, [Group(1, edges)]).shape.is_valid


def test_a_busy_computer_is_not_blamed_on_an_edge(monkeypatch: pytest.MonkeyPatch):
    model, part, _ = plate()
    names = [f"plate/p{at}" for at in range(1, 5)]
    corners = part.fillet(names, 2, name="Corners")
    asked: list[object] = []

    def busy(*job: object) -> None:
        asked.append(job)
        raise TookTooLong(was_busy=True)

    monkeypatch.setattr(_helper, "ask", busy)
    assert "The computer was too busy" in problem(model)[1]
    assert len(asked) == 1  # Another try would take as long.
    monkeypatch.undo()
    for size in (3, 2):  # It isn't remembered.
        corners.resize(size)
        assert part.volume


def test_finding_the_edge_takes_no_longer_than_it_may(monkeypatch: pytest.MonkeyPatch):
    model, part, _ = plate()
    names = [f"plate/p{at}" for at in range(1, 5)]
    corners = part.fillet(names, 45, name="Corners")
    monkeypatch.setattr("everydaycad.blend.BUDGET", 0)
    where, message = problem(model)
    assert where == "corners/groups/item 1/edges/item 4"
    assert "or an edge before it" in message
    # The computer may have been busy, so it isn't remembered.
    monkeypatch.undo()
    for size in (44, 45):
        corners.resize(size)
        assert f"can't be rounded by {size} mm" in problem(model)[1]


def hollow(wall: float) -> tuple[ecad.Model, Part]:
    model = ecad.new("Box")
    part = model.add_part("Box")
    outline = part.add_sketch("Outline")
    outline.rectangle(60, 40)
    part.extrude(outline, 20, name="Box")
    inside = part.add_sketch("Inside")
    inside.rectangle(60 - 2 * wall, 40 - 2 * wall, at=(wall, wall))
    part.cut(inside, 20 - wall, name="Hollow")
    return model, part


@pytest.mark.parametrize(
    ("kind", "fine", "too_big", "limit"),
    # A bevel reaches the inside corner at twice the wall, a round one at 6.83 mm.
    [("chamfer", 3, 5, 4), ("fillet", 6, 9, 2 / (1 - 2**-0.5))],
)
def test_it_never_runs_into_the_inside(
    kind: str, fine: float, too_big: float, limit: float
):
    model, part = hollow(2)
    before = part.solid.volume
    step = getattr(part, kind)("box/l1 & box/top", fine, name="Soft")
    share = 1 / 2 if kind == "chamfer" else 1 - pi / 4
    assert part.solid.volume == pytest.approx(before - 60 * share * fine**2)
    step.resize(too_big)
    where, message = problem(model)
    assert where.startswith("soft/groups/item 1/")
    found = re.search(r"up to about ([\d.]+) mm", message)
    assert found and limit * 0.9 < float(found[1]) < limit


def test_it_never_runs_over_something_else():
    model, part, slab = plate(20)
    outline = part.add_sketch("Boss outline", on=slab.top)
    outline.rectangle(6, 6, at=(6, 17))
    part.extrude(outline, 5, name="Boss")
    soft = part.fillet("plate/l4 & plate/top", 3, name="Soft")
    assert model.problems == []
    soft.resize(14)
    assert "can't be rounded by 14 mm" in problem(model)[1]


def test_a_helper_that_died_is_no_fault_of_the_edge():
    model, part, _ = plate()
    soft = part.fillet("plate/p1", 2, name="Soft")
    assert model.problems == []
    process = _helper._process
    assert process
    process.kill()
    process.wait()
    soft.resize(3)
    assert model.problems == []


def test_a_helper_that_is_stopped_in_the_middle_gets_another_go(
    monkeypatch: pytest.MonkeyPatch,
):
    model, part, _ = plate()
    part.fillet("plate/p1", 2, name="Soft")
    assert model.problems == []
    receive, stopped = helper._receive, 0

    def stop_once(stream: IO[bytes]) -> Any:
        nonlocal stopped
        if not stopped and _helper._other and _helper._process:
            stopped += 1
            _helper._process.kill()
        return receive(stream)

    monkeypatch.setattr(helper, "_receive", stop_once)
    part.fillet("plate/p2", 2, name="Other")
    assert model.problems == []
    assert stopped == 1


@pytest.mark.parametrize("angle", [None, 90, 350])
def test_a_bevel_is_as_wide_everywhere_or_refused(angle: float | None):
    model = ecad.new("Test")
    part = model.add_part("Part")
    side = part.add_sketch("Side", on="XZ")
    side.path([(0, 0), (90, 0), (100, 20), (80, 50), (0, 50)], closed=True)
    part.revolve(side, "Z", angle, name="Knob")
    whole = size_of(model)
    part.chamfer("knob/p3", 1, name="Rim")
    if angle == 350:
        where, message = problem(model)
        assert where == "rim/groups/item 1/edges/item 1"
        assert "wider at one end" in message
    else:
        gone = (whole - size_of(model)) * 360 / (angle or 360)
        assert gone == pytest.approx(271.858, rel=1e-4)


def test_finding_out_why_stops_when_nobody_wants_to_know():
    part = box("plate", 20, 20, 8)
    edges = [found.shape for found in find_shapes(part).edges]
    asked = 0

    def keep_going() -> None:
        nonlocal asked
        asked += 1
        if asked == 3:
            raise Outdated

    with pytest.raises(Outdated):
        blend("soft", "fillet", part, [Group(15, edges)], keep_going)


def test_says_that_it_fails_before_it_looks_for_the_reason(
    monkeypatch: pytest.MonkeyPatch,
):
    part = box("plate", 20, 20, 8)
    edges = [found.shape for found in find_shapes(part).edges]
    heard: list[str] = []
    real = _helper.ask

    def ask(*args: Any) -> Any:
        heard.append("asked")
        return real(*args)

    def stumble() -> None:
        heard.append("fails")

    monkeypatch.setattr(_helper, "ask", ask)
    blend("soft", "fillet", part, [Group(1, edges[:1])], stumble=stumble)
    assert "fails" not in heard

    def fail(some: list[Edge]) -> tuple[NotBlended, int]:
        heard.clear()
        with pytest.raises(NotBlended) as caught:
            blend("soft", "fillet", part, [Group(15, some)], stumble=stumble)
        assert heard.count("fails") == 1
        return caught.value, len(heard) - heard.index("fails")

    first, asked = fail(edges)
    assert asked > 3
    # The same again needn't be tried again, and gives the same reason.
    again, fewer = fail(edges)
    assert fewer < asked
    assert vars(again) == vars(first)


def test_what_takes_too_long_fails_before_the_reason_is_known(
    monkeypatch: pytest.MonkeyPatch,
):
    part = box("plate", 20, 20, 8)
    edges = [found.shape for found in find_shapes(part).edges]
    heard: list[str] = []

    def ask(*_: Any) -> Any:
        heard.append("asked")
        raise TookTooLong

    monkeypatch.setattr(_helper, "ask", ask)
    with pytest.raises(NotBlended):
        blend(
            *("soft", "fillet", part, [Group(1, edges)]),
            stumble=lambda: heard.append("fails"),
        )
    assert heard[:3] == ["asked", "fails", "asked"]
    assert heard.count("fails") == 1


def test_one_edge_by_two_names():
    model, part, _ = plate()
    soft = part.fillet("plate/l1 & plate/l2", 3, name="Soft")
    side = part.face(soft.side("plate/l1 & plate/l2"))
    assert (side.name, side.radius) == ("soft/side(plate/p2)", 3)
    soft.add_edges("plate/p2", 2)
    assert "has another size in this step already" in problem(model)[1]


def test_a_script_can_pass_anything():
    model, part, _ = plate()
    with pytest.raises(TypeError, match=r"or a list of those, not 5\."):
        part.fillet(5, 1)  # pyrefly: ignore[bad-argument-type]
    soft = part.fillet(["plate/p1", "plate/p2"], 1)
    before = model.file.model_copy(deep=True)
    with pytest.raises(ValueError, match="Pass one, not a list"):
        soft.resize(2, ["plate/p1", "plate/p2"])  # pyrefly: ignore[bad-argument-type]
    assert model.file == before


def test_an_edge_where_two_walls_only_just_touch():
    """Open CASCADE never finishes this one."""
    part = combine("add", box("plate", 40, 40, 8), [rod("rod", 5, 8, (15, 15, 8))])
    assert part
    part = combine("add", part, [box("wall", 10, 20, 8, (20, 5, 8))])
    assert part
    edges = find_shapes(part).edges
    [name, *_] = [it.name for it in edges if it.name.startswith("plate/top & rod/o1")]
    edge = edges[find("edge", name, edges)].shape
    with pytest.raises(NotBlended) as caught:
        blend("soft", "fillet", part, [Group(1, [edge])])
    assert caught.value.why == "touching"


def test_walls_that_touch_are_found_beside_a_cut_that_ends_flush():
    part = combine("add", box("plate", 40, 40, 8), [rod("rod", 5, 8, (15, 15, 8))])
    assert part
    part = combine("add", part, [box("wall", 10, 20, 8, (20, 5, 8))])
    assert part
    part = combine("cut", part, [box("cut", 6, 20, 8, (24, 15, 8))])
    assert part
    assert part.seams
    edges = find_shapes(part).edges
    [name, *_] = [it.name for it in edges if it.name.startswith("plate/top & rod/o1")]
    edge = edges[find("edge", name, edges)].shape
    other = edges[find("edge", "plate/p1", edges)].shape
    with pytest.raises(NotBlended) as caught:
        blend("soft", "fillet", part, [Group(1, [other, edge])])
    assert (caught.value.why, caught.value.edge) == ("touching", 1)


def block_on_a_plate(outline: list[tuple[float, float]], *cut: tuple[float, float]):
    model = ecad.new("Test")
    part = model.add_part("Part")
    base = part.add_sketch("Base")
    base.rectangle(70, 60)
    part.extrude(base, 10, name="Plate")
    lines = part.add_sketch("Outline", on="plate/top")
    lines.path(outline, closed=True)
    part.extrude(lines, 12, name="Block")
    if cut:
        notch = part.add_sketch("Notch", on="block/top")
        notch.path(cut, closed=True)
        part.cut(notch, 12, name="Cut")
    return model, part


@pytest.mark.parametrize("is_at_once", [True, False])
def test_edges_beside_a_cut_that_ends_flush(is_at_once: bool):
    """As on a block that was drawn with that outline."""
    corners: list[tuple[float, float]] = [(15, 15), (55, 15), (55, 45), (15, 45)]
    cut, _ = block_on_a_plate(corners, (40, 5), (65, 5), (65, 30), (40, 30))
    part = cut.parts["part"]
    foot, upright = "plate/top & block/l1", "block/l1 & cut/l4"
    if is_at_once:
        soft = part.fillet([foot, upright], 2, name="Soft")
        names = set[frozenset[str]]()
        for size in (1, 3, 2):
            soft.resize(size)
            names.add(frozenset(it.name for it in (*part.faces, *part.edges)))
        assert len(names) == 1
    else:
        part.fillet(upright, 2, name="Upright")
        part.fillet(foot, 2, name="Soft")

    outline = [(15, 15), (40, 15), (40, 30), (55, 30), (55, 45), (15, 45)]
    drawn, same = block_on_a_plate([(float(x), float(y)) for x, y in outline])
    foot, upright = "plate/top & block/l1", "block/p2"
    if is_at_once:
        same.fillet([foot, upright], 2, name="Soft")
    else:
        same.fillet(upright, 2, name="Upright")
        same.fillet(foot, 2, name="Soft")
    # Open CASCADE has two ways to end the foot at the corner. They differ by this much.
    assert size_of(cut) == pytest.approx(size_of(drawn), abs=0.1)
    [one, other] = [next(iter(it.rebuild().parts.values())) for it in (cut, drawn)]
    assert len(one.shape.faces()) == len(other.shape.faces())


def key_on_a_shaft(top: float, end: float, *, is_cut: bool):
    """The key is 16 high. It is drawn like that, or turned down to the shaft."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    side = part.add_sketch("Side", on="XZ")
    side.path([(0, 0), (top, 0), (end, 40), (0, 40)], closed=True)
    part.revolve(side, "Z", name="Shaft")
    outline = part.add_sketch("Outline")
    outline.rectangle(20, 7, at=(-25, -3))
    part.extrude(outline, 24 if is_cut else 16, name="Key")
    if is_cut:
        rest = part.add_sketch("Rest", on="XZ")
        at = [top + (end - top) * z / 40 for z in (16, 30)]
        rest.path([(at[0], 16), (40, 16), (40, 30), (at[1], 30)], closed=True)
        part.revolve(rest, "Z", cut=True, name="Cut")
    return model, part


@pytest.mark.parametrize(
    ("top", "end", "edges"),
    [
        (12, 12, ["key/l1 & {top}"]),
        (12, 12, ["key/l1 & {top}", "shaft/l2 & key/l1"]),
        (14, 10, ["shaft/l2 & key/l1"]),  # a cone
    ],
)
def test_edges_beside_a_cut_that_ends_flush_with_a_round_face(
    top: float, end: float, edges: list[str]
):
    volumes: list[float] = []
    for is_cut in (True, False):
        model, part = key_on_a_shaft(top, end, is_cut=is_cut)
        above = "cut/l1" if is_cut else "key/top"
        part.fillet([it.format(top=above) for it in edges], 1, name="Soft")
        volumes.append(size_of(model))
    assert volumes[0] == pytest.approx(volumes[1], abs=0.05)


def test_an_edge_beside_the_end_of_a_fillet():
    """The end of the first one leaves its corner in the direction of the next edge, but
    there are no two walls that touch."""
    outline = [(15.0, 15.0), (40.0, 15.0), (40.0, 30.0), (15.0, 30.0)]
    model, part = block_on_a_plate(outline)
    part.fillet("plate/top & block/l1", 2, name="Soft")
    before = size_of(model)
    part.fillet("plate/top & block/l2", 2, name="Next")
    assert 10 < size_of(model) - before < 20


def test_a_line_between_flush_faces_is_not_in_the_way():
    """A boss flush with a corner of the plate. The line between their walls can't be
    seen, but it stops Open CASCADE."""
    part = combine("add", box("plate", 40, 30, 8), [box("boss", 12, 10, 8, (0, 0, 8))])
    assert part
    edges = find_shapes(part).edges
    edge = edges[find("edge", "plate/p1", edges)].shape
    before = volume(part.shape)
    soft = blend("soft", "fillet", part, [Group(2, [edge])])
    assert volume(soft.shape) == pytest.approx(before - CORNER * 4 * 16)
    assert len(soft.raw_names) > len(soft.names)
    assert all(soft.raw_names.values())


def test_a_ball_in_the_corner_gets_a_name():
    part = box("plate", 20, 20, 8)
    edges = find_shapes(part).edges
    names = ["plate/p1", "plate/l1 & plate/top", "plate/l4 & plate/top"]
    picked = [edges[find("edge", name, edges)].shape for name in names]
    soft = blend("soft", "fillet", part, [Group(2, picked)])
    [ball] = [it for it in soft.raw_names if it.geom_type == GeomType.SPHERE]
    assert soft.raw_names[ball] == ["soft/corner(plate/bottom+plate/l1+plate/l4)"] or (
        soft.raw_names[ball] == ["soft/corner(plate/l1+plate/l4+plate/top)"]
    )
    assert ball.distance_to(Vertex(0, 0, 8)) == pytest.approx(2 * (sqrt(3) - 1))


def test_what_is_made_can_be_saved_as_step(tmp_path_factory: pytest.TempPathFactory):
    part = combine("add", box("plate", 30, 30, 8), [rod("rod", 6, 10, (15, 15, 8))])
    assert part
    edges = find_shapes(part).edges
    edge = edges[find("edge", "plate/top & rod/o1", edges)].shape
    soft = blend("soft", "fillet", part, [Group(3, [edge])])
    file = tmp_path_factory.mktemp("step") / "part.step"
    export_step(soft.shape, file)
    again = import_step(file)
    assert again.is_valid
    assert again.volume == pytest.approx(soft.shape.volume, rel=1e-6)


# From Python


def test_sizes_can_be_read_and_changed():
    model, part, _ = plate()
    chamfer = part.chamfer(
        ["plate/p1", "plate/p2"], 1, name="Corners", description="Soft"
    )
    chamfer.add_edges(part.edge("plate/p3"), "2 + 1")
    assert chamfer.sizes == [(1, ["plate/p1", "plate/p2"]), ("2 + 1", ["plate/p3"])]
    chamfer.resize(2, "plate/p2")
    chamfer.remove_edges("plate/p3")
    assert chamfer.sizes == [(2, ["plate/p1", "plate/p2"])]
    assert chamfer.edges == ["plate/p1", "plate/p2"]
    assert model.chamfers["Corners"].sizes == chamfer.sizes
    assert size_of(model) == pytest.approx(WIDE * DEEP * HIGH - 2 * 2 * HIGH)


def test_what_python_refuses_right_away():
    _, part, _ = plate()
    fillet = part.fillet("plate/p1", 1)
    with pytest.raises(ValueError, match="has a size in this step already"):
        fillet.add_edges("plate/p1", 2)
    with pytest.raises(ValueError, match="Remove the step instead"):
        fillet.remove_edges("plate/p1")
    with pytest.raises(ValueError, match="isn't in this step"):
        fillet.resize(2, "plate/p2")
    with pytest.raises(ValueError, match="isn't an edge"):
        part.fillet("plate/top", 1)
    with pytest.raises(ValueError, match="radius"):
        part.fillet("plate/p2", 0)
    with pytest.raises(ValueError, match="at least one"):
        part.fillet([], 1)
    with pytest.raises(TypeError, match=r"not \[3\]"):
        part.fillet([3], 1)  # type: ignore[arg-type]


def knob(inner: float, angle: float | None) -> tuple[ecad.Model, Part]:
    """Up to 10 mm from the axis, and 20 high."""
    model = ecad.new("Knob")
    part = model.add_part("Knob")
    side = part.add_sketch("Side", on="XZ")
    corners = [(inner, 0), (10, 0), (10, 20), (inner, 20)]
    side.path(corners, closed=True)
    part.revolve(side, "Z", angle, name="Knob")
    return model, part


@pytest.mark.parametrize(
    "angle", [None, dormant(30), dormant(90), dormant(180), dormant(270), 359]
)
@pytest.mark.parametrize("inner", [0, 5])
def test_the_rim_of_what_was_turned(inner: float, angle: float | None):
    """The seam of a full turn is in the way of nothing, and neither is the axis."""
    model, part = knob(inner, angle)
    share = (angle or 360) / 360
    whole = pi * (100 - inner**2) * 20 * share
    assert size_of(model) == pytest.approx(whole)
    rim = part.chamfer("knob/p3", 2, name="Rim")
    less = pi * 4 * (10 - 2 / 3) * share
    assert size_of(model) == pytest.approx(whole - less)
    rim.remove()
    part.fillet("knob/p3", 2, name="Rim")
    middle = 10 - 2 * (10 - 3 * pi) / (12 - 3 * pi)
    less = 2 * pi * middle * 4 * (1 - pi / 4) * share
    assert size_of(model) == pytest.approx(whole - less)


@pytest.mark.parametrize("angle", [30, 90, 270])
def test_the_edge_on_the_axis(angle: float):
    model, part = knob(0, angle)
    whole = size_of(model)
    part.fillet("knob/start & knob/end", 1, name="Soft")
    half = radians(angle) / 2
    corner = abs(1 / tan(half) - (pi / 2 - half))
    more = corner if angle > 180 else -corner  # An inside corner is filled.
    assert size_of(model) - whole == pytest.approx(more * 20)


def test_a_half_turn_has_no_edge_on_the_axis():
    """Its two ends are one flat face, and so each side of that has its own edge."""
    model, part = knob(0, 180)
    step = part.fillet("knob/start & knob/end", 1, name="Soft")
    where, message = problem(model)
    assert where == "soft/groups/item 1/edges/item 1"
    assert "There is no edge" in message
    step.remove()
    part.fillet("knob/l2 & knob/start", 1, name="Soft")
    assert '"knob/l2 & knob/start" is now 2 edges' in problem(model)[1]


@pytest.mark.parametrize("is_turned", [False, True])
def test_a_small_bend_is_named(is_turned: bool):
    """It is easily missed, and is why a fillet that looks easy can't be done."""

    def line(a: tuple[float, float], b: tuple[float, float]) -> Edge:
        return Edge.make_line(*((b, a) if is_turned else (a, b)))

    side = Edge.make_line((0, 0), (10, 0))
    others = {
        "square": line((0, 0), (0, 5)),
        "straight on": line((10, 0), (20, 0)),
        "back": line((10, 0), (0, 0.5)),
        "elsewhere": line((10, 1), (20, 1.5)),
    }
    assert bend_after(side, others.items()) == ""
    others["bent"] = line((10, 0), (20, 0.5))
    said = bend_after(side, others.items())
    assert '"bent" with a small bend, of 2.9 degrees' in said


@pytest.mark.parametrize(
    ("rise", "high", "size", "is_said"),
    [
        (1, 10, 1, True),
        (5, 10, 12, False),  # Too high for the part, and just as much without a bend.
    ],
)
def test_a_small_bend_is_said_where_it_matters(
    rise: float, high: float, size: float, is_said: bool
):
    model = ecad.new("Bent")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    outline = [(0, 0), (20, 0), (40, rise), (40, 30), (0, 30)]
    lines = sketch.path(outline, closed=True).shapes
    slab = part.extrude(sketch, high, name="Slab")
    part.fillet(f"{slab.side(lines[0])} & {slab.top}", size, name="Soft")
    assert ("with a small bend" in problem(model)[1]) == is_said


# Curves that end without a handle, as the pen makes them in a corner


SHARP = 2 * tan(pi / 4) + 2 * tan(TURN / 2) + (pi / 2 - TURN)
"""What the corners and curves of the arch take off when it gets smaller, for each
square millimeter."""


def rim(end: str) -> list[str]:
    return [f"arch/{side} & arch/{end}" for side in ("l1", "l2", "s1", "s2", "l3")]


def step_file(model: ecad.Model, folder: Any) -> float:
    """The volume that comes back from a STEP file."""
    [part] = model.rebuild().parts.values()
    export_step(part.shape, folder / "arch.step")
    back = import_step(folder / "arch.step")
    assert back.is_valid
    return volume(back)


@pytest.mark.parametrize("radius", [0.5, 2])
def test_the_rim_of_an_arch_without_handles(radius: float, tmp_path: Any):
    model, part, _ = new_arch(10)
    part.fillet(rim("top"), radius, name="Soft")
    # Each layer is the arch, but moved in by as much as the round leaves out there.
    lost = CORNER * radius**2 * (80 + 2 * CURVE)
    lost -= (5 / 3 - pi / 2) * radius**3 * SHARP
    assert size_of(model) == pytest.approx(ARCH * 10 - lost, abs=1e-3)
    assert step_file(model, tmp_path) == pytest.approx(ARCH * 10 - lost, abs=1e-3)
    # The names are those of an arch with handles.
    usual, other, _ = new_arch(10, handle=5)
    other.fillet(rim("top"), 0.5, name="Soft")
    assert usual.problems == []
    assert [it.name for it in part.faces] == [it.name for it in other.faces]


@pytest.mark.parametrize("kind", ["fillet", "chamfer"])
@pytest.mark.parametrize("edge", ["arch/p3", "arch/p5", "arch/bottom & arch/l2"])
@pytest.mark.parametrize("taper", [0, -4, 4])
def test_beside_a_curve_without_a_handle(
    taper: float, edge: str, kind: str, tmp_path: Any
):
    model, part, step = new_arch(10)
    if taper:
        step.taper = taper
    before = size_of(model)
    getattr(part, kind)(edge, 2)
    after = size_of(model)
    assert before - 60 < after < before
    # Beside a slanted side it is a bit less exact, also if the curve has handles.
    assert step_file(model, tmp_path) == pytest.approx(after, rel=1e-5)


def test_the_curve_itself_with_a_taper_says_why_not():
    model, part, step = new_arch(10)
    step.taper = 4
    part.fillet("arch/bottom & arch/s1", 0.5)
    assert "A curve ends here without a handle" in problem(model)[1]


@pytest.mark.parametrize("edge", ["block/top & hole/s1", "hole/p3"])
def test_a_hole_with_such_curves_all_the_way_through(edge: str, tmp_path: Any):
    """Open CASCADE works out its edges again, as other curves."""
    after: list[float] = []
    for deep in (None, 10):
        model = ecad.new("Test")
        part = model.add_part("Part")
        base = part.add_sketch("Base")
        base.rectangle(80, 80, at=(-20, -20))
        part.extrude(base, 10, name="Block")
        outline = part.add_sketch("Outline")
        arch(outline, 0)
        part.cut(outline, deep, name="Hole")
        part.fillet(edge, 1)
        after.append(size_of(model))
        assert step_file(model, tmp_path) == pytest.approx(after[-1], abs=1e-3)
    assert after[0] == pytest.approx(after[1], abs=1e-4)


def test_a_corner_of_such_a_curve_that_is_turned(tmp_path: Any):
    model, part, _ = new_arch(10)
    before = size_of(model)
    part.fillet("arch/p3", 1)
    upright = (before - size_of(model)) / 10
    model = ecad.new("Test")
    part = model.add_part("Part")
    outline = part.add_sketch("Outline", on="XZ")
    arch(outline, 0)
    part.revolve(outline, "Z", name="Arch")
    before = size_of(model)
    part.fillet("arch/p3", 1)
    # What is taken away there goes round at 40 mm from the axis.
    lost = before - size_of(model)
    assert lost == pytest.approx(upright * 2 * pi * 40, rel=0.02)
    assert step_file(model, tmp_path) == pytest.approx(before - lost, abs=0.01)


def test_a_bevel_along_such_a_curve_says_that_it_is_uneven():
    model, part, _ = new_arch(10)
    part.chamfer("arch/s1 & arch/top", 1)
    assert "makes that wider at one end than at the other" in problem(model)[1]


def test_a_curve_without_a_handle_that_gets_smaller():
    model, part, step = new_arch(10)
    step.end_size = 80
    before = size_of(model)
    part.fillet("arch/bottom & arch/l2", 0.5)
    assert size_of(model) < before


NO_ROOM = "arch/bottom & arch/s1"


def without_room() -> tuple[ecad.Model, Part]:
    """A shape where that edge can't be done with any size."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    tip = ecad.PathPoint(20, 40, ahead=(0, 12), behind=(0, -12), type="free")
    corners: list[Any] = [(0, 0), (40, 0), (40, 20), tip, (0, 20)]
    sketch.path(corners, closed=True)
    part.extrude(sketch, 10, name="Arch")
    return model, part


def test_where_a_curve_without_a_handle_leaves_no_room():
    model, part = without_room()
    part.chamfer(NO_ROOM, 2)
    where, message = problem(model)
    assert where == "chamfer-1/groups/item 1/edges/item 1"
    assert message == (
        'Open CASCADE can\'t bevel "arch/bottom & arch/s1" here. No size that was '
        "tried works. A curve ends here without a handle, or with a very short one, "
        "so it bends sharply."
    )


@pytest.mark.parametrize("is_backward", [False, True])
def test_which_way_a_curve_goes_where_it_has_no_handle(is_backward: bool):
    curve = Edge.make_bezier((0, 0), (0, 0), (8, 20), (20, 20))
    line = Edge.make_line((0, 0), (-8, -21))
    if is_backward:
        curve = Edge(TopoDS.Edge(curve.wrapped.Reversed()))
    assert 'into "next" with a small bend, of 0.95 degrees' in bend_after(
        curve, [("next", line)]
    )


def test_a_sketch_can_have_the_curve_after_such_a_fillet():
    _, part, _ = new_arch(10)
    part.fillet("arch/bottom & arch/l2", 2)
    above = part.add_sketch("Above", on="XY")
    curve = above.project("arch/s1 & arch/top")
    # Its own poles, although it ends a tiny bit differently by now.
    [before] = [it for it in new_arch(10)[1].edges if it.name == "arch/s1 & arch/top"]
    [after] = [it for it in part.edges if it.name == "arch/s1 & arch/top"]
    assert curve
    poles, usual = cubic(after.exact), cubic(before.exact)
    assert poles and usual
    for pole, other in zip(poles, usual, strict=True):
        assert (pole - other).length < 1e-4


def test_a_cut_through_the_next_side_after_such_a_fillet():
    """Its sides are free surfaces by then, and turn away from the cut halfway."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    front = part.add_sketch("Front", on="XZ")
    front.path([(0, 20), PathPoint(0, 40, ahead=(-25, 0))], closed=True)
    part.extrude(front, 50, back=50, name="Drop")
    whole = size_of(model)
    # A sharp corner, though both curves stand still where they meet.
    part.fillet("drop/p1", 0.2)
    drop = size_of(model)
    assert whole - 5 < drop < whole
    front.rectangle(100, 10, at=(-50, 60))
    square = part.add_sketch("Square", on="XY")
    square.rectangle(80, 80, at=(-40, -40))
    part.cut(square, up_to="next")
    assert size_of(model) == pytest.approx(drop * 0.2 + 100 * 10 * 100, rel=1e-5)


# What Open CASCADE only does another way


def blade() -> tuple[ecad.Model, Part]:
    """A round bar with both sides cut flat, down to a round foot."""
    model, part = disc(10, 18)
    sides = part.add_sketch("Sides", on="XZ")
    sides.rectangle(10, 20, at=(3, 4))
    sides.rectangle(10, 20, at=(-13, 4))
    part.cut(sides, name="Flat")
    return model, part


FEET = ["flat/p1", "flat/p6"]
RIMS = ["disc/o1 & flat/l1", "disc/o1 & flat/l5"]
TOP = "disc/top & flat/l6"


def test_edges_that_only_work_one_after_another():
    """The feet and rims of both sides at once are too much for Open CASCADE."""
    model, part = blade()
    for number, edges in enumerate(([FEET[0], RIMS[0]], [FEET[1], RIMS[1]], [TOP])):
        part.fillet(edges, 0.5, name=f"Soft {number}")
    expected = size_of(model)
    names = {re.sub(r"^soft-\d", "soft", face.name) for face in part.faces}

    picked = [*FEET, *RIMS, TOP]
    for edges in (picked, picked[::-1]):
        model, part = blade()
        part.fillet(edges, 0.5, name="Soft")
        assert size_of(model) == pytest.approx(expected, rel=1e-9)
        assert {face.name for face in part.faces} == names


def in_each_others_way() -> tuple[ecad.Model, Part]:
    """Only a short arc is between two edges, so the first one changes the second."""
    model, part = disc(10, 18)
    square = part.add_sketch("Square", on="disc/top")
    square.circle(40)
    square.rectangle(15, 15, at=(-7.5, -7.5))
    part.cut(square, 13, name="Square", areas=[square.area_at((18, 0))])
    return model, part


def test_edges_that_are_in_each_others_way_are_done_apart():
    model, part = in_each_others_way()
    edges = [f"disc/top & square-2/l{side}" for side in (1, 2)]
    steps = [part.fillet(edge, 0.5, name="Own") for edge in edges]
    apart = size_of(model)
    for step in reversed(steps):
        step.remove()
    for order in (edges, edges[::-1]):
        fillet = part.fillet(order, 0.5, name="Soft")
        assert size_of(model) == pytest.approx(apart, abs=0.01)
        assert {f"soft/side(disc/top+square-2/l{side})" for side in (1, 2)} <= {
            face.name for face in part.faces
        }
        fillet.remove()


@pytest.mark.usefixtures("only_as_it_is")
def test_edges_that_are_in_each_others_way_are_refused():
    model, part = in_each_others_way()
    for sides in ((1, 2), (2, 1)):
        edges = [f"disc/top & square-2/l{side}" for side in sides]
        fillet = part.fillet(edges, 0.5, name="Soft")
        assert "a step of its own after this one" in problem(model)[1]
        fillet.remove_edges(edges[1])
        own = part.fillet(edges[1], 0.5, name="Own")
        assert model.problems == []
        own.remove()
        fillet.remove()


def test_edges_that_only_work_in_one_direction():
    """The rounding goes all around the top of the blade. Which edge is picked decides
    which way Open CASCADE follows it, and it only gets there one way."""
    model, part = blade()
    part.fillet(FEET, 0.5, name="Feet")
    part.fillet([*RIMS, TOP], 0.5, name="Rims")
    before = size_of(model)
    names = [edge.name for edge in part.edges]
    upright = "rims/side(disc/o1+flat/l4)"
    found: list[tuple[float, set[str]]] = []
    # The curved end fails without another try, and the small corner beside it doesn't.
    for start in (f"disc/o1 & disc/top[near {upright}", f"disc/top & {upright}"):
        edge = next(name for name in names if name.startswith(start))
        fillet = part.fillet(edge, 0.3, name="End")
        found.append((size_of(model), {face.name for face in part.faces}))
        fillet.remove()
    (size, called), (usual_size, usual) = found
    around = 2 * 6 + 19  # mm, about
    assert before - size == pytest.approx(CORNER * 0.3**2 * around, rel=0.1)
    assert size == pytest.approx(usual_size, rel=1e-7)
    assert called == usual
