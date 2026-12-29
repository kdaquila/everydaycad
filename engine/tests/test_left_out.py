"""Files from before release 0.1 can have Motion Links, and notes that are pinned to a
spot. They open without them."""

import json
from pathlib import Path

import pytest
from test_server import Browser, ask, hear, run, with_width

import everydaycad as ecad
from everydaycad import format
from everydaycad.format import FormatError

LINK = {
    "id": "gears",
    "name": "Gears",
    "joints": ["pin", "axle"],
    "moves": ["turn", "turn"],
    "ratio": "teeth / 40",
    "reverse": True,
}
NOTE = {
    "id": "rounder-here",
    "text": "Rounder here",
    "spot": {
        "part": "base",
        "kind": "face",
        "on": "base-plate/top",
        "measured_from": "base-plate/p1 & base-plate/top",
        "offset": [5, 5, 0],
        "facing": [0, 0, 1],
    },
    "by": "Claude",
    "done": True,
}


def machine() -> ecad.Model:
    """Two arms on a base, each on a hinge, and one of them turned."""
    model = ecad.new("Machine")
    model.set_variable("teeth", 20)
    for at, name in enumerate(("Base", "Small", "Big")):
        part = model.add_part(name)
        sketch = part.add_sketch(f"{name} outline")
        sketch.rectangle(20, 10, at=(60 * at, 0))
        part.extrude(sketch, 3, name=f"{name} plate")
    base, small, big = model.parts.values()
    model.add_revolute("Pin", base, small, at=(60, 0, 0), direction=(0, 0, 1))
    model.add_revolute("Axle", base, big, at=(120, 0, 0), direction=(0, 0, 1))
    model.joints["Pin"].drive(angle=30)
    return model


def with_links(*links: object, model: ecad.Model | None = None) -> bytes:
    """What an older EverydayCAD saved."""
    return older(model, links=list(links))


def with_notes(*notes: object, model: ecad.Model | None = None) -> bytes:
    return older(model, notes=list(notes))


def older(model: ecad.Model | None = None, **lists: list[object]) -> bytes:
    data = json.loads(format.to_text((model or machine()).file))
    data["documents"][0].update(lists)
    return json.dumps(data, indent=2).encode()


def test_a_script_is_told_and_the_parts_stay(tmp_path: Path):
    path = tmp_path / "old.ecad.json"
    path.write_bytes(with_links(LINK))
    with pytest.warns(UserWarning, match=r'old\.ecad\.json.*"Gears" is left') as told:
        model = ecad.open(path)
    assert [it.filename for it in told] == [__file__]
    assert model.problems == []
    now = machine()
    for id, part in model.parts.items():
        assert (part.moved, part.turned) == (now.parts[id].moved, now.parts[id].turned)
    model.joints["Pin"].drive(angle=70)  # It turns, and turns nothing else.
    assert model.joints["Axle"].angle == pytest.approx(0)
    assert "teeth" in model.variables


def test_saving_drops_them_and_the_history_keeps_them(
    tmp_path: Path, recwarn: pytest.WarningsRecorder
):
    path = tmp_path / "old.ecad.json"
    old = with_links(LINK)
    path.write_bytes(old)
    model = ecad.open(path)
    assert path.read_bytes() == old  # Opening it changes nothing.
    model.set_variable("teeth", 30)
    model.save()
    assert b'"links"' not in path.read_bytes()
    recwarn.clear()
    ecad.open(path)
    assert not recwarn.list
    first = ecad.history(path)[-1]
    with pytest.warns(UserWarning, match="Motion Links"):
        back = first.open()
    assert back.variables["teeth"] == 20
    back.save()
    assert b'"links"' not in path.read_bytes()


def test_reading_only_the_data_says_so_too(tmp_path: Path):
    path = tmp_path / "old.ecad.json"
    path.write_bytes(with_links(LINK))
    with pytest.warns(UserWarning, match='"Gears" is left out') as told:
        format.read(path)
    assert [it.filename for it in told] == [__file__]


