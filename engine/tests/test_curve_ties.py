"""Points, lines and circles that are held to curves and conics."""

import math
import random
from collections.abc import Callable

import numpy as np
import pytest
from curves import (
    Bends,
    bend_between,
    off_curve,
    off_touch,
    shapes_at,
)
from sketches import Spot

import everydaycad as ecad
from everydaycad.equations import Layout, make
from everydaycad.format_types import Conic, Curve, Sketch, Variable
from everydaycad.formulas import Formulas
from everydaycad.motion import (
    Motion,
    look_at,
    says_nothing_new,
    try_new,
    written_down,
)
from everydaycad.relations import (
    Place,
    SketchError,
    centers,
    drawn,
    inside,
    points_of,
    relations,
)
from everydaycad.solver import follow, solve
from everydaycad.trim import NewIds, trim

type Making = Callable[[Bends], str]

GOOD = 1e-6  # mm


def cubic(d: Bends) -> str:
    a, b = d.point(0, 0), d.point(60, 10)
    return d.bend(a, b, (10, 40), (-20, 30))


def conic(d: Bends, rho: float | str = 0.4) -> str:
    return d.conic(d.point(0, 0), d.point(25, 50), d.point(60, 10), rho)


def between_lines(d: Bends) -> str:
    """Smooth at one end, worked out at the other."""
    a, b = d.point(0, 0), d.point(60, 10)
    d.line(d.point(-20, -30), a)
    d.line(b, d.point(90, -20))
    d.types |= {a: "smooth", b: "automatic"}
    return d.bend(a, b, (11.0940039, 16.6410059))


def beside_curves(d: Bends) -> str:
    """Worked out at both ends, from an arc and from another curve."""
    a, b = d.point(0, 0), d.point(60, 10)
    d.arc(d.point(-15, 0), d.point(-15, -15), a)
    d.bend(b, d.point(90, 30))
    d.types |= {a: "automatic", b: "automatic"}
    return d.bend(a, b)


def mirrored(d: Bends) -> str:
    """The mirror image of another one."""
    line = d.line(d.point(0, -10), d.point(60, -12))
    first = d.bend(d.point(1, -25), d.point(59, -35), (9, -38), (-21, -29))
    image = d.bend(d.point(0, 5), d.point(60, 11), (10, 40), (-20, 30))
    d.rule("symmetric", first, image, about=line)
    return image


SHAPES = [cubic, conic, between_lines, beside_curves, mirrored]


def each_tie(d: Bends, curve: str) -> None:
    d.rule("coincident", d.point(30, 28), curve)
    d.rule("tangent", d.line(d.point(0, 45), d.point(70, 40)), curve)
    d.rule("tangent", d.circle(d.point(30, 60), 15), curve)
    # Where they meet, they run on.
    on = d.point(40, 27)
    d.rule("coincident", on, curve)
    d.rule("tangent", curve, d.line(on, d.point(70, 20)))
    end = next(it for it in d.shapes if it["id"] == curve)["end"]
    d.rule("tangent", d.arc(d.point(80, 30), str(end), d.point(100, 30)), curve)


@pytest.mark.parametrize("shape", SHAPES)
def test_slopes_say_how_the_errors_change(shape: Making) -> None:
    d = Bends()
    each_tie(d, shape(d))
    sketch, formulas = d.sketch(), Formulas()
    start = look_at_start(d)
    rules = [rule for _, rule in relations(sketch, formulas, start)]
    layout = Layout(start, centers(sketch))
    equations, _ = make(rules, layout, start, share=False)
    dice = np.random.default_rng(3)
    for _ in range(5):
        at = dice.normal(size=equations.count) * 0.5
        slopes = equations.both(at)[1]
        way = dice.normal(size=equations.count)
        step = 1e-6
        change = equations.errors(at + step * way) - equations.errors(at - step * way)
        assert np.abs(change / (2 * step) - slopes @ way).max() < 1e-4


def look_at_start(d: Bends) -> Place:
    return drawn(d.sketch())


