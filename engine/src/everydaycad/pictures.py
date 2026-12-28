"""The pictures that sketches are traced from. They are in a folder called `pictures`
beside the `.ecad.json` files, and a file only holds their names.

Nothing here ever deletes one, as an older version of a file may need it.
"""

import ntpath
import os
import re
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from uuid import uuid4

from everydaycad.disk import patiently, read, write_through
from everydaycad.format_types import EcadFile, Picture, Sketch
from everydaycad.kept import sha256

FOLDER = "pictures"
BIGGEST = 20 * 1024 * 1024  # bytes
MOST_PIXELS = 100_000_000  # A browser needs 4 bytes for each.
ENDINGS = (".png", ".jpg", ".jpeg", ".webp")
KINDS = "PNG, JPEG or WebP"

type Kind = Literal["png", "jpg", "webp"]


class NotAPicture(ValueError):
    """It can't be used. The message says why."""


@dataclass(frozen=True)
class Seen:
    """What a picture is, from its first bytes and not from its name."""

    kind: Kind
    width: int
    """In pixels, as it is shown: a photo can say that it lies on its side."""
    height: int

    @property
    def media_type(self) -> str:
        return "image/jpeg" if self.kind == "jpg" else f"image/{self.kind}"


@dataclass(frozen=True)
class Kept:
    name: str
    seen: Seen


# Finding them


def is_plain(name: str) -> bool:
    """Whether it can only be something right inside the folder, on any system."""
    return (
        name.lower().endswith(ENDINGS)
        and not name.startswith(".")
        and name.isprintable()
        and ntpath.basename(name) == name
        and not ntpath.isreserved(name)
    )


def find(beside: Path, name: str) -> Path | None:
    """The picture with this name, for the files in this folder. None if it isn't there,
    or if a link would lead somewhere else."""
    folder = beside / FOLDER
    path = folder / name
    if not is_plain(name) or _is_link(folder) or _is_link(path):
        return None
    return path if path.is_file() else None


def _is_link(path: Path) -> bool:
    return path.is_symlink() or path.is_junction()


def load(path: Path) -> bytes:
    """Read a picture, but not all of something that is far too big."""
    if path.stat().st_size > BIGGEST:
        raise too_big()
    return read(path)


def used_in(file: EcadFile) -> list[Picture]:
    return [
        step.picture
        for document in file.documents
        for step in document.steps
        if isinstance(step, Sketch) and step.picture
    ]


# Keeping them


def name_for(called: str, data: bytes) -> tuple[str, Seen]:
    """The name to keep a picture under, and what it is. The same picture always gets
    the same one, and another one never does."""
    seen = look(data)
    stem = re.sub(r"\.[^.]*$", "", ntpath.basename(called))
    slug = "-".join(re.findall("[a-z0-9]+", stem.lower()))[:40].strip("-")
    return f"{slug or 'picture'}-{sha256(data)[:8]}.{seen.kind}", seen


def keep(beside: Path, name: str, data: bytes) -> None:
    """Put a picture in the folder, unless it is there already."""
    folder = beside / FOLDER
    if not is_plain(name) or _is_link(folder):
        raise NotAPicture("Pictures can only be kept in the folder called pictures.")
    path = folder / name
    if path.exists(follow_symlinks=False):
        if find(beside, name) and read(path) == data:
            return
        message = f"There is another file called {name} in the folder called pictures."
        raise NotAPicture(f"{message} Move that first.")
    if folder.exists() and not folder.is_dir():
        message = "Pictures go in a folder called pictures, and a file has that name."
        raise NotAPicture(f"{message} Give it another one first.")
    folder.mkdir(exist_ok=True)
    # Nobody should see half of it.
    part = folder / f".{uuid4().hex}.part"
    try:
        write_through(part, data)
        patiently(lambda: os.replace(part, path))
    finally:
        with suppress(OSError):
            part.unlink(missing_ok=True)


# What they are


def look(data: bytes) -> Seen:
    """What kind of picture this is, and how big. Raises `NotAPicture` if it can't be
    used."""
    if len(data) > BIGGEST:
        raise too_big()
    try:
        seen = _png(data) or _webp(data) or _jpeg(data)
    except IndexError:
        seen = None
    if seen is None or not seen.width or not seen.height:
        raise NotAPicture(f"That isn't a picture that works here. Use {KINDS}.")
    if seen.width * seen.height > MOST_PIXELS:
        size = f"{seen.width} x {seen.height}"
        most = MOST_PIXELS // 1_000_000
        message = f"That picture is {size} pixels, and {most} million is the most."
        raise NotAPicture(f"{message} Make it smaller first.")
    return seen


def too_big() -> NotAPicture:
    most = BIGGEST // 1024 // 1024
    return NotAPicture(
        f"That is bigger than {most} MB. Make the picture smaller first."
    )


def _number(data: bytes, at: int, size: int, order: Literal["big", "little"]) -> int:
    part = data[at : at + size]
    if len(part) < size:
        raise IndexError
    return int.from_bytes(part, order)


def _png(data: bytes) -> Seen | None:
    if not data.startswith(b"\x89PNG\r\n\x1a\n") or data[12:16] != b"IHDR":
        return None
    return Seen("png", _number(data, 16, 4, "big"), _number(data, 20, 4, "big"))


def _webp(data: bytes) -> Seen | None:
    if data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        return None
    match data[12:16]:
        case b"VP8 ":
            sizes = (_number(data, at, 2, "little") & 0x3FFF for at in (26, 28))
        case b"VP8L":
            both = _number(data, 21, 4, "little")
            sizes = ((both >> by & 0x3FFF) + 1 for by in (0, 14))
        case b"VP8X":
            sizes = (_number(data, at, 3, "little") + 1 for at in (24, 27))
        case _:
            return None
    return Seen("webp", *sizes)


SIZE_MARKERS = {*range(0xC0, 0xD0)} - {0xC4, 0xC8, 0xCC}


def _jpeg(data: bytes) -> Seen | None:
    if not data.startswith(b"\xff\xd8\xff"):
        return None
    at, is_on_its_side = 2, False
    while True:
        while _number(data, at, 1, "big") == 0xFF:
            at += 1
        marker, length = data[at], _number(data, at + 1, 2, "big")
        inside = at + 3
        if marker == 0xE1 and data[inside : inside + 6] == b"Exif\0\0":
            is_on_its_side = _is_on_its_side(data[inside + 6 : at + 1 + length])
        elif marker in SIZE_MARKERS:
            height, width = (_number(data, inside + by, 2, "big") for by in (1, 3))
            sizes = (height, width) if is_on_its_side else (width, height)
            return Seen("jpg", *sizes)
        elif marker == 0xDA:  # The picture itself, so its size is missing.
            return None
        at += 1 + length
        if data[at : at + 1] != b"\xff":
            return None


def _is_on_its_side(exif: bytes) -> bool:
    """Whether a photo was taken with the camera turned. Browsers turn it back."""
    order: Literal["big", "little"] = "little" if exif[:2] == b"II" else "big"
    try:
        start = _number(exif, 4, 4, order)
        for n in range(_number(exif, start, 2, order)):
            field = start + 2 + 12 * n
            if _number(exif, field, 2, order) == 0x112:
                return 5 <= _number(exif, field + 8, 2, order) <= 8
    except IndexError:
        pass
    return False
