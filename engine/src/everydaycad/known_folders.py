"""The folders that someone chose to work in, by the id that the page knows them by.

A page can only ask for one of these. So neither a website nor a file that is opened
can lead the server to another folder. They are kept on the disk as well, so that a page
finds its folder again after the server was started again.
"""

import json
import os
from contextlib import suppress
from pathlib import Path
from uuid import uuid4

from everydaycad.kept import sha256

MOST = 200


def id_of(folder: Path) -> str:
    """Tells one folder from another. Expects the full path, with links followed."""
    return sha256(os.fsencode(os.path.normcase(folder)))[:16]


class KnownFolders:
    def __init__(self, keep_in: Path | None = None) -> None:
        """Without `keep_in`, they are forgotten when the server stops."""
        self._file = keep_in / "folders.json" if keep_in else None
        # This server's own. Those stay, whatever happens to the file.
        self._mine: dict[str, Path] = {}

    def find(self, id: str) -> Path | None:
        return self._mine.get(id) or self._read().get(id)

    def all(self) -> list[Path]:
        """The last one that was opened is the first."""
        return list((self._read() or self._mine).values())

    def add(self, folder: Path) -> None:
        """Only call this for a folder that the person at the app chose."""
        id = id_of(folder)
        self._mine = {id: folder} | {k: v for k, v in self._mine.items() if k != id}
        others = self._read()
        if not self._file or next(iter(others), None) == id:
            return
        others.pop(id, None)
        paths = [str(each) for each in (folder, *others.values())][:MOST]
        part = self._file.with_name(f"{self._file.name}.{uuid4().hex}")
        with suppress(OSError):  # Then a page only finds it until the server stops.
            self._file.parent.mkdir(parents=True, exist_ok=True)
            try:
                part.write_text(json.dumps({"folders": paths}, indent=1), "utf-8")
                part.replace(self._file)
            finally:
                part.unlink(missing_ok=True)

    def _read(self) -> dict[str, Path]:
        """Newest first. Whatever is there can be damaged."""
        if not self._file:
            return {}
        try:
            paths = json.loads(self._file.read_bytes())["folders"]
            found = [Path(each) for each in paths if isinstance(each, str)]
        except (OSError, ValueError, KeyError, TypeError):
            return {}
        return {id_of(each): each for each in found if each.is_absolute()}
