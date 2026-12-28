"""What changed between two files, and combining two sets of changes."""

import dataclasses
import json
import os
import random
import re
import shutil
from collections.abc import Callable
from copy import deepcopy
from itertools import count
from pathlib import Path
from typing import Any

import pytest

import everydaycad as ecad
from everydaycad import format, kept
from everydaycad.apart import set_apart
from everydaycad.changes import Change, compare
from everydaycad.folder import Folder
from everydaycad.format_types import EcadFile, Line, Sketch
from everydaycad.merge import Conflict, Side, _Merge, merge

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


def inside(kind: str, **fields: object) -> Edit:
    return lambda raw: step(raw, "arm-outline")[kind][1].update(fields)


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


def note_part(raw: Json) -> None:
    raw["documents"][0]["parts"][0]["note"] = "Birch"


def part_look(**fields: str) -> Edit:
    return lambda raw: raw["documents"][0]["parts"][0].update(fields)


def both_extent(distance: object, back: object) -> Edit:
    extent = {"kind": "distance", "distance": distance, "back": back}
    return field("base", "extent", extent)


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
            [
                'Line l2 in sketch "Arm outline" is now curve l2.',
                'Added end handle (5, 5) to curve l2 in sketch "Arm outline".',
            ],
        ),
        (
            add_hole(10),
            [
                'Added point p2 and circle o2 to sketch "Base hole outline".',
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
        (note_part, ['Added note "Birch" to part "Base".']),
        (part_look(material="wood"), ['Part "Base" is now made of wood.']),
        (part_look(color="#c0392b"), ['Added color #c0392b to part "Base".']),
        (
            inside("dimensions", note="Fits"),
            [
                'Added note "Fits" to dimension d2 (distance, l2) in sketch '
                '"Arm outline".'
            ],
        ),
        (
            inside("shapes", name="felt seat"),
            ['Line l2 in sketch "Arm outline" is now called "felt seat".'],
        ),
        (
            field("base", "extent", {"kind": "distance", "distance": 4, "back": "pin"}),
            [
                'Extent of extrude "Base" changed from 4 mm to 4 mm and "pin" the '
                "other way."
            ],
        ),
        (
            field("arm", "keep_lines", True),
            ['Extrude "Arm" now keeps the lines where it meets the part.'],
        ),
        (to_the_end, ['Moved extrude "Base hole" to after extrude "Arm hole".']),
    ],
)
def test_each_change_is_one_plain_sentence(edit: Edit, sentences: list[str]):
    assert says(edit) == sentences


@pytest.mark.parametrize(
    ("before", "after", "sentence"),
    [
        (
            inside("shapes", name="seat"),
            inside("shapes", name="felt seat"),
            'Line l2 in sketch "Arm outline" is now called "felt seat" instead of '
            '"seat".',
        ),
        (
            inside("shapes", name="seat"),
            inside("shapes"),
            'Line l2 in sketch "Arm outline" is no longer called "seat".',
        ),
        (
            inside("shapes", name="seat"),
            inside("shapes", name="seat", construction=True),
            'Line l2 "seat" in sketch "Arm outline" is now a construction line.',
        ),
        (
            part_look(material="wood"),
            part_look(material="cast iron"),
            'Part "Base" is now made of cast iron instead of wood.',
        ),
        (
            part_look(material="wood"),
            part_look(),
            'Part "Base" is no longer made of wood.',
        ),
        (
            field("arm", "name", "Arm"),
            field("arm", "group", "Lever"),
            'Extrude "Arm" is now in group "Lever".',
        ),
        (
            field("arm", "group", "Lever"),
            field("arm", "group", "Handle"),
            'Extrude "Arm" is now in group "Handle" instead of "Lever".',
        ),
        (
            field("arm", "group", "Lever"),
            field("arm", "name", "Arm"),
            'Extrude "Arm" is no longer in group "Lever".',
        ),
        (
            both_extent(4, 2),
            both_extent(5, 2),
            'Distance of extrude "Base" changed from 4 to 5 mm.',
        ),
        (
            both_extent(4, 2),
            both_extent(4, 3),
            'Extent of extrude "Base" changed from 4 mm and 2 mm the other way to '
            "4 mm and 3 mm the other way.",
        ),
    ],
)
def test_changes_to_optional_things_read_well(before: Edit, after: Edit, sentence: str):
    assert [str(c) for c in compare(edited(before), edited(after))] == [sentence]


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


def test_a_fillet_that_became_a_chamfer_reads_well():
    def turn(raw: Json) -> None:
        fillet = step(raw, "round-corners")
        fillet["kind"] = "chamfer"
        for group in fillet["groups"]:
            group["distance"] = group.pop("radius")

    assert says(turn, name="bracket") == [
        'Fillet "Round corners" is now chamfer "Round corners".'
    ]


def test_a_tiny_change_of_a_fillet_is_still_a_change():
    def change(raw: Json) -> None:
        step(raw, "round-corners")["groups"][0]["radius"] += 1e-12

    assert len(says(change, name="bracket")) == 1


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


