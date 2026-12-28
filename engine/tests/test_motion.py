"""Dragging a sketch, and swaying what is loose in it."""

import math
import random
from collections.abc import Callable

import pytest
from dormant import dormant
from sketches import Drawing, every_kind, flips, mixed, slanted, straight, worst

from everydaycad.formulas import Formulas
from everydaycad.motion import Drag, Motion, look_at
from everydaycad.relations import Place, SketchError
from everydaycad.solver import check

type Spot = tuple[float, float]


def motion(drawing: Drawing) -> Motion:
    return Motion(drawing.sketch(), Formulas())


def anchored(w: float = 60, h: float = 40) -> Drawing:
    drawing = Drawing()
    corners = drawing.rectangle(0, 0, w, h)
    drawing.rule("coincident", corners[0], "origin")
    return drawing


def moved(motion: Motion, drag: Drag) -> set[str]:
    before, after = motion.start, drag.place
    return {
        id
        for id in before.points
        if math.dist(before.points[id], after.points[id]) > 1e-6
    } | {id for id in before.radii if abs(before.radii[id] - after.radii[id]) > 1e-6}


# What a pull follows


@pytest.mark.parametrize(
    ("to", "corner", "others"),
    [
        ((80, 45), (80, 40), {"p2", "p3"}),
        ((65, 70), (60, 70), {"p3", "p4"}),
        ((30, 38), (30, 40), {"p2", "p3"}),
    ],
)
def test_a_corner_changes_the_width_or_the_height(
    to: Spot, corner: Spot, others: set[str]
):
    it = motion(anchored())
    drag = it.grab("p3")
    news = drag.pull(to)
    assert drag.at == pytest.approx(corner)
    assert moved(it, drag) == others == news.points.keys()


def test_the_choice_lasts_for_the_whole_drag():
    drag = motion(anchored()).grab("p3")
    drag.pull((62, 40))
    drag.pull((70, 90))
    assert drag.at == pytest.approx((70, 40))


def test_a_free_point_follows_everywhere():
    drawing = Drawing()
    p = [drawing.point(*at) for at in ((0, 0), (10, 0), (10, 10))]
    drawing.line(p[0], p[1])
    drawing.line(p[1], p[2])
    it = motion(drawing)
    drag = it.grab("p2")
    drag.pull((14, 3))
    drag.pull((-7, -9))
    assert drag.at == pytest.approx((-7, -9))
    assert moved(it, drag) == {"p2"}


def test_a_fixed_shape_moves_as_one():
    drawing = Drawing()
    corners = drawing.rectangle(5, 5, 20, 10)
    drawing.size("distance", 20, corners[4])
    drawing.size("distance", 10, corners[5])
    it = motion(drawing)
    drag = it.grab("p1")
    drag.pull((50, -30))
    assert drag.place.points["p3"] == pytest.approx((70, -20))
    assert it.freedoms == 2


def test_a_line_keeps_its_length_and_angle_if_it_can():
    drawing = Drawing()
    p = [drawing.point(*at) for at in ((0, 0), (10, 4), (20, 0))]
    first = drawing.line(p[0], p[1])
    drawing.line(p[1], p[2])
    it = motion(drawing)
    drag = it.grab(first, (3, 1))
    drag.pull((3, 11))
    assert moved(it, drag) == {"p1", "p2"}
    (ax, ay), (bx, by) = drag.place.points["p1"], drag.place.points["p2"]
    assert (bx - ax, by - ay) == pytest.approx((10, 4))


def test_a_side_of_a_rectangle():
    drag = motion(anchored()).grab("l2")
    drag.pull((95, 25))
    assert drag.place.points["p3"] == pytest.approx((95, 40))


def test_a_circle_is_resized_by_its_edge_and_moved_by_its_center():
    drawing = Drawing()
    circle = drawing.circle(drawing.point(10, 0), 5)
    drag = motion(drawing).grab(circle, (15, 0))
    drag.pull((18, 0))
    assert drag.place.radii[circle] == pytest.approx(8)
    assert drag.place.points["p1"] == pytest.approx((10, 0))

    drawing.size("radius", 5, circle)
    drag = motion(drawing).grab(circle, (15, 0))
    drag.pull((18, 0))
    assert drag.place.points["p1"] == pytest.approx((13, 0))
    drag = motion(drawing).grab("p1")
    drag.pull((20, 7))
    assert drag.at == pytest.approx((20, 7))


def test_stays_where_it_was_left():
    drag = motion(anchored()).grab("p3")
    drag.pull((82, 41))
    drawing = anchored()
    drawing.points = {id: drag.place.points[id] for id in drawing.points}
    again = motion(drawing).start.points
    for id, at in drag.place.points.items():
        assert again[id] == pytest.approx(at, abs=1e-9)


