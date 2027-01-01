"""What the page's window for picking a file shows: one folder at a time.

It only tells the names of folders and of `.ecad.json` files, or of pictures in the
window that saves one. Nothing here says whether there are other files, or what is in
one.
"""

import asyncio
import os
import re
import stat
import sys
import threading
import time
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path

from everydaycad.folder import is_allowed

MOST = 1000  # folders, and as many files, as nobody looks through more
LONGEST = 5  # seconds to go through a huge folder
LONGEST_PATH = 32_000  # characters, about what Windows can have
PATIENCE = 10  # seconds to wait for a drive that doesn't answer
MOST_WAITING = 64  # So a drive that is gone doesn't collect threads without end.


class NoAnswer(OSError):
    """A drive that is asleep or gone can keep a program waiting for minutes."""

    def __init__(self) -> None:
        super().__init__(None, "it takes too long to answer")


_waiting = threading.BoundedSemaphore(MOST_WAITING)


async def aside[R](work: Callable[[], R], patience: float | None = None) -> R:
    """Do this in a thread of its own. One that is stuck then never takes the place of
    saving and the like, and never keeps the server from stopping."""
    if not _waiting.acquire(blocking=False):
        raise NoAnswer
    loop = asyncio.get_running_loop()
    done = loop.create_future()

    def tell(result: R | None, error: BaseException | None) -> None:
        if done.done():
            return
        if error:
            done.set_exception(error)
        else:
            done.set_result(result)

    def carry_out() -> None:
        result, problem = None, None
        try:
            result = work()
        except Exception as error:
            problem = error
        finally:
            _waiting.release()
        with suppress(RuntimeError):  # The server can have stopped.
            loop.call_soon_threadsafe(tell, result, problem)

    threading.Thread(target=carry_out, daemon=True).start()
    try:
        return await asyncio.wait_for(done, patience or PATIENCE)
    except TimeoutError:
        raise NoAnswer from None


def path_from(text: str) -> Path | None:
    """The full path that this means, or None if it isn't one."""
    if len(text) > LONGEST_PATH:
        return None
    # Windows has names for devices that look like this.
    if "\0" in text or text.replace("/", "\\").startswith(("\\\\?\\", "\\\\.\\")):
        return None
    try:
        path = Path(text).expanduser()
    except RuntimeError:
        return None
    return Path(os.path.normpath(path)) if path.is_absolute() else None


@dataclass(frozen=True)
class Listing:
    folders: list[str]
    files: list[str]
    is_cut: bool
    """Whether there is more than this."""


def list_folder(folder: Path, is_listed: Callable[[str], bool] = is_allowed) -> Listing:
    """Hidden ones are left out, but can still be typed."""
    folders: list[str] = []
    files: list[str] = []
    end = time.monotonic() + LONGEST
    is_cut = False
    with os.scandir(folder) as entries:
        for entry in entries:
            if time.monotonic() > end:
                is_cut = True
                break
            try:
                if not entry.name.isprintable() or _is_hidden(entry):
                    continue
                if entry.is_dir():
                    folders.append(entry.name)
                elif is_listed(entry.name) and entry.is_file(follow_symlinks=False):
                    files.append(entry.name)
            except OSError:  # It is just gone, or not for this user.
                continue
    for names in (folders, files):
        names.sort(key=str.casefold)
        is_cut = is_cut or len(names) > MOST
        del names[MOST:]
    return Listing(folders, files, is_cut)


def _is_hidden(entry: "os.DirEntry[str]") -> bool:
    if entry.name.startswith("."):
        return True
    if sys.platform == "win32":
        attributes = entry.stat(follow_symlinks=False).st_file_attributes
        return bool(attributes & stat.FILE_ATTRIBUTE_HIDDEN)
    return False


def usual_places() -> list[tuple[str, Path]]:
    """Where people keep their files, by what to call each."""
    home = Path.home()
    documents = _documents(home)
    named = [("EverydayCAD", documents / "EverydayCAD")]
    if documents != home:  # On Linux it can be the home folder itself.
        named += [("Documents", documents)]
    named += [("Home", home)]
    places = [(name, path) for name, path in named if path.is_dir()]
    if sys.platform == "win32":  # Without looking at them, as one can be slow.
        places += [(drive.rstrip("\\"), Path(drive)) for drive in os.listdrives()]
    else:
        places += [("Computer", Path("/"))]
    # Each only once, as Documents can be a whole drive.
    return list({path: (name, path) for name, path in reversed(places)}.values())[::-1]


def _documents(home: Path) -> Path:
    """The same one as `documentsFolder` in `web/launcher/folder.ts`."""
    if own := os.environ.get("EVERYDAYCAD_DOCUMENTS"):
        return Path(own).absolute()
    if sys.platform == "win32":
        import ctypes

        found = ctypes.create_unicode_buffer(260)
        personal = 5
        ctypes.windll.shell32.SHGetFolderPathW(None, personal, None, 0, found)
        return Path(found.value) if found.value else home / "Documents"
    config = Path(os.environ.get("XDG_CONFIG_HOME", ""))
    if not config.is_absolute():
        config = home / ".config"
    text = ""
    with suppress(OSError, ValueError):
        text = (config / "user-dirs.dirs").read_text("utf-8")
    found = re.search(r'^\s*XDG_DOCUMENTS_DIR="(.*)"', text, re.MULTILINE)
    named = re.sub(r"\\(.)", r"\1", found[1]) if found else ""
    if named == "$HOME" or named.startswith("$HOME/"):
        named = str(home) + named.removeprefix("$HOME")
    folder = Path(named)
    return folder if folder.is_absolute() and folder.is_dir() else home