def test_notes_names_and_ways_to_extrude_are_combined():
    ours = [
        note_part,
        inside("shapes", name="felt seat"),
        both_extent("length / 10", "pin"),
    ]
    theirs = [
        inside("dimensions", note="Fits"),
        field("arm", "keep_lines", True),
        variable("length", 90),
    ]
    assert merged(ours, theirs) == (edited(*ours, *theirs), [])


def test_a_material_from_one_side_and_a_color_from_the_other_are_combined():
    ours, theirs = part_look(material="wood"), part_look(color="#c0392b")
    both = part_look(material="wood", color="#c0392b")
    assert merged([ours], [theirs]) == (edited(both), [])
    conflict = both_ways([ours], [part_look(material="steel")])
    assert conflict.key.endswith("parts/base/material")


def test_naming_one_line_twice_is_a_choice():
    conflict = both_ways(
        [inside("shapes", name="seat")], [inside("shapes", name="felt seat")]
    )
    assert conflict.key.endswith("arm-outline/shapes/l2/name")


def test_changing_each_way_of_an_extrude_is_one_choice():
    conflict = both_ways([both_extent(5, 2)], [both_extent(4, 2)])
    assert conflict.key.endswith("steps/base/extent")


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


def ids(file: EcadFile | None) -> list[str]:
    assert file and format.check(file) == []
    return [each.id for each in file.documents[0].steps][8:]


def test_new_steps_with_the_same_id_are_both_kept():
    """Ours gets another id, and what uses it follows, also in face names."""
    ours: list[Edit] = [
        add_boss,
        add_step(sketch("knob-outline", "boss/top")),
        add_step(extrude("knob", "knob-outline")),
    ]
    theirs = [
        add_step(sketch("boss-outline", "arm/top", name="Other")),
        add_step(extrude("boss", "boss-outline", "arm")),
        add_step(sketch("boss-2", "arm/top")),
    ]
    file, conflicts = merged(ours, theirs)
    assert file and conflicts == []
    assert set(ids(file)) == {
        "boss-outline",
        "boss",
        "boss-2",
        "boss-outline-2",
        "boss-3",
        "knob-outline",
        "knob",
    }
    steps = {each.id: each.model_dump() for each in file.documents[0].steps}
    assert steps["boss-outline"]["name"] == "Other"
    assert (steps["boss-3"]["sketch"], steps["boss"]["sketch"]) == (
        "boss-outline-2",
        "boss-outline",
    )
    assert steps["knob-outline"]["on"] == "boss-3/top"
    assert steps["knob"]["sketch"] == "knob-outline"


def test_steps_that_look_the_same_but_use_different_ones_are_kept_too():
    ours = [add_step(sketch("s", "base/top")), add_step(extrude("e", "s"))]
    theirs = [add_step(sketch("s", "arm/top")), add_step(extrude("e", "s"))]
    file, _ = merged(ours, theirs)
    assert sorted(ids(file)) == ["e", "e-2", "s", "s-2"]


def test_the_same_new_step_on_both_sides_is_there_once():
    file, conflicts = merged([add_boss], [add_boss, variable("pin", 8)])
    assert (ids(file), conflicts) == (["boss-outline", "boss"], [])


def draw(*at: tuple[float, float], to: str = "p1") -> Edit:
    """Goes on from a point in the arm's outline, like the pen."""

    def edit(raw: Json) -> None:
        outline = step(raw, "arm-outline")
        last = to
        for spot in at:
            point = f"p{len(outline['points']) + 1}"
            line = f"l{len(outline['shapes']) + 1}"
            outline["points"].append({"id": point, "at": list(spot)})
            ends = {"start": last, "end": point}
            outline["shapes"].append({"id": line, "kind": "line", **ends})
            last = point

    return edit


def test_what_both_drew_in_one_sketch_is_all_kept():
    def use(raw: Json) -> None:
        outline = step(raw, "arm-outline")
        length = {"kind": "distance", "items": ["l5"], "value": 7}
        outline["dimensions"].append({"id": "d9", **length})
        outline["constraints"].append({"id": "c9", "kind": "vertical", "items": ["l6"]})
        cut = extrude("notch", "arm-outline", "arm")
        add_step(cut | {"areas": [{"around": ["l5", "-l6"]}]})(raw)
        add_step(sketch("s", "notch/l5"))(raw)

    file, conflicts = merged([draw((1, 1), (2, 2)), use], [draw((8, 8)), use_nine])
    assert file and conflicts == []
    assert format.check(file) == []
    [outline] = [s for s in file.documents[0].steps if s.id == "arm-outline"]
    assert isinstance(outline, Sketch)
    where = {point.id: point.at for point in outline.points}
    lines = {
        (where[s.start], where[s.end]): s.id
        for s in outline.shapes
        if isinstance(s, Line)
    }
    assert lines[(40, 0), (8, 8)] == "l5"
    first, second = lines[(40, 0), (1, 1)], lines[(1, 1), (2, 2)]
    assert len({"l5", first, second}) == 3
    held = {tuple(size.items) for size in outline.dimensions}
    assert {(first,), ("l5",)} <= held
    steps = {each.id: each.model_dump() for each in file.documents[0].steps}
    assert steps["notch"]["areas"] == [{"around": [first, f"-{second}"]}]
    assert steps["s"]["on"] == f"notch/{first}"


