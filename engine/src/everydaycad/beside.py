"""Files that belong to a `.ecad.json` file, in a folder of their own beside it, such as
`pictures`. The file itself only holds their names.

They can come from anyone, and so can the names. So a name only ever means something
right inside that folder, and no link is followed. Nothing here ever deletes one, as an
older version of a file may need it.
"""

import ntpath
import os
import re
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

from everydaycad.disk import patiently, read, write_through
from everydaycad.kept import sha256


@dataclass(frozen=True)
class Beside:
    """One kind of such files."""

    folder: str
    what: str
    """What to call them, such as "Pictures"."""
    endings: tuple[str, ...]
    biggest: int
    """In bytes."""
    refuse: Callable[[str], Exception]
    too_big: Callable[[], Exception]

    def is_plain(self, name: str) -> bool:
        """Whether it can only be something right inside the folder, on any system."""
        return (
            name.lower().endswith(self.endings)
            and not name.startswith(".")
            and name.isprintable()
            and ntpath.basename(name) == name
            and not ntpath.isreserved(name)
        )

    def find(self, beside: Path, name: str) -> Path | None:
        """The one with this name, for the files in this folder. None if it isn't there,
        or if a link would lead somewhere else."""
        folder = beside / self.folder
        path = folder / name
        if not self.is_plain(name) or _is_link(folder) or _is_link(path):
            return None
        return path if path.is_file() else None

    def load(self, path: Path) -> bytes:
        """Read one, but not all of something that is far too big."""
        if path.stat().st_size > self.biggest:
            raise self.too_big()
        return read(path)

    def keep(self, beside: Path, name: str, data: bytes) -> None:
        """Put one in the folder, unless it is there already."""
        folder = beside / self.folder
        if not self.is_plain(name) or _is_link(folder):
            message = f"{self.what} can only be kept in the folder called"
            raise self.refuse(f"{message} {self.folder}.")
        path = folder / name
        if path.exists(follow_symlinks=False):
            if self.find(beside, name) and read(path) == data:
                return
            message = f"There is another file called {name} in the folder called"
            raise self.refuse(f"{message} {self.folder}. Move that first.")
        if folder.exists() and not folder.is_dir():
            message = f"{self.what} go in a folder called {self.folder}, and a file has"
            raise self.refuse(f"{message} that name. Give it another one first.")
        folder.mkdir(exist_ok=True)
        # Nobody should see half of it.
        part = folder / f".{uuid4().hex}.part"
        try:
            write_through(part, data)
            patiently(lambda: os.replace(part, path))
        finally:
            with suppress(OSError):
                part.unlink(missing_ok=True)


def name_with_hash(called: str, data: bytes, ending: str, otherwise: str) -> str:
    """The name to keep something under. The same contents always get the same one, and
    others never do."""
    stem = re.sub(r"\.[^.]*$", "", ntpath.basename(called))
    slug = "-".join(re.findall("[a-z0-9]+", stem.lower()))[:40].strip("-")
    return f"{slug or otherwise}-{sha256(data)[:8]}.{ending}"


def _is_link(path: Path) -> bool:
    return path.is_symlink() or path.is_junction()
