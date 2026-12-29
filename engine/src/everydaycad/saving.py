"""Saves a file that a person and scripts share, without losing what either did.

The app and the Python API both save through `save`. docs/shared-file.md explains it.
The rule to keep: `base` is always a version whose changes are all in the file that is
being saved. Otherwise those changes look undone.
"""

import errno
import os
import time
from collections.abc import Iterable, Mapping
from contextlib import nullcontext, suppress
from dataclasses import dataclass, field, replace
from datetime import datetime
from itertools import count
from pathlib import Path
from typing import Literal

from everydaycad import disk, format
from everydaycad.apart import Renames, set_apart
from everydaycad.changes import compare
from everydaycad.closest import instead
from everydaycad.disk import SomethingElse, old, read_if_there
from everydaycad.format import FormatError, to_text
from everydaycad.format_types import EcadFile
from everydaycad.kept import (
    DAY,
    NOTE,
    OUTSIDE,
    RENAMING,
    SUFFIX,
    UNDER_WAY,
    Author,
    Home,
    Renaming,
    Seen,
    Sides,
    Source,
    Version,
    authors,
    half_renamed,
    new_id,
    same_name,
    sha256,
    under_way,
)
from everydaycad.merge import Conflict, Side, merge

LATE = 10 * 10**9  # nanoseconds that others may still write to a replaced file
KEEP_ALL = 3 * DAY
ALWAYS_KEEP = 50  # of the newest versions, in case the clock was wrong
CUT_OFF = "Saving this was cut off."
TOO_LATE = "This was written to an older version of the file, just after a save."


class Taken(FileExistsError):
    """There is a file with this name already, and this isn't a change to it."""


class Gone(FileNotFoundError):
    """The file was there, but was deleted or moved."""


class Unreadable(FormatError):
    """What the file holds now can't be read, so nothing can be combined with it."""


class HasHistory(FileExistsError):
    """There is no file with this name, but there was, and its history is kept."""


class CannotKeep(OSError):
    """Both changed the same thing, and there is no history to keep one of them in."""


class Clash(ValueError):
    """Both sides changed the same thing, and nobody has chosen yet."""

    def __init__(self, conflicts: list[Conflict], asked: dict[str, str]) -> None:
        super().__init__("Both sides changed the same thing.")
        self.conflicts = conflicts
        self.asked = asked


def why_still_open(clash: Clash, choose: Mapping[str, Side]) -> str:
    """Why what was chosen didn't settle it."""
    open_keys = [conflict.key for conflict in clash.conflicts]
    if odd := next((key for key in choose if key not in clash.asked), None):
        return f'There is no "{odd}" to choose. {instead(odd, open_keys)}'
    if again := [key for key in open_keys if key in choose]:
        message = "You haven't seen these values yet, so choose again"
        return f"{message}: {', '.join(again)}."
    return ""


@dataclass(frozen=True)
class Saved:
    path: Path
    """Not where it was, if the file has a new name since."""
    file: EcadFile
    data: bytes
    """What the file holds now."""
    came_in: list[str] = field(default_factory=list)
    """What others changed, that wasn't in what was sent."""
    by: tuple[Author, ...] = ()
    """Who did that."""
    note: str = ""
    """What they said about it, if it was one save."""
    combined: str = ""
    """The id of a version that has the changes of both sides."""
    clashes: list[Conflict] = field(default_factory=list)
    """What stayed as others had it."""
    mine: EcadFile | None = None
    """The same as `file`, but with the other side of each clash."""
    replaced: list[str] = field(default_factory=list)
    """What others had changed that is gone, because `replace` was asked."""
    theirs: EcadFile | None = None
    """What the file held right before, if both sides had changes."""
    ours: EcadFile | None = None
    """What was sent, with new ids for what others had added under the same one."""
    renamed: Renames = field(default_factory=dict)
    """Those new ids."""
    time: int = 0
    """When the file got to hold this."""
    is_kept: bool = True
    """Whether this is in the history."""
    left_out: str = ""
    """What the file held that EverydayCAD doesn't have any more, in words, if it came
    after what the caller has seen."""


@dataclass(frozen=True)
class Request:
    """One save. See `save`."""

    path: Path
    file: EcadFile
    by: Author
    base: EcadFile | None = None
    note: str = ""
    save_id: str = ""
    seen: str = ""
    clash: Literal["ask", "theirs"] = "ask"
    choose: Mapping[str, Side] = field(default_factory=dict)
    asked: Mapping[str, str] = field(default_factory=dict)
    replace: bool = False
    make: bool = False
    made_from: tuple[Source, ...] = ()


