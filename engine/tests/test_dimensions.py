"""Adding dimensions on purpose: which kind comes out, what is refused, and sizes that
go to edges and faces outside the sketch."""

import math

import pytest

import everydaycad as ecad
from everydaycad import format, merge
from everydaycad import format_types as ft
from everydaycad import message_types as mt
from everydaycad.api import Model, Part, Sketch
from everydaycad.changes import compare
from everydaycad.relations import SketchError
from everydaycad.sketch_desk import SketchDesk

type Spot = tuple[float, float]


def blank() -> Sketch:
    return ecad.new("Test").add_sketch("Outline", on="XY")


def lines(sketch: Sketch, *ends: tuple[Spot, Spot]) -> list[str]:
    return [sketch._line(sketch._point(*a), sketch._point(*b)) for a, b in ends]


def the(sketch: Sketch, id: str) -> ft.Dimension:
    return next(it for it in sketch.data.dimensions if it.id == id)


def spot(sketch: Sketch, id: str) -> Spot:
    return next(it.at for it in sketch.data.points if it.id == id)


def ends(sketch: Sketch, id: str) -> tuple[Spot, Spot]:
    line = sketch.shape(id)
    assert line.kind == "line"
    return spot(sketch, line.start), spot(sketch, line.end)


def test_works_out_the_kind():
    sketch = blank()
    a, b, c = lines(
        sketch, ((0, 0), (30, 40)), ((0, 10), (30, 50)), ((100, 0), (100, 9))
    )
    data = sketch.data
    data.points.append(ft.Point(id="p90", at=(60, 0)))
    data.shapes.append(ft.Circle(id="o1", kind="circle", center="p90", radius=5))
    corner = sketch.path([(200, 0), (210, 0), (210, 10)])
    found = {
        sketch.dimension(*items): size
        for items, size in {
            (a,): ("distance", 50),
            ("o1",): ("diameter", 10),
            ("p1", "o1"): ("distance", 60),
            (a, b): ("distance", 6),
            (a, c): ("angle", math.degrees(math.atan2(30, 40))),
            ("o1", c): ("distance", 40),
            tuple(corner.shapes): ("angle", 90),
        }.items()
    }
    for id, (kind, value) in found.items():
        assert (the(sketch, id).kind, the(sketch, id).value) == (
            kind,
            pytest.approx(value),
        )
    assert the(sketch, "d3").items == ["p1", "p90"]


