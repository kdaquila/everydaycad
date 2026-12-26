"""The example in the docs runs, and prints what it says it prints."""

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).parents[2]
EXAMPLE = ROOT / "examples" / "two-plates.ecad.json"


def test_the_python_api_example(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    page = (ROOT / "docs" / "python-api.md").read_text(encoding="utf-8")
    [script] = re.findall(r"```python\n(.*?)```", page, re.DOTALL)
    monkeypatch.chdir(tmp_path)
    exec(compile(script, "python-api.md", "exec"), {})

    said = re.findall(r"print\(.*\)  # (.*)", script)
    assert capsys.readouterr().out.splitlines() == said
    assert sorted(path.name for path in tmp_path.iterdir()) == [
        "two-plates-2.ecad.json",
        "two-plates.ecad.json",
        "two-plates.png",
    ]
    assert (tmp_path / "two-plates.ecad.json").read_bytes() == EXAMPLE.read_bytes()
