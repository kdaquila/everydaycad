"""Tangents to something outside a sketch stay on their side of it."""

import json
import math
from collections.abc import Callable
from pathlib import Path

import pytest

import everydaycad as ecad
from everydaycad.api import Sketch
from everydaycad.format_types import Arc, Circle, Dimension, Line, PairConstraint
from everydaycad.motion import look_at
from everydaycad.since import SINCE


def near(at: object, off: float = 1e-5) -> object:
    return pytest.approx(at, abs=off)


class Beside:
    """A line or a circle in one sketch, and another sketch that is tied to it."""

    def __init__(self, on: str = "XY", **variables: float) -> None:
        self.model = ecad.new("Beside")
        for name, value in variables.items():
            self.model.set_variable(name, value)
        self.other = self.model.add_sketch("Other", on=on)
        self.own = self.model.add_sketch("Own", on=on)
        self.pivot = ""

    def line(self, *ends: tuple[float | str, float | str]) -> str:
        """The name that the own sketch has for a new line."""
        self.other.path(list(ends))
        return self.other.line_name(self.other.data.shapes[-1].id)

    def circle(
        self, across: float | str, x: float | str = 0, y: float | str = 0
    ) -> str:
        circle = self.other.circle(across, at=(x, y))
        self.pivot = circle.center
        return self.other.line_name(circle.circle_id)

    def loose(self) -> None:
        """Only sizes of circles stay."""
        self.own.data.constraints.clear()
        self.own.data.dimensions[:] = [
            it for it in self.own.data.dimensions if it.kind == "diameter"
        ]

    def ball(self, across: float, x: float, y: float = 0) -> str:
        """A circle in the own sketch that can go anywhere."""
        id = self.own.circle(across, at=(x, y)).circle_id
        self.loose()
        return id

    def change(self, **values: float) -> None:
        for name, value in values.items():
            self.model.set_variable(name, value)

    def center(self, id: str) -> str:
        shape = self.own.shape(id)
        assert isinstance(shape, Circle | Arc)
        return shape.center

    def middle(self, id: str) -> tuple[float, float]:
        return self.own.places[self.center(id)]

    def hold(self, id: str, x: float) -> None:
        """Keep the middle of a circle this far to the right."""
        items = ["origin", self.center(id)]
        size = Dimension(id="d90", kind="horizontal", items=items, value=x)
        self.own.data.dimensions.append(size)

    def messages(self) -> list[str]:
        return [it.message for it in self.model.problems]


def tangent(sketch: Sketch) -> PairConstraint:
    [rule] = [it for it in sketch.data.constraints if it.kind == "tangent"]
    assert isinstance(rule, PairConstraint)
    return rule


def said(sketch: Sketch) -> tuple[str | None, str | None]:
    rule = tangent(sketch)
    return rule.side, rule.touches


# As in the issue


@pytest.mark.parametrize("now", [50, 20, 400])
@pytest.mark.parametrize("is_right", [True, False])
def test_a_circle_stays_beside_an_edge(is_right: bool, now: float):
    model = ecad.new("Plate")
    model.set_variable("wide", 40)
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline")
    outline.rectangle("wide", 20)
    part.extrude(outline, 5, name="Plate")
    own = part.add_sketch("Own", on="XY")
    ball = own.circle(6, at=(43 if is_right else 37, 10))
    own.data.constraints.clear()
    own.data.dimensions[:] = [d for d in own.data.dimensions if d.kind == "diameter"]
    own.tangent(ball.circle_id, "plate/l2 & plate/top")
    assert said(own) == ("x" if is_right else "-x", None)
    model.set_variable("wide", now)
    assert own.places[ball.center] == near((now + (3 if is_right else -3), 10))
    assert model.problems == []


@pytest.mark.parametrize("now", [48, 41, 0, 300])
@pytest.mark.parametrize("is_first", [True, False])
def test_two_circles_stay_beside_each_other(is_first: bool, now: float):
    it = Beside(x=40)
    round, ball = it.circle(10, "x"), it.ball(4, 47)
    it.own.tangent(*((ball, round) if is_first else (round, ball)))
    assert said(it.own) == ("x", "outside")
    it.change(x=now)
    assert it.middle(ball) == near((now + 7, 0))
    assert it.messages() == []


