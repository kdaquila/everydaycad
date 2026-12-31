"""Edges of earlier parts as shapes of a sketch, which follow those parts."""

import math

import pytest
from build123d import Vector

import everydaycad as ecad
from everydaycad import format_types as ft
from everydaycad.api import Part, Sketch
from everydaycad.flat import Bent, Bow, Flat, Round, Straight, read_shapes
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


def test_a_round_edge_is_a_line_from_its_side(plate: Plate):
    side = plate.part.add_sketch("Side", on="XZ")
    line = side.project(plate.edge(plate.hole.circle_id))
    now = plate.shape(side, line)
    assert isinstance(now, Straight)
    assert (now.start, now.end) == (near(15 + 10j), near(25 + 10j))
    assert side.freedoms == []
    # It follows how wide the hole is, where it is, and how thick the plate is.
    plate.base.set_dimension(plate.hole.diameter_id, 16)
    plate.plate.resize(12)
    now = plate.shape(side, line)
    assert isinstance(now, Straight)
    assert (now.start, now.end) == (near(12 + 12j), near(28 + 12j))
    assert plate.model.problems == []


@pytest.mark.parametrize(
    ("start", "end", "low", "high"),
    [
        ((10, 0), (0, 10), 0, 10),  # a quarter
        ((0, -10), (0, 10), 0, 10),  # half, whose ends look like one place
        ((6, 8), (-10, 0), -10, 6),
        ((6, -8), (6, 8), 6, 10),
        ((6, 8), (6, -8), -10, 6),  # the long way round
    ],
)
def test_an_arc_from_its_side_is_as_long_as_it_looks(
    start: tuple[float, float], end: tuple[float, float], low: float, high: float
):
    model = ecad.new("Arc")
    part = model.add_part("Arc")
    outline = part.add_sketch("Outline")
    turn = math.atan2(end[1], end[0]) - math.atan2(start[1], start[0])
    arc = outline.arc(start, end, 10, long=turn % math.tau > math.pi + 1e-9)
    outline.path([arc.end, arc.start])
    solid = part.extrude(outline, 5, name="Solid")
    side = part.add_sketch("Side", on="XZ")
    side.project(f"{solid.id}/{arc.arc_id} & {solid.top}")
    [line] = side.data.shapes
    assert isinstance(line, ft.Line)
    places = side.places
    assert places[line.start] == pytest.approx((low, 5), abs=1e-6)
    assert places[line.end] == pytest.approx((high, 5), abs=1e-6)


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
    lean = plate.model.add_plane("Lean", toward_x=30)
    side = plate.part.add_sketch("Side", on=lean)
    with pytest.raises(SketchError, match=r"sketch\.quarters\(edge\)"):
        side.project(plate.edge(plate.hole.circle_id))
    with pytest.raises(SketchError, match="straight up"):
        plate.top.project(plate.edge("l1", "l2"))
    with pytest.raises(ValueError, match="isn't an edge"):
        plate.top.project(plate.plate.top)
    with pytest.raises(SketchError):
        plate.base.project(plate.edge("l1"))  # It would need itself first.
    side.remove()
    lean.remove()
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


# Conics


class Arch:
    """A block with a conic for its back, and a sketch on top of it."""

    def __init__(self, rho: float = 0.3) -> None:
        self.model = ecad.new("Arch")
        self.part = self.model.add_part("Arch")
        self.base = self.part.add_sketch("Base")
        self.bow = self.base.conic((60, 0), (0, 0), (20, 50), rho)
        self.base.path([self.bow.end, (0, -20), (60, -20), self.bow.start])
        self.arch = self.part.extrude(self.base, 10, name="Arch")
        self.edge = f"arch/{self.bow.conic_id} & {self.arch.top}"

    def sketch(self, name: str = "Top", on: str | None = None) -> Sketch:
        return self.part.add_sketch(name, on=on or self.arch.top)

    def shape(self, sketch: Sketch, id: str) -> Flat:
        result = self.model.rebuild().sketches[sketch.id]
        return read_shapes(result.flat.source, result.solved, guides=True)[id]

    def bow_in(self, sketch: Sketch, id: str) -> Bow:
        found = self.shape(sketch, id)
        assert isinstance(found, Bow)
        return found


