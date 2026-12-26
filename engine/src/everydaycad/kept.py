"""Keeps the versions that copies were made from.

The app saves over the file it has open, so by the time someone asks what changed, the
version a copy came from is gone from the folder. `Model.save` puts it, and the version
it wrote, in a hidden folder called `.everydaycad` beside the files. Deleting that
folder is safe: the files still open, but can't be compared with those versions.
"""

import ctypes
import hashlib
import os
import re
import sys
from pathlib import Path
from uuid import uuid4

from everydaycad.format import patiently
from everydaycad.format_types import BasedOn

SUFFIX = ".ecad.json"
FOLDER = ".everydaycad"


def keep(folder: Path, name: str, data: bytes) -> None:
    """Keep these contents of the file called `name`, as its latest version."""
    home = folder / FOLDER
    if not home.exists():
        home.mkdir(exist_ok=True)
        (home / ".gitignore").write_text("*\n")
        if sys.platform == "win32":  # elsewhere, the dot is enough
            hidden = 2
            ctypes.windll.kernel32.SetFileAttributesW(str(home), hidden)
    sha256 = hashlib.sha256(data).hexdigest()
    target = home / f"{name.removesuffix(SUFFIX)}.{sha256[:16]}{SUFFIX}"
    if target.exists():
        patiently(lambda: os.utime(target))  # `latest` goes by the time
        return
    partial = home / f"{uuid4().hex}.partial"
    try:
        partial.write_bytes(data)
        patiently(lambda: os.replace(partial, target))
    finally:
        partial.unlink(missing_ok=True)


def find(folder: Path, version: BasedOn) -> bytes | None:
    """The version that `based_on` names, if it is still in this folder."""
    kept = (folder / FOLDER).glob(f"*.{version.sha256[:16]}{SUFFIX}")
    for path in (folder / version.file, *kept):
        if path.is_file():
            data = patiently(path.read_bytes)
            if hashlib.sha256(data).hexdigest() == version.sha256:
                return data
    return None


def latest(path: Path) -> bytes | None:
    """The version of this file that was kept last."""
    stem = re.escape(os.path.normcase(path.name.removesuffix(SUFFIX)))
    name = re.compile(rf"{stem}\.[0-9a-f]{{16}}{re.escape(SUFFIX)}")
    kept = [
        path
        for path in (path.parent / FOLDER).glob(f"*{SUFFIX}")
        if name.fullmatch(os.path.normcase(path.name))
    ]
    if not kept:
        return None
    return patiently(max(kept, key=lambda path: path.stat().st_mtime_ns).read_bytes)
