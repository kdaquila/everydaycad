"""One model goes back and forth between an agent and a person, then to a `.glb`.

This is `docs/try-it.md` without the browser, Blender and Godot. The person's part goes
through the real local server, the way the page does it.
"""

from copy import deepcopy
from pathlib import Path

import pytest
from aiohttp import ClientWebSocketResponse
from test_gltf import Glb
from test_server import Browser, ask, run

import everydaycad as ecad

UP = (0, 0, 1)


def build(path: Path) -> None:
    model = ecad.new("Hinge")
    sizes = {"length": 60, "arm_length": 70, "thickness": 4, "pin": 6}
    for name, size in sizes.items():
        model.set_variable(name, size)
    center = ("length - 10", 20)

    base = model.add_part("Base")
    outline = base.add_sketch("Base outline")
    outline.rectangle("length", 40)
    plate = base.extrude(outline, "thickness", name="Base")
    outline = base.add_sketch("Pin outline", on=plate.top)
    outline.circle("pin", at=center)
    pin = base.extrude(outline, "thickness + 0.4", name="Pin")
    outline = base.add_sketch("Head outline", on=pin.top)
    outline.circle("pin * 2", at=center)
    base.extrude(outline, 1.6, name="Head")

    arm = model.add_part("Arm")
    outline = arm.add_sketch("Arm outline", on=plate.top)
    outline.rectangle(20, "arm_length", at=("length - 20", 0))
    plate = arm.extrude(outline, "thickness", name="Arm")
    outline = arm.add_sketch("Arm hole outline", on=plate.top)
    outline.circle("pin + 0.4", at=center)
    arm.cut(outline, name="Arm hole")

    model.add_revolute(
        "Hinge", base, arm, at=(*center, "thickness"), direction=UP, limits=(-90, 90)
    )
    model.save(path, by="Claude")


async def person_sets(
    page: ClientWebSocketResponse, name: str, variable: str, value: float
) -> None:
    opened = await ask(page, kind="open", name=name)
    assert opened["problems"] == []
    file, base = opened["file"], deepcopy(opened["file"])
    [found] = [v for v in file["variables"] if v["name"] == variable]
    found["value"] = value
    saved = await ask(page, kind="save", name=name, file=file, base=base)
    assert (saved["kind"], saved["problems"]) == ("saved", [])


def export(path: Path) -> Glb:
    return Glb(ecad.open(path).export(path.parent / "hinge.glb"))


def test_a_model_goes_back_and_forth(tmp_path: Path):
    path = tmp_path / "hinge.ecad.json"

    def changes() -> list[str]:
        return [str(change) for change in ecad.changes_in(path, by="Claude")]

    async def test(browser: Browser) -> None:
        page = await browser.connect()
        build(path)
        before = export(path)
        assert changes() == []

        await person_sets(page, path.name, "length", 90)
        assert changes() == ["Variable length changed from 60 to 90 mm."]
        model = ecad.open(path)
        model.set_variable("arm_length", 80)
        assert model.save(by="Claude") == path
        after = export(path)

        # The same names, ids and hinge, and everything has moved along.
        for glb, length in ((before, 60), (after, 90)):
            assert [node["name"] for node in glb.nodes] == ["Base", "Arm"]
            assert (glb.roots, glb.children("base")) == (["base"], ["arm"])
            pivot = [(length - 10) / 1000, 0.004, -0.02]
            assert glb.parts["arm"]["translation"] == pivot
            assert glb.box("base") == ([0, 0, -40], [length, 10, 0])
        assert before.box("arm") == ([-10, 0, -50], [10, 4, 20])
        assert after.box("arm") == ([-10, 0, -60], [10, 4, 20])
        extras = before.parts["arm"]["extras"]
        assert after.parts["arm"]["extras"] == extras
        assert (extras["hinge"]["fixed"], extras["hinge"]["moving"]) == ("base", "arm")
        for part in ("base", "arm"):
            names = [face["names"] for face in before.faces(part)]
            assert [face["names"] for face in after.faces(part)] == names

        # They work at the same moment.
        model = ecad.open(path)
        model.set_variable("arm_length", 85)
        await person_sets(page, path.name, "length", 60)
        await person_sets(page, path.name, "thickness", 5)
        with pytest.warns(UserWarning, match="the person in the app"):
            model.save(by="Claude")
        sizes = {"length": 60, "arm_length": 85, "thickness": 5, "pin": 6}
        assert ecad.open(path).variables == sizes == model.variables

        # Both change the same thing: nobody guesses.
        model.set_variable("pin", 8)
        await person_sets(page, path.name, "pin", 5)
        with pytest.raises(ecad.ConflictError, match="variables/pin/value"):
            model.save(by="Claude")
        assert ecad.open(path).variables["pin"] == 5
        model.save(by="Claude", choose={"variables/pin/value": "theirs"})

        # And there is still one file, with everything that happened in its history.
        assert [p.name for p in tmp_path.glob("hinge*.json")] == [path.name]
        by = [version.by for version in reversed(ecad.history(path))]
        assert by.count(["you"]) == 4

    run(tmp_path, test)
