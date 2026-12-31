"""For all tests: keep them quick. What they may take is in `test-budget.json`."""

import functools
import os
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from threadpoolctl import threadpool_limits

import everydaycad as ecad
from everydaycad import disk
from everydaycad.memory import Memory


def do_not_wait(fd: object) -> None: ...


# Waiting for the disk takes most of the time of a test that saves, and more so on
# Windows. No test can see the difference, as that takes a power cut.
os.fsync = do_not_wait

# Several of these run side by side. The threads of the maths library then wait for each
# other, and the matrices are too small to gain from them.
threadpool_limits(1)


@pytest.fixture(scope="module", autouse=True)
def shared_memory() -> Iterator[None]:
    """What is the same in several tests of a file is only built once, as in the app.

    `test_memory.py` tests that this gives the same as building it again. A file where
    all has to be built each time has a fixture of its own with this name.
    """
    memory, start = Memory(), ecad.Model.__init__

    @functools.wraps(start)
    def with_memory(self: ecad.Model, *args: Any, **more: Any) -> None:
        start(self, *args, **more)
        if self._memory is None:
            self._memory = memory

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(ecad.Model, "__init__", with_memory)
        yield


@pytest.fixture
def nobody_else_saves(monkeypatch: pytest.MonkeyPatch) -> None:
    """For tests that save many new files. On Windows, looking for one that isn't there
    waits a bit, as another program may be swapping it."""

    def read(path: Path) -> bytes:
        return disk.patiently(path.read_bytes)

    monkeypatch.setattr(disk, "read", read)


@pytest.fixture
def small_pictures(monkeypatch: pytest.MonkeyPatch) -> None:
    """For tests that only need the pictures to be there, as large ones take seconds."""
    picture = ecad.Model.picture

    def small(model: ecad.Model, *args: Any, **more: Any) -> Path:
        more["size"] = (320, 240)
        return picture(model, *args[:2], **more)

    monkeypatch.setattr(ecad.Model, "picture", small)
