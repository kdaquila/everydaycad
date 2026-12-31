"""An exported `.glb` is read back: names, sizes, pivots, hinges and faces."""

import json
import struct
from pathlib import Path
from typing import Any

import numpy as np
import pytest

import everydaycad as ecad
from everydaycad.api import Part
from everydaycad.format_types import Revolute, Size
from everydaycad.meshing import Fineness

EXAMPLE = Path(__file__).parents[2] / "examples" / "two-plates.ecad.json"
UP = (0, 0, 1)
EXAMPLES = Path(__file__).parents[2] / "examples"

type Json = dict[str, Any]


class Glb:
    """A `.glb` file, read without any of our own code."""

    def __init__(self, path: Path) -> None:
        raw = path.read_bytes()
        magic, version, size, length, kind = struct.unpack_from("<4sIII4s", raw)
        assert (magic, version, size, kind) == (b"glTF", 2, len(raw), b"JSON")
        self.json: Json = json.loads(raw[20 : 20 + length])
        [size, kind] = struct.unpack_from("<I4s", raw, 20 + length)
        self.data = raw[28 + length :]
        assert (size, kind) == (len(self.data), b"BIN\0")
        self.nodes: list[Json] = self.json["nodes"]
        self.parts: dict[str, Json] = {n["extras"]["part"]: n for n in self.nodes}

    def children(self, part: str) -> list[str]:
        places = self.parts[part].get("children", [])
        return [self.nodes[place]["extras"]["part"] for place in places]

    @property
    def roots(self) -> list[str]:
        [scene] = self.json["scenes"]
        return [self.nodes[place]["extras"]["part"] for place in scene["nodes"]]

    def mesh(self, part: str) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """The part's points, normals and triangles, in the part's own space."""
        [piece] = self.json["meshes"][self.parts[part]["mesh"]]["primitives"]
        points = self._list(piece["attributes"]["POSITION"], np.float32, 3)
        normals = self._list(piece["attributes"]["NORMAL"], np.float32, 3)
        return (
            points,
            normals,
            self._list(piece["indices"], np.uint32, 1).reshape(-1, 3),
        )

    def _list(self, index: int, kind: type, width: int) -> np.ndarray:
        accessor = self.json["accessors"][index]
        view = self.json["bufferViews"][accessor["bufferView"]]
        count = accessor["count"] * width
        assert view["byteLength"] == count * 4
        return np.frombuffer(self.data, kind, count, view["byteOffset"]).reshape(
            -1, width
        )

    def faces(self, part: str) -> list[Json]:
        return self.json["meshes"][self.parts[part]["mesh"]]["extras"]["faces"]

    def box(self, part: str) -> tuple[list[float], list[float]]:
        """Its lowest and highest corner in mm, measured from its own origin."""
        points = self.mesh(part)[0] * 1000
        return points.min(axis=0).round(3).tolist(), points.max(axis=0).round(
            3
        ).tolist()


def plates(*names: str) -> tuple[ecad.Model, list[Part]]:
    """A row of small square plates, 20 mm apart."""
    model = ecad.new("Plates")
    parts: list[Part] = []
    for i, name in enumerate(names):
        part = model.add_part(name)
        sketch = part.add_sketch(f"{name} outline")
        sketch.rectangle(10, 10, at=(20 * i, 0))
        part.extrude(sketch, 2)
        parts.append(part)
    return model, parts


def hinge(
    model: ecad.Model, fixed: Part, moving: Part, at: tuple[Size, Size, Size]
) -> None:
    model.add_revolute("Pin", fixed, moving, at=at, direction=UP)


def test_the_example(tmp_path: Path):
    model = ecad.open(EXAMPLE)
    glb = Glb(model.export(tmp_path / "plates.glb"))

    assert [node["name"] for node in glb.nodes] == ["Base", "Arm"]
    assert glb.roots == ["base"]
    assert glb.children("base") == ["arm"]

    # CAD x, y, z is glTF x, z, -y. The hinge is at 50, 20, 4.
    assert glb.parts["base"]["translation"] == [0, 0, 0]
    assert glb.box("base") == ([0, 0, -40], [60, 4, 0])
    assert glb.parts["arm"]["translation"] == [0.05, 0.004, -0.02]
    assert glb.box("arm") == ([-10, 0, -50], [10, 4, 20])

    assert "hinge" not in glb.parts["base"]["extras"]
    assert glb.parts["arm"]["extras"]["hinge"] == {
        "id": "pin",
        "name": "Pin",
        "fixed": "base",
        "moving": "arm",
        "axis": [0, 1, 0],
        "min": -90,
        "max": 90,
    }