def save(request: Request, patience: float = disk.LOCK_PATIENCE) -> Saved:
    """Save a file, together with whatever others changed since `base`.

    - Without a `base` this makes a new file, and raises `Taken` if there is one that
      holds something else. With `replace`, that is replaced, and kept in the history.
    - A file that needs a later release is never replaced. That raises `TooNew`.
    - If the file is gone, this raises `Gone`, unless `make` is set.
    - If both sides changed the same thing, `clash` says what happens: "ask" raises
      `Clash`, and "theirs" leaves that as it is in the file. `choose` answers a clash
      that `asked` says was shown.
    - Saving again with the same `save_id` has no further effect.
    - `seen` is the hash of the last version that the caller has shown to anyone. Who
      came after it made the changes that come in.
    """
    to_text(request.file)  # refuses bad data before anything is written
    home = Home(request.path.parent)
    has_history = home.make()
    with home.locked(patience) if has_history else nullcontext():
        if has_history:
            recover(home)
        for _ in range(50):
            try:
                attempt = _Attempt(request, home if has_history else None)
                saved = replace(attempt.save(), left_out=attempt.left_out)
                break
            except SomethingElse:
                continue  # Another program was just ahead. So combine with that.
        else:
            raise disk.Busy(errno.EBUSY, "Another program keeps changing this file")
        if has_history:
            with suppress(OSError):  # It is saved. The rest can wait until next time.
                tidy(home)
                clean_up(home)
    return saved


