"""The app shows which scripts have a file open, and that ends with the script."""

import asyncio
import json
import os
import shutil
import subprocess
import sys
import time
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager
from pathlib import Path
from unittest.mock import patch

import pytest
from aiohttp import ClientWebSocketResponse
from test_server import NAME, Browser, Message, ask, run

import everydaycad as ecad
from everydaycad import working
from everydaycad.folder import Folder
from everydaycad.kept import FOLDER, Home
from everydaycad.message_types import RenameFile

EMPTY = '{"version": 2, "variables": [], "documents": []}'
CLAUDE = {"kind": "script", "name": "Claude"}

type State = tuple[list[str], bool]
NOBODY: State = ([], True)


@pytest.fixture(autouse=True)
def let_go() -> Iterator[None]:
    """In these tests, this program is a script of its own each time."""
    yield
    while working._held:
        working._let_go(working._held.popitem()[1])


@pytest.fixture
def path(tmp_path: Path) -> Path:
    file = tmp_path / "a.ecad.json"
    file.write_text(EMPTY)
    return file


def on(scripts: working.Scripts, file: str = "a.ecad.json") -> State:
    scripts.look()
    by, is_over = scripts.on(file)
    return [str(author) for author in by], is_over


def end(file: Path) -> None:
    """As if the script that opened it has ended. The marker stays then."""
    os.close(working._held.pop(file)[1])


def later(seconds: float) -> AbstractContextManager[object]:
    then = time.monotonic() + seconds
    return patch("everydaycad.working.time.monotonic", lambda: then)


def test_a_script_shows_until_a_while_after_it_ends(path: Path):
    scripts = working.Scripts(Home(path.parent))
    assert on(scripts) == NOBODY
    ecad.open(path, by=" Claude ")
    assert on(scripts) == (["Claude"], False)
    assert on(scripts, "b.ecad.json") == NOBODY
    end(path)
    assert on(scripts) == (["Claude"], True)
    ecad.open(path)  # The next one takes over.
    assert on(scripts) == (["a script"], False)
    end(path)
    assert on(scripts) == (["a script"], True)
    with later(working.LINGER + 1):
        assert on(scripts) == NOBODY


def test_two_scripts_at_once_both_count(path: Path):
    scripts = working.Scripts(Home(path.parent))
    ecad.open(path, by="Claude")
    first = working._held.pop(path)
    ecad.open(path, by="Codex")
    assert on(scripts) == (["Claude", "Codex"], False)
    os.close(first[1])
    assert on(scripts) == (["Codex"], False)
    end(path)
    assert on(scripts) == (["Codex"], True)


def test_one_that_ended_before_anyone_looked_shows_too(path: Path):
    ecad.open(path, by="Claude")
    end(path)
    assert on(working.Scripts(Home(path.parent))) == (["Claude"], True)

    [marker] = (path.parent / FOLDER / working.FOLDER).iterdir()
    long_ago = time.time() - working.LINGER - 1
    os.utime(marker, (long_ago, long_ago))
    assert on(working.Scripts(Home(path.parent))) == NOBODY
    ecad.open(path)  # This also cleans up.
    assert not marker.exists()


def test_a_script_that_opens_a_file_often_counts_once(path: Path):
    ecad.open(path)
    ecad.open(path, by="Claude")
    ecad.open(path)
    assert on(working.Scripts(Home(path.parent))) == (["Claude"], False)
    for number in range(working.MOST_HELD + 5):
        other = path.with_name(f"{number}.ecad.json")
        other.write_text(EMPTY)
        ecad.open(other)
    markers = path.parent / FOLDER / working.FOLDER
    assert len([*markers.iterdir()]) == len(working._held) == working.MOST_HELD


def test_goes_along_when_the_app_renames_the_file(path: Path):
    folder = Folder(path.parent)
    ecad.open(path, by="Claude")
    assert on(folder.scripts) == (["Claude"], False)
    folder.rename(
        RenameFile(kind="rename_file", id=1, name=path.name, to="b.ecad.json")
    )
    assert on(folder.scripts, "b.ecad.json") == (["Claude"], False)
    assert on(folder.scripts) == NOBODY


def no_folder(path: Path) -> None:
    (path.parent / FOLDER).write_text("in the way")


def no_markers(path: Path) -> None:
    (path.parent / FOLDER).mkdir()
    (path.parent / FOLDER / working.FOLDER).write_text("in the way")


def test_opens_with_a_name_that_is_not_valid_text(path: Path):
    ecad.open(path, by="\ud83d")
    assert on(working.Scripts(Home(path.parent))) == NOBODY


def test_one_that_ended_while_no_page_was_open_is_not_news(path: Path):
    scripts = working.Scripts(Home(path.parent))
    ecad.open(path)
    assert on(scripts) == (["a script"], False)
    end(path)
    with later(working.LINGER + 1):
        assert on(scripts) == NOBODY


@pytest.mark.parametrize("trouble", [no_folder, no_markers])
def test_opens_when_it_cannot_leave_a_marker(
    path: Path, trouble: Callable[[Path], None]
):
    trouble(path)
    assert ecad.open(path).path == path
    assert on(working.Scripts(Home(path.parent))) == NOBODY


def test_strange_files_among_the_markers_do_no_harm(path: Path):
    ecad.open(path)
    markers = path.parent / FOLDER / working.FOLDER
    (markers / "half.json").write_text('{"file": "a.ec')
    (markers / "folder.json").mkdir()
    assert on(working.Scripts(Home(path.parent))) == (["a script"], False)


def test_a_script_can_delete_the_folder_it_works_in(path: Path):
    ecad.open(path)
    shutil.rmtree(path.parent)
    assert not path.parent.exists()


SCRIPT = f"""
import everydaycad as ecad
ecad.open({NAME!r}, by="Claude")
print("open", flush=True)
input()
"""


async def works(ws: ClientWebSocketResponse) -> Message:
    while (message := await ws.receive_json(timeout=5))["kind"] != "working":
        pass
    return message


def test_the_page_hears_of_a_script_and_of_one_that_is_killed(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, _ = await browser.open()
        script = await asyncio.to_thread(
            subprocess.Popen,
            [sys.executable, "-c", SCRIPT],
            cwd=browser.folder,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
        )
        try:
            message = {"kind": "working", "name": NAME, "by": [CLAUDE]}
            assert await works(ws) == {**message, "is_over": False}
            # A page that comes later is told too.
            other, _ = await browser.open()
            assert await works(other) == {**message, "is_over": False}

            # It stays with the file when that gets another name.
            await ask(ws, kind="rename_file", name=NAME, to="b.ecad.json")
            message["name"] = "b.ecad.json"
        finally:
            script.kill()
            script.communicate()
        assert await works(ws) == {**message, "is_over": True}
        with patch("everydaycad.working.LINGER", 0):
            assert await works(ws) == {**message, "by": [], "is_over": True}

    run(tmp_path, test)


def test_the_app_is_no_script(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        file = json.loads(json.dumps(opened["file"]))
        file["variables"][0]["value"] = 61
        base = opened["file"]
        await ask(ws, kind="save", name=NAME, file=file, base=base)
        assert (browser.folder / FOLDER).is_dir()
        assert not (browser.folder / FOLDER / working.FOLDER).exists()

    run(tmp_path, test)