def test_rules_and_joints_about_two_things_follow_new_ids():
    def tied(raw: Json) -> None:
        rules = step(raw, "arm-outline")["constraints"]
        rules.append({"id": "c9", "kind": "coincident", "items": ["p5", "p1"]})
        rules.append(
            {"id": "c8", "kind": "symmetric", "items": ["p5", "p2"], "about": "l5"}
        )

    file, conflicts = merged([draw((1, 1)), tied], [draw((8, 8))])
    assert file and conflicts == []
    [outline] = [s for s in file.documents[0].steps if s.id == "arm-outline"]
    assert isinstance(outline, Sketch)
    [mine] = [point.id for point in outline.points if point.at == (1, 1)]
    [line] = [s.id for s in outline.shapes if isinstance(s, Line) and s.end == mine]
    rules = {rule.id: rule for rule in outline.constraints}
    assert (mine, rules["c9"].items) == (mine, (mine, "p1"))
    assert rules["c8"].model_dump()["items"] == (mine, "p2")
    assert rules["c8"].model_dump()["about"] == line

    def lid(on: str) -> Edit:
        def edit(raw: Json) -> None:
            document = raw["documents"][0]
            document["parts"].append({"id": "lid", "name": "Lid"})
            add_step(sketch("lid-outline", on, part="lid"))(raw)
            add_step(extrude("lid", "lid-outline", "lid", operation="new"))(raw)
            turn = deepcopy(document["joints"][0])
            document["joints"].append(
                turn | {"id": on.lower(), "parts": ["base", "lid"]}
            )

        return edit

    file, conflicts = merged([lid("XY")], [lid("XZ")])
    assert file and conflicts == []
    parts = {joint.id: joint.parts for joint in file.documents[0].joints}
    assert (parts["xy"], parts["xz"]) == (("base", "lid-2"), ("base", "lid"))


def use_nine(raw: Json) -> None:
    length = {"kind": "distance", "items": ["l5"], "value": 9}
    step(raw, "arm-outline")["dimensions"].append({"id": "d9", **length})


def test_a_hole_from_each_side_in_one_sketch():
    file, conflicts = merged([add_hole(10)], [add_hole(20)])
    assert file and conflicts == []
    assert format.check(file) == []
    [holes] = [s for s in file.documents[0].steps if s.id == "base-hole-outline"]
    assert isinstance(holes, Sketch)
    assert [point.at[0] for point in holes.points] == [50, 10, 20]
    assert [size.items for size in holes.dimensions if size.kind == "diameter"] == [
        ["o1"],
        [holes.shapes[1].id],
        ["o2"],
    ]


def test_two_sizes_for_one_line_are_a_choice():
    def size(value: float) -> Edit:
        new = {"id": "d9", "kind": "distance", "items": ["l3"], "value": value}
        return lambda raw: step(raw, "arm-outline")["dimensions"].append(dict(new))

    both_ways([size(7)], [size(8)])


def test_new_parts_and_documents_with_the_same_id_are_both_kept():
    def lid(on: str) -> Edit:
        def edit(raw: Json) -> None:
            raw["documents"][0]["parts"].append({"id": "lid", "name": "Lid"})
            add_step(sketch("lid-outline", on, part="lid"))(raw)
            add_step(extrude("lid", "lid-outline", "lid", operation="new"))(raw)

        return edit

    def page(name: str, id: str = "x") -> Edit:
        parts = [{"id": "floor", "name": "Floor"}]
        steps = [
            sketch("tile", name=name),
            extrude("floor", "tile", "floor", operation="new"),
        ]
        joints: list[Json] = []
        new = {"id": id, "name": name, "parts": parts, "steps": steps, "joints": joints}
        return lambda raw: raw["documents"].append(deepcopy(new))

    file, conflicts = merged([lid("XY"), page("A")], [lid("XZ"), page("B")])
    assert file and conflicts == []
    assert format.check(file) == []
    first, *others = file.documents
    assert sorted(part.id for part in first.parts) == ["arm", "base", "lid", "lid-2"]
    [mine] = [s for s in first.steps if s.part == "lid-2" and s.kind == "extrude"]
    assert mine.sketch == "lid-outline-2"
    assert {(d.id, d.name) for d in others} == {("x", "B"), ("x-2", "A")}

    # Under different ids, what is in them still has to be told apart.
    file, conflicts = merged([page("A", "y")], [page("B")])
    assert file and conflicts == []
    assert format.check(file) == []
    found = {d.id: [s.id for s in d.steps] for d in file.documents[1:]}
    assert found == {"x": ["tile", "floor"], "y": ["tile-2", "floor-3"]}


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


def keep_regular(raw: Json) -> None:
    rule = {"id": "c6", "kind": "polygon", "items": ["l1", "l2", "l3", "l4"]}
    step(raw, "arm-outline")["constraints"].append(rule)


