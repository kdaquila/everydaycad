"""Sketches that are tied to points and lines of earlier sketches."""

from pathlib import Path

import pytest

import everydaycad as ecad
from everydaycad import format_types as ft
from everydaycad import since
from everydaycad.api import Part, Sketch
from everydaycad.flat import Bent, Bow, Flat, Round, Straight, read_shapes
from everydaycad.format import check, parse, to_text
from everydaycad.merge import merge
from everydaycad.outside import Fixed
from everydaycad.places import lifted
from everydaycad.relations import SketchError


def near(at: complex | float) -> object:
    return pytest.approx(at, abs=1e-6)


def shape(sketch: Sketch, id: str) -> Flat:
    """As it is built."""
    result = sketch._model.rebuild().sketches[sketch.id]
    return read_shapes(result.flat.source, result.solved, guides=True)[id]


class Hood:
    """A round sketch, and a square one above it, to loft between."""

    def __init__(self) -> None:
        self.model = ecad.new("Hood")
        self.part: Part = self.model.add_part("Hood")
        self.below = self.part.add_sketch("Below")
        self.circle = self.below.circle(40, at=(5, 3))
        high = self.part.add_plane("High", offset=30)
        self.above = self.part.add_sketch("Above", on=high)

    def square(self) -> list[str]:
        """Level lines that aren't tied to anything yet."""
        ends = [(-12, -9), (19, -9), (19, 14), (-12, 14)]
        lines = self.above.path(ends, closed=True).shapes
        for line, level in zip(lines, ("horizontal", "vertical") * 2, strict=True):
            getattr(self.above, level)(line)
        return lines


@pytest.fixture
def hood() -> Hood:
    return Hood()


def test_a_square_stays_around_a_circle_and_the_loft_follows(hood: Hood):
    rim = hood.below.line_name(hood.circle.circle_id)
    for line in hood.square():
        hood.above.tangent(line, rim)
    assert hood.above.freedoms == []
    hood.part.loft([hood.below, hood.above])
    assert hood.part.size[:2] == (near(40), near(40))

    hood.below.set_dimension(hood.circle.diameter_id, 60)
    assert hood.model.problems == []
    assert hood.part.size[:2] == (near(60), near(60))
    corners = {(round(x, 6), round(y, 6)) for x, y in hood.above.places.values()}
    assert corners == {(-25, -27), (35, -27), (35, 33), (-25, 33)}


# What it sees


class Drawn:
    """One of each shape in a sketch, and the edges of a solid that lie along them."""

    def __init__(self) -> None:
        self.model = ecad.new("Drawn")
        self.part = self.model.add_part("Drawn")
        slanted = self.part.add_plane("Slanted", toward_x=20, toward_y=-35, offset=4)
        self.sketch = sketch = self.part.add_sketch("Lines", on=slanted)
        bent = ecad.PathPoint(40, 25, ahead=(-9, 12), behind=(4, -9), type="free")
        path = sketch.path([(30, 0), bent, (0, 30), (0, 0)])
        bow = sketch.conic(path.points[3], path.points[0], (15, -14), 0.4)
        arc = sketch.arc((60, 0), (70, 5), 9)
        sketch.path([arc.start, arc.end])
        half = sketch.arc((90, 0), (70, 20), 18, long=True)
        sketch.path([half.start, half.end])
        circle = sketch.circle(8, at=(12, 12))
        self.shapes = [*path.shapes, bow.conic_id, arc.arc_id, half.arc_id]
        self.shapes.append(circle.circle_id)
        self.solid = self.part.extrude(sketch, 5, name="Solid")

    def seen(self, on: str, name: str, *, whole: bool) -> Fixed | str:
        """How a sketch on this plane sees it, or why it doesn't."""
        sketch = self.part.add_sketch("Looking", on=on)
        name += "|whole" if whole else ""
        rule = ft.PairConstraint(id="c1", kind="coincident", items=("origin", name))
        sketch.data.constraints.append(rule)
        built = self.model.rebuild()
        why = [it.message for it in built.problems if f"{sketch.id}/" in it.where]
        found = built.places[sketch.id].outside.get(name)
        sketch.remove()
        return found or why[0]