def test_the_hinge_follows_its_formulas(tmp_path: Path):
    model = ecad.open(EXAMPLE)
    model.set_variable("length", 90)
    model.set_variable("reach", 30)
    model.documents["two-plates"].joints["pin"].limits = (-90, "reach * 2")

    glb = Glb(model.export(tmp_path / "plates.glb"))
    assert glb.parts["arm"]["translation"] == [0.08, 0.004, -0.02]
    assert glb.box("arm") == ([-10, 0, -50], [10, 4, 20])
    assert glb.parts["arm"]["extras"]["hinge"]["max"] == 60


def test_faces_keep_their_names_and_triangles(tmp_path: Path):
    model = ecad.open(EXAMPLE)
    glb = Glb(model.export(tmp_path / "plates.glb"))
    for id, part in model.parts.items():
        points, normals, triangles = glb.mesh(id)
        a, b, c = (points[triangles[:, i]] for i in range(3))
        flat = np.cross(b - a, c - a)
        assert np.allclose(np.linalg.norm(normals, axis=1), 1, atol=1e-6)
        assert (np.einsum("ij,ij->i", flat, normals[triangles[:, 0]]) > 0).all()

        faces = glb.faces(id)
        assert [face["names"] for face in faces] == [f.names for f in part.faces]
        start = 0
        for face, measured in zip(faces, part.faces, strict=True):
            assert face["start"] == start
            start += face["count"]
            area = np.linalg.norm(flat[face["start"] : start], axis=1).sum() / 2 * 1e6
            assert area == pytest.approx(measured.area, rel=2e-3)
            if measured.kind == "plane":
                x, y, z = measured.normal
                assert np.allclose(normals[triangles[face["start"]]], (x, z, -y))
        assert start == len(triangles)


def test_a_round_face_is_smooth(tmp_path: Path):
    glb = Glb(ecad.open(EXAMPLE).export(tmp_path / "plates.glb"))
    points, normals, triangles = glb.mesh("arm")  # its origin is in the hole's middle
    [wall] = [f for f in glb.faces("arm") if f["names"] == ["arm-hole/o1"]]
    corners = triangles[wall["start"] : wall["start"] + wall["count"]].ravel()
    inward = -points[corners][:, [0, 2]] / 0.003
    assert np.allclose(normals[corners][:, [0, 2]], inward, atol=1e-5)


def test_the_fineness_is_that_of_stl(tmp_path: Path):
    """A round plate, large enough for the mm to count and not only the degrees."""
    model = ecad.new("Disc")
    assert model.exported_triangles is None
    part = model.add_part("Disc")
    sketch = part.add_sketch("Outline")
    sketch.circle(400)
    part.extrude(sketch, 5)

    def count(ending: str, fineness: Fineness | float | None = None) -> int:
        path = model.export(tmp_path / f"disc.{ending}", fineness=fineness)
        made = model.exported_triangles
        if ending == "glb":
            glb = Glb(path)
            assert made == len(glb.mesh(part.id)[2])
        assert made
        return made

    asked: list[Fineness | float] = ["coarse", "normal", "fine", 0.002]
    counts = [count("glb", each) for each in asked]
    assert counts == sorted(set(counts))
    assert counts == [count("stl", each) for each in asked]
    assert count("glb") == count("glb", "fine")
    assert count("stl") == count("stl", "normal")
    model.export(tmp_path / "disc.step")
    assert model.exported_triangles is None


def test_the_same_model_gives_the_same_file(tmp_path: Path):
    model = ecad.open(EXAMPLE)
    model.picture(tmp_path / "coarse.png")  # leaves a rougher mesh on the solids
    after = model.export(tmp_path / "after.glb").read_bytes()
    assert ecad.open(EXAMPLE).export(tmp_path / "a.glb").read_bytes() == after
    assert model.export(tmp_path / "after.glb").read_bytes() == after