def open_a_side(raw: Json) -> None:
    outline = step(raw, "arm-outline")
    outline["shapes"].pop(3)
    outline["constraints"].pop(3)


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
        # Both build on the same sketch, so it's the same step with another size
        (
            [add_step(extrude("slab", "base-outline"))],
            [add_step(extrude("slab", "base-outline", reverse=True))],
        ),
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
        ([bend_a_side], [keep_regular]),
        ([open_a_side], [keep_regular]),
        ([variable("length", "pin * 10")], [variable("pin", "length / 10")]),
    ],
)
def test_what_clashes_by_meaning_is_one_choice(ours: list[Edit], theirs: list[Edit]):
    both_ways(ours, theirs)
    both_ways(theirs, ours)


def test_a_polygon_reads_well_and_combines_with_other_changes():
    def with_center(raw: Json) -> None:
        keep_regular(raw)
        outline = step(raw, "arm-outline")
        outline["points"].append({"id": "p5", "at": [50, 35]})
        outline["constraints"][-1]["center"] = "p5"

    assert says(keep_regular) == [
        'Added polygon constraint c6 to sketch "Arm outline".'
    ]
    old, new = edited(keep_regular), edited(with_center)
    assert [str(change) for change in compare(old, new)] == [
        'Added point p5 to sketch "Arm outline".',
        'Added center p5 to polygon constraint c6 in sketch "Arm outline".',
    ]
    file, conflicts = merge(
        edited(), edited(keep_regular), edited(variable("length", 80))
    )
    assert not conflicts
    assert file
    assert compare(file, edited(keep_regular, variable("length", 80))) == []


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


def test_what_only_the_whole_file_explains_is_one_big_choice(
    monkeypatch: pytest.MonkeyPatch,
):
    """As a last resort, for a problem that can't be put down to any change."""

    def nobody(*_: object) -> set[tuple[str, ...]]:
        return set()

    monkeypatch.setattr(_Merge, "_blame", nobody)

    def lid(raw: Json) -> None:
        raw["documents"][0]["parts"].append({"id": "lid", "name": "Lid"})

    def start(id: str) -> list[Edit]:
        new = extrude(id, "base-outline", "lid", operation="new")
        return [lid, add_step(new), variable("length", 70)]

    base, ours, theirs = edited(lid), edited(*start("a")), edited(*start("b"))
    _, [conflict] = merge(base, ours, theirs)
    assert conflict.key == "everything"
    assert "already made" in conflict.why[0]
    file, _ = merge(base, ours, theirs, {"everything": "theirs"})
    assert file and compare(file, theirs) == []


def test_a_choice_that_is_not_there_is_refused():
    edits = [variable("length", 90)], [variable("length", 80)]
    with pytest.raises(ValueError, match="There is: variables/length/value"):
        merge(edited(), edited(*edits[0]), edited(*edits[1]), {"length": "ours"})
    early: dict[str, Side] = {"everything": "ours"}
    needless: dict[str, Side] = {**early, "variables/length/value": "ours"}
    for choose in (early, needless):
        with pytest.raises(ValueError, match='no conflict "everything"'):
            merge(edited(), edited(*edits[0]), edited(*edits[1]), choose)


# With real files: an agent uses Python, and a person uses the app


def app_saves(path: Path, *edits: Edit) -> None:
    """The app writes over the file it has open."""
    raw = json.loads(path.read_text(encoding="utf-8"))
    for edit in edits:
        edit(raw)
    format.write(parsed(raw), path)


def new_copy(model: ecad.Model) -> Path:
    """Save a second file on purpose, as hinge-2, hinge-3 and so on."""
    assert model.path
    stem = re.sub(r"-[0-9]+$", "", model.path.name.removesuffix(kept.SUFFIX))
    names = (f"{stem}-{n}{kept.SUFFIX}" for n in count(2))
    path = next(p for name in names if not (p := model.path.with_name(name)).exists())
    return model.save(path)


@pytest.fixture
def hinge(tmp_path: Path) -> Path:
    """The agent has made hinge-2 from this, with a longer arm."""
    path = tmp_path / "hinge.ecad.json"
    path.write_bytes((EXAMPLES / "two-plates.ecad.json").read_bytes())
    model = ecad.open(path)
    model.sketches["arm-outline"].set_dimension("d2", 80)
    new_copy(model)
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
    third = new_copy(model)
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
    third = new_copy(other)
    app_saves(hinge, variable("length", 90))
    model = ecad.combine(hinge.with_name("hinge-2.ecad.json"), third).model
    assert model.variables == {"length": 60, "pin": 8}


def test_a_later_copy_still_finds_where_it_started(hinge: Path):
    model = ecad.open(hinge.with_name("hinge-2.ecad.json"))
    model.set_variable("pin", 5)
    third = new_copy(model)
    app_saves(hinge, variable("length", 90))
    assert ecad.combine(third, hinge).model.variables == {"length": 90, "pin": 5}
    assert ecad.combine(hinge, third).model.variables == {"length": 90, "pin": 5}