# Everything else that can touch


@pytest.mark.parametrize("now", [48, 30])
def test_a_circle_stays_inside(now: float):
    it = Beside(x=40, across=10)
    round, ball = it.circle("across", "x"), it.ball(4, 43)
    it.own.tangent(ball, round)
    assert said(it.own) == ("x", "inside")
    it.change(x=now)
    assert it.middle(ball) == near((now + 3, 0))
    it.change(across=4.4)
    assert it.middle(ball) == near((now + 0.2, 0))
    assert it.messages() == []
    it.change(across=3)
    [message] = it.messages()
    assert 'says "inside"' in message


def test_a_ring_stays_around():
    it = Beside(across=10)
    round = it.circle("across")
    ring = it.ball(20, 5)
    it.own.tangent(ring, round)
    assert said(it.own) == ("x", "around")
    it.change(across=30)
    [message] = it.messages()
    assert 'says "around"' in message


@pytest.mark.parametrize("now", [55, 30, 200])
@pytest.mark.parametrize("is_turned", [True, False])
def test_a_line_stays_beside_a_circle(is_turned: bool, now: float):
    it = Beside(x=40)
    round = it.circle(10, "x")
    ends = [(45.0, -20.0), (45.0, 20.0)]
    line = it.own.path(ends[::-1] if is_turned else ends).shapes[0]
    it.loose()
    it.own.vertical(line)
    it.own.tangent(line, round)
    assert said(it.own) == ("x", None)
    it.change(x=now)
    assert [x for x, _ in it.own.places.values()] == near([now + 5] * 2)
    assert it.messages() == []


@pytest.mark.parametrize("now", [70, 20])
def test_an_arc_that_ends_on_what_it_touches(now: float):
    it = Beside(x=40)
    edge = it.line(("x", -50), ("x", 50))
    arc = it.own.arc((40, 0), (50, -10), 10)
    it.own.data.dimensions.clear()
    it.own.data.constraints.clear()
    middle = it.own.places[arc.center]
    assert middle == near((50, 0))
    it.own.coincident(arc.start, edge)
    it.own.tangent(arc.arc_id, edge)
    assert said(it.own) == ("x", None)
    it.change(x=now)
    assert it.own.places[arc.start][0] == near(now)
    assert it.own.places[arc.center][0] > now + 1
    assert it.messages() == []


@pytest.mark.parametrize("now", [65, 20])
def test_a_conic_beside_a_circle(now: float):
    it = Beside(x=40)
    round = it.circle(10, "x")
    conic = it.own.conic((60, -20), (60, 20), (30, 0)).conic_id
    it.loose()
    it.own.tangent(conic, round)
    assert said(it.own) == ("x", None)
    it.change(x=now)
    assert it.messages() == []
    shape = it.own.shape(conic)
    ends = (it.own.places[getattr(shape, end)][0] for end in ("start", "end"))
    assert min(ends) > now


def test_a_wave_touches_with_the_same_bend():
    """It has a top and a bottom, and either could touch."""
    it = Beside(y=100)
    line = it.line((-50, "y"), (50, "y"))
    [wave] = it.own.path([(0, 100), (30, 100)]).shapes
    it.loose()
    it.own.bend(wave)
    it.own.set_handle(wave, "start", (10, 30))
    it.own.set_handle(wave, "end", (-10, -30))
    top = max(y for _, y in _along(it.own, wave))
    it.change(y=top)
    it.own.tangent(wave, line)
    assert said(it.own) == ("-y", None)
    low = min(y for _, y in _along(it.own, wave))
    it.change(y=low)
    assert it.messages() == []
    assert max(y for _, y in _along(it.own, wave)) == near(low, 1e-2)


def _along(sketch: Sketch, id: str) -> list[tuple[float, float]]:
    from everydaycad.tracks import along, track_of

    places = {"origin": (0.0, 0.0), **sketch.places}
    track = track_of(sketch.data, places, id, 0.5)
    return [(it.real, it.imag) for it in along(track, places, 400)]


