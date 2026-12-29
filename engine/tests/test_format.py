"""The file format: reading, checking, upgrading and writing."""

import difflib
import hashlib
import json
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from jsonschema import Draft202012Validator

from everydaycad import format
from everydaycad.format import (
    FormatError,
    based_on,
    new_id,
    new_item_id,
    parse,
    read,
    to_text,
)
from everydaycad.format_types import Area, EcadFile, Extrude, Line, Point, Sketch

ROOT = Path(__file__).parents[2]
EXAMPLES = sorted((ROOT / "examples").glob("*.ecad.json"))
BRACKET = (ROOT / "examples" / "bracket.ecad.json").read_text(encoding="utf-8")
SCHEMA = json.loads((ROOT / "schema" / "ecad.schema.json").read_text(encoding="utf-8"))


def bracket() -> EcadFile:
    return parse(BRACKET)[0]


def changed(old: str, new: str) -> str:
    """The bracket file with its first `old` text replaced."""
    assert old in BRACKET
    return BRACKET.replace(old, new, 1)


def outline(file: EcadFile) -> Sketch:
    step = file.documents[0].steps[0]
    assert isinstance(step, Sketch)
    return step


@pytest.mark.dormant  # `test_formulas.py` loads this too.
def test_loads_without_the_cad_libraries():
    code = (
        "import sys, everydaycad.format;"
        "print({'build123d', 'nanocct', 'planegcs'} & set(sys.modules))"
    )
    result = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True, check=True
    )
    assert result.stdout.strip() == "set()"


@pytest.mark.parametrize("path", EXAMPLES, ids=lambda path: path.name)
def test_examples_are_sound_and_come_back_byte_for_byte(path: Path, tmp_path: Path):
    Draft202012Validator(SCHEMA).validate(json.loads(path.read_bytes()))
    file, problems = read(path)
    copy = tmp_path / path.name
    format.write(file, copy)

    assert problems == []
    assert copy.read_bytes() == path.read_bytes()
    assert list(tmp_path.iterdir()) == [copy]


def test_layout_does_not_depend_on_how_the_file_was_written():
    def shuffle(value: Any) -> Any:
        if isinstance(value, dict):
            return {key: shuffle(value[key]) for key in reversed(value)}
        if isinstance(value, list):
            return [shuffle(item) for item in value]
        return float(value) if type(value) is int else value

    data = shuffle(json.loads(BRACKET)) | {"version": 1}
    data["documents"][0]["steps"][0]["points"][0] |= {"type": "corner", "at": [-0.0, 0]}

    assert to_text(parse(json.dumps(data))[0]) == BRACKET


def test_one_change_is_one_line():
    file = bracket()
    outline(file).points[2].at = (61.5, 40)
    outline(file).points.insert(2, Point(id="p5", at=(60, 20)))

    diff = difflib.ndiff(BRACKET.splitlines(), to_text(file).splitlines())

    assert [line for line in diff if line[0] in "+-"] == [
        '+             { "id": "p5", "at": [60, 20] },',
        '-             { "id": "p3", "at": [60, 40] },',
        '+             { "id": "p3", "at": [61.5, 40] },',
    ]


def test_text_in_any_language_stays_readable():
    file = bracket()
    file.documents[0].name = 'Bügel "groß"\n二'

    assert 'Bügel \\"groß\\"\\n二' in to_text(file)
    assert parse(to_text(file))[0] == file