def test_a_missing_version_is_explained(hinge: Path):
    copy = hinge.with_name("hinge-2.ecad.json")
    home = hinge.with_name(kept.FOLDER)
    old = hinge.with_name("old.ecad.json")
    old.write_bytes(hinge.read_bytes())
    shutil.rmtree(home)
    assert ecad.combine(copy).theirs == []  # the original is still as it was

    app_saves(hinge, variable("length", 90))
    with pytest.raises(ecad.MissingVersion, match="isn't kept any more"):
        ecad.combine(copy)
    with pytest.raises(ecad.MissingVersion, match="There is no version"):
        ecad.changes_in(hinge)
    assert ecad.combine(copy, base=old).model.variables["length"] == 90

    hinge.unlink()
    with pytest.raises(FileNotFoundError, match=r"made from hinge\.ecad\.json"):
        ecad.combine(copy)
    with pytest.raises(ValueError, match="isn't a copy"):
        ecad.combine(old)
    with pytest.raises(ecad.MissingVersion, match="Can't tell which version"):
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


def test_a_damaged_kept_version_does_not_look_like_a_broken_file(hinge: Path):
    app_saves(hinge, variable("length", 90))
    for path in hinge.with_name(kept.FOLDER).glob("hinge.*.ecad.json"):
        path.write_text("{}")
    with pytest.raises(ecad.MissingVersion, match="There is no version"):
        ecad.changes_in(hinge)


def test_kept_versions_stay_out_of_sight(hinge: Path):
    assert sorted(Folder(hinge.parent).look()) == [
        "hinge-2.ecad.json",
        "hinge.ecad.json",
    ]
    home = hinge.with_name(kept.FOLDER)
    if os.name == "nt":
        assert home.stat().st_file_attributes & 2
    before = len(list(home.iterdir()))
    new_copy(ecad.open(hinge))  # the original is there already, so only the copy is new
    assert len(list(home.iterdir())) == before + 2  # its contents, and a note


# More than one round


def texts(changes: list[Change]) -> list[str]:
    return [str(change) for change in changes]


def test_what_the_person_undoes_stays_undone(hinge: Path):
    copy = hinge.with_name("hinge-2.ecad.json")
    app_saves(hinge, variable("length", 90), add_boss)
    third = new_copy(ecad.combine(copy).model)
    app_saves(hinge, variable("length", 60), drop("boss", "boss-outline"))
    both = ecad.combine(third, hinge)
    assert "Variable length changed from 90 to 60 mm." in texts(both.theirs)
    assert both.model.variables["length"] == 60
    assert "boss" not in both.model.steps
    assert both.model.sketches["arm-outline"].dimensions["d2"] == 80


def test_a_reverted_copy_is_noticed_without_combining(hinge: Path):
    """hinge-3 and hinge-4 come from different moments of hinge-2."""
    copy = hinge.with_name("hinge-2.ecad.json")
    model = ecad.open(copy)
    model.set_variable("length", 90)
    model.save(copy, overwrite=True)
    model.set_variable("pin", 7)
    third = new_copy(model)
    app_saves(copy, variable("length", 60))
    fourth = new_copy(ecad.open(copy))
    for ours, theirs in ((third, fourth), (fourth, third)):
        both = ecad.combine(ours, theirs)
        assert both.model.variables == {"length": 60, "pin": 7}


def test_an_answered_question_only_comes_back_after_a_change(hinge: Path):
    copy = hinge.with_name("hinge-2.ecad.json")
    app_saves(hinge, dimension("arm-outline", 1, 75))
    [conflict] = ecad.combine(copy).conflicts
    third = new_copy(ecad.combine(copy, choose={conflict.key: "ours"}).model)
    again = ecad.combine(third)
    assert again.files[1].name == "hinge.ecad.json"
    assert again.theirs == [] and again.conflicts == []
    assert again.model.sketches["arm-outline"].dimensions["d2"] == 80
    app_saves(hinge, dimension("arm-outline", 1, 65))
    [conflict] = ecad.combine(third).conflicts
    assert "from 75 to 65 mm" in str(conflict)


def test_two_newest_shared_versions_ask_and_never_pick(hinge: Path):
    """Two agents each combine the same two files, then go on by themselves."""
    copy = hinge.with_name("hinge-2.ecad.json")
    app_saves(hinge, variable("pin", 8))
    model = ecad.combine(copy, hinge).model
    model.set_variable("pin", 6)
    third = new_copy(model)
    fourth = ecad.combine(hinge, copy).model.save(hinge.with_name("x.ecad.json"))
    both = ecad.combine(third, fourth)
    assert len(both.started_from) == 2
    [conflict] = both.conflicts
    assert conflict.key == "variables/pin/value"


def test_the_result_says_what_was_combined(hinge: Path):
    app_saves(hinge, variable("pin", 8))
    both = ecad.combine(hinge.with_name("hinge-2.ecad.json"))
    assert [path.name for path in both.files] == ["hinge-2.ecad.json", hinge.name]
    lines = str(both).splitlines()
    assert lines[0].startswith("Both started from hinge.ecad.json (version ")
    assert lines[1] == "ours: hinge-2.ecad.json"
    assert lines[3:] == [
        "theirs: hinge.ecad.json",
        "  Variable pin changed from 6 to 8 mm.",
    ]


def test_a_change_in_a_file_that_was_not_combined_is_mentioned(hinge: Path):
    copy = hinge.with_name("hinge-2.ecad.json")
    app_saves(hinge, variable("pin", 8))
    third = new_copy(ecad.combine(copy).model)
    app_saves(copy, variable("length", 70))
    [warning] = ecad.combine(third).warnings
    assert warning.startswith("hinge-2.ecad.json has changed too")


