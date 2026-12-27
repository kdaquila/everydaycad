"""Materials, colors and lights: in Python, in pictures and in a `.glb`."""

import json
from multiprocessing import Pipe
from pathlib import Path
from typing import Any, cast, get_args

import numpy as np
import pytest
from build123d import Solid
from test_gltf import Glb, plates
from test_picture import pixels, rgb

import everydaycad as ecad
from everydaycad import format
from everydaycad import rebuild as rebuilding
from everydaycad.format_types import Material, Part
from everydaycad.looks import (
    LIGHTS,
    MATERIALS,
    PART_COLORS,
    Lamps,
    Light,
    is_dark,
    look_of,
)
from everydaycad.picture import BACKGROUND, EDGE, EDGE_ON_DARK, draw
from everydaycad.worker import Build, _Desk

SIZE = (160, 120)
BOX = Solid.make_box(40, 30, 20)


def look(**fields: Any):
    return look_of(Part(id="a", name="A", **fields), 0)


def top(light: Light | None = None, **fields: Any) -> list[int]:
    """The color in the middle of a box, seen from above."""
    image = pixels(draw([BOX], "top", SIZE, looks=[look(**fields)], light=light))
    return image[60, 80].tolist()


def test_every_material_and_light_has_its_numbers():
    schema = Path(__file__).parents[2] / "schema" / "ecad.schema.json"
    listed = json.loads(schema.read_text("utf-8"))["$defs"]["Material"]["enum"]
    assert list(MATERIALS) == listed == list(get_args(Material.__value__))
    assert get_args(Light.__value__) == LIGHTS


def test_a_color_wins_over_the_material_and_the_place_in_the_list():
    assert look().color == PART_COLORS[0]
    assert look_of(Part(id="a", name="A"), 6).color == PART_COLORS[1]
    brass = look(material="brass")
    painted = look(material="brass", color="#112233")
    assert painted.color == "#112233" != brass.color
    assert (painted.metalness, painted.roughness) == (1, brass.roughness)


def test_setting_changing_and_saving(tmp_path: Path):
    model, [a, b] = plates("A", "B")
    lid = model.add_part("Lid", material="acrylic", color="#aabbcc")
    a.material = "cast iron"
    b.color = "#c0392b"
    lid.color = None
    again = ecad.open(model.save(tmp_path / "a.ecad.json"))
    seen = [(part.material, part.color) for part in again.parts.values()]
    assert seen == [("cast iron", None), (None, "#c0392b"), ("acrylic", None)]

    a.material = None
    assert '"material": "cast iron"' not in format.to_text(model.file)
    with pytest.raises(ValueError, match="should be 'steel', 'cast iron'"):
        a.material = cast(Material, "gold")
    for wrong in ("red", "#ABCDEF", "#fff"):
        with pytest.raises(ValueError, match="six digits or small letters"):
            b.color = wrong
    assert (a.material, b.color) == (None, "#c0392b")


def test_a_new_look_builds_nothing_again(monkeypatch: pytest.MonkeyPatch):
    built: list[str] = []
    extrude = rebuilding.extrude

    def counted(*args: Any, **kwargs: Any) -> Any:
        built.append("extrude")
        return extrude(*args, **kwargs)

    monkeypatch.setattr(rebuilding, "extrude", counted)

    # In Python.
    model, [part] = plates("A")
    solid = part.solid
    count = len(built)
    assert count > 0
    part.material, part.color = "brass", "#c0392b"
    assert part.solid is solid
    assert len(built) == count

    # In the app, where the page is told that the shape is still the same one.
    desk = _Desk(Pipe()[0])

    def key() -> str:
        data = format.to_text(model.file).encode()
        message = desk._build(Build("a.ecad.json", "r", data)).message
        size = int.from_bytes(message[:4], "little")
        [shown] = json.loads(message[4 : 4 + size])["parts"]
        return shown["key"]

    before = key()
    count = len(built)
    part.material, part.color = "steel", None
    assert key() == before
    assert len(built) == count


def test_a_plain_picture_shows_the_color_whatever_the_material():
    red = top(color="#c0392b")
    assert red[0] > 2 * red[1]
    assert red == top(color="#c0392b", material="steel")
    # Glass would hide what it is, so only a light makes it see-through.
    assert top(material="acrylic") == top(color=look(material="acrylic").color)