class _Attempt:
    """One try, on what the file holds now."""

    def __init__(self, request: Request, home: Home | None) -> None:
        self.request = request
        self.home = home
        self.path = request.path
        self.ours = format.parse(to_text(request.file))[0]
        self.data = to_text(self.ours, just_parsed=True).encode()
        self.current = read_if_there(self.path)
        known = {request.seen, _hash(request.base)}
        if self.current is None and request.base:
            renamed = home and find_renamed(home, self.path.name, known)
            if renamed:
                self.path = renamed
                self.current = read_if_there(renamed)
            elif not request.make:
                raise Gone(errno.ENOENT, "It was deleted or moved", str(self.path))
        elif (
            (home and request.base)
            and sha256(self.current or b"") not in known
            and (now := went_on_as(home, self.path.name, known))
        ):  # Another file has the old name of this one by now.
            self.path = now
            self.current = read_if_there(now)
        is_news = request.seen and sha256(self.current or b"") != request.seen
        self.left_out = format.left_out(self.current or b"") if is_news else ""
        self.renamed: Renames = {}
        self.versions: list[Version] = []
        if home:
            if self.current is not None:
                note_outside(home, self.path, self.current)
            self.versions = home.of(self.path.name)

    def save(self) -> Saved:
        request, current = self.request, self.current
        if current is None:
            return self._put(self.ours, None)
        if request.save_id:
            for version in self.versions:
                if version.no_effect.get(request.save_id) == sha256(self.data):
                    return self._result(_read_settled(self.path, current), current)
                if request.save_id in version.save_ids and version.sent in {
                    "",
                    sha256(self.data),
                }:
                    return self._already_in(version)
        if current == self.data:
            self._answered()
            self._had_no_effect()
            return self._result(self.ours, current)
        if request.base is None:
            if not request.replace:
                raise Taken(
                    errno.EEXIST, "There is a file with this name", str(self.path)
                )
            return self._replace(current)
        try:
            theirs = _read_settled(self.path, current)
        except FormatError as error:
            raise Unreadable(*error.problems) from error
        base = format.parse(to_text(request.base))[0]
        if to_text(theirs, just_parsed=True) == to_text(base, just_parsed=True):
            base = theirs
        else:
            self._set_apart(base, theirs)
        if request.clash == "theirs":
            return self._leave_theirs(base, theirs)
        return self._ask(base, theirs)

    def _set_apart(self, base: EcadFile, theirs: EcadFile) -> None:
        self.ours, self.renamed = set_apart([base], self.ours, theirs)

    # What to do with clashes

    def _leave_theirs(self, base: EcadFile, theirs: EcadFile) -> Saved:
        if base is theirs:
            return self._put(self.ours, theirs)
        file, conflicts = settle(base, self.ours, theirs, "theirs")
        if not conflicts:
            return self._put(file, theirs, base)
        if not self.home:
            raise CannotKeep(errno.EIO, "There is no history folder", str(self.path))
        mine, _ = settle(base, self.ours, theirs, "ours")
        self._keep_unused(base, conflicts)
        return self._put(file, theirs, base, conflicts, mine)

    def _ask(self, base: EcadFile, theirs: EcadFile) -> Saved:
        request = self.request
        pending = self._pending()
        asked = {**(pending.asked if pending else {}), **request.asked}
        file: EcadFile | None = self.ours
        conflicts: list[Conflict] = []
        if base is not theirs:
            file, conflicts = combine(base, self.ours, theirs)
        earlier: EcadFile | None = None
        touched: set[str] = set()

        def is_open(conflict: Conflict) -> bool:
            here = {where for change in conflict.ours for where in change.where}
            return bool(pending and conflict.key in pending.asked and here & touched)

        if not conflicts and pending and pending.sides and self.home:
            # A script that asked and is run again opens the file with the other
            # side's change in it, and would replace that without anyone choosing.
            data = self.home.contents(pending.sides.base)
            if data:
                start = format.parse(data)[0]
                # It has their new things already, and maybe changed them.
                again = combine(start, self.ours, theirs, apart=False)[1]
                # What it didn't touch this time is only what it read in the file.
                touched = {
                    where
                    for change in compare(base, self.ours)
                    for where in change.where
                }
                if any(is_open(conflict) for conflict in again):
                    earlier, conflicts = start, again
        shown: dict[str, str] = {}
        chosen: dict[str, Side] = {}
        others: dict[str, Side] = {}
        while conflicts:
            still_open: list[Conflict] = []
            for conflict in conflicts:
                key = conflict.key
                if earlier and not is_open(conflict):
                    others[key] = "ours"
                    continue
                shown[key] = _signature(conflict)
                if key in request.choose and asked.get(key) == shown[key]:
                    chosen[key] = request.choose[key]
                else:
                    still_open.append(conflict)
            if still_open:
                self._keep_unused(earlier or base, still_open, shown)
                raise Clash(still_open, shown)
            file, conflicts = combine(
                earlier or base,
                self.ours,
                theirs,
                {**others, **chosen},
                apart=earlier is None,
            )
        if earlier and file:
            # That was only about the open question. What others did since the script
            # opened the file isn't for this script to take back.
            answered, file = file, None
            again: list[Conflict] = []
            picked: dict[str, Side] = {}
            while file is None:
                file, again = combine(base, answered, theirs, picked, apart=False)
                keys = {conflict.key for conflict in again} - picked.keys()
                if not keys & chosen.keys():
                    break
                picked |= {key: chosen[key] for key in keys & chosen.keys()}
            if conflicts := again:
                shown |= {conflict.key: _signature(conflict) for conflict in conflicts}
                self._keep_unused(earlier, conflicts, shown)
                raise Clash(conflicts, shown)
        if odd := request.choose.keys() - chosen.keys():
            raise ValueError(
                f"There is no conflict {', '.join(sorted(odd))} any more, so there is "
                "nothing to choose, and nothing was saved. If you opened the file "
                "after the other change, what you set replaces it."
            )
        assert file
        if chosen and not self.home and self.current:
            _put_beside(self.path, self.current)
        saved = self._put(file, theirs, base)
        self._answered()
        return saved

    def _answered(self) -> None:
        if self.home and (pending := self._pending()):
            with suppress(OSError):
                self.home.write(pending.model_copy(update={"asked": {}}))

    def _had_no_effect(self) -> None:
        """Remember this save. Sent again later, it must not have one after all."""
        id = self.request.save_id
        if self.home and id and self.versions:
            last = self.versions[-1]
            sent = {**last.no_effect, id: sha256(self.data)}
            with suppress(OSError):
                self.home.write(last.model_copy(update={"no_effect": sent}))

    def _pending(self) -> Version | None:
        """What this script asked last time, if nobody has answered."""
        if not self.home:
            return None
        found = [
            version
            for version in self.home.versions(self.path.name)
            if version.asked and version.by == (self.request.by,)
        ]
        return found[-1] if found else None

    def _keep_unused(
        self,
        base: EcadFile,
        conflicts: list[Conflict],
        asked: dict[str, str] | None = None,
    ) -> None:
        if not self.home:
            return
        request = self.request
        pending = self._pending()
        self._answered()  # Only the last question counts.
        if pending and pending.sent == sha256(self.data):
            self.home.note(pending).unlink()  # The same again.
        self._forget_cut_off()
        same = [
            version
            for version in self.home.versions(self.path.name)
            if version.unused and request.save_id in version.save_ids
        ]
        if request.save_id and same:
            return
        self.home.add(
            self.path.name,
            self.data,
            by=(request.by,),
            note=request.note,
            changes=tuple(str(c) for conflict in conflicts for c in conflict.ours),
            unused=True,
            sides=self._sides(base),
            sent=sha256(self.data),
            asked=asked or {},
            save_ids=(request.save_id,) if request.save_id else (),
        )

    def _forget_cut_off(self) -> None:
        """It was sent again after all."""
        id = self.request.save_id
        if self.home and id:
            for version in self.home.versions(self.path.name):
                if (
                    version.note == CUT_OFF
                    and version.unused
                    and id in version.save_ids
                ):
                    self.home.note(version).unlink()

    def _sides(self, base: EcadFile) -> Sides:
        assert self.home and self.current is not None
        name = self.path.name
        return Sides(
            base=self.home.keep_contents(name, to_text(base).encode()),
            ours=self.home.keep_contents(name, self.data),
            theirs=self.home.keep_contents(name, self.current),
        )

    # Writing

    def _replace(self, current: bytes) -> Saved:
        """Put this in the place of a file that it wasn't made from."""
        try:
            theirs = format.parse(current)[0]
        except format.TooNew:
            raise  # Whoever made that has a later EverydayCAD, and nothing is wrong.
        except FormatError:
            theirs = None
        gone: list[str] = []
        last = [v for v in self.versions if self.request.by in v.by]
        if self.home and last and last[-1] is not self.versions[-1]:
            data = self.home.contents(last[-1].sha256)
            gone = sentences(data, current) if data else []
        if not self.home:
            _put_beside(self.path, current)
        saved = self._put(self.ours, theirs)
        return Saved(
            path=saved.path,
            file=saved.file,
            data=saved.data,
            replaced=gone,
            time=saved.time,
            is_kept=saved.is_kept,
        )

    def _put(
        self,
        file: EcadFile | None,
        theirs: EcadFile | None,
        base: EcadFile | None = None,
        clashes: list[Conflict] | None = None,
        mine: EcadFile | None = None,
    ) -> Saved:
        assert file
        data = to_text(file).encode()
        current = self.current
        same = theirs is not None and data == to_text(theirs).encode()
        if same and current is not None:  # Only others changed something.
            if not clashes:
                self._had_no_effect()
            return self._result(file, current, clashes=clashes, mine=mine)
        combined = base is not None and base is not theirs
        request, home = self.request, self.home
        if not home:
            slot = self.path.with_name(f".{self.path.name}.{time.time_ns()}.partial")
            disk.swap(self.path, data, current, slot, lambda _: None)
            slot.unlink(missing_ok=True)
            return self._result(file, data, clashes=clashes, mine=mine)

        # A new file in the place of another one has none of its changes.
        before = self.versions[-1:] if request.base else []
        version = Version(
            id=new_id(),
            file=self.path.name,
            sha256=home.keep_contents(self.path.name, data),
            time=time.time_ns(),
            number=home.next_number(self.path.name),
            made_from=(*map(source, before), *request.made_from),
            by=(request.by,),
            note=request.note,
            changes=tuple(what_changed(theirs, file)) if theirs else (),
            sides=self._sides(base) if combined and base else None,
            save_ids=(request.save_id,) if request.save_id else (),
            sent=sha256(self.data),
            replaces="" if current is None else sha256(current),
        )
        home.write(version, UNDER_WAY)

        def keep(lost: bytes) -> None:
            home.add(version.file, lost, by=(OUTSIDE,), unused=True, note=TOO_LATE)

        try:
            disk.swap(self.path, data, current, home.slot(version), keep)
        except (SomethingElse, OSError):
            # If it isn't in the file, whoever sent it hears about that. If there is
            # any doubt, the next look sorts it out.
            waiting = read_if_there(home.slot(version))
            if waiting in {None, data} and not old(home.slot(version)).exists():
                home.slot(version).unlink(missing_ok=True)
                home.note(version, UNDER_WAY).unlink(missing_ok=True)
            raise
        with suppress(OSError):  # It is saved. The next look at the file does the rest.
            finish(home, version)
            self._forget_cut_off()
        return self._result(
            file,
            data,
            clashes=clashes,
            mine=mine,
            combined=version.id * combined,
            theirs=theirs if combined else None,
            when=version.time,
        )

    def _already_in(self, version: Version) -> Saved:
        """It was saved before, but whoever sent it never heard."""
        assert self.current is not None and self.home
        clashes: list[Conflict] = []
        mine = None
        sides = version.sides
        now = _read_settled(self.path, self.current)
        if sides:
            files = [self.home.contents(s) for s in (sides.base, sides.theirs)]
            if files[0] and files[1]:
                base, theirs = (format.parse(data)[0] for data in files if data)
                self._set_apart(base, theirs)
                _, clashes = combine(base, self.ours, theirs)
                was = self.home.contents(version.sha256)
                if clashes and was:
                    # Their side of it, on top of what the file holds by now.
                    settled, _ = settle(base, self.ours, theirs, "ours")
                    mine, _ = settle(format.parse(was)[0], settled, now, "ours")
        return self._result(
            now,
            self.current,
            clashes=clashes,
            mine=mine,
            combined=version.id if sides else "",
        )

    def _result(
        self,
        file: EcadFile,
        data: bytes,
        *,
        clashes: list[Conflict] | None = None,
        mine: EcadFile | None = None,
        combined: str = "",
        theirs: EcadFile | None = None,
        when: int = 0,
    ) -> Saved:
        came_in: list[str] = []
        by: tuple[Author, ...] = ()
        note = ""
        if mine:  # What clashed is told apart from the rest.
            came_in = what_changed(self.ours, mine)
        elif data != self.data:
            came_in = sentences(to_text(self.ours).encode(), data)
        if came_in or clashes:
            by, note = who_since(
                self.versions, self.request.seen or _hash(self.request.base)
            )
        return Saved(
            path=self.path,
            file=file,
            data=data,
            came_in=came_in,
            by=by,
            note=note,
            combined=combined,
            clashes=clashes or [],
            mine=mine,
            theirs=theirs,
            ours=self.ours,
            renamed=self.renamed,
            time=when or (self.versions[-1].time if self.versions else time.time_ns()),
            is_kept=self.home is not None,
        )


