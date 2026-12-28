"""Edges of earlier parts as shapes of a sketch, which follow those parts."""

import math

import pytest

import everydaycad as ecad
from everydaycad import format_types as ft
from everydaycad.api import Part, Sketch
from everydaycad.flat import Bent, Flat, Round, Straight, read_shapes
from everydaycad.format import check, parse, to_text
from everydaycad.merge import merge
from everydaycad.relations import SketchError


class Plate:
    """A plate with a hole in it and a bent side, and a sketch on top."""

    def __init__(self) -> None:
        self.model = ecad.new("Plate")
        self.model.set_variable("wide", 80)
        self.part: Part = self.model.add_part("Plate")
        base = self.part.add_sketch("Base")
        self.outline = base.path([(0, 0), (80, 0), (80, 50), (0, 50)], closed=True)
        base.horizontal(self.outline.shapes[0])
        base.dimension(self.outline.shapes[0], value="wide")
        self.hole = base.circle(10, at=(20, 20))
        self.base = base
        self.plate = self.part.extrude(base, 10, name="Plate")
        self.top: Sketch = self.part.add_sketch("Top", on=self.plate.top)

    def edge(self, item: str, face: str = "top") -> str:
        return f"plate/{item} & plate/{face}"

    def shape(self, sketch: Sketch, id: str) -> Flat:
        """As it is built."""
        built = self.model.rebuild()
        result = built.sketches[sketch.id]
        return read_shapes(result.flat.source, result.solved)[id]


@pytest.fixture
def plate() -> Plate:
    return Plate()


def near(at: complex) -> object:
    return pytest.approx(at, abs=1e-4)


def test_a_straight_edge_becomes_a_line_that_follows(plate: Plate):
    line = plate.top.project(plate.edge("l1"))
    assert line == "l1"
    now = plate.shape(plate.top, line)
    assert isinstance(now, Straight)
    assert (now.start, now.end) == (near(0), near(80))
    assert plate.top.freedoms == []
    assert check(plate.model.file) == []

    plate.model.set_variable("wide", 100)
    now = plate.shape(plate.top, line)
    assert abs(now.at(1) - now.at(0)) == pytest.approx(100)
    assert plate.model.problems == []


def test_a_round_edge_becomes_a_circle_with_its_size(plate: Plate):
    circle = plate.top.project(plate.edge(plate.hole.circle_id))
    now = plate.shape(plate.top, circle)
    assert isinstance(now, Round)
    assert (now.center, now.radius) == (near(20 + 20j), pytest.approx(5))
    plate.base.set_dimension(plate.hole.diameter_id, 16)
    now = plate.shape(plate.top, circle)
    assert isinstance(now, Round) and now.radius == pytest.approx(8)
    assert plate.top.freedoms == []


def test_edges_close_off_an_area_together(plate: Plate):
    edges = [plate.edge(id) for id in plate.outline.shapes]
    assert len(plate.top.project(edges)) == 4
    [area] = plate.top.areas
    assert area.size == pytest.approx(4000)
    lid = plate.part.extrude(plate.top, 5, name="Plate add")
    assert plate.model.problems == []
    plate.model.set_variable("wide", 100)
    assert plate.model.problems == []
    assert lid.top in {name for face in plate.part.faces for name in face.names}


def test_an_arc_goes_counter_clockwise_whichever_way_the_edge_runs(plate: Plate):
    plate.part.fillet(plate.edge("l2", "l3"), 6, name="Round")
    top = plate.part.add_sketch("Late", on=plate.plate.top)
    under = plate.part.add_sketch("Under", on=plate.plate.bottom)
    for sketch, face in ((top, "top"), (under, "bottom")):
        arc = sketch.project(edge_between(plate, "round", face))
        now = plate.shape(sketch, arc)
        assert isinstance(now, Round)
        assert now.radius == pytest.approx(6)
        assert now.turn == pytest.approx(3.14159265 / 2, abs=1e-4)
        assert sketch.freedoms == []


def edge_between(plate: Plate, step: str, face: str) -> str:
    return next(
        edge.name
        for edge in plate.part.edges
        if f"{step}/" in edge.name and f"plate/{face}" in edge.name and edge.radius
    )


def bent_plate(plate: Plate) -> str:
    plate.base.bend(plate.outline.shapes[2])
    plate.base.set_handle(plate.outline.shapes[2], "start", (0, 30))
    plate.base.set_handle(plate.outline.shapes[2], "end", (0, 20))
    return plate.edge(plate.outline.shapes[2])


