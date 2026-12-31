"""Drafts: files that are only in the server's memory until someone saves them."""

import json
from pathlib import Path

import pytest
from test_folders import Computer, run
from test_server import (
    BRACKET,
    NAME,
    Browser,
    Message,
    Showing,
    as_opened,
    ask,
    hear,
    hear_nothing,
    shapes,
    strange_engine,
    with_width,
)
from test_server import run as run_with_engine

import everydaycad as ecad
from everydaycad.format import to_text

ANY = "draft:"
WORK = as_opened(BRACKET)


def on_disk(home: Path) -> set[str]:
    """All files, without the list of folders that the server keeps."""
    return {
        path.relative_to(home).as_posix()
        for path in home.rglob("*")
        if path.is_file() and "kept" not in path.parts
    }


def value(file: Message, at: int = 0) -> object:
    return file["variables"][at]["value"]


def test_two_pages_share_one_draft_and_nothing_is_on_the_disk(tmp_path: Path):
    async def test(computer: Computer) -> None:
        before = on_disk(tmp_path)
        here, _ = await computer.connect()
        folder = (await computer.pick(computer.other))["folder"]["id"]
        there, _ = await computer.connect(folder)
        await here.send_json({"kind": "open", "id": 1, "name": ANY})
        renamed = await hear(here)
        opened = await hear(here)
        name, empty = opened["name"], opened["file"]
        assert (renamed["kind"], renamed["to"]) == ("renamed", name)
        assert [each["name"] for each in empty["documents"]] == ["Document 1"]
        # From another folder too, as there is only one.
        assert (await ask(there, kind="open", name=ANY))["name"] == name

        saved = await ask(here, kind="save", name=name, file=WORK, base=empty)
        assert saved["kind"] == "saved"
        news = await hear(there)
        assert (news["kind"], news["file"]) == ("changed", WORK)
        assert news["news"]["by"] == [{"kind": "you"}]

        # Both change something before they hear of each other.
        mine, theirs = with_width(WORK, 70), json.loads(BRACKET)
        theirs["variables"].append({"name": "extra", "value": 5})
        await ask(here, kind="save", name=name, file=mine, base=WORK)
        both = await ask(there, kind="save", name=name, file=theirs, base=WORK)
        assert value(both["file"]) == 70
        assert value(both["file"], -1) == 5
        assert (await hear(here))["file"] == both["file"]

        # Reloading the page is a new connection.
        again, _ = await computer.connect()
        assert (await ask(again, kind="open", name=ANY))["file"] == both["file"]
        assert (await ask(again, kind="open", name=name))["file"] == both["file"]
        await hear_nothing(again)
        assert on_disk(tmp_path) == before

    run(tmp_path, test)


def test_a_clash_leaves_what_the_other_page_did_and_gives_back_yours(tmp_path: Path):
    async def test(computer: Computer) -> None:
        ws, _ = await computer.connect()
        opened = await ask(ws, kind="open", name=ANY)
        about = {"kind": "save", "name": opened["name"]}
        await ask(ws, **about, file=WORK, base=opened["file"])
        await ask(ws, **about, file=with_width(WORK, 70), base=WORK)
        reply = await ask(ws, **about, file=with_width(WORK, 80), base=WORK)
        assert value(reply["file"]) == 70
        assert value(reply["clash"]["file"]) == 80
        # Then someone picks theirs, as the page does that.
        await ask(
            ws,
            **about,
            file=reply["clash"]["file"],
            base=reply["file"],
            seen=reply["revision"],
            aside=True,
        )
        assert value((await ask(ws, kind="open", name=ANY))["file"]) == 80

    run(tmp_path, test)


def test_the_same_save_twice_does_not_bring_back_what_was_undone(tmp_path: Path):
    async def test(computer: Computer) -> None:
        ws, _ = await computer.connect()
        opened = await ask(ws, kind="open", name=ANY)
        about = {"kind": "save", "name": opened["name"]}
        first = {**about, "file": WORK, "base": opened["file"], "save_id": "one"}
        await ask(ws, **first)
        await ask(ws, **about, file=opened["file"], base=WORK, save_id="two")
        assert (await ask(ws, **first))["file"] == opened["file"]

    run(tmp_path, test)


def test_saving_makes_a_file_and_every_page_follows(tmp_path: Path):
    async def test(computer: Computer) -> None:
        here, _ = await computer.connect()
        there, _ = await computer.connect()
        opened = await ask(here, kind="open", name=ANY)
        name = opened["name"]
        await ask(there, kind="open", name=ANY)
        about = {"kind": "save", "name": name}
        await ask(here, **about, file=WORK, base=opened["file"])
        await hear(there)
        to = "lid.ecad.json"
        saving = {"kind": "save_draft", "name": name, "path": str(computer.other)}
        reply = await ask(here, **saving, to=to)
        assert (reply["kind"], reply["to"]) == ("draft_saved", to)
        assert reply["path"] == str(computer.other)
        assert json.loads((computer.other / to).read_text("utf-8")) == json.loads(
            BRACKET
        )
        news = await hear(there)
        assert (news["kind"], news["to"]) == ("draft_saved", to)

        # What another page had on its way belongs in the file. So does coming back.
        late = await computer.connect()
        for ws in (there, late[0]):
            await ws.send_json({**about, "id": 1, "file": WORK, "base": WORK})
            assert (await hear(ws))["kind"] == "draft_saved"

        ws, _ = await computer.connect(reply["folder"])
        assert (await ask(ws, kind="open", name=to))["file"] == WORK
        versions = await ask(ws, kind="list_versions", name=to, count=9)
        assert [each["by"] for each in versions["versions"]] == [[{"kind": "you"}]]
        # The next draft starts empty.
        new = await ask(here, kind="open", name=ANY)
        assert new["name"] != name
        assert new["file"] == opened["file"]

    run(tmp_path, test)


