"""One file that a person and scripts share: nothing either of them did gets lost.

Here the app is played by `app`, which saves the way the server does.
"""

import ctypes
import errno
import json
import multiprocessing
import os
import random
import shutil
import sys
import threading
import time
import warnings
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from multiprocessing.synchronize import Barrier
from pathlib import Path
from typing import Any

import pytest
from dormant import dormant
from test_versions import (
    EXAMPLES,
    Edit,
    Json,
    add_boss,
    dimension,
    drop,
    parsed,
    variable,
)

import everydaycad as ecad
from everydaycad import disk, format, kept, saving
from everydaycad.api import Extrude
from everydaycad.format_types import EcadFile, LeanPlace, Sketch
from everydaycad.kept import DAY, Author, Home, Version
from everydaycad.saving import Request, Saved

YOU = Author(kind="you")
CLAUDE = Author(kind="script", name="Claude")


@pytest.fixture
def path(tmp_path: Path) -> Path:
    path = tmp_path / "hinge.ecad.json"
    path.write_bytes((EXAMPLES / "two-plates.ecad.json").read_bytes())
    return path


def app(
    path: Path, *edits: Edit, base: EcadFile | None = None, **more: object
) -> Saved:
    """The person changes what they see, which is `base`, and the app saves it."""
    base = base or format.read(path)[0]
    raw: Json = json.loads(format.to_text(base))
    for edit in edits:
        edit(raw)
    fields = {"clash": "theirs", **more}
    return saving.save(Request(path, parsed(raw), YOU, base=base, **fields))  # type: ignore[arg-type]


def values(path: Path) -> dict[str, float | str]:
    return {v.name: v.value for v in format.read(path)[0].variables}


def history(path: Path) -> list[Version]:
    return Home(path.parent).versions(path.name)


def said(path: Path) -> list[tuple[str, str]]:
    return [
        (" and ".join(map(str, version.by)), " ".join(version.changes))
        for version in history(path)
    ]


def ages(path: Path, days: float) -> None:
    """Make every version older."""
    home = Home(path.parent)
    for version in home.versions():
        moment = version.time - int(days * DAY)
        home.write(version.model_copy(update={"time": moment}))
    (home.path / "cleaned").unlink(missing_ok=True)


# Taking turns, and working at the same moment


def test_taking_turns_leaves_one_file_and_says_who_did_what(path: Path):
    app(path, variable("length", 90))
    model = ecad.open(path)
    model.set_variable("pin", 8)
    assert model.save(by="Claude", note="Rounded up the pin.") == path
    app(path, variable("length", 60))
    model = ecad.open(path)
    model.set_variable("pin", 7)
    model.save()

    assert [p.name for p in path.parent.glob("*.json")] == [path.name]
    assert values(path) == {"length": 60, "pin": 7}
    assert said(path) == [
        ("", ""),  # what was there before
        ("you", "Variable length changed from 60 to 90 mm."),
        ("Claude", "Variable pin changed from 6 to 8 mm."),
        ("you", "Variable length changed from 90 to 60 mm."),
        ("a script", "Variable pin changed from 8 to 7 mm."),
    ]
    assert history(path)[2].note == "Rounded up the pin."


def test_what_the_person_changed_meanwhile_stays(path: Path):
    model = ecad.open(path)
    base = model.extrudes["base"]
    arm = model.sketches["arm-outline"]
    arm.set_dimension("d2", 80)
    app(path, variable("length", 90), add_boss)
    with pytest.warns(UserWarning, match="from 60 to 90 mm") as caught:
        model.save()
    assert "by the person in the app while you" in str(caught[0].message)
    assert values(path)["length"] == 90
    assert model.variables["length"] == 90
    assert "boss" in model.steps

    # What the script still holds is in the model, so it can go on.
    base.rename("Bottom")
    arm.set_dimension("d2", 85)
    app(path, drop("boss", "boss-outline"))
    with pytest.warns(UserWarning, match="Removed"):
        model.save()
    last = ecad.open(path)
    assert last.extrudes["base"].name == "Bottom"
    assert last.sketches["arm-outline"].dimensions["d2"] == 85
    assert "boss" not in last.steps  # undone work doesn't come back
    assert values(path)["length"] == 90


def test_a_thing_that_someone_removed_can_not_be_changed_any_more(path: Path):
    app(path, add_boss)
    model = ecad.open(path)
    boss = model.sketches["boss-outline"]
    app(path, drop("boss", "boss-outline"))
    model.set_variable("pin", 8)
    with pytest.warns(UserWarning, match="Removed"):
        model.save()
    for change in (lambda: boss.circle(5), lambda: boss.rename("x"), boss.remove):
        with pytest.raises(ValueError, match="isn't in this model any more"):
            change()


def test_the_app_combines_too(path: Path):
    shown = format.read(path)[0]
    model = ecad.open(path)
    model.set_variable("pin", 8)
    model.save(by="Claude", note="Rounded up the pin.")
    saved = app(path, variable("length", 90), base=shown)
    assert values(path) == {"length": 90, "pin": 8}
    assert saved.came_in == ["Variable pin changed from 6 to 8 mm."]
    assert (saved.by, saved.note) == ((CLAUDE,), "Rounded up the pin.")
    assert saved.combined and not saved.clashes


def test_nothing_new_is_no_version(path: Path):
    app(path)
    ecad.open(path).save()
    assert history(path) == [] or len(history(path)) == 1


# Clashes


def test_a_clash_in_a_script_shows_both_and_saves_nothing(path: Path):
    model = ecad.open(path)
    model.set_variable("length", 80)
    app(path, variable("length", 90))
    before = path.read_bytes()
    with pytest.raises(ecad.ConflictError) as clash:
        model.save()
    assert "from 60 to 80 mm" in str(clash.value)
    assert "from 60 to 90 mm" in str(clash.value)
    assert path.read_bytes() == before
    assert history(path)[-1].unused  # but the script's version is kept

    with pytest.warns(UserWarning, match='you chose "theirs" for'):
        model.save(choose={"variables/length/value": "theirs"})
    assert values(path)["length"] == 90