def test_a_curved_edge_becomes_a_curve_that_follows(plate: Plate):
    curve = plate.top.project(bent_plate(plate))
    now = plate.shape(plate.top, curve)
    assert isinstance(now, Bent)
    assert now.at(0.5).imag > 60
    plate.base.set_handle(plate.outline.shapes[2], "start", (10, 60))
    later = plate.shape(plate.top, curve)
    assert later.at(0.5).imag > now.at(0.5).imag + 5
    there = plate.shape(plate.base, plate.outline.shapes[2])
    ends = {round(later.at(0.5).real, 3), round(later.at(0.5).imag, 3)}
    assert ends == {round(there.at(0.5).real, 3), round(there.at(0.5).imag, 3)}
    with pytest.raises(SketchError, match="is projected from"):
        plate.top.set_handle(curve, "start", (5, 5))


def test_a_curve_can_be_seen_from_the_other_side(plate: Plate):
    edge = bent_plate(plate)
    under = plate.model.add_sketch("Under", on="XY")
    ids = under.project([edge, plate.edge("l1")])
    assert [type(plate.shape(under, id)) for id in ids] == [Bent, Straight]


def test_what_cannot_be_projected_says_why(plate: Plate):
    before = to_text(plate.model.file)
    side = plate.part.add_sketch("Side", on="XZ")
    with pytest.raises(SketchError, match="isn't round"):
        side.project(plate.edge(plate.hole.circle_id))
    with pytest.raises(SketchError, match="straight up"):
        plate.top.project(plate.edge("l1", "l2"))
    with pytest.raises(ValueError, match="isn't an edge"):
        plate.top.project(plate.plate.top)
    with pytest.raises(SketchError):
        plate.base.project(plate.edge("l1"))  # It would need itself first.
    side.remove()
    plate.top.project(plate.edge("l1"))
    with pytest.raises(SketchError, match="already"):
        plate.top.project(plate.edge("l1"))
    plate.top.remove_items("l1")
    assert to_text(plate.model.file) == before


def test_a_lost_edge_is_flagged_and_the_circle_stays(plate: Plate):
    circle = plate.top.project(plate.edge(plate.hole.circle_id))
    plate.base.remove_items(plate.hole.circle_id)
    [problem] = plate.model.problems
    assert problem.where.endswith("steps/top/constraints/c1")
    now = plate.shape(plate.top, circle)
    assert isinstance(now, Round)
    assert (now.center, now.radius) == (near(20 + 20j), pytest.approx(5))


def test_an_edge_that_got_another_shape_is_flagged(plate: Plate):
    plate.top.project(plate.edge(plate.outline.shapes[2]))
    bent_plate(plate)
    [problem] = plate.model.problems
    assert "another shape" in problem.message
    result = plate.model.rebuild().sketches["top"]
    assert result.solved.points["p1"] == pytest.approx((0, 50))


def test_a_trimmed_edge_stays_on_its_line(plate: Plate):
    line = plate.top.project(plate.edge("l1"))
    circle = plate.top.project(plate.edge(plate.hole.circle_id))
    plate.top.path([(50, -10), (50, 10)])
    plate.top.path([(20, 0), (20, 45)])
    plate.top.trim(line, at=(70, 0))
    plate.top.trim(circle, at=(15, 20))
    kinds = [(it.kind, *it.items) for it in plate.top.constraints.values()]
    assert ("coincident", line, plate.edge("l1")) in kinds
    assert ("equal", circle, plate.edge(plate.hole.circle_id)) in kinds
    assert not any(kind == "projected" for kind, *_ in kinds)
    plate.base.set_dimension(plate.hole.diameter_id, 14)
    arc = plate.shape(plate.top, circle)
    assert isinstance(arc, Round) and arc.radius == pytest.approx(7)
    assert plate.model.problems == []


def test_both_halves_of_a_trimmed_edge_follow_it(plate: Plate):
    line = plate.top.project(plate.edge("l3"))
    plate.top.path([(30, 40), (30, 60)])
    plate.top.path([(50, 40), (50, 60)])
    left = plate.top.trim(line, at=(40, 50)).shapes
    assert len(left) == 2
    for point in plate.outline.points[2:]:
        x, _ = next(it.at for it in plate.base.data.points if it.id == point)
        plate.base.drag(point, (x, 70))
    for each in left:
        now = plate.shape(plate.top, each)
        assert (now.at(0).imag, now.at(1).imag) == (near(70), near(70))
    assert plate.model.problems == []


def test_an_edge_is_the_same_whichever_face_comes_first(plate: Plate):
    a, b = plate.edge("l1").split(" & ")
    plate.top.project(f"{a} & {b}")
    with pytest.raises(SketchError, match="already"):
        plate.top.project(f"{b} & {a}")


def test_it_goes_on_by_itself_without_its_constraint(plate: Plate):
    line = plate.top.project(plate.edge("l1"))
    [rule] = plate.top.constraints
    plate.top.remove_constraint(rule)
    assert len(plate.top.freedoms) == 4
    plate.top.drag(line, (40, 20))
    assert plate.shape(plate.top, line).at(0.5).imag == pytest.approx(20)


