"""A file says which release it needs, and an older EverydayCAD says it is too old."""

import json
from importlib.metadata import version
from pathlib import Path
from typing import Annotated, Any, Literal

import pytest
from pydantic import BaseModel, Field

import everydaycad as ecad
from everydaycad import folder, format, since
from everydaycad import message_types as mt
from everydaycad.format import FormatError, TooNew, parse, to_text
from everydaycad.format_types import Extrude
from everydaycad.since import NotSaid, known, needed_by, order, updated, used_in

ROOT = Path(__file__).parents[2]
EXAMPLES = sorted((ROOT / "examples").glob("*.ecad.json"))
BRACKET = (ROOT / "examples" / "bracket.ecad.json").read_text(encoding="utf-8")
NEEDS = "This file needs EverydayCAD 0.3 or newer. Update EverydayCAD to open it."


# What is kept about the format


def test_every_part_of_the_format_has_its_release():
    assert updated(known(), since.SINCE, since.NEXT) == since.SINCE, (
        "Something in the format is new. Run `npm run generate`."
    )


def test_what_is_new_never_counts_as_part_of_a_release_that_is_out():
    ours = version("everydaycad")
    package = json.loads((ROOT / "package.json").read_bytes())

    assert package["version"] == ours, "The page and the server compare these."
    assert order(ours) < order(since.NEXT), (
        'This release is out now, so set "next" in since.json to the one after it.'
    )


@pytest.mark.parametrize("path", EXAMPLES, ids=lambda path: path.name)
def test_all_that_a_file_has_is_known(path: Path):
    assert set(used_in(format.read(path)[0], since.SINCE)) <= since.SINCE.keys()


SMALL = Annotated[float, Field(lt=100)]


class Old(BaseModel):
    kind: Literal["old"]
    size: SMALL
    ends: Literal["round"] = "round"


class Wave(BaseModel):
    kind: Literal["wave"]
    height: float


class Before(BaseModel):
    things: list[Old]


def changed_to(name: str, annotation: object, **more: Any) -> type[BaseModel]:
    """`Before`, with one field of `Old` made into something else."""
    fields = {**Old.__annotations__, name: annotation}
    old = type("Old", (BaseModel,), {"__annotations__": fields, **more})
    return type("Before", (BaseModel,), {"__annotations__": {"things": list[old]}})


BEFORE = dict.fromkeys(known(Before), "0.1")


def later(start: type[BaseModel]) -> dict[str, str]:
    """The releases of all that `start` has, if `Before` was in the first one."""
    return updated(known(start), BEFORE, "0.2")


@pytest.mark.parametrize(
    ("start", "older", "newer"),
    [
        (  # a field
            changed_to("tall", float | None, ends="round", tall=None),
            {},
            {"tall": 1},
        ),
        (  # a word
            changed_to("ends", Literal["round", "flat"], ends="round"),
            {"ends": "round"},
            {"ends": "flat"},
        ),
        (  # a formula where only a number could be
            changed_to("size", SMALL | str, ends="round"),
            {"size": 2},
            {"size": "width"},
        ),
        (  # several where only one could be
            changed_to("size", SMALL | list[float], ends="round"),
            {"size": 2},
            {"size": [2, 3]},
        ),
    ],
    ids=["field", "word", "type", "list"],
)
def test_only_files_with_something_new_need_a_newer_release(
    start: type[BaseModel], older: dict[str, Any], newer: dict[str, Any]
):
    def need(more: dict[str, Any]) -> str | None:
        thing = {"kind": "old", "size": 1, **more}
        file: Any = start.model_validate({"things": [thing]})
        return needed_by(file, later(start))

    assert need({}) is None
    assert need(older) is None
    assert need(newer) == "0.2"


def test_a_new_kind_of_thing_needs_a_newer_release():
    class After(BaseModel):
        things: list[Annotated[Old | Wave, Field(discriminator="kind")]]

    After.__name__ = "Before"
    old = {"kind": "old", "size": 1}
    files: list[Any] = [
        After.model_validate({"things": things})
        for things in ([old], [old, {"kind": "wave", "height": 2}])
    ]

    assert [needed_by(file, later(After)) for file in files] == [None, "0.2"]