def test_a_choice_is_only_for_what_was_shown(path: Path):
    """The key stays the same, but the person has moved on."""
    model = ecad.open(path)
    model.set_variable("length", 80)
    choose = {"variables/length/value": "ours"}
    app(path, variable("length", 90))
    with pytest.raises(ecad.ConflictError):  # It was never shown.
        model.save(choose=choose)  # type: ignore[arg-type]
    app(path, variable("length", 95))
    with pytest.raises(ecad.ConflictError, match="to 95 mm"):
        model.save(choose=choose)  # type: ignore[arg-type]
    model.save(choose=choose)  # type: ignore[arg-type]
    assert values(path)["length"] == 80


def test_running_the_script_again_does_not_skip_the_question(path: Path):
    def script(**more: object) -> None:
        model = ecad.open(path)
        model.set_variable("length", 80)
        model.save(by="Claude", **more)  # type: ignore[arg-type]

    model = ecad.open(path)
    model.set_variable("length", 80)
    app(path, variable("length", 90), variable("pin", 7))
    with pytest.raises(ecad.ConflictError):
        model.save(by="Claude")
    app(path, variable("pin", 8))

    with pytest.raises(ecad.ConflictError, match="to 90 mm"):
        script()
    assert values(path) == {"length": 90, "pin": 8}
    script(choose={"variables/length/value": "ours"})
    assert values(path) == {"length": 80, "pin": 8}
    app(path, variable("length", 70))
    script()  # Answered, so from now on this is just a change.
    assert values(path)["length"] == 80


def test_a_choice_about_nothing_is_refused(path: Path):
    model = ecad.open(path)
    model.set_variable("length", 80)
    with pytest.raises(ValueError, match="no conflict"):
        model.save(choose={"variables/length/value": "theirs"})
    assert values(path)["length"] == 60


def test_a_clash_in_the_app_leaves_the_file_and_keeps_the_rest(path: Path):
    shown = format.read(path)[0]
    model = ecad.open(path)
    model.set_variable("length", 80)
    model.save(by="Claude")
    saved = app(path, variable("length", 90), variable("pin", 8), base=shown)
    assert values(path) == {"length": 80, "pin": 8}
    [conflict] = saved.clashes
    assert conflict.key == "variables/length/value"
    [unused] = [version for version in history(path) if version.unused]
    contents = Home(path.parent).contents(unused.sha256)
    assert contents and b'"length", "value": 90' in contents

    # Using theirs after all, once the pin was put back meanwhile.
    app(path, variable("pin", 6))
    assert saved.mine
    saving.save(Request(path, saved.mine, YOU, base=saved.file, clash="theirs"))
    assert values(path) == {"length": 90, "pin": 6}


def test_things_that_are_there_twice_do_not_stop_the_app(path: Path):
    """Such a file can't be combined, but it can be saved."""

    def twice(raw: Json) -> None:
        raw["variables"].append({"name": "pin", "value": 1})

    app(path, twice)
    app(path, variable("length", 90))
    assert values(path)["length"] == 90
    shown = format.read(path)[0]
    app(path, variable("length", 70))
    with pytest.raises(saving.Unreadable, match="twice"):
        app(path, variable("length", 80), base=shown)
    assert values(path)["length"] == 70


# Saving again


def test_sending_a_save_again_has_no_effect(path: Path):
    shown = format.read(path)[0]
    app(path, variable("length", 90), base=shown, save_id="a")
    model = ecad.open(path)
    model.set_variable("length", 60)  # The agent undoes it.
    model.save()
    again = app(path, variable("length", 90), base=shown, save_id="a")
    assert values(path)["length"] == 60
    assert again.came_in == ["Variable length changed from 90 to 60 mm."]


def test_an_id_counts_only_for_the_same_contents(path: Path):
    app(path, variable("length", 90), save_id="2")
    app(path, variable("length", 70), save_id="2")
    assert values(path)["length"] == 70


def test_a_clash_is_told_again_when_the_first_reply_got_lost(path: Path):
    shown = format.read(path)[0]
    app(path, variable("length", 80))
    edits = (variable("length", 90), variable("pin", 8))
    app(path, *edits, base=shown, save_id="a")
    count = len(history(path))
    again = app(path, *edits, base=shown, save_id="a")
    assert [clash.key for clash in again.clashes] == ["variables/length/value"]
    assert again.mine and again.mine.variables[0].value == 90
    assert len(history(path)) == count


# Files that come and go


def test_a_deleted_file_is_only_made_again_on_purpose(path: Path):
    model = ecad.open(path)
    model.set_variable("pin", 8)
    shown = model.file.model_copy(deep=True)
    path.unlink()
    with pytest.raises(FileNotFoundError, match="nothing was saved"):
        model.save()
    with pytest.raises(saving.Gone):
        app(path, base=shown)
    assert not path.exists()
    app(path, base=shown, make=True)
    assert values(path)["pin"] == 8


def test_the_history_follows_a_new_name(path: Path):
    app(path, variable("length", 90))
    model = ecad.open(path)
    model.set_variable("pin", 8)
    lid = path.rename(path.with_name("lid.ecad.json"))
    with pytest.raises(FileNotFoundError):
        path.read_bytes()
    assert model.save() == lid
    assert not path.exists()
    assert values(lid) == {"length": 90, "pin": 8}
    assert len(history(lid)) == 3
    assert history(path) == []


def test_renaming_twice_takes_the_history_and_open_scripts_along(path: Path):
    app(path, variable("length", 90))
    model = ecad.open(path)
    model.set_variable("pin", 8)
    lid, cap = (path.with_name(f"{name}.ecad.json") for name in ("lid", "cap"))
    saving.rename(path, lid)
    saving.rename(lid, cap)
    assert not path.exists()
    assert not lid.exists()
    assert model.save() == cap
    assert values(cap) == {"length": 90, "pin": 8}
    assert len(history(cap)) == 3
    saving.rename(cap, path)  # Its own old name is free again.
    assert len(history(path)) == 3


def test_renaming_never_takes_the_place_of_another_file(path: Path):
    lid = path.with_name("lid.ecad.json")
    lid.write_text("mine")
    before = path.read_bytes()
    with pytest.raises(saving.Taken):
        saving.rename(path, lid)
    assert (lid.read_text(), path.read_bytes()) == ("mine", before)
    lid.unlink()

    app(path, variable("length", 90))
    lid.write_bytes(before)
    app(lid, variable("length", 70))
    lid.unlink()
    with pytest.raises(saving.HasHistory):  # Two histories would get mixed up.
        saving.rename(path, lid)
    assert values(path)["length"] == 90
    with pytest.raises(saving.Gone):
        saving.rename(lid, path.with_name("cap.ecad.json"))