@pytest.mark.parametrize("shape", SHAPES)
def test_a_point_stays_on_a_curve_while_anything_is_dragged(shape: Making) -> None:
    d = Bends()
    curve = shape(d)
    on = d.point(30, 28)
    d.rule("coincident", on, curve)
    _drag_everything(d, lambda sketch, place: off_curve(sketch, place, on, curve))


@pytest.mark.parametrize("shape", SHAPES)
@pytest.mark.parametrize("round", [False, True])
def test_a_line_or_circle_stays_tangent_while_anything_is_dragged(
    shape: Making, round: bool
) -> None:
    d = Bends()
    curve = shape(d)
    if round:
        other = d.circle(d.point(30, 60), 15)
    else:
        other = d.line(d.point(0, 45), d.point(70, 40))
    d.rule("tangent", other, curve)
    _drag_everything(d, lambda sketch, place: off_touch(sketch, place, other, curve))


def _drag_everything(d: Bends, off: Callable[[Sketch, Place], float]) -> None:
    """Pulls every point along a winding path, and checks after every pull."""
    motion = Motion(d.sketch(), Formulas())
    assert off(motion.sketch, motion.start) < 1e-4
    dice = random.Random(5)
    for item in d.points:
        drag, before = motion.grab(item), motion.start
        (x, y), way = drag.at, dice.uniform(0, math.tau)
        for _ in range(10):
            way += dice.uniform(-0.5, 0.5)
            x, y = x + 2 * math.cos(way), y + 2 * math.sin(way)
            drag.pull((x, y))
            assert off(motion.sketch, drag.place) < 1e-4, (item, x, y)
            most = max(
                math.dist(at, drag.place.points[id]) for id, at in before.points.items()
            )
            assert most < 25, (item, x, y, "jumped")
            before = drag.place


# Tying something new


def added(d: Bends, rule: str) -> tuple[Motion, Motion]:
    """What the app does when a constraint is made."""
    sketch = d.sketch()
    before = look_at(
        sketch.model_copy(update={"constraints": sketch.constraints[:-1]}), []
    )
    after = try_new(sketch, [rule], [])
    d.points = {id: after.start.points[id] for id in d.points}
    return before, after


def moved(before: Motion, after: Motion) -> set[str]:
    at = after.start.points
    return {
        id for id, was in before.start.points.items() if math.dist(was, at[id]) > 1e-4
    }


@pytest.mark.parametrize("shape", SHAPES)
def test_what_gets_tied_goes_to_the_curve(shape: Making) -> None:
    d = Bends()
    curve = shape(d)
    on = d.point(30, 50)
    before, after = added(d, d.rule("coincident", on, curve))
    assert moved(before, after) == {on}
    assert off_curve(after.sketch, after.start, on, curve) < 1e-4
    assert after.freedoms == before.freedoms - 1

    a, b = d.point(0, 55), d.point(70, 52)
    line = d.line(a, b)
    before, after = added(d, d.rule("tangent", line, curve))
    assert moved(before, after) <= {a, b}
    assert off_touch(after.sketch, after.start, line, curve) < 1e-4
    length = math.dist(after.start.points[a], after.start.points[b])
    assert length == pytest.approx(math.dist((0, 55), (70, 52)))

    center = d.point(90, 60)
    circle = d.circle(center, 12)
    before, after = added(d, d.rule("tangent", curve, circle))
    assert moved(before, after) == {center}
    assert after.start.radii[circle] == pytest.approx(12)
    assert off_touch(after.sketch, after.start, circle, curve) < 1e-4


@pytest.mark.parametrize("shape", [cubic, conic])
def test_a_fixed_point_brings_the_curve_to_it(shape: Making) -> None:
    d = Bends()
    curve = shape(d)
    on = d.point(30, 50)
    d.fix(on)
    _, after = added(d, d.rule("coincident", on, curve))
    assert after.start.points[on] == pytest.approx((30, 50))
    assert off_curve(after.sketch, after.start, on, curve) < 1e-4