@pytest.mark.parametrize(
    ("old", "new", "message"),
    [
        (
            ', "distance": 8',
            "",
            "steps/plate/extent/distance): is missing. It has to be a num",
        ),
        ('"extent": {', '"depth": 3, "extent": {', "steps/plate/depth): isn't a field"),
        ('"distance": 8', '"distance": 8, "taper": 2', "plate/extent/taper): isn't a"),
        ("[60, 0]", "[60]", "points/p2/at/item 2): is missing."),
        ("[60, 0]", "[60, 0, 0]", "p2/at): has 3, and has to have at most 2"),
        ('["p1", "origin"]', '["p1"]', "constraints/c1/items/item 2): is missing."),
        ('["l1"]', "[]", "constraints/c2/items): can't be empty."),
        (
            '"description": "Loose fit for an M5 screw"',
            '"description": null',
            "Variable hole (variables/hole/description): can't be null",
        ),
        ("[60, 0]", '["60", 0]', 'at/item 1): has to be a number, not "60". Leave out'),
        (
            '"radius": 5',
            '"radius": true',
            "item 1/radius): has to be a number, or a formula",
        ),
        ('"radius": 5', '"radius": 1e999', "radius): is too big"),
        ('"radius": 5', '"radius": 1' + "0" * 400, "radius): is too big"),
        (
            '"version": 1,',
            '"version": 1, "based_on": {"file": "a/b", "sha256": "' + "0" * 64 + '"},',
            "based_on/file: has to be a file name with no folder",
        ),
        ('"kind": "fillet"', '"kind": "round"', 'corners): "round" should be one of'),
        (
            '"name": "Plate" }',
            '"name": "Plate", "material": "unobtainium" }',
            'Part Plate (documents/bracket/parts/plate/material): has to be "steel"',
        ),
        (
            '"name": "Plate" }',
            '"name": "Plate", "color": "red" }',
            'plate/color): has to be a # and six digits or small letters, such as "#',
        ),
        ("plate/p1", "top edge", '"plate/l1 & plate/top", not "top edge".'),
    ],
)
def test_refuses_what_does_not_fit_the_schema(old: str, new: str, message: str):
    with pytest.raises(FormatError) as error:
        parse(changed(old, new))

    assert message in str(error.value)
    assert len(error.value.problems) == 1


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("{", "This isn't valid JSON"),
        ("1" * 5000, "This isn't valid JSON"),
        ("[" * 100_000, "nested too deeply"),
        (
            '{"version": 1, "variables": ' + "[" * 400 + "]" * 400 + "}",
            "nested too deeply",
        ),
        ("[]", "should be a JSON object"),
        ('{"version": 1, "version": 1}', '"version" is written 2 times'),
        ("{}", "version: has to be a whole number"),
        ('{"version": 99}', "Update EverydayCAD to open it."),
    ],
)
def test_refuses_other_files(text: str, message: str):
    with pytest.raises(FormatError, match=message):
        parse(text)


def test_refuses_to_save_what_it_could_not_open(tmp_path: Path):
    path = tmp_path / "bracket.ecad.json"
    path.write_text(BRACKET, encoding="utf-8")
    file = bracket()
    file.documents[0].id = "Not an id"

    with pytest.raises(FormatError, match='It could be "not-an-id"'):
        format.write(file, path)
    assert path.read_text(encoding="utf-8") == BRACKET


@pytest.mark.parametrize(
    ("old", "new", "where", "message"),
    [
        ('h": "outline"', 'h": "gone"', "plate/sketch", 'There is no step "gone".'),
        ('h": "outline"', 'h": "hole"', "plate/sketch", "Going in circles: "),
        (
            'h": "hole-outline"',
            'h": "plate"',
            "hole/sketch",
            '"plate" isn\'t a sketch.',
        ),
        ('"XY"', '"plate/top"', "outline/on", "Going in circles: "),
        ("plate/p1", "plate/top[near gone/left]", "edges/item 1", 'no step "gone"'),
        ('["o1"] }', '["-o2"] }', "hole/areas", '"hole-outline" has no shape "o2".'),
        ('t": "plate"', 't": "lid"', "outline/part", 'There is no part "lid".'),
        ('"cut"', '"new"', "hole/operation", 'Part "plate" is already made.'),
        ('"new"', '"add"', "plate/part", 'No earlier step makes part "plate".'),
        ('"start": "p1"', '"start": "l2"', "shapes/l1/start", 'There is no point "l2"'),
        ('["l1"]', '["l9"]', "constraints/c2/items/item 1", 'no point or shape "l9"'),
        ('"id": "d2"', '"id": "d1"', "outline/d1", "used more than once"),
        ('": 5', '": "2 mm + min(pi, widht)"', "radius", 'no variable called "widht".'),
        ('"id": "hole"', '"id": "plate"', "plate", "More than one step has this id."),
        ('"name": "hole"', '"name": "cm"', "variables/cm", "already use this name."),
        (
            '"end": "p2"',
            '"end": "p1"',
            "shapes/l1",
            "starts and ends at the same point",
        ),
        ('"radius": 3', '"radius": 0', "o1/radius", "has to be more than 0."),
        ('"radius": 5', '"radius": -5', "item 1/radius", "has to be more than 0."),
        ('"value": "hole"', '"value": 0', "d3/value", "has to be more than 0."),
        ('["l1"]', '["p1"]', "c2/items", "needs a line, or a point and a point."),
        (
            '"coincident"',
            '"parallel"',
            "c1/items",
            '"parallel" needs a line and a line.',
        ),
        ('"diameter"', '"angle"', "d3/items", '"angle" needs a line and a line.'),
        ('"name": "hole"', '"name": "width"', "variables/width", "Two variables"),
        (
            '"l1", "kind"',
            '"l1", "name": "top", "kind"',
            "shapes/l1/name",
            "ends of an extrude",
        ),
    ],
)
def test_reports_what_does_not_make_sense(old: str, new: str, where: str, message: str):
    file, problems = parse(changed(old, new))

    assert any(p.where.endswith(where) and message in p.message for p in problems)
    assert parse(to_text(file))[0] == file  # it can still be saved, to fix later


