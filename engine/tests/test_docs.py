"""The examples in the docs run, and print what they say they print."""

import re
from pathlib import Path

import pytest
from build123d import Box, Pos, export_step

from everydaycad.format import read, write

ROOT = Path(__file__).parents[2]
EXAMPLE = ROOT / "examples" / "two-plates.ecad.json"


def test_the_python_api_examples(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    page = (ROOT / "docs" / "python-api.md").read_text(encoding="utf-8")
    examples = re.findall(r"```python\n(.*?)```", page, re.DOTALL)
    first, second, areas, turned, placing, joining, documents, *others = examples
    holding, sizes, *others = others
    moving, mirroring, projecting, checking, *others = others
    rounding, planes, markers, importing, updating, exporting = others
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
    for name, wide in (("motor", 40), ("motor v2", 50)):
        export_step(Pos(0, 0, 20) * Box(wide, wide, 40), f"{name}.step")
    run(importing + updating)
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
