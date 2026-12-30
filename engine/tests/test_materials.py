"""Every part has a material, some are built in, and people can make their own."""

import json
from pathlib import Path
from typing import Any

import pytest
from test_gltf import plates

import everydaycad as ecad
from everydaycad import format
from everydaycad.changes import compare
from everydaycad.format_types import Coat, EcadFile, OwnMaterial, RealisticLook
from everydaycad.materials import (
    BUILT_IN,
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
    red = model.add_material("Red plastic", like="plastic", color="#c0392b")
    assert (red.id, red.name) == ("red-plastic", "Red plastic")
    assert (red.roughness, red.metallic, red.opacity) == (0.38, 0, 1)
    a.material = red
    b.material = "Red plastic"
    c.material = "brass"
    copy = model.insert_part(a)
    assert [it.id for it in red.parts] == ["a", "b", copy.id]

    red.color, red.roughness, red.opacity = "#ff0000", 0.9, 0.5
    red.rename("Rubber")
    seen = dressed(model.file)
    assert seen["a"] == seen["b"] == seen[copy.id] != seen["c"]
    assert (seen["a"].look.color, seen["a"].look.shaded) == ("#ff0000", "#ff0000")
    red.shaded_color = "#00ff00"
    assert dressed(model.file)["a"].look.shaded == "#00ff00"

    again = ecad.open(model.save(tmp_path / "a.ecad.json"))
    own = again.materials["Rubber"]
    assert again.parts["a"].material == own.id == "red-plastic"
    assert (own.color, own.shaded_color, own.roughness) == ("#ff0000", "#00ff00", 0.9)
    own.shaded_color = None
    assert '"shaded"' not in format.to_text(again.file)


def test_a_coat_and_a_sheen_are_in_the_file_only_if_there_are_any(tmp_path: Path):
    model, [a] = plates("A")
    velvet = model.add_material("Velvet", coat=0.5, sheen=1, sheen_color="#ff8800")
    a.material = velvet
    assert (velvet.coat, velvet.coat_roughness) == (0.5, 0.1)
    assert (velvet.sheen, velvet.sheen_roughness) == (1, 0.5)
    velvet.coat_roughness, velvet.sheen_roughness = 0.2, 0.7

    again = ecad.open(model.save(tmp_path / "a.ecad.json"))
    [saved] = json.loads(format.to_text(again.file))["materials"]
    assert saved["realistic"]["coat"] == {"amount": 0.5, "roughness": 0.2}
    sheen = {"amount": 1, "roughness": 0.7, "color": "#ff8800"}
    assert saved["realistic"]["sheen"] == sheen
    own = again.materials["Velvet"]
    copy = own.copy()
    assert own._look == velvet._look == copy._look
    copy.remove()

    own.coat = 0
    assert own.coat_roughness == 0.2  # for when it gets one again
    own.coat_roughness = 0.1
    own.sheen, own.sheen_roughness, own.sheen_color = 0, 0.5, "#ffffff"
    text = format.to_text(again.file)
    assert '"coat"' not in text and '"sheen"' not in text

    for wrong in (-0.1, 1.1):
        with pytest.raises(ValueError, match=r"^coat has to be at (most 1|least 0)"):
            own.coat = wrong
    with pytest.raises(
        ValueError, match=r"^sheen_color .* six digits or small letters"
    ):
        own.sheen_color = "red"
    with pytest.raises(ValueError, match=r"^sheen_roughness has to be at most 1"):
        model.add_material("Wrong", sheen_roughness=1.5)
    with pytest.raises(ValueError, match="built in, so it can't be changed"):
        model.materials["felt"].sheen = 1


def test_a_texture_stays_when_a_coat_is_set(tmp_path: Path):
    model, _ = plates("A")
    own = model.add_material("Varnished", like="wood", coat=0.8)
    own.sheen = 0.5
    own.roughness = 0.6
    assert (own.texture, own.coat, own.sheen) == ("wood", 0.8, 0.5)
    own.texture = None
    again = ecad.open(model.save(tmp_path / "a.ecad.json")).materials["Varnished"]
    assert (again.texture, again.coat, again.sheen) == (None, 0.8, 0.5)


def test_a_picture_leaves_out_coat_and_sheen(tmp_path: Path):
    model, [a] = plates("A")
    a.material = own = model.materials["plastic"].copy()

    def picture() -> bytes:
        path = tmp_path / "a.png"
        return model.picture(path, size=(80, 60), realistic=True).read_bytes()

    before = picture()
    own.coat, own.sheen = 1, 1
    assert picture() == before


def test_what_cannot_be():
    model, [a] = plates("A")
    other = ecad.new("Other").add_material("Red", color="#c0392b")
    steel = model.materials["steel"]
    assert steel.is_built_in and list(model.materials) == list(BUILT_IN)
    for change in (
        lambda: setattr(steel, "color", "#ffffff"),
        lambda: setattr(steel, "shaded_color", "#ffffff"),
        lambda: steel.rename("Iron"),
        steel.remove,
    ):
        with pytest.raises(ValueError, match="built in, so it can't be changed"):
            change()
    with pytest.raises(ValueError, match='no material "gold"'):
        a.material = "gold"
    with pytest.raises(ValueError, match="isn't in this model"):
        a.material = other
    with pytest.raises(ValueError, match="Every part has a material"):
        a.material = None
    red = model.add_material("Red", color="#c0392b")
    for wrong in ("red", "#ABCDEF", "#fff"):
        with pytest.raises(ValueError, match="six digits or small letters"):
            red.color = wrong
    with pytest.raises(ValueError, match="at most 1"):
        red.opacity = 2
    assert (red.color, red.opacity) == ("#c0392b", 1)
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
    assert (own.name, own.realistic.color) == ("Yellow steel", "#d9a441")
    assert own.realistic.metallic == 1  # as they have the material of their original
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
        {"id": "e", "name": "E", "material": "wood", "color": "#d9a566"},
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
        *("plain", "wood", "plain", "red-plastic-e74c3c"),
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
    assert from_color("#a9adb3", "steel").material == "steel"  # nearly its own
    red = from_color("#c0392b", "plastic")
    assert (red.material, red.name) == (None, "Red plastic")
    assert red.realistic and red.realistic.roughness == 0.38
    assert red.made and set(red.made["realistic"]) == {
        *("color", "roughness", "metallic", "opacity", "texture"),
    }
    assert from_color("#c0392b", " My  red ").name == "My red"


# Two sides that change one file


def with_own(id: str, name: str, color: str) -> OwnMaterial:
    look = RealisticLook(color=color, roughness=0.5, metallic=0, opacity=1)
    return OwnMaterial(id=id, name=name, realistic=look)


def start() -> tuple[EcadFile, EcadFile, EcadFile]:
    model, [a, _] = plates("A", "B")
    model.file.materials = [with_own("red", "Red", "#c0392b")]
    a.material = "red"
    file = format.reread(model.file)
    return file, file.model_copy(deep=True), file.model_copy(deep=True)


def test_changes_to_materials_in_words():
    before, after, _ = start()
    [red] = after.materials or []
    red.realistic.roughness = 0.9
    red.realistic.color = "#ff0000"
    after.documents[0].parts[1].material = "red"
    after.materials = [red, with_own("blue", "Blue", "#0000ff")]
    said = [str(it) for it in compare(before, after)]
    assert 'Added material "Blue", #0000ff.' in said
    assert 'Material of part "B" changed from plain to "Red".' in said
    assert (
        'Realistic look of material "Red" changed: color from #c0392b to #ff0000 and '
        "roughness from 0.5 to 0.9."
    ) in said


def test_a_new_coat_in_words():
    before, after, _ = start()
    [red] = after.materials or []
    red.realistic.coat = Coat(amount=0.5, roughness=0.1)
    [said] = [str(it) for it in compare(before, after)]
    assert said == (
        'Realistic look of material "Red" changed: coat amount from 0 to 0.5.'
    )
    [said] = [str(it) for it in compare(after, before)]
    assert "coat amount from 0.5 to 0" in said


def test_different_new_ones_with_one_id_are_both_kept():
    base, ours, theirs = start()
    for file, color in ((ours, "#0000ff"), (theirs, "#0000aa")):
        file.materials = [*(file.materials or []), with_own("blue", "Blue", color)]
        file.documents[0].parts[1].material = "blue"
    theirs.documents[0].parts[1].material = PLAIN
    both, conflicts = merge(base, ours, theirs)
    assert both and not conflicts
    own = {it.id: it.realistic.color for it in both.materials or []}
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
