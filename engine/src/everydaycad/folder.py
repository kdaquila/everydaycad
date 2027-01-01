"""The files that the app works on, for the server. Everything here waits for the disk.

`saving.py` has the rules for saving. This puts them into the messages of the page.
"""

import json
import ntpath
import os
import time
from collections.abc import Callable, Generator, Iterable
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path

from everydaycad import disk, format, imports, pictures, saving
from everydaycad import message_types as mt
from everydaycad.disk import read_if_there
from everydaycad.format import FormatError, parse, to_text
from everydaycad.format_types import EcadFile
from everydaycad.kept import SUFFIX, Author, Home, Source, Version, same_name, sha256
from everydaycad.known_folders import id_of
from everydaycad.merge import shared_parts
from everydaycad.worker import Look
from everydaycad.working import Scripts

YOU = Author(kind="you")
HAS_HISTORY = (
    "A file that is gone had this name, and its history is still kept. "
    "Use another name."
)
PATIENCE = 3  # seconds. The page tries again after this.

type Stamp = tuple[int, ...]
"""What a file on disk looks like from outside. It changes when the file does."""


class NoSuchFile(Exception):
    pass


class NotNow(Exception):
    """A change that was sent aside can't be made to what the file holds now."""

    def __init__(self, *, is_clash: bool) -> None:
        super().__init__()
        self.is_clash = is_clash


@dataclass(frozen=True)
class Now:
    """What a file holds, and what it is called."""

    name: str
    data: bytes | None = None

    @property
    def revision(self) -> str | None:
        return None if self.data is None else sha256(self.data)


