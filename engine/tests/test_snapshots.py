"""Saving the picture of a snapshot in any folder."""

import io
import os
import sys
from pathlib import Path
from unittest.mock import patch

import pytest
from aiohttp import FormData
from PIL import Image
from test_folders import Computer, run
from test_server import NAME, Message

from everydaycad import snapshots


def picture(kind: str = "PNG") -> bytes:
    made = io.BytesIO()
    Image.new("RGB", (4, 3), "red").save(made, kind)
    return made.getvalue()


async def save(
    computer: Computer, folder: Path | str, name: str, data: bytes
) -> Message:
    form = FormData()
    form.add_field("path", str(folder))
    form.add_field("name", name)
    form.add_field("picture", data, filename="blob")
    headers = {"Origin": computer.address}
    at = f"{computer.address}/folders/picture"
    async with computer.session.post(at, data=form, headers=headers) as reply:
        assert reply.status == 200
        return await reply.json()


def test_saves_each_kind_and_lists_only_pictures(tmp_path: Path):
    async def test(computer: Computer) -> None:
        other = computer.other
        (other / "secret.txt").write_text("nobody's business")
        kinds = {"lamp-1.png": "PNG", "räder 二.JPG": "JPEG", "lamp-2.webp": "WEBP"}
        for name, kind in kinds.items():
            data = picture(kind)
            reply = await save(computer, other, name, data)
            assert reply == {"kind": "saved", "path": str(other)}
            assert (other / name).read_bytes() == data
        listed = await computer.post("/folders/list?for=pictures", str(other))
        assert listed["files"] == ["lamp-1.png", "lamp-2.webp", "räder 二.JPG"]
        assert (await computer.list(other))["files"] == [NAME]
        assert not list(other.glob("*.part")) + list(other.glob(".*.part"))

    run(tmp_path, test)


def test_never_writes_over_anything(tmp_path: Path):
    async def test(computer: Computer) -> None:
        other = computer.other
        (other / "taken.png").write_bytes(b"mine")
        (other / "folder.png").mkdir()
        for name in ("taken.png", "folder.png"):
            reply = await save(computer, other, name, picture())
            assert (reply["kind"], reply["isTaken"]) == ("refused", True)
            assert reply["problem"] == f"There's already a file called {name}."
        assert (other / "taken.png").read_bytes() == b"mine"
        if sys.platform != "win32":  # A link that leads nowhere, or into a file.
            (other / "link.png").symlink_to(tmp_path / "elsewhere.png")
            reply = await save(computer, other, "link.png", picture())
            assert reply["isTaken"]
            assert not (tmp_path / "elsewhere.png").exists()
        assert not [each for each in other.iterdir() if each.suffix == ".part"]

    run(tmp_path, test)


def test_takes_only_pictures_with_a_name_that_says_so(tmp_path: Path):
    async def test(computer: Computer) -> None:
        other = computer.other
        before = sorted(tmp_path.rglob("*"))
        png = picture()
        for name, data in (
            ("run.bat", png),
            ("lamp.png.exe", png),
            ("lamp", png),
            ("", png),
            (".png", png),
            (".hidden.png", png),
            ("../up.png", png),
            ("..\\up.png", png),
            ("sub/lamp.png", png),
            (str(tmp_path / "whole.png"), png),
            ("lamp.txt:lamp.png", png),
            ("con.png", png),
            ("new\nline.png", png),
            ("lamp.jpg", png),  # The ending of another kind.
            ("lamp.png", picture("JPEG")),
            ("lamp.png", picture("GIF")),
            ("lamp.png", b"<html><script>"),
            ("lamp.png", b""),
            ("lamp.png", png[:18]),
        ):
            reply = await save(computer, other, name, data)
            assert (reply["kind"], reply["isTaken"]) == ("refused", False), name
        for folder in ("sub", "", str(other / "gone"), str(other / NAME), "\\\\.\\C:"):
            reply = await save(computer, folder, "lamp.png", png)
            assert reply["kind"] == "refused", folder
        assert sorted(tmp_path.rglob("*")) == before

        # What isn't such a form at all.
        at, headers = (
            f"{computer.address}/folders/picture",
            {"Origin": computer.address},
        )
        for data in (str(other), {"path": str(other), "name": "a.png", "picture": "a"}):
            async with computer.session.post(at, data=data, headers=headers) as reply:
                assert reply.status == 400
        with patch.object(snapshots, "BIGGEST", 1000):
            reply = await save(computer, other, "lamp.png", png + bytes(1000))
            assert reply["problem"] == "The picture is too big."
        assert sorted(tmp_path.rglob("*")) == before

    run(tmp_path, test)


def test_one_bigger_than_the_pictures_of_sketches(tmp_path: Path):
    async def test(computer: Computer) -> None:
        big = picture() + bytes(21 * 1024 * 1024)
        assert (await save(computer, computer.other, "big.png", big))["kind"] == "saved"
        assert (computer.other / "big.png").stat().st_size == len(big)

    run(tmp_path, test)


@pytest.mark.skipif(sys.platform == "win32", reason="Windows ignores these modes.")
def test_says_why_it_can_not_be_written(tmp_path: Path):
    async def test(computer: Computer) -> None:
        computer.other.chmod(0o500)
        if os.access(computer.other, os.W_OK):
            pytest.skip("Nothing is read-only for this user.")
        try:
            reply = await save(computer, computer.other, "lamp.png", picture())
            assert "can't be saved in" in reply["problem"]
        finally:
            computer.other.chmod(0o700)

    run(tmp_path, test)
