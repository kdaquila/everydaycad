"""Pages that work in other folders than the one the server was started for."""

import asyncio
import json
import os
import shutil
import sys
from collections.abc import Awaitable, Callable
from pathlib import Path
from unittest.mock import patch

import pytest
from aiohttp import ClientSession, ClientWebSocketResponse, web
from test_server import (
    BRACKET,
    NAME,
    Message,
    ask,
    hear,
    hear_nothing,
    width,
    with_width,
)

from everydaycad.known_folders import KnownFolders, id_of
from everydaycad.pick_file import NoWindow, pick_file
from everydaycad.server import make_app


class Computer:
    """Someone at a computer with a few folders, and the server."""

    session: ClientSession

    def __init__(self, home: Path) -> None:
        self.first, self.other = home / "first", home / "Zweite räder 二 & #1"
        for folder in (self.first, self.other):
            folder.mkdir()
            (folder / NAME).write_text(BRACKET, encoding="utf-8", newline="\n")
        self.keep_in = home / "kept"
        self.picks: Path | None = None  # in the window
        self.asked = 0  # how often a window opened
        self.has_window = True
        self.address = ""

    async def pick_file(self, _start: Path) -> Path | None:
        self.asked += 1
        if not self.has_window:
            raise NoWindow
        return self.picks

    async def post(self, path: str, data: str = "") -> Message:
        headers = {"Origin": self.address}
        reply = await self.session.post(self.address + path, data=data, headers=headers)
        assert reply.status == 200
        return json.loads(await reply.text())

    async def pick(self, path: Path) -> Message:
        self.picks = path
        return await self.post("/folders/pick")

    async def look(self, id: str, file: str = NAME) -> Message:
        at = f"{self.address}/folders/{id}"
        async with self.session.get(at, params={"file": file}) as reply:
            return await reply.json()

    async def connect(self, id: str = "") -> tuple[ClientWebSocketResponse, Message]:
        ws = await self.session.ws_connect(
            f"{self.address}/ws{f'?folder={id}' if id else ''}",
            headers={"Origin": self.address},
        )
        first = await hear(ws)
        if first["kind"] == "files":
            assert (await hear(ws))["kind"] == "engine"
        return ws, first


def run(home: Path, *tests: Callable[[Computer], Awaitable[None]]) -> None:
    """Each test gets a server that was just started, on the same computer."""
    computer = Computer(home)

    async def go(test: Callable[[Computer], Awaitable[None]]) -> None:
        app = make_app(computer.first, home, None, computer.keep_in)
        runner = web.AppRunner(app, shutdown_timeout=1)
        await runner.setup()
        await web.TCPSite(runner, "127.0.0.1", 0).start()
        computer.address = f"http://127.0.0.1:{runner.addresses[0][1]}"
        try:
            async with ClientSession() as computer.session:
                await test(computer)
        finally:
            await runner.cleanup()

    with (
        patch("everydaycad.server.LOOK_EVERY", 0.05),
        patch("everydaycad.server.pick_file", computer.pick_file),
    ):
        for test in tests:
            asyncio.run(go(test))


def test_two_pages_in_two_folders_never_mix(tmp_path: Path):
    async def test(computer: Computer) -> None:
        here, files = await computer.connect()
        assert (files["called"], files["path"]) == ("first", str(computer.first))
        chosen = await computer.pick(computer.other / NAME)
        assert (chosen["kind"], chosen["file"]) == ("opens", NAME)
        folder = chosen["folder"]
        assert folder["name"] == computer.other.name
        there, files = await computer.connect(folder["id"])
        assert (files["folder"], files["path"]) == (folder["id"], str(computer.other))
        file = (await ask(here, kind="open", name=NAME))["file"]
        await ask(there, kind="open", name=NAME)

        # The same name in both, and both save at the same moment.
        await asyncio.gather(
            *(
                ask(ws, kind="save", name=NAME, file=with_width(file, wide), base=file)
                for ws, wide in ((here, 71), (there, 72))
            )
        )
        assert width(computer.first / NAME) == 71
        assert width(computer.other / NAME) == 72
        await hear_nothing(here)
        await hear_nothing(there)
        assert (computer.other / ".everydaycad").is_dir()

        # New files go in the page's own folder, and only its own pages hear of them.
        saved = await ask(there, kind="save", name="new.ecad.json", file=file)
        assert saved["kind"] == "saved"
        assert (computer.other / "new.ecad.json").is_file()
        assert not (computer.first / "new.ecad.json").exists()
        assert (await hear(there))["names"] == [NAME, "new.ecad.json"]
        await hear_nothing(here)

        # What is beside a file is found and kept there as well.
        text = "<svg/>"
        at = f"{computer.address}/pictures?name=a.png"
        headers = {"Origin": computer.address}
        async with computer.session.post(at, data=text, headers=headers) as reply:
            assert reply.status == 400  # Not a picture.
        (computer.other / "pictures").mkdir()
        shutil.copy(picture(tmp_path), computer.other / "pictures" / "a.png")
        found = f"{computer.address}/pictures/a.png"
        async with computer.session.get(found) as reply:
            assert reply.status == 404
        async with computer.session.get(f"{found}?folder={folder['id']}") as reply:
            assert reply.status == 200

    run(tmp_path, test)