class Folder:
    """Use it from one thread at a time."""

    def __init__(self, path: Path) -> None:
        self.path = path.resolve(strict=True)
        self.id = id_of(self.path)
        self._home = Home(self.path)
        self.scripts = Scripts(self._home)
        # What each file held when it was last looked at. If another program changes a
        # file that has no history yet, this is the only copy of what it replaced.
        self._held: dict[str, bytes] = {}

    def look(self) -> dict[str, Stamp]:
        """The files that are there."""
        stamps: dict[str, Stamp] = {}
        with os.scandir(self.path) as entries:
            for entry in entries:
                if is_allowed(entry.name) and entry.is_file(follow_symlinks=False):
                    with suppress(FileNotFoundError):
                        stamps[entry.name] = _stamp(entry.path)
        for name in self._held.keys() - stamps.keys():
            # While it is being saved, a file can be gone for an instant on Windows.
            time.sleep(0.02)
            path = self.path / name
            with suppress(FileNotFoundError):
                if not path.is_symlink():
                    stamps[name] = _stamp(path)
        return stamps

    def find(self, called: str) -> str:
        """The name of a file that can be opened, by one that may have other capitals.
        Changes nothing."""
        names = [name for name in self.look() if same_name(name, called)]
        if not names:
            raise NoSuchFile(called)
        name = called if called in names else names[0]
        parse(disk.read(self.path / name) or b"")
        return name

    def settle(self) -> None:
        """Finish what was cut off, and delete what isn't needed any more."""
        if self._home.path.is_dir():
            with suppress(OSError), self._home.locked(0.2):
                saving.recover(self._home)
                saving.tidy(self._home)

    @contextmanager
    def _history(self, name: str, *, make: bool = False) -> Generator[Home | None]:
        """The history, with everything in it that the file has held up to now.

        None if there isn't one. It is only made once something changes.
        """
        home = self._home
        if not (home.make() if make else home.path.is_dir()):
            yield None
            return
        with home.locked(PATIENCE):
            saving.recover(home)
            data = read_if_there(self.path / name)
            if data is not None:
                saving.follow(home, self.path / name, data)
                held = self._held.get(name)
                if held is not None and held != data and not home.of(name):
                    home.add(name, held)
                if home.of(name):
                    saving.note_outside(home, self.path / name, data)
            yield home

    # Pictures

    def picture(self, name: str) -> tuple[bytes, pictures.Seen] | None:
        """A picture that is there and can be shown."""
        path = pictures.find(self.path, name)
        if path is None:
            return None
        try:
            data = pictures.load(path)
            return data, pictures.look(data)
        except (FileNotFoundError, pictures.NotAPicture):
            return None

    def keep_picture(self, called: str, data: bytes) -> tuple[str, pictures.Seen]:
        """Copy a picture in, and say what it is called there."""
        name, seen = pictures.name_for(called, data)
        pictures.keep(self.path, name, data)
        return name, seen

    # Files that parts are imported from

    def imported(self, name: str) -> bytes:
        """One that is there already."""
        return imports.ImportFiles(self.path).load(name)

    def keep_import(self, name: str, data: bytes) -> None:
        imports.keep(self.path, name, data)

    # Opening

    def open(self, message: mt.Open) -> tuple[mt.Opened, bytes]:
        name, known = message.name, message.revision
        _check(name)
        now = self.now(name, is_there=name in self.look(), known=known)
        if now.data is not None and known and sha256(now.data) != known:
            now = self._went_on(now, known)
        if now.data is None:
            raise NoSuchFile(name)
        file, problems = parse(now.data)
        opened = mt.Opened(
            kind="opened",
            reply_to=message.id,
            name=now.name,
            revision=sha256(now.data),
            file=content(file),
            problems=plain(problems),
        )
        if known and known != opened.revision:
            opened.news = self._news(now, known)
        if known != opened.revision:
            opened.left_out = format.left_out(now.data) or None
        return opened, now.data

    def _went_on(self, now: Now, known: str) -> Now:
        """The file that a page knew, if another one has its old name by now."""
        found: Path | None = None
        with suppress(OSError), self._history(now.name) as home:
            if home:
                found = saving.went_on_as(home, now.name, {known})
        if found is None or not _is_plain(found):
            return now
        return self.now(found.name, is_there=True, known=known)

    def now(self, name: str, *, is_there: bool, known: str | None) -> Now:
        """What a file holds now, after adding that to its history if it is new. If it
        has another name by now, that is found for whoever knew a version of it."""
        _check(name)
        path = self.path / name
        # It can go right after someone saw it there.
        data = read_if_there(path) if is_there else None
        if data is None:
            with self._history(name) as home:
                data = read_if_there(path) if _is_plain(path) else None
                if data is None and known and home:
                    found = saving.find_renamed(home, name, {known})
                    if found and _is_plain(found):
                        self._held.pop(name, None)
                        self.scripts.renamed(name, found.name)
                        name, data = found.name, disk.read(found)
        elif data != self._held.get(name):
            # Not at the first look, unless there is a history to go on with.
            # Trouble with the history is no reason not to show the file.
            make = name in self._held
            with suppress(OSError), self._history(name, make=make):
                pass
        if data is None:
            self._held.pop(name, None)
        else:
            self._held[name] = data
        return Now(name, data)

    def news(self, now: Now, known: str | None) -> mt.Changed | mt.Broken | mt.Removed:
        """For a page that knows another version of the file."""
        if now.data is None:
            return mt.Removed(kind="removed", name=now.name)
        try:
            file, problems = parse(now.data)
        except FormatError as error:
            problems = plain(error.problems)
            return mt.Broken(kind="broken", name=now.name, problems=problems)
        changed = mt.Changed(
            kind="changed",
            name=now.name,
            revision=sha256(now.data),
            file=content(file),
            problems=plain(problems),
            left_out=format.left_out(now.data) or None,
        )
        if known and (news := self._news(now, known)):
            changed.news = news
        return changed

    def _news(self, now: Now, known: str) -> mt.News | None:
        """What changed since a version, and who did it. If that version isn't there to
        compare with, only who. None if neither is known."""
        if now.data is None:
            return None
        before = self._home.contents(known)
        changes = saving.sentences(before, now.data) if before is not None else []
        by, note = saving.who_since(self._home.of(now.name), known)
        return said(by, note, changes) if by or changes else None

    # Saving

    def save(self, message: mt.Save) -> tuple[mt.Saved | mt.Conflict, bytes]:
        if not is_allowed(message.name):
            problem = f'"{message.name}" can\'t be used as a name. It should be a plain'
            problem += f" file name that ends in {SUFFIX}."
            raise FormatError(format.Problem("", problem))
        path = self.path / message.name
        file, _ = parse(json.dumps(message.file))
        request = saving.Request(
            path=path,
            file=file,
            by=YOU,
            base=None if message.base is None else parse(json.dumps(message.base))[0],
            note=message.note or "",
            save_id=message.save_id or "",
            seen=message.seen or "",
            clash="theirs",
            make=bool(message.make) and not message.aside,
        )
        try:
            if path.is_symlink():
                raise saving.Taken
            self._keep_held(message.name)
            saved = saving.save(request, PATIENCE)
        except saving.Gone:
            raise NoSuchFile(message.name) from None
        except (saving.Taken, saving.Unreadable, saving.CannotKeep) as error:
            if (
                message.aside
            ):  # It has only one change that counts, and is old otherwise.
                is_clash = isinstance(error, saving.CannotKeep)
                raise NotNow(is_clash=is_clash) from None
            return self._save_beside(message, file)
        self._held[saved.path.name] = saved.data
        base = request.base
        name = saved.path.name
        reply = saved_reply(message, name, base, saved, self._home.contents)
        return reply, saved.data

    def keep_draft(self, name: str, file: EcadFile) -> bytes:
        """Make a file of a draft. Its history starts with this. Never touches a file
        that is there, or the history of one that was."""
        with self._free(name) as path:
            return self._make(saving.Request(path, file, YOU))

    def keep_copy(self, message: mt.SaveCopy, came_from: Path) -> bytes:
        """The same for a copy of a file that is in the folder `came_from`, or was. All
        that the copy uses comes along."""
        file, _ = parse(json.dumps(message.file))
        if data := self._made_before(message):
            return data
        with self._free(message.to) as path:
            self._bring(file, message.also or (), came_from)
            old = Source(file=message.name, sha256=message.seen or "")
            request = saving.Request(
                path,
                file,
                YOU,
                save_id=message.save_id,
                made_from=(old,) if message.seen else (),
            )
            return self._make(request)

    def _made_before(self, message: mt.SaveCopy) -> bytes | None:
        """What this copy held first, if the page asks again as it never heard."""
        name = message.to
        if not is_allowed(name) or read_if_there(self.path / name) is None:
            return None
        with self._history(name) as home:
            for version in home.of(name) if home else ():
                if home and message.save_id in version.save_ids:
                    return home.contents(version.sha256)
        return None

    @contextmanager
    def _free(self, name: str) -> Generator[Path]:
        """Where a new file with this name goes, if no other has it or had it."""
        if not is_allowed(name):
            raise _refusal("This name can't be used for a file. Try another one.")
        path = self.path / name
        try:
            if path.is_symlink() or path.exists():
                raise saving.Taken
            with self._history(name) as home:
                if home and home.versions(name):
                    raise saving.HasHistory
            yield path
        except saving.Taken:
            raise _refusal("There's already a file with this name.") from None
        except saving.HasHistory:
            raise _refusal(HAS_HISTORY) from None

    def _make(self, request: saving.Request) -> bytes:
        saved = saving.save(request, PATIENCE)
        self._held[request.path.name] = saved.data
        return saved.data

    def _bring(self, file: EcadFile, also: Iterable[str], came_from: Path) -> None:
        """Copy the pictures and imported files along. One that is missing or damaged
        stays so, and doesn't stop anything."""
        if came_from == self.path:
            return
        shown = [picture.file for picture in pictures.used_in(file)]
        source = imports.ImportFiles(came_from)
        try:
            for name in dict.fromkeys((*shown, *also)):
                with suppress(FileNotFoundError):
                    if found := pictures.find(came_from, name):
                        pictures.keep(self.path, name, pictures.load(found))
            for name in dict.fromkeys((*imports.used_in(file), *also)):
                try:
                    data = source.load(name)
                except imports.NotImported:
                    continue
                imports.keep(self.path, name, data)
        except (pictures.NotAPicture, imports.NotImported) as error:
            raise _refusal(str(error)) from None

    def rename(self, message: mt.RenameFile) -> mt.FileRenamed:
        """Give a file another name. If it can't have that one, nothing changes."""
        name, to = message.name, message.to
        _check(name)
        if not is_allowed(to):
            raise _refusal("This name can't be used for a file. Try another one.")
        if (self.path / name).is_symlink():
            raise NoSuchFile(name)
        try:
            self._keep_held(name)
            data = saving.rename(self.path / name, self.path / to, PATIENCE)
        except saving.Gone:
            raise NoSuchFile(name) from None
        except saving.Taken:
            raise _refusal("There's already a file with this name.") from None
        except saving.HasHistory:
            raise _refusal(HAS_HISTORY) from None
        except saving.CannotKeep:
            problem = (
                "The history of this folder can't be written, so it can't go along."
            )
            raise _refusal(problem) from None
        self._held.pop(name, None)
        self._held[to] = data
        self.scripts.renamed(name, to)
        return mt.FileRenamed(kind="file_renamed", reply_to=message.id, name=to)

    def _keep_held(self, name: str) -> None:
        """If another program has just changed a file without a history, start that with
        what the file held before, so that it shows who changed it."""
        held, data = self._held.get(name), read_if_there(self.path / name)
        if held is not None and data is not None and held != data:
            with suppress(OSError), self._history(name, make=True):
                pass

    def _save_beside(
        self, message: mt.Save, file: EcadFile
    ) -> tuple[mt.Conflict, bytes]:
        """Leave the file alone, and save this in one of its own."""
        for path in saving.copies(self.path / message.name):
            try:
                if path.is_symlink():
                    continue
                saved = saving.save(saving.Request(path, file, YOU), PATIENCE)
            except saving.Taken:
                continue
            self._held[path.name] = saved.data
            reply = mt.Conflict(
                kind="conflict",
                reply_to=message.id,
                name=message.name,
                kept_as=path.name,
                revision=sha256(saved.data),
                problems=plain(parse(saved.data)[1]),
            )
            return reply, saved.data
        raise AssertionError

    # The history

    def versions(self, message: mt.ListVersions) -> mt.Versions:
        _check(message.name)
        with self._history(message.name) as home:
            found = home.versions(message.name) if home else []
        used = [version for version in found if not version.unused]
        now = read_if_there(self.path / message.name)
        is_now = used and now is not None and used[-1].sha256 == sha256(now)
        return mt.Versions(
            kind="versions",
            reply_to=message.id,
            name=message.name,
            versions=[
                _past(version, is_now=bool(is_now) and version is used[-1])
                for version in reversed(found[-message.count :])
            ],
            more=len(found) > message.count,
        )

    def _find(self, home: Home | None, name: str, id: str) -> tuple[Version, bytes]:
        _check(name)
        for version in home.versions(name) if home else ():
            if version.id == id and home and (data := home.contents(version.sha256)):
                return version, data
        problem = "This version isn't in the history any more."
        raise FormatError(format.Problem("", problem))

    def version(self, message: mt.GetVersion) -> mt.VersionContents:
        with self._history(message.name) as home:
            _, data = self._find(home, message.name, message.version)
        return mt.VersionContents(
            kind="version_contents",
            reply_to=message.id,
            file=content(parse(data)[0]),
            left_out=format.left_out(data) or None,
        )

    def name_version(self, message: mt.NameVersion) -> mt.VersionNamed:
        with self._history(message.name) as home:
            version, _ = self._find(home, message.name, message.version)
            if home:
                called = message.called.strip()
                home.write(version.model_copy(update={"called": called}))
        return mt.VersionNamed(kind="version_named", reply_to=message.id)

    def sides(self, message: mt.ShowVersion) -> tuple[Look, ...]:
        """A combined version, after what each side had by itself."""
        with self._history(message.name) as home:
            version, both = self._find(home, message.name, message.version)
            sides = version.sides
            if not home or not sides:
                problem = "This version wasn't combined from others."
                raise FormatError(format.Problem("", problem))
            base, ours, theirs = (
                home.contents(sha) for sha in (sides.base, sides.ours, sides.theirs)
            )
            earlier = [v for v in home.of(message.name) if v.place < version.place]
        if base is None or ours is None or theirs is None:
            problem = "What this was combined from isn't in the history any more."
            raise FormatError(format.Problem("", problem))
        others, _ = saving.who_since(earlier, sides.base)
        looks = [
            Look(_whose(version.by), tuple(saving.sentences(base, ours)), ours),
            Look(_whose(others), tuple(saving.sentences(base, theirs)), theirs),
        ]
        if not version.unused:
            looks.append(Look("Both together", (), both))
        return tuple(looks)


