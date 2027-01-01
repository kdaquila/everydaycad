"""Every part has a material, some are built in, and people can make their own."""

import json
from pathlib import Path
from typing import Any

import pytest
from test_gltf import plates

import everydaycad as ecad
from everydaycad import format
from everydaycad.changes import compare
from everydaycad.format_types import EcadFile, OwnMaterial
from everydaycad.materials import (
    BUILT_IN,
    KNOWN,
    PLAIN,
    dressed,
    from_color,
    materials_on,
    name_of,
)
from everydaycad.merge import merge

OLD = Path(__file__).parent / "files" / "0.1"
type Json = dict[str, Any]


def names(model: ecad.Model) -> dict[str, str]:
    return {id: model.materials[it.material].name for id, it in model.parts.items()}


# Your own


def test_a_new_part_has_the_plain_one_and_the_file_says_so(tmp_path: Path):
    model, [a, b] = plates("A", "B")
    assert (a.material, b.material) == (PLAIN, PLAIN)
    text = model.save(tmp_path / "a.ecad.json").read_text("utf-8")
    assert text.count('"material": "plain"') == 2
    assert '"materials"' not in text and '"color"' not in text


def test_making_one_and_changing_every_part_that_has_it(tmp_path: Path):
    model, [a, b, c] = plates("A", "B", "C")
    red = model.add_material("Red plastic", base="plastic", color="#c0392b")
    assert (red.id, red.name) == ("red-plastic", "Red plastic")
    assert (red.base, red.color, red.shaded_color) == ("plastic", "#c0392b", None)
    a.material = red
    b.material = "Red plastic"
    c.material = "brass"
    copy = model.insert_part(a)
    assert [it.id for it in red.parts] == ["a", "b", copy.id]

    red.color, red.base = "#ff0000", "rubber"
    red.rename("Rubber")
    seen = dressed(model.file)
    assert seen["a"] == seen["b"] == seen[copy.id] != seen["c"]
    assert (seen["a"].look.color, seen["a"].look.shaded) == ("#ff0000", "#ff0000")
    assert seen["a"].look.roughness == KNOWN["rubber"].look.roughness
    red.shaded_color = "#00ff00"
    assert dressed(model.file)["a"].look.shaded == "#00ff00"

    again = ecad.open(model.save(tmp_path / "a.ecad.json"))
    own = again.materials["Rubber"]
    assert again.parts["a"].material == own.id == "red-plastic"
    assert (own.color, own.shaded_color, own.base) == ("#ff0000", "#00ff00", "rubber")
    own.shaded_color = None
    assert '"shaded_color"' not in format.to_text(again.file)


def test_the_file_only_has_the_finish_and_the_colors(tmp_path: Path):
    model, _ = plates("A")
    own = model.add_material("Curtain", base="velvet", color="#335577")
    assert own.copy().base == "velvet"
    own.shaded_color = "#335577"
    text = model.save(tmp_path / "a.ecad.json").read_text("utf-8")
    [saved, _] = json.loads(text)["materials"]
    assert saved == {
        **{"id": "curtain", "name": "Curtain", "base": "velvet"},
        **{"color": "#335577", "shaded_color": "#335577"},
    }
    # Without a color, it starts with that of its base.
    assert model.add_material("Desk", base="oak").color == KNOWN["oak"].look.color


@pytest.mark.parametrize("name", ["varnished walnut", "velvet"])
def test_a_picture_shows_coat_and_sheen(tmp_path: Path, name: str):
    model, [a] = plates("A")
    a.material = name

    def picture() -> bytes:
        path = tmp_path / "a.png"
        return model.picture(path, size=(80, 60), realistic=True).read_bytes()

    before = picture()
    bare = "oiled walnut" if name.startswith("varnished") else "matte paint"
    a.material = model.add_material("Bare", base=bare, color=KNOWN[name].look.color)
    assert picture() != before


