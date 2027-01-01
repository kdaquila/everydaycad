"""What the tests of the server start their CAD engine with.

An engine is a new process, which loads the file that has this. So it is apart from the
tests: theirs takes seconds to load, with the CAD libraries, also for an engine that
never gets to those.
"""

import os
import time
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from everydaycad.system_libraries import MissingLibraries

if TYPE_CHECKING:
    from everydaycad.format_types import EcadFile
    from everydaycad.rebuild import Rebuild


def slow_to_load() -> None:
    time.sleep(1)


def broken() -> None:
    raise ImportError("no such library")


def lacking() -> None:
    raise MissingLibraries("Install them with this command")


CRASHES, NEVER_ENDS, STUCK, SLOW, STOPPABLE = 666, 777, 888, 999, 85


def strange_engine() -> None:
    """The real one, with some widths that go wrong."""
    from everydaycad import rebuild as module

    real = module.rebuild

    def strange(
        file: "EcadFile",
        is_outdated: Callable[[], bool] = lambda: False,
        *others: Any,
        **more: Any,
    ) -> "Rebuild":
        width = file.variables[0].value if file.variables else None
        if width in (CRASHES, CRASHES + 1):
            time.sleep(1)
            os._exit(3)
        while width == STUCK:  # as one endless step would be, which asks nobody
            time.sleep(0.05)
        if width == SLOW:
            time.sleep(1)
        end = time.monotonic() + (0.6 if width == STOPPABLE else 0)
        while width == NEVER_ENDS or time.monotonic() < end:
            if is_outdated():
                raise module.Outdated
            sum(range(100_000))  # busy, as Open CASCADE would be
        return real(file, is_outdated, *others, **more)

    module.rebuild = strange
