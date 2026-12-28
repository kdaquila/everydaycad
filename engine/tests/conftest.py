"""For all tests: keep them quick. What they may take is in `test-budget.json`."""

import os
from pathlib import Path
from typing import Any

import pytest

import everydaycad as ecad


def do_not_wait(fd: object) -> None: ...


# Waiting for the disk takes most of the time of a test that saves, and more so on
# Windows. No test can see the difference, as that takes a power cut.
os.fsync = do_not_wait


@pytest.fixture
def small_pictures(monkeypatch: pytest.MonkeyPatch) -> None:
    """For tests that only need the pictures to be there, as large ones take seconds."""
    picture = ecad.Model.picture

    def small(model: ecad.Model, *args: Any, **more: Any) -> Path:
        more["size"] = (320, 240)
        return picture(model, *args[:2], **more)

    monkeypatch.setattr(ecad.Model, "picture", small)