def test_a_lost_version_is_never_replaced_by_an_older_one(hinge: Path):
    copy = hinge.with_name("hinge-2.ecad.json")
    app_saves(hinge, variable("length", 90))
    third = new_copy(ecad.combine(copy).model)
    newest = kept.History(hinge.parent).of(hinge)[-1]
    app_saves(hinge, variable("length", 60))
    [note] = hinge.with_name(kept.FOLDER).glob(f"hinge.{newest.id}.*")
    note.unlink()
    with pytest.raises(ecad.MissingVersion, match="isn't kept any more"):
        ecad.combine(third, hinge)


def test_a_reused_name_is_not_a_later_version(hinge: Path):
    copy = hinge.with_name("hinge-2.ecad.json")
    model = ecad.open(copy)
    third = new_copy(model)
    copy.unlink()
    third.rename(hinge.with_name("mine.ecad.json"))
    fresh = new_copy(ecad.open(hinge))
    assert fresh == copy
    model = ecad.combine(hinge.with_name("mine.ecad.json"), fresh).model
    assert model.sketches["arm-outline"].dimensions["d2"] == 80


def test_a_late_save_does_not_make_an_old_version_new(hinge: Path):
    slow = ecad.open(hinge)
    app_saves(hinge, variable("pin", 8))
    new_copy(ecad.open(hinge))
    late = new_copy(slow)
    assert ecad.changes_in(hinge) == []
    assert ecad.combine(late, hinge).model.variables["pin"] == 8


def test_copying_the_folder_keeps_the_history(hinge: Path, tmp_path: Path):
    model = ecad.open(hinge)
    for length in (70, 80):
        model.set_variable("length", length)
        model.save(hinge, overwrite=True)
    other = tmp_path / "other"
    shutil.copytree(
        hinge.parent,
        other,
        copy_function=shutil.copyfile,
        ignore=shutil.ignore_patterns("other"),
    )
    assert ecad.changes_in(other / hinge.name) == []


def test_a_renamed_file_that_changed_needs_a_base(hinge: Path):
    copy = hinge.with_name("hinge-2.ecad.json")
    renamed = hinge.rename(hinge.with_name("lid.ecad.json"))
    assert ecad.combine(copy, renamed).theirs == []
    app_saves(renamed, variable("pin", 8))
    with pytest.raises(ecad.MissingVersion, match="pass it as base"):
        ecad.combine(copy, renamed)


def test_versions_are_only_kept_beside_their_own_file(hinge: Path):
    share = hinge.with_name("share")
    share.mkdir()
    model = ecad.open(hinge)
    model.file.variables[1].note = None
    clean = model.save(share / "clean.ecad.json")
    for path in (share / kept.FOLDER).iterdir():
        assert "Loose fit" not in path.read_text(encoding="utf-8")
    app_saves(hinge, variable("pin", 8))
    assert texts(ecad.changes_in(hinge)) == ["Variable pin changed from 6 to 8 mm."]
    assert ecad.combine(clean, hinge).model.variables["pin"] == 8


def test_a_save_counts_even_if_its_history_cannot_be_kept(tmp_path: Path):
    path = tmp_path / "a.ecad.json"
    path.write_bytes((EXAMPLES / "two-plates.ecad.json").read_bytes())
    (tmp_path / kept.FOLDER).write_text("in the way")
    model = ecad.open(path)
    with pytest.warns(UserWarning, match=r"a-2\.ecad\.json is saved, but"):
        copy = new_copy(model)
    assert model.path == copy
    assert ecad.open(copy).variables["length"] == 60


def test_three_rounds(hinge: Path):
    """The person changes, undoes and deletes things while the agent keeps going."""
    # Round 1: the person changes sizes and adds a step. The agent has a longer arm.
    app_saves(hinge, variable("length", 90), variable("pin", 8), add_boss)
    model = ecad.combine(hinge.with_name("hinge-2.ecad.json")).model
    model.parts["arm"].rename("Swing arm")
    model.set_variable("wall", 3)
    third = new_copy(model)

    # Round 2: the person undoes the length and the step. Both change the pin.
    app_saves(
        hinge, variable("length", 60), drop("boss", "boss-outline"), variable("pin", 9)
    )
    model = ecad.open(third)
    model.set_variable("pin", 7)
    model.save(third, overwrite=True)
    [conflict] = ecad.combine(third).conflicts
    assert conflict.key == "variables/pin/value"
    model = ecad.combine(third, choose={conflict.key: "theirs"}).model
    assert model.variables == {"length": 60, "pin": 9, "wall": 3}
    assert "boss" not in model.steps
    fourth = new_copy(model)

    # Round 3: the person deletes the arm's hole, and undoes the pin.
    app_saves(hinge, drop("arm-hole", "arm-hole-outline"), variable("pin", 6))
    before = hinge.read_bytes()
    both = ecad.combine(fourth)
    assert both.files[1] == hinge
    assert texts(both.theirs) == [
        'Removed sketch "Arm hole outline".',
        'Removed extrude "Arm hole".',
        "Variable pin changed from 9 to 6 mm.",
    ]
    assert both.conflicts == [] and both.warnings == []
    fifth = new_copy(both.model)
    final = ecad.open(fifth)
    assert final.problems == []
    assert final.variables == {"length": 60, "pin": 6, "wall": 3}
    assert final.parts["arm"].name == "Swing arm"
    assert final.parts["arm"].volume == 20 * 80 * 4
    assert hinge.read_bytes() == before
    assert ecad.combine(fifth).theirs == []  # nothing left to take in