def lies_along(part: Bow, whole: Flat) -> bool:
    places = [part.at(t / 8) for t in range(9)]
    return all(abs(whole.at(whole.nearest(at)) - at) < 1e-5 for at in places)


@pytest.mark.parametrize("rho", [0.02, 0.3, 0.5, 0.8, 0.98])
def test_a_conic_edge_becomes_a_conic(rho: float):
    arch = Arch(rho)
    top = arch.sketch()
    id = top.project(arch.edge)
    assert id == "k1"
    shape = top.shape(id)
    assert isinstance(shape, ft.Conic) and shape.rho == pytest.approx(rho, abs=1e-8)
    assert lies_along(arch.bow_in(top, id), arch.shape(arch.base, arch.bow.conic_id))
    assert top.freedoms == []
    assert check(arch.model.file) == []
    assert arch.model.problems == []


def test_a_step_on_a_conic_edge_survives_when_its_top_is_dragged():
    arch = Arch()
    top = arch.sketch()
    id = top.project(arch.edge)
    shape = top.shape(id)
    assert isinstance(shape, ft.Conic)
    top.path([shape.end, shape.start])
    lid = arch.part.extrude(top, 5, name="Lid")
    assert arch.model.problems == []
    # Past a parabola, which Open CASCADE has as another kind of curve, and back.
    for rho in (0.45, 0.5, 0.7, 0.2):
        arch.base.set_rho(arch.bow.conic_id, rho)
        assert arch.model.problems == []
        now = arch.bow_in(top, id)
        assert now.weight == pytest.approx(rho / (1 - rho), rel=1e-6)
        assert lies_along(now, arch.shape(arch.base, arch.bow.conic_id))
        assert lid.top in {name for face in arch.part.faces for name in face.names}
    [tall] = [
        it.id
        for it in arch.base.data.dimensions
        if arch.bow.corner in it.items and it.kind == "vertical"
    ]
    arch.base.set_dimension(tall, 70)
    assert arch.model.problems == []
    whole = arch.shape(arch.base, arch.bow.conic_id)
    assert lies_along(arch.bow_in(top, id), whole)


def test_a_projected_conic_cannot_be_changed_by_hand():
    arch = Arch()
    top = arch.sketch()
    id = top.project(arch.edge)
    before = to_text(arch.model.file)
    with pytest.raises(SketchError, match="is projected from"):
        top.set_rho(id, 0.6)
    assert to_text(arch.model.file) == before


@pytest.mark.parametrize("take_out", ["remove_constraint", "remove_items"])
def test_without_its_constraint_it_keeps_the_shape_that_it_had(take_out: str):
    arch = Arch()
    top = arch.sketch()
    id = top.project(arch.edge)
    arch.base.set_rho(arch.bow.conic_id, 0.7)
    getattr(top, take_out)("c1")
    assert arch.bow_in(top, id).weight == pytest.approx(0.7 / 0.3)
    plate = Plate()
    curve = plate.top.project(bent_plate(plate))
    plate.base.set_handle(plate.outline.shapes[2], "start", (10, 60))
    before = plate.shape(plate.top, curve).at(0.5)
    getattr(plate.top, take_out)("c1")
    assert plate.shape(plate.top, curve).at(0.5) == near(before)


def test_things_are_tied_to_a_projected_conic():
    arch = Arch()
    top = arch.sketch()
    id = top.project(arch.edge)
    point = top.point((30, 12))
    for size in [*top.dimensions]:
        top.remove_dimension(size)
    top.coincident(point, id)
    arch.base.set_rho(arch.bow.conic_id, 0.7)
    assert arch.model.problems == []
    result = arch.model.rebuild().sketches[top.id].solved
    at = complex(*result.points[point])
    now = arch.bow_in(top, id)
    assert abs(now.at(now.nearest(at)) - at) < 1e-6


def test_a_conic_is_seen_at_a_slant():
    arch = Arch()
    lean = arch.part.add_plane("Lean", toward_x=35, toward_y=20)
    sketch = arch.part.add_sketch("Slanted", on=lean)
    id = sketch.project(arch.edge)
    now = arch.bow_in(sketch, id)
    assert now.weight == pytest.approx(0.3 / 0.7)
    plane = arch.model.rebuild().places[sketch.id].plane
    whole = arch.shape(arch.base, arch.bow.conic_id)
    for t in (0, 0.2, 0.5, 0.9, 1):
        way = Vector(whole.at(t).real, whole.at(t).imag, 10) - plane.origin
        at = complex(way.dot(plane.x_dir), way.dot(plane.y_dir))
        assert abs(now.at(now.nearest(at)) - at) < 1e-5
    side = arch.sketch("Side", on="XZ")
    assert isinstance(arch.shape(side, side.project(arch.edge)), Straight)