def test_what_moves_past_a_corner():
    """Both of its sides are on the wrong side then."""
    it = Beside(wide=40, high=20)
    right = it.line(("wide", -50), ("wide", 50))
    top = it.line((-50, "high"), (90, "high"))
    ball = it.ball(6, 43, 23)
    it.own.tangent(ball, right)
    it.own.tangent(ball, top)
    it.change(wide=80, high=60)
    assert it.middle(ball) == near((83, 63))
    it.change(wide=5, high=3)
    assert it.middle(ball) == near((8, 6))
    assert it.messages() == []


@pytest.mark.parametrize(("on", "side"), [("XZ", "z"), ("YZ", "z"), ("XY", "y")])
def test_sides_go_by_the_axes_of_the_document(on: str, side: str):
    it = Beside(on, y=10)
    line, ball = it.line((-50, "y"), (50, "y")), it.ball(6, 0, 13)
    it.own.tangent(ball, line)
    assert said(it.own) == (side, None)


# What can't be


def test_it_is_flagged_if_it_cannot_stay():
    it = Beside(x=40)
    line, ball = it.line(("x", -50), ("x", 50)), it.ball(6, 43)
    it.own.tangent(ball, line)
    it.hold(ball, 43)
    assert it.messages() == []
    it.change(x=46)
    [message] = it.messages()
    assert 'can\'t stay on the side it says, which is "x"' in message


def test_two_circles_are_flagged_if_they_cannot_stay():
    it = Beside(x=40)
    round, ball = it.circle(10, "x"), it.ball(4, 47)
    it.own.tangent(ball, round)
    it.own.coincident(it.center(ball), "x-axis")
    it.hold(ball, 47)
    assert it.messages() == []
    it.change(x=54)
    assert it.messages() == [
        f'{tangent(it.own).id} can\'t stay on the side it says, which is "x" of what '
        "it touches. Make it tangent again where it should be, or change its side."
    ]
    it.own.set_tangent(tangent(it.own).id, side="-x")
    assert it.messages() == []
    assert it.middle(ball) == near((47, 0))


def test_a_line_that_turned_too_far_is_flagged():
    it = Beside(x=40, y=50)
    line, ball = it.line((40, 10), ("x", "y")), it.ball(6, 43, 30)
    it.own.tangent(ball, line)
    it.change(x=90, y=11)
    [message] = it.messages()
    assert "runs another way now" in message
    assert "Make it tangent again." in message


# Files that don't say it


def bare(it: Beside) -> None:
    rule = tangent(it.own)
    rule.side = rule.touches = None


def test_an_old_file_is_as_it_was():
    it = Beside(x=40)
    line, ball = it.line(("x", -50), ("x", 50)), it.ball(6, 43)
    it.own.tangent(ball, line)
    bare(it)
    it.change(x=50)
    assert it.middle(ball) == near((47, 0))
    assert said(it.own) == (None, None)


CHANGES: list[Callable[[Sketch], object]] = [
    lambda own: own.circle(3, at=(-40, -40)),
    lambda own: own.set_dimension(own.data.dimensions[0].id, 5),
    lambda own: own.coincident(own.data.points[0].id, "x-axis"),
]


@pytest.mark.parametrize("change", CHANGES)
def test_an_old_file_gets_it_when_the_sketch_changes(
    change: Callable[[Sketch], object],
):
    it = Beside(x=40)
    round, ball = it.circle(10, "x"), it.ball(4, 47)
    it.own.tangent(ball, round)
    bare(it)
    change(it.own)
    assert said(it.own) == ("x", "outside")


# Changing the sketch on purpose


@pytest.mark.parametrize("is_moved", [False, True])
def test_it_can_be_put_all_around_a_circle(is_moved: bool):
    """What someone does in the sketch isn't held back by the side."""
    it = Beside(x=40)
    round, ball = it.circle(10, "x"), it.ball(4, 46, 4)
    line = it.line((33, -50), (33, 50))
    it.own.tangent(ball, round)
    if is_moved:
        it.change(x=33 + 4)
    it.own.coincident(it.center(ball), line)
    side, touches = said(it.own)
    assert side is not None
    assert side.startswith("-x")
    assert touches == "outside"
    assert it.middle(ball)[0] == near(33)
    assert it.messages() == []


