"""The scripts in `examples/scripts` run, and make what they say they make."""

import asyncio
import runpy
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from dormant import dormant
from test_pipeline import person_sets
from test_server import Browser, ask, run

import everydaycad as ecad
from everydaycad import format
from everydaycad.disk import patiently

SCRIPTS = Path(__file__).parents[2] / "examples" / "scripts"

pytestmark = pytest.mark.usefixtures("small_pictures")


@pytest.fixture
def play(monkeypatch: pytest.MonkeyPatch) -> Callable[[str, Path], None]:
    def start(name: str, where: Path) -> None:
        monkeypatch.setattr(sys, "argv", [name, str(where)])
        runpy.run_path(str(SCRIPTS / name))

    return start


def test_every_script_has_a_test():
    names = {path.name for path in SCRIPTS.glob("*.py")}
    assert names == {
        "bracket.py",
        "change_a_file.py",
        "four_bar.py",
        "hammer.py",
        "knob.py",
        "scissors.py",
        "vent_cover.py",
        "walker.py",
    }


def test_the_bracket(
    play: Callable[[str, Path], None],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
):
    play("bracket.py", tmp_path)
    said = capsys.readouterr().out
    assert "Size: (60.0, 40.0, 80.0)" in said
    model = ecad.open(tmp_path / "bracket.ecad.json")
    assert model.problems == []
    for ending in ("png", "step"):
        assert (tmp_path / f"bracket.{ending}").exists()
    # The sizes really go by the variables.
    model.set_variable("depth", 90)
    model.set_variable("width", 50)
    assert model.problems == []
    assert model.parts["bracket"].size == (90, 50, 80)


@pytest.mark.dormant  # The bracket is awake, and goes the same way.
def test_the_knob(
    play: Callable[[str, Path], None],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
):
    play("knob.py", tmp_path)
    assert capsys.readouterr().out.splitlines() == [
        "36.0 mm wide and 26.0 mm high",
        "Smallest radius: 4.0",
        "Now 40.0 mm wide, with 0 problems",
    ]
    names = {path.name for path in tmp_path.iterdir() if path.is_file()}
    assert names == {"knob.ecad.json", "knob.png", "knob-inside.png", "knob.stl"}


@pytest.mark.dormant  # `test_arrays.py` has all that it does, one by one.
def test_the_vent_cover(
    play: Callable[[str, Path], None],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
):
    play("vent_cover.py", tmp_path)
    assert capsys.readouterr().out.splitlines() == [
        "Vents: 15",
        "Parts: Cover, Bolt, Bolt 2, Bolt 3, Bolt 4, Bolt 5, Bolt 6",
        "Top of the hole of copy 3: holes/3(hole/o1) & plate/top",
    ]
    made = ecad.open(tmp_path / "vent-cover.ecad.json")
    example = ecad.open(SCRIPTS.parent / "vent-cover.ecad.json")
    assert example.problems == []
    assert format.to_text(example.file) == format.to_text(made.file)
    # The holes and the bolts go by the same number.
    made.set_variable("bolts", 8)
    assert made.problems == []
    assert len(made.parts) == 9
    assert made.overlaps() == []


@pytest.mark.dormant  # `test_joints.py` has a four-bar that is awake.
def test_the_four_bar(
    play: Callable[[str, Path], None],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
):
    play("four_bar.py", tmp_path)
    assert capsys.readouterr().out.splitlines() == [
        "Ways to move: 1",
        "The rocker swings from 86.2 to 146.4 degrees",
        "Rocker with a longer rod: 87.0",
        "Problems: 0",
    ]
    names = {path.name for path in tmp_path.iterdir() if path.is_file()}
    pictures = {"four-bar.png", "four-bar-longer.png"}
    assert names == {"four-bar.ecad.json", "four-bar.glb", *pictures}
    # What is in the examples is what it makes, but for the last digits.
    made = ecad.open(tmp_path / "four-bar.ecad.json")
    example = ecad.open(SCRIPTS.parent / "four-bar.ecad.json")
    assert example.problems == []
    for part, same in zip(example.parts.values(), made.parts.values(), strict=True):
        assert part.moved == pytest.approx(same.moved)
        same._part.place = part._part.place
    assert format.to_text(example.file) == format.to_text(made.file)


