"""What changed between two files, and combining two sets of changes."""

import dataclasses
import json
import os
from collections.abc import Callable
from copy import deepcopy
from pathlib import Path
from typing import Any

import pytest

import everydaycad as ecad
from everydaycad import format, kept
from everydaycad.changes import compare
from everydaycad.format_types import EcadFile
from everydaycad.merge import Conflict, Side, merge
from everydaycad.server import _look

EXAMPLES = Path(__file__).parents[2] / "examples"

type Json = dict[str, Any]
type Edit = Callable[[Json], object]


def data(name: str = "two-plates") -> Json:
    return json.loads((EXAMPLES / f"{name}.ecad.json").read_text(encoding="utf-8"))


def parsed(raw: Json) -> EcadFile:
    return format.parse(json.dumps(raw))[0]


def edited(*edits: Edit, name: str = "two-plates") -> EcadFile:
    raw = data(name)
    for edit in edits:
        edit(raw)
    return parsed(raw)


def step(raw: Json, id: str) -> Json:
    return next(s for s in raw["documents"][0]["steps"] if s["id"] == id)


def variable(name: str, value: object) -> Edit:
    def edit(raw: Json) -> None:
        for each in raw["variables"]:
            if each["name"] == name:
                each["value"] = value
                return
        raw["variables"].append({"name": name, "value": value})

    return edit


def field(id: str, name: str, value: object) -> Edit:
    return lambda raw: step(raw, id).update({name: value})


def drop(*ids: str) -> Edit:
    def edit(raw: Json) -> None:
        document = raw["documents"][0]
        for name in ("steps", "joints", "parts"):
            document[name] = [x for x in document[name] if x["id"] not in ids]

    return edit


def add_step(new: Json) -> Edit:
    return lambda raw: raw["documents"][0]["steps"].append(new)


def sketch(id: str, on: str = "XY", **more: object) -> Json:
    empty: Json = {"points": [], "shapes": [], "constraints": [], "dimensions": []}
    return {"id": id, "name": id, "kind": "sketch", "on": on, **empty, **more}


def extrude(id: str, on: str, part: str = "base", **more: object) -> Json:
    extent = {"kind": "distance", "distance": 2}
    fields = {"operation": "add", "sketch": on, "extent": extent, **more}
    return {"id": id, "name": id, "kind": "extrude", "part": part, **fields}


def says(*edits: Edit, name: str = "two-plates") -> list[str]:
    return [str(c) for c in compare(edited(name=name), edited(*edits, name=name))]


def dimension(id: str, number: int, value: object) -> Edit:
    return lambda raw: step(raw, id)["dimensions"][number].update(value=value)


def joint(**fields: object) -> Edit:
    return lambda raw: raw["documents"][0]["joints"][0].update(fields)


def rename_length(raw: Json) -> None:
    text = json.dumps(raw).replace('"length', '"reach')
    raw.clear()
    raw.update(json.loads(text))


def drop_note(raw: Json) -> None:
    raw["variables"][1].pop("note")


def rename_base(raw: Json) -> None:
    raw["documents"][0]["parts"][0]["name"] = "Bottom"


def add_boss(raw: Json) -> None:
    add_step(sketch("boss-outline", "base/top"))(raw)
    add_step(extrude("boss", "boss-outline"))(raw)


def to_the_end(raw: Json) -> None:
    raw["documents"][0]["steps"].append(raw["documents"][0]["steps"].pop(5))


def straight_to_curve(raw: Json) -> None:
    step(raw, "arm-outline")["shapes"][1].update(kind="curve", end_handle=[5, 5])


def add_hole(x: float) -> Edit:
    def edit(raw: Json) -> None:
        outline = step(raw, "base-hole-outline")
        outline["points"].append({"id": "p2", "at": [x, 10]})
        circle = {"id": "o2", "kind": "circle", "center": "p2", "radius": 2}
        outline["shapes"].append(circle)
        size = {"id": "d4", "kind": "diameter", "items": ["o2"], "value": 4}
        outline["dimensions"].append(size)

    return edit


def move_points(raw: Json) -> None:
    for point in step(raw, "arm-outline")["points"]:
        point["at"][0] += 1


# Sentences