@pytest.fixture(scope="module")
def drawn() -> Drawn:
    return Drawn()


@pytest.mark.parametrize("on", ["own", "XY", "XZ", "leaning", "along"])
def test_a_shape_is_seen_as_an_edge_along_it_is(drawn: Drawn, on: str):
    """For constraints and dimensions, and for projecting all of it."""
    if on == "own":
        on = drawn.sketch.on
    elif on == "leaning":
        on = drawn.part.add_plane("Leaning", toward_x=8, toward_y=50).plane
    elif on == "along":  # One that some lines run along, and others go through.
        line = drawn.sketch.line_name(drawn.shapes[2])
        on = drawn.part.add_plane("Along", on=line, toward_x=40).plane
    kinds = set[str]()
    for id in drawn.shapes:
        for whole in (False, True):
            ours = drawn.seen(on, drawn.sketch.line_name(id), whole=whole)
            edge = drawn.seen(on, f"solid/{id} & solid/bottom", whole=whole)
            if isinstance(ours, str) or isinstance(edge, str):
                assert isinstance(ours, str) and isinstance(edge, str)
                if whole:
                    assert ours == edge
                kinds.add("no")
                continue
            for a, b in zip(ours.points, edge.points, strict=True):
                assert a == (near(b[0]), near(b[1]))
            assert (ours.radius is None) == (edge.radius is None)
            assert (ours.radius or 0) == near(edge.radius or 0)
            assert (ours.rho or 0) == near(edge.rho or 0)
            kinds.add("yes")
    assert "yes" in kinds


def test_a_point_is_seen_from_straight_above(drawn: Drawn):
    end = drawn.sketch.data.points[1]
    seen = drawn.seen("XY", drawn.sketch.point_name(end.id), whole=False)
    assert isinstance(seen, Fixed) and seen.is_point
    plane = drawn.model.rebuild().sketches[drawn.sketch.id].plane
    there = lifted(plane, end.at, 0)
    assert seen.points[0] == (near(there.X), near(there.Y))


# Constraints and dimensions


class Guides:
    """A sketch with a point, a line, a circle and an arc, and a loose one above it."""

    def __init__(self) -> None:
        self.model = ecad.new("Guides")
        self.part = self.model.add_part("Part")
        self.under = under = self.part.add_sketch("Under")
        self.point = under.point_name(under.point((3, 40)))
        line = under.path([(0, 0), (40, 10)])
        self.line = under.line_name(line.shapes[0])
        self.start = under.point_name(line.points[0])
        self.circle = under.line_name(under.circle(12, at=(60, 5)).circle_id)
        arc = under.arc((90, 0), (100, 10), 10)
        self.arc = under.line_name(arc.arc_id)
        high = self.part.add_plane("High", offset=10)
        self.top = top = self.part.add_sketch("Top", on=high)
        own = top.path([(2, 20), (35, 24)])
        self.own_line, (self.p, self.q) = own.shapes[0], own.points
        ring = top.circle(9, at=(62, 30))
        for size in list(top.dimensions):
            top.remove_dimension(size)
        self.own_circle, self.center = ring.circle_id, ring.center

    def at(self, id: str) -> complex:
        return complex(*self.top.places[id])


def off_line(at: complex) -> float:
    way = complex(40, 10)
    return abs((at * way.conjugate()).imag) / abs(way)