@pytest.mark.parametrize(
    ("old", "new", "problem"),
    [
        (
            '["base", "arm"]',
            '["base", "leg"]',
            'parts: There is no part "leg". There is: base, arm. Or add it '
            "to the parts.",
        ),
        (
            '["base", "arm"]',
            '["arm", "arm"]',
            "parts: A joint needs two different parts.",
        ),
        (
            "[0, 0, 1]",
            "[0, 0, 0]",
            "direction: This points nowhere. At least one number can't be 0.",
        ),
        ('"min": -45', '"min": 90', "limits: min is more than max. Swap them."),
        ('"about": "l3"', '"about": "p1"', "about: This has to be a line."),
    ],
)
def test_reports_a_joint_or_symmetry_that_cannot_work(old: str, new: str, problem: str):
    text = (ROOT / "examples" / "swing-arm.ecad.json").read_text(encoding="utf-8")
    assert old in text

    assert [
        f"{p.where}: {p.message}".rsplit("/", 1)[1]
        for p in parse(text.replace(old, new))[1]
    ] == [problem]


def test_a_file_refers_to_lines_by_id():
    named = changed('"l1", "kind"', '"l1", "name": "felt seat", "kind"')
    file, problems = parse(named)
    assert problems == []
    assert to_text(file) == named
    by_name = named.replace("plate/top", "plate/felt seat")
    assert [str(problem) for problem in parse(by_name)[1]] == [
        "Plate, step Hole outline (documents/bracket/steps/hole-outline/on): Names can "
        'change, so write "plate/l1" instead of "plate/felt seat".'
    ]
    document = file.documents[0]
    for text, by_id in (
        ("plate/felt seat & plate/top", "plate/l1 & plate/top"),
        (
            "plate/top[near plate/l4, plate/felt seat]",
            "plate/top[near plate/l4, plate/l1]",
        ),
        ("hole/felt seat", "hole/felt seat"),  # another sketch
        ("plate/felt", "plate/felt"),
        ("XY", "XY"),
    ):
        assert format.with_ids(document, text) == by_id


def test_outside_edges_and_either_order_fit_a_constraint():
    text = changed('["p1", "origin"]', '["plate/top", "p1"]').replace(
        '"l1"]', '"l1", "p1"]'
    )

    _, problems = parse(text)

    # The edge comes later than this sketch, but it can be tied to. A lone line and a
    # point have no level between them. A distance between them is fine.
    assert [p.where.rsplit("steps/outline/")[1] for p in problems] == [
        "constraints/c1/items/item 1",
        "constraints/c2/items",
    ]


def with_polygon(items: list[str], center: str | None = None) -> str:
    """The bracket file, whose outline goes around l1, l2, l3 and l4."""
    file = json.loads(BRACKET)
    rule = {"id": "c99", "kind": "polygon", "items": items}
    if center:
        rule["center"] = center
    sketch = file["documents"][0]["steps"][0]
    sketch["points"].append({"id": "p99", "at": [1, 1]})
    sketch["shapes"].append({"id": "l99", "kind": "line", "start": "p1", "end": "p3"})
    sketch["shapes"].append(
        {"id": "o99", "kind": "circle", "center": "p1", "radius": 1}
    )
    sketch["constraints"].append(rule)
    return json.dumps(file)