@pytest.mark.parametrize("shape", [cubic, conic])
def test_a_point_stops_at_the_end_of_a_curve(shape: Making) -> None:
    d = Bends()
    curve = shape(d)
    on = d.point(30, 28)
    d.fix(*list(d.points)[:-1])
    d.rule("coincident", on, curve)
    motion = Motion(d.sketch(), Formulas())
    assert motion.freedoms == 1
    drag = motion.grab(on)
    for x in (45, 55, 65, 80, 120):
        drag.pull((x, 5))
        assert off_curve(motion.sketch, drag.place, on, curve) < GOOD
    assert drag.at == pytest.approx((60, 10), abs=0.01)
    drag.pull((30, 28))
    assert math.dist(drag.at, (30, 28)) < 5
    # What is pulled right to the end can come back from there.
    assert motion.grab(on).can_move


def test_a_point_right_at_the_end_can_be_pulled_along() -> None:
    d = Bends()
    curve = cubic(d)
    on = d.point(60, 10)
    d.fix("p1", "p2")
    d.rule("coincident", on, curve)
    motion = Motion(d.sketch(), Formulas())
    drag = motion.grab(on)
    drag.pull((50, 25))
    assert off_curve(motion.sketch, drag.place, on, curve) < GOOD
    assert math.dist(drag.at, (60, 10)) > 5


def test_a_line_through_a_point_on_a_curve_turns_until_it_is_tangent() -> None:
    d = Bends()
    curve = cubic(d)
    d.fix("p1", "p2")
    on = d.point(30.817903, 27.378233)
    d.rule("coincident", on, curve)
    line = d.line(on, d.point(60, 60))
    before, after = added(d, d.rule("tangent", line, curve))
    assert off_touch(after.sketch, after.start, line, curve) < 1e-4
    assert after.freedoms == before.freedoms - 1
    # And stays so when it slides along the curve.
    drag = after.grab(on)
    for x in range(32, 50, 3):
        drag.pull((x, 25))
        assert off_touch(after.sketch, drag.place, line, curve) < 1e-4


# Smooth joins


def test_conics_join_lines_arcs_curves_and_each_other_smoothly() -> None:
    def join(make: Callable[[Bends, str], str], t: float) -> None:
        d = Bends()
        start = d.point(0, 0)
        corner = d.point(25, 50)
        bow = d.conic(start, corner, d.point(60, 10), 0.4)
        other = make(d, start)
        before, after = added(d, d.rule("tangent", bow, other))
        sketch = after.sketch
        assert moved(before, after) == {corner} | (
            {d.shapes[1]["corner"]} if d.shapes[1]["kind"] == "conic" else set()
        )
        assert after.freedoms == before.freedoms - 1
        way = 180 if t == 0 else 0
        turned = abs(bend_between(sketch, after.start, (other, t), (bow, 0)))
        assert turned == pytest.approx(way, abs=1e-4)
        dice = random.Random(2)
        for item in d.points:
            drag = after.grab(item)
            x, y = drag.at
            for _ in range(8):
                x, y = x + dice.uniform(-2, 2), y + dice.uniform(-2, 2)
                drag.pull((x, y))
                turned = abs(bend_between(sketch, drag.place, (other, t), (bow, 0)))
                assert turned == pytest.approx(way, abs=1e-4)

    join(lambda d, p: d.line(d.point(-30, -10), p), 1)
    join(lambda d, p: d.line(p, d.point(-30, -10)), 0)
    join(lambda d, p: d.arc(d.point(20, -20), p, d.point(0, -40)), 0)
    join(lambda d, p: d.conic(d.point(-50, 0), d.point(-20, -30), p, 0.7), 1)
    join(lambda d, p: d.bend(d.point(-50, 0), p, (0, 20), (-15, -15)), 1)