def test_two_versions_can_both_project(plate: Plate):
    base, _ = parse(to_text(plate.model.file))
    mine, theirs = Plate(), Plate()
    mine.top.project(mine.edge("l1"))
    theirs.top.project(theirs.edge("l3"))
    merged, conflicts = merge(base, mine.model.file, theirs.model.file)
    assert merged and not conflicts
    sketch = next(s for s in merged.documents[0].steps if s.id == "top")
    assert isinstance(sketch, ft.Sketch) and len(sketch.shapes) == 2
    assert check(merged) == []


def test_edges_follow_a_part_that_gets_another_name(plate: Plate):
    line = plate.top.project(plate.edge("l1"))
    copy = plate.model.documents["plate"].duplicate("Again")
    assert plate.model.problems == []
    again = copy.steps["top-2"]
    assert isinstance(again, Sketch)
    [rule] = again.constraints.values()
    assert "plate-2/" in rule.items[1]
    assert line in {shape.id for shape in again.data.shapes}


def test_a_moved_part_is_projected_where_it_was_drawn(plate: Plate):
    plate.part.move((30, 5, 7))
    plate.part.turn(40, around="Z")
    edges = [plate.edge("l1"), plate.edge(plate.hole.circle_id)]
    line, circle = plate.top.project(edges)
    on_edge = plate.shape(plate.top, line)
    assert (on_edge.at(0), on_edge.at(1)) == (near(0), near(80))
    # What is measured on it is somewhere else, but it is the same edge.
    [arc] = plate.top.project([plate.part.edge(plate.edge("l3"))])
    assert plate.shape(plate.top, arc).at(0.5) == near(40 + 50j)

    before = plate.top.data.model_dump()
    plate.part.move((-10, 0, 0))
    plate.part.turn(90, around="X")
    round_edge = plate.shape(plate.top, circle)
    assert isinstance(round_edge, Round) and round_edge.center == near(20 + 20j)
    assert plate.top.data.model_dump() == before
    assert plate.model.problems == []


def cut_disc(wide: float, at: tuple[float, float] = (0, 0)) -> tuple[ecad.Model, Part]:
    """A disc of 40 across, with a slot from its middle out through the right side."""
    model = ecad.new("Test")
    part = model.add_part("Disc")
    outline = part.add_sketch("Outline")
    outline.circle(40, at=at)
    part.extrude(outline, 8, name="Disc")
    slot = part.add_sketch("Slot outline", on="disc/top")
    slot.rectangle(30, wide, at=(at[0], at[1] - wide / 2))
    part.cut(slot, 3, name="Slot")
    return model, part


# The arc at the bottom of the slot goes from 0.1 to 176 degrees round, and the one that
# is left of the rim is the rest of the circle.
@pytest.mark.parametrize("wide", [0.05, 7, 10, 24, 39.97])
@pytest.mark.parametrize("face", ["slot/bottom", "disc/top"])
def test_an_arc_lies_on_its_edge_whatever_its_size(wide: float, face: str):
    at = (0, 0) if wide in (7, 10, 24) else (1 / 3, -2 / 7)
    model, part = cut_disc(wide, at)
    traced = part.add_sketch("Traced", on="slot/bottom")
    arc = traced.project(f"disc/o1 & {face}")
    assert model.problems == []
    result = model.rebuild().sketches[traced.id]
    now = read_shapes(result.flat.source, result.solved)[arc]
    assert isinstance(now, Round)
    exactly = 1e-9
    assert now.radius == pytest.approx(20, abs=exactly)
    middle = complex(*at)
    corner = complex(math.sqrt(20**2 - (wide / 2) ** 2), wide / 2)
    ends = [middle + corner.conjugate(), middle + corner]
    if face == "disc/top":
        ends.reverse()
    assert [now.at(0), now.at(1)] == pytest.approx(ends, abs=exactly)
    slot = 2 * math.asin(wide / 40)
    turn = slot if face == "slot/bottom" else math.tau - slot
    assert now.turn == pytest.approx(turn, abs=exactly)


def test_what_really_clashes_with_a_projected_arc_is_still_said():
    model, part = cut_disc(7)
    traced = part.add_sketch("Traced", on="slot/bottom")
    arc = traced.project("disc/o1 & slot/bottom")
    with pytest.raises(SketchError, match="clash with c1"):
        traced.dimension(arc, value=20.00001, kind="radius")
    assert model.problems == []
    size = ft.Dimension(id="d1", kind="radius", items=[arc], value=20.00001)
    traced.data.dimensions.append(size)
    [problem] = model.problems
    assert "can't all be true at once" in problem.message
    assert "d1" in problem.message