def saved_reply(
    message: mt.Save,
    name: str,
    base: EcadFile | None,
    saved: saving.Saved,
    contents: Callable[[str], bytes | None],
) -> mt.Saved:
    """What to tell the page after a save. `contents` finds an old version by hash."""
    file, _ = parse(json.dumps(message.file))
    reply = mt.Saved(
        kind="saved",
        reply_to=message.id,
        name=name,
        revision=sha256(saved.data),
        problems=plain(parse(saved.data)[1]),
    )
    if to_text(file).encode() != saved.data:
        reply.file = content(saved.file)
    came_in = [*saved.came_in]
    if message.aside:
        came_in.clear()
        shown = contents(message.seen or "")
        if shown and base and saved.ours:
            # What the page shows, with only this change made to it.
            page = parse(shown)[0]
            before, _ = saving.settle(base, saved.ours, page, "ours")
            came_in = saving.what_changed(before, saved.mine or saved.file)
            if came_in:
                reply.before = content(before)
                shows, _ = saving.settle(base, saved.ours, page, "theirs")
                if shows != before:
                    reply.shown = content(shows)
    if came_in:
        reply.news = said(saved.by, saved.note, came_in)
    if saved.renamed:
        reply.renamed = [
            mt.NewId(where=list(where), id=id) for where, id in saved.renamed.items()
        ]
    if saved.clashes and saved.mine:
        reply.clash = mt.Clash(
            mine=_all(change for clash in saved.clashes for change in clash.ours),
            theirs=_all(change for clash in saved.clashes for change in clash.theirs),
            file=content(saved.mine),
            by=plain_authors(saved.by),
        )
    if saved.combined:
        reply.combined = saved.combined
    warnings: list[str] = []
    if saved.theirs and saved.ours and base:
        warnings += shared_parts(base, saved.ours, saved.theirs, saved.file)
    if saved.left_out:
        warnings.append(saved.left_out)
    if not saved.is_kept:
        warnings.append(
            "The history of this folder can't be written, so there is no going "
            "back to this version later."
        )
    if warnings:
        reply.warning = " ".join(warnings)
    return reply


