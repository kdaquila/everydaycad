"""The system's own window to pick a file with.

The server runs this as a program of its own, as such a window needs a main thread, and
has to be closed when nobody waits for it any more. It prints the path as JSON, or null
if the window was closed without picking anything. It ends with `NO_WINDOW` if this
computer can't show one.
"""

import asyncio
import json
import os
import shutil
import signal
import subprocess
import sys
from contextlib import suppress
from pathlib import Path
from subprocess import DEVNULL, PIPE

from everydaycad.kept import SUFFIX

NO_WINDOW = 3
TITLE = "Open a file from another folder"
KIND = "EverydayCAD files"


class NoWindow(Exception):
    """This computer has no such window, such as a Linux without a desktop."""


async def pick_file(start: Path) -> Path | None:
    """The file that was picked. Cancel this to close the window."""
    is_windows = sys.platform == "win32"
    process = await asyncio.create_subprocess_exec(
        *(sys.executable, "-I", "-m", "everydaycad.pick_file", str(start)),
        stdin=DEVNULL,
        stdout=PIPE,
        stderr=DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW if is_windows else 0,
        start_new_session=not is_windows,
    )
    try:
        out, _ = await process.communicate()
    finally:
        if process.returncode is None:
            _stop(process)
    try:
        found = json.loads(out) if process.returncode == 0 else 0
    except ValueError:
        found = 0
    if found is None:
        return None
    if not isinstance(found, str):
        raise NoWindow
    return Path(found)


def _stop(process: asyncio.subprocess.Process) -> None:
    with suppress(ProcessLookupError):
        if sys.platform == "win32":
            process.kill()
        else:  # On Linux the window can be a program that this one started.
            os.killpg(process.pid, signal.SIGKILL)


# In the other program


def ask(start: str) -> str | None:
    if sys.platform == "win32":
        return ask_with_tk(start)
    if not os.environ.get("DISPLAY") and not os.environ.get("WAYLAND_DISPLAY"):
        raise NoWindow
    folder = os.path.join(start, "")
    zenity = ["zenity", "--file-selection", f"--title={TITLE}"]
    zenity += [f"--filename={folder}", f"--file-filter={KIND} | *{SUFFIX}"]
    kdialog = ["kdialog", "--title", TITLE, "--getopenfilename", folder]
    kdialog += [f"{KIND} (*{SUFFIX})"]
    programs = [zenity, kdialog]
    if "KDE" in os.environ.get("XDG_CURRENT_DESKTOP", ""):
        programs.reverse()
    for command in programs:
        if not shutil.which(command[0]):
            continue
        done = subprocess.run(command, capture_output=True, check=False)
        if done.returncode == 0:
            return os.fsdecode(done.stdout.removesuffix(b"\n")) or None
        # Both also end with 1 if they can't show anything.
        if done.returncode == 1 and b"open display" not in done.stderr:
            return None
    return ask_with_tk(start)


def ask_with_tk(start: str) -> str | None:
    """On Windows this is the normal window. On Linux it is plain, but needs no more."""
    try:
        import tkinter
        from tkinter import filedialog
    except ImportError:
        raise NoWindow from None
    if sys.platform == "win32":
        import ctypes

        with suppress(OSError, AttributeError):  # Or it is blurry on a sharp screen.
            ctypes.windll.shcore.SetProcessDpiAwareness(1)
    try:
        root = tkinter.Tk()
        root.withdraw()
        # Or it opens behind the browser, as Windows only lets the program in front put
        # another window there.
        root.attributes("-topmost", True)
        kinds = [(KIND, f"*{SUFFIX}")]
        found = filedialog.askopenfilename(
            parent=root, title=TITLE, initialdir=start, filetypes=kinds
        )
    except tkinter.TclError:
        raise NoWindow from None
    return found or None


if __name__ == "__main__":
    try:
        print(json.dumps(ask(sys.argv[1])))
    except NoWindow:
        sys.exit(NO_WINDOW)