@pytest.mark.parametrize("rho", [0.3, 0.5, 0.9])
def test_a_conic_that_is_cut_short(rho: float):
    arch = Arch(rho)
    cutter = arch.part.add_sketch("Cutter")
    cutter.rectangle(25, 200, at=(50, 0))
    arch.part.cut(cutter, 30, name="Cut")
    assert arch.model.problems == []
    top = arch.sketch()
    id = top.project(arch.edge)
    whole = arch.shape(arch.base, arch.bow.conic_id)
    part = arch.bow_in(top, id)
    assert lies_along(part, whole)
    assert {part.start.real, part.end.real} == {0, 50}
    arch.base.set_rho(arch.bow.conic_id, 0.6)
    assert arch.model.problems == []
    whole = arch.shape(arch.base, arch.bow.conic_id)
    assert lies_along(arch.bow_in(top, id), whole)


@pytest.mark.parametrize("rho", [0.05, 0.5, 0.95])
@pytest.mark.parametrize("rise", [0, 5])
def test_where_a_step_cuts_across_the_wall_of_a_conic(rho: float, rise: float):
    arch = Arch(rho)
    side = arch.sketch("Side", on="XZ")
    side.path([(-9, 3), (99, 3 + rise), (99, 30), (-9, 30)], closed=True)
    arch.part.cut(side, 99, back=99, name="Cut")
    [edge] = [it for it in arch.part.edges if "cut/" in it.name and "/k1" in it.name]
    above = arch.sketch("Above", on="XY")
    id = above.project(edge)
    whole = arch.shape(arch.base, arch.bow.conic_id)
    assert arch.model.problems == []
    assert lies_along(arch.bow_in(above, id), whole)


def test_a_wall_along_a_curve_that_is_cut_across_is_no_conic(plate: Plate):
    bent_plate(plate)
    side = plate.part.add_sketch("Side", on="XZ")
    side.path([(-9, 3), (99, 8), (99, 30), (-9, 30)], closed=True)
    plate.part.cut(side, 199, back=199, name="Cut")
    [edge] = [it for it in plate.part.edges if "cut/" in it.name and "/l3" in it.name]
    above = plate.model.add_sketch("Above", on="XY")
    with pytest.raises(SketchError, match="kind of curve"):
        above.project(edge)


def test_a_parabola_stays_a_conic_when_its_block_is_rounded():
    arch = Arch(0.5)
    top = arch.sketch("Above", on="XY")
    id = top.project(arch.edge)
    top.remove()
    arch.part.fillet(f"arch/{arch.bow.conic_id} & {arch.arch.bottom}", 1)
    late = arch.sketch("Late")
    id = late.project(arch.edge)
    whole = arch.shape(arch.base, arch.bow.conic_id)
    for rho in (0.5, 0.6):
        arch.base.set_rho(arch.bow.conic_id, rho)
        assert arch.model.problems == []
        whole = arch.shape(arch.base, arch.bow.conic_id)
        assert lies_along(arch.bow_in(late, id), whole)


def test_a_curve_that_happens_to_be_a_parabola_stays_a_curve(plate: Plate):
    side = plate.outline.shapes[2]
    plate.base.bend(side)
    plate.base.set_handle(side, "start", (-80 / 3, 20))
    plate.base.set_handle(side, "end", (80 / 3, 20))
    curve = plate.top.project(plate.edge(side))
    assert isinstance(plate.shape(plate.top, curve), Bent)
    plate.base.set_handle(side, "end", (10, 30))
    assert plate.model.problems == []