def _hash(file: EcadFile | None) -> str:
    return sha256(to_text(file).encode()) if file else ""


def _signature(conflict: Conflict) -> str:
    """Changes when the clash holds anything else than what was shown before."""
    shown = [
        (change.where, change.before, change.after)
        for change in (*conflict.theirs, *conflict.ours)
    ]
    return sha256(repr((shown, conflict.why)).encode())


def settle(
    base: EcadFile, ours: EcadFile, theirs: EcadFile, side: Side
) -> tuple[EcadFile, list[Conflict]]:
    """Combine, with one side of everything that clashes. Also says what did."""
    file, still_open = combine(base, ours, theirs)
    clashes: list[Conflict] = []
    choose: dict[str, Side] = {}
    while still_open:
        # Settling some can bring up others, and nobody may miss those.
        clashes += still_open
        choose |= {conflict.key: side for conflict in still_open}
        file, still_open = combine(base, ours, theirs, choose)
    assert file
    return file, clashes


def combine(
    base: EcadFile,
    ours: EcadFile,
    theirs: EcadFile,
    choose: Mapping[str, Side] | None = None,
    *,
    apart: bool = True,
) -> tuple[EcadFile | None, list[Conflict]]:
    try:
        return merge(base, ours, theirs, choose, apart=apart)
    except ValueError as error:  # The same id is there twice, for one.
        raise Unreadable(format.Problem("", str(error))) from error


