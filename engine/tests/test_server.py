"""The local server, with a real connection and real files."""

import asyncio
import errno
import json
import multiprocessing
import os
import socket
import struct
import subprocess
import sys
import threading
import time
import warnings
from collections.abc import Awaitable, Callable
from contextlib import suppress
from pathlib import Path
from subprocess import PIPE
from typing import Any
from unittest.mock import patch

import numpy as np
import pytest
from aiohttp import (
    ClientSession,
    ClientWebSocketResponse,
    WSMsgType,
    WSServerHandshakeError,
    web,
)
from dormant import dormant
from kept_engine import Context

import everydaycad as ecad
from everydaycad import message_types as mt
from everydaycad.disk import patiently
from everydaycad.folder import Folder
from everydaycad.format import parse, write
from everydaycad.format_types import EcadFile
from everydaycad.kept import sha256
from everydaycad.rebuild import Rebuild
from everydaycad.server import BIGGEST_MESSAGE, make_app
from everydaycad.system_libraries import MissingLibraries
from everydaycad.worker import (
    After,
    Answer,
    Build,
    Built,
    Loaded,
    Worker,
    _Desk,
    work,
)

ROOT = Path(__file__).parents[2]
BRACKET = (ROOT / "examples" / "bracket.ecad.json").read_text(encoding="utf-8")


def as_opened(text: str) -> dict[str, Any]:
    """What the page gets of a file. `needs` is only for opening it."""
    file = json.loads(text)
    del file["needs"]
    return file


NAME = "bracket.ecad.json"
TWO_PLATES = ROOT / "examples" / "two-plates.ecad.json"

type Message = dict[str, Any]


class Browser:
    """Stands in for the page."""

    def __init__(self, session: ClientSession, address: str, folder: Path) -> None:
        self.session = session
        self.address = address
        self.folder = folder
        self.path = folder / NAME

    async def connect(self) -> ClientWebSocketResponse:
        ws = await self.session.ws_connect(
            f"{self.address}/ws", headers={"Origin": self.address}, max_msg_size=0
        )
        assert (await hear(ws))["kind"] == "files"
        assert (await hear(ws))["kind"] == "engine"
        return ws

    async def open(self) -> tuple[ClientWebSocketResponse, Message]:
        ws = await self.connect()
        return ws, await ask(ws, kind="open", name=NAME)


async def hear(ws: ClientWebSocketResponse, wait: float = 5) -> Message:
    """The next message. That a script works on the file has tests of its own, in
    `test_working.py`."""
    while (message := await ws.receive_json(timeout=wait))["kind"] == "working":
        pass
    return message


async def hear_nothing(ws: ClientWebSocketResponse) -> None:
    with pytest.raises(asyncio.TimeoutError):
        await hear(ws, wait=0.4)  # It looks several times in this.


async def ask(ws: ClientWebSocketResponse, **message: object) -> Message:
    """Send a message and get its reply, skipping news that was on its way already."""
    await ws.send_json({"id": 1, **message})
    while "reply_to" not in (reply := await hear(ws)):
        pass
    assert reply["reply_to"] == 1
    return reply


def with_width(file: Message, width: int) -> Message:
    file = json.loads(json.dumps(file))
    file["variables"][0]["value"] = width
    return file


def width(path: Path) -> object:
    return json.loads(path.read_text(encoding="utf-8"))["variables"][0]["value"]


def run(
    folder: Path,
    test: Callable[[Browser], Awaitable[None]],
    load_engine: Callable[[], None] | None = None,
) -> None:
    async def go() -> None:
        page = folder / "page"
        page.mkdir()
        (page / "index.html").write_text("the page")
        runner = web.AppRunner(make_app(folder, page, load_engine), shutdown_timeout=1)
        await runner.setup()
        await web.TCPSite(runner, "127.0.0.1", 0).start()
        address = f"http://127.0.0.1:{runner.addresses[0][1]}"
        try:
            async with ClientSession() as session:
                await test(Browser(session, address, folder))
        finally:
            await runner.cleanup()

    (folder / NAME).write_text(BRACKET, encoding="utf-8", newline="\n")
    with patch("everydaycad.server.LOOK_EVERY", 0.05):  # or many tests wait for it
        if load_engine is not strange_engine:
            asyncio.run(go())
            return

        def get_context(_: str) -> Context:
            return Context(strange_engine)

        with patch.object(multiprocessing, "get_context", get_context):
            asyncio.run(go())