def picture(at: Path) -> Path:
    from PIL import Image

    path = at / "made.png"
    Image.new("RGB", (4, 4)).save(path)
    return path


def test_only_the_person_at_the_app_can_choose_a_folder(tmp_path: Path):
    async def test(computer: Computer) -> None:
        computer.picks = computer.other / NAME
        ours = computer.address
        port = ours.rsplit(":", 1)[1]
        nobody: dict[str, str] = {}
        for headers in (
            nobody,  # Such as a script.
            {"Origin": "https://example.com"},
            {"Origin": "http://localhost:3000"},
            {"Origin": "null"},  # A file on the disk, or a page inside another one.
            {"Host": f"example.com:{port}", "Origin": f"http://example.com:{port}"},
            {"Origin": ours, "Sec-Fetch-Site": "cross-site"},
            {"Origin": ours, "Sec-Fetch-Site": "same-site"},
        ):
            for path in ("pick", "typed"):
                at = f"{ours}/folders/{path}"
                data = str(computer.other)
                reply = await computer.session.post(at, data=data, headers=headers)
                assert reply.status == 403, (path, headers)
        for path in ("pick", "typed"):  # A link or a picture can only do this.
            reply = await computer.session.get(f"{ours}/folders/{path}")
            assert (await reply.json())["kind"] == "refused"
        assert computer.asked == 0

        # Even the page can't say where to go while there is a window for that.
        reply = await computer.session.post(
            f"{ours}/folders/typed", data=str(computer.other), headers={"Origin": ours}
        )
        assert reply.status == 403

        # And it can't ask for a folder that nobody chose, whatever it calls it.
        id = id_of(computer.other.resolve())
        for guess in (id, str(computer.other), "../Zweite", "..", "%2e%2e", "0" * 16):
            quoted = guess.replace("%", "%25").replace("&", "%26").replace("#", "%23")
            _, news = await computer.connect(quoted)
            assert news["kind"] == "no_folder", guess
        assert (await computer.look(id))["kind"] == "refused"
        at = f"{ours}/pictures/a.png?folder={id}"
        assert (await computer.session.get(at)).status == 404

        # No other website can put the page inside its own.
        (tmp_path / "index.html").write_text("the page")
        policy = (await computer.session.get(ours)).headers["Content-Security-Policy"]
        assert policy == "frame-ancestors 'none'"

    run(tmp_path, test)


def test_what_can_not_be_opened_changes_nothing(tmp_path: Path):
    async def test(computer: Computer) -> None:
        other = computer.other
        (other / "broken.ecad.json").write_text("{")
        (other / "notes.txt").write_text(BRACKET, encoding="utf-8")
        (other / ".hidden.ecad.json").write_text(BRACKET, encoding="utf-8")
        for path, why in (
            (other / "broken.ecad.json", "broken.ecad.json can't be opened."),
            (other / "notes.txt", "There is no file notes.txt"),
            (other / ".hidden.ecad.json", "There is no file"),
            (other / "gone.ecad.json", "There is no file"),
            (tmp_path / "gone" / NAME, "can't be found"),
            (other / NAME / NAME, "can't be"),
        ):
            refused = await computer.pick(path)
            assert refused["kind"] == "refused", path
            assert why in refused["problem"]
        assert (await computer.connect(id_of(other.resolve())))[1]["kind"] == (
            "no_folder"
        )
        computer.picks = None
        assert await computer.post("/folders/pick") == {"kind": "closed"}
        assert not (other / ".everydaycad").exists()

    run(tmp_path, test)