def test_what_cannot_be():
    model, [a] = plates("A")
    other = ecad.new("Other").add_material("Red", color="#c0392b")
    steel = model.materials["steel"]
    assert steel.is_built_in and list(model.materials) == list(BUILT_IN)
    for change in (
        lambda: setattr(steel, "color", "#ffffff"),
        lambda: setattr(steel, "shaded_color", "#ffffff"),
        lambda: setattr(steel, "base", "brass"),
        lambda: steel.rename("Iron"),
        steel.remove,
    ):
        with pytest.raises(ValueError, match="built in, so it can't be changed"):
            change()
    with pytest.raises(ValueError, match='no material "tin"'):
        a.material = "tin"
    with pytest.raises(ValueError, match="isn't in this model"):
        a.material = other
    with pytest.raises(ValueError, match="Every part has a material"):
        a.material = None
    red = model.add_material("Red", color="#c0392b")
    for wrong in ("red", "#ABCDEF", "#fff"):
        with pytest.raises(ValueError, match="six digits or small letters"):
            red.color = wrong
    with pytest.raises(ValueError, match=r'not "stel"\. Did you mean "steel"'):
        red.base = "stel"  # pyrefly: ignore[bad-argument-type]
    with pytest.raises(ValueError, match=r'"terracotta", not "Red"\.$'):
        model.add_material("Pink", base="Red")  # pyrefly: ignore[bad-argument-type]
    assert (red.color, red.base) == ("#c0392b", "plain")
    assert list(model.materials) == [*BUILT_IN, "red"]
    with pytest.raises(AttributeError, match="color of its material"):
        a.color  # type: ignore[attr-defined]  # noqa: B018


def test_a_copy_of_one_is_another_one():
    model, [a] = plates("A")
    first = model.materials["steel"].copy()
    assert (first.id, first.name) == ("steel-2", "Steel 2")
    assert model.add_material("Steel").id == "steel-3"
    first.shaded_color = "#123456"
    second = first.copy()
    assert (second.name, second.shaded_color) == ("Steel 3", "#123456")
    a.material = second
    first.color = "#ffffff"
    assert dressed(model.file)["a"].look.color == model.materials["steel"].color


def test_removing_one_puts_its_parts_on_the_plain_one():
    model, [a, b] = plates("A", "B")
    red = model.add_material("Red", color="#c0392b")
    a.material = red
    copy = model.insert_part(a)
    assert [it.id for it in red.remove()] == ["a"]
    assert (a.material, b.material, copy.material) == (PLAIN, PLAIN, PLAIN)
    assert copy.follows_material
    assert '"materials"' not in format.to_text(model.file)
    assert not model.problems
    with pytest.raises(ValueError, match="isn't in this model any more"):
        red.color = "#ffffff"


def test_a_picture_is_shaded_unless_it_is_to_be_realistic(tmp_path: Path):
    model, [a] = plates("A")
    a.material = "brass"

    def picture(**how: Any) -> bytes:
        path = model.picture(tmp_path / "a.png", size=(80, 60), **how)
        return path.read_bytes()

    shaded, realistic = picture(), picture(realistic=True)
    assert shaded != realistic
    assert picture(realistic=True, light="studio") == realistic
    assert picture(light="outdoors") == picture(realistic=True, light="outdoors")
    assert picture(light="outdoors") != realistic


# In the file


def test_a_part_without_one_gets_the_plain_one_but_a_copy_does_not():
    model, [a] = plates("A")
    model.insert_part(a)
    data = json.loads(format.to_text(model.file))
    parts = data["documents"][0]["parts"]
    assert "material" not in parts[1]
    del parts[0]["material"]
    file, problems = format.parse(json.dumps(data))
    assert not problems
    assert [part.material for part in file.documents[0].parts] == [PLAIN, None]


def test_a_material_that_is_not_there_is_a_problem_and_the_part_looks_plain():
    model, [a] = plates("A")
    red = model.add_material("Dark red", color="#c0392b")
    a.material = red
    data = json.loads(format.to_text(model.file))
    [part] = data["documents"][0]["parts"]
    for wrong, said in (
        ("steal", 'Did you mean "steel"?'),
        ("darkred", 'Did you mean "dark-red"?'),
    ):
        part["material"] = wrong
        file, [problem] = format.parse(json.dumps(data))
        assert said in problem.message
        assert problem.where.endswith("parts/a/material")
        assert dressed(file)["a"].material == PLAIN
    part["material"] = "steel"
    data["materials"][0]["id"] = "steel"
    file, [problem] = format.parse(json.dumps(data))
    assert "built in has this id" in problem.message
    assert dressed(file)["a"].look.color != "#c0392b"