@pytest.mark.parametrize(
    ("items", "center"),
    [
        (["l1", "l2", "l3", "l4"], None),
        (["l3", "l2", "l1", "l4"], "p99"),
        (["l1", "l2", "l99"], None),
    ],
)
def test_a_polygon_goes_around_in_either_direction(
    items: list[str], center: str | None
):
    text = with_polygon(items, center)
    file, problems = parse(text)
    assert problems == []
    assert to_text(parse(to_text(file))[0]) == to_text(file)
    Draft202012Validator(SCHEMA).validate(json.loads(to_text(file)))


@pytest.mark.parametrize(
    ("items", "center", "where", "message"),
    [
        (["l1", "l2", "l3"], None, "items", "go around a closed shape, in order"),
        (["l1", "l3", "l2", "l4"], None, "items", "go around a closed shape"),
        (["l1", "l2", "l3", "l3"], None, "items", "go around a closed shape"),
        (["l1", "l2", "l3", "l4", "l99"], None, "items", "go around a closed shape"),
        (["l1", "l4", "l99"], None, "items", "go around a closed shape"),
        (["l1", "l2", "o99"], None, "items", "needs lines"),
        (["l1", "l2", "p1"], None, "items", "needs lines"),
        (["l1", "l2", "l3", "l77"], None, "items/item 4", 'no point or shape "l77"'),
        (["l1", "l2", "l3", "l4"], "p1", "center", "can't be the center"),
        (["l1", "l2", "l3", "l4"], "p77", "center", 'no point "p77"'),
    ],
)
def test_a_polygon_has_to_be_one_closed_shape(
    items: list[str], center: str | None, where: str, message: str
):
    [problem] = parse(with_polygon(items, center))[1]
    assert problem.where.endswith(f"constraints/c99/{where}")
    assert message in problem.message


def test_a_polygon_needs_three_sides():
    with pytest.raises(FormatError, match="has 2, and has to have at least 3"):
        parse(with_polygon(["l1", "l2"]))


def test_formulas_can_hold_units_functions_and_powers_of_ten():
    text = changed('"radius": 5', '"radius": "1e3 mm + 2.5E-1in * sin(30 deg) + pi"')

    assert parse(text)[1] == []


def test_big_numbers_are_written_the_same_after_reopening():
    file = bracket()
    outline(file).points[2].at = (10**16, 0.1)
    text = to_text(file)

    assert to_text(parse(text)[0]) == text


def test_writers_and_readers_at_once_never_see_a_broken_file(tmp_path: Path):
    path = tmp_path / "bracket.ecad.json"
    file = bracket()
    format.write(file, path)

    def write_or_read(turn: int) -> bool:
        if turn % 2:
            format.write(file, path)
        return read(path)[0] == file

    with ThreadPoolExecutor(4) as pool:
        assert all(pool.map(write_or_read, range(80)))
    assert list(tmp_path.iterdir()) == [path]