def test_a_new_size_can_take_it_around():
    it = Beside(x=40)
    round, ball = it.circle(10, "x"), it.ball(4, 47)
    arm = it.own.path([(40, 0), (47, 0)]).shapes[0]
    it.loose()
    line = it.own.shape(arm)
    assert isinstance(line, Line)
    it.own.coincident(line.start, it.other.point_name(it.pivot))
    it.own.coincident(line.end, it.center(ball))
    it.own.tangent(ball, round)
    angle = it.own.dimension("x-axis", arm, value=20, kind="angle")
    assert said(it.own) == ("x", "outside")
    it.own.set_dimension(angle, 105)
    assert said(it.own) == ("y", "outside")
    turned = math.radians(105)
    assert it.middle(ball) == near((40 + 7 * math.cos(turned), 7 * math.sin(turned)))
    assert it.messages() == []


def test_a_new_one_goes_by_where_things_are_now():
    """Not by where they were drawn before what they are tied to moved."""
    it = Beside(x=40)
    edge, other = it.line(("x", -50), ("x", 50)), it.line((60, -50), (60, 50))
    ball = it.ball(6, 40)
    it.own.data.dimensions.clear()
    it.own.coincident(it.center(ball), edge)
    it.change(x=100)
    it.own.tangent(ball, other)
    assert said(it.own) == ("x", None)
    assert it.middle(ball) == near((100, 0))


def test_a_drag_goes_all_around():
    it = Beside()
    round, ball = it.circle(10), it.ball(4, 7)
    it.own.tangent(ball, round)
    outside = it.own._outside()  # pyright: ignore[reportPrivateUsage]
    motion = look_at(it.own.data, [], outside)
    center = it.center(ball)
    drag = motion.grab(center, (7, 0), [])
    place = motion.start
    for step in range(1, 25):
        angle = math.pi * step / 24
        place = drag.pull((7 * math.cos(angle), 7 * math.sin(angle)))
    assert place.points[center] == near((-7, 0), 1e-3)


def test_set_tangent():
    it = Beside(x=40)
    round, ball = it.circle(10, "x"), it.ball(4, 47)
    it.own.tangent(ball, round)
    id = tangent(it.own).id
    it.own.set_tangent(id, touches="inside")
    assert it.middle(ball) == near((43, 0))
    it.own.set_tangent(id, side="-x", touches="outside")
    assert it.middle(ball) == near((33, 0))
    with pytest.raises(ValueError, match="side"):
        it.own.set_tangent(id, side="left")
    level = it.own.coincident(it.center(ball), "x-axis")
    with pytest.raises(ValueError, match="isn't a tangent to something outside"):
        it.own.set_tangent(level, side="x")


def test_only_circles_touch_from_the_inside():
    it = Beside(x=40)
    line, ball = it.line(("x", -50), ("x", 50)), it.ball(6, 43)
    it.own.tangent(ball, line)
    with pytest.raises(ValueError, match="isn't between two circles"):
        it.own.set_tangent(tangent(it.own).id, touches="inside")
    tangent(it.own).touches = "inside"
    assert any("two circles or arcs" in it for it in it.messages())


def test_only_a_tangent_to_something_outside_has_a_side():
    it = Beside()
    a, b = it.ball(4, 0), it.ball(4, 4)
    it.own.tangent(a, b)
    assert said(it.own) == (None, None)
    tangent(it.own).side = "x"
    [message] = it.messages()
    assert "Only a tangent to something outside" in message


def test_it_is_in_the_file(tmp_path: Path):
    it = Beside(x=40)
    round, ball = it.circle(10, "x"), it.ball(4, 47)
    it.own.tangent(ball, round)
    path = tmp_path / "beside.ecad.json"
    it.model.save(path)
    text = json.loads(path.read_text("utf-8"))
    [rule] = [
        rule
        for rule in text["documents"][0]["steps"][1]["constraints"]
        if rule["kind"] == "tangent"
    ]
    assert (rule["side"], rule["touches"]) == ("x", "outside")
    assert SINCE["PairConstraint.side"] == SINCE["PairConstraint.touches"] == "0.2"


# Two answers on the same side, and what else is in the sketch


