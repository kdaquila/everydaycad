"""How long a job in a process of its own may take."""

import _thread
import subprocess
import sys
import time
from collections.abc import Generator
from pathlib import Path
from threading import Timer

import pytest

from everydaycad import helper
from everydaycad.helper import Budget, Helper, TookTooLong
from everydaycad.worked import Other

# Says its number, and then does as each job says.
SCRIPT = """
import json, os, sys, time
def send(header):
    print(json.dumps({**header, "size": 0}), flush=True)
send({"pid": os.getpid()})
while line := sys.stdin.buffer.readline():
    job = json.loads(line)
    end = time.monotonic() + job.get("sleeps", 0)
    while time.monotonic() < end:
        time.sleep(0.01)
    end = time.process_time() + job.get("works", 0)
    while time.process_time() < end:
        pass
    if job.get("crashes"):
        os._exit(1)
    send({"pid": os.getpid(), "seconds": job["seconds"]})
"""


@pytest.fixture
def asked(tmp_path: Path) -> Generator[Helper]:
    script = tmp_path / "script.py"
    script.write_text(SCRIPT, encoding="utf-8")
    made = Helper(str(script), "helps the tests")
    made.ask({"seconds": 60}, b"")  # so that it is there
    yield made
    made.stop()


def test_waiting_for_the_computer_does_not_count(asked: Helper):
    # It is there for much longer than it may work, as on a busy computer.
    reply, _ = asked.ask({"sleeps": 0.6, "seconds": 0.2}, b"")
    assert reply["seconds"] > 0.2 * helper.BUSY  # when it stops by itself
    assert asked.worked < 0.2


def test_working_for_too_long_is_stopped(asked: Helper):
    pid = asked.ask({"seconds": 60}, b"")[0]["pid"]
    with pytest.raises(TookTooLong) as caught:
        asked.ask({"works": 60, "seconds": 0.2}, b"")
    assert not caught.value.was_busy
    assert asked.worked >= 0.2
    assert asked.ask({"seconds": 60}, b"")[0]["pid"] != pid  # The next one works.


def test_waiting_forever_is_stopped_too(asked: Helper, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(helper, "BUSY", 2)
    with pytest.raises(TookTooLong) as caught:
        asked.ask({"sleeps": 60, "seconds": 0.2}, b"")
    assert caught.value.was_busy


def test_ctrl_c_is_heard_right_away(asked: Helper):
    # A blocked read isn't left for it on Windows.
    Timer(0.3, _thread.interrupt_main).start()
    start = time.monotonic()
    with pytest.raises(KeyboardInterrupt):
        asked.ask({"sleeps": 60, "seconds": 60}, b"")
    assert time.monotonic() - start < 5
    asked.ask({"seconds": 60}, b"")  # It doesn't get the reply of the other one.


class Unwanted(Exception):
    pass


def no_longer() -> None:
    raise Unwanted


def test_what_nobody_wants_any_more_is_stopped(asked: Helper):
    start = time.monotonic()
    with pytest.raises(Unwanted):
        asked.ask({"sleeps": 60, "seconds": 60}, b"", no_longer)
    assert time.monotonic() - start < 5
    asked.ask({"seconds": 60}, b"")  # It doesn't get the reply of the other one.


def test_what_is_over_soon_goes_on(asked: Helper, monkeypatch: pytest.MonkeyPatch):
    # Starting the process again would take longer.
    monkeypatch.setattr(helper, "GRACE", 30)
    pid = asked.ask({"seconds": 60}, b"")[0]["pid"]
    job = {"sleeps": 0.4, "seconds": 60}
    with pytest.raises(Unwanted):
        asked.ask(job, b"", no_longer)
    assert asked.ask({"seconds": 60}, b"")[0]["pid"] == pid


def test_a_crash_is_no_lack_of_time(asked: Helper):
    with pytest.raises(EOFError):
        asked.ask({"sleeps": 0.3, "crashes": True, "seconds": 0.1}, b"")
    assert asked.worked < 5


def test_a_budget_goes_by_the_work(asked: Helper, monkeypatch: pytest.MonkeyPatch):
    now = 100.0
    monkeypatch.setattr(helper, "monotonic", lambda: now)
    asked.worked = 7
    budget = Budget(asked, 4)
    now += 4 * helper.BUSY - 1
    asked.worked += 3
    assert not budget.is_spent
    asked.worked += 1
    assert budget.is_spent
    asked.worked -= 1
    now += 1
    assert budget.is_spent


@pytest.mark.skipif(sys.platform != "win32", reason="Linux does it as below.")
def test_it_ends_with_the_one_that_started_it(tmp_path: Path):
    script = tmp_path / "script.py"
    script.write_text(SCRIPT, encoding="utf-8")
    starts = f"""
from everydaycad.helper import Helper
made = Helper({str(script)!r}, "helps")
print(made.ask({{"seconds": 60}}, b"")[0]["pid"], flush=True)
made.ask({{"works": 60, "seconds": 60}}, b"")
"""
    engine = subprocess.Popen([sys.executable, "-c", starts], stdout=subprocess.PIPE)
    assert engine.stdout
    other = Other(int(engine.stdout.readline()))
    engine.kill()
    engine.wait()
    engine.stdout.close()
    time.sleep(0.5)
    worked = other.worked()
    time.sleep(0.3)
    assert other.worked() == worked
    other.close()


@pytest.mark.skipif(sys.platform == "win32", reason="Windows does it as above.")
def test_the_system_ends_it_if_nobody_else_does():
    busy = subprocess.Popen([sys.executable, "-c", "while True: pass"])
    other = Other(busy.pid)
    other.end_after(0.5)
    assert busy.wait(timeout=30) < 0
    assert other.worked() < 10
    other.close()
