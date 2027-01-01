"""Pages that work in other folders than the one the server was started for."""

import asyncio
import json
import os
import shutil
import subprocess
import sys
import threading
from collections.abc import Awaitable, Callable
from pathlib import Path
from unittest.mock import patch

import pytest
from aiohttp import ClientSession, ClientWebSocketResponse, WSMsgType, web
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

from everydaycad import imports
from everydaycad.browsing import path_from, usual_places
from everydaycad.known_folders import KnownFolders, id_of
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
        self.address = ""

    async def post(self, path: str, data: str = "") -> Message:
        headers = {"Origin": self.address}
        reply = await self.session.post(self.address + path, data=data, headers=headers)
        assert reply.status == 200
        return json.loads(await reply.text())

    async def pick(self, path: Path) -> Message:
        return await self.post("/folders/open", str(path))

    async def list(self, path: Path | str) -> Message:
        return await self.post("/folders/list", str(path))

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

    with patch("everydaycad.server.LOOK_EVERY", 0.05):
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


def test_save_as_makes_a_copy_with_all_that_it_uses(tmp_path: Path):
    async def test(computer: Computer) -> None:
        # Beside the file: what it shows, what only undoing needs, and one of others.
        shown, before = "seen-1.png", "before-2.png"
        beside = computer.first / "pictures"
        beside.mkdir()
        for name in (shown, before, "other.png"):
            shutil.copy(picture(tmp_path), beside / name)
        step = b"ISO-10303-21;"
        kept = imports.name_for("motor.step", step)
        imports.keep(computer.first, kept, step)

        file = json.loads(BRACKET)
        sketch = next(
            each for each in file["documents"][0]["steps"] if each["kind"] == "sketch"
        )
        sketch["picture"] = {"file": shown, "at": [0, 0], "size": [4, 4]}
        (computer.first / NAME).write_text(json.dumps(file), "utf-8")
        ws, _ = await computer.connect()
        tab, _ = await computer.connect()
        opened = await ask(ws, kind="open", name=NAME)
        await ask(tab, kind="open", name=NAME)
        disk = (computer.first / NAME).read_bytes()

        about = {"kind": "save_copy", "name": NAME, "file": opened["file"]}
        about |= {"seen": opened["revision"], "also": [before, kept, "gone.png"]}
        taken = {"path": str(computer.other), "to": NAME, "save_id": "one"}
        reply = await ask(ws, **about, **taken)
        assert (reply["kind"], reply["reason"]) == ("failed", "invalid")
        assert "already a file" in reply["problems"][0]["message"]
        assert not (computer.other / "pictures").exists()
        for to, why in (("../up.ecad.json", "can't be used"), ("a.json", "can't be")):
            reply = await ask(ws, **about, **{**taken, "to": to})
            assert why in reply["problems"][0]["message"]

        to = {**taken, "to": "copy.ecad.json"}
        reply = await ask(ws, **about, **to)
        assert (reply["kind"], reply["to"]) == ("copy_saved", "copy.ecad.json")
        assert reply["path"] == str(computer.other)
        # Asked again, as the page never heard: it is that same copy. Another isn't.
        assert (await ask(ws, **about, **to))["revision"] == reply["revision"]
        assert (await ask(ws, **about, **{**to, "save_id": "x"}))["kind"] == "failed"

        found = {each.name for each in (computer.other / "pictures").iterdir()}
        assert found == {shown, before}
        assert [each.name for each in (computer.other / "imports").iterdir()] == [kept]
        assert (computer.first / NAME).read_bytes() == disk
        await hear_nothing(tab)

        there, _ = await computer.connect(reply["folder"])
        copy = await ask(there, kind="open", name="copy.ecad.json")
        assert (copy["file"], copy["revision"]) == (opened["file"], reply["revision"])
        listed = await ask(there, kind="list_versions", name="copy.ecad.json", count=9)
        assert len(listed["versions"]) == 1

    run(tmp_path, test)