def test_a_draft_that_can_not_be_saved_stays(tmp_path: Path):
    async def test(computer: Computer) -> None:
        ws, _ = await computer.connect()
        opened = await ask(ws, kind="open", name=ANY)
        name = opened["name"]
        work = with_width(WORK, 70)
        await ask(ws, kind="save", name=name, file=work, base=opened["file"])
        await ask(ws, kind="open", name=NAME)
        same = await ask(ws, kind="open", name=name)
        # Even the same contents are another file.
        (computer.other / "same.ecad.json").write_text(json.dumps(work), "utf-8")
        # One from a later release. This one can't read it, and leaves it alone.
        newer = {**work, "needs": "99.1", "waves": 3}
        (computer.other / "newer.ecad.json").write_text(json.dumps(newer), "utf-8")
        # One that is gone, with its history.
        gone = computer.first / "gone.ecad.json"
        gone.write_text(BRACKET, "utf-8")
        old = await ask(ws, kind="open", name=gone.name)
        await ask(
            ws, kind="save", name=gone.name, file=work, base=old["file"], save_id="x"
        )
        gone.unlink()
        before = on_disk(tmp_path)
        for path, to, why in [
            (computer.other, NAME, "already a file"),
            (computer.other, "same.ecad.json", "already a file"),
            (computer.other, "newer.ecad.json", "already a file"),
            (computer.first, gone.name, "history"),
            (computer.other, "../up.ecad.json", "can't be used"),
            (computer.other, "draft:x", "can't be used"),
            (tmp_path / "nowhere", "a.ecad.json", "can't be found"),
            (Path("first"), "a.ecad.json", "whole path"),
        ]:
            asking = {"kind": "save_draft", "name": name, "path": str(path), "to": to}
            reply = await ask(ws, **asking)
            assert reply["kind"] == "failed", to
            assert why in reply["problems"][0]["message"]
            now = await ask(ws, kind="open", name=name)
            assert now["file"] == same["file"] == work
        assert on_disk(tmp_path) == before

    run(tmp_path, test)


def test_a_page_brings_its_draft_back_after_the_server_stopped(tmp_path: Path):
    kept: Message = {}

    async def draw(computer: Computer) -> None:
        ws, _ = await computer.connect()
        opened = await ask(ws, kind="open", name=ANY)
        kept.update(name=opened["name"], empty=opened["file"])
        await ask(ws, kind="save", name=kept["name"], file=WORK, base=opened["file"])

    async def go_on(computer: Computer) -> None:
        # Someone opened the app anew before, and drew something else.
        new, _ = await computer.connect()
        other = await ask(new, kind="open", name=ANY)
        assert other["file"] == kept["empty"]
        drawn = with_width(WORK, 90)
        await ask(new, kind="save", name=other["name"], file=drawn, base=other["file"])

        old, _ = await computer.connect()
        name = kept["name"]
        assert (await ask(old, kind="open", name=name))["reason"] == "missing"
        mine = {"kind": "save", "name": name, "file": with_width(WORK, 80)}
        assert (await ask(old, **mine, base=WORK))["reason"] == "missing"
        assert (await ask(old, **mine, base=WORK, make=True))["kind"] == "saved"
        # Neither took the place of the other.
        for each, wide in ((name, 80), (other["name"], 90)):
            assert value((await ask(old, kind="open", name=each))["file"]) == wide
        # And once one is saved, the other is what the app opens in.
        where = {"path": str(computer.first), "to": "a.ecad.json"}
        await ask(old, kind="save_draft", name=name, **where)
        assert (await ask(old, kind="open", name=ANY))["name"] == other["name"]

    run(tmp_path, draw, go_on)


@pytest.mark.dormant  # The engine starts slowly, and the page has one awake.
def test_a_sweep_in_a_draft(tmp_path: Path):
    """Its preview, then the draft as a file, and then without it again."""
    model = ecad.new("Test")
    wire = model.add_sketch("Wire")
    wire.rectangle(2, 2)
    route = model.add_sketch("Route", on="XZ")
    route.path([(0, 0), (0, 20), (30, 20)])
    without = as_opened(to_text(model.file))
    model.add_part("Pipe").sweep(wire, route, name="Pipe")
    saved = to_text(model.file)
    with_it = as_opened(saved)

    async def test(browser: Browser) -> None:
        page = await Showing.open(browser, ANY)

        async def say(**message: object) -> Message:
            page.last_id += 1
            await page.ws.send_json({"id": page.last_id, "name": page.name, **message})
            return await page.reply()

        async def save(file: Message) -> list[float]:
            reply = await say(kind="save", file=file, base=page.file)
            page.file, page.revision = file, reply["revision"]
            head = await page.shapes()
            assert head["problems"] == []
            return [part["volume"] for part in head["parts"]]

        assert await save(without) == []
        before = on_disk(tmp_path)
        page.last_id += 1
        look = {"kind": "preview", "id": page.last_id, "name": page.name}
        await page.ws.send_json({**look, "file": with_it})
        while (head := (await shapes(page.ws))[0]).get("reply_to") != page.last_id:
            pass
        [part] = head["parts"]
        assert part["volume"] > 100
        assert await save(with_it) == [part["volume"]]
        assert on_disk(tmp_path) == before

        to = "pipe.ecad.json"
        reply = await say(kind="save_draft", path=str(tmp_path), to=to)
        assert reply["kind"] == "draft_saved"
        assert (tmp_path / to).read_text("utf-8") == saved
        page.name = to
        assert (await say(kind="open"))["file"] == with_it
        assert await save(without) == []

    run_with_engine(tmp_path, test, strange_engine)