def test_a_curve_goes_on_from_a_conic_at_a_smooth_point() -> None:
    d = Bends()
    a, corner, b = d.point(0, 0), d.point(25, 50), d.point(60, 10)
    bow = d.conic(a, corner, b, 0.4)
    curve = d.bend(b, d.point(120, 0), (10, -15), (-10, 20))
    d.types[b] = "smooth"
    on = d.point(90, -5)
    d.rule("coincident", on, curve)
    _drag_everything(d, lambda sketch, place: off_curve(sketch, place, on, curve))
    motion = Motion(d.sketch(), Formulas())
    drag = motion.grab(corner)
    drag.pull((40, 40))
    turned = bend_between(motion.sketch, drag.place, (bow, 1), (curve, 0))
    assert turned == pytest.approx(0, abs=1e-3)


# What can't be, and what is there already


def test_two_curves_that_do_not_meet_cannot_be_tangent() -> None:
    d = Bends()
    one = cubic(d)
    other = d.bend(d.point(0, 80), d.point(60, 80), (10, 10))
    d.rule("tangent", one, other)
    with pytest.raises(SketchError, match="Join their ends first"):
        look_at(d.sketch(), [])


def test_a_clash_with_a_curve_is_named() -> None:
    d = Bends()
    curve = cubic(d)
    on = d.point(30, 80)
    d.fix("p1", "p2", on)
    tie = d.rule("coincident", on, curve)
    with pytest.raises(SketchError) as error:
        look_at(d.sketch(), [])
    assert tie in error.value.clashing
    assert len(error.value.clashing) < 7


@pytest.mark.parametrize("shape", SHAPES)
def test_a_tie_that_is_there_already_says_nothing_new(shape: Making) -> None:
    d = Bends()
    curve = shape(d)
    on = d.point(30, 28)
    first = d.rule("coincident", on, curve)
    again = d.rule("coincident", on, curve)
    assert says_nothing_new(d.sketch(), [again], [])
    assert not says_nothing_new(d.sketch(), [first, again], [])


# Moving and turning by an exact amount


@pytest.mark.parametrize("shape", [cubic, conic])
def test_what_is_tied_comes_along_when_a_curve_is_turned(shape: Making) -> None:
    d = Bends()
    curve = shape(d)
    on = d.point(30, 28)
    d.rule("coincident", on, curve)
    line = d.line(d.point(0, 45), d.point(70, 40))
    d.rule("tangent", line, curve)
    motion = Motion(d.sketch(), Formulas())
    body = motion.body([curve])
    assert body.go(math.radians(50), (3, -4))
    # The handles are turned as the app and the API do it.
    turned = motion.sketch.model_copy(deep=True)
    for it in turned.shapes:
        if it.kind == "curve":
            for side in ("start_handle", "end_handle"):
                way = complex(*getattr(it, side)) * complex(
                    math.cos(math.radians(50)), math.sin(math.radians(50))
                )
                setattr(it, side, (way.real, way.imag))
    assert off_curve(turned, body.place, on, curve) < GOOD
    assert off_touch(turned, body.place, line, curve) < 1e-5


def test_rho_can_be_a_variable() -> None:
    d = Bends()
    curve = conic(d, "bulge / 2")
    d.fix("p1", "p2", "p3")
    on = d.point(30, 28)
    d.rule("coincident", on, curve)
    ends: list[Spot] = []
    for bulge in (0.8, 1.2):
        motion = look_at(d.sketch(), [Variable(name="bulge", value=bulge)])
        assert motion.start.rhos == {curve: pytest.approx(bulge / 2)}
        assert off_curve(motion.sketch, motion.start, on, curve) < GOOD
        ends.append(motion.start.points[on])
    assert math.dist(*ends) > 3
    assert shapes_at(motion.sketch, motion.start)[curve]
    for wrong in (2.5, 0):
        with pytest.raises(SketchError, match=r"from 0\.01 to 0\.99"):
            look_at(d.sketch(), [Variable(name="bulge", value=wrong)])


# From Python


def in_model() -> ecad.api.Sketch:
    return ecad.new("Ties").add_part("Part").add_sketch("Outline")