@pytest.mark.parametrize(
    ("edit", "sentences"),
    [
        (variable("length", 90), ["Variable length changed from 60 to 90 mm."]),
        (
            variable("pin", "length / 10"),
            ['Variable pin changed from 6 mm to "length / 10".'],
        ),
        (variable("wall", 3), ["Added variable wall, 3."]),
        (
            drop_note,
            ['Removed note "Loose fit for an M5 bolt" from variable pin.'],
        ),
        (rename_length, ["Variable length renamed to reach."]),
        (
            rename_base,
            ['Part "Base" renamed to "Bottom".'],
        ),
        (
            field("base", "extent", {"kind": "distance", "distance": 6}),
            ['Distance of extrude "Base" changed from 4 to 6 mm.'],
        ),
        (
            field("base", "extent", {"kind": "all"}),
            ['Extent of extrude "Base" changed from 4 mm to all the way through.'],
        ),
        (field("arm", "reverse", True), ['Extrude "Arm" now goes the opposite way.']),
        (
            field("arm", "areas", [{"around": ["l1", "l2"]}]),
            ['Areas of extrude "Arm" changed from the whole sketch to (l1, l2).'],
        ),
        (field("arm", "note", "Thin"), ['Added note "Thin" to extrude "Arm".']),
        (
            dimension("arm-outline", 1, 80),
            [
                'Dimension d2 (distance, l2) in sketch "Arm outline" changed from 70 '
                "to 80 mm."
            ],
        ),
        (
            dimension("arm-outline", 2, "length - 30"),
            [
                'Dimension d3 (horizontal, origin to p1) in sketch "Arm outline" '
                'changed from "length - 20" to "length - 30".'
            ],
        ),
        (move_points, ['Moved 4 points in sketch "Arm outline", as drawn.']),
        (
            straight_to_curve,
            ['Line l2 in sketch "Arm outline" is now curve l2.'],
        ),
        (
            add_hole(10),
            [
                'Added 1 point and 1 circle to sketch "Base hole outline".',
                "Added dimension d4 (diameter, o2), 4 mm, to sketch "
                '"Base hole outline".',
            ],
        ),
        (
            joint(limits={"min": -45, "max": 90}),
            ['Limits of joint "Pin" changed from (-90, 90) to (-45, 90) degrees.'],
        ),
        (
            joint(at=["length - 12", 20, 4]),
            [
                'Position of joint "Pin" changed from ("length - 10", 20, 4) to '
                '("length - 12", 20, 4) mm.'
            ],
        ),
        (
            drop("arm-hole", "arm-hole-outline", "pin"),
            [
                'Removed sketch "Arm hole outline".',
                'Removed extrude "Arm hole".',
                'Removed joint "Pin".',
            ],
        ),
        (
            add_boss,
            [
                'Added sketch "boss-outline" on base/top.',
                'Added extrude "boss", which adds to part base, 2 mm.',
            ],
        ),
        (to_the_end, ['Moved extrude "Base hole" to after extrude "Arm hole".']),
    ],
)
def test_each_change_is_one_plain_sentence(edit: Edit, sentences: list[str]):
    assert says(edit) == sentences


def test_fillets_read_well():
    groups = [
        {"edges": ["plate/p1", "plate/p2"], "radius": 6},
        {"edges": ["plate/p3"], "radius": 10},
    ]
    assert says(field("round-corners", "groups", groups), name="bracket") == [
        'Groups of fillet "Round corners" changed from 5 mm on plate/p1, plate/p2 and '
        "10 mm on plate/p3, plate/p4 to 6 mm on plate/p1, plate/p2 and 10 mm on "
        "plate/p3."
    ]


def test_layout_defaults_and_order_are_no_change():
    def same(raw: Json) -> None:
        raw["variables"].reverse()
        raw["documents"][0]["parts"].reverse()
        step(raw, "base")["reverse"] = False
        step(raw, "base")["extent"]["distance"] = 4.0
        step(raw, "arm-outline")["points"][0]["type"] = "corner"
        raw["based_on"] = {"file": "x.ecad.json", "sha256": "0" * 64}

    assert says(same) == []


def test_a_variable_only_gets_a_unit_when_formulas_show_it():
    def before(raw: Json) -> None:
        raw["variables"] += [
            {"name": "holes", "value": 4},
            {"name": "swing", "value": 90},
        ]
        dimension("arm-outline", 0, "length / holes")(raw)
        joint(limits={"min": 0, "max": "swing"})(raw)

    old = edited(before)
    new = edited(before, variable("holes", 5), variable("swing", 45))
    assert [str(change) for change in compare(old, new)] == [
        "Variable holes changed from 4 to 5.",
        "Variable swing changed from 90 to 45 degrees.",
    ]


NO_STEPS: Json = {"steps": [], "joints": []}