def test_dark_parts_get_light_edges():
    dark, light = look(material="plastic"), look(material="felt")
    assert is_dark(dark)
    assert not is_dark(light)

    def has(color: str, image: np.ndarray) -> bool:
        return bool((abs(image - rgb(color)).sum(axis=2) < 12).any())

    size = (640, 480)
    seen = [pixels(draw([BOX], "corner", size, looks=[it])) for it in (dark, light)]
    assert has(EDGE_ON_DARK, seen[0])
    assert not has(EDGE_ON_DARK, seen[1])
    assert has(EDGE, seen[1])


def test_each_light_looks_different_and_leaves_the_background():
    images = [
        pixels(draw([BOX], "corner", SIZE, looks=[look(material="brass")], light=light))
        for light in (None, *get_args(Light.__value__))
    ]
    assert all(image[0, 0].tolist() == rgb(BACKGROUND) for image in images)
    for i, image in enumerate(images):
        assert all((image != other).any() for other in images[:i])


@pytest.mark.parametrize("light", LIGHTS)
def test_materials_can_be_told_apart_in_every_light(light: Light):
    seen = {material: top(light, material=material) for material in MATERIALS}
    assert len({tuple(color) for color in seen.values()}) == len(MATERIALS)
    assert sum(seen["plastic"]) < sum(seen["cast iron"]) < sum(seen["aluminum"])
    red, _, blue = seen["brass"]
    assert red > blue + 40


def test_what_was_lit_before_does_not_change_a_color():
    ways = np.random.default_rng(1).normal(size=(60, 3))
    ways /= np.linalg.norm(ways, axis=1, keepdims=True)
    toward = np.array((0.0, 0.0, 1.0))
    lamps, brass = Lamps("studio", toward), look(material="brass")
    lamps.on(ways[:40], look(material="wood"))
    lamps.on(ways[:40], brass)
    seen = lamps.on(ways, brass)
    alone = [Lamps("studio", toward).on(way[None], brass)[0] for way in ways[::10]]
    assert np.allclose(seen[::10], alone)


def test_what_is_behind_clear_plastic_shows_through():
    behind = Solid.make_box(40, 30, 5).translate((0, 0, -10))

    def middle(color: str) -> np.ndarray:
        looks = [look(material="acrylic"), look(color=color)]
        image = pixels(draw([BOX, behind], "top", SIZE, looks=looks, light="studio"))
        return image[60, 80]

    red, blue = middle("#c0392b"), middle("#2b39c0")
    assert red[0] > blue[0] + 40
    assert blue[2] > red[2] + 40


def test_a_light_that_is_not_there(tmp_path: Path):
    model, _ = plates("A")
    with pytest.raises(ValueError, match=r'no light "disco"\. Pick one of studio'):
        model.picture(tmp_path / "a.png", light=cast(Light, "disco"))
    assert model.picture(tmp_path / "a.png", light="workshop").exists()


def test_materials_in_a_glb(tmp_path: Path):
    model, [a, b, c, d, _] = plates("A", "B", "C", "D", "E")
    a.material = b.material = c.material = "brass"
    c.color = "#ffffff"
    d.material = "acrylic"
    glb = Glb(model.export(tmp_path / "a.glb"))

    def of(part: str) -> dict[str, Any]:
        [piece] = glb.json["meshes"][glb.parts[part]["mesh"]]["primitives"]
        return glb.json["materials"][piece["material"]]

    brass = of("a")
    assert brass["name"] == "brass"
    assert brass["extras"] == {"material": "brass"}
    # glTF wants colors by amount of light: 214, 162 and 74 of 255 on a screen.
    assert brass["pbrMetallicRoughness"] == {
        "baseColorFactor": [0.6724, 0.3613, 0.0685, 1],
        "metallicFactor": 1,
        "roughnessFactor": 0.22,
    }
    assert "alphaMode" not in brass
    assert of("b") is brass  # one for both
    assert of("c")["name"] == "brass"
    assert of("c")["pbrMetallicRoughness"]["baseColorFactor"] == [1, 1, 1, 1]
    assert of("d")["alphaMode"] == "BLEND"
    assert of("d")["pbrMetallicRoughness"]["baseColorFactor"][3] == 0.25
    assert of("e")["name"] == "E"
    assert "extras" not in of("e")
    assert len(glb.json["materials"]) == 4
    assert glb.parts["a"]["extras"] == {"part": "a", "material": "brass"}
    assert glb.parts["e"]["extras"] == {"part": "e"}