def test_rho_follows_a_variable_from_python() -> None:
    sketch = in_model()
    model = sketch._model
    model.set_variable("fullness", 0.4)
    made = sketch.conic((10, 0), (0, 10), (10, 10), "fullness")
    sketch.path([made.end, (0, 0), made.start])
    body = model.parts["Part"].extrude(sketch, 4)
    before = model.parts["Part"].volume
    model.set_variable("fullness", 0.7)
    assert model.problems == [] and body
    assert model.parts["Part"].volume > before + 10
    model.rename_variable("fullness", "bulge")
    assert sketch.shape(made.conic_id).model_dump()["rho"] == "bulge"
    with pytest.raises(ValueError):
        model.remove_variable("bulge")
    image = sketch.mirror(made, "y-axis")
    assert isinstance(image, ecad.api.Conic)
    assert sketch.shape(image.conic_id).model_dump()["rho"] == "bulge"


@pytest.mark.parametrize("wrong", ["2", "nothing", "3 mm", "1/0"])
def test_a_wrong_rho_is_refused(wrong: str) -> None:
    sketch = in_model()
    made = sketch.conic((10, 0), (0, 10), (10, 10))
    before = sketch.data.model_dump()
    with pytest.raises(ValueError):
        sketch.set_rho(made.conic_id, wrong)
    assert sketch.data.model_dump() == before


def test_a_part_of_a_conic_with_a_variable_stays_where_it_was() -> None:
    sketch = in_model()
    sketch._model.set_variable("fullness", 0.7)
    made = sketch.conic((10, 0), (0, 10), (10, 10), "fullness")
    middle = 5 + 5 * 0.7
    sketch.split(made.conic_id, (middle, middle))
    halves = [it for it in sketch.data.shapes if it.kind == "conic"]
    assert len(halves) == 2 and all(isinstance(it.rho, float) for it in halves)
    at = next(it.at for it in sketch.data.points if it.id == halves[0].end)
    assert at == pytest.approx((middle, middle), abs=1e-4)


def test_ties_to_curves_from_python() -> None:
    sketch = in_model()
    made = sketch.conic((40, 0), (0, 40), (40, 40), 0.5)
    [line] = sketch.path([(0, 60), (60, 5)]).shapes
    point = sketch.data.points[-1].id
    before = sketch.freedoms
    sketch.tangent(line, made.conic_id)
    assert len(sketch.freedoms) == len(before) - 1
    sketch.coincident(point, made.conic_id)
    path = sketch.path([made.end, ecad.PathPoint(-20, 60, ahead=(-5, 5))])
    with pytest.raises(SketchError, match="set_point_type"):
        sketch.tangent(path.shapes[0], made.conic_id)


# While a curve gets another shape


def test_a_point_at_the_very_end_slides_off_it_and_the_curve_stays() -> None:
    d = Bends()
    curve = conic(d)
    point = d.point(-20, -30)
    d.rule("coincident", point, curve)
    sketch = d.sketch()
    motion = try_new(sketch, [sketch.constraints[-1].id], [])
    assert motion.start.points[point] == pytest.approx((0, 0), abs=1e-6)
    drag = motion.grab(point, motion.start.points[point])
    for part in (0.05, 0.2, 0.5, 1):
        place = drag.pull((30 * part, 30 * part))
        assert set(place.points) == {point}
    assert math.dist(place.points[point], (0, 0)) > 20


def test_nothing_jumps_while_a_handle_is_pulled() -> None:
    d = Bends()
    curve = d.bend(d.point(0, 0), d.point(40, 0), (12, 14), (-12, 14))
    line = d.line(d.point(-40, 0), d.point(-50, -25))
    d.rule("tangent", line, curve)
    _pull_handle(d, curve, line, [(12, 14 - n) for n in range(1, 41)])