def test_a_held_point_says_so():
    drawing = anchored()
    drawing.size("distance", 60, "l1")
    drawing.size("distance", 40, "l2")
    it = motion(drawing)
    assert it.freedoms == 0
    assert it.loose == []
    assert it.list_freedoms() == []
    drag = it.grab("p3")
    assert not drag.can_move
    assert drag.pull((90, 90)) == Place({}, {})
    assert not it.grab("origin").can_move
    assert not motion(anchored()).grab("p1").can_move


@pytest.mark.parametrize(
    ("item", "message"), [("s1", "curve can't"), ("p9", 'no "p9"')]
)
def test_refuses_to_grab(item: str, message: str):
    drawing = Drawing()
    drawing.curve(drawing.point(0, 0), drawing.point(9, 9))
    with pytest.raises(SketchError, match=message):
        motion(drawing).grab(item)


# Awkward poses


def arm(*spots: Spot) -> Drawing:
    """Two links from the origin."""
    drawing = Drawing()
    p = [drawing.point(*at) for at in ((0, 0), *spots)]
    drawing.rule("coincident", p[0], "origin")
    for a, b in ((p[0], p[1]), (p[1], p[2])):
        drawing.size("distance", 10, drawing.line(a, b))
    return drawing


def bend(place: Place) -> float:
    (bx, by), (cx, cy) = place.points["p2"], place.points["p3"]
    return bx * cy - by * cx


def test_an_elbow_stays_bent_the_same_way():
    drawing = arm((8, 6), (16, 0))
    drag = motion(drawing).grab("p3")
    assert bend(drag.place) < 0
    for x in [*range(16, 40), *range(40, 5, -1)]:  # far past where it is straight
        drag.pull((x, 0))
        assert worst(drawing.sketch(), drag.place) < 1e-8
        assert math.dist(drag.at, (0, 0)) <= 20 + 1e-8
        assert bend(drag.place) <= 1e-6
    assert drag.at[0] == pytest.approx(6, abs=1e-3)
    assert bend(drag.place) < -1


def test_out_of_reach_stops_at_the_nearest_place():
    """Only the second link turns, because that follows the pull well enough."""
    drag = motion(arm((8, 6), (16, 0))).grab("p3")
    drag.pull((30, 40))
    drag.pull((30, 40))
    length = math.dist((8, 6), (30, 40))
    assert drag.at == pytest.approx((8 + 220 / length, 6 + 340 / length), abs=0.01)


def test_starting_from_a_straight_arm():
    """Straight out, the end can only start off sideways."""
    drag = motion(arm((10, 0), (20, 0))).grab("p3")
    drag.pull((19, 6))
    drag.pull((13, 14))
    length = math.hypot(3, 14)
    assert drag.at == pytest.approx((10 + 30 / length, 140 / length), abs=1e-3)
    drag = motion(arm((10, 0), (20, 0))).grab("p2")
    drag.pull((9, 6))
    assert math.hypot(*drag.at) == pytest.approx(10)


def test_a_crank_starts_from_its_highest_point():
    """There the slider doesn't seem to move yet, though it has to."""
    drawing = Drawing()
    p = [drawing.point(*at) for at in ((0, 0), (0, 10), (0, -20))]
    drawing.rule("coincident", p[0], "origin")
    drawing.rule("vertical", "origin", p[2])
    drawing.size("distance", 10, drawing.line(p[0], p[1]))
    drawing.size("distance", 30, drawing.line(p[1], p[2]))
    drag = motion(drawing).grab(p[1])
    for step in range(1, 60):
        turn = step * math.pi / 60
        drag.pull((10 * math.sin(turn), 10 * math.cos(turn)))
        assert worst(drawing.sketch(), drag.place) < 1e-8
    assert drag.at[1] < -9.9
    assert drag.place.points[p[2]][1] < -39


def test_a_rectangle_cannot_be_pulled_through_itself():
    drag = motion(anchored()).grab("p3")
    for x in range(60, -40, -5):
        drag.pull((x, 40))
        assert drag.at[0] > 0
    drag.pull((25, 40))
    assert drag.at == pytest.approx((25, 40))


def test_an_arc_cannot_be_pulled_past_nothing():
    drawing = Drawing()
    c, a, b = (drawing.point(*at) for at in ((0, 0), (10, 0), (0, 10)))
    drawing.rule("coincident", c, "origin")
    drawing.size("radius", 10, drawing.arc(c, a, b))
    drawing.rule("horizontal", c, a)
    it = motion(drawing)
    drag = it.grab(b)
    for turn in range(90, -60, -4):
        before = drag.place
        at = math.radians(turn)
        drag.pull((10 * math.cos(at), 10 * math.sin(at)))
        assert not flips(drawing.sketch(), before, drag.place)
    assert drag.at[1] > 0