def test_opens_and_saves(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        assert opened["file"] == as_opened(BRACKET)
        assert opened["problems"] == []

        # Saving what was opened changes nothing in the file.
        file = opened["file"]
        same = await ask(ws, kind="save", name=NAME, file=file, base=file)
        assert same["revision"] == opened["revision"]
        assert browser.path.read_text(encoding="utf-8") == BRACKET

        for size in range(100, 120):
            base, file = file, with_width(file, size)
            saved = await ask(ws, kind="save", name=NAME, file=file, base=base)
            assert saved["kind"] == "saved"
            assert saved.keys().isdisjoint({"file", "news", "clash", "warning"})
        assert width(browser.path) == 119
        await hear_nothing(ws)  # The server's own saves aren't news.

    run(tmp_path, test)


def test_says_what_does_not_make_sense(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        base = opened["file"]
        file = with_width(base, 60)
        file["documents"][0]["parts"] = []
        saved = await ask(ws, kind="save", name=NAME, file=file, base=base)
        assert saved["kind"] == "saved"
        assert saved["problems"][0].keys() == {"where", "message", "place"}

        before = browser.path.read_bytes()
        bad = {**file, "variables": "none"}
        failed = await ask(ws, kind="save", name=NAME, file=bad, base=file)
        assert failed["kind"] == "failed"
        assert failed["problems"][0]["where"] == "variables"
        assert browser.path.read_bytes() == before

    run(tmp_path, test)


def in_place(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8", newline="\n")


def swapped(path: Path, text: str) -> None:
    write(parse(text)[0], path)


def removed_then_made(path: Path, text: str) -> None:
    patiently(path.unlink)
    in_place(path, text)


@pytest.mark.parametrize("change", [in_place, swapped, removed_then_made])
def test_tells_when_something_else_changes_the_file(
    tmp_path: Path, change: Callable[[Path, str], None]
):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        # The same length, so that only the time and the contents differ.
        text = BRACKET.replace('"value": 60', '"value": 61', 1)
        assert text != BRACKET
        change(browser.path, text)
        news = await hear(ws)
        while news["kind"] == "files":
            news = await hear(ws)
        assert news["kind"] == "changed"
        assert news["file"] == as_opened(text)
        assert news["revision"] != opened["revision"]
        await hear_nothing(ws)

    run(tmp_path, test)


def test_a_file_that_breaks_goes_away_and_comes_back(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, _ = await browser.open()
        in_place(browser.path, "{")
        assert (await hear(ws))["kind"] == "broken"
        patiently(browser.path.unlink)
        assert (await hear(ws))["names"] == []
        assert (await hear(ws)) == {"kind": "removed", "name": NAME}
        in_place(browser.path, BRACKET)
        assert (await hear(ws))["names"] == [NAME]
        assert (await hear(ws))["kind"] == "changed"

    run(tmp_path, test)


@pytest.mark.parametrize(("how", "wait"), [("open", 0), ("save", 0), ("save", 0.2)])
def test_tells_when_a_file_that_came_back_is_deleted_at_once(
    tmp_path: Path, how: str, wait: float
):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        patiently(browser.path.unlink)
        assert (await news(ws))["kind"] == "removed"
        await asyncio.sleep(0.2)  # It has looked at the folder without the file.

        # All before it looks at the folder again.
        with patch.object(Folder, "look", return_value={}):
            if how == "open":
                in_place(browser.path, BRACKET)
                with patch.object(Folder, "look", return_value={NAME: (0, 0, 0)}):
                    reply = await ask(ws, kind="open", name=NAME)
            else:
                file = opened["file"]
                save = {"name": NAME, "file": file, "base": file, "make": True}
                reply = await ask(ws, kind="save", **save)
            assert reply["kind"] in {"opened", "saved"}
            # With a wait, it compares the file after a look that didn't find it yet.
            await asyncio.sleep(wait)
            patiently(browser.path.unlink)
        assert await news(ws) == {"kind": "removed", "name": NAME}

    run(tmp_path, test)


def test_a_file_that_goes_while_it_is_opened_is_said_to_be_gone(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, _ = await browser.open()
        # It was there when the server listed the folder, but not when it read the file.
        with patch.object(Folder, "look", return_value={NAME: (0, 0, 0)}):
            patiently(browser.path.unlink)
            reply = await ask(ws, kind="open", name=NAME)
        assert (reply["kind"], reply["reason"]) == ("failed", "missing")

    run(tmp_path, test)


def test_never_saves_over_a_change_made_by_something_else(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        copies = {98: "bracket (kept copy)", 99: "bracket (kept copy 2)"}
        for size, copy in copies.items():
            in_place(browser.path, "someone else's")
            reply = await ask(
                ws,
                kind="save",
                name=NAME,
                file=with_width(opened["file"], size),
                base=opened["file"],
            )
            assert reply["kind"] == "conflict"
            assert reply["kept_as"] == f"{copy}.ecad.json"
            assert browser.path.read_text() == "someone else's"
            assert width(browser.folder / reply["kept_as"]) == size

        # A new file doesn't replace one that is already there either.
        reply = await ask(ws, kind="save", name=NAME, file=opened["file"])
        assert reply["kind"] == "conflict"

    run(tmp_path, test)


def test_a_change_during_the_save_itself_is_noticed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    real = os.fsync

    def slow_disk(handle: int) -> None:
        real(handle)
        in_place(tmp_path / NAME, "someone else's")

    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        monkeypatch.setattr(os, "fsync", slow_disk)
        reply = await ask(
            ws,
            kind="save",
            name=NAME,
            file=with_width(opened["file"], 99),
            base=opened["file"],
        )
        assert reply["kind"] == "conflict"
        assert browser.path.read_text() == "someone else's"

    run(tmp_path, test)


def test_a_drag_does_not_wait_for_a_save(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        is_free = threading.Event()

        def busy_disk(_: int) -> None:
            is_free.wait(5)

        monkeypatch.setattr(os, "fsync", busy_disk)
        file = with_width(opened["file"], 99)
        save = {"kind": "save", "name": NAME, "file": file, "base": opened["file"]}
        await ws.send_json({"id": 1, **save})
        # One that can't be answered says why, and doesn't end the others.
        await ws.send_json({"id": 2, "kind": "pull_part", "shift": {"x": 1}})
        about = {"document": file["documents"][0], "seats": list[object]()}
        await ws.send_json({"id": 3, "kind": "look_joints", **about})
        assert [(await hear(ws))["kind"] for _ in range(2)] == [
            "failed",
            "joints_looked",
        ]
        is_free.set()
        assert (await hear(ws))["kind"] == "saved"

    run(tmp_path, test)


def test_saving_the_same_again_is_not_a_conflict(tmp_path: Path):
    """The page does this when the connection drops before it hears back."""

    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        message = {
            "kind": "save",
            "name": NAME,
            "file": with_width(opened["file"], 99),
            "base": opened["file"],
            "save_id": "a",
        }
        first = await ask(ws, **message)
        await ws.close()
        again = await ask(await browser.connect(), **message)
        assert first == again

    run(tmp_path, test)


def test_sending_a_conflict_again_does_not_make_another_copy(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        in_place(browser.path, "someone else's")
        message = {
            "kind": "save",
            "name": NAME,
            "file": with_width(opened["file"], 99),
            "base": opened["file"],
            "save_id": "a",
        }
        first = await ask(ws, **message)
        await ws.close()
        again = await ask(await browser.connect(), **message)
        assert first == again
        assert len(list(browser.folder.glob("*kept copy*"))) == 1

    run(tmp_path, test)


def test_says_what_kind_of_failure_it_was(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    def full(*_: object) -> None:
        raise OSError(errno.ENOSPC, "No space left")

    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        file = opened["file"]
        missing = await ask(ws, kind="open", name="none.ecad.json")
        assert missing["reason"] == "missing"
        assert "none.ecad.json" in missing["problems"][0]["message"]
        invalid = await ask(ws, kind="save", name=NAME, file={})
        assert invalid["reason"] == "invalid"
        monkeypatch.setattr(os, "fsync", full)
        new = with_width(file, 99)
        disk = await ask(ws, kind="save", name=NAME, file=new, base=file)
        assert disk["reason"] == "disk"
        assert "No space left" in disk["problems"][0]["message"]

    run(tmp_path, test)


def test_hangs_up_on_a_message_that_is_too_big(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws = await browser.connect()
        with suppress(ConnectionError):
            await ws.send_str(" " * (BIGGEST_MESSAGE + 1))
        async for _ in ws:
            pass
        assert ws.closed
        assert (await browser.open())[1]["kind"] == "opened"

    run(tmp_path, test)


def test_two_pages_hear_about_each_other(tmp_path: Path):
    async def test(browser: Browser) -> None:
        one, opened = await browser.open()
        two, _ = await browser.open()
        saved = await ask(
            one,
            kind="save",
            name=NAME,
            file=with_width(opened["file"], 99),
            base=opened["file"],
        )
        news = await hear(two)
        assert (news["kind"], news["revision"]) == ("changed", saved["revision"])
        await hear_nothing(one)

    run(tmp_path, test)


def values(message: Message) -> dict[str, object]:
    return {v["name"]: v["value"] for v in message["file"]["variables"]}


async def news(ws: ClientWebSocketResponse) -> Message:
    """The next message, skipping news about the list of files."""
    while (message := await hear(ws))["kind"] == "files":
        pass
    return message


def as_agent(path: Path, name: str, value: float, note: str = "") -> None:
    model = ecad.open(path)
    model.set_variable(name, value)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        model.save(by="Claude", note=note)


def test_says_what_an_agent_changed(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, _ = await browser.open()
        await asyncio.to_thread(as_agent, browser.path, "width", 99, "Wider.")
        changed = await news(ws)
        assert changed["kind"] == "changed"
        assert changed["news"] == {
            "by": [{"kind": "script", "name": "Claude"}],
            "note": "Wider.",
            "changes": ["Variable width changed from 60 to 99 mm."],
        }
        await hear_nothing(ws)

    run(tmp_path, test)


def test_combines_with_what_an_agent_changed(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        base = opened["file"]
        as_agent(browser.path, "extra", 5)
        file = with_width(base, 99)
        save = {"kind": "save", "name": NAME, "base": base, "save_id": "a"}
        save |= {"file": file, "seen": opened["revision"]}
        saved = await ask(ws, **save)
        assert values(saved) == {**values(opened), "width": 99, "extra": 5}
        assert saved["news"]["changes"] == ["Added variable extra, 5."]
        assert saved["news"]["by"] == [{"kind": "script", "name": "Claude"}]
        assert "clash" not in saved
        again = await ask(ws, **save)
        assert again["revision"] == saved["revision"]

        reply = await ask(ws, kind="show_version", name=NAME, version=saved["combined"])
        assert [(side["title"], side["changes"]) for side in reply["sides"]] == [
            ("Yours", ["Variable width changed from 60 to 99 mm."]),
            ("Claude's", ["Added variable extra, 5."]),
            ("Both together", []),
        ]

        # Now both change the same thing. The page hears both values.
        as_agent(browser.path, "width", 70)
        file, base = with_width(saved["file"], 80), saved["file"]
        clashed = await ask(ws, kind="save", name=NAME, file=file, base=base)
        assert width(browser.path) == 70
        clash = clashed["clash"]
        assert clash["mine"] == ["Variable width changed from 99 to 80 mm."]
        assert clash["theirs"] == ["Variable width changed from 99 to 70 mm."]
        assert clash["by"] == [{"kind": "script", "name": "Claude"}]
        # Meanwhile more changes, and "Use mine" only settles the clash.
        as_agent(browser.path, "extra", 6)
        save = {"kind": "save", "name": NAME, "file": clash["file"]}
        save |= {"base": clashed["file"], "seen": clashed["revision"]}
        settled = await ask(ws, **save, aside=True)
        assert values(settled) == {**values(opened), "width": 80, "extra": 6}
        assert settled["news"]["changes"] == ["Variable extra changed from 5 to 6."]

    run(tmp_path, test)


def test_takes_back_an_older_change_of_an_agent(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        await asyncio.to_thread(as_agent, browser.path, "extra", 5)
        theirs = await news(ws)
        file = with_width(theirs["file"], 99)
        mine = await ask(ws, kind="save", name=NAME, file=file, base=theirs["file"])

        # What the agent did, the other way round. The width stays.
        undo = {"base": theirs["file"], "file": opened["file"], "note": "Undid it."}
        save = {"kind": "save", "name": NAME, "aside": True, **undo}
        undone = await ask(ws, **save, seen=mine["revision"])
        assert values(undone) == {**values(opened), "width": 99}
        assert "news" not in undone
        assert "clash" not in undone

    run(tmp_path, test)


def test_an_undo_is_not_news_and_does_not_come_back(tmp_path: Path):
    """The agent changes something else, just before the undo of its first change."""

    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        await asyncio.to_thread(as_agent, browser.path, "extra", 5)
        theirs = await news(ws)
        await asyncio.to_thread(as_agent, browser.path, "width", 99)
        undo = {"base": theirs["file"], "file": opened["file"], "aside": True}
        reply = await ask(ws, kind="save", name=NAME, seen=theirs["revision"], **undo)
        assert reply["news"]["changes"] == ["Variable width changed from 60 to 99 mm."]
        assert values({"file": reply["before"]}) == values(opened)

    run(tmp_path, test)


@pytest.mark.parametrize("state", ["gone", "broken"])
def test_one_change_never_takes_the_place_of_a_whole_file(tmp_path: Path, state: str):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        file = with_width(opened["file"], 80)
        if state == "gone":
            patiently(browser.path.unlink)
        else:
            browser.path.write_text("{")
        save = {"kind": "save", "id": 1, "name": NAME, "file": file}
        await ws.send_json(
            {**save, "base": opened["file"], "aside": True, "make": True}
        )
        while (reply := await hear(ws)).get("reply_to") != 1:
            pass
        expected = {"gone": "missing", "broken": "unreadable"}
        assert reply["reason"] == expected[state]
        assert not list(tmp_path.glob("*(kept copy)*"))

    run(tmp_path, test)


def test_says_which_ids_are_new(tmp_path: Path):
    def add(file: Message, name: str) -> Message:
        new = {**file["documents"][0], "id": "lid", "name": name}
        new |= {key: list[Message]() for key in ("parts", "steps", "joints")}
        return {**file, "documents": [*file["documents"], new]}

    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        base = opened["file"]
        first = await ask(ws, kind="save", name=NAME, file=add(base, "A"), base=base)
        assert "renamed" not in first
        reply = await ask(ws, kind="save", name=NAME, file=add(base, "B"), base=base)
        assert reply["renamed"] == [{"where": ["documents", "lid"], "id": "lid-2"}]

    run(tmp_path, test)


def test_lists_names_and_brings_back_versions(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        listed = await ask(ws, kind="list_versions", name=NAME, count=9)
        assert (listed["versions"], listed["more"]) == ([], False)
        assert not list(browser.folder.glob(".everydaycad"))  # Looking changes nothing.

        file = with_width(opened["file"], 99)
        await ask(ws, kind="save", name=NAME, file=file, base=opened["file"])
        as_agent(browser.path, "extra", 5)
        listed = await ask(ws, kind="list_versions", name=NAME, count=2)
        assert listed["more"]
        agent, mine = listed["versions"]
        assert (agent["by"][0]["name"], agent["now"]) == ("Claude", True)
        assert mine["by"] == [{"kind": "you"}]
        assert mine["changes"] == ["Variable width changed from 60 to 99 mm."]
        assert abs(mine["time"] / 1000 - time.time()) < 60

        version = {"name": NAME, "version": mine["id"]}
        reply = await ask(ws, kind="name_version", called=" Fits ", **version)
        assert reply["kind"] == "version_named"
        listed = await ask(ws, kind="list_versions", name=NAME, count=9)
        assert [v.get("called") for v in listed["versions"]] == [None, "Fits", None]
        old = await ask(ws, kind="get_version", **version)
        assert old["file"] == file
        failed = await ask(ws, kind="get_version", name=NAME, version="none")
        assert failed["kind"] == "failed"

    run(tmp_path, test)


def test_follows_a_new_name(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        file = with_width(opened["file"], 99)
        first = await ask(ws, kind="save", name=NAME, file=file, base=opened["file"])
        lid = browser.folder / "lid.ecad.json"
        patiently(lambda: browser.path.rename(lid))
        assert await news(ws) == {"kind": "renamed", "name": NAME, "to": lid.name}
        await hear_nothing(ws)

        # A page that was away hears it when it comes back.
        again = await browser.connect()
        await again.send_json(
            {"kind": "open", "id": 1, "name": NAME, "revision": first["revision"]}
        )
        assert (await news(again))["kind"] == "renamed"
        assert (await news(again))["name"] == lid.name

        # And a save on its way to the old name goes to the new one.
        third = await browser.connect()
        new = with_width(file, 98)
        await third.send_json(
            {"kind": "save", "id": 1, "name": NAME, "file": new, "base": file}
        )
        assert (await news(third))["kind"] == "renamed"
        assert (await news(third))["name"] == lid.name
        assert not browser.path.exists()
        assert width(lid) == 98

    run(tmp_path, test)


LID = "lid.ecad.json"


def test_renames_a_file_for_everyone(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        other, _ = await browser.open()
        file = with_width(opened["file"], 99)
        await ask(ws, kind="save", name=NAME, file=file, base=opened["file"])
        assert (await news(other))["kind"] == "changed"

        lid = LID
        await ws.send_json({"kind": "rename_file", "id": 1, "name": NAME, "to": lid})
        assert await news(ws) == {"kind": "renamed", "name": NAME, "to": lid}
        assert await news(ws) == {"kind": "file_renamed", "reply_to": 1, "name": lid}
        assert await news(other) == {"kind": "renamed", "name": NAME, "to": lid}
        for page in (ws, other):
            assert (await hear(page))["kind"] == "files"
            await hear_nothing(page)  # The same contents aren't news.

        listed = await ask(ws, kind="list_versions", name=lid, count=9)
        assert len(listed["versions"]) == 2
        new = with_width(file, 98)
        saved = await ask(other, kind="save", name=lid, file=new, base=file)
        assert (saved["kind"], saved["name"]) == ("saved", lid)
        assert (await news(ws))["kind"] == "changed"
        assert not browser.path.exists()

    run(tmp_path, test)


@pytest.mark.parametrize(
    ("to", "why"),
    [
        ("taken.ecad.json", "already a file"),
        ("../lid.ecad.json", "can't be used"),
        (".lid.ecad.json", "can't be used"),
        # Opening and saving are tested with more names, and go by the same rule.
        dormant("lid.json", "can't be used"),
        dormant("a:b.ecad.json", "can't be used"),
        dormant("CON.ecad.json", "can't be used"),
        ("gone.ecad.json", "Use another name"),
    ],
)
def test_says_why_a_file_can_not_have_a_name(tmp_path: Path, to: str, why: str):
    async def test(browser: Browser) -> None:
        (browser.folder / "taken.ecad.json").write_text("mine")
        ws, opened = await browser.open()
        file = opened["file"]
        gone = "gone.ecad.json"
        await ask(ws, kind="save", name=gone, file=file)
        patiently((browser.folder / gone).unlink)
        reply = await ask(ws, kind="rename_file", name=NAME, to=to)
        assert reply["kind"] == "failed"
        assert why in reply["problems"][0]["message"]
        assert browser.path.exists()
        assert (browser.folder / "taken.ecad.json").read_text() == "mine"

        missing = await ask(ws, kind="rename_file", name="no.ecad.json", to=LID)
        assert missing["reason"] == "missing"

    run(tmp_path, test)


def test_a_page_that_was_away_finds_its_file_by_the_old_name(tmp_path: Path):
    """The file has another name since, and a new file has the one it had."""

    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        file = with_width(opened["file"], 99)
        saved = await ask(ws, kind="save", name=NAME, file=file, base=opened["file"])
        await ws.close()
        ws = await browser.connect()
        await ask(ws, kind="rename_file", name=NAME, to=LID)
        browser.path.write_text(BRACKET.replace('"value": 60', '"value": 61', 1))
        revision = saved["revision"]
        ws = await browser.connect()
        await ws.send_json(
            {"kind": "open", "id": 1, "name": NAME, "revision": revision}
        )
        assert await news(ws) == {"kind": "renamed", "name": NAME, "to": LID}
        again = await news(ws)
        assert (again["name"], again["revision"]) == (LID, revision)
        fresh = await ask(ws, kind="open", name=NAME)
        assert fresh["name"] == NAME

    run(tmp_path, test)


@pytest.mark.skipif(sys.platform != "win32", reason="Capitals make another name")
def test_tells_a_page_that_has_it_open_with_other_capitals(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, _ = await browser.open()
        other = await browser.connect()
        await ask(other, kind="open", name="BRACKET.ecad.json")
        await ask(ws, kind="rename_file", name=NAME, to=LID)
        told = await news(other)
        assert (told["kind"], told["to"]) == ("renamed", LID)

    run(tmp_path, test)


def test_only_makes_a_deleted_file_again_when_asked(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        patiently(browser.path.unlink)
        assert (await news(ws))["kind"] == "removed"
        save = {"kind": "save", "name": NAME, "file": opened["file"]}
        save["base"] = opened["file"]
        assert (await ask(ws, **save))["reason"] == "missing"
        assert not browser.path.exists()
        assert (await ask(ws, **save, make=True))["kind"] == "saved"
        assert browser.path.exists()

    run(tmp_path, test)


def test_says_what_changed_while_the_page_was_away(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        file = with_width(opened["file"], 99)
        saved = await ask(ws, kind="save", name=NAME, file=file, base=opened["file"])
        await ws.close()
        as_agent(browser.path, "extra", 5)
        revision = saved["revision"]
        ws = await browser.connect()
        again = await ask(ws, kind="open", name=NAME, revision=revision)
        assert again["news"]["changes"] == ["Added variable extra, 5."]

    run(tmp_path, test)


def test_a_change_by_another_program_does_not_lose_the_first_version(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, _ = await browser.open()
        in_place(browser.path, BRACKET.replace('"value": 60', '"value": 61', 1))
        changed = await news(ws)
        assert changed["news"]["by"] == [{"kind": "other"}]
        listed = await ask(ws, kind="list_versions", name=NAME, count=9)
        first = listed["versions"][-1]
        assert first["by"] == []
        old = await ask(ws, kind="get_version", name=NAME, version=first["id"])
        assert old["file"] == as_opened(BRACKET)

    run(tmp_path, test)


def test_says_who_changed_a_file_that_has_no_history_yet(tmp_path: Path):
    """Another program writes it, and the page saves before the server has looked."""

    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        file = with_width(opened["file"], 99)
        changed = BRACKET.replace('"value": 60', '"value": 61', 1)
        in_place(browser.path, changed)
        base = opened["file"]
        saved = await ask(ws, kind="save", name=NAME, file=file, base=base)
        assert saved["clash"]["by"] == [{"kind": "other"}]
        listed = await ask(ws, kind="list_versions", name=NAME, count=9)
        first = listed["versions"][-1]
        assert first["by"] == []
        old = await ask(ws, kind="get_version", name=NAME, version=first["id"])
        assert old["file"] == as_opened(BRACKET)

    run(tmp_path, test)


def test_names_the_agent_though_what_the_page_had_was_never_kept(tmp_path: Path):
    """Another program changed the file with the server off, and then an agent did."""
    path = tmp_path / NAME
    in_place(path, BRACKET.replace('"value": 60', '"value": 61', 1))
    as_agent(path, "extra", 5)
    known = sha256(BRACKET.encode())
    asked = mt.Open(kind="open", id=1, name=NAME, revision=known)
    opened, _ = Folder(tmp_path).open(asked)
    claude = mt.Author(kind="script", name="Claude")
    assert opened.news == mt.News(by=[claude], changes=[])


@pytest.mark.parametrize("times", [2, dormant(5), dormant(15)])
def test_a_page_and_an_agent_working_at_the_same_moment(tmp_path: Path, times: int):
    """Neither waits for the other, and everything both did is there in the end."""

    def agent() -> None:
        for i in range(1, times + 1):
            as_agent(tmp_path / NAME, "extra", i)

    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        working = asyncio.create_task(asyncio.to_thread(agent))
        base, last = opened["file"], 0
        while not working.done() or last < 6 * times:
            last += 1
            file = with_width(base, 60 + last)
            save = {"kind": "save", "id": last, "name": NAME, "save_id": f"s{last}"}
            for _ in range(5):
                await ws.send_json({**save, "file": file, "base": base})
                while (reply := await hear(ws, 30)).get("reply_to") != last:
                    pass  # The reply has everything that this news is about.
                # A virus scanner can hold a file a while. Then the page tries again.
                if reply.get("reason") != "disk":
                    break
            assert reply["kind"] == "saved", reply
            assert "clash" not in reply
            base = reply.get("file", file)
            assert values({"file": base})["width"] == 60 + last
        await working
        now = values({"file": json.loads(browser.path.read_text(encoding="utf-8"))})
        assert (now["width"], now["extra"]) == (60 + last, times)

    run(tmp_path, test)


def test_draws_both_sides_and_the_two_together(tmp_path: Path):
    async def test(browser: Browser) -> None:
        browser.path.write_bytes(TWO_PLATES.read_bytes())
        ws, opened = await browser.open()
        await shapes(ws)
        as_agent(browser.path, "pin", 8)
        base = opened["file"]
        save = {"kind": "save", "name": NAME, "file": with_width(base, 90)}
        await ws.send_json({**save, "id": 2, "base": base})
        while (reply := await text(ws)).get("reply_to") != 2:
            pass
        version = {"name": NAME, "version": reply["combined"]}
        await ws.send_json({"kind": "show_version", "id": 3, **version})
        while (reply := await text(ws)).get("reply_to") != 3:
            pass
        assert len(reply["sides"]) == 3
        for side in reply["sides"]:
            assert side["picture"].startswith("data:image/png;base64,iVBOR")
            assert side["problems"] == []

    run(tmp_path, test, strange_engine)


async def text(ws: ClientWebSocketResponse) -> Message:
    """The next message that isn't shapes."""
    while (message := await ws.receive(timeout=60)).type is WSMsgType.BINARY:
        pass
    return json.loads(message.data)


def test_lists_new_files(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws = await browser.connect()
        (browser.folder / "notes.txt").touch()
        (browser.folder / "folder.ecad.json").mkdir()
        in_place(browser.folder / "bracket-2.ecad.json", BRACKET)
        names = ["bracket-2.ecad.json", NAME]
        assert (await hear(ws))["names"] == names

    run(tmp_path, test)


@pytest.mark.parametrize(
    "name",
    [
        "../secret.ecad.json",
        "..\\secret.ecad.json",
        "page/new.ecad.json",
        "C:new.ecad.json",
        "/new.ecad.json",
        "a:b.ecad.json",
        "CON.ecad.json",
        ".ecad.json",
        "new.json",
        "new.ecad.json\0",
        "",
    ],
)
def test_only_touches_its_own_files(tmp_path: Path, name: str):
    folder = tmp_path / "inside"
    folder.mkdir()
    (tmp_path / "secret.ecad.json").write_text(BRACKET, encoding="utf-8")

    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        before = sorted(tmp_path.rglob("*"))
        for message in ({"kind": "open"}, {"kind": "save", "file": opened["file"]}):
            assert (await ask(ws, name=name, **message))["kind"] == "failed"
        assert sorted(tmp_path.rglob("*")) == before

    run(folder, test)


def test_does_not_follow_links_out_of_the_folder(tmp_path: Path):
    folder = tmp_path / "inside"
    folder.mkdir()
    secret = tmp_path / "secret.ecad.json"
    secret.write_text(BRACKET, encoding="utf-8")
    try:
        (folder / "link.ecad.json").symlink_to(secret)
    except OSError:
        pytest.skip("Windows only lets some users make links.")

    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        reply = await ask(ws, kind="open", name="link.ecad.json")
        assert reply["kind"] == "failed"
        reply = await ask(ws, kind="save", name="link.ecad.json", file=opened["file"])
        assert reply["kind"] == "conflict"

    run(folder, test)


def test_turns_other_websites_away(tmp_path: Path):
    async def test(browser: Browser) -> None:
        port = browser.address.rsplit(":", 1)[1]
        ours = {"Host": f"localhost:{port}", "Origin": f"http://localhost:{port}"}
        nothing: dict[str, str] = {}
        for headers in (
            {"Origin": "https://example.com"},
            {"Origin": "http://localhost:3000"},
            {"Origin": "null"},
            {"Host": "example.com", "Origin": "http://example.com"},
            {"Host": f"localhost.example.com:{port}"},
            nothing,
        ):
            with pytest.raises(WSServerHandshakeError, match="403"):
                await browser.session.ws_connect(
                    f"{browser.address}/ws", headers=headers
                )
            if headers:
                reply = await browser.session.get(browser.address, headers=headers)
                assert reply.status == 403
        await browser.session.ws_connect(f"{browser.address}/ws", headers=ours)

        reply = await browser.session.get(browser.address)
        assert await reply.text() == "the page"

    run(tmp_path, test)


def slow_to_load() -> None:
    time.sleep(1)


def test_answers_while_the_engine_loads(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws, opened = await browser.open()
        assert opened["kind"] == "opened"
        assert await hear(ws, wait=60) == {"kind": "engine", "status": "ready"}

    run(tmp_path, test, slow_to_load)


def broken() -> None:
    raise ImportError("no such library")


def test_says_when_the_engine_does_not_load(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ws = await browser.connect()
        news = await hear(ws, wait=60)
        assert news["status"] == "failed"
        assert news["message"] == "The CAD libraries didn't load: no such library"
        opened = await ask(ws, kind="open", name=NAME)
        reply = await ask(ws, kind="preview", name=NAME, file=opened["file"])
        assert reply["kind"] == "previewed"
        what = {"format": "step", "parts": ["plate"]}
        reply = await ask(ws, kind="export", file=opened["file"], **what)
        assert reply["about"] == "The CAD engine isn't running."

    run(tmp_path, test, broken)


def lacking() -> None:
    raise MissingLibraries("Install them with this command")


def test_says_when_system_libraries_are_missing(
    tmp_path: Path, capfd: pytest.CaptureFixture[str]
):
    async def test(browser: Browser) -> None:
        news = await hear(await browser.connect(), wait=60)
        assert news["status"] == "failed"
        assert news["message"] == "Install them with this command"

    run(tmp_path, test, lacking)
    printed = capfd.readouterr().err
    assert "Install them with this command" in printed
    assert "Traceback" not in printed


@pytest.mark.parametrize(
    "text",
    [
        "hello",
        '{"kind": "dance", "id": 1}',
        '{"id": 1}',
        # Half an emoji.
        '{"kind": "save", "id": 1, "name": "a.ecad.json", "file": {"a": "\\ud83d"}}',
    ],
)
def test_survives_messages_it_does_not_know(tmp_path: Path, text: str):
    async def test(browser: Browser) -> None:
        ws, _ = await browser.open()
        await ws.send_str(text)
        assert (await hear(ws))["kind"] == "failed"
        assert (await ask(ws, kind="open", name=NAME))["kind"] == "opened"

    run(tmp_path, test)


# Building the solids, away from everything above

CRASHES, NEVER_ENDS, STUCK, SLOW, STOPPABLE = 666, 777, 888, 999, 85


def strange_engine() -> None:
    """The real one, with some widths that go wrong."""
    from everydaycad import rebuild as module

    real = module.rebuild

    def strange(
        file: EcadFile,
        is_outdated: Callable[[], bool] = lambda: False,
        *others: Any,
        **more: Any,
    ) -> Rebuild:
        width = file.variables[0].value if file.variables else None
        if width in (CRASHES, CRASHES + 1):
            time.sleep(1)
            os._exit(3)
        while width == STUCK:  # as one endless step would be, which asks nobody
            time.sleep(0.05)
        if width == SLOW:
            time.sleep(1)
        end = time.monotonic() + (0.6 if width == STOPPABLE else 0)
        while width == NEVER_ENDS or time.monotonic() < end:
            if is_outdated():
                raise module.Outdated
            sum(range(100_000))  # busy, as Open CASCADE would be
        return real(file, is_outdated, *others, **more)

    module.rebuild = strange


class NoPipe:
    def send(self, obj: object, /) -> None: ...
    def recv(self) -> None: ...
    def poll(self, timeout: float, /) -> bool:
        return False


async def shapes(ws: ClientWebSocketResponse) -> tuple[Message, bytes]:
    """The next shapes, skipping other news."""
    while (message := await ws.receive(timeout=60)).type is not WSMsgType.BINARY:
        assert message.type is WSMsgType.TEXT
    [length] = struct.unpack_from("<I", message.data)
    return json.loads(message.data[4 : 4 + length]), message.data[4 + length :]


def test_sends_shapes_that_match_their_measures(tmp_path: Path):
    async def test(browser: Browser) -> None:
        (tmp_path / NAME).write_bytes(TWO_PLATES.read_bytes())
        ws, opened = await browser.open()
        head, numbers = await shapes(ws)
        assert (head["name"], head["revision"]) == (NAME, opened["revision"])
        assert head["problems"] == []
        assert [part["id"] for part in head["parts"]] == ["base", "arm"]

        for part in head["parts"]:
            count = sum(face["triangles"] for face in part["faces"])
            along = sum(edge["points"] for edge in part["edges"])
            take: list[Any] = []
            for rows, kind, wide in (
                *((part["points"], "<f4", 3), (part["points"], "<f4", 3)),
                *((count, "<u4", 3), (along, "<f4", 3)),
            ):
                size = rows * wide
                take.append(np.frombuffer(numbers, kind, size).reshape(-1, wide))
                numbers = numbers[size * 4 :]
            points, normals, triangles, line = take
            a, b, c = (points[triangles[:, i]] for i in range(3))
            across = np.cross(b - a, c - a)
            # Every triangle faces out, the way its normals say.
            assert (np.sum(across * normals[triangles[:, 0]], axis=1) > 0).all()
            areas = np.linalg.norm(across, axis=1) / 2
            start = 0
            for face in part["faces"]:
                drawn = areas[start : start + face["triangles"]].sum()
                assert abs(drawn / face["area"] - 1) < 0.01
                start += face["triangles"]
            inside = np.sum(a * across) / 6
            assert abs(inside / part["volume"] - 1) < 0.01
            assert {tuple(p) for p in line} <= {tuple(p) for p in points}
        assert numbers == b""

        # Each sketch as it was solved, and where a sketch on each flat face would lie.
        base, arm, base_hole, _ = head["sketches"]
        assert (base["id"], base["outline"]) == ("base-outline", [])
        assert base["points"]["p3"] == [60, 40]
        assert arm["plane"] == {"at": [0, 0, 4], "x": [1, 0, 0], "y": [0, 1, 0]}
        assert len(arm["outline"]) == 4
        assert base_hole["radii"] == {"o1": 3}
        [area] = base_hole["areas"]
        assert (area["around"], area["is_in_whole"]) == (["o1"], True)
        assert area["size"] == pytest.approx(9 * np.pi)
        [outline] = area["outlines"]
        assert all(abs(np.hypot(x - 50, y - 20) - 3) < 1e-6 for x, y in outline)
        assert "problem" not in area
        faces = {face["name"]: face for face in head["parts"][0]["faces"]}
        assert faces["base/top"]["plane"] == arm["plane"]
        assert "plane" not in faces["base-hole/o1"]

        await ws.send_json(
            {
                "kind": "measure",
                "id": 7,
                "name": NAME,
                "revision": opened["revision"],
                "items": [
                    {"kind": "face", "part": "base", "name": "base/bottom"},
                    {"kind": "face", "part": "arm", "name": "arm/top"},
                ],
            }
        )
        reply = await ws.receive_json(timeout=20)
        assert reply == {"kind": "measured", "reply_to": 7, "distance": 8, "angle": 0}

    run(tmp_path, test, strange_engine)


class Showing:
    """A page with a file open, as `store.ts` would have it."""

    def __init__(self, ws: ClientWebSocketResponse, opened: Message) -> None:
        self.ws = ws
        self.name = opened["name"]
        self.file = opened["file"]
        self.revision = opened["revision"]
        self.last_id = 100

    @classmethod
    async def open(cls, browser: Browser, name: str = NAME) -> "Showing":
        ws = await browser.connect()
        await ws.send_json({"kind": "open", "id": 1, "name": name})
        while (opened := await hear(ws, 90))["kind"] != "opened":
            pass
        return cls(ws, opened)

    async def widen(self, width: int) -> float:
        """Changes the width, and returns how long saving took."""
        start = time.perf_counter()
        self.last_id += 1
        file = with_width(self.file, width)
        await self.ws.send_json(
            {
                **{"kind": "save", "id": self.last_id, "name": self.name},
                **{"file": file, "base": self.file},
            }
        )
        self.file = file
        self.revision = (await self.reply())["revision"]
        return time.perf_counter() - start

    async def reply(self) -> Message:
        while True:
            message = await self.ws.receive(timeout=30)
            if message.type is WSMsgType.TEXT:
                reply = json.loads(message.data)
                if reply.get("reply_to") == self.last_id:
                    return reply

    async def shapes(self) -> Message:
        """Those of what it now shows, skipping older ones."""
        while True:
            head, _ = await shapes(self.ws)
            if (head["name"], head["revision"]) == (self.name, self.revision):
                return head

    async def ask_distance(self) -> None:
        self.last_id += 1
        bottom, top = (
            {"kind": "face", "part": "plate", "name": f"plate/{side}"}
            for side in ("l2", "l4")
        )
        await self.ws.send_json(
            {
                **{"kind": "measure", "id": self.last_id, "name": self.name},
                **{"revision": self.revision, "items": [bottom, top]},
            }
        )

    async def distance(self) -> float | None:
        await self.ask_distance()
        return (await self.reply()).get("distance")


def width_of(head: Message) -> float:
    """The longest edge runs between two corners that are rounded by 5 mm. On a slow
    computer, a preview can end at the plate, before the step that rounds them."""
    longest = max(edge["length"] for edge in head["parts"][0]["edges"])
    return round(longest + (0 if head.get("ends_at") == "plate" else 2 * 5), 6)


def said(head: Message) -> list[str]:
    return [problem["message"] for problem in head["problems"]]


class DiskTime:
    """When the server was busy with the files in its folder."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.spans: list[tuple[float, float]] = []
        for name in ("look", "now", "news", "save", "settle"):
            monkeypatch.setattr(Folder, name, self._timed(getattr(Folder, name)))

    def _timed(self, action: Callable[..., Any]) -> Callable[..., Any]:
        def timed(*args: Any, **more: Any) -> Any:
            start = time.perf_counter()
            try:
                return action(*args, **more)
            finally:
                self.spans.append((start, time.perf_counter()))

        return timed

    def between(self, start: float, end: float) -> float:
        """How much of this time it was. The server's lock keeps them apart."""
        parts = (min(end, b) - max(start, a) for a, b in self.spans)
        return sum(part for part in parts if part > 0)


def test_a_slow_rebuild_never_holds_up_saving(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    disk = DiskTime(monkeypatch)

    async def test(browser: Browser) -> None:
        page = await Showing.open(browser)
        head = await page.shapes()
        assert head["problems"] == []
        assert [part["id"] for part in head["parts"]] == ["plate"]

        # Saving goes on while a build is busy, and that build gives way.
        for size in (NEVER_ENDS, 71, NEVER_ENDS, 72, 73):
            start = time.perf_counter()
            took = await page.widen(size)
            on_disk = disk.between(start, start + took)
            assert on_disk > 0  # or it isn't measured any more
            # The disk can be slow by itself. A build would hold it up for `PATIENCE`.
            assert took - on_disk < 1, (
                f"Saving {size} took {took:.2f} s, and {on_disk:.2f} s of that was disk"
            )
            await asyncio.sleep(0.05 if size == NEVER_ENDS else 0)
        assert width_of(await page.shapes()) == 73

    run(tmp_path, test, strange_engine)


def test_a_crash_is_blamed_on_what_was_being_built(tmp_path: Path):
    (tmp_path / "other.ecad.json").write_text(BRACKET, encoding="utf-8")

    async def test(browser: Browser) -> None:
        page = await Showing.open(browser)
        other = await Showing.open(browser, "other.ecad.json")
        await page.shapes()
        await other.shapes()
        await page.widen(CRASHES)
        await asyncio.sleep(0.2)
        await other.widen(75)
        await other.ask_distance()
        head = await page.shapes()
        assert any("crashed the CAD engine" in message for message in said(head))
        # What was waiting is still done: the question, and the other page's build.
        assert (await other.reply())["distance"] == 75
        assert width_of(await other.shapes()) == 75

    run(tmp_path, test, strange_engine)


def test_after_a_crash_everything_is_as_built_from_scratch(tmp_path: Path):
    async def test(browser: Browser) -> None:
        page = await Showing.open(browser)
        await page.shapes()
        for width in (71, CRASHES, 71, 72):  # What was remembered of 71 is gone.
            await page.widen(width)
            await asyncio.sleep(0.2)  # so that it is under way
            if width == CRASHES:
                continue  # An undo while it crashes shows the good version, only that.
            head = await page.shapes()
            data = (tmp_path / NAME).read_bytes()
            message = _Desk(NoPipe())._build(Build(NAME, "", data)).message
            [length] = struct.unpack_from("<I", message)
            scratch = json.loads(message[4 : 4 + length])
            assert head == {**scratch, "revision": page.revision}
            assert width_of(head) == width
            assert await page.distance() == width

    run(tmp_path, test, strange_engine)


def test_a_build_that_never_ends_only_stops_when_others_wait(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # Shorter than in the app, but enough for the builds that do end on a busy computer.
    # Those would be given up too, and each time the CAD libraries load again.
    monkeypatch.setattr("everydaycad.worker.PATIENCE", 3)
    monkeypatch.setattr("everydaycad.worker.MOST_TRIES", 2)
    (tmp_path / "other.ecad.json").write_text(BRACKET, encoding="utf-8")

    async def test(browser: Browser) -> None:
        page = await Showing.open(browser)
        other = await Showing.open(browser, "other.ecad.json")
        await page.shapes()
        await other.shapes()
        await page.widen(STUCK)
        with pytest.raises(TimeoutError):  # Nothing waits, so it may take its time.
            await page.ws.receive(timeout=3.5)
        await other.widen(75)
        assert width_of(await other.shapes()) == 75
        # It gets a second try, until something waits for that too.
        await other.widen(76)
        assert width_of(await other.shapes()) == 76
        assert any("took too long" in message for message in said(await page.shapes()))
        # And then the page can go on.
        await page.widen(77)
        assert width_of(await page.shapes()) == 77

    run(tmp_path, test, strange_engine)


class SlowPipe:
    """Of an engine that needs a while for a build."""

    def send(self, obj: object, /) -> None: ...

    def __init__(self, seconds: float, reply: Built) -> None:
        self._end = time.monotonic() + seconds
        self._reply = reply

    def poll(self, timeout: float, /) -> bool:
        time.sleep(0.01)
        return time.monotonic() > self._end

    def recv(self) -> Any:
        return self._reply


def test_a_slow_build_gets_longer_each_time(monkeypatch: pytest.MonkeyPatch):
    # Too short for this one, as 5 seconds can be on a slow computer.
    monkeypatch.setattr("everydaycad.worker.PATIENCE", 0.1)
    heard: list[object] = []
    slow, other = (Build(name, "", b"{}") for name in (NAME, LID))
    built = Built(NAME, "", b"")

    async def test() -> None:
        worker = Worker(lambda: None, heard.append, lambda _: True)
        worker.give(other)
        assert not await worker._do(slow, SlowPipe(1, built))
        assert heard == []  # It is only put off,
        assert [job for _, job in worker._waiting] == [other, slow]
        for patience in (0.2, 0.4):  # and gets twice as long each time.
            assert heard == []
            start = time.monotonic()
            assert not await worker._do(slow, SlowPipe(1, built))
            assert time.monotonic() - start >= patience - 0.02
        [failed] = heard
        assert isinstance(failed, Built)
        assert b"took too long" in failed.message

    asyncio.run(test())


def test_says_so_if_a_part_up_to_a_step_crashes_the_engine():
    class GonePipe:
        def send(self, obj: object, /) -> None: ...
        def recv(self) -> None: ...
        def poll(self, timeout: float, /) -> bool:
            raise EOFError

    heard: list[object] = []
    at = mt.StepAt(document="d", step="s")
    ask = mt.ShowAfter(kind="show_after", id=5, name=NAME, revision="1", at=at)

    async def test() -> None:
        engine = Worker(lambda: None, heard.append, lambda _: True)
        job = After(1, ask, Build(NAME, "1", b"{}"))
        assert not await engine._do(job, GonePipe())
        [answer] = heard
        assert isinstance(answer, Answer) and isinstance(answer.reply, mt.Previewed)
        assert answer.reply.problem == "Building this crashes the CAD engine."

    asyncio.run(test())


def test_measures_whatever_is_shown(tmp_path: Path):
    names = [f"{letter}.ecad.json" for letter in "abcde"]
    for name in names:
        (tmp_path / name).write_text(BRACKET, encoding="utf-8")

    async def test(browser: Browser) -> None:
        # More files than the worker keeps.
        pages = [await Showing.open(browser, name) for name in names]
        for page in pages:
            await page.shapes()
        width = await pages[0].distance()
        assert width
        # Back to what it was, while the change is being built.
        page = pages[1]
        await page.widen(int(width))
        await page.widen(SLOW)
        await asyncio.sleep(0.1)
        await page.widen(int(width))
        assert await page.distance() == width
        # The part as it was after its first step comes from the same shapes.
        document = page.file["documents"][0]
        first = next(it["id"] for it in document["steps"] if it["kind"] == "extrude")
        at = {"document": document["id"], "step": first}
        ask = {"kind": "show_after", "id": 300, "name": page.name, "at": at}
        await page.ws.send_json({**ask, "revision": page.revision})
        while (head := (await shapes(page.ws))[0]).get("reply_to") != 300:
            pass
        assert (head["ends_at"], head["revision"]) == (first, page.revision)
        assert [part["id"] for part in head["parts"]] == ["plate"]
        # So does the document as it was before that one, without the part.
        before = {**ask, "kind": "show_before", "id": 302, "parts": ["plate"]}
        await page.ws.send_json({**before, "revision": page.revision})
        while (head := (await shapes(page.ws))[0]).get("reply_to") != 302:
            pass
        assert (head["revision"], head["parts"]) == (page.revision, [])
        # For what isn't shown any more, the answer comes too, without a distance.
        page.last_id += 1
        page.revision = "0" * 64
        assert await page.distance() is None
        page.last_id = 301
        await page.ws.send_json({**ask, "id": 301, "revision": page.revision})
        assert await page.reply() == {"kind": "previewed", "reply_to": 301}

    run(tmp_path, test, strange_engine)


def test_shows_a_version_that_is_not_saved(tmp_path: Path):
    async def test(browser: Browser) -> None:
        page = await Showing.open(browser)
        await page.shapes()
        before = (tmp_path / NAME).read_bytes()

        async def preview(id: int, width: int) -> None:
            file = with_width(page.file, width)
            message = {"kind": "preview", "id": id, "name": page.name, "file": file}
            await page.ws.send_json(message)

        async def answer(id: int) -> Message:
            page.last_id = id
            return await page.reply()

        await preview(200, 75)
        head, _ = await shapes(page.ws)
        assert (head["reply_to"], head["revision"]) == (200, "")
        assert width_of(head) == 75
        assert (tmp_path / NAME).read_bytes() == before
        # What is saved can still be measured, and isn't mixed up with it.
        assert await page.distance() != 75

        # Only the newest one counts, and each one gets an answer.
        await preview(201, NEVER_ENDS)
        await asyncio.sleep(0.1)
        await preview(202, 76)
        assert await answer(201) == {"kind": "previewed", "reply_to": 201}
        head, _ = await shapes(page.ws)
        assert (head["reply_to"], width_of(head)) == (202, 76)

        # Saving goes first, and ends it.
        await preview(203, NEVER_ENDS)
        await asyncio.sleep(0.1)
        await page.widen(77)
        head = await page.shapes()
        assert width_of(head) == 77
        assert "reply_to" not in head

        await preview(204, CRASHES)
        reply = await answer(204)
        assert reply["problem"] == "Building this crashes the CAD engine."

    run(tmp_path, test, strange_engine)


@pytest.mark.dormant  # The tests of crashes while building have the engine come back.
def test_shows_a_version_after_one_that_crashed(tmp_path: Path):
    async def test(browser: Browser) -> None:
        page = await Showing.open(browser)
        await page.shapes()
        for id, width in ((200, CRASHES), (201, 78)):
            file = with_width(page.file, width)
            message = {"kind": "preview", "id": id, "name": page.name, "file": file}
            await page.ws.send_json(message)
            if width == CRASHES:
                page.last_id = id
                assert "crashes" in (await page.reply())["problem"]
        head, _ = await shapes(page.ws)
        assert (head["reply_to"], width_of(head)) == (201, 78)

    run(tmp_path, test, strange_engine)


def test_exports_what_the_page_has(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr("everydaycad.worker.EXPORT_PATIENCE", 0.5)

    async def test(browser: Browser) -> None:
        browser.path.write_bytes(TWO_PLATES.read_bytes())
        page = await Showing.open(browser)
        await page.shapes()

        async def send(id: int, file: Message, **more: object) -> None:
            message = {"kind": "export", "id": id, "file": file, **more}
            await page.ws.send_json(message)

        async def answer(id: int) -> Message:
            page.last_id = id
            return await page.reply()

        both = {"parts": ["base", "arm"]}
        await send(200, with_width(page.file, 75), format="step", **both)
        head, data = await shapes(page.ws)
        assert head == {"kind": "exported", "reply_to": 200}
        assert data.startswith(b"ISO-10303-21;")
        assert data.count(b"MANIFOLD_SOLID_BREP") == 2

        await send(201, page.file, format="stl", parts=["arm"], fineness="fine")
        head, data = await shapes(page.ws)
        assert (head["kind"], head["reply_to"]) == ("exported", 201)
        assert len(data) == 84 + 50 * head["triangles"]
        assert [each.name for each in tmp_path.iterdir() if each.is_file()] == [NAME]

        # A part that can't be built is named, with where it goes wrong.
        broken = json.loads(json.dumps(page.file))
        steps = broken["documents"][0]["steps"]
        next(it for it in steps if it["kind"] == "extrude")["areas"] = [
            {"around": ["l999"]}
        ]
        await send(202, broken, format="step", **both)
        reply = await answer(202)
        assert reply["kind"] == "not_exported"
        name = page.file["documents"][0]["parts"][0]["name"]
        assert reply["about"].startswith(f'Nothing was exported, because "{name}"')
        assert reply["problems"]

        # A stuck one doesn't hold up the rest forever.
        await send(203, with_width(page.file, STUCK), format="glb", **both)
        await asyncio.sleep(0.1)
        await send(204, page.file, format="glb", fineness="coarse", **both)
        about = "Exporting this takes too long. Try a coarser fineness."
        assert (await answer(203))["about"] == about
        head, data = await shapes(page.ws)
        assert (head["reply_to"], data[:4]) == (204, b"glTF")
        assert head["triangles"] > 0

        # One outline, with its size.
        top = {"kind": "face", "part": "base", "name": "base/top"}
        await send(207, page.file, format="svg", outline=top)
        head, data = await shapes(page.ws)
        assert (head["reply_to"], len(head["size"])) == (207, 2)
        assert data.startswith(b"<?xml")
        top["name"] = "base/gone"
        await send(208, page.file, format="dxf", outline=top)
        about = (await answer(208))["about"]
        assert about.startswith("Nothing was exported. ")
        assert "base/gone" in about

        await send(205, page.file, format="step", parts=["gone"])
        assert (await answer(205))["kind"] == "not_exported"

        # Last, as the CAD libraries load again after it.
        await send(206, with_width(page.file, CRASHES), format="step", **both)
        reply = await answer(206)
        assert reply["about"] == "Exporting this crashes the CAD engine."

    run(tmp_path, test, strange_engine)


def test_an_export_that_nobody_waits_for_steps_aside(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr("everydaycad.worker.PATIENCE", 0.5)

    async def test(browser: Browser) -> None:
        browser.path.write_bytes(TWO_PLATES.read_bytes())
        page = await Showing.open(browser)
        await page.shapes()
        ask = {"kind": "export", "format": "step", "parts": ["base"]}
        stuck = with_width(page.file, STUCK)
        await page.ws.send_json({**ask, "id": 200, "file": stuck})
        await asyncio.sleep(0.1)
        await page.ws.send_json({"kind": "stop_export", "id": 201})
        await page.ws.send_json({**ask, "id": 202, "file": page.file})
        # Otherwise this would take a minute, and `shapes` doesn't wait that long.
        head, _ = await shapes(page.ws)
        assert head == {"kind": "exported", "reply_to": 202}

    run(tmp_path, test, strange_engine)


def test_another_name_stops_no_export_and_builds_nothing_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr("everydaycad.worker.EXPORT_PATIENCE", 0.3)

    async def test(browser: Browser) -> None:
        page = await Showing.open(browser)
        known = await page.shapes()
        stuck = with_width(page.file, STUCK)
        ask = {"kind": "export", "format": "step", "parts": ["plate"]}
        await page.ws.send_json({**ask, "id": 200, "file": stuck})
        await asyncio.sleep(0.1)
        rename = {"kind": "rename_file", "id": 201, "name": NAME, "to": LID}
        await page.ws.send_json(rename)
        # The engine is busy with the export, so these can't be new ones.
        head, _ = await shapes(page.ws)
        assert head == {**known, "name": LID}
        while (message := await hear(page.ws))["kind"] != "files":
            assert message["kind"] == "file_renamed"
        await hear_nothing(page.ws)

    run(tmp_path, test, strange_engine)


@pytest.mark.dormant
def test_another_name_from_outside_stops_no_preview(tmp_path: Path):
    async def test(browser: Browser) -> None:
        page = await Showing.open(browser)
        await page.shapes()
        # The history is what finds the file again.
        await page.widen(75)
        await page.shapes()
        file = with_width(page.file, SLOW)
        message = {"kind": "preview", "id": 300, "name": page.name, "file": file}
        await page.ws.send_json(message)
        patiently(lambda: browser.path.rename(browser.path.with_name(LID)))
        heads = [(await shapes(page.ws))[0] for _ in range(2)]
        assert {head.get("reply_to") for head in heads} == {None, 300}
        assert {head["name"] for head in heads if "reply_to" not in head} == {LID}

    run(tmp_path, test, strange_engine)


def test_a_preview_never_stops_a_slow_build(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr("everydaycad.worker.PATIENCE", 0.2)

    async def test(browser: Browser) -> None:
        page = await Showing.open(browser)
        known = said(await page.shapes())
        await page.widen(SLOW)
        file = with_width(page.file, 75)
        message = {"kind": "preview", "id": 300, "name": page.name, "file": file}
        await page.ws.send_json(message)
        assert said(await page.shapes()) == known  # and not that it took too long
        head, _ = await shapes(page.ws)
        assert (head["reply_to"], width_of(head)) == (300, 75)

    run(tmp_path, test, strange_engine)


def test_a_build_steps_aside_for_the_step_that_is_being_changed(tmp_path: Path):
    async def test(browser: Browser) -> None:
        page = await Showing.open(browser)
        await page.shapes()
        await page.widen(NEVER_ENDS)
        await asyncio.sleep(0.1)
        # The second takes a while, and the build doesn't stop it in return.
        for id, width in ((300, 75), (301, STOPPABLE)):
            file = with_width(page.file, width)
            message = {"kind": "preview", "id": id, "name": page.name, "file": file}
            await page.ws.send_json({**message, "first": "plate"})
            head, _ = await shapes(page.ws)
            assert (head["reply_to"], width_of(head)) == (id, width)
        # It isn't given up for that, and saving something else still ends it.
        await page.widen(77)
        head = await page.shapes()
        assert (width_of(head), any("took too long" in it for it in said(head))) == (
            77,
            False,
        )

    run(tmp_path, test, strange_engine)


def test_opening_the_same_file_again_does_not_stop_its_build(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
):
    monkeypatch.setattr("everydaycad.worker.PATIENCE", 0.2)

    async def test(browser: Browser) -> None:
        page = await Showing.open(browser)
        await page.shapes()
        await page.widen(STOPPABLE)
        await asyncio.sleep(0.1)
        other = await Showing.open(browser)
        for each in (page, other):
            assert width_of(await each.shapes()) == STOPPABLE
        assert "takes too long" not in caplog.text

    run(tmp_path, test, strange_engine)


@pytest.mark.dormant  # Builds and exports that are stuck are given up in the same way.
def test_a_stuck_preview_never_stops_the_next(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr("everydaycad.worker.PATIENCE", 0.2)

    async def test(browser: Browser) -> None:
        page = await Showing.open(browser)
        await page.shapes()
        message = {"kind": "preview", "name": page.name}
        for id, width in ((301, STUCK), (302, 76)):
            file = with_width(page.file, width)
            await page.ws.send_json({**message, "id": id, "file": file})
            await asyncio.sleep(0.1)
        head, _ = await shapes(page.ws)
        assert (head["reply_to"], width_of(head)) == (302, 76)

    run(tmp_path, test, strange_engine)


# As long as this, a build is only ever given up if something waited for it. A busy
# computer takes seconds for the real work, so 5 of them couldn't tell the two apart.
LONG_PATIENCE = 25


def test_a_preview_steps_aside_for_the_file_of_another_page(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr("everydaycad.worker.PATIENCE", LONG_PATIENCE)
    (tmp_path / "other.ecad.json").write_text(BRACKET, encoding="utf-8")

    async def test(browser: Browser) -> None:
        other = await Showing.open(browser)
        await other.shapes()
        page = await Showing.open(browser, "other.ecad.json")
        await page.shapes()
        file = with_width(other.file, NEVER_ENDS)
        message = {"kind": "preview", "id": 400, "name": other.name, "file": file}
        await other.ws.send_json(message)
        await asyncio.sleep(0.1)
        start = time.perf_counter()
        await page.widen(77)
        assert width_of(await page.shapes()) == 77
        assert time.perf_counter() - start < LONG_PATIENCE - 1
        # It is still there afterwards, until something newer takes over.
        file = with_width(other.file, 78)
        await other.ws.send_json({**message, "id": 401, "file": file})
        other.last_id = 400
        assert await other.reply() == {"kind": "previewed", "reply_to": 400}
        head, _ = await shapes(other.ws)
        assert (head["reply_to"], width_of(head)) == (401, 78)

    run(tmp_path, test, strange_engine)


def test_a_preview_right_after_saving_counts(tmp_path: Path):
    async def test(browser: Browser) -> None:
        page = await Showing.open(browser)
        await page.shapes()
        named = {"name": page.name}
        file = with_width(page.file, 70)
        save = {"kind": "save", "id": 499, "file": file, "base": page.file}
        look = {"kind": "preview", "id": 500, "file": with_width(page.file, 75)}
        await page.ws.send_json({**save, **named})
        await page.ws.send_json({**look, **named})
        # Whichever is built first.
        heads = [(await shapes(page.ws))[0] for _ in range(2)]
        assert {width_of(head): head.get("reply_to") for head in heads} == {
            70: None,
            75: 500,
        }

    run(tmp_path, test, strange_engine)


def test_a_preview_does_not_wait_for_a_save(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """What is changed next would look slow, as a long file takes seconds to save."""

    async def test(browser: Browser) -> None:
        page = await Showing.open(browser)
        await page.shapes()
        is_free = threading.Event()

        def busy_disk(_: int) -> None:
            is_free.wait(5)

        monkeypatch.setattr(os, "fsync", busy_disk)
        file = with_width(page.file, 70)
        save = {"kind": "save", "id": 499, "file": file, "base": page.file}
        look = {"kind": "preview", "id": 500, "file": with_width(page.file, 75)}
        await page.ws.send_json({**save, "name": page.name})
        await page.ws.send_json({**look, "name": page.name})
        head, _ = await shapes(page.ws)
        assert (head["reply_to"], width_of(head)) == (500, 75)
        # The next one is still wanted once the save is done.
        await page.ws.send_json({**look, "name": page.name, "id": 501})
        is_free.set()
        heads = [(await shapes(page.ws))[0] for _ in range(2)]
        assert {head.get("reply_to") for head in heads} == {None, 501}

    run(tmp_path, test, strange_engine)


def test_a_new_file_does_not_wait_for_the_old_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr("everydaycad.worker.PATIENCE", LONG_PATIENCE)
    (tmp_path / "other.ecad.json").write_text(BRACKET, encoding="utf-8")

    async def test(browser: Browser) -> None:
        page = await Showing.open(browser)
        await page.shapes()
        await page.widen(NEVER_ENDS)
        await asyncio.sleep(0.1)
        start = time.perf_counter()
        await page.ws.send_json({"kind": "open", "id": 900, "name": "other.ecad.json"})
        page.last_id = 900
        page.revision, page.name = (await page.reply())["revision"], "other.ecad.json"
        await page.shapes()
        assert time.perf_counter() - start < LONG_PATIENCE - 1

    run(tmp_path, test, strange_engine)


def test_a_stuck_build_ends_when_the_server_is_gone():
    ours, theirs = multiprocessing.get_context("spawn").Pipe()
    process = multiprocessing.get_context("spawn").Process(
        target=work, args=(theirs, strange_engine), daemon=True
    )
    process.start()
    theirs.close()
    assert ours.recv() == Loaded()
    file = with_width(json.loads(BRACKET), STUCK)
    ours.send(Build(NAME, "r", json.dumps(file).encode()))
    assert not ours.poll(1)
    ours.close()  # As when the server is killed.
    process.join(10)
    assert process.exitcode == 0


def test_the_real_command(tmp_path: Path):
    """It moves to a free port, loads the CAD libraries, and stops with its parent."""

    async def go() -> None:
        hung_up = asyncio.Event()

        async def parent(_: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
            await hung_up.wait()
            writer.close()

        listener = await asyncio.start_server(parent, "127.0.0.1", 0)
        taken = str(listener.sockets[0].getsockname()[1])
        server = await asyncio.create_subprocess_exec(
            *(sys.executable, "-m", "everydaycad.server", str(tmp_path)),
            *("--port", taken, "--stop-with", taken),
            stdin=PIPE,  # Left open, as npm run dev may do.
            stdout=PIPE,
        )
        assert server.stdout
        assert (await server.stdout.readline()).startswith(b"Port")
        address = (await server.stdout.readline()).decode().split()[-1]
        async with (
            ClientSession() as session,
            session.ws_connect(f"{address}/ws", headers={"Origin": address}) as ws,
        ):
            assert (await hear(ws))["kind"] == "files"
            assert (await hear(ws))["status"] == "loading"
            assert (await hear(ws, wait=90))["status"] == "ready"
        hung_up.set()
        assert await asyncio.wait_for(server.wait(), 10) == 0
        listener.close()

    asyncio.run(go())


# At 0.2 s, the process for the CAD libraries is only just starting.
@pytest.mark.parametrize("after", [dormant(0), 0.2])
def test_stops_while_the_cad_libraries_load(tmp_path: Path, after: float):
    with socket.create_server(("127.0.0.1", 0)) as listener:
        port = str(listener.getsockname()[1])
        server = subprocess.Popen(
            [
                *(sys.executable, "-m", "everydaycad.server", str(tmp_path)),
                *("--port", "0", "--stop-with", port),
            ],
            stderr=PIPE,
        )
        parent, _ = listener.accept()
        time.sleep(after)
        parent.close()
        _, errors = server.communicate(timeout=20)
    assert (server.returncode, errors) == (0, b"")