@pytest.mark.dormant  # `test_inserting.py` has copies, and joints on them.
def test_the_scissors(
    play: Callable[[str, Path], None],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
):
    play("scissors.py", tmp_path)
    assert capsys.readouterr().out.splitlines()[0] == "Ways to move: 1"
    names = {path.name for path in tmp_path.iterdir() if path.is_file()}
    assert names == {"scissors.ecad.json", "scissors.png", "scissors-longer.png"}
    # What is in the examples is what it makes, but for the last digits.
    made = ecad.open(tmp_path / "scissors.ecad.json")
    example = ecad.open(SCRIPTS.parent / "scissors.ecad.json")
    assert example.problems == []
    for part, same in zip(example.parts.values(), made.parts.values(), strict=True):
        assert part.moved == pytest.approx(same.moved, abs=1e-6)
        same._part.place = part._part.place
    assert format.to_text(example.file) == format.to_text(made.file)


@pytest.mark.dormant  # The other scripts and `test_exporting.py` make the same files.
def test_the_hammer(
    play: Callable[[str, Path], None],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
):
    play("hammer.py", tmp_path)
    assert capsys.readouterr().out.splitlines() == [
        "8 parts",
        "From the shank to the crown: 57.0 mm",
        "Head: 79.5 x 10.9 mm",
    ]
    endings = {path.suffix for path in tmp_path.glob("hammer*") if path.is_file()}
    assert endings == {".json", ".png", ".glb", ".step"}
    made = tmp_path / "hammer.ecad.json"
    assert made.read_bytes() == (SCRIPTS.parent / "hammer.ecad.json").read_bytes()


@pytest.mark.dormant  # The sketch and size tests have each of these changes by itself.
def test_changing_the_hammer():
    # Pulling at one side of the inner layer takes along its other side, and the layer
    # around it. Another size takes along the whole head.
    model = ecad.open(SCRIPTS.parent / "hammer.ecad.json")
    inner = model.sketches["Underfelt side"]
    felt = model.parts["felt"]
    before = felt.volume
    inner.set_rho("Shoulder", 0.65)
    assert felt.volume < before - 50
    model.set_variable("bore", 50)
    assert model.problems == []
    fullness = [it.rho for it in inner.data.shapes if it.kind == "conic"]
    assert sorted(fullness) == [0.47, 0.47, 0.65, 0.65]
    crown = felt.solid.bounding_box().max.Z
    assert crown == pytest.approx(50)


@pytest.mark.dormant  # The four-bar is awake, and goes the same way with fewer parts.
def test_the_walker(
    play: Callable[[str, Path], None],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
):
    play("walker.py", tmp_path)
    assert capsys.readouterr().out.splitlines() == ["Ways to move: 1", "Problems: 0"]
    assert (tmp_path / "walker.png").exists()
    # The app starts with what the script makes, so nothing jumps at the first drag.
    made = ecad.open(tmp_path / "walker.ecad.json")
    example = ecad.open(SCRIPTS.parent / "walker.ecad.json")
    assert example.problems == []
    for part, same in zip(example.parts.values(), made.parts.values(), strict=True):
        assert part.moved == pytest.approx(same.moved, abs=1e-6)
        same._part.place = part._part.place
    assert format.to_text(example.file) == format.to_text(made.file)


@pytest.mark.parametrize("is_same_thing", [dormant(False), True])
def test_a_file_that_someone_has_open(
    play: Callable[[str, Path], None],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    is_same_thing: bool,
):
    path = tmp_path / "bracket.ecad.json"
    save = ecad.Model.save

    async def test(browser: Browser) -> None:
        patiently(path.unlink)  # `run` puts another one there
        await asyncio.to_thread(play, "bracket.py", tmp_path)
        page = await browser.connect()
        await person_sets(page, path.name, "height", 90)
        loop = asyncio.get_running_loop()
        change = ("thickness", 6) if is_same_thing else ("depth", 70)

        def late(model: ecad.Model, **words: Any) -> Path:
            # The person changes something right before the script saves.
            monkeypatch.setattr(ecad.Model, "save", save)
            sets = person_sets(page, path.name, *change)
            asyncio.run_coroutine_threadsafe(sets, loop).result(60)
            return save(model, **words)

        monkeypatch.setattr(ecad.Model, "save", late)
        capsys.readouterr()
        await asyncio.to_thread(play, "change_a_file.py", path)
        said = capsys.readouterr().out
        assert "They changed: Variable height changed from 80 to 90 mm." in said
        assert "Newest version: Thicker, with a rib by" in said
        if is_same_thing:
            assert "Both changed variables/thickness/value" in said
            assert "Thickness: 6.0 Problems: 0" in said
        else:
            assert "Variable depth changed from 60 to 70 mm." in said
            assert "Thickness: 5.0 Problems: 0" in said

        # The page has all of it too.
        file = (await ask(page, kind="open", name=path.name))["file"]
        values = {each["name"]: each["value"] for each in file["variables"]}
        assert values["height"] == 90
        assert values[change[0]] == change[1]
        assert "Rib" in [step["name"] for step in file["documents"][0]["steps"]]

    run(tmp_path, test)