def what_changed(before: EcadFile, after: EcadFile) -> list[str]:
    """In sentences, or nothing if they can't be compared."""
    try:
        return [str(change) for change in compare(before, after)]
    except ValueError:
        return []


def sentences(before: bytes, after: bytes) -> list[str]:
    """The same, for files that may not even be readable."""
    try:
        return what_changed(format.parse(before)[0], format.parse(after)[0])
    except FormatError:
        return []


def who_since(versions: list[Version], seen: str) -> tuple[tuple[Author, ...], str]:
    """Who made what came after a version, and what they say about it."""
    places = [i for i, version in enumerate(versions) if version.sha256 == seen]
    later = versions[places[-1] + 1 :] if places else versions[-1:]
    others = [v for v in later if any(a.kind != "you" for a in v.by)] or later
    return authors(others), others[0].note if len(others) == 1 else ""


def and_list(words: list[str]) -> str:
    return " and ".join([", ".join(words[:-1]), words[-1]] if words[1:] else words)


def source(version: Version) -> Source:
    return Source(file=version.file, sha256=version.sha256, id=version.id)


def _read_settled(path: Path, data: bytes) -> EcadFile:
    """Read a file, unless another program is halfway through writing it."""
    for wait in (0.05, 0.1, 0.2, 0):
        try:
            return format.parse(data)[0]
        except FormatError:
            time.sleep(wait)
            if read_if_there(path) != data:
                raise SomethingElse from None
    return format.parse(data)[0]


def _put_beside(path: Path, data: bytes) -> Path:
    """Keep something in a file of its own, as there is no history to put it in."""
    for copy in copies(path):
        if read_if_there(copy) == data:
            return copy
        try:
            with copy.open("xb") as out:
                out.write(data)
            return copy
        except FileExistsError:
            continue
    raise AssertionError


def copies(path: Path) -> Iterable[Path]:
    """Names for a second file."""
    stem = path.name.removesuffix(SUFFIX)
    yield path.with_name(f"{stem} (kept copy){SUFFIX}")
    for n in count(2):
        yield path.with_name(f"{stem} (kept copy {n}){SUFFIX}")