def test_a_pull_needs_a_place():
    with pytest.raises(SketchError):
        motion(anchored()).grab("p3").pull((math.nan, 0))


# Rattle


def test_lists_each_freedom_of_a_rectangle():
    it = motion(anchored())
    assert it.freedoms == 2
    assert it.loose == ["p2", "p3", "p4", "l1", "l2", "l3", "l4"]
    assert sorted(it.list_freedoms()) == [["p2", "p3"], ["p3", "p4"]]
    before = it.start
    for number in range(2):
        sway = it.sway(number)
        assert len(sway.frames) == 21
        assert sway.rest == 10
        assert sway.frames[10].points.items() <= before.points.items()
        first, last = (max(sway.frames[n].points.values()) for n in (0, -1))
        assert first != last
    assert it.start == before


def test_a_circle_sways_in_size():
    drawing = Drawing()
    circle = drawing.circle(drawing.point(0, 0), 5)
    drawing.rule("coincident", "p1", "origin")
    it = motion(drawing)
    assert it.list_freedoms() == [[circle]]
    assert it.loose == [circle]


# Everything at once


@pytest.mark.parametrize("number", range(len(every_kind())))
@pytest.mark.parametrize("anchor", [False, dormant(True)])
@pytest.mark.parametrize("times", [1, dormant(3)])
def test_everything_holds_whatever_moves(number: int, anchor: bool, times: int):
    drawing = every_kind()[number]
    if anchor:
        if "origin" in str(drawing.dimensions):
            pytest.skip("It is tied down already.")
        drawing.rule("coincident", "p1", "origin")
    sketch, chance = drawing.sketch(), random.Random(7)
    it = Motion(sketch, Formulas())
    assert worst(sketch, it.start) < 1e-8
    assert check(sketch, Formulas()).freedoms == it.freedoms

    freedoms = it.list_freedoms()
    assert len(freedoms) == it.freedoms
    for number, moves in enumerate(freedoms):
        sway = it.sway(number)
        assert len(sway.frames) > 1, moves
        for frame in sway.frames:
            whole = Place(it.start.points | frame.points, it.start.radii | frame.radii)
            assert worst(sketch, whole) < 1e-8

    for item in it.loose * times:
        drag = it.grab(item)
        x, y = drag.at
        step, way = chance.choice([0.5, 2, 30]), chance.uniform(0, math.tau)
        for _ in range(8):
            before = drag.place
            way += chance.uniform(-0.7, 0.7)
            x, y = x + step * math.cos(way), y + step * math.sin(way)
            drag.pull((x, y))
            assert worst(sketch, drag.place) < 1e-8
            if step < 1:
                assert not flips(sketch, before, drag.place)


@pytest.mark.parametrize("make", [dormant(slanted), dormant(straight), mixed])
def test_big_sketches(make: Callable[[], Drawing]):
    """Only that it is right. `solver_speed.py` says how fast it is."""
    drawing = make()
    assert drawing.rules >= 200
    it = motion(drawing)
    assert check(drawing.sketch(), Formulas()).freedoms == it.freedoms
    listed = it.list_freedoms()
    assert len(listed) == it.freedoms
    points = it.start.points.keys()
    assert {i for moves in listed for i in moves} & points == set(it.loose) & points


# What the first review found


def test_a_line_that_got_very_short_does_not_come_out_reversed():
    sketch = every_kind()[3].sketch()
    drag = Motion(sketch, Formulas()).grab("p2")
    for to in [(41.22163786508354, 5.8078382606773), (68.20117343030472, -28.99513325)]:
        drag.pull(to)
        assert worst(sketch, drag.place) < 1e-6


@pytest.mark.parametrize("number", range(len(every_kind())))
@pytest.mark.parametrize("pulls", [12, dormant(40)])
def test_long_pulls_hold_everything(number: int, pulls: int):
    sketch = every_kind()[number].sketch()
    motion = Motion(sketch, Formulas())
    chance = random.Random(number)
    for _ in range(pulls):
        item = chance.choice(motion.loose)
        try:
            drag = motion.grab(item)
        except SketchError:  # A curve.
            continue
        for _ in range(3):
            x, y = drag.at
            far = motion.size * chance.choice([0.1, 1, 5])
            drag.pull((chance.gauss(x, far), chance.gauss(y, far)))
            assert worst(sketch, drag.place) < 1e-6


def test_every_place_has_to_be_a_number():
    drawing = Drawing()
    drawing.point(math.nan, 0)
    with pytest.raises(SketchError, match="ordinary number"):
        look_at(drawing.sketch(), [])