@pytest.mark.parametrize("now", [44, 50, 90, 10])
def test_a_small_ball_stays_beside_a_wheel(now: float):
    """Both answers are at the lower half of the wheel, so the words fit both."""
    beside = Beside(at=40)
    ground, wheel = beside.line((0, 0), (200, 0)), beside.circle(10, "at", 5)
    ball = beside.ball(1, 43.2, 0.5)
    beside.own.tangent(ball, ground)
    beside.own.tangent(ball, wheel)
    beside.change(at=now)
    assert beside.middle(ball) == near((now + math.sqrt(10), 0.5))
    assert not beside.messages()


@pytest.mark.parametrize("now", [6, 30, 200])
def test_a_ball_stays_in_the_valley_on_two_circles(now: float):
    beside = Beside(up=1)
    left, right = beside.circle(10, 0, "up"), beside.circle(10, 12, "up")
    ball = beside.ball(6, 6, 6.3)
    beside.own.tangent(ball, left)
    beside.own.tangent(ball, right)
    beside.change(up=now)
    assert beside.middle(ball) == near((6, now + math.sqrt(28)))


@pytest.mark.parametrize("high", [3.5, 1, 0.2])
def test_a_ball_on_an_upright_line_stays_above(high: float):
    """Near the level of the center, the words don't even say above or below."""
    x = math.sqrt(49 - high**2)
    beside = Beside(up=1)
    wheel, post = beside.circle(10, 0, "up"), beside.line((x, 0), (x, 100))
    ball = beside.ball(4, x, 1 + high)
    beside.own.coincident(beside.center(ball), post)
    beside.own.tangent(ball, wheel)
    beside.change(up=40)
    assert beside.middle(ball) == near((x, 40 + high), 1e-3)


def test_nothing_else_moves_along():
    beside = Beside(at=40)
    wheel = beside.circle(10, "at")
    ball, other = beside.ball(4, 47), beside.ball(5, 0, 60)
    beside.own.tangent(ball, wheel)
    beside.change(at=60)
    assert beside.middle(ball) == near((67, 0))
    assert beside.middle(other) == near((0, 60))


@pytest.mark.parametrize("is_tied", [False, True])
@pytest.mark.parametrize("now", [85, 60, 20])
def test_no_corner_turns_over(now: float, is_tied: bool):
    """A triangle at the origin could go up or down, and its sizes don't say which."""
    beside = Beside(up=100)
    wheel, own = beside.circle(10, 30, "up"), beside.own
    ball = beside.ball(4, 30, 93)
    own.path([(0, 0), (12, 0), (6, 5.2915)], closed=True)
    own.data.constraints.clear()
    own.data.dimensions[:] = [it for it in own.data.dimensions if it.items == [ball]]
    lines = [it for it in own.data.shapes if isinstance(it, Line)]
    base, right, left = (it.id for it in lines)
    own.coincident(lines[0].start, "origin")
    own.horizontal(base)
    for line, long in ((base, 12), (right, 8), (left, 8)):
        own.dimension(line, value=long)
    if is_tied:
        own.dimension(beside.center(ball), lines[1].start, kind="horizontal")
    own.tangent(ball, wheel)
    beside.change(up=now)
    assert beside.middle(ball) == near((30, now - 7))
    assert own.places[lines[2].start] == near((6, math.sqrt(28)))
    assert not beside.messages()


@pytest.mark.parametrize("now", [60, 100, 160])
def test_a_loose_conic_follows_far(now: float):
    beside = Beside(at=40)
    edge = beside.line(("at", 0), ("at", 100))
    conic = beside.own.conic((60, 30), (60, 70), (20, 50)).conic_id
    beside.loose()
    beside.own.tangent(conic, edge)
    beside.change(at=now)
    assert not beside.messages()


def test_the_exact_way_only_counts_with_its_words():
    beside = Beside(at=40)
    wheel = beside.circle(10, "at")
    ball = beside.ball(4, 40 + 7 * math.cos(0.2), 7 * math.sin(0.2))
    beside.own.tangent(ball, wheel)
    rule = tangent(beside.own)
    assert rule.side == "x"
    assert rule.toward == near((0.9801, 0.1987, 0), 1e-9)
    beside.own.set_tangent(rule.id, side="-x")
    assert rule.toward is None
    assert beside.middle(ball)[0] < 34
    # As if someone wrote it in the file.
    rule.toward = (0.9801, 0.1987, 0)
    assert beside.middle(ball)[0] < 34