def test_a_handle_stops_where_the_hump_that_a_line_touches_is_gone() -> None:
    d = Bends()
    curve = d.bend(d.point(0, 0), d.point(40, 30), (8, 70), (-8, -20))
    line = d.line(d.point(0, 32), d.point(20, 32))
    d.rule("horizontal", line)
    d.rule("tangent", line, curve)
    d.fix(*list(d.points)[:2])
    handles = [(8.0, 70.0 - n) for n in range(1, 66)]
    assert _pull_handle(d, curve, line, handles) > 10


def _pull_handle(d: Bends, curve: str, line: str, handles: list[Spot]) -> int:
    """How often it couldn't follow."""
    now = d.sketch()
    now = written_down(now, inside(solve(now, Formulas())))
    refused = 0
    for handle in handles:
        bent = now.model_copy(deep=True)
        shape = next(it for it in bent.shapes if isinstance(it, Curve))
        shape.start_handle = handle
        try:
            place = follow(bent, Formulas(), now)
        except SketchError:
            refused += 1
            continue
        was = drawn(now).points
        assert max(math.dist(at, place.points[id]) for id, at in was.items()) < 5
        assert off_touch(bent, place, line, curve) < GOOD
        now = written_down(bent, inside(place))
    return refused


def test_a_change_of_a_formula_for_rho_brings_things_along() -> None:
    d = Bends()
    curve = conic(d)
    point = d.point(28, 20)
    d.rule("coincident", point, curve)
    formulas = Formulas([Variable(name="full", value=0.8)])
    before = d.sketch()
    before = written_down(before, inside(solve(before, formulas)))
    after = before.model_copy(deep=True)
    next(it for it in after.shapes if isinstance(it, Conic)).rho = "full"
    place = follow(after, formulas, before)
    assert place.rhos[curve] == 0.8
    assert off_curve(after, place, point, curve) < GOOD
    ends = [before.points[n].at for n in (0, 1, 2)]
    assert [place.points[it.id] for it in before.points[:3]] == [
        pytest.approx(at, abs=1e-3) for at in ends
    ]


@pytest.mark.parametrize("off", [0, 3e-8, -3e-8])
def test_a_curve_that_is_pulled_pushes_a_point_along_at_its_end(off: float) -> None:
    d = Bends()
    start, corner, end = d.point(0, 0), d.point(20, 40), d.point(40, 0)
    curve = d.conic(start, corner, end)
    d.fix(corner, end)
    point = d.point(off, off / 2)
    d.rule("coincident", point, curve)
    sketch = d.sketch()
    motion = look_at(sketch, [])
    drag = motion.grab(start, motion.start.points[start])
    for part in (0.05, 0.2, 0.5, 1):
        to = (8 * part, 12 * part)
        drag.pull(to)
        assert math.dist(drag.at, to) < 0.01
        assert off_curve(sketch, drag.place, point, curve) < GOOD


def test_only_what_is_linked_to_a_curve_is_solved_when_it_is_bent() -> None:
    d = Bends()
    curve = conic(d)
    point = d.point(28, 20)
    d.rule("coincident", point, curve)
    away = [d.point(100, 0), d.point(140, 3)]
    d.rule("horizontal", d.line(*away))  # Not met yet, and it isn't about the curve.
    before = d.sketch()
    after = before.model_copy(deep=True)
    next(it for it in after.shapes if isinstance(it, Conic)).rho = 0.52
    place = follow(after, Formulas(), before)
    assert off_curve(after, place, point, curve) < GOOD
    assert [place.points[id] for id in away] == [(100, 0), (140, 3)]


NEW = NewIds(("p90", "p91", "p92", "p93"), "k90", ("c90", "c91", "c92", "c93"))


