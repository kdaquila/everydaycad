"""The file format: reading, checking, upgrading and writing."""

import difflib
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from jsonschema import Draft202012Validator

from everydaycad import format
from everydaycad.format import FormatError, new_id, new_item_id, parse, read, to_text
from everydaycad.format_types import EcadFile, Extrude, Line, Point, Sketch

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
        (', "distance": 8', "", "bracket/steps/body/extent/distance: is missing."),
        ('"extent": {', '"depth": 3, "extent": {', "body/depth: isn't a field"),
        ("[60, 0]", '["60", 0]', "points/p2/at/item 1: should be a valid number."),
        (
            '"radius": 5',
            '"radius": true',
            "corners/radius: should be a valid number, or",
        ),
        ('"radius": 5', '"radius": 1e999', "A number is infinite"),
        ('"kind": "fillet"', '"kind": "round"', 'corners: "round" should be one of'),
        ("body/p1", "top edge", '"top edge" isn\'t written the right way.'),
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
        ("[]", "should be a JSON object"),
        ('{"version": 1, "version": 1}', '"version" is written 2 times'),
        ("{}", "version: should be a whole number"),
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

    with pytest.raises(FormatError, match="isn't written the right way"):
        format.write(file, path)
    assert path.read_text(encoding="utf-8") == BRACKET


@pytest.mark.parametrize(
    ("old", "new", "where", "message"),
    [
        ('h": "outline"', 'h": "gone"', "body/sketch", 'There is no step "gone".'),
        ('h": "outline"', 'h": "hole"', "body/sketch", '"hole" has to come before'),
        ('h": "hole-outline"', 'h": "body"', "hole/sketch", '"body" isn\'t a sketch.'),
        ('"XY"', '"body/top"', "outline/on", '"body" has to come before'),
        ("body/p1", "body/top[near gone/left]", "edges/item 1", 'no step "gone"'),
        ('[["o1"]]', '[["-o2"]]', "hole/areas", '"hole-outline" has no shape "o2".'),
        ('t": "plate"', 't": "lid"', "outline/part", 'There is no part "lid".'),
        ('"cut"', '"new"', "hole/operation", 'Part "plate" is already made.'),
        ('"new"', '"add"', "body/part", 'No earlier step makes part "plate".'),
        ('"start": "p1"', '"start": "l2"', "shapes/l1/start", 'There is no point "l2"'),
        ('["l1"]', '["l9"]', "constraints/c2/items/item 1", 'no point or shape "l9"'),
        ('"id": "d2"', '"id": "d1"', "outline/d1", "used more than once"),
        ('": 5', '": "2 mm + min(pi, widht)"', "radius", 'no variable called "widht".'),
        ('"id": "bracket"', '"id": "body"', "body", "used more than once"),
        ('"name": "hole"', '"name": "width"', "variables/width", "Two variables"),
    ],
)
def test_reports_what_does_not_make_sense(old: str, new: str, where: str, message: str):
    file, problems = parse(changed(old, new))

    assert any(p.where.endswith(where) and message in p.message for p in problems)
    assert parse(to_text(file))[0] == file  # it can still be saved, to fix later


def test_joint_needs_its_parts():
    text = (ROOT / "examples" / "swing-arm.ecad.json").read_text(encoding="utf-8")
    _, problems = parse(text.replace('["base", "arm"]', '["base", "leg"]'))

    assert [str(problem) for problem in problems] == [
        'documents/swing-arm/joints/pivot/parts: There is no part "leg". '
        "Add it, or pick another."
    ]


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

    assert new_id(file, "Mounting Plate (Größe 2)") == "mounting-plate-grosse-2"
    assert new_id(file, "Plate") == "plate-2"
    assert new_id(file, "二") == "item"
    del steps[1]  # other steps still mention its faces
    assert new_id(file, "Body") == "body-2"


def test_new_item_ids_skip_what_is_still_referred_to():
    file = bracket()
    sketch = outline(file)
    hole = file.documents[0].steps[3]
    assert isinstance(hole, Extrude)

    assert new_item_id(file, sketch, "l") == "l5"
    hole.sketch, hole.areas = sketch.id, [["-l5"]]
    assert new_item_id(file, sketch, "l") == "l6"
    del sketch.points[3]  # a line, and the edge body/p4, still mention p4
    sketch.shapes.append(Line(id="l6", kind="line", start="p1", end="p5"))
    assert new_item_id(file, sketch, "p") == "p6"


def test_example_in_the_docs_is_written_the_way_we_write():
    docs = (ROOT / "docs" / "file-format.md").read_text(encoding="utf-8")
    example = docs.split("```json\n")[1].split("```")[0]
    file, problems = parse(example)

    assert problems == []
    assert to_text(file) == example