def test_joints_in_a_row(tmp_path: Path):
    model, [a, b, c, loose] = plates("A", "B", "C", "Loose")
    hinge(model, b, c, (40, 5, 2))  # listed before the one that holds it
    hinge(model, a, b, (20, 0, 0))
    glb = Glb(model.export(tmp_path / "row.glb"))
    assert glb.roots == ["a", "loose"]
    assert glb.children("a") == ["b"]
    assert glb.children("b") == ["c"]
    assert glb.parts["b"]["translation"] == [0.02, 0, 0]
    assert glb.parts["c"]["translation"] == [0.02, 0.002, -0.005]  # from b's hinge
    assert glb.box("c") == ([0, -2, -5], [10, 0, 5])
    assert glb.parts[loose.id]["translation"] == [0, 0, 0]
    assert glb.box("loose") == ([60, 0, -10], [70, 2, 0])


def test_a_hinge_without_limits_that_leans(tmp_path: Path):
    model, [a, b] = plates("A", "B")
    model.add_revolute("Pin", a, b, at=(0, 0, 0), direction=(0, -3, 4))
    found = Glb(model.export(tmp_path / "lean.glb")).parts["b"]["extras"]["hinge"]
    assert found["axis"] == pytest.approx([0, 0.8, 0.6])
    assert "min" not in found
    assert "max" not in found


def test_odd_and_repeated_names(tmp_path: Path):
    names = ["Lid 1.5/left: 100%", "Lid 1.5/left: 100%", 'Größe «ä» 蓋\n"x"', "%"]
    model, _ = plates(*names)
    glb = Glb(model.export(tmp_path / "odd.glb"))
    assert [node["name"] for node in glb.nodes] == names
    assert list(glb.parts) == list(model.parts)
    assert len(glb.parts) == 4


def test_a_part_that_is_still_empty_is_left_out(tmp_path: Path):
    model, [a] = plates("A")
    empty = model.add_part("Empty")
    assert list(Glb(model.export(tmp_path / "a.glb")).parts) == ["a"]

    hinge(model, a, empty, (0, 0, 0))
    with pytest.raises(ecad.BuildError, match='Nothing makes part "empty" yet'):
        model.export(tmp_path / "b.glb")
    assert not (tmp_path / "b.glb").exists()


def test_the_hinges_of_a_loop_do_not_swing_by_themselves(tmp_path: Path):
    model, [a, b, c, d] = plates("A", "B", "C", "D")
    hinge(model, a, b, (0, 0, 0))
    hinge(model, b, c, (20, 0, 0))
    hinge(model, c, a, (40, 0, 0))
    hinge(model, c, d, (60, 0, 0))
    glb = Glb(model.export(tmp_path / "loop.glb"))
    assert [id for id, it in glb.parts.items() if "hinge" in it["extras"]] == ["d"]
    assert glb.roots == ["a"]
    assert glb.children("a") == ["b", "c"]
    assert glb.children("c") == ["d"]
    assert glb.box("b") == ([20, 0, -10], [30, 2, 0])