def test_a_file_that_appears_while_renaming_is_not_replaced(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    lid, real = path.with_name("lid.ecad.json"), disk.move_to_free_name

    def late(file: Path, free: Path) -> None:
        lid.write_text("mine")
        real(file, free)

    monkeypatch.setattr(disk, "move_to_free_name", late)
    with pytest.raises(saving.Taken):
        saving.rename(path, lid)
    assert lid.read_text() == "mine"
    assert path.exists()


def test_a_change_right_before_renaming_goes_along(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    app(path, variable("length", 90))
    lid, real = path.with_name("lid.ecad.json"), disk.move_to_free_name

    def late(file: Path, free: Path) -> None:
        if free == lid:
            text = path.read_text(encoding="utf-8").replace("90", "91")
            path.write_text(text, encoding="utf-8")
        real(file, free)

    monkeypatch.setattr(disk, "move_to_free_name", late)
    saving.rename(path, lid)
    assert len(history(lid)) == 3
    assert history(lid)[-1].by == (kept.OUTSIDE,)
    assert history(path) == []


def test_renaming_a_file_that_was_replaced_by_the_same_contents(path: Path):
    app(path, variable("length", 90))
    data = path.read_bytes()
    other = path.with_name("other")
    other.write_bytes(data)
    os.replace(other, path)
    lid = path.with_name("lid.ecad.json")
    saving.rename(path, lid)
    assert len(history(lid)) == 2


@pytest.mark.parametrize(
    ("to", "is_error"),
    [
        dormant("lid.ecad.json", False),
        ("lid.ecad.json", True),
        dormant("Hinge.ecad.json", False),
    ],
)
def test_renaming_that_is_cut_off_anywhere_is_finished_later(
    path: Path,
    monkeypatch: pytest.MonkeyPatch,
    to: str,
    is_error: bool,
):
    """Stops before every single step on the disk, and after the last one."""
    folder = path.parent
    real = {
        "replace": disk.replace,
        "move_to_free_name": disk.move_to_free_name,
    }
    unlink = Path.unlink
    stopped = 0
    path = folder / "start" / path.name
    path.parent.mkdir()
    path.write_bytes((EXAMPLES / "two-plates.ecad.json").read_bytes())
    # An undo, so that the same contents are there twice, and one that is unused.
    app(path, variable("length", 90))
    app(path, variable("length", 60))
    Home(path.parent).add(path.name, b"late", unused=True)
    for steps in range(100):
        path = folder / str(steps) / path.name
        shutil.copytree(folder / "start", path.parent)
        model = ecad.open(path)
        model.set_variable("pin", 8)
        before = [version.id for version in history(path)]
        lid = path.with_name(to)
        left = [steps]

        def step(
            action: Callable[..., object], left: list[int] = left
        ) -> Callable[..., object]:
            def stop(*args: object, **more: object) -> object:
                left[0] -= 1
                if left[0] < 0:
                    raise OSError(errno.EIO, "The disk is gone") if is_error else Crash
                return action(*args, **more)

            return stop

        is_cut_off = False
        with monkeypatch.context() as patch:
            for name, action in real.items():
                patch.setattr(disk, name, step(action))
            patch.setattr(Path, "unlink", step(unlink))
            try:
                saving.rename(path, lid)
            except (Crash, OSError):
                is_cut_off = True
        stopped += is_cut_off or left[0] < 0

        names = [file.name for file in path.parent.glob("*.ecad.json")]
        assert names in ([path.name], [lid.name])
        now = path.with_name(names[0])
        assert [version.id for version in ecad.history(now)][::-1] == before
        assert not list((path.parent / kept.FOLDER).glob(f"*{kept.RENAMING}"))
        if now == lid and to == "lid.ecad.json":
            assert history(path) == []
        assert model.save() == now or os.path.samefile(path, now)
        assert values(now)["pin"] == 8
        saving.rename(now, path.with_name("cap.ecad.json"))
        saving.rename(path.with_name("cap.ecad.json"), path)
        assert len(history(path)) == len(before) + 1
        if left[0] >= 0:
            break
    else:
        pytest.fail("It never got to the end.")
    assert stopped > 3


def test_a_cut_off_renaming_takes_nothing_from_another_file(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    """It stopped before the file had its new name, and another one took that."""
    app(path, variable("length", 90))
    lid = path.with_name("lid.ecad.json")
    with monkeypatch.context() as patch:
        crash_at("rename", patch, after=False)
        with pytest.raises(Crash):
            saving.rename(path, lid)
    lid.write_text("mine")
    assert len(ecad.history(path)) == 2
    assert len(ecad.history(lid)) == 1
    path.unlink()
    assert len(ecad.history(path)) == 2


@pytest.mark.skipif(sys.platform == "win32", reason="Windows does it in one step")
def test_a_file_with_both_names_loses_the_old_one(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    app(path, variable("length", 90))
    lid = path.with_name("lid.ecad.json")

    def halfway(file: Path, free: Path) -> None:
        os.link(file, free)
        raise Crash

    with monkeypatch.context() as patch:
        patch.setattr(disk, "move_to_free_name", halfway)
        with pytest.raises(Crash):
            saving.rename(path, lid)
    assert len(ecad.history(lid)) == 2
    assert not path.exists()


def test_a_new_file_with_the_old_name_is_not_mistaken_for_it(path: Path):
    app(path, variable("length", 90))
    model = ecad.open(path)
    model.set_variable("pin", 8)
    shown = format.read(path)[0]
    lid = path.with_name("lid.ecad.json")
    saving.rename(path, lid)
    ecad.new("Something else").save(path)
    other = path.read_bytes()
    assert model.save() == lid
    assert app(path, variable("length", 70), base=shown).path == lid
    assert values(lid) == {"length": 70, "pin": 8}
    assert path.read_bytes() == other
    path.unlink()
    model.set_variable("pin", 9)
    with pytest.warns(UserWarning, match="from 90 to 70"):
        assert model.save() == lid


@pytest.mark.skipif(sys.platform != "win32", reason="Capitals make another name")
def test_finds_a_renamed_file_by_a_name_with_other_capitals(path: Path):
    app(path, variable("length", 90))
    model = ecad.open(path.with_name("HINGE.ecad.json"))
    model.set_variable("pin", 8)
    lid = path.with_name("lid.ecad.json")
    saving.rename(path, lid)
    assert model.save() == lid


def test_only_the_capitals_of_a_name_can_change(path: Path):
    app(path, variable("length", 90))
    big = path.with_name("Hinge.ecad.json")
    saving.rename(path, big)
    assert [file.name for file in path.parent.glob("*.ecad.json")] == [big.name]
    assert {version.file for version in history(big)} == {big.name}
    app(big, variable("pin", 8))
    lid = path.with_name("lid.ecad.json")
    saving.rename(big, lid)
    assert len(history(lid)) == 3


def test_a_name_that_is_too_long_for_the_history_changes_nothing(path: Path):
    app(path, variable("length", 90))
    with pytest.raises(OSError):
        saving.rename(path, path.with_name("x" * 240 + ".ecad.json"))
    assert values(path)["length"] == 90
    assert len(history(path)) == 2


def test_a_backup_copy_does_not_take_the_history(path: Path):
    app(path, variable("length", 90))
    backup = path.with_name("backup.ecad.json")
    backup.write_bytes(path.read_bytes())
    data = path.read_bytes()
    path.unlink()  # As when switching branches, for a moment.
    app(backup, variable("pin", 8))
    path.write_bytes(data)
    assert len(history(path)) == 2
    assert len(history(backup)) == 2


def test_a_new_file_never_replaces_one(path: Path):
    before = path.read_bytes()
    with pytest.raises(FileExistsError, match="overwrite=True"):
        ecad.new("x").save(path)
    app(path, variable("length", 90))
    model = ecad.new("x")
    model.save(path.with_name("other.ecad.json"))
    assert values(path)["length"] == 90
    model.save(path, overwrite=True)
    assert Home(path.parent).contents(kept.sha256(before))
    assert [v.by for v in history(path)][1:] == [(YOU,), (Author(kind="script"),)]


def test_building_it_again_says_what_that_took_away(path: Path):
    model = ecad.open(path)
    model.save(path.with_name("new.ecad.json"))
    new = path.with_name("new.ecad.json")
    app(new, variable("length", 90))
    with pytest.warns(UserWarning, match=r"aren't in it any more(.|\n)*60 to 90 mm"):
        ecad.open(path).save(new, overwrite=True)


# Other programs


def test_what_another_program_wrote_is_in_the_history(path: Path):
    app(path, variable("length", 90))
    raw = json.loads(path.read_text(encoding="utf-8"))
    raw["variables"][1]["value"] = 8
    path.write_text(json.dumps(raw))
    app(path, variable("length", 70))
    assert said(path)[2] == ("another program", "Variable pin changed from 6 to 8 mm.")
    assert values(path) == {"length": 70, "pin": 8}


def test_a_file_that_can_not_be_read_is_left_alone(path: Path):
    shown = format.read(path)[0]
    path.write_text("<<<<<<< HEAD")
    with pytest.raises(saving.Unreadable):
        app(path, variable("length", 90), base=shown)
    model = ecad.new("x")
    with pytest.raises(FileExistsError):
        model.save(path)
    assert path.read_text() == "<<<<<<< HEAD"


def write_late(path: Path, data: bytes, monkeypatch: pytest.MonkeyPatch) -> None:
    """Another program writes at the last moment: after the check, before the swap."""
    real = disk._exchange
    writes = [data]

    def exchange(slot: Path, target: Path) -> bool:
        if writes:
            path.write_bytes(writes.pop())
        return real(slot, target)

    monkeypatch.setattr(disk, "_exchange", exchange)


def test_a_write_at_the_very_moment_of_saving_is_combined(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    shown = format.read(path)[0]
    theirs = path.read_bytes().replace(b'"pin", "value": 6', b'"pin", "value": 8')
    write_late(path, theirs, monkeypatch)
    app(path, variable("length", 90), base=shown)
    assert values(path) == {"length": 90, "pin": 8}
    assert [str(version.by[0]) for version in history(path)[1:]] == [
        "another program",
        "you",
    ]


def test_a_write_to_the_file_that_was_just_replaced_is_kept(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    """Some programs keep a file open that can be replaced meanwhile."""
    app(path, variable("length", 90))
    [slot] = path.with_name(kept.FOLDER).glob("*.swap")
    slot.write_bytes(b"late")
    app(path, variable("length", 91))
    assert slot.exists()  # There may be more to come.
    monkeypatch.setattr(saving, "LATE", 0)
    app(path, variable("length", 92))
    assert not slot.exists()
    [late] = [version for version in history(path) if version.unused]
    assert Home(path.parent).contents(late.sha256) == b"late"


# Cut off halfway


class Crash(BaseException):
    """The program stops here, without cleaning up."""


def crash_at(place: str, monkeypatch: pytest.MonkeyPatch, after: bool) -> None:
    owner, name = {
        "note": (Home, "write"),
        "swap": (disk, "swap"),
        "exchange": (disk, "_exchange"),
        "rename": (disk, "move_to_free_name"),
        "finish": (saving, "finish"),
    }[place]
    real: Callable[..., object] = getattr(owner, name)

    def stop(*args: object) -> None:
        if after:
            real(*args)
        raise Crash

    monkeypatch.setattr(owner, name, stop)


@pytest.mark.parametrize("after", [False, True])
@pytest.mark.parametrize("place", ["note", "swap", "exchange", "rename", "finish"])
def test_stopping_anywhere_loses_neither_version(
    path: Path, monkeypatch: pytest.MonkeyPatch, place: str, after: bool
):
    if place == "rename" and sys.platform != "win32":
        pytest.skip("Linux swaps the files in one step.")
    app(path, variable("length", 90))
    with monkeypatch.context() as patch:
        crash_at(place, patch, after)
        with pytest.raises(Crash):
            app(path, variable("pin", 8))
    model = ecad.open(path) if path.exists() else None
    home = Home(path.parent)
    with home.locked():
        saving.recover(home)
    if model is None:
        model = ecad.open(path)
    now = values(path)
    assert now in ({"length": 90, "pin": 6}, {"length": 90, "pin": 8})
    [last] = [v for v in history(path) if "pin" in " ".join(v.changes)] or [None]
    assert last is None or last.unused == (now["pin"] == 6)
    if place != "note":
        assert last  # The new version can be brought back in any case.
    model.set_variable("length", 70)
    model.save()
    assert values(path) == {**now, "length": 70}
    assert not list(home.path.glob("*.saving.json"))


@pytest.mark.skipif(sys.platform == "win32", reason="Windows doesn't need this")
def test_a_disk_that_can_not_swap_still_saves(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    class NoSwap:
        def renameat2(self, *_: object) -> int:
            ctypes.set_errno(errno.EINVAL)
            return -1

    monkeypatch.setattr(disk, "_libc", NoSwap())
    model = ecad.open(path)
    model.set_variable("pin", 8)
    app(path, variable("length", 90))
    with pytest.warns(UserWarning):
        model.save()
    assert values(path) == {"length": 90, "pin": 8}
    assert len(history(path)) == 3


def test_stopping_right_after_replacing_an_unseen_write_loses_nothing(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    app(path, variable("length", 90))
    theirs = path.read_bytes().replace(b'"pin", "value": 6', b'"pin", "value": 8')
    real = disk._exchange

    def exchange(slot: Path, target: Path) -> bool:
        path.write_bytes(theirs)
        real(slot, target)
        raise Crash

    with monkeypatch.context() as patch:
        patch.setattr(disk, "_exchange", exchange)
        with pytest.raises(Crash):
            app(path, variable("length", 70))
    assert values(path) == {"length": 70, "pin": 6}
    app(path)
    assert values(path) == {"length": 90, "pin": 8}
    assert any(v.unused and "70" in v.changes[0] for v in history(path) if v.changes)


def test_a_deleted_file_does_not_come_back_after_a_crash(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    app(path, variable("length", 90))
    with monkeypatch.context() as patch:
        crash_at("finish", patch, after=False)
        with pytest.raises(Crash):
            app(path, variable("length", 70))
    path.unlink()
    home = Home(path.parent)
    with home.locked():
        saving.recover(home)
    assert not path.exists()
    assert not any(version.unused for version in history(path))


def test_a_full_disk_fails_the_save_and_changes_nothing(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    app(path, variable("length", 90))
    before = path.read_bytes()
    versions = history(path)

    def full(*_: object) -> None:
        raise OSError(28, "No space left")

    monkeypatch.setattr(disk, "write_through", full)
    with pytest.raises(OSError, match="No space"):
        app(path, variable("length", 70))
    assert path.read_bytes() == before
    assert history(path) == versions


def test_without_a_history_a_script_leaves_the_other_side_in_a_file(path: Path):
    (path.parent / kept.FOLDER).write_text("in the way")
    model = ecad.open(path)
    model.set_variable("length", 80)
    app(path, variable("length", 90))
    with pytest.raises(ecad.ConflictError):
        model.save()
    with pytest.warns(UserWarning, match="history couldn't be kept"):
        model.save(choose={"variables/length/value": "ours"})
    assert values(path)["length"] == 80
    assert values(path.with_name("hinge (kept copy).ecad.json"))["length"] == 90
    with pytest.raises(saving.CannotKeep):
        app(
            path,
            variable("length", 1),
            base=parsed(
                json.loads(
                    format.to_text(format.read(EXAMPLES / "two-plates.ecad.json")[0])
                )
            ),
        )


def test_windows_can_not_send_a_save_into_the_history(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    """Asked where a file is, it gives the name that it was just swapped out to."""
    app(path, variable("length", 90))
    model = ecad.open(path)
    model.set_variable("pin", 8)
    [slot] = path.with_name(kept.FOLDER).glob("*.swap")
    real = os.path.realpath

    def late(asked: str | Path, **more: Any) -> str:
        return str(slot) if Path(asked).name == path.name else real(asked, **more)

    with monkeypatch.context() as patch:
        patch.setattr(os.path, "realpath", late)
        assert model.save() == path
    assert values(path)["pin"] == 8


@pytest.mark.parametrize(
    ("link", "to"),
    [
        (r"\\?\UNC\server\parts\a.ecad.json", r"\\server\parts\a.ecad.json"),
        (r"\\?\C:\parts\a.ecad.json", r"C:\parts\a.ecad.json"),
        ("../a.ecad.json", "../a.ecad.json"),
    ],
)
def test_links_go_where_windows_means(link: str, to: str):
    assert disk._plain(link) == to


def test_notices_a_swap_of_a_file_with_brackets_in_its_name(tmp_path: Path):
    path = tmp_path / "arm [1].ecad.json"
    assert not disk._is_swapped_out(path)
    (tmp_path / f".{path.name}.7.partial.old").touch()
    assert disk._is_swapped_out(path)


def test_saves_into_the_file_behind_a_link(path: Path):
    folder = path.with_name("links")
    folder.mkdir()
    try:
        (folder / "one.ecad.json").symlink_to(path)
        (folder / "two.ecad.json").symlink_to("one.ecad.json")
    except OSError:
        pytest.skip("Making links isn't allowed here.")
    model = ecad.open(folder / "two.ecad.json")
    model.set_variable("pin", 8)
    model.save()
    assert values(path)["pin"] == 8
    assert (folder / "two.ecad.json").is_symlink()


@pytest.mark.skipif(sys.platform != "win32", reason="Linux swaps in one step")
def test_waits_for_a_slow_swap_but_not_for_a_file_that_is_gone(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    model = ecad.open(path)
    model.set_variable("pin", 8)
    real, is_out = disk.move_to_free_name, threading.Event()

    def slow(file: Path, free: Path) -> None:
        if free == path:
            is_out.set()
            time.sleep(0.5)
        real(file, free)

    monkeypatch.setattr(disk, "move_to_free_name", slow)
    with ThreadPoolExecutor(1) as other:
        saving_it = other.submit(model.save)
        assert is_out.wait(10)
        assert not path.exists()
        assert ecad.open(path).variables["pin"] == 8
        saving_it.result()
    path.unlink()
    start = time.monotonic()
    assert disk.read_if_there(path) is None
    assert time.monotonic() - start < 0.4


def test_waits_only_so_long_for_another_program(path: Path):
    app(path, variable("length", 90))
    file = format.read(path)[0]
    with Home(path.parent).locked(), pytest.raises(disk.Busy):
        saving.save(Request(path, file, YOU, base=file), patience=0.1)


# Many at once


def agent(path: str, name: str, times: int, start: Barrier) -> None:
    """Runs in a process of its own, like a real one."""
    start.wait(60)
    warnings.simplefilter("ignore")
    rnd = random.Random(name)
    for i in range(1, times + 1):
        model = ecad.open(path)
        model.set_variable(name, i)
        time.sleep(rnd.random() / 50)
        model.save(by=name)


@pytest.mark.parametrize(("theirs", "mine"), [(5, 12), dormant(15, 40)])
def test_everyone_at_once(path: Path, theirs: int, mine: int):
    """Two agents and the app all save as fast as they can."""
    spawn = multiprocessing.get_context("spawn")
    names = ["ann", "bob"]
    start = spawn.Barrier(3)  # or the app would be done before Python has loaded
    agents = [
        spawn.Process(target=agent, args=(str(path), n, theirs, start)) for n in names
    ]
    for process in agents:
        process.start()
    base = format.read(path)[0]
    start.wait(60)
    for i in range(1, mine + 1):
        base = app(path, variable("mine", i), base=base).file
        time.sleep(0.02)
    for process in agents:
        process.join(60)
        assert process.exitcode == 0
    now = values(path)
    assert (now["ann"], now["bob"], now["mine"]) == (theirs, theirs, mine)
    versions = history(path)
    assert not any(version.unused for version in versions)
    assert len(versions) == 1 + theirs + theirs + mine


def test_many_threads_of_one_program(path: Path):
    def one(n: int) -> None:
        model = ecad.open(path)
        model.set_variable(f"v{n}", n)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            model.save()

    with ThreadPoolExecutor(8) as pool:
        list(pool.map(one, range(16)))
    assert {f"v{n}" for n in range(16)} <= values(path).keys()


# Cleaning up


def test_older_days_keep_one_version_each(path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(saving, "ALWAYS_KEEP", 1)
    app(path, variable("length", 70), save_id="first")
    model = ecad.open(path)
    model.set_variable("pin", 7)
    model.save(by="Claude")
    ages(path, 10)
    home = Home(path.parent)
    first, second, third = history(path)
    shown = format.read(EXAMPLES / "two-plates.ecad.json")[0]
    app(path, variable("length", 80), base=shown)  # a clash, which is kept
    for old in home.path.glob("*.ecad.json"):
        os.utime(old, (0, 0))
    ages(path, 0)
    app(path, variable("length", 90))

    versions = history(path)
    assert first.id not in {v.id for v in versions}
    assert second.id not in {v.id for v in versions}
    # What is left says what both did, and still knows what was already saved.
    left = versions[0]
    assert left.id == third.id
    assert left.by == (YOU, CLAUDE)
    assert "first" in left.save_ids
    assert any(version.unused for version in versions)
    for version in versions:
        assert home.contents(version.sha256)
    assert home.contents(second.sha256) is None


def test_named_and_new_versions_are_never_dropped(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    for length in range(61, 70):
        app(path, variable("length", length))
    home = Home(path.parent)
    named = history(path)[3]
    home.write(named.model_copy(update={"called": "Fits"}))
    monkeypatch.setattr(saving, "ALWAYS_KEEP", 2)
    ages(path, 400)
    app(path, variable("length", 90))
    left = [version.id for version in history(path)]
    assert named.id in left
    assert len(left) == 3  # that one, the last of the day, and the new one


def test_a_wrong_clock_keeps_the_newest(path: Path, monkeypatch: pytest.MonkeyPatch):
    for length in range(61, 70):
        app(path, variable("length", length))
    count = len(history(path))
    real = time.time_ns()
    monkeypatch.setattr(time, "time_ns", lambda: real + 365 * DAY)
    app(path, variable("length", 90))
    assert len(history(path)) == count + 1
    monkeypatch.setattr(time, "time_ns", lambda: real)
    app(path, variable("length", 91))
    assert " ".join(history(path)[-1].changes).endswith("90 to 91 mm.")


def test_a_version_that_a_copy_was_made_from_stays(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(saving, "ALWAYS_KEEP", 1)
    app(path, variable("length", 70))
    copy = ecad.open(path).save(path.with_name("copy.ecad.json"))
    app(path, variable("length", 80))
    ages(path, 10)
    app(path, variable("length", 90))
    assert values(copy)["length"] == 70
    data = [Home(path.parent).contents(v.sha256) for v in history(path)]
    assert copy.exists() and any(d and b'"value": 70' in d for d in data)


def test_a_damaged_note_stops_contents_from_being_deleted(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(saving, "ALWAYS_KEEP", 1)
    app(path, variable("length", 70))
    app(path, dimension("arm-outline", 1, 75))
    ages(path, 10)
    home = Home(path.parent)
    home.note(history(path)[0]).write_text("{")
    before = set(home.path.glob("*.ecad.json"))
    for old in before:
        os.utime(old, (0, 0))
    app(path, variable("length", 90))
    assert before <= set(home.path.glob("*.ecad.json"))


# New things with the same id, and the history in Python


def test_a_new_hole_from_each_side_goes_in(path: Path):
    """The script goes on with its own one, which has another id by then."""

    def hole(model: ecad.Model, x: float) -> Extrude:
        arm = model.parts["arm"]
        outline = arm.add_sketch("Hole outline", on="arm/top")
        outline.circle(4, at=(x, 10))
        return arm.cut(outline, name="Hole")

    first, second = ecad.open(path), ecad.open(path)
    hole(first, 45)
    first.save(by="Other")
    mine = hole(second, 55)
    with pytest.warns(UserWarning, match='yours has the id "hole-2" now'):
        second.save(by="Claude")
    assert (mine.id, mine.data.sketch) == ("hole-2", "hole-outline-2")
    file, problems = format.read(path)
    assert problems == []
    places = {
        step.id: step.points[0].at
        for step in file.documents[0].steps
        if isinstance(step, Sketch) and step.name == "Hole outline"
    }
    assert places == {"hole-outline": (45, 10), "hole-outline-2": (55, 10)}

    # Both keep working on what they have.
    mine.rename("My hole")
    second.save(by="Claude")
    names = {s.id: s.name for s in format.read(path)[0].documents[0].steps}
    assert (names["hole"], names["hole-2"]) == ("Hole", "My hole")


def test_changes_in_counts_from_the_last_save_of_a_script(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(saving, "ALWAYS_KEEP", 5)
    with pytest.raises(ecad.MissingVersion, match="that a script saved"):
        ecad.changes_in(path)
    model = ecad.open(path)
    model.set_variable("pin", 7)
    model.save(by="Claude")
    app(path, variable("length", 90))
    app(path, variable("length", 95))
    assert [str(c) for c in ecad.changes_in(path)] == [
        "Variable length changed from 60 to 95 mm."
    ]
    model = ecad.open(path)
    model.set_variable("pin", 8)
    model.save(by="Other")
    assert ecad.changes_in(path) == []
    assert len(ecad.changes_in(path, by="Claude")) == 2
    ages(path, 40)
    for n in range(saving.ALWAYS_KEEP + 5):
        app(path, variable("length", 100 + n))
    ages(path, 40)
    app(path, variable("length", 61))
    assert len(ecad.changes_in(path, by="Claude")) == 2


def test_a_script_can_look_back_and_go_back(path: Path):
    app(path, variable("length", 90))
    model = ecad.open(path)
    model.set_variable("pin", 8)
    app(path, variable("length", 70))
    with pytest.warns(UserWarning):
        model.save(by="Claude", note="Rounder.")

    newest, theirs, old, start = ecad.history(path)
    assert (newest.by, newest.note, newest.is_combined) == (
        ["Claude"],
        "Rounder.",
        True,
    )
    assert (theirs.by, start.by) == (["you"], [])
    assert "Variable length changed from 60 to 90 mm." in str(old)
    ours, others = newest.sides()
    assert ours.variables == {"length": 90, "pin": 8}
    assert others.variables == {"length": 70, "pin": 6}
    with pytest.raises(ecad.MissingVersion):
        old.sides()

    old.rename("Long")
    again = old.open()
    assert again.variables == {"length": 90, "pin": 6}
    app(path, variable("pin", 9), base=format.read(path)[0])
    with pytest.raises(ecad.ConflictError):
        again.save()  # The pin is a newer choice of the person.
    again.save(choose={"variables/pin/value": "ours"})
    assert values(path) == {"length": 90, "pin": 6}
    versions = ecad.history(path)
    assert len([v for v in versions if not v.is_unused]) == 6
    assert [v.name for v in versions if v.name] == ["Long"]

    path.unlink()
    assert len(ecad.history(path)) == len(versions)
    ecad.history(path)[0].open().save(path)
    assert values(path) == {"length": 90, "pin": 6}


def test_no_history_is_no_error(path: Path):
    assert ecad.history(path) == []
    assert not (path.parent / kept.FOLDER).exists()
    with pytest.raises(FileNotFoundError, match="no history"):
        ecad.history(path.with_name("other.ecad.json"))


# What an independent review found


def test_groups_and_areas_stay_apart_after_saving(tmp_path: Path):
    path = tmp_path / "plate.ecad.json"
    model = ecad.new("Plate")
    plate = model.add_part("Plate")
    outline = plate.add_sketch("Outline")
    outline.circle(10, at=(0, 0))
    outline.circle(10, at=(30, 0))
    plate.extrude(outline, 5, name="Plate")
    top = ["plate/top & plate/c1"], ["plate/top & plate/c2"]
    data: list[Json] = [
        {"edges": edges, "radius": i + 1} for i, edges in enumerate(top)
    ]
    raw: Json = json.loads(format.to_text(model.file))
    fillet = {"id": "round", "name": "Round", "kind": "fillet", "part": "plate"}
    raw["documents"][0]["steps"].append({**fillet, "groups": data})
    raw["documents"][0]["steps"][1]["areas"] = [{"around": ["c1"]}, {"around": ["c2"]}]
    path.write_text(json.dumps(raw))
    before = format.read(path)[0]
    model = ecad.open(path)
    for size in (1, 2, 3):
        model.set_variable("size", size)
        model.save()
        assert model.file.documents == before.documents
        assert format.read(path)[0].documents == before.documents


def test_an_answer_only_settles_what_was_asked(path: Path):
    for side, length in (("ours", 30), ("theirs", 50)):
        model = ecad.open(path)
        model.set_variable("length", 30)
        app(path, variable("length", 50), variable("pin", 20))
        with pytest.raises(ecad.ConflictError):
            model.save(by="Claude")
        again = ecad.open(path)
        again.set_variable("length", 30)
        again.set_variable("extra", length)
        app(path, variable("pin", 33))
        with pytest.raises(ecad.ConflictError) as asked:
            again.save(by="Claude")
        assert [c.key for c in asked.value.conflicts] == ["variables/length/value"]
        with pytest.warns(UserWarning, match="pin"):
            again.save(by="Claude", choose={"variables/length/value": side})  # type: ignore[dict-item]
        assert values(path) == {"length": length, "pin": 33, "extra": length}
        app(path, variable("length", 60), variable("pin", 6))


def test_a_name_that_was_used_again_is_another_file(path: Path):
    app(path, variable("length", 90))
    lid = path.rename(path.with_name("lid.ecad.json"))
    app(lid, variable("pin", 7))
    path.write_bytes((EXAMPLES / "bracket.ecad.json").read_bytes())
    model = ecad.open(path)
    model.set_variable("length", 11)
    path.unlink()
    before = lid.read_bytes()
    with pytest.raises(FileNotFoundError, match="deleted or moved"):
        model.save()
    assert lid.read_bytes() == before
    model.save(path)
    assert values(path)["length"] == 11


def test_a_half_written_file_is_not_taken_for_saved(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    app(path, variable("length", 90))
    base = format.read(path)[0]
    real = disk.write_through

    def half(target: Path, data: bytes) -> None:
        if ".swap" in target.name:
            target.write_bytes(data[: len(data) // 2])
            raise Crash
        real(target, data)

    with monkeypatch.context() as patch:
        patch.setattr(disk, "write_through", half)
        with pytest.raises(Crash):
            app(path, variable("pin", 20), save_id="a")
    saved = app(path, variable("pin", 20), base=base, save_id="a")
    assert saved.came_in == []
    assert values(path) == {"length": 90, "pin": 20}
    assert not any("another program" in who for who, _ in said(path))
    assert not list(Home(path.parent).path.glob("*.partial"))


@pytest.mark.parametrize("stop", ["copying", "replacing"])
def test_stopping_on_a_disk_that_can_not_swap(path: Path, stop: str):
    """The states that this can leave, whatever system the test runs on."""
    app(path, variable("length", 90))
    before = path.read_bytes()
    app(path, variable("pin", 20))
    after, home = path.read_bytes(), Home(path.parent)
    version = history(path)[-1]
    home.write(version, kept.UNDER_WAY)
    home.note(version).unlink()
    slot = home.slot(version)
    slot.unlink(missing_ok=True)
    if stop == "copying":
        path.write_bytes(before)
        slot.write_bytes(after)
        disk.partial(slot).write_bytes(before[:100])
    else:
        disk.partial(slot).write_bytes(before)
    with home.locked():
        saving.recover(home)
    assert path.read_bytes() == (before if stop == "copying" else after)
    assert [v.unused for v in history(path)][-1] == (stop == "copying")
    assert not disk.partial(slot).exists()


def test_a_link_that_was_left_is_not_another_version(path: Path):
    app(path, variable("pin", 20))
    home, version = Home(path.parent), history(path)[-1]
    home.write(version, kept.UNDER_WAY)
    home.note(version).unlink()
    home.slot(version).write_bytes(path.read_bytes())
    app(path, variable("pin", 21))
    assert [v.unused for v in history(path)] == [False] * 3


def test_changes_are_found_after_a_new_name(path: Path):
    model = ecad.open(path)
    model.set_variable("length", 70)
    model.save(by="Claude")
    app(path, variable("length", 90))
    app(path, variable("pin", 9))
    lid = path.rename(path.with_name("lid.ecad.json"))
    ecad.history(lid)
    assert len(ecad.changes_in(lid)) == 2


def test_cleaning_up_twice_keeps_what_a_script_saved(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(saving, "ALWAYS_KEEP", 1)
    app(path, variable("length", 70))
    model = ecad.open(path)
    model.set_variable("length", 72)
    model.save(by="Claude")
    for length in (80, 90, 100):
        app(path, variable("length", length))
        ages(path, 10)
        app(path, variable("length", length + 1))
        [change] = ecad.changes_in(path, by="Claude")
        assert str(change).endswith(f"from 72 to {length + 1} mm.")


def test_trouble_with_cleaning_up_does_not_fail_the_save(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    def refuse(*_: object) -> None:
        raise PermissionError("in use")

    monkeypatch.setattr(saving, "clean_up", refuse)
    app(path, variable("length", 90))
    monkeypatch.setattr(saving, "finish", refuse)
    app(path, variable("length", 91))
    monkeypatch.undo()
    app(path, variable("length", 92))
    assert values(path)["length"] == 92
    assert [v.unused for v in history(path)] == [False] * 4


def test_a_save_without_effect_has_none_later_either(path: Path):
    app(path, variable("length", 90))
    base = format.read(path)[0]
    app(path, variable("pin", 20))
    app(path, variable("pin", 20), base=base, save_id="a")
    app(path, variable("pin", 6))
    again = app(path, variable("pin", 20), base=base, save_id="a")
    assert again.came_in
    assert values(path)["pin"] == 6


def test_a_new_name_that_was_cut_off_is_finished(
    path: Path, monkeypatch: pytest.MonkeyPatch
):
    for length in (70, 80, 90):
        app(path, variable("length", length))
    count = len(history(path))
    lid = path.rename(path.with_name("lid.ecad.json"))
    real, left = Home.write, [2]

    def write(home: Home, version: Version, *more: str) -> Version:
        left[0] -= 1
        if left[0] < 0:
            raise Crash
        return real(home, version, *more)

    with monkeypatch.context() as patch:
        patch.setattr(Home, "write", write)
        with pytest.raises(Crash):
            ecad.history(lid)
    assert len(ecad.history(lid)) == count
    assert history(path) == []


def test_a_script_is_not_asked_about_what_it_left_alone(path: Path):
    model = ecad.open(path)
    model.set_variable("length", 30)
    app(path, variable("length", 50))
    with pytest.raises(ecad.ConflictError):
        model.save(by="Claude")
    again = ecad.open(path)
    again.set_variable("pin", 9)
    app(path, variable("length", 55))
    with pytest.warns(UserWarning, match="from 50 to 55"):
        again.save(by="Claude")
    assert values(path) == {"length": 55, "pin": 9}


def test_giving_the_path_still_follows_a_new_name(path: Path):
    app(path, variable("length", 90))
    model = ecad.open(path)
    model.set_variable("pin", 9)
    lid = path.rename(path.with_name("lid.ecad.json"))
    assert model.save(path) == lid
    assert not path.exists()
    lid.unlink()
    with pytest.raises(FileNotFoundError):
        model.save(lid)
    assert model.save(lid) == lid
    assert values(lid) == {"length": 90, "pin": 9}


def test_drawing_in_one_sketch_at_the_same_time_keeps_both(path: Path):
    """The agent's script takes a while, and someone draws with the pen meanwhile."""
    model = ecad.open(path)
    outline = next(iter(model.sketches.values()))
    app = ecad.open(path)
    outline.path([(100, 100), (110, 100)])
    next(iter(app.sketches.values())).path([(200, 200), (220, 200)])
    app.save(by="App")
    with pytest.warns(UserWarning, match="Someone else drew in sketch"):
        model.save(by="Claude")
    now = next(iter(ecad.open(path).sketches.values())).data
    places = [point.at for point in now.points]
    assert {(100, 100), (110, 100), (200, 200), (220, 200)} <= {*places}
    ids = [each.id for each in (*now.points, *now.shapes)]
    assert len(ids) == len({*ids})


def test_a_plane_still_works_after_a_save_that_combined(tmp_path: Path):
    path = tmp_path / "pins.ecad.json"
    model = ecad.new("Pins")
    model.add_plane("First", toward_x=5)
    tilt = model.add_plane("Tilt", toward_x=5)
    model.save(path)

    other = ecad.open(path)
    other.planes["first"].remove()
    other.planes["tilt"].rename("Lean")
    other.save()

    model.set_variable("gap", 2)
    with pytest.warns(UserWarning, match="changed by a script"):
        model.save()
    assert tilt.name == "Lean"
    tilt.lean(toward_y=7)
    model.save()
    place = ecad.open(path).planes["tilt"].data.place
    assert isinstance(place, LeanPlace)
    assert (place.toward_x, place.toward_y) == (5, 7)
