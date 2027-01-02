"""Materials, colors and lights: in Python, in pictures and in a `.glb`."""

import json
from dataclasses import replace
from multiprocessing import Pipe
from pathlib import Path
from typing import Any, get_args

import numpy as np
import pytest
from build123d import Solid
from test_gltf import Glb, plates
from test_picture import pixels, rgb

from everydaycad import format, reach
from everydaycad.format_types import BuiltInMaterial
from everydaycad.light_box import LightBox
from everydaycad.looks import Lamps, is_dark, to_screen
from everydaycad.materials import BUILT_IN, KNOWN, NUMBERS, Look
from everydaycad.picture import (
    BACKGROUND,
    EDGE,
    EDGE_ON_DARK,
    HALF_HIGH,
    Camera,
    draw,
)
from everydaycad.worker import Build, _Desk

SIZE = (160, 120)
BOX = Solid.make_box(40, 30, 20)


def look(material: str = "plain", color: str | None = None) -> Look:
    look = KNOWN[material].look
    return replace(look, color=color, shaded=color) if color else look


def top(**fields: Any) -> list[int]:
    """The color in the middle of a box, seen from above."""
    image = pixels(draw([BOX], "top", SIZE, looks=[look(**fields)]))
    return image[60, 80].tolist()


def test_every_material_has_its_numbers():
    schema = Path(__file__).parents[2] / "schema" / "ecad.schema.json"
    listed = json.loads(schema.read_text("utf-8"))["$defs"]["BuiltInMaterial"]["enum"]
    assert list(BUILT_IN) == listed == list(get_args(BuiltInMaterial.__value__))


def test_a_new_look_builds_nothing_again(monkeypatch: pytest.MonkeyPatch):
    built: list[str] = []
    extrude = reach.extrude

    def counted(*args: Any, **kwargs: Any) -> Any:
        built.append("extrude")
        return extrude(*args, **kwargs)

    monkeypatch.setattr(reach, "extrude", counted)

    # In Python.
    model, [part] = plates("A")
    solid = part.solid
    count = len(built)
    assert count > 0
    part.material = model.add_material("Red", color="#c0392b")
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
    model.materials["red"].color = "#112233"
    part.material = "steel"
    assert key() == before
    assert len(built) == count


def test_a_shaded_picture_shows_the_shaded_color_whatever_else_there_is():
    red = top(color="#c0392b")
    assert red[0] > 2 * red[1]
    assert red == top(color="#c0392b", material="steel")
    both = replace(look("steel"), color="#2b39c0", shaded="#c0392b")
    assert pixels(draw([BOX], "top", SIZE, looks=[both]))[60, 80].tolist() == red
    # Glass would hide what it is, so only a light makes it see-through.
    assert top(material="acrylic") == top(color=look(material="acrylic").shaded)


def test_black_under_lacquer_mirrors_nothing_itself():
    """Or it would be gray, and not as in the app."""
    black = replace(look("glossy paint"), color="#000000", shaded="#000000")
    images = [
        pixels(draw([BOX], "corner", SIZE, looks=[it], realistic=True))
        for it in (black, replace(black, roughness=0.1), replace(black, roughness=1))
    ]
    assert (images[0] == images[1]).all()
    assert (images[0] == images[2]).all()


def test_with_perspective_each_place_is_seen_from_its_own_way():
    """Or a part would look wrong at the edge of a picture."""
    black = replace(look("glossy paint"), color="#050505", shaded="#050505")
    spot, at = np.array((0.0, 0, 10)), np.array((-80.0, -60, 70))
    block = Solid.make_box(20, 40, 20).translate((0, -20, 0))
    to_eye = (at - spot) / np.linalg.norm(at - spot)

    for aside in (0, 25, -25):
        # The middle of its left side, with a look that goes beside it by this much.
        aim = spot + np.array((0, aside, 0))
        camera = Camera(tuple(at), tuple(aim))
        back = (at - aim) / np.linalg.norm(at - aim)
        right = np.cross((0, 0, 1), back)
        right /= np.linalg.norm(right)
        way = spot - at
        scale = SIZE[1] / 2 / HALF_HIGH / -(way @ back)
        x = SIZE[0] / 2 + way @ right * scale
        y = SIZE[1] / 2 - way @ np.cross(back, right) * scale
        png = draw([block], size=SIZE, looks=[black], realistic=True, camera=camera)
        seen = pixels(png)[int(y), int(x)]
        # The light box goes with the camera, so that is another one each time.
        left = np.array([(-1.0, 0, 0)])
        [wanted] = Lamps(back, right).on(left, black, to_eye[None])
        assert np.allclose(seen, wanted * 255, atol=2)


def test_dark_parts_get_light_edges():
    dark, light = look(material="plastic"), look(material="felt")
    assert is_dark(dark.color)
    assert not is_dark(light.color)

    def has(color: str, image: np.ndarray) -> bool:
        return bool((abs(image - rgb(color)).sum(axis=2) < 12).any())

    size = (640, 480)
    seen = [pixels(draw([BOX], "corner", size, looks=[it])) for it in (dark, light)]
    assert has(EDGE_ON_DARK, seen[0])
    assert not has(EDGE_ON_DARK, seen[1])
    assert has(EDGE, seen[1])


def test_materials_can_be_told_apart_in_a_realistic_picture():

    def front(material: str) -> tuple[int, ...]:
        png = draw([BOX], "corner", SIZE, looks=[look(material)], realistic=True)
        return tuple(pixels(png)[70, 60].tolist())

    seen = {material: front(material) for material in BUILT_IN}
    assert len(set(seen.values())) == len(BUILT_IN)
    assert sum(seen["plastic"]) < sum(seen["cast iron"]) < sum(seen["aluminum"])
    red, _, blue = seen["brass"]
    assert red > blue + 40


