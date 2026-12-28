"""The examples in the docs run, and print what they say they print."""

import re
import runpy
from pathlib import Path

import pytest

from everydaycad.format import read, write

ROOT = Path(__file__).parents[2]
EXAMPLE = ROOT / "examples" / "two-plates.ecad.json"


def test_the_python_api_examples(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    page = (ROOT / "docs" / "python-api.md").read_text(encoding="utf-8")
    examples = re.findall(r"```python\n(.*?)```", page, re.DOTALL)
    first, second, areas, turned, placing, documents, holding, sizes, *others = examples
    moving, mirroring, projecting, checking, *others = others
    rounding, planes, markers, exporting = others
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
    run(rounding)
    run(areas)
    run(turned)
    run(planes)
    run(markers)
    run(holding)
    run(sizes)
    run(moving)
    run(mirroring)
    run(projecting)
    run(exporting)
    run(documents)
    assert (tmp_path / "Shoe box.ecad.json").exists()
    assert (tmp_path / "plates.step").exists()
    assert (tmp_path / "arm.stl").exists()

    file, _ = read("two-plates.ecad.json")
    assert file.variables[0].value == 90
    file.variables[0].value = 60
    assert file == read(EXAMPLE)[0]

    # Someone changes it in the app.
    file.variables[0].value = 90
    file.variables[1].value = 8
    write(file, "two-plates.ecad.json")
    run(second)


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
