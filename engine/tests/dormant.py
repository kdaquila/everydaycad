"""For tests that run many times, such as with random numbers. Only some of the runs are
awake. The others wait until someone asks for them: `npm run dormant`."""

from collections.abc import Collection, Iterable
from typing import Any

import pytest


def dormant(*values: Any) -> Any:
    """One set of values for `parametrize` that is dormant."""
    return pytest.param(*values, marks=pytest.mark.dormant)


def only_awake(awake: Collection[int], every: Iterable[int]) -> list[Any]:
    return [it if it in awake else dormant(it) for it in every]