def test_only_the_page_can_look_around_and_choose_a_folder(tmp_path: Path):
    async def test(computer: Computer) -> None:
        ours = computer.address
        port = ours.rsplit(":", 1)[1]
        nobody: dict[str, str] = {}
        for headers in (
            nobody,  # Such as a script.
            {"Origin": "https://example.com"},
            {"Origin": "http://localhost:3000"},
            {"Origin": f"http://localhost:{port}"},  # Not the address it asks.
            {"Origin": f"https://127.0.0.1:{port}"},
            {"Origin": "null"},  # A file on the disk, or a page inside another one.
            {"Host": f"example.com:{port}", "Origin": f"http://example.com:{port}"},
            {"Host": f"example.com:{port}"},
            {"Host": f"127.0.0.1.example.com:{port}", "Origin": ours},
            {"Origin": ours, "Sec-Fetch-Site": "cross-site"},
            {"Origin": ours, "Sec-Fetch-Site": "same-site"},
        ):
            for path in ("list", "places", "open", "picture"):
                at = f"{ours}/folders/{path}"
                data = str(computer.other)
                reply = await computer.session.post(at, data=data, headers=headers)
                assert reply.status == 403, (path, headers)
                assert "Access-Control-Allow-Origin" not in reply.headers
                assert NAME not in await reply.text()
            for method in ("OPTIONS", "PUT"):  # A browser asks this first for others.
                reply = await computer.session.request(
                    method, f"{ours}/folders/list", headers=headers
                )
                assert reply.status in {403, 405}
        for path in (
            "list",
            "places",
            "open",
            "picture",
        ):  # A link or a picture can only do this.
            reply = await computer.session.get(f"{ours}/folders/{path}")
            assert (await reply.json())["kind"] == "refused"

        # A page can't work in a folder that nobody chose, also after looking in it.
        assert (await computer.list(computer.other))["files"] == [NAME]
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
            (other / "notes.txt", "can't be found"),  # Doesn't say that it is there.
            (other / ".hidden.ecad.json", "There is no file"),
            (other / "gone.ecad.json", "There is no file"),
            (tmp_path / "gone" / NAME, "can't be found"),
            (other / NAME / NAME, "can't be"),
            (other / "gone", "can't be found"),
            ("other", "Type the whole path"),
            ("", "Type the whole path"),
            (f"{other}\0", "Type the whole path"),
        ):
            refused = await computer.post("/folders/open", str(path))
            assert refused["kind"] == "refused", path
            assert why in refused["problem"]
        assert (await computer.connect(id_of(other.resolve())))[1]["kind"] == (
            "no_folder"
        )
        assert not (other / ".everydaycad").exists()

    run(tmp_path, test)


def test_only_tells_names_of_folders_and_of_files_it_can_open(tmp_path: Path):
    async def test(computer: Computer) -> None:
        other = computer.other
        (other / "secret plans.txt").write_text("nobody's business")
        (other / ".hidden.ecad.json").write_text(BRACKET, encoding="utf-8")
        for name in ("sub", "Älter", ".git", "folder.ecad.json"):
            (other / name).mkdir()
        (other / "sub" / "deep.ecad.json").write_text(BRACKET, encoding="utf-8")
        assert await computer.list(other) == {
            "kind": "lists",
            "path": str(other),
            "up": str(tmp_path),
            "folders": ["folder.ecad.json", "sub", "Älter"],
            "files": [NAME],
            "isCut": False,
        }
        # Up and into a folder, however it is written.
        around = await computer.list(f"{other}/sub/../../first/")
        assert around["path"] == str(computer.first)
        assert (await computer.list(tmp_path.anchor))["up"] is None

        # Looking leaves nothing behind.
        assert not (other / ".everydaycad").exists()

        # It says the same of a file as of nothing.
        for name in ("secret plans.txt", "nothing.txt"):
            refused = await computer.list(other / name)
            problem = f"The folder {other / name} can't be found."
            assert refused == {"kind": "refused", "problem": problem, "isGone": False}
        refused = await computer.list("sub")
        assert "Type the whole path" in refused["problem"]

        # Opening a folder without a file.
        chosen = await computer.pick(other / "sub")
        assert (chosen["kind"], chosen["file"]) == ("opens", None)
        _, news = await computer.connect(chosen["folder"]["id"])
        assert news["names"] == ["deep.ecad.json"]
        recent = (await computer.post("/folders/places"))["recent"]
        assert [each["name"] for each in recent] == ["sub", "first"]

    run(tmp_path, test)


@pytest.mark.skipif(sys.platform != "win32", reason="Only Windows has these.")
def test_leaves_out_what_windows_hides(tmp_path: Path):
    async def test(computer: Computer) -> None:
        (tmp_path / "hidden").mkdir()
        subprocess.run(["attrib", "+h", str(tmp_path / "hidden")], check=True)
        assert "hidden" not in (await computer.list(tmp_path))["folders"]
        assert (await computer.list(tmp_path / "hidden"))["kind"] == "lists"

    run(tmp_path, test)


def test_a_drive_that_does_not_answer_holds_up_nothing(tmp_path: Path):
    async def test(computer: Computer) -> None:
        stuck = threading.Event()

        def scandir(*_: object) -> None:
            stuck.wait(20)

        ws, _ = await computer.connect()
        file = (await ask(ws, kind="open", name=NAME))["file"]
        with (
            patch("everydaycad.browsing.PATIENCE", 1),
            patch("everydaycad.server.list_folder", scandir),
        ):
            # More than Python has threads for saving and the like.
            looking = [
                asyncio.create_task(computer.list(computer.other)) for _ in range(40)
            ]
            await asyncio.sleep(0.1)
            changed = with_width(file, 81)
            saved = await ask(ws, kind="save", name=NAME, file=changed, base=file)
            assert saved["kind"] == "saved"
            assert not any(each.done() for each in looking)
            for refused in await asyncio.gather(*looking):
                assert "it takes too long to answer" in refused["problem"]
        stuck.set()
        assert (await computer.list(computer.other))["files"] == [NAME]

    run(tmp_path, test)


