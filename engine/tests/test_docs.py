"""The examples in the docs run, and print what they say they print."""

import re
from pathlib import Path

import pytest

from everydaycad.format import read, write

ROOT = Path(__file__).parents[2]
EXAMPLE = ROOT / "examples" / "two-plates.ecad.json"


def test_the_python_api_examples(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    page = (ROOT / "docs" / "python-api.md").read_text(encoding="utf-8")
    first, second = re.findall(r"```python\n(.*?)```", page, re.DOTALL)
    monkeypatch.chdir(tmp_path)

    def run(script: str) -> None:
        exec(compile(script, "python-api.md", "exec"), {})
        said = re.findall(r"print\(.*\)  # (.*)", script)
        assert capsys.readouterr().out.splitlines() == said

    run(first)
    assert sorted(path.name for path in tmp_path.iterdir()) == [
        ".everydaycad",
        "two-plates.ecad.json",
        "two-plates.png",
    ]
    file, _ = read("two-plates.ecad.json")
    assert file.variables[0].value == 90
    file.variables[0].value = 60
    assert file == read(EXAMPLE)[0]

    # Someone changes it in the app.
    file.variables[0].value = 90
    file.variables[1].value = 8
    write(file, "two-plates.ecad.json")
    run(second)