def test_every_constraint_can_use_them():
    it = Guides()
    it.top.coincident(it.p, it.point)
    assert it.at(it.p) == near(3 + 40j)
    it.top.coincident(it.q, it.line)
    assert off_line(it.at(it.q)) == near(0)

    it = Guides()
    it.top.midpoint(it.p, it.line)
    assert it.at(it.p) == near(20 + 5j)

    it = Guides()
    it.top.parallel(it.own_line, it.line)
    assert ((it.at(it.q) - it.at(it.p)) / (4 + 1j)).imag == near(0)
    it.top.equal(it.own_line, it.line)
    assert abs(it.at(it.q) - it.at(it.p)) == near(abs(40 + 10j))

    it = Guides()
    it.top.perpendicular(it.own_line, it.line)
    assert ((it.at(it.q) - it.at(it.p)) / (4 + 1j)).real == near(0)

    for round_one in ("circle", "arc"):
        it = Guides()
        name, size = getattr(it, round_one), 6 if round_one == "circle" else 10
        it.top.equal(it.own_circle, name)
        now = shape(it.top, it.own_circle)
        assert isinstance(now, Round) and now.radius == near(size)
        it.top.tangent(it.own_line, name)
        assert it.model.problems == []

    it = Guides()
    it.top.horizontal(it.p, it.start)
    it.top.vertical(it.q, it.point)
    assert (it.at(it.p).imag, it.at(it.q).real) == (near(0), near(3))

    it = Guides()
    it.top.symmetric(it.p, it.point, about=it.line)
    middle = (it.at(it.p) + 3 + 40j) / 2
    assert off_line(middle) == near(0)


def test_dimensions_can_use_them():
    it = Guides()
    it.top.dimension(it.p, it.point, value=30)
    assert abs(it.at(it.p) - (3 + 40j)) == near(30)
    it.top.dimension(it.p, it.line, value=12)
    assert off_line(it.at(it.p)) == near(12)
    it.top.dimension(it.center, it.circle, value=50)
    assert abs(it.at(it.center) - (60 + 5j)) == near(50)

    it = Guides()
    it.top.dimension(it.own_line, it.line, value=30)
    way = (it.at(it.q) - it.at(it.p)) / (4 + 1j)
    assert abs(way.imag) / abs(way) == near(0.5)

    it = Guides()
    it.top.dimension(it.q, it.start, value=33, kind="horizontal")
    assert it.at(it.q).real == near(33)


def test_what_only_projecting_can_use_says_so(drawn: Drawn):
    sketch = drawn.part.add_sketch("Other", on=drawn.sketch.on)
    line = sketch.path([(0, -30), (30, -40)]).shapes[0]
    before = to_text(drawn.model.file)
    curve = drawn.sketch.line_name(drawn.shapes[0])
    with pytest.raises(SketchError, match="can only be projected"):
        sketch.tangent(line, curve)
    with pytest.raises(SketchError, match="needs a line and an arc"):
        sketch.tangent(line, drawn.sketch.point_name("p1"))
    with pytest.raises(SketchError, match='has no point or shape "l99"'):
        sketch.parallel(line, "lines/l99")
    assert to_text(drawn.model.file) == before
    sketch.remove()


def test_only_an_earlier_sketch_can_be_used(hood: Hood):
    line = hood.square()[0]
    with pytest.raises(SketchError, match="has to come before"):
        hood.below.coincident(hood.circle.center, hood.above.point_name("p1"))
    hood.above.tangent(line, "below/o1")
    with pytest.raises(SketchError, match="Going in circles"):
        hood.below.coincident(hood.circle.center, hood.above.point_name("p1"))
    with pytest.raises(SketchError, match="made after this sketch"):
        hood.below.project(hood.above.line_name(line))
    assert hood.model.problems == []


def test_a_line_can_go_by_its_name(hood: Hood):
    hood.below.rename_shape(hood.circle.circle_id, "Rim")
    hood.above.tangent(hood.square()[0], "below/Rim")
    [rule] = [it for it in hood.above.data.constraints if it.kind == "tangent"]
    assert rule.items[1] == "below/o1"
    ring = hood.above.project("below/Rim")
    assert isinstance(shape(hood.above, ring), Round)


# Projecting