def test_what_was_projected_as_a_curve_from_a_parabola_still_works():
    arch = Arch(0.5)
    top = arch.sketch()
    points = [ft.Point(id=f"p{n}", at=at) for n, at in ((1, (60, 0)), (2, (0, 0)))]
    top.data.points += points
    top.data.shapes.append(ft.Curve(id="s1", kind="curve", start="p1", end="p2"))
    top.data.constraints.append(
        ft.PairConstraint(id="c1", kind="projected", items=("s1", arch.edge))
    )
    assert arch.model.problems == []
    now = arch.shape(top, "s1")
    assert isinstance(now, Bent)
    whole = arch.shape(arch.base, arch.bow.conic_id)
    assert all(abs(whole.at(whole.nearest(now.at(t))) - now.at(t)) < 1e-5 for t in T)


T = (0, 0.1, 0.4, 0.5, 0.8, 1)


def test_the_mirror_image_of_a_projected_conic_follows_too():
    arch = Arch()
    top = arch.sketch()
    id = top.project(arch.edge)
    [line] = top.path([(70, -20), (70, 60)]).shapes
    [image] = top.mirror([id], line)
    arch.base.set_rho(arch.bow.conic_id, 0.7)
    assert arch.model.problems == []
    weights = [arch.bow_in(top, each).weight for each in (id, image)]
    assert weights == [pytest.approx(0.7 / 0.3)] * 2
    with pytest.raises(SketchError, match="k2 mirrors k1, which is projected"):
        top.set_rho(image, 0.4)


# Round edges that look like ellipses


def test_part_of_a_circle_at_a_slant_becomes_a_conic(plate: Plate):
    plate.part.fillet(plate.edge("l2", "l3"), 6, name="Round")
    plate.model.set_variable("lean", 40)
    lean = plate.part.add_plane("Lean", toward_x="lean")
    sketch = plate.part.add_sketch("Slanted", on=lean)
    arc = sketch.project(edge_between(plate, "round", "top"))
    now = plate.shape(sketch, arc)
    assert isinstance(now, Bow)
    # A quarter of a circle has this one, however it is seen.
    assert now.weight == pytest.approx(math.sqrt(0.5))
    assert plate.model.problems == []
    # Also once the sketch lies flat, where it is an arc again.
    plate.model.set_variable("lean", 0)
    assert plate.model.problems == []
    now = plate.shape(sketch, arc)
    assert isinstance(now, Bow) and now.weight == pytest.approx(math.sqrt(0.5))
    assert abs(now.at(0.5) - (74 + 44j)) == pytest.approx(6)


def test_part_of_an_ellipse_becomes_a_conic():
    model = ecad.new("Pin")
    part = model.add_part("Pin")
    base = part.add_sketch("Base")
    arc = base.arc((10, 0), (0, 10), 10)
    base.path([arc.end, (0, 0), arc.start])
    part.extrude(base, 30, name="Pin")
    side = part.add_sketch("Side", on="XZ")
    side.path([(-20, 10), (20, 20), (20, 40), (-20, 40)], closed=True)
    part.cut(side, 40, back=40, name="Cut")
    assert model.problems == []
    [edge] = [it for it in part.edges if "pin/a1" in it.name and "cut/" in it.name]
    flat = model.add_sketch("Flat", on="XY")
    lean = model.add_sketch(
        "Lean", on=next(f.name for f in part.faces if "cut/l1" in f.name)
    )
    # From above it is the circle again.
    for sketch in (flat, lean):
        id = sketch.project(edge)
        result = model.rebuild().sketches[sketch.id]
        now = read_shapes(result.flat.source, result.solved)[id]
        assert isinstance(now, Bow)
        assert now.weight == pytest.approx(math.sqrt(0.5))
        assert sketch.freedoms == []


# Whole faces


def test_a_whole_face_comes_in_with_its_holes_and_follows(plate: Plate):
    ids = plate.top.project_face(plate.plate.top)
    kinds = sorted(it.kind for it in plate.top.data.shapes if it.id in ids)
    assert kinds == ["circle", "line", "line", "line", "line"]
    assert plate.top.freedoms == []
    raised = plate.part.extrude(plate.top, 3, name="Raised")
    before = plate.part.volume
    assert before == pytest.approx((80 * 50 - 25 * math.pi) * 13, rel=1e-6)
    plate.model.set_variable("wide", 100)
    assert plate.model.problems == []
    # Only one side of the plate gets longer.
    assert plate.part.volume == pytest.approx((4500 - 25 * math.pi) * 13, rel=1e-6)
    # It is about how the face was before the sketch, not what came after it.
    assert plate.part.face(raised.top)
    with pytest.raises(SketchError, match="in this sketch already"):
        plate.top.project_face("plate/top")