# What the review found in combining


def late_boss(raw: Json) -> None:
    """The base's outline and hole now come after the arm."""
    steps = raw["documents"][0]["steps"]
    steps[4:] = [*steps[6:], *steps[4:6]]


def test_new_steps_stay_after_what_they_were_added_after():
    ours = edited(late_boss)
    theirs = edited(add_boss)
    file, _ = merge(edited(), ours, theirs)
    assert file
    order = [each.id for each in file.documents[0].steps]
    assert order[-4:] == ["base-hole-outline", "base-hole", "boss-outline", "boss"]


def test_steps_from_both_sides_in_one_part_are_a_warning(hinge: Path):
    copy = hinge.with_name("hinge-2.ecad.json")
    model = ecad.open(copy)
    knob = model.parts["base"].add_sketch("Knob outline", on="base/top")
    knob.circle(5, at=(10, 10))
    model.parts["base"].extrude(knob, 3, name="Knob")
    model.save(copy, overwrite=True)
    app_saves(hinge, add_step(extrude("slab", "base-outline", reverse=True)))
    [warning] = ecad.combine(copy).warnings
    assert 'part "base"' in warning and "base, base-hole, knob, slab" in warning


@pytest.mark.parametrize(
    ("ours", "theirs"),
    [
        (
            inside("dimensions", items=["l1"]),
            dimension("arm-outline", 1, 75),
        ),
        (
            field("arm-hole", "sketch", "base-outline"),
            field("arm-hole", "areas", [{"around": ["o1"]}]),
        ),
        (
            inside("shapes", start="p1"),
            inside("shapes", end="p4"),
        ),
    ],
)
def test_halves_of_one_thing_are_one_choice(ours: Edit, theirs: Edit):
    conflict = both_ways([ours], [theirs])
    assert conflict.ours and conflict.theirs


def test_two_new_names_for_one_variable_are_one_choice():
    def rename_again(raw: Json) -> None:
        text = json.dumps(raw).replace('"length', '"span')
        raw.clear()
        raw.update(json.loads(text))

    assert str(both_ways([rename_length], [rename_again])) == (
        "variables/length\n"
        "  ours: Variable length renamed to reach.\n"
        "  theirs: Variable length renamed to span."
    )
    # Also when another variable uses it
    before = variable("half", "length / 2")
    ours, theirs = edited(before, rename_length), edited(before, rename_again)
    _, [conflict] = merge(edited(before), ours, theirs)
    assert conflict.key == "variables/length"


def test_a_change_of_kind_does_not_hide_the_rest():
    def edit(raw: Json) -> None:
        size = step(raw, "arm-outline")["dimensions"][0]
        size.update(kind="horizontal", items=["p1", "p2"], value=25)
        step(raw, "arm-hole").pop("reverse")

    said = says(edit)
    assert any("changed from 20 to 25 mm" in each for each in said)
    assert any(each.startswith("Items of dimension d1") for each in said)


def test_the_order_of_edges_is_no_change():
    groups = data("bracket")["documents"][0]["steps"][-1]["groups"]
    groups[0]["edges"].reverse()
    assert says(field("round-corners", "groups", groups), name="bracket") == []


def test_a_sketch_that_no_longer_solves_is_a_warning(hinge: Path):
    """Each side has another way to say how deep the base is."""

    def swap(new: str, rule: Json) -> Edit:
        def edit(raw: Json) -> None:
            outline = step(raw, "base-outline")
            outline["dimensions"].pop(1)
            outline[new].append(rule)

        return edit

    copy = hinge.with_name("hinge-2.ecad.json")
    size = {"id": "d3", "kind": "distance", "items": ["l4"], "value": 45}
    app_saves(copy, swap("dimensions", size))
    app_saves(
        hinge,
        swap("constraints", {"id": "c6", "kind": "equal", "items": ["l1", "l2"]}),
    )
    assert ecad.open(copy).problems == [] and ecad.open(hinge).problems == []
    both = ecad.combine(copy)
    assert format.check(both.model.file) == []
    assert any("Can't be built together" in warning for warning in both.warnings)
    assert "base-outline" in str(both)


def test_every_change_of_the_last_round_comes_in(tmp_path: Path):
    """Sizes go up and down at random, and nothing the person did gets lost."""
    rnd = random.Random(1)
    path = tmp_path / "hinge.ecad.json"
    path.write_bytes((EXAMPLES / "two-plates.ecad.json").read_bytes())
    newest = new_copy(ecad.open(path))
    for _ in range(8):
        length = rnd.choice([60, 70, 80])
        app_saves(path, variable("length", length))
        model = ecad.combine(newest, path).model
        assert model.variables["length"] == length
        model.set_variable("pin", rnd.choice([5, 6, 7]))
        newest = new_copy(model)


