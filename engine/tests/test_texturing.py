"""The textures of materials, in pictures and in a `.glb`, and those of your own."""

import json
import runpy
from pathlib import Path

import numpy as np
import pytest
from build123d import Solid
from test_gltf import Glb, plates
from test_picture import pixels

import everydaycad as ecad
from everydaycad import format
from everydaycad.changes import compare
from everydaycad.format_types import BuiltInMaterial, PartPlace, Texture
from everydaycad.materials import KNOWN, NUMBERS
from everydaycad.meshes import Mesh
from everydaycad.picture import Camera, draw
from everydaycad.placing import Placing
from everydaycad.texturing import texture

DRAWN = runpy.run_path(str(Path(__file__).parents[2] / "tools" / "textures.py"))
NAMES: list[Texture] = list(Texture.__value__.__args__)


def test_every_material_but_plain_has_a_texture():
    assert {name: it.look.texture for name, it in KNOWN.items() if name != "plain"} == {
        name: name for name in BuiltInMaterial.__value__.__args__ if name != "plain"
    }
    assert KNOWN["plain"].look.texture is None
    assert list(NUMBERS["textures"]) == NAMES


@pytest.mark.parametrize("name", NAMES)
def test_a_texture_is_what_its_tool_draws(name: Texture):
    made = DRAWN["draw"](name) / 255
    kept = texture(name).levels[0]
    light = np.where(made <= 0.04045, made / 12.92, ((made + 0.055) / 1.055) ** 2.4)
    # Another computer may round a few pixels to the next shade.
    assert np.mean(abs(light - kept) > 1e-9) < 0.001


@pytest.mark.parametrize("name", NAMES)
def test_a_texture_leaves_most_of_the_color_and_has_no_seam(name: Texture):
    image = texture(name).levels[0]
    assert image.mean() > 0.75
    steps = [abs(np.diff(it, axis=0)).mean(axis=1) for it in (image, image.T)]
    border = [abs(it[0] - it[-1]).mean() for it in (image, image.T)]
    assert border[0] <= steps[0].max()
    assert border[1] <= steps[1].max()
    # It looks the same both ways.
    assert steps[0].mean() == pytest.approx(steps[1].mean(), rel=0.15)


def seen(size: tuple[float, float, float], across: float, at: float = 0) -> np.ndarray:
    """The middle of a wooden block from above, this many mm across."""
    block = Solid.make_box(*size)
    spot = (15.0 + at, 10.0, size[2])
    looks = [KNOWN["wood"].look]
    return pixels(
        draw(
            [block],
            "top",
            (120, 90),
            close_up=spot,
            across=across,
            looks=looks,
            light="studio",
        )
    ).astype(int)


def test_a_picture_shows_the_texture_at_its_real_size():
    here = seen((60, 40, 20), 20)
    assert here.std(axis=(0, 1)).max() > 3
    # It stays where it is when the part gets longer.
    assert abs(here - seen((400, 40, 20), 20)).max() <= 1
    # A whole texture further, it is the same again, and halfway it isn't.
    wide = texture("wood").size
    assert abs(here - seen((400, 40, 20), 20, wide)).max() <= 1
    assert abs(here - seen((400, 40, 20), 20, wide / 2)).max() > 10


def test_it_is_not_bent_in_a_picture_with_perspective():
    """The top of a plank is two large triangles. With many small ones on it, wherever
    they are in the picture, the texture is in the same places."""
    count = 40
    x, y = np.meshgrid(np.linspace(0, 400, count + 1), np.linspace(0, 80, count + 1))
    points = np.column_stack((x.ravel(), y.ravel(), np.full(x.size, 20.0)))
    corner = (np.arange(count)[:, None] * (count + 1) + np.arange(count)).ravel()
    along, up = corner + 1, corner + count + 1
    triangles = np.vstack(
        (
            np.column_stack((corner, along, up + 1)),
            np.column_stack((corner, up + 1, up)),
        )
    )
    camera = Camera((-30, 40, 60), (120, 40, 20))
    looks = [KNOWN["wood"].look]
    plank, fine = (
        pixels(draw([it], size=(240, 180), looks=looks, light="studio", camera=camera))
        for it in (Solid.make_box(400, 80, 20), Mesh(points, triangles))
    )
    # Where both show the top, away from its edges.
    middle = plank[80:160, 90:150].astype(int)
    assert middle.std(axis=(0, 1)).max() > 3
    assert abs(middle - fine[80:160, 90:150]).max() <= 3


def test_only_a_light_shows_it():
    block, look = Solid.make_box(40, 30, 20), KNOWN["wood"].look
    image = pixels(draw([block], "top", (120, 90), looks=[look]))
    assert (image[30:60, 40:80] == image[45, 60]).all()