def is_allowed(name: str) -> bool:
    """A plain, visible name with no folder in it, that works on Windows and Linux."""
    return (
        name.endswith(SUFFIX)
        and not name.startswith(".")
        and name.isprintable()
        and ntpath.basename(name) == name
        and not ntpath.isreserved(name)
    )


def _refusal(problem: str) -> FormatError:
    return FormatError(format.Problem("", problem))


def _check(name: str) -> None:
    if not is_allowed(name):
        raise NoSuchFile(name)


def _is_plain(path: Path) -> bool:
    return is_allowed(path.name) and path.is_file() and not path.is_symlink()


def _stamp(path: str | Path) -> Stamp:
    # Windows only keeps the folder's own list up to date now and then.
    stat = os.stat(path, follow_symlinks=False)
    return stat.st_mtime_ns, stat.st_size, stat.st_ino


def content(file: EcadFile) -> dict[str, object]:
    return file.model_dump(exclude_defaults=True)


def plain(problems: Iterable[format.Problem]) -> list[mt.Problem]:
    return [
        mt.Problem(where=p.where, place=p.place or None, message=p.message)
        for p in problems
    ]


def plain_authors(by: Iterable[Author]) -> list[mt.Author]:
    return [mt.Author(kind=it.kind, name=it.name or None) for it in by]


def said(by: Iterable[Author], note: str, changes: list[str]) -> mt.News:
    return mt.News(by=plain_authors(by), note=note or None, changes=changes)


def _all(changes: Iterable[object]) -> list[str]:
    """Each once: a change can be part of several clashes."""
    return list(dict.fromkeys(map(str, changes)))


def _whose(by: tuple[Author, ...]) -> str:
    if by == (YOU,):
        return "Yours"
    who = saving.and_list([str(author) for author in by]) or "someone else"
    return f"{who[:1].upper()}{who[1:]}'s"


def _past(version: Version, *, is_now: bool) -> mt.PastVersion:
    past = mt.PastVersion(
        id=version.id,
        time=version.time // 10**6,
        by=plain_authors(version.by),
        note=version.note or None,
        called=version.called or None,
        changes=[*version.changes],
    )
    if is_now:
        past.now = True
    if version.unused:
        past.unused = True
    if version.sides:
        past.combined = True
    return past