def test_a_part_that_both_started_shows_both_starts():
    def start(id: str) -> Edit:
        new = {"id": id, "name": id, "kind": "extrude", "part": "lid"}
        new |= {"sketch": "base-outline", "operation": "new"}
        extent: Json = {"kind": "distance", "distance": 5}
        return add_step({**new, "extent": extent})

    def lid(raw: Json) -> None:
        raw["documents"][0]["parts"].append({"id": "lid", "name": "Lid"})

    base = edited(lid)
    ours, theirs = (
        edited(lid, start("post"), variable("pin", 9)),
        edited(lid, start("rib")),
    )
    _, [conflict] = merge(base, ours, theirs)
    assert ["post" in str(c) for c in conflict.ours] == [True]
    assert ["rib" in str(c) for c in conflict.theirs] == [True]
    file, _ = merge(base, ours, theirs, {conflict.key: "ours"})
    assert file == ours
    file, _ = merge(base, ours, theirs, {conflict.key: "theirs"})
    assert file == edited(lid, start("rib"), variable("pin", 9))


def lean(id: str, on: str, x: float, part: str = "arm") -> Json:
    place = {"kind": "lean", "on": on, "toward_x": x}
    return {"id": id, "name": id, "kind": "plane", "part": part, "place": place}


def test_a_plane_from_each_side_with_the_same_id_is_kept():
    ours = [add_step(lean("tilt", "arm/top", 5)), add_step(sketch("s", "tilt/plane"))]
    file, conflicts = merged(ours, [add_step(lean("tilt", "arm/top", 20))])
    assert file and conflicts == []
    steps = {each.id: each.model_dump() for each in file.documents[0].steps}
    assert steps["tilt"]["place"]["toward_x"] == 20
    assert steps["tilt-2"]["place"]["toward_x"] == 5
    assert steps["s"]["on"] == "tilt-2/plane"


def test_a_plane_follows_its_line_to_a_new_id():
    ours = [draw((1, 1)), add_step(lean("tilt", "arm-outline/l5", 5))]
    file, conflicts = merged(ours, [draw((8, 8))])
    assert file and conflicts == []
    steps = {each.id: each.model_dump() for each in file.documents[0].steps}
    assert steps["tilt"]["place"]["on"] == "arm-outline/l6"


def polygon(x: float, items: list[str] | None = None) -> Edit:
    """A new triangle with its center, as the page or Python draws it."""

    def edit(raw: Json) -> None:
        outline = step(raw, "arm-outline")
        corners = {"p5": [x, 0], "p6": [x - 6, 0], "p7": [x - 3, 5.196152]}
        outline["points"] += [{"id": id, "at": at} for id, at in corners.items()]
        outline["points"].append({"id": "p8", "at": [x - 3, 1.732051]})
        for id, start, end in (("l5", "p5", "p6"), ("l6", "p6", "p7")):
            line = {"id": id, "kind": "line", "start": start, "end": end}
            outline["shapes"].append(line)
        last = {"id": "l7", "kind": "line", "start": "p7", "end": "p5"}
        outline["shapes"].append(last)
        rule = {"id": "c6", "kind": "polygon", "items": items or ["l5", "l6", "l7"]}
        outline["constraints"].append(rule | {"center": "p8"})

    return edit


def test_a_polygon_from_each_side_keeps_its_own_sides_and_center():
    file, conflicts = merged([polygon(100)], [polygon(200)])
    assert file and conflicts == []
    assert format.check(file) == []
    [outline] = [s for s in file.documents[0].steps if s.id == "arm-outline"]
    assert isinstance(outline, Sketch)
    x = {point.id: point.at[0] for point in outline.points}
    starts = {s.id: x[s.start] for s in outline.shapes if isinstance(s, Line)}
    rules = [r for r in outline.constraints if r.kind == "polygon"]
    assert sorted(
        [*(starts[side] for side in rule.items), x[rule.center or ""]] for rule in rules
    ) == [[100, 94, 97, 97], [200, 194, 197, 197]]


def test_a_polygon_never_ends_up_on_an_open_shape():
    def open_it(raw: Json) -> None:
        step(raw, "arm-outline")["shapes"][1]["end"] = "p1"

    both_ways([keep_regular], [open_it])


def test_two_shapes_from_one_place_are_not_tied_together():
    def round_it(raw: Json) -> None:
        outline = step(raw, "arm-outline")
        outline["points"].append({"id": "p5", "at": [100, 0]})
        circle = {"id": "o9", "kind": "circle", "center": "p5", "radius": 3}
        outline["shapes"].append(circle)

    for ours, theirs in ((polygon(100), round_it), (round_it, polygon(100))):
        file, conflicts = merged([ours], [theirs])
        assert file and conflicts == []
        # Taking ours back again leaves all of theirs.
        apart, _ = set_apart([edited()], edited(ours), edited(theirs))
        left, conflicts = merge(apart, edited(), file)
        assert left and conflicts == []
        assert compare(edited(theirs), left) == []

    # The same drawing from both sides is still one, also when one side went on.
    file, conflicts = merged([polygon(100)], [polygon(100), variable("length", 80)])
    assert file and conflicts == []
    assert compare(edited(polygon(100), variable("length", 80)), file) == []