def test_a_new_document_is_one_change_and_things_say_where_they_are():
    parts = [{"id": "top", "name": "Base"}]
    second = NO_STEPS | {"id": "lid", "name": "Lid", "parts": parts}

    def add(raw: Json) -> None:
        raw["documents"].append(deepcopy(second))

    assert says(add) == ['Added document "Lid".']
    renamed = edited(add, lambda raw: raw["documents"][1]["parts"][0].update(name="T"))
    assert [str(change) for change in compare(edited(add), renamed)] == [
        'Part "Base" in document "Lid" renamed to "T".'
    ]


def test_changes_are_data_too():
    [change] = compare(edited(), edited(variable("length", 90)))
    assert json.loads(json.dumps(dataclasses.asdict(change))) == {
        "kind": "changed",
        "where": ["variables/length/value"],
        "text": "Variable length changed from 60 to 90 mm.",
        "before": 60,
        "after": 90,
    }


def test_an_id_that_is_there_twice_is_explained():
    twice = edited(lambda raw: raw["variables"].append(raw["variables"][0]))
    with pytest.raises(ValueError, match="variables/length is there twice"):
        compare(edited(), twice)


# Combining


def merged(
    ours: list[Edit], theirs: list[Edit], **choose: Side
) -> tuple[EcadFile | None, list[Conflict]]:
    picks = {key.replace("__", "/").replace("_", "-"): v for key, v in choose.items()}
    return merge(edited(), edited(*ours), edited(*theirs), picks)


def both_ways(ours: list[Edit], theirs: list[Edit]) -> Conflict:
    """There is one conflict, and each answer gives that side's file, which is sound."""
    _, [conflict] = merged(ours, theirs)
    choices: list[tuple[Side, list[Edit]]] = [("ours", ours), ("theirs", theirs)]
    for side, edits in choices:
        file, left = merge(
            edited(), edited(*ours), edited(*theirs), {conflict.key: side}
        )
        assert file and left == []
        assert format.check(file) == []
        assert compare(edited(*edits), file) == []
    return conflict


def test_changes_to_different_things_are_combined():
    ours: list[Edit] = [
        variable("length", 90),
        field("base", "name", "Lower"),
        add_step(sketch("a-outline", "base/top")),
        dimension("arm-outline", 0, 25),
    ]
    theirs: list[Edit] = [
        variable("pin", 8),
        field("base", "extent", {"kind": "distance", "distance": 6}),
        add_step(sketch("b-outline", "arm/top")),
        dimension("arm-outline", 1, 80),
        joint(limits={"min": 0, "max": 90}),
    ]
    file, conflicts = merged(ours, theirs)
    assert file and conflicts == []
    assert format.check(file) == []
    assert compare(file, edited(*ours, *theirs)) == []
    assert [s.id for s in file.documents[0].steps][-2:] == ["a-outline", "b-outline"]


def test_the_same_change_on_both_sides_is_no_conflict():
    same: list[Edit] = [variable("length", 90), add_hole(10), drop("pin"), to_the_end]
    file, conflicts = merged(same, same)
    assert file and conflicts == []
    assert format.to_text(file) == format.to_text(edited(*same))


def test_one_side_doing_nothing_gives_the_other_side():
    edits: list[Edit] = [to_the_end, add_hole(5), straight_to_curve, rename_length]
    nothing: list[Edit] = []
    for ours, theirs in ((edits, nothing), (nothing, edits)):
        file, conflicts = merged(ours, theirs)
        assert file and conflicts == []
        assert format.to_text(file) == format.to_text(edited(*edits))


def test_the_same_size_changed_by_both_is_a_choice():
    conflict = both_ways([variable("length", 90)], [variable("length", 80)])
    assert str(conflict) == (
        "variables/length/value\n"
        "  ours: Variable length changed from 60 to 90 mm.\n"
        "  theirs: Variable length changed from 60 to 80 mm."
    )


def test_choosing_leaves_the_other_changes_combined():
    file, _ = merge(
        edited(),
        edited(variable("length", 90), variable("pin", 8)),
        edited(variable("length", 80), field("base", "name", "Lower")),
        {"variables/length/value": "theirs"},
    )
    assert file
    want = edited(
        variable("length", 80), variable("pin", 8), field("base", "name", "Lower")
    )
    assert compare(file, want) == []


def remove_pin(raw: Json) -> None:
    raw["variables"].pop(1)


def hole_first(raw: Json) -> None:
    steps = raw["documents"][0]["steps"]
    steps[5], steps[4], steps[3] = steps[3], steps[5], steps[4]


