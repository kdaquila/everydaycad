"""The history of files: every version, who made it, and what it was made from.

It is in a hidden folder called `.everydaycad` beside the files, and never in another
file's folder. Each version has its contents, named by their hash, and a small note.
docs/shared-file.md says how it is used. `saving.py` writes it.

Deleting the folder is safe: the files still open, but nothing older can come back.
"""

import ctypes
import hashlib
import os
import re
import sys
import time
from collections.abc import Iterable, Iterator
from contextlib import AbstractContextManager, suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, override
from uuid import uuid4

from pydantic import BaseModel, ValidationError

from everydaycad import disk, format

SUFFIX = ".ecad.json"
FOLDER = ".everydaycad"
NOTE = ".version.json"
UNDER_WAY = ".saving.json"
RENAMING = ".renaming.json"
DAY = 24 * 60 * 60 * 10**9  # nanoseconds


@dataclass(frozen=True)
class Seen:
    """What a file held at some moment."""

    path: Path
    data: bytes
    time: int
    """In nanoseconds, by the clock. Files' own times change when they are copied."""


class Author(BaseModel, frozen=True):
    """Who made a version. The kind can't be chosen by a script, but its name can."""

    kind: Literal["you", "script", "other"]
    name: str = ""

    @override
    def __str__(self) -> str:
        words = {"you": "you", "script": "a script", "other": "another program"}
        if self.kind == "script" and self.name.lower() in words.values():
            return f'a script called "{self.name}"'
        return self.name or words[self.kind]


OUTSIDE = Author(kind="other")


class Source(BaseModel, frozen=True):
    """Names a version. Without an id, by the contents alone."""

    file: str
    sha256: str
    id: str = ""


class Sides(BaseModel, frozen=True):
    """The contents that were combined, by their hash."""

    base: str
    ours: str
    theirs: str


class Version(Source, frozen=True):
    """A file at one moment. The same contents can come back later as a new version."""

    time: int
    """By the clock, which can be wrong. The order comes from `number`."""
    number: int = 0
    made_from: tuple[Source, ...] | None = None
    """None if something else than EverydayCAD wrote it. Then it follows the version
    that the file had before."""
    by: tuple[Author, ...] = ()
    """Several after cleaning up. None for what was there before the history."""
    saved_by: Author | None = None
    """Who really wrote it, if cleaning up has added others."""
    note: str = ""
    """What they say they did."""
    called: str = ""
    """The name that someone gave it."""
    changes: tuple[str, ...] = ()
    """What changed since the version before it."""
    unused: bool = False
    """Kept because it clashed or was cut off. The file never held it for long."""
    sides: Sides | None = None
    asked: dict[str, str] = {}
    """The clashes that a script still has to choose about, and what it was shown."""
    save_ids: tuple[str, ...] = ()
    no_effect: dict[str, str] = {}
    """The ids of saves that changed nothing in this version, and what they sent."""
    sent: str = ""
    """The hash of what was to be saved, before anything was combined."""
    replaces: str = ""
    """The hash of what the file held right before."""
    file_id: int = 0
    """What the disk calls the file. It stays when the file gets a new name."""
    was_called: str = ""
    """The name the file had before it got a new one."""
    earlier_names: tuple[str, ...] = ()
    """Every name it had before, for whoever still has it open by one of those."""

    @property
    def author(self) -> Author | None:
        return self.saved_by or (self.by[0] if len(self.by) == 1 else None)

    @property
    def place(self) -> tuple[int, int]:
        return self.number, self.time


class Renaming(BaseModel, frozen=True):
    """A file that is getting another name. This is on the disk until all is done."""

    id: str
    name: str
    to: str
    file_id: int
    sha256: str
    versions: tuple[str, ...]
    """The ids of those that go along, which is all that the file has."""


def look(path: Path) -> Seen:
    before = time.time_ns()
    return Seen(path.absolute(), disk.read(path), before)


