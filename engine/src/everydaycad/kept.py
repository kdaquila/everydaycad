"""Keeps earlier versions of files, and which version each was made from.

The app saves over the file it has open, so by the time someone asks what changed, the
version a copy came from is gone. `Model.save` keeps it in a hidden folder called
`.everydaycad` beside the file it is a version of, and never in another file's folder.
Beside the contents is a small note for each version, with the versions it was made
from. After combining there are two, and `based_on` in the file only has room for one.

Deleting the folder is safe: the files still open, but can't be compared with what they
once were.
"""

import ctypes
import hashlib
import os
import re
import sys
import time
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

from pydantic import BaseModel, ValidationError

from everydaycad import format

SUFFIX = ".ecad.json"
FOLDER = ".everydaycad"
NOTE = ".version.json"


@dataclass(frozen=True)
class Seen:
    """What a file held at some moment."""

    path: Path
    data: bytes
    time: int
    """In nanoseconds, by the clock. Files' own times change when they are copied."""


class Source(BaseModel, frozen=True):
    """Names a version. Without an id, by the contents alone."""

    file: str
    sha256: str
    id: str = ""


class Version(Source, frozen=True):
    """A file at one moment. The same contents can come back later as a new version."""

    time: int
    made_from: tuple[Source, ...] | None = None
    """None if something else than Python wrote it. Then it follows the version that
    the file had before."""


def look(path: Path) -> Seen:
    data = format.patiently(path.read_bytes)
    return Seen(path.absolute(), data, time.time_ns())


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def keep(seen: Seen, made_from: Iterable[Source] | None = None) -> Source:
    """Keep a version beside its file. `made_from` is for one that Python wrote."""
    home = seen.path.parent / FOLDER
    if not home.exists():
        home.mkdir(exist_ok=True)
        (home / ".gitignore").write_text("*\n")
        if sys.platform == "win32":  # elsewhere, the dot is enough
            hidden = 2
            ctypes.windll.kernel32.SetFileAttributesW(str(home), hidden)
    version = Version(
        id=uuid4().hex[:16],
        file=seen.path.name,
        sha256=sha256(seen.data),
        time=seen.time,
        made_from=None if made_from is None else tuple(made_from),
    )
    contents = home / _contents_name(version)
    if not _holds(contents, version.sha256):
        _write(contents, seen.data)
    if made_from is None:
        before = [v for v in _notes(home, seen.path.name) if v.time <= seen.time]
        if before and before[-1].sha256 == version.sha256:
            return before[-1]
    note = home / f"{_stem(version.file)}.{version.id}{NOTE}"
    _write(note, version.model_dump_json(exclude_none=True).encode())
    return version


class History:
    """The kept versions of the files in some folders."""

    def __init__(self, *folders: Path) -> None:
        self._folders = list(dict.fromkeys(folder.absolute() for folder in folders))
        self._homes: dict[str, Path] = {}
        self._versions: dict[str, Version] = {}
        self._contents: dict[str, bytes] = {}
        for folder in self._folders:
            for version in _notes(folder / FOLDER):
                self._add(version, folder)

    def _add(self, version: Version, folder: Path) -> Version:
        self._versions[version.id] = version
        self._homes[version.id] = folder
        return version

    def path(self, version: Version) -> Path:
        """The file that this is a version of."""
        return self._homes[version.id] / version.file

    def of(self, path: Path) -> list[Version]:
        """The kept versions of one file, oldest first."""
        path = path.absolute()
        found = [
            version
            for version in self._versions.values()
            if self._homes[version.id] == path.parent and _same(version.file, path.name)
        ]
        return sorted(found, key=lambda version: version.time)

    def now(self, seen: Seen) -> Version:
        """What a file holds now, as a version."""
        found = sha256(seen.data)
        self._contents[found] = seen.data
        kept = self.of(seen.path)
        if kept and kept[-1].sha256 == found:
            return kept[-1]
        # Under another name, the same contents are the same version.
        same = [v for v in self._versions.values() if v.sha256 == found]
        if same and not kept:
            return max(same, key=lambda version: version.time)
        # An unkept version goes by its contents, unless they have been there before.
        id = f"now {seen.path}" if kept else found
        version = Version(id=id, file=seen.path.name, sha256=found, time=time.time_ns())
        return self._add(version, seen.path.parent)

    def contents(self, version: Version) -> bytes | None:
        """None if they are gone or damaged."""
        if version.sha256 not in self._contents:
            name = f"*.{version.sha256[:16]}{SUFFIX}"
            for folder in self._folders:
                for path in (folder / version.file, *(folder / FOLDER).glob(name)):
                    if _holds(path, version.sha256):
                        self._contents[version.sha256] = path.read_bytes()
        return self._contents.get(version.sha256)

    def sources(self, version: Version) -> list[Source]:
        """What a version was made from. For a combined one, ours comes first."""
        found = list(version.made_from or ())
        if version.made_from is None:
            before = [v for v in self.of(self.path(version)) if v.time < version.time]
            found += before[-1:]
        if not version.made_from and (data := self.contents(version)):
            based_on = format.parse(data)[0].based_on
            if based_on:
                found.append(Source(file=based_on.file, sha256=based_on.sha256))
        return found

    def find(self, source: Source) -> Version | None:
        if source.id in self._versions:
            return self._versions[source.id]
        if source.id:
            return None
        same = [v for v in self._versions.values() if v.sha256 == source.sha256]
        if same:
            return max(same, key=lambda v: (_same(v.file, source.file), v.time))
        for folder in self._folders:
            if _holds(folder / source.file, source.sha256):
                version = Version(
                    id=source.sha256, file=source.file, sha256=source.sha256, time=0
                )
                return self._add(version, folder)
        return None

    def before(self, version: Version) -> tuple[dict[str, Version], set[Source]]:
        """This version and all it came from, by id, and those that aren't kept."""
        found = {version.id: version}
        lost: set[Source] = set()
        waiting = [version]
        while waiting:
            for source in self.sources(waiting.pop()):
                older = self.find(source)
                if older is None:
                    lost.add(source)
                elif older.id not in found:
                    found[older.id] = older
                    waiting.append(older)
        return found, lost


def _notes(home: Path, name: str = "") -> list[Version]:
    """The versions in a folder, or of one file in it, oldest first."""
    found: list[Version] = []
    for path in home.glob(f"*{NOTE}"):
        if name and not _same(path.name[: -len(NOTE) - 17], _stem(name)):
            continue
        try:
            found.append(Version.model_validate_json(format.patiently(path.read_bytes)))
        except (ValidationError, FileNotFoundError):
            continue  # damaged, or just deleted
    return sorted(found, key=lambda version: version.time)


def _same(a: str, b: str) -> bool:
    return os.path.normcase(a) == os.path.normcase(b)


def _stem(name: str) -> str:
    return re.sub(rf"{re.escape(SUFFIX)}$", "", name)


def _contents_name(version: Version) -> str:
    return f"{_stem(version.file)}.{version.sha256[:16]}{SUFFIX}"


def _holds(path: Path, wanted: str) -> bool:
    try:
        return sha256(format.patiently(path.read_bytes)) == wanted
    except (FileNotFoundError, NotADirectoryError):
        return False


def _write(target: Path, data: bytes) -> None:
    partial = target.with_name(f"{uuid4().hex}.partial")
    try:
        partial.write_bytes(data)
        format.patiently(lambda: os.replace(partial, target))
    finally:
        partial.unlink(missing_ok=True)