def test_every_shape_can_be_projected_and_follows(drawn: Drawn):
    on = drawn.part.add_plane("Beside", on=drawn.sketch.on, offset=7)
    top = drawn.part.add_sketch("Traced", on=on)
    ids = top.project([drawn.sketch.line_name(id) for id in drawn.shapes])
    kinds = [type(shape(top, id)) for id in ids]
    assert kinds == [Bent, Bent, Straight, Bow, Round, Round, Round]
    for id, theirs in zip(ids, drawn.shapes, strict=True):
        ours, other = shape(top, id), shape(drawn.sketch, theirs)
        middles = near(other.at(0.5).real), near(other.at(0.5).imag)
        assert (ours.at(0.5).real, ours.at(0.5).imag) == middles
    assert top.freedoms == []

    drawn.sketch.set_handle(drawn.shapes[0], "end", (12, -20))
    drawn.sketch.data.shapes[3] = drawn.sketch.data.shapes[3].model_copy(
        update={"rho": 0.7}
    )
    for number in (0, 3):
        ours, other = shape(top, ids[number]), shape(drawn.sketch, drawn.shapes[number])
        assert abs(ours.at(0.5) - other.at(0.5)) < 1e-5
    top.remove()


def test_construction_lines_count_and_points_cannot_be_projected():
    model = ecad.new("Test")
    part = model.add_part("Part")
    below = part.add_sketch("Below")
    guide = below.path([(0, 0), (30, 40)]).shapes[0]
    below.set_construction(guide)
    above = part.add_sketch("Above", on=part.add_plane("High", offset=5))
    line = above.project(below.line_name(guide))
    assert abs(shape(above, line).at(1)) == near(50)
    with pytest.raises(SketchError, match=r"is a point\. Only lines"):
        above.project(below.point_name("p1"))
    with pytest.raises(SketchError, match="is in this sketch already"):
        above.project(below.line_name(guide))


def test_ties_go_through_several_sketches(hood: Hood):
    ring = hood.above.project("below/o1")
    third = hood.part.add_sketch("Third", on="XY")
    again = third.project(hood.above.line_name(ring))
    hood.below.set_dimension(hood.circle.diameter_id, 90)
    now = shape(third, again)
    assert isinstance(now, Round) and (now.radius, now.center) == (near(45), 5 + 3j)


# When the other one changes, or goes


def test_a_line_that_is_gone_is_a_problem_and_the_rest_stays(hood: Hood):
    lines = hood.square()
    for line in lines:
        hood.above.tangent(line, "below/o1")
    hood.part.loft([hood.below, hood.above])
    places = hood.above.places
    hood.below.circle(10, at=(5, 3))
    edited = hood.below.remove_items("o1")
    broken = [it for it in edited.broken if "steps/above/constraints" in it.where]
    assert len(broken) == 4
    assert broken[0].where.endswith("/items/item 2")
    assert 'has no point or shape "o1"' in broken[0].message
    assert hood.above.places == places


def test_a_sketch_that_others_are_tied_to_is_not_just_deleted(hood: Hood):
    hood.above.tangent(hood.square()[0], "below/o1")
    assert hood.model.steps["below"].dependents == ["above"]
    with pytest.raises(ValueError, match='step "above"'):
        hood.below.remove()
    hood.below.remove(dependents="keep")
    [problem] = hood.model.problems
    assert 'There is no step "below"' in problem.message
    assert hood.above.id in hood.model.rebuild().sketches


def test_a_problem_in_the_other_sketch_is_said(hood: Hood):
    hood.above.tangent(hood.square()[0], "below/o1")
    wrong = ft.Dimension(id="d9", kind="radius", items=["o1"], value=3)
    hood.below.data.dimensions.append(wrong)
    messages = [it.message for it in hood.model.problems if "above" in it.where]
    assert messages == ['Sketch "below" has a problem. Fix that first.']