def bend_a_side(raw: Json) -> None:
    straight_to_curve(raw)
    outline = step(raw, "arm-outline")
    outline["constraints"].pop(1)
    outline["dimensions"].pop(1)


def make_parallel(raw: Json) -> None:
    rule = {"id": "c6", "kind": "parallel", "items": ["l2", "l4"]}
    step(raw, "arm-outline")["constraints"].append(rule)


@pytest.mark.parametrize(
    ("ours", "theirs"),
    [
        # Deleted by one, changed or built on by the other
        (
            [drop("arm-hole", "arm-hole-outline")],
            [dimension("arm-hole-outline", 2, 30)],
        ),
        (
            [drop("arm-hole", "arm-hole-outline")],
            [add_step(extrude("slot", "arm-hole-outline", "arm", operation="cut"))],
        ),
        (
            [drop("arm-hole")],
            [
                add_step(sketch("floor", "arm-hole/o1")),
                add_step(extrude("f", "floor", "arm")),
            ],
        ),
        ([drop("pin")], [joint(limits={"min": 0, "max": 9})]),
        # A formula that needs a variable the other side removed
        (
            [
                remove_pin,
                dimension("base-hole-outline", 0, 6),
                dimension("arm-hole-outline", 0, 6),
            ],
            [dimension("base-hole-outline", 2, "pin * 3")],
        ),
        # Both add the same id, with more hanging on it
        (
            [add_boss, add_step(sketch("knob-outline", "boss/top"))],
            [add_step(sketch("boss-outline", "arm/top", name="Other"))],
        ),
        ([add_hole(10)], [add_hole(20)]),
        # Same steps, moved differently
        (
            [to_the_end],
            [hole_first],
        ),
        # Fine apart, but not together
        (
            [bend_a_side],
            [make_parallel],
        ),
        ([variable("length", "pin * 10")], [variable("pin", "length / 10")]),
    ],
)
def test_what_clashes_by_meaning_is_one_choice(ours: list[Edit], theirs: list[Edit]):
    both_ways(ours, theirs)
    both_ways(theirs, ours)


def test_a_side_line_that_the_other_removed_is_a_conflict():
    """The file would still pass `check`, which doesn't look at the names of sides."""

    def open_outline(raw: Json) -> None:
        outline = step(raw, "base-outline")
        outline["shapes"].pop(2)
        outline["constraints"].pop(2)

    conflict = both_ways([open_outline], [add_step(sketch("s", "base/l3"))])
    assert [str(change) for change in conflict.theirs] == [
        'Added sketch "s" on base/l3.'
    ]


def test_what_only_the_whole_file_explains_is_one_big_choice():
    """Both start the same empty part, under different ids."""

    def lid(raw: Json) -> None:
        raw["documents"][0]["parts"].append({"id": "lid", "name": "Lid"})

    def start(id: str) -> list[Edit]:
        new = extrude(id, "base-outline", "lid", operation="new")
        return [lid, add_step(new), variable("length", 70)]

    base, ours, theirs = edited(lid), edited(*start("a")), edited(*start("b"))
    _, [conflict] = merge(base, ours, theirs)
    assert conflict.why
    _, [conflict] = merge(base, ours, theirs, {conflict.key: "theirs"})
    assert conflict.key == "everything"
    assert "already made" in conflict.why[0]
    file, _ = merge(base, ours, theirs, {"everything": "theirs"})
    assert file and compare(file, theirs) == []


def test_a_choice_that_is_not_there_is_refused():
    edits = [variable("length", 90)], [variable("length", 80)]
    with pytest.raises(ValueError, match="There is: variables/length/value"):
        merge(edited(), edited(*edits[0]), edited(*edits[1]), {"length": "ours"})


# With real files: an agent uses Python, and a person uses the app


def app_saves(path: Path, *edits: Edit) -> None:
    """The app writes over the file it has open."""
    raw = json.loads(path.read_text(encoding="utf-8"))
    for edit in edits:
        edit(raw)
    format.write(parsed(raw), path)


@pytest.fixture
def hinge(tmp_path: Path) -> Path:
    """The agent has made hinge-2 from this, with a longer arm."""
    path = tmp_path / "hinge.ecad.json"
    path.write_bytes((EXAMPLES / "two-plates.ecad.json").read_bytes())
    model = ecad.open(path)
    model.sketches["arm-outline"].set_dimension("d2", 80)
    model.save()
    return path