def test_the_newest_thing_in_a_file_counts():
    file = parse(BRACKET)[0]
    releases = {**since.SINCE, "Extrude.kind = extrude": "0.9", "Extrude.kind": "0.10"}

    assert needed_by(file, releases) == "0.10"


@pytest.mark.parametrize(
    "start",
    [
        changed_to("size", Annotated[float, Field(lt=200)], ends="round"),
        changed_to("size", float, ends="round"),
        changed_to("size", SMALL, ends="round", size=1.0),
        changed_to("ends", Literal["round"]),
    ],
    ids=["limit", "no limit", "can be left out", "is needed"],
)
def test_a_changed_rule_has_to_be_said_by_hand(
    start: type[BaseModel], monkeypatch: pytest.MonkeyPatch
):
    with pytest.raises(NotSaid, match="Add it to BY_HAND") as error:
        later(start)

    rule = str(error.value).split('"')[1]
    monkeypatch.setitem(since.BY_HAND, rule, lambda _: True)
    file: Any = Before(things=[])
    assert needed_by(file, later(start)) == "0.2"


def test_a_new_field_that_is_always_needed_is_refused():
    with pytest.raises(NotSaid, match=r'"Old\.tall" is new and always needed'):
        later(changed_to("tall", float, ends="round"))


def test_a_rule_that_came_with_something_new_needs_nothing_more():
    now = known()
    before = dict.fromkeys(now, "0.1")
    seam = {"Extrude.seam", "Extrude.seam > text", "Extrude.seam > text: SeamName"}
    named = "SeamName: pattern ^seam$"
    kind = "PairConstraint.kind = concentric"

    after = updated(now | seam | {named, kind, "items: concentric cc"}, before, "0.2")
    assert after[named] == after["items: concentric cc"] == "0.2"

    # The same about something that was there already.
    for rule in (named.replace("SeamName", "Id"), "items: tangent xx"):
        with pytest.raises(NotSaid, match="Add it to BY_HAND"):
            updated(now | {rule}, before, "0.2")


def test_a_type_that_cannot_be_followed_is_refused():
    with pytest.raises(NotSaid, match="can't follow"):
        known(changed_to("size", dict[str, float], ends="round"))


def test_taking_something_out_needs_an_upgrade():
    now = known() - {"Extrude.taper", "Extrude.taper > number"}
    before = dict.fromkeys(known(), "0.1")

    with pytest.raises(NotSaid, match=r"was in release 0\.1 and is gone"):
        updated(now, before, "0.2")

    after = updated(now | {"EcadFile.version = 3"}, before, "0.2")
    assert after["EcadFile.version = 3"] == "0.2"
    more = after.keys() - {"Extrude.widths"}
    assert updated(more, after, "0.2").keys() == more  # That is the same upgrade.
    # It isn't out yet, so it can still go.
    assert "Extrude.taper" not in updated(now, before, "0.1")


# Opening


@pytest.fixture
def newer(monkeypatch: pytest.MonkeyPatch) -> str:
    """A file from a later EverydayCAD, in which tapers are new."""
    file = parse(BRACKET)[0]
    with monkeypatch.context() as patch:
        patch.setattr(since, "SINCE", {**since.SINCE, "Extrude.taper": "0.3"})
        assert '"needs": "0.3"' not in to_text(file)

        extrude = file.documents[0].steps[1]
        assert isinstance(extrude, Extrude)
        extrude.taper = 2
        text = to_text(file)
        # That one can open it, and keeps saying what it needs.
        assert to_text(parse(text)[0]) == text
    assert text.startswith('{\n  "version": 2,\n  "needs": "0.3",\n')
    return text


def test_it_says_which_release_a_file_needs(newer: str):
    with pytest.raises(TooNew) as error:
        parse(newer)
    assert str(error.value) == NEEDS

    # Nothing else in it matters, as this release can't tell what is wrong.
    with pytest.raises(TooNew) as error:
        parse(newer.replace('"kind": "extrude"', '"kind": "wave"'))
    assert str(error.value) == NEEDS

    with pytest.raises(TooNew, match="needs a newer EverydayCAD"):
        parse('{"version": 3}')


def test_a_release_that_only_fixed_something_still_opens_it():
    text = BRACKET.replace('"needs": "0.2"', '"needs": "0.1.0"')

    assert to_text(parse(text)[0]) == BRACKET