def test_a_save_says_what_came_in_meanwhile_and_is_left_out(tmp_path: Path):
    path = tmp_path / "old.ecad.json"
    machine().save(path)
    model = ecad.open(path)
    changed = machine()
    changed.set_variable("pitch", 2)
    path.write_bytes(with_links(LINK, model=changed))
    model.set_variable("teeth", 30)
    with pytest.warns(UserWarning) as told:
        model.save()
    assert any('"Gears" is left out' in str(it.message) for it in told)
    assert "pitch" in model.variables


@pytest.mark.parametrize("encoding", ["utf-8-sig", "utf-16", "utf-32"])
def test_a_file_in_another_encoding_still_opens(tmp_path: Path, encoding: str):
    path = tmp_path / "old.ecad.json"
    path.write_bytes(with_links().decode().encode(encoding))
    assert ecad.open(path).problems == []
    path.write_bytes(with_links(LINK).decode().encode(encoding))
    with pytest.warns(UserWarning, match='"Gears" is left out'):
        ecad.open(path)


def test_a_broken_file_with_links_is_explained_when_saving(tmp_path: Path):
    path = tmp_path / "old.ecad.json"
    machine().save(path)
    model = ecad.open(path)
    model.set_variable("teeth", 30)
    path.write_bytes(with_links(LINK)[:-20])
    with pytest.raises(ValueError, match="can't be combined with this"):
        model.save()


def test_other_files_are_not_mistaken_for_one():
    assert format.left_out(format.to_text(machine().file)) == ""
    assert format.left_out(with_links()) == ""
    assert format.parse(with_links())[1] == []
    many = [{**LINK, "id": f"g{at}", "name": f"G{at}"} for at in range(7)]
    said = format.left_out(with_links(*many))
    assert '"G0", "G1", "G2", "G3" and 3 more are left out' in said
    named = machine()
    named.joints["Pin"].note = '"links"'
    assert format.left_out(format.to_text(named.file)) == ""


@pytest.mark.parametrize("links", [["gears"], [{"id": "gears"}], [LINK, 3]])
def test_something_else_by_that_name_is_a_mistake(links: list[object]):
    with pytest.raises(FormatError, match="links"):
        format.parse(with_links(*links))


def test_a_file_for_a_later_release_is_refused_first():
    data = json.loads(with_links(LINK))
    data["needs"] = "99.0"
    with pytest.raises(format.TooNew):
        format.parse(json.dumps(data))


def test_combining_says_which_file_had_them(tmp_path: Path):
    ours, theirs = tmp_path / "ours.ecad.json", tmp_path / "theirs.ecad.json"
    ours.write_bytes(with_links())
    changed = machine()
    changed.set_variable("teeth", 30)
    theirs.write_bytes(with_links(LINK, model=changed))
    combined = ecad.combine(ours, theirs, base=ours)
    [warning] = [it for it in combined.warnings if "Motion Link" in it]
    assert warning.startswith("theirs.ecad.json: ")


def test_the_page_is_told_once(tmp_path: Path):
    path = tmp_path / "box.ecad.json"
    path.write_bytes(with_links(LINK))

    async def test(browser: Browser):
        ws = await browser.connect()
        opened = await ask(ws, kind="open", name=path.name)
        assert '"Gears" is left out' in opened["left_out"]
        assert "links" not in opened["file"]["documents"][0]
        # A page that comes back to the same file knows already.
        again = await ask(ws, kind="open", name=path.name, revision=opened["revision"])
        assert "left_out" not in again
        file = with_width(opened["file"], 30)
        saved = await ask(
            ws, kind="save", name=path.name, file=file, base=opened["file"]
        )
        assert saved["kind"] == "saved"
        assert "left_out" not in await ask(ws, kind="open", name=path.name)
        listed = await ask(ws, kind="list_versions", name=path.name, count=9)
        first = listed["versions"][-1]["id"]
        old = await ask(ws, kind="get_version", name=path.name, version=first)
        assert '"Gears" is left out' in old["left_out"]
        # It has links again by now, which this page hasn't seen.
        path.write_bytes(with_links({**LINK, "name": "Late"}))
        save = {"kind": "save", "name": path.name, "seen": saved["revision"]}
        late = await ask(ws, **save, file=with_width(file, 40), base=file)
        assert '"Late" is left out' in late["warning"]
        path.write_bytes(with_links({**LINK, "name": "Again"}))
        while (news := await hear(ws))["kind"] != "changed":
            pass
        assert '"Again" is left out' in news["left_out"]

    run(tmp_path, test)