def test_the_person_edits_the_original(hinge: Path):
    app_saves(hinge, variable("length", 90))
    theirs = hinge.read_bytes()
    copy = hinge.with_name("hinge-2.ecad.json")

    assert [str(c) for c in ecad.changes_in(hinge)] == [
        "Variable length changed from 60 to 90 mm."
    ]
    assert ecad.changes_in(copy) == []
    model = ecad.combine(copy).model
    third = model.save()
    assert third.name == "hinge-3.ecad.json"
    assert model.parts["base"].size == (90, 40, 4)
    assert model.parts["arm"].size == (20, 80, 4)
    assert hinge.read_bytes() == theirs
    assert model.file.based_on and model.file.based_on.file == copy.name
    assert ecad.changes_in(hinge) == []  # they are in hinge-3 now


def test_the_person_edits_the_copy(hinge: Path):
    copy = hinge.with_name("hinge-2.ecad.json")
    app_saves(copy, variable("pin", 8))
    assert [str(c) for c in ecad.changes_in(copy)] == [
        "Variable pin changed from 6 to 8 mm."
    ]
    model = ecad.combine(copy).model  # nothing new in the original, so just the copy
    assert ecad.compare(copy, model) == []


def test_both_change_the_same_thing(hinge: Path):
    app_saves(hinge, dimension("arm-outline", 1, 75), variable("pin", 8))
    copy = hinge.with_name("hinge-2.ecad.json")
    both = ecad.combine(copy)
    [conflict] = both.conflicts
    with pytest.raises(ecad.ConflictError, match="from 70 to 75 mm"):
        _ = both.model
    model = ecad.combine(copy, choose={conflict.key: "theirs"}).model
    assert model.sketches["arm-outline"].dimensions["d2"] == 75
    assert model.variables["pin"] == 8


def test_two_copies_of_the_same_file(hinge: Path):
    other = ecad.open(hinge)
    other.set_variable("pin", 8)
    third = other.save()
    app_saves(hinge, variable("length", 90))
    model = ecad.combine(hinge.with_name("hinge-2.ecad.json"), third).model
    assert model.variables == {"length": 60, "pin": 8}


def test_a_later_copy_still_finds_where_it_started(hinge: Path):
    model = ecad.open(hinge.with_name("hinge-2.ecad.json"))
    model.set_variable("pin", 5)
    third = model.save()
    app_saves(hinge, variable("length", 90))
    assert ecad.combine(third, hinge).model.variables == {"length": 90, "pin": 5}
    assert ecad.combine(hinge, third).model.variables == {"length": 90, "pin": 5}


def test_a_missing_version_is_explained(hinge: Path):
    copy = hinge.with_name("hinge-2.ecad.json")
    home = hinge.with_name(kept.FOLDER)
    old = hinge.with_name("old.ecad.json")
    old.write_bytes(hinge.read_bytes())
    for path in home.iterdir():
        path.unlink()
    assert ecad.combine(copy).theirs == []  # the original is still as it was

    app_saves(hinge, variable("length", 90))
    with pytest.raises(ecad.MissingVersion, match="isn't kept any more"):
        ecad.combine(copy)
    with pytest.raises(ecad.MissingVersion, match="No earlier version"):
        ecad.changes_in(hinge)
    assert ecad.combine(copy, base=old).model.variables["length"] == 90

    hinge.unlink()
    with pytest.raises(FileNotFoundError, match=r"made from hinge\.ecad\.json"):
        ecad.combine(copy)
    with pytest.raises(ValueError, match="isn't a copy"):
        ecad.combine(old)
    with pytest.raises(ValueError, match="don't come from the same file"):
        ecad.combine(old, app_made(old))


def app_made(beside: Path) -> Path:
    path = beside.with_name("new.ecad.json")
    format.write(edited(name="bracket"), path)
    return path


def test_a_damaged_kept_version_is_not_used(hinge: Path):
    app_saves(hinge, variable("length", 90))
    for path in hinge.with_name(kept.FOLDER).glob("hinge.*"):
        path.write_text("{}")
    with pytest.raises(ecad.MissingVersion):
        ecad.combine(hinge.with_name("hinge-2.ecad.json"))


def test_kept_versions_stay_out_of_sight(hinge: Path):
    assert sorted(_look(hinge.parent)) == ["hinge-2.ecad.json", "hinge.ecad.json"]
    home = hinge.with_name(kept.FOLDER)
    if os.name == "nt":
        assert home.stat().st_file_attributes & 2
    before = sorted(home.iterdir())
    ecad.open(hinge).save()  # keeps one more, as the original is there already
    assert len(sorted(home.iterdir())) == len(before) + 1