def new_id() -> str:
    return uuid4().hex[:16]


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class Home:
    """The hidden folder. Change anything in it only while holding `locked`."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder.absolute()
        self.path = self.folder / FOLDER

    def make(self) -> bool:
        """Whether there is a history folder now."""
        if not self.path.is_dir():
            try:
                self.path.mkdir(exist_ok=True)
                (self.path / ".gitignore").write_text("*\n")
            except OSError:
                return False
            if sys.platform == "win32":  # elsewhere, the dot is enough
                hidden = 2
                ctypes.windll.kernel32.SetFileAttributesW(str(self.path), hidden)
        return os.access(self.path, os.W_OK)

    def locked(
        self, patience: float = disk.LOCK_PATIENCE
    ) -> AbstractContextManager[None]:
        return disk.locked(self.path / "lock", patience)

    def versions(self, name: str = "") -> list[Version]:
        """The versions of all files in the folder, or of one, in order."""
        return _notes(self.path, name)

    def of(self, name: str) -> list[Version]:
        """The versions that a file has held, in order."""
        return [version for version in self.versions(name) if not version.unused]

    def note(self, version: Version, ending: str = NOTE) -> Path:
        return self.path / f"{_stem(version.file)}.{version.id}{ending}"

    def slot(self, version: Version) -> Path:
        """Where the file goes that this version replaces."""
        return self.path / f"{version.id}.swap"

    def keep_contents(self, name: str, data: bytes) -> str:
        """Returns their hash. They are on the disk after this."""
        found = sha256(data)
        path = self.path / _contents_name(name, found)
        if not _holds(path, found):
            disk.replace(path, data)
        return found

    def contents(self, sha: str) -> bytes | None:
        """None if they are gone or damaged."""
        for path in self.path.glob(f"*.{sha[:16]}{SUFFIX}"):
            if _holds(path, sha):
                return disk.read(path)
        return None

    def write(self, version: Version, ending: str = NOTE) -> Version:
        """Add a note, or change it."""
        text = version.model_dump_json(exclude_defaults=True)
        disk.replace(self.note(version, ending), text.encode())
        return version

    def next_number(self, name: str) -> int:
        return max((v.number for v in self.versions(name)), default=0) + 1

    def add(self, name: str, data: bytes, **more: object) -> Version:
        """Keep a version. See `Version` for what else can be said about it."""
        fields = {
            "id": new_id(),
            "file": name,
            "sha256": self.keep_contents(name, data),
            "time": time.time_ns(),
            "number": self.next_number(name),
            **more,
        }
        return self.write(Version.model_validate(fields))

    def add_seen(self, seen: Seen) -> Version:
        """Keep what a file held at some moment, if that isn't kept yet."""
        found = sha256(seen.data)
        name = seen.path.name
        # The same contents can also have been there earlier. That is another version.
        # And others may have come after it by now.
        before = [v for v in self.of(name) if v.time <= seen.time]
        later = [v for v in self.of(name) if v.time > seen.time]
        for version in (*before[-1:], *later):
            if version.sha256 == found:
                return version
        number = before[-1].number if before else 0
        by = (OUTSIDE,) if before else ()
        return self.add(name, seen.data, time=seen.time, number=number, by=by)


class History:
    """The kept versions of the files in some folders. For reading."""

    def __init__(self, *folders: Path) -> None:
        self._folders = list(dict.fromkeys(folder.absolute() for folder in folders))
        self._homes: dict[str, Path] = {}
        self._versions: dict[str, Version] = {}
        self._contents: dict[str, bytes] = {}
        for folder in self._folders:
            for version in _notes(folder / FOLDER):
                if not version.unused:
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
            if self._homes[version.id] == path.parent
            and same_name(version.file, path.name)
        ]
        return sorted(found, key=lambda version: version.place)

    def all(self) -> list[Version]:
        return list(self._versions.values())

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
        number = kept[-1].number + 1 if kept else 0
        version = Version(
            id=id,
            file=seen.path.name,
            sha256=found,
            time=time.time_ns(),
            number=number,
        )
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
            before = [v for v in self.of(self.path(version)) if v.place < version.place]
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
            return max(same, key=lambda v: (same_name(v.file, source.file), v.time))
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
                    lost.add(
                        Source(**source.model_dump(include={*Source.model_fields}))
                    )
                elif older.id not in found:
                    found[older.id] = older
                    waiting.append(older)
        return found, lost


# Notes never change much, and there can be thousands. So each is only read once.
_read: dict[str, tuple[tuple[int, int], Version | None]] = {}


def _notes(home: Path, name: str = "") -> list[Version]:
    """The versions in a folder, or of one file in it, in order."""
    found: list[Version] = []
    with suppress(FileNotFoundError, NotADirectoryError):
        for entry in os.scandir(home):
            if not entry.name.endswith(NOTE):
                continue
            if name and not same_name(entry.name[: -len(NOTE) - 17], _stem(name)):
                continue
            with suppress(FileNotFoundError):  # just deleted
                stat = entry.stat()
                stamp = (stat.st_mtime_ns, stat.st_size)
                version = _read_note(entry.path, stamp)
                if version:
                    found.append(version)
    return sorted(found, key=lambda version: version.place)


def _read_note(path: str, stamp: tuple[int, int]) -> Version | None:
    """None if it is damaged."""
    known = _read.get(path)
    if known and known[0] == stamp:
        return known[1]
    try:
        version = Version.model_validate_json(disk.patiently(Path(path).read_bytes))
    except ValidationError:
        version = None
    if len(_read) > 20_000:
        _read.clear()
    _read[path] = (stamp, version)
    return version


def under_way(home: Path) -> Iterator[Version]:
    """The versions whose saving was cut off."""
    for path in home.glob(f"*{UNDER_WAY}"):
        with suppress(ValidationError, FileNotFoundError):
            yield Version.model_validate_json(disk.patiently(path.read_bytes))


def half_renamed(home: Path) -> Iterator[Renaming]:
    """The files that didn't get their new name completely."""
    for path in home.glob(f"*{RENAMING}"):
        with suppress(ValidationError, FileNotFoundError):
            yield Renaming.model_validate_json(disk.patiently(path.read_bytes))


def same_name(a: str, b: str) -> bool:
    """Whether two names are the same file. On Windows, capitals make no difference."""
    return os.path.normcase(a) == os.path.normcase(b)


def _stem(name: str) -> str:
    return re.sub(rf"{re.escape(SUFFIX)}$", "", name)


def _contents_name(name: str, sha: str) -> str:
    return f"{_stem(name)}.{sha[:16]}{SUFFIX}"


def _holds(path: Path, wanted: str) -> bool:
    try:
        return sha256(disk.patiently(path.read_bytes)) == wanted
    except (FileNotFoundError, NotADirectoryError):
        return False


def authors(versions: Iterable[Version]) -> tuple[Author, ...]:
    """Everyone who made some of these, once each."""
    return tuple(dict.fromkeys(author for v in versions for author in v.by))