def test_notes_are_left_out_and_nothing_else(tmp_path: Path):
    path = tmp_path / "old.ecad.json"
    now = machine()
    # These notes stay.
    now.parts["base"].note = now.steps["base-plate"].data.note = "Birch"
    now.set_variable("teeth", 20, note="Of the small one")
    old = with_notes(NOTE, model=now)
    path.write_bytes(old)
    with pytest.warns(UserWarning, match="Rounder here") as told:
        model = ecad.open(path)
    assert [str(it.message) for it in told] == [
        "old.ecad.json: EverydayCAD has no notes pinned to a spot any more, so the "
        'note "Rounder here" is left out. All else in the file is still there.'
    ]
    assert format.to_text(model.file) == format.to_text(now.file)
    assert path.read_bytes() == old
    model.set_variable("teeth", 30)
    model.save()
    assert b'"notes"' not in path.read_bytes()
    assert format.left_out(path.read_bytes()) == ""
    # The version from before still has it.
    with pytest.warns(UserWarning, match="Rounder here"):
        ecad.history(path)[-1].open()


def test_a_file_with_both_is_told_about_once():
    long = {**NOTE, "text": "A" * 40}
    both = older(links=[LINK], notes=[{**NOTE, "text": "Rounder\nhere"}, long])
    assert format.left_out(both) == (
        'EverydayCAD has no Motion Links any more, so "Gears" is left out. All parts '
        "stay where they are, and the joints still work. They just don't move each "
        "other by a set amount. It also has no notes pinned to a spot any more, so the "
        f'notes "Rounder here" and "{"A" * 27}..." are left out.'
    )
    file, problems = format.parse(both)
    assert problems == []
    assert format.to_text(file) == format.to_text(machine().file)


@pytest.mark.parametrize("notes", [["Look"], [{"id": "look", "text": "Look"}]])
def test_other_things_called_notes_are_a_mistake(notes: list[object]):
    assert format.left_out(with_notes(*notes)) == ""
    with pytest.raises(FormatError, match="notes"):
        format.parse(with_notes(*notes))


def test_no_notes_at_all_is_nothing_to_tell():
    assert format.left_out(with_notes()) == ""
    assert format.parse(with_notes())[1] == []


def test_notes_never_stop_two_versions_from_being_combined(tmp_path: Path):
    ours, theirs = tmp_path / "ours.ecad.json", tmp_path / "theirs.ecad.json"
    ours.write_bytes(with_notes(NOTE))
    changed = machine()
    changed.set_variable("teeth", 30)
    theirs.write_bytes(with_notes({**NOTE, "text": "Sharper"}, model=changed))
    base = tmp_path / "base.ecad.json"
    base.write_bytes(with_notes(NOTE))
    combined = ecad.combine(ours, theirs, base=base)
    assert combined.conflicts == []
    assert [it.partition(":")[0] for it in combined.warnings if "spot" in it] == [
        "ours.ecad.json",
        "theirs.ecad.json",
    ]


def test_the_page_is_told_about_notes(tmp_path: Path):
    path = tmp_path / "box.ecad.json"
    path.write_bytes(with_notes(NOTE))

    async def test(browser: Browser):
        ws = await browser.connect()
        opened = await ask(ws, kind="open", name=path.name)
        assert '"Rounder here" is left out' in opened["left_out"]
        assert "notes" not in opened["file"]["documents"][0]

    run(tmp_path, test)