def test_only_what_is_missing_of_a_face_is_added(plate: Plate):
    line = plate.top.project(plate.edge("l1"))
    ids = plate.top.project_face("plate/top")
    assert len(ids) == 4
    assert line not in ids


def test_a_face_is_taken_as_it_was_before_the_sketch(plate: Plate):
    small = plate.part.add_sketch("Small", on=plate.plate.top)
    small.circle(6, at=(60, 30))
    plate.part.cut(small, 4, name="Pocket")
    plate.part.chamfer(plate.edge(plate.hole.circle_id), 1)
    plate.part.fillet(plate.edge("l1"), 2)
    ids = plate.top.project_face("plate/top")
    assert len(ids) == 5
    assert plate.model.problems == []


def test_a_face_comes_in_whole_or_not_at_all(plate: Plate):
    side = plate.part.add_sketch("Side", on="XZ")
    before = side.data.model_copy(deep=True)
    # Two of the four edges are seen as points from there.
    with pytest.raises(SketchError, match="can't have 2 of these 5 edges") as error:
        side.project_face("plate/top")
    assert plate.edge("l2") in str(error.value)
    assert plate.edge("l1") not in str(error.value)
    assert side.data == before


def test_a_face_without_edges_or_made_later_says_so(plate: Plate):
    part = plate.model.add_part("Ball")
    half = part.add_sketch("Half", on="XZ")
    straight = half.path([(0, -5), (0, 5)])
    low, high = straight.points
    half.arc(low, high, 5)
    part.revolve(half, "Z", name="Ball")
    sketch = part.add_sketch("On ball")
    [face] = part.faces
    with pytest.raises(SketchError, match="no edges around"):
        sketch.project_face(face)
    raised = plate.part.add_sketch("Rise", on=plate.plate.top)
    raised.circle(3, at=(50, 30))
    pin = plate.part.extrude(raised, 3, name="Pin")
    with pytest.raises(LookupError):
        plate.top.project_face(pin.top)


def test_a_crowded_face_comes_in_too():
    model = ecad.new("Sieve")
    part = model.add_part("Sieve")
    outline = part.add_sketch("Outline")
    outline.rectangle(60, 60)
    for x in range(5):
        for y in range(5):
            outline.circle(4, at=(10 + 10 * x, 10 + 10 * y))
    sieve = part.extrude(outline, 2, name="Sieve")
    sketch = part.add_sketch("On top", on=sieve.top)
    assert len(sketch.project_face(sieve.top)) == 29
    assert model.problems == []


def test_a_face_of_a_copy_is_that_of_the_finished_part(plate: Plate):
    copy = plate.model.insert_part(plate.part, name="Copy")
    top = copy.called(plate.plate.top)
    lid = plate.model.add_part("Lid")
    sketch = lid.add_sketch("On copy", on=top)
    small = plate.part.add_sketch("Small", on=plate.plate.top)
    small.circle(6, at=(60, 30))
    plate.part.cut(small, 4, name="Late")
    assert len(sketch.project_face(top)) == 6
    lid.extrude(sketch, 3, name="Lid")
    assert lid.volume == pytest.approx(copy.face(top).area * 3)


def test_an_edge_with_another_name_by_now_does_not_come_in_twice():
    model = ecad.new("Plate")
    model.set_variable("long", 50)
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline")
    outline.rectangle(80, 50)
    plate = part.extrude(outline, 10, name="Plate")
    groove = part.add_sketch("Groove", on=plate.top)
    groove.rectangle(10, "long", at=(35, 0))
    part.cut(groove, 3, name="Groove")
    sketch = model.add_part("Lid").add_sketch("Lid")
    sketch.project_face("plate/top[near plate/l2]")
    model.set_variable("long", 40)  # Now the top is in one piece.
    edges = [rule.items[1] for rule in sketch.data.constraints]
    assert "plate/l3 & plate/top[near plate/l2]" in edges
    sketch.project_face(plate.top)
    edges = [rule.items[1] for rule in sketch.data.constraints]
    assert "plate/l3 & plate/top" not in edges