# The history. Everything below is for whoever holds the lock.


def note_outside(home: Home, path: Path, data: bytes) -> Version:
    """Add what a file holds to its history, if something else put it there."""
    follow(home, path, data)
    versions = home.of(path.name)
    found = sha256(data)
    if versions and versions[-1].sha256 == found:
        return versions[-1]
    before = home.contents(versions[-1].sha256) if versions else None
    return home.add(
        path.name,
        data,
        by=(OUTSIDE,) if versions else (),
        changes=tuple(sentences(before, data)) if before else (),
        file_id=_file_id(path),
    )


def _file_id(path: Path) -> int:
    try:
        return path.stat().st_ino
    except FileNotFoundError:
        return 0


def follow(home: Home, path: Path, data: bytes) -> str:
    """Bring the history along if this file had another name. Returns that name."""
    if home.versions(path.name):
        return ""
    found = (sha256(data), _file_id(path))
    newest = {version.file: version for version in home.of("")}
    fits = [
        version.file
        for version in newest.values()
        if (version.sha256, version.file_id) == found
        and not (home.folder / version.file).exists()
    ]
    if len(fits) != 1:
        return ""
    _take_along(home, _start_renaming(home, newest[fits[0]], path.name))
    return fits[0]


def rename(path: Path, target: Path, patience: float = disk.LOCK_PATIENCE) -> bytes:
    """Give a file another name in its folder, and take its history along. Returns what
    it holds.

    Raises `Taken` if there is a file with that name, `HasHistory` if there was one,
    and `Gone` if there is nothing to rename. Whoever still has it open by the old name
    finds it with `find_renamed` or `went_on_as`.
    """
    home = Home(path.parent)
    if not home.make():
        raise CannotKeep(errno.EIO, "There is no history folder", str(path))
    with home.locked(patience):
        recover(home)
        data = read_if_there(path)
        if data is None:
            raise Gone(errno.ENOENT, "It was deleted or moved", str(path))
        # If only capitals are different, that can be the same name to this disk.
        if not same_name(path.name, target.name):
            if os.path.lexists(target):
                raise Taken(errno.EEXIST, "There is a file with this name", str(target))
            if home.versions(target.name):
                raise HasHistory(errno.EEXIST, "There was a file", str(target))
        version = _know_file(home, note_outside(home, path, data), path)
        renaming = _start_renaming(home, version, target.name)
        try:
            disk.patiently(lambda: disk.move_to_free_name(path, target))
        except OSError as error:
            with suppress(OSError):
                _finish_renaming(home, renaming)
            if isinstance(error, FileExistsError):
                raise Taken(*error.args) from error
            raise
        # From here on it has the new name. If the rest fails, `recover` does it later.
        with suppress(OSError):
            _take_along(home, renaming)
            # Another program may have written to it until just now.
            data = disk.read(target)
            _know_file(home, note_outside(home, target, data), target)
    return data


def _start_renaming(home: Home, newest: Version, to: str) -> Renaming:
    """Write down what is about to happen, so that it can be finished if it is cut off.
    `newest` is the version that the file holds."""
    if not same_name(newest.file, to):
        # Names in the history are longer, so find out now whether they fit.
        probe = home.note(newest.model_copy(update={"file": to}))
        probe.touch()
        probe.unlink()
    renaming = Renaming(
        id=new_id(),
        name=newest.file,
        to=to,
        file_id=newest.file_id,
        sha256=newest.sha256,
        versions=tuple(version.id for version in home.versions(newest.file)),
    )
    text = renaming.model_dump_json().encode()
    disk.replace(home.path / f"{renaming.id}{RENAMING}", text)
    return renaming


def _take_along(home: Home, renaming: Renaming) -> None:
    """Give the versions the new name too. The file has it already."""
    name, to = renaming.name, renaming.to
    is_same = same_name(name, to)
    for version in home.versions(name):
        if version.id not in renaming.versions or version.file == to:
            continue
        old_note = home.note(version)
        update: dict[str, object] = {"file": to}
        if not is_same:
            names = dict.fromkeys((*version.earlier_names, name))
            update |= {"was_called": name, "earlier_names": tuple(names)}
        home.write(version.model_copy(update=update))
        if not is_same:
            disk.patiently(old_note.unlink)
    _forget(home, renaming)