def test_old_files_open_with_materials_for_their_colors(tmp_path: Path):
    path = tmp_path / "hammer.ecad.json"
    path.write_bytes((OLD / "hammer.ecad.json").read_bytes())
    model = ecad.open(path)
    assert not model.problems
    assert names(model) == {
        "flange": "Tan wood",
        "center-pin": "steel",
        "shank": "Tan wood 2",
        "knuckle": "Brown",
        "moulding": "Brown wood",
        "underfelt": "Red felt",
        "felt": "Cream felt",
        "wire": "steel",
    }
    look = dressed(model.file)["underfelt"].look
    assert (look.color, look.shaded, look.roughness) == ("#8f3b34", "#8f3b34", 1)
    model.save()  # Nothing changed, so the file stays as it is.
    assert path.read_bytes() == (OLD / "hammer.ecad.json").read_bytes()
    model.parts["wire"].material = "brass"
    saved = json.loads(model.save().read_bytes())
    assert (saved["version"], saved["needs"]) == (2, "0.2")
    assert not any("color" in it for it in saved["documents"][0]["parts"])


def test_old_copies_keep_how_they_looked():
    file, problems = format.read(OLD / "scissors.ecad.json")
    assert not problems
    [own] = file.materials or []
    assert (own.name, own.color) == ("Yellow steel", "#d9a441")
    assert own.base == "steel"  # as they have the material of their original
    said = {it.id: it.material for home in file.documents for it in home.parts}
    assert said == {
        "link": "steel",
        "lower-left": None,
        "lower-right": None,
        "upper-left": own.id,
        "upper-right": own.id,
    }
    assert materials_on(file)["lower-left"] == "steel"


def old(*parts: Json) -> str:
    home: Json = {"id": "a", "name": "A", "parts": list(parts)}
    home |= {"steps": [], "joints": []}
    return json.dumps({"version": 1, "variables": [], "documents": [home]})


def test_equal_old_colors_share_one_and_ids_do_not_depend_on_the_rest():
    red = {"color": "#c0392b"}
    parts: list[Json] = [
        {"id": "a", "name": "A", "material": "plastic", **red},
        {"id": "b", "name": "B", "material": "plastic", **red},
        {"id": "c", "name": "C", **red},
        {"id": "d", "name": "D", "color": "#a9bccd"},
        {"id": "e", "name": "E", "material": "wood", "color": KNOWN["oak"].look.color},
        {"id": "f", "name": "F"},
        {"id": "g", "name": "G", "material": "plastic", "color": "#e74c3c"},
    ]
    file, problems = format.parse(old(*parts))
    assert not problems
    own = {it.id: it.name for it in file.materials or []}
    assert own == {
        "red-plastic-c0392b": "Red plastic",
        "red-c0392b": "Red",
        "red-plastic-e74c3c": "Red plastic 2",
    }
    said = [it.material for it in file.documents[0].parts]
    assert said == [
        *("red-plastic-c0392b", "red-plastic-c0392b", "red-c0392b"),
        *("plain", "oak", "plain", "red-plastic-e74c3c"),
    ]
    file, _ = format.parse(old(parts[-1]))
    assert file.documents[0].parts[0].material == "red-plastic-e74c3c"


@pytest.mark.parametrize("color", ["red", 5, "#C0392B", ["#c0392b"], {}])
def test_a_wrong_color_in_an_old_file_is_still_a_mistake(color: object):
    with pytest.raises(format.FormatError, match="six digits or small letters"):
        format.parse(old({"id": "a", "name": "A", "color": color}))


@pytest.mark.parametrize(
    "broken",
    [
        {"documents": 5},
        {"documents": [5]},
        {"documents": [{"parts": 5, "steps": [{}]}]},
        {"documents": [{"parts": [5, {"id": []}], "steps": [{"kind": "insert"}]}]},
        {"documents": [{"parts": [{"id": "a", "color": "#ffffff", "material": 5}]}]},
    ],
)
def test_an_old_file_that_is_all_wrong_is_only_refused(broken: Json):
    with pytest.raises(format.FormatError):
        format.parse(json.dumps({"version": 1, "variables": [], **broken}))