def test_it_moves_along_with_the_part():
    block, look = Solid.make_box(60, 40, 20), KNOWN["wood"].look
    placing = Placing.of(PartPlace(moved=(500, 7, 0)))
    size = (160, 120)
    one = draw([block], "top", size, looks=[look], light="studio")
    from everydaycad.measure import in_place

    moved = in_place(block, placing)
    other = draw([moved], "top", size, looks=[look], light="studio", placings=[placing])
    assert abs(pixels(one).astype(int) - pixels(other)).max() <= 1


def places(glb: Glb, part: str) -> np.ndarray:
    """The UV map of a part, in mm."""
    [piece] = glb.json["meshes"][glb.parts[part]["mesh"]]["primitives"]
    found = glb._list(piece["attributes"]["TEXCOORD_0"], np.float32, 2)
    # Blender turns v into 1 - v, and has 0 at the part's origin then.
    return (found - (0, 1)) * 1000


def test_gltf_has_a_uv_map_at_real_size_for_every_part(tmp_path: Path):
    model, [a, b, _] = plates("A", "B", "C")
    b.material = "steel"
    glb = Glb(model.export(tmp_path / "plates.glb"))
    for part in glb.parts:
        points = glb.mesh(part)[0] * 1000
        flat = places(glb, part)
        assert len(flat) == len(points)
        assert glb.mesh(part)[1].shape == points.shape
        top = points[:, 1] > 1.9
        up = glb.mesh(part)[1][:, 1] > 0.9
        # Seen from above, it goes right along x and down along z, which is -y.
        assert flat[top & up] == pytest.approx(points[top & up][:, [0, 2]], abs=1e-3)
    assert a.material == "plain"


def test_gltf_has_the_texture_of_each_material_once(tmp_path: Path):
    model, [a, b, c, _] = plates("A", "B", "C", "D")
    a.material = "wood"
    b.material = model.add_material("Dark wood", like="wood", color="#5a3a20")
    c.material = "steel"
    glb = Glb(model.export(tmp_path / "plates.glb"))
    found = {it["name"]: it for it in glb.json["materials"]}
    assert "baseColorTexture" not in found["plain"]["pbrMetallicRoughness"]
    used = {
        name: it["pbrMetallicRoughness"]["baseColorTexture"]
        for name, it in found.items()
        if name != "plain"
    }
    assert used["wood"] == used["Dark wood"] != used["steel"]
    fitting = used["wood"]["extensions"]["KHR_texture_transform"]
    [scale, _] = fitting["scale"]
    assert fitting["offset"] == [0, -scale]
    assert scale == pytest.approx(1000 / texture("wood").size)
    assert glb.json["extensionsUsed"] == ["KHR_texture_transform"]
    images = [
        glb.data[view["byteOffset"] :][: view["byteLength"]]
        for it in glb.json["images"]
        for view in [glb.json["bufferViews"][it["bufferView"]]]
    ]
    assert images == [texture("wood").png, texture("steel").png]
    assert all(it.get("byteOffset", 0) % 4 == 0 for it in glb.json["bufferViews"])


def test_without_a_texture_there_are_no_images_in_gltf(tmp_path: Path):
    model, _ = plates("A")
    glb = Glb(model.export(tmp_path / "plates.glb"))
    assert not {"images", "textures", "samplers", "extensionsUsed"} & glb.json.keys()


def test_a_material_of_your_own_keeps_the_texture_it_came_with(tmp_path: Path):
    model, [part] = plates("A")
    red = model.add_material("Red wood", like="wood", color="#a03020")
    assert red.texture == "wood"
    assert model.add_material("Blue", color="#2030a0").texture is None
    assert model.add_material("Cast", like="steel", texture="cast iron").texture == (
        "cast iron"
    )
    part.material = red
    again = ecad.open(model.save(tmp_path / "a.ecad.json"))
    assert again.materials["Red wood"].texture == "wood"
    assert again.materials["Red wood"].copy().texture == "wood"

    before = model.file.model_copy(deep=True)
    red.texture = None
    assert red.texture is None
    assert [str(it) for it in compare(before, model.file)] == [
        'Realistic look of material "Red wood" changed: texture from wood to none.'
    ]
    assert '"texture"' not in json.dumps(
        json.loads(format.to_text(model.file))["materials"][0]
    )
    with pytest.raises(ValueError, match="texture"):
        red.texture = "marble"  # pyrefly: ignore[bad-argument-type]


def test_a_color_in_an_older_file_keeps_the_texture_of_its_material():
    old = {
        "documents": [
            {"parts": [{"id": "a", "color": "#0000ff", "material": "wood"}]},
        ]
    }
    from everydaycad.materials import without_colors

    [made] = without_colors(old)["materials"]
    assert made["realistic"]["texture"] == "wood"