@pytest.mark.parametrize(
    ("old", "new", "message"),
    [
        ('"kind": "fillet"', '"kind": "filet"', 'Did you mean "fillet"?'),
        ('"extent": {', '"extend": {', 'Did you mean "extent"?'),
        ('"needs": "0.2",', '"need": "0.1",', 'Did you mean "needs"?'),
        ('"needs": "0.2",', '"needs": 0.2,', 'such as "0.2", not 0.2'),
        ('"needs": "0.2",', '"needs": "new",', 'such as "0.2", not "new"'),
    ],
)
def test_a_mistake_is_never_called_too_new(old: str, new: str, message: str):
    with pytest.raises(FormatError) as error:
        parse(BRACKET.replace(old, new))

    assert message in str(error.value)
    assert "Update" not in str(error.value)


# Never saved over


def test_python_leaves_a_newer_file_alone(tmp_path: Path, newer: str):
    path = tmp_path / "bracket.ecad.json"
    path.write_text(BRACKET, encoding="utf-8")
    model = ecad.open(path)
    model.set_variable("hole", 7)
    path.write_text(newer, encoding="utf-8")

    with pytest.raises(ValueError, match=NEEDS):
        model.save()
    with pytest.raises(ValueError, match=NEEDS):
        ecad.new("Other").save(path, overwrite=True)
    with pytest.raises(ValueError, match=NEEDS):
        format.write(model.file, path)
    with pytest.raises(ValueError, match=NEEDS):
        ecad.open(path)

    assert path.read_text(encoding="utf-8") == newer


def test_the_app_leaves_a_newer_file_alone(tmp_path: Path, newer: str):
    path = tmp_path / "a.ecad.json"
    path.write_text(BRACKET, encoding="utf-8")
    files = folder.Folder(tmp_path)
    opened, _ = files.open(mt.Open(kind="open", id=1, name=path.name))
    path.write_text(newer, encoding="utf-8")

    now = files.now(path.name, is_there=True, known=opened.revision)
    news = files.news(now, opened.revision)
    assert isinstance(news, mt.Broken)
    assert [problem.message for problem in news.problems] == [NEEDS]
    with pytest.raises(FormatError, match=NEEDS):
        files.open(mt.Open(kind="open", id=2, name=path.name))

    file: dict[str, Any] = {**opened.file, "variables": []}
    save = mt.Save(kind="save", id=3, name=path.name, file=file, base=opened.file)
    reply, _ = files.save(save)

    assert isinstance(reply, mt.Conflict)
    assert path.read_text(encoding="utf-8") == newer
    assert json.loads((tmp_path / reply.kept_as).read_bytes())["variables"] == []


def test_a_newer_version_in_the_history_says_so(tmp_path: Path, newer: str):
    path = tmp_path / "a.ecad.json"
    path.write_text(BRACKET, encoding="utf-8")
    model = ecad.open(path)
    model.set_variable("hole", 7)
    model.save()
    path.write_text(newer, encoding="utf-8")
    with pytest.raises(ValueError, match=NEEDS):
        model.save()
    path.write_text(BRACKET, encoding="utf-8")
    model = ecad.open(path)
    model.set_variable("hole", 8)
    model.save()

    newest, *_, theirs, _, _ = ecad.history(path)
    newest.open()
    with pytest.raises(TooNew, match=NEEDS):
        theirs.open()

    files = folder.Folder(tmp_path)
    ask = mt.GetVersion(kind="get_version", id=1, name=path.name, version=theirs.id)
    with pytest.raises(FormatError, match=NEEDS):
        files.version(ask)


def test_a_file_says_that_it_is_in_inches_or_has_fractions():
    has_fractions = since.BY_HAND["formula: fractions with a unit"]
    model = ecad.new("Test")
    model.set_variable("ply", "18 mm / 4 in")
    assert model.unit == "mm" and not has_fractions(model.file)
    model.set_variable("ply", "3/4 in")
    assert has_fractions(model.file)

    model.unit = "in"
    file = parse(to_text(model.file))[0]
    assert file.unit == "in" and "EcadFile.unit = in" in used_in(file, since.SINCE)
    model.unit = "mm"
    assert '"unit"' not in to_text(model.file)
    with pytest.raises(ValueError, match='"mm" or "in", not "ft"'):
        model.unit = "ft"  # pyright: ignore[reportAttributeAccessIssue]
