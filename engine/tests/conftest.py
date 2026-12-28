"""For all tests: keep them quick. What they may take is in `test-budget.json`."""

import os


def do_not_wait(fd: object) -> None: ...


# Waiting for the disk takes most of the time of a test that saves, and more so on
# Windows. No test can see the difference, as that takes a power cut.
os.fsync = do_not_wait