@pytest.mark.parametrize(
    ("color", "name"),
    [
        *(("#c0392b", "Red"), ("#d9a441", "Yellow"), ("#f1c40f", "Yellow")),
        *(("#27ae60", "Green"), ("#1abc9c", "Teal"), ("#2980b9", "Blue")),
        *(
            ("#8e44ad", "Purple"),
            ("#e84393", "Pink"),
            ("#8b5a2b", "Brown"),
            ("#e67e22", "Orange"),
        ),
        *(("#000000", "Black"), ("#ffffff", "White"), ("#808080", "Gray")),
        *(("#333333", "Dark gray"), ("#dddddd", "Light gray")),
        *(("#0b2545", "Dark blue"), ("#bfe3ff", "Light blue")),
    ],
)
def test_colors_have_the_names_that_people_give_them(color: str, name: str):
    assert name_of(color) == name


def test_what_a_color_from_another_program_becomes():
    assert from_color(None, None).material == PLAIN
    assert from_color(None, "Steel").material == "steel"
    assert from_color(None, "1.4301").material == PLAIN
    assert from_color(None, "Wood").material == "oak"
    assert from_color("#9da1a8", "steel").material == "steel"  # nearly its own
    red = from_color("#c0392b", "plastic")
    assert (red.material, red.name) == (None, "Red plastic")
    assert red.made == {
        **{"name": "Red plastic", "base": "plastic", "color": "#c0392b"},
    }
    assert from_color("#c0392b", " My  red ").name == "My red"


# From before release 0.2, when each had numbers of its own


def with_numbers(*own: Json, on: str) -> str:
    parts = [{"id": "a", "name": "A", "material": on}]
    home = {"id": "a", "name": "A", "parts": parts, "steps": [], "joints": []}
    data: Json = {
        "version": 2,
        "variables": [],
        "documents": [home],
        "materials": [*own],
    }
    return json.dumps(data)


def numbers(**more: object) -> Json:
    return {"color": "#c0392b", "roughness": 0.9, "metallic": 0, "opacity": 1, **more}


def test_an_older_one_keeps_its_colors_and_gets_a_finish():
    velvet: Json = {"id": "v", "name": "V", "shaded": {"color": "#aa0000"}}
    velvet["realistic"] = numbers(
        sheen={"amount": 1, "roughness": 0.5, "color": "#ffffff"}
    )
    felt = {"id": "f", "name": "F", "realistic": numbers(texture="felt")}
    desk = {"id": "w", "name": "W", "realistic": numbers(texture="wood")}
    file, problems = format.parse(with_numbers(velvet, felt, desk, on="v"))
    assert not problems
    assert [(it.base, it.color, it.shaded_color) for it in file.materials or []] == [
        ("plain", "#c0392b", "#aa0000"),
        ("felt", "#c0392b", None),
        ("oak", "#c0392b", None),
    ]
    assert dressed(file)["a"].material == "v"


def test_an_older_one_with_an_id_that_is_built_in_now_gets_another():
    leather = {"id": "leather", "name": "Leather", "realistic": numbers()}
    second = {"id": "leather-2", "name": "Leather 2", "realistic": numbers()}
    file, problems = format.parse(with_numbers(leather, second, on="leather"))
    assert not problems
    assert [it.id for it in file.materials or []] == ["leather-3", "leather-2"]
    assert file.documents[0].parts[0].material == "leather-3"


def test_wood_is_oak_now_unless_someone_made_a_wood():
    file, problems = format.parse(with_numbers(on="wood"))
    assert not problems
    assert file.documents[0].parts[0].material == "oak"
    own = {"id": "wood", "name": "Wood", "base": "maple", "color": "#c0392b"}
    file, problems = format.parse(with_numbers(own, on="wood"))
    assert not problems
    assert file.documents[0].parts[0].material == "wood"


@pytest.mark.parametrize("wrong", [5, {"id": []}, {"realistic": {"color": 5}}])
def test_an_older_one_that_is_all_wrong_is_only_refused(wrong: Any):
    with pytest.raises(format.FormatError):
        format.parse(with_numbers(wrong, on="plain"))


