"""Dragging and Rattle through the local server, as the page will do it."""

import math
from pathlib import Path

import pytest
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
        swayed = await ask(ws, kind="sway", freedom=0)
        assert len(swayed["frames"]) == 21
        rest = swayed["frames"][swayed["rest"]]
        assert rest["points"] == {"p3": [60, 40], "p4": [0, 40]}
        for freedom in (1, -1):
            assert (await ask(ws, kind="sway", freedom=freedom))["kind"] == "failed"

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