def test_a_huge_folder_is_cut_short(tmp_path: Path):
    for name in range(6):
        (tmp_path / f"{name}").mkdir()
    (tmp_path / NAME).write_text(BRACKET, encoding="utf-8")

    async def test(computer: Computer) -> None:
        with patch("everydaycad.browsing.MOST", 5):
            found = await computer.list(tmp_path)
        # Those that come first, and folders never push out a file.
        assert found["folders"] == ["0", "1", "2", "3", "4"]
        assert (found["files"], found["isCut"]) == ([NAME], True)
        with patch("everydaycad.browsing.LONGEST", -1):
            found = await computer.list(tmp_path)
        assert (found["folders"], found["isCut"]) == ([], True)

    run(tmp_path, test)


def test_knows_the_usual_places(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("EVERYDAYCAD_DOCUMENTS", str(tmp_path))
    places = usual_places()
    assert places[0] == ("Documents", tmp_path)
    assert ("Home", Path.home()) in places
    (tmp_path / "EverydayCAD").mkdir()
    assert usual_places()[0] == ("EverydayCAD", tmp_path / "EverydayCAD")
    assert any(path == Path(tmp_path.anchor) for _, path in places)


@pytest.mark.skipif(sys.platform == "win32", reason="Windows keeps it elsewhere.")
def test_finds_documents_on_linux(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("EVERYDAYCAD_DOCUMENTS", raising=False)
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    assert [name for name, _ in usual_places()] == ["Home", "Computer"]
    (tmp_path / "Dokumente").mkdir()
    (tmp_path / ".config").mkdir()
    dirs = tmp_path / ".config" / "user-dirs.dirs"
    dirs.write_text('# Made by a program\nXDG_DOCUMENTS_DIR="$HOME/Dokumente"\n')
    assert usual_places()[0] == ("Documents", tmp_path / "Dokumente")
    # The app makes its folder in the home folder if that one is gone.
    (tmp_path / "Dokumente").rmdir()
    (tmp_path / "EverydayCAD").mkdir()
    assert usual_places()[0] == ("EverydayCAD", tmp_path / "EverydayCAD")


def test_reads_paths():
    assert path_from("~") == Path.home()
    for text in (
        "",
        " ",
        ".",
        "a/b",
        "../b",
        "a\0b",
        r"\\.\pipe\a",
        "//?/C:/a",
        "C:a",
        f"{Path.home()}/{'a' * 40_000}",
    ):
        assert path_from(text) is None, text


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

        # The page hears of it by itself, as it has to connect again.
        assert (await ws.receive(timeout=5)).type is WSMsgType.CLOSE
        save = {"kind": "save", "name": NAME, "file": with_width(file, 81)}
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


def test_a_save_before_anyone_saw_that_the_folder_is_gone(tmp_path: Path):
    async def test(computer: Computer) -> None:
        ws, _ = await computer.connect()
        file = (await ask(ws, kind="open", name=NAME))["file"]
        with patch("everydaycad.server.LOOK_EVERY", 60):
            await asyncio.sleep(0.2)
            computer.first.rename(tmp_path / "away")
            save = {"kind": "save", "name": NAME, "file": with_width(file, 81)}
            for make in (False, True):
                failed = await ask(ws, **save, base=file, make=make)
                # Not that the file was deleted, or the page wouldn't try again.
                assert failed["reason"] == "disk"
                assert "can't be found any more" in failed["problems"][0]["message"]
            assert not computer.first.exists()

    run(tmp_path, test)


def test_starts_again_without_its_first_folder(tmp_path: Path):
    ids: list[str] = []

    async def choose(computer: Computer) -> None:
        ids.append((await computer.pick(computer.other / NAME))["folder"]["id"])
        computer.first.rename(tmp_path / "away")

    async def go_on(computer: Computer) -> None:
        _, news = await computer.connect(ids[0])
        assert news["names"] == [NAME]
        _, news = await computer.connect()
        assert news["kind"] == "no_folder"
        assert "can't be found" in news["problem"]
        (tmp_path / "away").rename(computer.first)
        assert (await computer.connect())[1]["names"] == [NAME]

    run(tmp_path, choose, go_on)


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
            assert "can't be read" in (await computer.list(computer.other))["problem"]
        finally:
            computer.other.chmod(0o700)

    run(tmp_path, test)