def in_scene(glb: Glb, part: str) -> np.ndarray:
    """Where a part's node is, by the rules of glTF alone."""
    found = np.eye(4)
    at: str | None = part
    while at is not None:
        node = glb.parts[at]
        x, y, z, w = node.get("rotation", (0, 0, 0, 1))
        own = np.eye(4)
        own[:3, :3] = [
            [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
            [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
            [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
        ]
        own[:3, 3] = node["translation"]
        found = own @ found
        at = next((id for id in glb.parts if at in glb.children(id)), None)
    return found


def loops(glb: Glb) -> dict[str, list[Json]]:
    every = {id: node["extras"].get("loops") for id, node in glb.parts.items()}
    return {id: found for id, found in every.items() if found}


def test_a_loop_can_be_put_together_elsewhere(tmp_path: Path):
    """Each part turns about its own origin, and the joint left over is named."""
    model = ecad.open(EXAMPLES / "four-bar.ecad.json")
    main = model.joints["main-pin"]
    main.drive(angle=50)
    glb = Glb(model.export(tmp_path / "bar.glb"))
    assert "animations" not in glb.json
    [(on, [loop])] = loops(glb).items()
    joint = model.joints[loop["id"]]
    other = loop["other"]
    assert (loop["name"], loop["kind"]) == (joint.name, "revolute")
    assert {on, other} == set(joint.data.parts)

    def spots(glb: Glb) -> list[np.ndarray]:
        return [
            in_scene(glb, id) @ [*loop[key], 1]
            for id, key in ((on, "at"), (other, "other_at"))
        ]

    assert np.allclose(*spots(glb), atol=1e-7)
    axis = in_scene(glb, on)[:3, :3] @ loop["axis"]
    assert np.allclose(np.abs(axis), (0, 1, 0), atol=1e-6)

    # In another pose only the turns are different, and the loop still closes there.
    main.drive(angle=110)
    after = Glb(model.export(tmp_path / "after.glb"))
    for id, node in glb.parts.items():
        assert after.parts[id]["translation"] == pytest.approx(node["translation"])
    assert after.parts["crank"]["rotation"] != glb.parts["crank"]["rotation"]
    assert np.allclose(*spots(after), atol=1e-7)


def test_a_loop_with_a_slide_in_it(tmp_path: Path):
    model, [base, crank, rod, piston] = plates("A", "B", "C", "D")
    model.add_slider("S", base, piston, model.add_ucs("Along", z="X"))
    model.add_revolute("P", base, crank, at=(20, 0, 0), direction=UP)
    model.add_revolute("Q", crank, rod, at=(30, 10, 0), direction=UP, limits=(-60, 45))
    model.add_revolute("R", rod, piston, at=(60, 0, 0), direction=UP)
    glb = Glb(model.export(tmp_path / "a.glb"))
    # A slide doesn't turn, so its part keeps the document's origin.
    assert glb.parts["d"]["translation"] == [0, 0, 0]
    [(on, [loop])] = loops(glb).items()
    assert (on, loop["name"], loop["other"]) == ("c", "Q", "b")
    assert (loop["min"], loop["max"]) == (-60, 45)
    # Both seen from the hinge that each part hangs by.
    assert loop["at"] == pytest.approx([-0.03, 0, -0.01])
    assert loop["other_at"] == pytest.approx([0.01, 0, -0.01])


def test_a_hinge_whose_first_part_turns(tmp_path: Path):
    """The part that is held is the first one here, so the angles go the other way."""
    model, [a, b, c] = plates("A", "B", "C")
    model.add_revolute("P", a, c, at=(0, 0, 0), direction=UP)
    model.add_revolute("Q", b, c, at=(5, 0, 0), direction=UP, limits=(-10, 80))
    model.joints["Q"].drive(angle=30)
    glb = Glb(model.export(tmp_path / "two.glb"))
    assert glb.roots == ["a"]
    assert glb.children("c") == ["b"]
    found = glb.parts["b"]["extras"]["hinge"]
    assert (found["fixed"], found["moving"]) == ("c", "b")
    assert found["axis"] == [0, -1, 0]
    assert (found["min"], found["max"]) == (-40, 50)


def test_what_is_fixed_to_a_swinging_part_swings_along(tmp_path: Path):
    model, [a, b, c] = plates("A", "B", "C")
    hinge(model, a, b, (0, 0, 0))
    model.add_rigid("Glue", b, c, model.add_point("Here", at=(30, 0, 0)))
    glb = Glb(model.export(tmp_path / "glue.glb"))
    assert glb.children("a") == ["b"]
    assert glb.children("b") == ["c"]
    assert "hinge" not in glb.parts["c"]["extras"]


def test_limits_past_half_a_turn(tmp_path: Path):
    model, [a, b] = plates("A", "B")
    model.add_revolute("P", a, b, at=(0, 0, 0), direction=UP, limits=(0, 270))
    model.joints["P"].drive(angle=200)
    found = Glb(model.export(tmp_path / "far.glb")).parts["b"]["extras"]["hinge"]
    assert (found["min"], found["max"]) == pytest.approx((-200, 70))


def test_some_parts_keep_the_joints_between_them(tmp_path: Path):
    model, [a, b, c] = plates("A", "B", "C")
    b.material = "brass"
    hinge(model, a, b, (0, 0, 0))
    hinge(model, b, c, (20, 0, 0))
    everything = Glb(model.export(tmp_path / "all.glb"))
    some = Glb(model.export(tmp_path / "some.glb", [b, c]))
    assert list(some.parts) == some.roots + some.children("b") == ["b", "c"]
    assert "hinge" not in some.parts["b"]["extras"]
    assert some.parts["c"]["extras"]["hinge"]["fixed"] == "b"

    # Each part keeps its material, and stays where it is.
    def color(glb: Glb, part: str) -> object:
        mesh = glb.json["meshes"][glb.parts[part]["mesh"]]
        material = glb.json["materials"][mesh["primitives"][0]["material"]]
        return material["pbrMetallicRoughness"]["baseColorFactor"]

    assert color(some, "b") == color(everything, "b") != color(everything, "a")
    alone = Glb(model.export(tmp_path / "c.glb", [c]))
    assert alone.box("c") == ([40, 0, -10], [50, 2, 0])


def test_coat_and_sheen_are_extensions_that_programs_can_leave_out(tmp_path: Path):
    model, [a, b, _] = plates("A", "B", "C")
    a.material = model.add_material("Cherry", finish="glossy paint", color="#990011")
    b.material = model.add_material("Curtain", finish="velvet", color="#010101")
    glb = Glb(model.export(tmp_path / "a.glb")).json
    names = [
        "KHR_materials_clearcoat",
        "KHR_materials_sheen",
        "KHR_materials_specular",
    ]
    assert sorted(glb["extensionsUsed"]) == names
    assert "extensionsRequired" not in glb
    paint, velvet, plain = glb["materials"]
    assert paint["extensions"] == {
        names[0]: {"clearcoatFactor": 1, "clearcoatRoughnessFactor": 0.03},
        names[2]: {"specularFactor": 0},
    }
    # Halfway to white is 128 of 255 on a screen, and glTF wants the amount of light.
    glow = pytest.approx([0.2159] * 3, abs=1e-3)
    assert velvet["extensions"] == {
        names[1]: {"sheenColorFactor": glow, "sheenRoughnessFactor": 0.35},
    }
    assert "extensions" not in plain


def test_every_part_has_a_uv_map_at_real_size_and_no_pictures(tmp_path: Path):
    """So that textures fit on it in Blender."""
    model, [_, b, _] = plates("A", "B", "C")
    b.material = "oak"
    glb = Glb(model.export(tmp_path / "plates.glb"))
    for part in glb.parts:
        points = glb.mesh(part)[0] * 1000
        [piece] = glb.json["meshes"][glb.parts[part]["mesh"]]["primitives"]
        flat = glb._list(piece["attributes"]["TEXCOORD_0"], np.float32, 2)
        # Blender turns v into 1 - v, and has 0 at the part's origin then.
        flat = (flat - (0, 1)) * 1000
        assert len(flat) == len(points)
        top = (points[:, 1] > 1.9) & (glb.mesh(part)[1][:, 1] > 0.9)
        # Seen from above, it goes right along x and down along z, which is -y.
        assert flat[top] == pytest.approx(points[top][:, [0, 2]], abs=1e-3)
    assert not {"images", "textures", "samplers", "extensionsUsed"} & glb.json.keys()


def test_a_broken_model_is_not_exported(tmp_path: Path):
    path = tmp_path / "plates.glb"
    with pytest.raises(ValueError, match="nothing to export"):
        ecad.new("Empty").export(path)
    model = ecad.open(EXAMPLE)
    with pytest.raises(ValueError, match=r"end in \.step, \.stl, \.3mf, \.glb, \.svg"):
        model.export(tmp_path / "plates.obj")

    joint = model.file.documents[0].joints[0]
    assert isinstance(joint, Revolute)
    joint.at = ("lenght", 0, 0)
    with pytest.raises(ecad.BuildError, match="lenght"):
        model.export(path)
    model = ecad.open(EXAMPLE)
    model.set_variable("pin", 200)  # the hole is bigger than the part
    with pytest.raises(ecad.BuildError, match="base-hole"):
        model.export(path)
    assert not path.exists()


def test_a_failed_export_keeps_the_old_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    model = ecad.open(EXAMPLE)
    path = model.export(tmp_path / "plates.glb")
    before = path.read_bytes()

    def full(_: int) -> None:
        raise OSError("The disk is full.")

    monkeypatch.setattr("os.fsync", full)
    model.set_variable("length", 90)
    with pytest.raises(OSError, match="full"):
        model.export(path)
    assert path.read_bytes() == before
    assert list(tmp_path.iterdir()) == [path]