def _finish_renaming(home: Home, renaming: Renaming) -> None:
    """Go on with it if the file got its new name. Otherwise nothing has changed yet."""
    path, target = home.folder / renaming.name, home.folder / renaming.to
    if not same_name(renaming.name, renaming.to) and not any(
        version.id in renaming.versions for version in home.versions(renaming.to)
    ):
        data = read_if_there(target)
        is_it = data is not None and (
            (renaming.file_id and _file_id(target) == renaming.file_id)
            or (not path.exists() and sha256(data) == renaming.sha256)
        )
        if not is_it:
            _forget(home, renaming)
            return
        if path.exists() and path.samefile(target):
            path.unlink()  # Linux gives it the new name first, and then takes the old.
    _take_along(home, renaming)


def _forget(home: Home, renaming: Renaming) -> None:
    note = home.path / f"{renaming.id}{RENAMING}"
    disk.patiently(lambda: note.unlink(missing_ok=True))


def _know_file(home: Home, version: Version, path: Path) -> Version:
    """`follow` goes by this, and another program may have put a new file there."""
    if version.file_id == (file_id := _file_id(path)):
        return version
    return home.write(version.model_copy(update={"file_id": file_id}))


def where_now(path: Path, known: set[str]) -> Path:
    """The same file, or what it is called now. For `known`, see `find_renamed`."""
    home = Home(path.parent)
    if not home.path.is_dir():
        return path
    with home.locked():
        recover(home)
        data = read_if_there(path)
        if data is None:
            return find_renamed(home, path.name, known) or path
        if sha256(data) in known:
            return path
        return went_on_as(home, path.name, known) or path


def find_renamed(home: Home, name: str, known: set[str]) -> Path | None:
    """Where a file is now that had this name, if there is none with it. `known` has
    hashes of what it held: only a file that held one of those too is the same one."""
    for path in home.folder.glob(f"*{SUFFIX}"):
        data = read_if_there(path)
        if data and same_name(follow(home, path, data), name):
            return path
    return went_on_as(home, name, known)


def went_on_as(home: Home, name: str, known: set[str]) -> Path | None:
    """The same, but there can also be another file that has the old name by now."""
    if any(version.sha256 in known for version in home.of(name)):
        return None  # It is the one that has this name.
    names = {
        version.file
        for version in home.of("")
        if version.sha256 in known
        and any(
            same_name(earlier, name)
            for earlier in (version.was_called, *version.earlier_names)
        )
    }
    there = [home.folder / name for name in names if (home.folder / name).exists()]
    return there[0] if len(there) == 1 else None


def finish(home: Home, version: Version) -> None:
    """The version is in the file now."""
    file_id = _file_id(home.folder / version.file)
    home.write(version.model_copy(update={"file_id": file_id}))
    home.note(version, UNDER_WAY).unlink(missing_ok=True)


def recover(home: Home) -> None:
    """Finish or take back what was cut off, without losing either side."""
    for renaming in list(half_renamed(home.path)):
        _finish_renaming(home, renaming)
    for version in list(under_way(home.path)):
        target, slot = home.folder / version.file, home.slot(version)
        beside, copy = old(slot), disk.partial(slot)
        back = old(_back(home, version))
        if back.exists():  # Putting something back was cut off too.
            if target.exists():
                back.unlink()
            else:
                back.rename(target)
        if copy.exists():
            now = read_if_there(target)
            if not slot.exists() and now and sha256(now) == version.sha256:
                copy.rename(slot)  # The disk can't swap, and this is the old file.
            else:
                copy.unlink()  # Only half of it may be there.
        if beside.exists():
            if not slot.exists():  # Only the last rename is left to do.
                beside.rename(slot)
            elif not target.exists():
                beside.rename(target)
            else:  # Another program put a file there right then.
                _keep_if_new(home, version, beside.read_bytes())
                beside.unlink()
        there = read_if_there(target)
        waiting = read_if_there(slot)
        if waiting is None:
            is_in = there is not None and sha256(there) == version.sha256
        else:
            is_in = sha256(waiting) != version.sha256
            if not is_in and there == waiting:  # A link to it, on a disk with those.
                is_in = True
                slot.unlink()
                waiting = None
        if is_in and waiting is not None and sha256(waiting) != version.replaces:
            # It took the place of something that nobody had seen. So put that back.
            _keep_if_new(home, version, waiting)
            if there is not None and sha256(there) == version.sha256:
                _put_back(home, version, target, there, waiting)
                is_in = False
        if is_in:
            finish(home, version)
            continue
        home.write(version.model_copy(update={"unused": True, "note": CUT_OFF}))
        home.note(version, UNDER_WAY).unlink(missing_ok=True)
        slot.unlink(missing_ok=True)


def _back(home: Home, version: Version) -> Path:
    return home.path / f"{version.id}.back"


