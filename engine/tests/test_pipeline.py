"""One model goes back and forth between an agent and a person, then to a `.glb`.

This is `docs/try-it.md` without the browser, Blender and Godot. The person's part goes
through the real local server, the way the page does it.
"""

from pathlib import Path

from aiohttp import ClientWebSocketResponse
from test_gltf import Glb
from test_server import Browser, ask, run

import everydaycad as ecad
from everydaycad.format import read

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
    plate = base.extrude(outline, "thickness")
    outline = base.add_sketch("Pin outline", on=plate.top)
    outline.circle("pin", at=center)
    pin = base.extrude(outline, "thickness + 0.4", name="Pin")
    outline = base.add_sketch("Head outline", on=pin.top)
    outline.circle("pin * 2", at=center)
    base.extrude(outline, 1.6, name="Head")

    arm = model.add_part("Arm")
    outline = arm.add_sketch("Arm outline", on=plate.top)
    outline.rectangle(20, "arm_length", at=("length - 20", 0))
    plate = arm.extrude(outline, "thickness")
    outline = arm.add_sketch("Arm hole outline", on=plate.top)
    outline.circle("pin + 0.4", at=center)
    arm.cut(outline, name="Arm hole")

    model.add_revolute(
        "Hinge", base, arm, at=(*center, "thickness"), direction=UP, limits=(-90, 90)
    )
    model.save(path)


async def person_sets(
    page: ClientWebSocketResponse, name: str, variable: str, value: float
) -> None:
    opened = await ask(page, kind="open", name=name)
    assert opened["problems"] == []
    file = opened["file"]
    [found] = [v for v in file["variables"] if v["name"] == variable]
    found["value"] = value
    revision = opened["revision"]
    saved = await ask(page, kind="save", name=name, file=file, revision=revision)
    assert (saved["kind"], saved["problems"]) == ("saved", [])


def export(path: Path) -> Glb:
    return Glb(ecad.open(path).export(path.parent / "hinge.glb"))


def test_a_model_goes_back_and_forth(tmp_path: Path):
    first, second = tmp_path / "hinge.ecad.json", tmp_path / "hinge-2.ecad.json"

    def changes(path: Path) -> list[str]:
        return [str(change) for change in ecad.changes_in(path)]

    async def test(browser: Browser) -> None:
        page = await browser.connect()
        build(first)
        before = export(first)
        assert changes(first) == []

        await person_sets(page, first.name, "length", 90)
        theirs = first.read_bytes()
        assert changes(first) == ["Variable length changed from 60 to 90 mm."]
        model = ecad.open(first)
        model.set_variable("arm_length", 80)
        assert model.save() == second
        assert first.read_bytes() == theirs
        after = export(second)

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

        # The person changes the copy, putting back what they had changed.
        came_from = read(second)[0].based_on
        assert came_from and came_from.file == first.name
        await person_sets(page, second.name, "length", 60)
        assert read(second)[0].based_on == came_from
        assert changes(second) == ["Variable length changed from 90 to 60 mm."]
        assert ecad.open(second).save().name == "hinge-3.ecad.json"

        # Or they stay in their own file, and both sides' changes come together.
        await person_sets(page, first.name, "length", 60)
        await person_sets(page, first.name, "thickness", 5)
        third = ecad.combine(tmp_path / "hinge-3.ecad.json", first).model
        assert third.variables["length"] == 60
        assert third.variables["arm_length"] == 80
        assert third.variables["thickness"] == 5

        # Both change the same thing: nobody guesses.
        mine = ecad.open(third.save())
        mine.set_variable("pin", 8)
        copy = mine.save()
        await person_sets(page, first.name, "pin", 5)
        assert [c.key for c in ecad.combine(copy, first).conflicts] == [
            "variables/pin/value"
        ]

    run(tmp_path, test)
