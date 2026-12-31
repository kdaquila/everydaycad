"""Says what to install when Linux lacks what the CAD libraries need.

Any Linux with a desktop has these. A server or a container may not, and then Python
only says that it can't open the first one.
"""

import ctypes
import os
import platform
import sys
from collections.abc import Sequence
from contextlib import suppress
from importlib.abc import MetaPathFinder
from importlib.machinery import ModuleSpec, PathFinder
from types import ModuleType
from typing import override

NEEDED = ("libGL.so.1", "libX11.so.6", "libexpat.so.1")
COMMANDS = {
    # A new container has no list of packages yet, and finds nothing without one.
    "debian": "{0}apt update && {0}apt install libgl1 libx11-6 libexpat1",
    "fedora": "{0}dnf install mesa-libGL libX11 expat",
}


class MissingLibraries(ImportError):
    """The CAD libraries can't load, as this Linux lacks some that they need."""


def explained(error: ImportError) -> MissingLibraries | None:
    """The same in plain words, if it is about one of those. Otherwise nothing."""
    cause: BaseException | None = error
    while cause:
        if isinstance(cause, MissingLibraries):
            return cause
        first = str(cause).partition(": cannot open shared object file")[0]
        if first in NEEDED and first != str(cause):
            return _in_words(first)
        # The CAD libraries only say that they couldn't start, because of the real one.
        cause = cause.__cause__
    return None


def _in_words(first: str) -> MissingLibraries:
    # Python stops at the first one, so look for the others too.
    missing = [name for name in NEEDED if name == first or not _is_there(name)]
    message = (
        "The CAD libraries need some system libraries that aren't on this computer: "
        f"{', '.join(missing)}."
    )
    if command := _command():
        return MissingLibraries(
            f"{message} Install them with this command, then start again:"
            f"\n\n  {command}\n"
        )
    return MissingLibraries(
        f"{message} Install the packages of your Linux that have them, "
        "then start again."
    )


def _is_there(name: str) -> bool:
    try:
        ctypes.CDLL(name)
    except OSError:
        return False
    return True


def _command() -> str | None:
    try:
        system = platform.freedesktop_os_release()
    except OSError:
        return None
    # Ubuntu, for one, says that it is like Debian.
    for name in (system["ID"], *system.get("ID_LIKE", "").split()):
        if name in COMMANDS:
            return COMMANDS[name].format("" if _is_root() else "sudo ")
    return None


def _is_root() -> bool:
    """Mostly in a container, which often has no `sudo`."""
    if sys.platform != "win32":
        return os.geteuid() == 0
    return False


class _Explainer(MetaPathFinder):
    """Many modules load the CAD libraries, each when it is first needed. So this is
    where Python looks for them, rather than in all of those."""

    @override
    def find_spec(
        self,
        fullname: str,
        path: Sequence[str] | None,
        target: ModuleType | None = None,
    ) -> ModuleSpec | None:
        if fullname.partition(".")[0] not in {"build123d", "nanocct"}:
            return None
        spec = PathFinder.find_spec(fullname, path, target)
        if spec is None or spec.loader is None:
            return spec
        load = spec.loader.exec_module

        def load_or_explain(module: ModuleType) -> None:
            try:
                load(module)
            except ImportError as error:
                if missing := explained(error):
                    raise missing from None
                raise

        with suppress(AttributeError):  # Then it says what Python says.
            setattr(spec.loader, "exec_module", load_or_explain)  # noqa: B010
        return spec


def explain_missing() -> None:
    """From now on, for whatever loads the CAD libraries."""
    if not any(isinstance(finder, _Explainer) for finder in sys.meta_path):
        sys.meta_path.insert(0, _Explainer())