@pytest.mark.parametrize("is_on", [False, True])
def test_two_conics_stay_smooth_when_the_far_end_of_one_is_trimmed(is_on: bool):
    d = Bends()
    if is_on:  # the end of the other one lies somewhere along it
        first = d.conic(d.point(0, 0), d.point(30, 40), d.point(60, 0))
        joint = d.point(20, 18.5)
        second = d.conic(joint, d.point(0, 18), d.point(-10, 40))
        d.rule("coincident", joint, first)
        gone, x, at = first, 50, (58, 2)
    else:
        joint = d.point(30, 20)
        first = d.conic(d.point(0, 0), d.point(10, 20), joint)
        second = d.conic(joint, d.point(50, 20), d.point(70, 0))
        gone, x, at = second, 60, (68, 2)
    tie = d.rule("tangent", first, second)
    d.line(d.point(x, -5), d.point(x, 40))
    found = trim(d.sketch(), [], {}, gone, at, NEW)
    assert found
    assert tie in [rule.id for rule in found.sketch.constraints]


def test_a_curve_is_trimmed_as_it_is_shown_after_the_line_beside_it_turned():
    d = Bends()
    first, joint, last = d.point(-20, 0), d.point(0, 0), d.point(60, 0)
    d.line(first, joint)
    curve = d.bend(joint, last, (20, 0), (-20, 30))
    d.types[joint] = "smooth"
    d.line(d.point(30, -40), d.point(30, 60))
    d.fix(first, last)
    d.size("horizontal", 20, "origin", joint)
    d.size("vertical", "drop", joint, first)  # it was 0 when the handle was written
    sketch, variables = d.sketch(), [Variable(name="drop", value=10)]
    place = look_at(sketch, variables).start
    shown = shapes_at(sketch, place)[curve]
    found = trim(sketch, variables, {}, curve, (50, 10), NEW)
    assert found
    left = shapes_at(found.sketch, look_at(found.sketch, variables).start)[curve]
    for t in (0.25, 0.5, 0.75, 1):
        assert abs(shown.at(shown.nearest(left.at(t))) - left.at(t)) < 2e-5


@pytest.mark.parametrize("is_round", [False, True])
def test_a_point_at_the_very_top_doesnt_slide_off(is_round: bool):
    d = Bends()
    if is_round:
        middle = d.point(30, 0)
        shape = d.circle(middle, 30)
        d.fix(middle)
        d.size("radius", 30, shape)
    else:
        ends = d.point(0, 0), d.point(30, 60), d.point(60, 0)
        shape = d.conic(*ends)
        d.fix(*ends)
    top = d.point(30, 30)
    d.rule("coincident", top, shape)
    motion = look_at(d.sketch(), [])
    drag = motion.grab(top)
    for to in [(31, 29.9), (40, 25), (50, 15), (58, 3)]:
        drag.pull(to)
        assert off_curve(motion.sketch, drag.place, top, shape) < GOOD
    assert drag.at[0] > 45


def loose_arch() -> tuple[ecad.Model, ecad.Sketch, str, str]:
    """A loose conic with a point on it."""
    model = ecad.new("Arch")
    sketch = model.add_part("Plate").add_sketch("Outline")
    conic = sketch.conic((0, 0), (60, 0), (30, 60), 0.5).conic_id
    line = sketch.path([(20, 29), (20, 70)]).shapes[0]
    sketch.data.constraints.clear()
    sketch.data.dimensions.clear()
    shape = sketch.shape(line)
    assert shape.kind == "line"
    sketch.coincident(shape.start, conic)
    return model, sketch, conic, shape.start


def test_a_conic_stays_where_it_is_when_python_gives_it_another_rho():
    _, sketch, conic, point = loose_arch()
    before = dict(sketch.places)
    sketch.set_rho(conic, 0.7)
    after = dict(sketch.places)
    assert math.dist(before[point], after[point]) > 1
    for id in points_of(sketch.shape(conic)):
        assert math.dist(before[id], after[id]) < 0.01


def test_a_rho_can_be_put_right_after_its_variable_went_too_far():
    model, sketch, conic, _ = loose_arch()
    model.set_variable("full", 0.4)
    sketch.set_rho(conic, "full")
    model.set_variable("full", 1.4)
    assert model.problems
    sketch.set_rho(conic, 0.5)
    assert not model.problems