def test_a_realistic_picture_leaves_the_background():
    images = [
        pixels(draw([BOX], "corner", SIZE, looks=[look("brass")], realistic=realistic))
        for realistic in (False, True)
    ]
    assert all(image[0, 0].tolist() == rgb(BACKGROUND) for image in images)
    assert (images[0] != images[1]).any()


def test_the_light_box_is_the_one_in_the_app():
    """The same numbers are in `lightBox.test.ts`."""
    back = np.array((0.7001, 0.3825, 0.6029))
    back /= np.linalg.norm(back)
    right = np.array((-back[1], back[0], 0)) / np.hypot(back[0], back[1])
    ways = np.array(
        [(0, 0, 1), (1, 0, 0), (0, 1, 0), (-1, 0, 0), (0, -1, 0), (0, 0, -1)]
    )
    seen = LightBox(back, right).seen(ways.astype(float))
    there = (0.9119, 0, 0.5871, 0.5885, 0.9615, 0.8795)
    assert np.allclose(seen, there, atol=1e-3)
    light = np.array([0.02, 0.18, 0.5, 1])
    assert np.allclose(to_screen(light), (0.2413, 0.6339, 0.8073, 0.8928), atol=1e-3)


@pytest.mark.parametrize("turn", [90, 180])
def test_the_lamps_stay_where_they_are_when_the_camera_turns(turn: int):
    back, right = np.array((0.0, -1, 0)), np.array((1.0, 0, 0))
    angle = np.radians(turn)
    turned = right * np.cos(angle) + np.cross(back, right) * np.sin(angle)
    numbers = NUMBERS["box"]["lamps"]
    for lamp in numbers:
        side = np.radians(lamp["aside"])
        way = np.array([(np.sin(side), -np.cos(side), lamp["up"] / lamp["away"])])
        for each in (right, turned):
            assert LightBox(back, each).seen(way)[0] in [it["glow"] for it in numbers]


def test_what_was_lit_before_does_not_change_a_color():
    ways = np.random.default_rng(1).normal(size=(60, 3))
    ways /= np.linalg.norm(ways, axis=1, keepdims=True)
    toward, right = np.array((0.0, 0, 1)), np.array((1.0, 0, 0))
    lamps, brass = Lamps(toward, right), look(material="brass")
    lamps.on(ways[:40], look(material="oak"))
    lamps.on(ways[:40], brass)
    seen = lamps.on(ways, brass)
    alone = [Lamps(toward, right).on(way[None], brass)[0] for way in ways[::10]]
    assert np.allclose(seen[::10], alone)


def test_what_is_behind_clear_plastic_shows_through():
    behind = Solid.make_box(40, 30, 5).translate((0, 0, -10))

    def middle(color: str) -> np.ndarray:
        looks = [look(material="acrylic"), look(color=color)]
        image = pixels(draw([BOX, behind], "top", SIZE, looks=looks, realistic=True))
        return image[60, 80]

    red, blue = middle("#c0392b"), middle("#2b39c0")
    assert red[0] > blue[0] + 40
    assert blue[2] > red[2] + 40


def test_materials_in_a_glb(tmp_path: Path):
    model, [a, b, c, d, _] = plates("A", "B", "C", "D", "E")
    a.material = b.material = "brass"
    c.material = model.add_material(
        "White brass", base="brass", color="#ffffff", shaded_color="#eeeeee"
    )
    d.material = "acrylic"
    glb = Glb(model.export(tmp_path / "a.glb"))

    def of(part: str) -> dict[str, Any]:
        [piece] = glb.json["meshes"][glb.parts[part]["mesh"]]["primitives"]
        return glb.json["materials"][piece["material"]]

    brass = of("a")
    assert brass["name"] == "brass"
    assert brass["extras"] == {"material": "brass"}
    # glTF wants colors by amount of light: 171, 137 and 63 of 255 on a screen.
    assert brass["pbrMetallicRoughness"] == {
        "baseColorFactor": [0.4072, 0.2502, 0.0497, 1],
        "metallicFactor": 0.99,
        "roughnessFactor": 0.05,
    }
    assert "alphaMode" not in brass
    assert of("b") is brass  # one for both
    assert of("c")["name"] == "White brass"
    assert glb.parts["c"]["extras"]["material"] == "White brass"
    assert of("c")["pbrMetallicRoughness"]["baseColorFactor"] == [1, 1, 1, 1]
    assert of("d")["alphaMode"] == "BLEND"
    assert of("d")["pbrMetallicRoughness"]["baseColorFactor"][3] == 0.25
    # Nobody chose what this one is made of, so the file doesn't say anything.
    assert of("e")["name"] == "plain"
    assert "extras" not in of("e")
    assert "material" not in glb.parts["e"]["extras"]
    assert "extras" not in of("e")
    assert len(glb.json["materials"]) == 4
    assert glb.parts["a"]["extras"] == {"part": "a", "material": "brass"}
    assert glb.parts["e"]["extras"] == {"part": "e"}


@pytest.mark.parametrize("metal", ["brass", "copper", "gold"])
def test_a_machined_metal_is_the_same_metal_but_duller(metal: str):
    polished, machined = (KNOWN[name].look for name in (metal, f"machined {metal}"))
    assert machined == replace(polished, roughness=machined.roughness)
    assert polished.roughness < 0.1 < machined.roughness < 0.4