def test_a_circle_that_is_seen_at_an_angle_later_is_a_problem(hood: Hood):
    line = hood.square()[0]
    hood.above.tangent(line, "below/o1")
    before = hood.above.places
    lean = hood.model.add_plane("Lean", toward_x=30)
    steps = hood.model.file.documents[0].steps
    steps.insert(0, steps.pop())
    hood.above.data.on = lean.plane
    [problem] = hood.model.problems
    assert "lies flat in it" in problem.message
    assert hood.above.places == before


def test_a_shape_that_became_another_kind_cannot_stay_projected(hood: Hood):
    line = hood.above.path([(0, 0), (30, 0)]).shapes[0]
    third = hood.part.add_sketch("Third")
    third.project(hood.above.line_name(line))
    hood.above.bend(line)
    hood.above.set_handle(line, "start", (4, 9))
    [problem] = hood.model.problems
    assert "another shape now" in problem.message


# Copies and other people


def tied_in(steps: list[ft.Step], id: str) -> set[str]:
    [sketch] = [it for it in steps if it.id == id]
    assert isinstance(sketch, ft.Sketch)
    return {it.items[1] for it in sketch.constraints if it.kind == "tangent"}


def test_copies_are_tied_to_the_copy(hood: Hood):
    hood.above.tangent(hood.square()[0], "below/o1")
    hood.part.loft([hood.below, hood.above])
    home = hood.model.documents["hood"]
    home.duplicate_parts([hood.part], (100, 0, 0))
    copy = home.duplicate("Again")
    assert hood.model.problems == []
    assert tied_in(home.data.steps, "above-2") == {"below-2/o1"}
    names = {id: tied_in(copy.data.steps, id) for id in copy.steps if "above" in id}
    assert {len(each) for each in names.values()} == {1}
    for tied in names.values():
        assert all(name.partition("/")[0] in copy.steps for name in tied)


def test_a_linked_copy_follows(hood: Hood):
    for line in hood.square():
        hood.above.tangent(line, "below/o1")
    hood.part.loft([hood.below, hood.above])
    copy = hood.model.insert_part(hood.part, name="Copy")
    hood.below.set_dimension(hood.circle.diameter_id, 60)
    assert hood.model.problems == []
    assert copy.size[:2] == (near(60), near(60))


def test_an_agent_can_undo_a_tie_and_what_it_is_tied_to(hood: Hood, tmp_path: Path):
    path = tmp_path / "hood.ecad.json"
    [line, *_] = hood.square()
    hood.model.save(path)
    model = ecad.open(path)
    model.sketches["above"].tangent(line, "below/o1")
    model.save(by="Agent")
    model = ecad.open(path)
    model.sketches["below"].set_dimension(hood.circle.diameter_id, 60)
    model.save(by="Agent")

    resized, tied, *_ = ecad.history(path)
    resized.undo().save(by="Agent")
    model = ecad.open(path)
    assert model.problems == []
    assert tied_in(model.file.documents[0].steps, "above") == {"below/o1"}
    tied.undo().save(by="Agent")
    model = ecad.open(path)
    assert model.problems == []
    assert tied_in(model.file.documents[0].steps, "above") == set()


def test_two_people_can_both_tie(hood: Hood):
    base, _ = parse(to_text(hood.model.file))
    mine, theirs = Hood(), Hood()
    mine.above.project("below/o1")
    theirs.below.set_dimension(theirs.circle.diameter_id, 70.0)
    merged, conflicts = merge(base, mine.model.file, theirs.model.file)
    assert merged and not conflicts
    assert check(merged) == []


def test_a_file_that_uses_it_needs_a_newer_release(hood: Hood):
    line = hood.square()[0]
    fact = next(it for it in since.BY_HAND if "another sketch" in it)
    only = {fact: "0.2"}
    assert since.needed_by(hood.model.file, only) is None
    hood.above.tangent(line, "below/o1")
    assert since.needed_by(hood.model.file, only) == "0.2"
