"""The examples in the docs run, and print what they say they print."""

import re
import runpy
from pathlib import Path

import ezdxf
import pytest
from build123d import Box, Pos, export_step, export_stl

import everydaycad as ecad
from everydaycad.format import read, write
from everydaycad.materials import BUILT_IN
from everydaycad.measure import Edge, Face

ROOT = Path(__file__).parents[2]
EXAMPLE = ROOT / "examples" / "two-plates.ecad.json"

pytestmark = pytest.mark.usefixtures("small_pictures")


def test_the_python_api_examples(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    page = (ROOT / "docs" / "python-api.md").read_text(encoding="utf-8")
    examples = re.findall(r"```python\n(.*?)```", page, re.DOTALL)
    first, second, areas, turned, swept, lofted, *others = examples
    placing, joining, freeing, *others = others
    grouping, relating, locating, holding_true, *others = others
    documents, *others = others
    copying, repeating, flipping, duplicating, *others = others
    holding, sizes, *others = others
    moving, mirroring, projecting, tying, checking, *others = others
    combining, *others = others
    rounding, hollowing, threading, planes, markers, importing, *others = others
    updating, meshing, drawing, exporting = others
    monkeypatch.chdir(tmp_path)

    def run(script: str) -> None:
        exec(compile(script, "python-api.md", "exec"), {})
        # What it says is beside the print, or on the lines after it.
        said = re.findall(r"print\(.*\)(?:  |\n *)((?:# .*\n)+)", script)
        lines = [line.removeprefix("# ") for one in said for line in one.splitlines()]
        assert capsys.readouterr().out.splitlines() == lines

    run(first)
    assert sorted(path.name for path in tmp_path.iterdir()) == [
        ".everydaycad",
        "two-plates.ecad.json",
        "two-plates.png",
    ]
    run(checking)
    assert (tmp_path / "pin.png").exists()

    run(placing)
    run(joining)
    run(freeing)
    run(grouping)
    run(duplicating)
    run(relating)
    run(locating)
    run(holding_true)
    run(combining)
    run(rounding)
    run(hollowing)
    run(threading)
    run(areas)
    run(turned)
    run(swept)
    run(lofted)
    run(planes)
    run(markers)
    run(holding)
    run(sizes)
    run(moving)
    run(tying)
    run(mirroring)
    run(projecting)
    run(exporting)
    for name, wide in (("motor", 40), ("motor v2", 50)):
        export_step(Pos(0, 0, 20) * Box(wide, wide, 40), f"{name}.step")
    run(importing + updating)
    export_stl(Box(30, 30, 60), "bust.stl")
    exec(compile(meshing, "python-api.md", "exec"), {})
    assert "(30.0, 30.0, 60.0)" in capsys.readouterr().out
    assert (tmp_path / "stand and bust.glb").exists()
    dxf = ezdxf.new(units=4)
    dxf.modelspace().add_lwpolyline([(0, 0), (90, 0), (0, 60)], close=True)
    dxf.saveas("gasket.dxf")
    # Its size and what was left out, which the page only says to look at.
    exec(compile(drawing, "python-api.md", "exec"), {})
    assert capsys.readouterr().out == "(90.0, 60.0) []\n"
    run(documents)
    run(copying)
    run(repeating)
    run(flipping)
    assert (tmp_path / "Shoe box.ecad.json").exists()
    assert (tmp_path / "plates.step").exists()
    assert (tmp_path / "arm.stl").exists()
    assert (tmp_path / "base.svg").exists()

    file, _ = read("two-plates.ecad.json")
    assert file.variables[0].value == 90
    file.variables[0].value = 60
    assert file == read(EXAMPLE)[0]

    # Someone changes it in the app.
    file.variables[0].value = 90
    file.variables[1].value = 8
    write(file, "two-plates.ecad.json")
    run(second)


def test_the_script_in_the_readme(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    """It changes the part of the first steps, by the names that the app gives, and runs
    in the folder of the repo, beside the one with the parts."""
    for name in ("everydaycad", "my-parts"):
        (tmp_path / name).mkdir()
    monkeypatch.chdir(tmp_path / "everydaycad")
    model = ecad.new("Document 1")
    tag = model.add_part("Part 1")
    outline = tag.add_sketch("Sketch 1")
    outline.rectangle(50, 20)
    tag.extrude(outline, 3)
    model.save("../my-parts/Key tag.ecad.json")

    page = (ROOT / "README.md").read_text(encoding="utf-8")
    (script,) = re.findall(r"```python\n(.*?)```", page, re.DOTALL)
    exec(compile(script, "README.md", "exec"), {})
    said = capsys.readouterr().out.splitlines()
    assert said == ["Before: (50.0, 20.0, 3.0)", "After: (50.0, 20.0, 5.0)"]
    after = ecad.open("../my-parts/Key tag.ecad.json")
    assert after.parts["Part 1"].material == "brass"


def test_the_guide_for_agents(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    """Its examples run, one after the other, and `python -m everydaycad` prints it."""
    runpy.run_module("everydaycad", run_name="__main__")
    guide = capsys.readouterr().out
    assert guide.isascii()  # so that any terminal can print it
    monkeypatch.chdir(tmp_path)
    new, change = re.findall(r"```python\n(.*?)```", guide, re.DOTALL)
    exec(compile(new, "guide.md", "exec"), {})
    printed = re.findall(r"^(?:print.*  )?# (\(.*\))$", new, re.MULTILINE)
    assert capsys.readouterr().out.splitlines() == printed
    exec(compile(change, "guide.md", "exec"), {})
    assert "(80.0, 60.0, 5.0)" in capsys.readouterr().out
    # What it points to is there.
    for link in re.findall(r"everydaycad/(?:blob|tree)/main/([^)]+)\)", guide):
        assert (ROOT / link).exists()
    scripts = ROOT / "examples" / "scripts"
    for name in re.findall(r"`(\w+\.py)`", guide):
        assert (scripts / name).exists()


def test_what_the_guide_says_about_hinges_materials_and_exports(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    runpy.run_module("everydaycad", run_name="__main__")
    guide = capsys.readouterr().out
    named = re.search(r"A part's `material` is (.*)\.", guide)
    assert named
    assert re.findall(r'"(.*?)"', named[1]) == list(BUILT_IN)

    model = ecad.new("Hinge")
    model.set_variable("reach", 40)
    model.set_variable("thick", 4)
    faces: list[Face] = []
    rims: list[Edge] = []
    parts = [model.add_part("Base"), model.add_part("Arm", material="brass")]
    for part in parts:
        sketch = part.add_sketch(f"{part.name} outline")
        sketch.slot((0, 0), ("reach", 0), 12)
        hole = sketch.circle(5, at=("reach", 0))
        bar = part.extrude(sketch, "thick", name=f"{part.name} bar")
        side = bar.top if part is parts[0] else bar.bottom
        faces.append(part.face(side))
        rims.append(part.edge(f"{side} & {bar.side(hole.circle_id)}"))
    base, arm = parts
    assert ecad.distance(faces[0], faces[1]) == 4
    at = ("reach", 0, "thick")
    pin = model.add_revolute(
        "Pin", base, arm, at=at, direction=(0, 0, 1), limits=(0, 90)
    )
    model.set_variable("reach", 60)
    assert pin.where and pin.where.at == (60, 0, 4)
    pin.remove()
    pin = model.add_revolute("Rims", base, arm, (rims[0], rims[1]))
    model.set_variable("reach", 50)
    assert pin.where and pin.where.at == (50, 0, 4)
    assert arm.moved == (0, 0, 4)
    size, center = arm.size, arm.face(faces[1].name).center
    pin.drive(angle=90)
    assert arm.size == size
    assert arm.face(faces[1].name).center != center

    for ending in re.findall(r"^- `(\.\w+)`:", guide, re.MULTILINE):
        model.export(tmp_path / f"hinge{ending}")
    model.export(tmp_path / "arm.stl", [arm])
    names = ["arm.stl", "hinge.3mf", "hinge.glb", "hinge.step", "hinge.stl"]
    assert sorted(path.name for path in tmp_path.iterdir()) == names


def test_what_the_guide_says_about_faces_that_turn_a_direction_round():
    model = ecad.new("Block")
    part = model.add_part("Block")
    outline = part.add_sketch("Outline")
    outline.rectangle(40, 40, at=(-20, -20))
    block = part.extrude(outline, 40)
    left, back = (block.side(f"l{number}") for number in (4, 3))
    places = {block.bottom: (5, -8, 0), back: (-5, 20, 8), left: (-20, -5, 8)}
    for face in places:
        part.hole(face, (5, 8), 2, 3, countersink=4)
    middles = [edge.center for edge in part.edges if edge.radius == 2]
    assert len(middles) == 3
    assert {*middles} == {*places.values()}


def test_what_the_guide_says_about_sketches():
    """Its ways to hold a path and to change a loose one do what it says."""
    model = ecad.new("Outlines")
    part = model.add_part("Part")
    held = part.add_sketch("Held")
    path = held.path([(10, 5), (70, 5), ecad.PathPoint(70, 40, ahead=(0, 9))])
    held.horizontal(path.shapes[0])
    for point in path.points:
        x, y = next(p.at for p in held.data.points if p.id == point)
        held.dimension(point, "origin", value=x, kind="horizontal")
        if point != path.points[1]:  # That one is level with the first.
            held.dimension(point, "origin", value=y, kind="vertical")
    assert held.loose == []

    loose = part.add_sketch("Loose")
    lines = loose.path([(0, 0), (60, 0), (60, 30), (0, 30)], closed=True).shapes
    for flat, upright in ((lines[0], lines[1]), (lines[2], lines[3])):
        loose.horizontal(flat)
        loose.vertical(upright)
    loose.move(lines[1], by=(20, 0))
    assert [p.at[0] for p in loose.data.points] == [0, 80, 80, 0]