def test_the_name_that_base_had_is_said_with_the_one_it_has_now():
    own = {"id": "desk", "name": "Desk", "finish": "maple", "color": "#c0392b"}
    with pytest.raises(format.FormatError) as found:
        format.parse(with_numbers(own, on="desk"))
    said = "isn't a field here. That is called \"base\" now."
    assert [(it.where, it.message) for it in found.value.problems] == [
        ("materials/desk/finish", said)
    ]
    with pytest.raises(format.FormatError, match="has that already"):
        format.parse(with_numbers({**own, "base": "oak"}, on="desk"))
    model, _ = plates("A")
    with pytest.raises(TypeError, match='Did you mean "base"'):
        model.add_material("Desk", finish="oak")  # type: ignore[call-arg]


# Two sides that change one file


def with_own(id: str, name: str, color: str) -> OwnMaterial:
    return OwnMaterial(id=id, name=name, base="plain", color=color)


def start() -> tuple[EcadFile, EcadFile, EcadFile]:
    model, [a, _] = plates("A", "B")
    model.file.materials = [with_own("red", "Red", "#c0392b")]
    a.material = "red"
    file = format.reread(model.file)
    return file, file.model_copy(deep=True), file.model_copy(deep=True)


def test_changes_to_materials_in_words():
    before, after, _ = start()
    [red] = after.materials or []
    red.base, red.color, red.shaded_color = "steel", "#ff0000", "#aa0000"
    after.documents[0].parts[1].material = "red"
    after.materials = [red, with_own("blue", "Blue", "#0000ff")]
    said = [str(it) for it in compare(before, after)]
    assert 'Added material "Blue", plain in #0000ff.' in said
    assert 'Material of part "B" changed from plain to "Red".' in said
    assert 'Base of material "Red" changed from plain to steel.' in said
    assert 'Color of material "Red" changed from #c0392b to #ff0000.' in said
    assert (
        'Simple color of material "Red" changed from that of Realistic to #aa0000.'
    ) in said


def test_different_new_ones_with_one_id_are_both_kept():
    base, ours, theirs = start()
    for file, color in ((ours, "#0000ff"), (theirs, "#0000aa")):
        file.materials = [*(file.materials or []), with_own("blue", "Blue", color)]
        file.documents[0].parts[1].material = "blue"
    theirs.documents[0].parts[1].material = PLAIN
    both, conflicts = merge(base, ours, theirs)
    assert both and not conflicts
    own = {it.id: it.color for it in both.materials or []}
    assert own == {"red": "#c0392b", "blue": "#0000aa", "blue-2": "#0000ff"}
    assert both.documents[0].parts[1].material == "blue-2"


def test_removing_one_that_the_other_side_starts_to_use_is_a_choice():
    base, ours, theirs = start()
    ours.materials = None
    ours.documents[0].parts[0].material = PLAIN
    theirs.documents[0].parts[1].material = "red"
    both, conflicts = merge(base, ours, theirs)
    assert both is None and len(conflicts) == 1
    for side in ("ours", "theirs"):
        both, left = merge(base, ours, theirs, {conflicts[0].key: side})
        assert both and not left and not format.check(both)


def test_removing_the_last_one_on_one_side_takes_it_out():
    base, ours, theirs = start()
    ours.materials = None
    ours.documents[0].parts[0].material = PLAIN
    both, conflicts = merge(base, ours, theirs)
    assert both and not conflicts and both.materials is None


def test_wood_in_a_script_means_oak_and_not_wool():
    part = ecad.new("Desk").add_part("Leg")
    with pytest.raises(LookupError, match='Did you mean "oak"'):
        part.material = "wood"
    with pytest.raises(ValueError, match='Did you mean "oak"'):
        part._model.add_material("Leg wood", base="wood")  # type: ignore[arg-type]


def test_the_examples_use_all_of_their_materials():
    for path in (Path(__file__).parents[2] / "examples").glob("*.ecad.json"):
        model = ecad.open(path)
        own = {it.id for it in model.file.materials or []}
        used = {it.material for home in model.file.documents for it in home.parts}
        assert own <= used, path.name