def test_the_window_closes_when_nobody_waits_for_it(tmp_path: Path):
    async def test(computer: Computer) -> None:
        opened, closed = asyncio.Queue[int](), asyncio.Queue[int]()

        async def pick_file(_: Path) -> Path | None:
            computer.asked += 1
            mine = computer.asked
            opened.put_nowait(mine)
            try:
                await asyncio.Event().wait()
            finally:
                closed.put_nowait(mine)
            return None

        with patch("everydaycad.server.pick_file", pick_file):
            first = asyncio.create_task(computer.post("/folders/pick"))
            assert await opened.get() == 1
            # The server goes on working meanwhile.
            ws, _ = await computer.connect()
            assert (await ask(ws, kind="open", name=NAME))["kind"] == "opened"
            # The window may be lost behind another, so asking again gives a new one.
            second = asyncio.create_task(computer.post("/folders/pick"))
            assert (await opened.get(), await closed.get()) == (2, 1)
            assert await asyncio.wait_for(first, 5) == {"kind": "closed"}
            second.cancel()  # As when the page is closed.
            assert await asyncio.wait_for(closed.get(), 5) == 2

    run(tmp_path, test)


def test_without_a_window_a_path_can_be_typed(tmp_path: Path):
    async def test(computer: Computer) -> None:
        computer.has_window = False
        assert await computer.post("/folders/pick") == {"kind": "no_window"}
        for text, why in (
            ("first", "Type the whole path"),
            ("", "Type the whole path"),
            (f"{computer.first}\0", "Type the whole path"),
            (str(tmp_path / "gone" / "er"), "can't be found"),
            (str(computer.other / "gone"), "There is no file gone"),
        ):
            refused = await computer.post("/folders/typed", text)
            assert refused["kind"] == "refused", text
            assert why in refused["problem"]
        chosen = await computer.post("/folders/typed", f" {computer.other}\n")
        assert (chosen["kind"], chosen["file"]) == ("opens", None)
        chosen = await computer.post("/folders/typed", str(computer.other / NAME))
        assert chosen["file"] == NAME
        _, news = await computer.connect(chosen["folder"]["id"])
        assert news["path"] == str(computer.other)

    run(tmp_path, test)


def test_a_folder_is_found_again_after_a_restart(tmp_path: Path):
    ids: list[str] = []

    async def choose(computer: Computer) -> None:
        ids.append((await computer.pick(computer.other / NAME))["folder"]["id"])

    async def come_back(computer: Computer) -> None:
        _, news = await computer.connect(ids[0])
        assert news["path"] == str(computer.other)
        found = await computer.look(ids[0])
        assert (found["kind"], found["file"]) == ("opens", NAME)
        refused = await computer.look(ids[0], "gone.ecad.json")
        assert (refused["kind"], refused["isGone"]) == ("refused", True)

    run(tmp_path, choose, come_back)


def test_a_folder_that_goes_away_and_comes_back(tmp_path: Path):
    away = tmp_path / "away"

    async def test(computer: Computer) -> None:
        id = (await computer.pick(computer.other / NAME))["folder"]["id"]
        ws, _ = await computer.connect(id)
        file = (await ask(ws, kind="open", name=NAME))["file"]
        for _ in range(50):  # Windows refuses while the server looks at it.
            try:
                computer.other.rename(away)
                break
            except PermissionError:
                await asyncio.sleep(0.02)

        save = {"kind": "save", "name": NAME, "file": with_width(file, 81)}
        failed = await ask(ws, **save, base=file, make=True)
        assert failed["reason"] == "disk"
        assert "can't be found any more" in failed["problems"][0]["message"]
        assert not computer.other.exists()
        gone = await computer.connect(id)
        assert gone[1]["kind"] == "no_folder"
        assert str(computer.other) in gone[1]["problem"]
        refused = await computer.look(id)
        assert (refused["kind"], refused["isGone"]) == ("refused", False)

        away.rename(computer.other)
        ws, news = await computer.connect(id)
        assert news["names"] == [NAME]
        saved = await ask(ws, **save, base=file)
        assert saved["kind"] == "saved"
        assert width(computer.other / NAME) == 81

    run(tmp_path, test)