def test_a_blocked_save_keeps_the_old_file_and_cleans_up(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    path = tmp_path / "bracket.ecad.json"
    path.write_text("old", encoding="utf-8")

    def blocked(*_: object) -> None:
        raise PermissionError

    def at_once(_: float) -> None:
        pass

    monkeypatch.setattr(os, "replace", blocked)
    monkeypatch.setattr("everydaycad.disk.time.sleep", at_once)
    with pytest.raises(PermissionError):
        format.write(bracket(), path)

    assert path.read_text(encoding="utf-8") == "old"
    assert list(tmp_path.iterdir()) == [path]


def test_a_copy_says_what_it_came_from():
    path = ROOT / "examples" / "bracket.ecad.json"
    file = bracket()
    file.based_on = based_on(path)
    text = to_text(file)

    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    assert f'  "based_on": {{ "file": "{path.name}", "sha256": "{digest}" }},\n' in text
    assert parse(text) == (file, [])


def test_upgrades_run_in_order(monkeypatch: pytest.MonkeyPatch):
    def first(data: dict[str, Any]) -> dict[str, Any]:
        return {**data, "seen": ["first"]}

    def second(data: dict[str, Any]) -> dict[str, Any]:
        return {**data, "seen": [*data.get("seen", []), "second"]}

    monkeypatch.setattr(format, "UPGRADES", [first, second])

    assert format.upgrade({"version": 1}) == {"version": 3, "seen": ["first", "second"]}
    assert format.upgrade({"version": 2}) == {"version": 3, "seen": ["second"]}


def test_new_ids_are_readable_and_never_taken():
    file = bracket()
    steps = file.documents[0].steps

    assert new_id(file, "step", "Mounting Plate (Größe 2)") == "mounting-plate-grosse-2"
    assert new_id(file, "step", "Plate") == "plate-2"
    assert new_id(file, "joint", "Plate") == "plate"
    assert new_id(file, "part", "二") == "item"
    del steps[1]  # other steps still mention its faces
    assert new_id(file, "step", "Plate") == "plate-2"
    file.documents[0].parts.clear()
    assert new_id(file, "part", "Plate") == "plate-2"


def test_new_item_ids_skip_what_is_still_referred_to():
    file = bracket()
    sketch = outline(file)
    hole = file.documents[0].steps[3]
    assert isinstance(hole, Extrude)

    assert new_item_id(file, sketch, "l") == "l5"
    hole.sketch, hole.areas = sketch.id, [Area(around=["-l5"])]
    assert new_item_id(file, sketch, "l") == "l6"
    del sketch.points[3]  # a line, and the edge plate/p4, still mention p4
    sketch.shapes.append(Line(id="l6", kind="line", start="p1", end="p5"))
    assert new_item_id(file, sketch, "p") == "p6"


def test_example_in_the_docs_is_written_the_way_we_write():
    docs = (ROOT / "docs" / "file-format.md").read_text(encoding="utf-8")
    example = docs.split("```json\n")[1].split("```")[0]
    file, problems = parse(example)

    assert problems == []
    assert to_text(file) == example


@pytest.mark.parametrize("path", EXAMPLES, ids=lambda path: path.name)
def test_skipping_the_second_check_gives_the_same_text(path: Path):
    file, _ = read(path)

    assert to_text(file, just_parsed=True) == to_text(file)


def test_ids_look_at_every_field_that_can_mention_one():
    """`_mentions` goes past most fields of a sketch and an extrude to be fast. A new
    field that can hold the id of something else has to be added there."""
    can_mention = format.GEOMETRY | {"part", "sketch", "around"}

    def fields(value: object) -> set[tuple[str, str]]:
        return {it[1:] for it in format.strings(value) if it[1] in can_mention}

    step = {"name": "S", "part": "lid", "sketch": "drawn"}
    face = {"kind": "face", "face": "base/top"}
    areas = [{"around": ["l1", "-l2"]}]
    extrude = Extrude.model_validate(
        {**step, "id": "e", "kind": "extrude", "operation": "add"}
        | {"extent": face, "areas": areas, "end_size": 90, "about": "drawn/p1"}
    )
    sketch = Sketch.model_validate(
        {"id": "s", "name": "S", "kind": "sketch", "part": "lid", "on": "base/top"}
        | {
            "points": [{"id": "p1", "at": [0, 0]}],
            "shapes": [{"id": "o1", "kind": "circle", "center": "p1", "radius": 1}],
            "constraints": [
                {"id": "c1", "kind": "tangent", "items": ["o1", "base/l1"]},
                {"id": "c2", "kind": "symmetric", "items": ["p1", "p2"]}
                | {"about": "base/l3"},
            ],
            "dimensions": [
                {"id": "d1", "kind": "distance", "items": ["p1", "base/l2"]}
                | {"value": 3}
            ],
        }
    )
    for thing in (extrude, sketch):
        assert {*format._mentions(thing)} == fields(thing.model_dump())
    known = {
        Extrude: {"part", "sketch", "extent", "areas", "about"},
        Sketch: {"part", "on", "points", "shapes", "constraints", "dimensions"},
    }
    plain = {"id", "name", "kind", "group", "description"}
    plain |= {"operation", "reverse", "keep_lines", "taper", "end_size"}
    plain |= {"widths", "picture"}
    for kind, looked_at in known.items():
        assert kind.model_fields.keys() - plain == looked_at
