"""Shows which scripts have a file open, so that the app can say so.

`ecad.open` leaves a small marker in the folder of the history. The script holds it
through the operating system, which lets go when the script ends, however it ends. This
is only a hint: nothing waits for it, and trouble with it never stops a script.
docs/shared-file.md says more.
"""

import ctypes
import errno
import json
import math
import os
import sys
import time
from contextlib import suppress
from pathlib import Path
from uuid import uuid4

from pydantic import BaseModel, ValidationError

from everydaycad.kept import Author, Home, same_name

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl

FOLDER = "open"
LINGER = 60  # seconds. An agent runs one script after another.
MOST_HELD = 20  # by one script, as each takes a file handle.
HELD_AT = 1 << 20
"""Which byte is held. Windows lets nobody read that one, so it is past the contents."""


class Marker(BaseModel, frozen=True):
    file: str
    by: str = ""


# In the script


_held: dict[Path, tuple[str, int, Path]] = {}
"""For each file that this script opened: its name for itself, and what it holds."""


def mark(path: Path, by: str) -> None:
    """Say that this script has a file open, until it ends."""
    path = path.absolute()
    before = _held.get(path)
    if before and by in {"", before[0]}:
        return
    with suppress(OSError):
        home = Home(path.parent)
        if not home.make():
            return
        folder = home.path / FOLDER
        folder.mkdir(exist_ok=True)
        _clean_up(folder)
        marker = folder / f"{uuid4().hex}.json"
        handle = _create(marker)
        try:
            _hold(handle)
            # Only now, so whatever has contents was held.
            os.write(handle, json.dumps({"file": path.name, "by": by}).encode())
        except BaseException:
            _let_go((by, handle, marker))
            raise
        _held[path] = by, handle, marker
        if before:  # It has said its name since.
            _let_go(before)
        while len(_held) > MOST_HELD:
            _let_go(_held.pop(next(iter(_held))))


def _let_go(held: tuple[str, int, Path]) -> None:
    _, handle, marker = held
    os.close(handle)
    with suppress(OSError):
        marker.unlink()


def _clean_up(folder: Path) -> None:
    """Delete what scripts left that ended a while ago."""
    for marker in folder.glob("*.json"):
        with suppress(OSError):
            is_old = marker.stat().st_mtime < time.time() - LINGER
            if is_old and not _is_held(marker):
                marker.unlink()


def _hold(handle: int) -> None:
    """Raises an OSError if another program holds it."""
    if sys.platform == "win32":
        os.lseek(handle, HELD_AT, os.SEEK_SET)
        msvcrt.locking(handle, msvcrt.LK_NBLCK, 1)
        os.lseek(handle, 0, os.SEEK_SET)
    else:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)


def _is_held(marker: Path) -> bool:
    handle = os.open(marker, os.O_RDWR)
    try:
        _hold(handle)
    except OSError as error:
        if error.errno in {errno.EACCES, errno.EAGAIN, errno.EDEADLK}:
            return True
        raise
    finally:
        os.close(handle)
    return False


if sys.platform == "win32":
    _kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    _kernel.CreateFileW.restype = ctypes.c_void_p

    def _create(path: Path) -> int:
        """Unlike with `os.open`, others can delete it while it is open. A script may
        work in a temporary folder, and delete that before it ends."""
        read_and_write, share_all, only_new, normal = 0xC0000000, 7, 1, 0x80
        handle = _kernel.CreateFileW(
            str(path), read_and_write, share_all, None, only_new, normal, None
        )
        if handle == ctypes.c_void_p(-1).value:
            raise ctypes.WinError(ctypes.get_last_error())
        return msvcrt.open_osfhandle(handle, os.O_RDWR)

else:

    def _create(path: Path) -> int:
        return os.open(path, os.O_RDWR | os.O_CREAT | os.O_EXCL, 0o666)


# In the app


class _Script:
    """One that has a file open, or had."""

    def __init__(self, marker: Marker) -> None:
        self.file = marker.file
        self.author = Author(kind="script", name=marker.by)
        self.ended: float | None = None


class Scripts:
    """The scripts that work in one folder. Use it from one thread at a time."""

    def __init__(self, home: Home) -> None:
        self._folder = home.path / FOLDER
        self._scripts: dict[str, _Script] = {}
        self._looked = -math.inf

    def look(self) -> None:
        """See who came, and who ended since the last time."""
        try:
            names = {entry.name for entry in os.scandir(self._folder)}
        except OSError:  # Mostly because no script was ever here.
            names = set[str]()
        now = time.monotonic()
        # It ended after the last look. That can be long ago, if no page was open.
        last, self._looked = self._looked, now
        for name in names:
            script = self._scripts.get(name)
            is_new = script is None
            if script and script.ended is not None:
                continue
            marker = self._folder / name
            try:
                if script is None:
                    found = Marker.model_validate_json(marker.read_bytes())
                    script = _Script(found)
                if not _is_held(marker):
                    # One that was never seen alive ended somewhere after it began.
                    age = abs(time.time() - marker.stat().st_mtime)
                    script.ended = now - age if is_new else last
            except (OSError, ValidationError):
                continue  # It is only just being made, or going. Next time, then.
            self._scripts[name] = script
        for name, script in list(self._scripts.items()):
            if name not in names:
                if script.ended is None:
                    script.ended = last
                elif script.ended < now - LINGER:
                    del self._scripts[name]

    def renamed(self, name: str, to: str) -> None:
        """A script goes on with a file that got another name, so it counts there."""
        for script in self._scripts.values():
            if same_name(script.file, name):
                script.file = to

    def on(self, file: str) -> tuple[tuple[Author, ...], bool]:
        """Who has a file open, and whether that is over. Nobody if it is for long."""
        here = [each for each in self._scripts.values() if same_name(each.file, file)]
        if now := [each.author for each in here if each.ended is None]:
            return tuple(sorted(set(now), key=str)), False
        since = time.monotonic() - LINGER
        last = [each for each in here if each.ended is not None and each.ended > since]
        if not last:
            return (), True
        # Only who was the last, as those before it may have ended long ago.
        newest = max(last, key=lambda each: each.ended or 0)
        return (newest.author,), True
