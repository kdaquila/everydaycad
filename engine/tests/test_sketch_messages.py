"""Dragging and Rattle through the local server, as the page will do it."""

import math
from copy import deepcopy
from pathlib import Path

import pytest
from curves import Bends
from sketches import Drawing, slanted, worst
from test_server import Browser, Message, ask, run

from everydaycad.relations import Place


def rectangle() -> Drawing:
    drawing = Drawing()
    corners = drawing.rectangle(0, 0, 60, 40)
    drawing.rule("coincident", corners[0], "origin")
    drawing.size("distance", "wide", corners[4])
    return drawing


def sent(drawing: Drawing) -> Message:
    sketch = drawing.sketch().model_dump(mode="json", exclude_defaults=True)
    return {"sketch": sketch, "variables": [{"name": "wide", "value": 60}]}


def test_looks_at_a_sketch(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws = await browser.connect()
        drawing = rectangle()
        looked = await ask(ws, kind="look", **sent(drawing))
        assert looked["freedoms"] == 1
        assert looked["loose"] == ["p3", "p4", "l2", "l3", "l4"]
        assert looked["clashing"] == []
        assert looked["place"]["points"]["p3"] == [60, 40]
        assert "problem" not in looked

        drawing.size("distance", 50, "l3")
        looked = await ask(ws, kind="look", **sent(drawing))
        assert {"d1", "d2"} <= set(looked["clashing"])
        assert "at once" in looked["problem"]
        assert "place" not in looked
        assert "freedoms" not in looked

    run(tmp_path, test)


def test_drags(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws = await browser.connect()
        failed = await ask(ws, kind="pull", to=[1, 2])
        assert failed["kind"] == "failed"

        grabbed = await ask(ws, kind="grab", item="p3", **sent(rectangle()))
        assert grabbed["can_move"] is True
        assert grabbed["at"] == [60, 40]
        for y in (45, 50, 70):
            pulled = await ask(ws, kind="pull", to=[80, y])
            assert pulled["at"] == pytest.approx([60, y])
        assert pulled["place"]["points"].keys() == {"p3", "p4"}

        held = await ask(ws, kind="grab", item="l1", at=[5, 0], **sent(rectangle()))
        assert held["can_move"] is False
        assert held["at"] == [5, 0]
        pulled = await ask(ws, kind="pull", to=[80, 9])
        assert pulled["place"] == {"points": {}, "radii": {}}

    run(tmp_path, test)


def test_says_what_holds_something(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws = await browser.connect()
        drawing = rectangle()
        tie = next(r.id for r in drawing.sketch().constraints if "origin" in r.items)
        grabbed = await ask(ws, kind="grab", item="p1", **sent(drawing))
        assert grabbed["can_move"] is False
        assert grabbed["held_by"] == [tie]
        loose = await ask(ws, kind="grab", item="p3", **sent(drawing))
        assert loose["held_by"] == []

    run(tmp_path, test)


def test_what_is_selected_moves_as_one(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws = await browser.connect()
        drawing = Drawing()
        a, b, c = (drawing.point(*at) for at in ((0, 0), (10, 5), (30, 30)))
        drawing.line(a, b)
        await ask(ws, kind="grab", item=a, others=[a, c], **sent(drawing))
        pulled = await ask(ws, kind="pull", to=[4, 3])
        points = pulled["place"]["points"]
        assert points[a] == pytest.approx([4, 3])
        assert points[c] == pytest.approx([34, 33])
        assert b not in points

    run(tmp_path, test)


def test_tries_out_a_constraint(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws = await browser.connect()
        drawing = rectangle()
        drawing.rule("parallel", "l1", "l3")
        new = drawing.sketch().constraints[-1].id
        looked = await ask(ws, kind="look", new=[new], **sent(drawing))
        assert looked["adds_nothing"] is True

        drawing = rectangle()
        drawing.rule("equal", "l1", "l2")
        new = drawing.sketch().constraints[-1].id
        looked = await ask(ws, kind="look", new=[new], **sent(drawing))
        assert looked["adds_nothing"] is False
        assert looked["place"]["points"]["p3"] == pytest.approx([60, 60])

    run(tmp_path, test)


def test_what_is_tied_to_a_curve_follows_its_shape(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws = await browser.connect()
        drawing = Bends()
        a, b = drawing.point(0, 0), drawing.point(40, 0)
        curve = drawing.bend(a, b, (10, 20), (-10, 20))
        point = drawing.point(20, 15)
        drawing.rule("coincident", point, curve)
        asked = sent(drawing)
        for high in (22, 25, 30):
            before = deepcopy(asked["sketch"])
            shape = asked["sketch"]["shapes"][0]
            shape["start_handle"], shape["end_handle"] = [10, high], [-10, high]
            reply = await ask(ws, kind="reshape", before=before, **asked)
            points = reply["place"]["points"]
            assert points[a] == pytest.approx([0, 0], abs=1e-5)
            assert points[b] == pytest.approx([40, 0], abs=1e-5)
            assert points[point] == pytest.approx([20, high * 0.75], abs=1e-5)
            asked["sketch"]["points"][2]["at"] = points[point]

    run(tmp_path, test)


def test_ties_to_what_is_outside(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws = await browser.connect()
        drawing = Drawing()
        point = drawing.point(3, 4)
        edge = "plate/top & plate/l1"
        drawing.rule("coincident", point, edge)
        outside = {edge: {"points": [[0, 0], [10, 0]]}}
        looked = await ask(ws, kind="look", outside=outside, **sent(drawing))
        assert looked["place"]["points"].keys() == {point}
        assert looked["place"]["points"][point] == pytest.approx([3, 0], abs=0.1)
        assert looked["loose"] == [point]
        # Without it, the point is simply free.
        looked = await ask(ws, kind="look", **sent(drawing))
        assert looked["freedoms"] == 2

    run(tmp_path, test)


def test_takes_out_a_piece(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws = await browser.connect()
        drawing = Drawing()
        drawing.line(drawing.point(0, 0), drawing.point(60, 0))
        drawing.line(drawing.point(40, -20), drawing.point(40, 20))
        ids = {
            "points": ["p8", "p9", "p10", "p11"],
            "shape": "l9",
            "constraints": ["c8", "c9", "c10", "c11"],
        }
        asked = {**sent(drawing), "kind": "trim", "item": "l1", "new_ids": ids}
        cut = (await ask(ws, **asked, at=[50, 1]))["cut"]
        assert cut["piece"] == [[40, 0], [60, 0]]
        assert cut["picks"] == {}
        assert cut["sketch"]["constraints"] == [
            {"id": "c8", "kind": "coincident", "items": ["p8", "l2"]}
        ]
        # Nothing crosses it once the other line is somewhere else.
        drawing.points["p3"] = (70, -20)
        drawing.points["p4"] = (70, 20)
        whole = await ask(ws, **{**asked, **sent(drawing)}, at=[50, 1])
        assert whole["kind"] == "trimmed"
        assert "cut" not in whole
        failed = await ask(ws, **{**asked, "item": "l7"}, at=[50, 1])
        assert failed["kind"] == "failed"

    run(tmp_path, test)


def test_a_drag_belongs_to_one_page(tmp_path: Path):
    async def test(browser: Browser) -> None:
        one, two = await browser.connect(), await browser.connect()
        await ask(one, kind="grab", item="p3", **sent(rectangle()))
        assert (await ask(two, kind="pull", to=[60, 50]))["kind"] == "failed"
        assert (await ask(one, kind="pull", to=[60, 50]))["at"] == [60, 50]
        # A grab that fails lets go of what was held.
        assert (await ask(one, kind="grab", item="p99", **sent(rectangle())))[
            "kind"
        ] == "failed"
        assert (await ask(one, kind="pull", to=[60, 60]))["kind"] == "failed"

    run(tmp_path, test)


def test_plays_what_is_loose(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws = await browser.connect()
        assert (await ask(ws, kind="sway", freedom=0))["kind"] == "failed"
        rattled = await ask(ws, kind="rattle", **sent(rectangle()))
        assert rattled["freedoms"] == [["p3", "p4"]]
        assert rattled["stuck"] == []
        swayed = await ask(ws, kind="sway", freedom=0)
        assert len(swayed["frames"]) == 21
        rest = swayed["frames"][swayed["rest"]]
        assert rest["points"] == {"p3": [60, 40], "p4": [0, 40]}
        for freedom in (1, -1):
            assert (await ask(ws, kind="sway", freedom=freedom))["kind"] == "failed"

        # Its middle seems to go sideways, but can't.
        lever = Drawing()
        p = [lever.point(x, 0) for x in (0, 10, 20)]
        for n in (0, 1):
            lever.size("distance", 10, lever.line(p[n], p[n + 1]))
        lever.rule("coincident", p[0], "origin")
        lever.rule("horizontal", p[0], p[2])
        lever.size("horizontal", 20, p[0], p[2])
        rattled = await ask(ws, kind="rattle", **sent(lever))
        assert (rattled["freedoms"], rattled["stuck"]) == ([], [["p2"]])
        assert (await ask(ws, kind="sway", freedom=0))["kind"] == "failed"

    run(tmp_path, test)


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"sketch": {"id": "s"}}, "name"),
        ({"variables": [{"name": "wide"}]}, "value"),
        ({"variables": []}, 'no variable called "wide"'),
        ({"item": "p99"}, 'no "p99"'),
    ],
)
def test_says_what_is_wrong(tmp_path: Path, change: Message, message: str):
    async def test(browser: Browser) -> None:
        ws = await browser.connect()
        whole = {"item": "p3", **sent(rectangle()), **change}
        failed = await ask(ws, kind="grab", **whole)
        assert failed["reason"] == "invalid"
        assert message in str(failed["problems"])

    run(tmp_path, test)


def test_a_big_sketch_holds_all_the_way(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws = await browser.connect()
        drawing = slanted()
        sketch = drawing.sketch()
        looked = await ask(ws, kind="look", **sent(drawing))
        place = looked["place"]
        grabbed = await ask(ws, kind="grab", item="p40", **sent(drawing))
        (x, y) = grabbed["at"]
        for n in range(30):
            to = [x + 0.5 * n, y + 3 * math.sin(n / 5)]
            pulled = await ask(ws, kind="pull", to=to)
            now = Place(
                {"origin": (0, 0), **place["points"], **pulled["place"]["points"]},
                place["radii"] | pulled["place"]["radii"],
            )
            assert worst(sketch, now) < 1e-8
        assert math.dist(pulled["at"], grabbed["at"]) > 1

    run(tmp_path, test)