def test_other_kinds_on_request():
    sketch = blank()
    [a] = lines(sketch, ((0, 0), (30, 40)))
    assert the(sketch, sketch.dimension(a, kind="horizontal")).value == 30
    [axis] = lines(sketch, ((0, 100), (100, 100)))
    sketch.data.shapes[-1].construction = True
    twice = sketch.dimension("p1", axis, kind="diameter", value=150, label=(1, 2))
    assert the(sketch, twice).label == (1, 2)
    (ax, ay), (bx, by) = ends(sketch, axis)
    x, y = spot(sketch, "p1")
    away = abs((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / math.dist(
        (ax, ay), (bx, by)
    )
    assert away == pytest.approx(75)


@pytest.mark.parametrize("beside", [False, True])
@pytest.mark.parametrize("turned", [0, 1, 2, 3])
def test_an_angle_goes_any_way_the_lines_were_drawn(beside: bool, turned: int):
    sketch = blank()
    far = 40 * math.cos(math.radians(50)), 40 * math.sin(math.radians(50))
    one: tuple[Spot, Spot] = ((0, 0), (40, 0))
    two: tuple[Spot, Spot] = ((0, 0), far)
    a, b = lines(
        sketch, one[::-1] if turned & 1 else one, two[::-1] if turned & 2 else two
    )
    id = sketch.dimension(a, b, beside=beside)
    assert the(sketch, id).value == pytest.approx(130 if beside else 50)
    # The lines keep their lengths, and the angle between them is what changes.
    sketch.set_dimension(id, 100 if beside else 80)
    place = sketch._motion().start
    (p, q), (r, s) = (
        tuple(place.points[point] for point in pair)
        for pair in ((shape.start, shape.end) for shape in sketch.data.shapes)  # type: ignore[union-attr]
    )
    way = math.atan2(q[1] - p[1], q[0] - p[0]) - math.atan2(s[1] - r[1], s[0] - r[0])
    turn = abs(math.degrees(math.remainder(way, math.tau)))
    assert min(abs(turn - 80), abs(turn - 100)) < 1e-6


def test_refused_ones_change_nothing():
    sketch = blank()
    made = sketch.rectangle(60, 40)
    before = sketch.data.model_copy(deep=True)
    with pytest.raises(SketchError, match="clash with d1 ") as refused:
        sketch.dimension(made.bottom_line, value=70)
    assert refused.value.clashing
    with pytest.raises(SketchError, match="holds that already"):
        sketch.dimension(made.bottom_line)
    with pytest.raises(ValueError, match="more than 0"):
        sketch.dimension(made.bottom_line, value=0)
    with pytest.raises(ValueError, match="no variable"):
        sketch.dimension(made.bottom_line, value="nothing")
    with pytest.raises(SketchError, match="second thing"):
        sketch.dimension("p1")
    with pytest.raises(SketchError, match="needs an arc"):
        sketch.dimension(made.bottom_line, kind="radius")
    assert sketch.data == before


def test_a_formula():
    model = ecad.new("Test")
    model.set_variable("wide", 30)
    sketch = model.add_sketch("Outline", on="XY")
    [a] = lines(sketch, ((0, 0), (20, 0)))
    sketch.dimension(a, value="wide * 2")
    p, q = ends(sketch, a)
    assert math.dist(p, q) == pytest.approx(60)
    model.set_variable("wide", 35)
    place = sketch._motion().start.points
    assert math.dist(place["p1"], place["p2"]) == pytest.approx(70)


def plate() -> tuple[Model, Part, Sketch]:
    """A plate of 60 by 40 with a hole in it, and a sketch on top."""
    model = ecad.new("Plate")
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline", on="XY")
    outline.rectangle(60, 40)
    plate = part.extrude(outline, 5)
    holes = part.add_sketch("Holes", on=plate.top)
    holes.circle(8, at=(15, 20))
    part.cut(holes)
    return model, part, part.add_sketch("Boss", on=plate.top)


def test_sizes_to_faces_and_round_edges_outside():
    _, part, sketch = plate()
    sketch.data.points.append(ft.Point(id="p1", at=(40, 25)))
    side = next(face.name for face in part.faces if face.name.endswith("/l4"))
    hole = next(face.name for face in part.faces if face.name.endswith("/o1"))
    rim = next(
        edge.name
        for edge in part.edges
        if edge.radius == 4 and edge.center and edge.center[2] == 5
    )
    flat = sketch.dimension("p1", side)
    assert the(sketch, flat).value == 40
    with pytest.raises(SketchError, match="clash with d1 "):
        sketch.dimension("p1", hole, kind="horizontal", value=30)
    sketch.remove_dimension(flat)
    level = sketch.dimension("p1", hole, kind="horizontal", value=30)
    assert the(sketch, level).items == ["p1", hole]
    assert spot(sketch, "p1")[0] == pytest.approx(45)
    assert the(sketch, sketch.dimension("p1", rim, kind="vertical")).value == 5


def test_an_angle_to_an_edge_outside():
    _, part, sketch = plate()
    [a] = lines(sketch, ((5, 5), (25, 5 + 20 / math.sqrt(3))))
    for name in ("/l1", "/l4"):
        face = next(face.name for face in part.faces if face.name.endswith(name))
        id = sketch.dimension(a, face)
        assert the(sketch, id).kind == "angle"
        assert the(sketch, id).value == pytest.approx(30 if name == "/l1" else 60)
        sketch.remove_dimension(id)


def test_a_face_that_does_not_stand_up_is_refused():
    _, part, sketch = plate()
    sketch.data.points.append(ft.Point(id="p1", at=(40, 25)))
    top = next(face.name for face in part.faces if face.name.endswith("/top"))
    with pytest.raises(SketchError, match="straight up"):
        sketch.dimension("p1", top)
    assert not sketch.data.dimensions


def test_a_label_builds_nothing_and_is_told_apart():
    sketch = blank()
    made = sketch.rectangle(60, 40)
    file = sketch._model.file
    before = file.model_copy(deep=True)
    the(sketch, made.width_id).label = (0, -12.5)
    [change] = compare(before, file)
    assert "Moved the label" in str(change)
    text = format.to_text(file)
    assert '"label": [0, -12.5]' in text
    assert format.parse(text.encode())[0] == file

    # Someone else changes the size of it meanwhile, and both stay.
    other = before.model_copy(deep=True)
    step = other.documents[0].steps[0]
    assert isinstance(step, ft.Sketch)
    step.dimensions[0].value = 70.0
    both, conflicts = merge.merge(before, file, other)
    assert not conflicts and both
    step = both.documents[0].steps[0]
    assert isinstance(step, ft.Sketch)
    assert (step.dimensions[0].value, step.dimensions[0].label) == (70, (0, -12.5))


def test_formulas_are_worked_out_for_the_page():
    variables = [{"name": "wide", "value": 30}, {"name": "tall", "value": "wide / 2"}]
    question = mt.WorkOut(
        kind="work_out",
        id=7,
        variables=variables,
        formulas=["tall + 1 mm", "wide", "30 deg", "nothing", "3 *"],
    )
    reply = SketchDesk().answer(question)
    assert isinstance(reply, mt.WorkedOut)
    assert reply.reply_to == 7
    length, plain, angle, missing, wrong = reply.results
    assert (length.value, length.length) == (16, 1)
    assert (plain.value, plain.length, plain.angle) == (30, 0, 0)
    assert (angle.value, angle.angle) == (30, 1)
    assert missing.problem == (
        'There is no variable called "nothing". There is: wide, tall. Add it, or use '
        "one."
    )
    assert wrong.value is None and wrong.problem


def test_an_arc_keeps_its_radius_when_something_is_measured_to_it():
    sketch = blank()
    arc = sketch.arc((8, 0), (0, 8), 8)
    sketch.remove_dimension(arc.radius_id)
    [wall] = lines(sketch, ((40, -30), (40, 30)))
    sketch.dimension(arc.arc_id, wall, value=25)
    assert sketch._motion().start.radii[arc.arc_id] == pytest.approx(8)


def test_ends_that_only_meet_make_a_corner_too():
    sketch = blank()
    a, b = lines(sketch, ((0, 0), (40, 0)), ((40, 0), (70, 30)))
    sketch.coincident("p2", "p3")
    assert the(sketch, sketch.dimension(a, b)).value == pytest.approx(135)


@pytest.mark.parametrize("value", [-30, 0, 360, 400])
def test_an_angle_is_less_than_a_full_turn(value: float):
    sketch = blank()
    a, b = lines(sketch, ((0, 0), (40, 0)), ((0, 0), (30, 30)))
    with pytest.raises(ValueError, match="between 0 and 360"):
        sketch.dimension(a, b, value=value)
    assert not sketch.dimensions