def test_looks_again_after_a_rest(tmp_path: Path):
    async def test(computer: Computer) -> None:
        with patch("everydaycad.server.REST_AFTER", 0):
            await asyncio.sleep(0.2)
            (computer.first / "new.ecad.json").write_text(BRACKET, encoding="utf-8")
            _, news = await computer.connect()
        assert news["names"] == [NAME, "new.ecad.json"]

    run(tmp_path, test)


def test_the_list_of_folders_copes_with_damage(tmp_path: Path):
    a, b = tmp_path / "a", tmp_path / "b"
    known = KnownFolders(tmp_path)
    known.add(a)
    known.add(b)
    known.add(a)
    file = tmp_path / "folders.json"
    assert json.loads(file.read_text())["folders"] == [str(a), str(b)]
    assert KnownFolders(tmp_path).find(id_of(b)) == b
    for damaged in ("", "[]", "7", '{"folders": 1}', '{"folders": [1, "b"]}'):
        file.write_text(damaged)
        assert KnownFolders(tmp_path).find(id_of(b)) is None
        assert known.find(id_of(b)) == b
    KnownFolders(tmp_path).add(b)
    assert KnownFolders(tmp_path).find(id_of(b)) == b
    assert [path.name for path in tmp_path.iterdir()] == ["folders.json"]


@pytest.mark.skipif(sys.platform == "win32", reason="Windows always has a window.")
def test_asks_whatever_linux_has(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    for name in ("DISPLAY", "WAYLAND_DISPLAY", "XDG_CURRENT_DESKTOP"):
        monkeypatch.delenv(name, raising=False)
    with pytest.raises(NoWindow):
        asyncio.run(pick_file(tmp_path))

    monkeypatch.setenv("DISPLAY", ":987")  # There is none.
    monkeypatch.setenv("PATH", f"{tmp_path}:/usr/bin:/bin")
    program = tmp_path / "zenity"
    program.touch(0o755)
    picked = tmp_path / "ä b.ecad.json"
    program.write_text(f"#!/bin/sh\necho '{picked}'\n")
    assert asyncio.run(pick_file(tmp_path)) == picked
    program.write_text("#!/bin/sh\nexit 1\n")
    assert asyncio.run(pick_file(tmp_path)) is None
    program.write_text("#!/bin/sh\necho 'cannot open display: :987' >&2\nexit 1\n")
    with pytest.raises(NoWindow):
        asyncio.run(pick_file(tmp_path))

    async def give_up() -> None:
        note = tmp_path / "pid"
        program.write_text(f"#!/bin/sh\necho $$ > '{note}'\nexec sleep 60\n")
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(pick_file(tmp_path), 2)
        await asyncio.sleep(0.1)
        stat = Path(f"/proc/{note.read_text().strip()}/stat")
        assert not stat.exists() or stat.read_text().split()[2] == "Z"

    asyncio.run(give_up())


@pytest.mark.skipif(sys.platform == "win32", reason="Windows ignores these modes.")
def test_a_folder_that_can_not_be_read_or_written(tmp_path: Path):
    async def test(computer: Computer) -> None:
        computer.other.chmod(0o500)
        if os.access(computer.other, os.W_OK):
            pytest.skip("Nothing is read-only for this user.")
        try:
            chosen = await computer.pick(computer.other / NAME)
            assert chosen["kind"] == "opens"
            ws, _ = await computer.connect(chosen["folder"]["id"])
            file = (await ask(ws, kind="open", name=NAME))["file"]
            save = {"kind": "save", "name": NAME, "file": with_width(file, 81)}
            assert (await ask(ws, **save, base=file))["kind"] == "failed"
            computer.other.chmod(0o000)
            assert (await computer.look(chosen["folder"]["id"]))["kind"] == "refused"
        finally:
            computer.other.chmod(0o700)

    run(tmp_path, test)