def _put_back(
    home: Home, version: Version, target: Path, there: bytes, data: bytes
) -> None:
    slot = _back(home, version)
    slot.unlink(missing_ok=True)
    try:
        disk.swap(target, data, there, slot, lambda b: _keep_if_new(home, version, b))
    except SomethingElse:
        return
    slot.unlink(missing_ok=True)


def _keep_if_new(home: Home, near: Version, data: bytes) -> None:
    if all(v.sha256 != sha256(data) for v in home.versions(near.file)):
        home.add(near.file, data, by=(OUTSIDE,), unused=True, note=TOO_LATE)


def tidy(home: Home) -> None:
    """Delete what was swapped out, unless a program still wrote to it afterwards."""
    slots = list(home.path.glob("*.swap"))
    if not slots:
        return
    versions = {version.id: version for version in home.versions()}
    for slot in slots:
        version = versions.get(slot.stem)
        if version is None or version.time + LATE > time.time_ns():
            continue
        try:
            data = slot.read_bytes()
            if sha256(data) != version.replaces:
                _keep_if_new(home, version, data)
            slot.unlink()
        except OSError:
            continue  # Someone still has it open. Next time, then.


def clean_up(home: Home, now: int | None = None) -> None:
    """Once a day, drop most of the versions that are older than a few days."""
    now = now or time.time_ns()
    done = home.path / "cleaned"
    if done.exists() and abs(now - done.stat().st_mtime_ns) < DAY:
        return
    done.touch()
    versions = home.versions()
    # By id, because a file can have another name since.
    files = {version.id: version.file for version in versions}
    used_elsewhere = {
        made.id
        for version in versions
        for made in version.made_from or ()
        if files.get(made.id) not in {None, version.file}
    }
    for name in {version.file for version in versions}:
        used = home.of(name)
        last_of_day = {_day(version.time): version.id for version in used}
        # `changes_in` compares with what a script saved last.
        last_by = {v.author: v.id for v in used if v.author}
        stay = {version.id for version in used[-ALWAYS_KEEP:]}
        stay |= {*last_of_day.values(), *last_by.values()} | used_elsewhere
        stay |= {v.id for v in used if v.called or v.time > now - KEEP_ALL}
        _drop(home, used, stay)
    _drop_contents(home, now)


def _day(moment: int) -> str:
    return datetime.fromtimestamp(moment / 10**9).date().isoformat()


def _drop(home: Home, versions: list[Version], stay: set[str]) -> None:
    """Take versions out. The next one that stays then says what all of them did."""
    going: list[Version] = []
    gone: list[Version] = []
    sources: dict[str, tuple[Source, ...]] = {}
    before: Version | None = None
    for version in versions:
        made_from = version.made_from
        if made_from is not None:
            links = (s for m in made_from for s in sources.get(m.id, (m,)))
            made_from = tuple(dict.fromkeys(links))
        if version.id not in stay:
            previous = (source(before),) if before else ()
            sources[version.id] = made_from if made_from is not None else previous
            going.append(version)
            continue
        if going:
            data = [home.contents(v.sha256) if v else None for v in (before, version)]
            said = sentences(data[0], data[1]) if data[0] and data[1] else ()
            ids = (id for v in (*going, version) for id in v.save_ids)
            nothing: dict[str, str] = {}
            news = {
                "made_from": made_from,
                "by": authors([*going, version]),
                "saved_by": version.author,
                "changes": tuple(said),
                "note": "",
                "sides": None,
                "save_ids": tuple(dict.fromkeys(ids)),
                "sent": "",
                "no_effect": nothing,
            }
            home.write(version.model_copy(update=news))
            gone += going
            going = []
        before = version
    for version in gone:
        home.note(version).unlink(missing_ok=True)


def _drop_contents(home: Home, now: int) -> None:
    """Delete contents that no version needs any more."""
    notes = len(list(home.path.glob(f"*{NOTE}")))
    versions = home.versions()
    if notes != len(versions) or list(home.path.glob(f"*{UNDER_WAY}")):
        return  # One can't be read, so there is no telling what it needs.
    needed = {version.sha256[:16] for version in versions}
    for version in versions:
        if sides := version.sides:
            needed |= {sha[:16] for sha in (sides.base, sides.ours, sides.theirs)}
    for path in home.path.glob(f"*{SUFFIX}"):
        is_old = path.stat().st_mtime_ns < now - DAY
        if path.name.removesuffix(SUFFIX)[-16:] not in needed and is_old:
            path.unlink()


def keep(seen: Seen) -> Version | None:
    """Keep a version that another file was made from. None if that can't be done."""
    home = Home(seen.path.parent)
    if not home.make():
        return None
    with home.locked():
        recover(home)
        return home.add_seen(seen)
