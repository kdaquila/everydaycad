"""STL and OBJ files, made here, are read, looked at, moved, measured and exported. What
doesn't work on them says why, and `works.json` has a line for everything there is."""

import asyncio
import json
import math
import struct
from collections.abc import Callable, Iterable, Mapping
from pathlib import Path
from typing import Any, cast

import numpy as np
import pytest
from test_exporting import machine, read_3mf
from test_picture import pixels
from test_server import NAME, TWO_PLATES, Browser, run, shapes, strange_engine

import everydaycad as ecad
from everydaycad import api, exporting, format, works
from everydaycad.cutaway import Axis
from everydaycad.imports import NotImported, name_for, named_in
from everydaycad.meshes import Mesh, MeshContents, Points, Triangles, read_mesh
from everydaycad.versions import compare

type Make = Callable[..., Path]

CORNERS = [(x, y, z) for x in (0, 40) for y in (0, 20) for z in (0, 10)]
SIDES = [  # of a block of 40 by 20 by 10, counterclockwise from outside
    (0, 1, 3, 2),
    (4, 6, 7, 5),
    (0, 4, 5, 1),
    (2, 3, 7, 6),
    (0, 2, 6, 4),
    (1, 5, 7, 3),
]
BLOCK = [(a, b, c) for p, q, r, s in SIDES for a, b, c in ((p, q, r), (p, r, s))]


def binary(triangles: object, header: bytes = b"from a test") -> bytes:
    corners = np.array(triangles, dtype="<f4").reshape(-1, 3, 3)
    out = np.zeros(
        len(corners), [("normal", "<f4", 3), ("at", "<f4", (3, 3)), ("", "V2")]
    )
    out["at"] = corners
    return header.ljust(80) + struct.pack("<I", len(corners)) + out.tobytes()


def written(triangles: object) -> bytes:
    lines = ["solid block"]
    for each in np.array(triangles, dtype=float).reshape(-1, 3, 3):
        lines += ["  facet normal 0 0 0", "    outer loop"]
        lines += [f"      vertex {x:e} {y:e} {z:e}" for x, y, z in each]
        lines += ["    endloop", "  endfacet"]
    return "\n".join([*lines, "endsolid block", ""]).encode()


def as_obj(corners: object = CORNERS, sides: Iterable[Iterable[int]] = SIDES) -> bytes:
    lines = ["# a block", "o block"]
    lines += [f"v {x} {y} {z}" for x, y, z in np.array(corners).tolist()]
    lines += ["f " + " ".join(str(it + 1) for it in side) for side in sides]
    return "\n".join([*lines, ""]).encode()


def block_corners() -> np.ndarray:
    return np.array(CORNERS, dtype=float)[np.array(BLOCK)]


def ball(rows: int = 40, radius: float = 10) -> tuple[Points, Triangles]:
    """A round one, with 4 * rows * (rows - 1) triangles."""
    around = 2 * rows
    up = np.pi * np.arange(1, rows) / rows
    turn = 2 * np.pi * np.arange(around) / around
    ring = np.sin(up)[:, None]
    places = np.stack(
        (ring * np.cos(turn), ring * np.sin(turn), np.cos(up)[:, None] + 0 * turn), -1
    )
    points = np.concatenate((places.reshape(-1, 3), [(0, 0, 1), (0, 0, -1)])) * radius
    top, bottom = len(points) - 2, len(points) - 1
    found: list[tuple[int, int, int]] = []
    for i in range(around):
        j = (i + 1) % around
        found.append((top, i, j))
        last = (rows - 2) * around
        found.append((bottom, last + j, last + i))
        for row in range(rows - 2):
            a, b = row * around, (row + 1) * around
            found += [(a + i, b + i, b + j), (a + i, b + j, a + j)]
    return points, np.array(found)


@pytest.fixture
def make(tmp_path: Path) -> Make:
    def write(name: str = "block.stl", data: bytes | None = None) -> Path:
        path = tmp_path / "elsewhere" / name
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(binary(block_corners()) if data is None else data)
        return path

    return write


# Reading them


@pytest.mark.parametrize(
    ("name", "data"),
    [
        ("block.stl", binary(block_corners())),
        ("block.stl", binary(block_corners(), b"solid but binary")),
        ("block.stl", binary(block_corners()) + b"more after it"),
        ("block.stl", written(block_corners())),
        ("block.stl", written(block_corners()).replace(b"\n", b"\r\n").upper()),
        ("block.obj", as_obj()),
        ("block.obj", as_obj().replace(b"\n", b"\r\n")),
    ],
)
def test_a_block_is_read_from_every_kind_of_file(name: str, data: bytes):
    found = read_mesh(name, data)

    assert found.mesh.size == (40, 20, 10)
    assert found.mesh.volume == pytest.approx(8000)
    assert found.mesh.area == pytest.approx(2800)
    assert found.mesh.middle == (20, 10, 5)
    assert (len(found.mesh.points), len(found)) == (8, 12)
    assert found.warnings() == []


def test_an_obj_can_be_written_in_other_ways():
    corners = "".join(f"v {x} {y} {z} 1.0\n" for x, y, z in CORNERS)
    data = f"""{corners}vt 0 0\nvn 0 0 1
f 1/1/1 2/1/1 4/1/1 3/1/1 # with more about each corner
f 5//1 7//1 8//1 6//1
f -8 -4 -3 -7
f 3 4 \\
  8 7
g top
usemtl red
f 1 3 7
f 1 7 5
  f 2 6 8 4
l 1 2
"""
    found = read_mesh("block.obj", data.encode())

    assert found.mesh.is_closed
    assert found.mesh.volume == pytest.approx(8000)
    assert found.warnings() == ["Lines, loose points and curves in it were left out."]


def test_a_side_that_bends_in_is_cut_up_inside_itself():
    """An L, as one side with six corners. A fan from its first corner would cover the
    empty bit as well."""
    outline = [(10, 40), (0, 40), (0, 0), (30, 0), (30, 10), (10, 10)]
    low = [(x, y, 0) for x, y in outline]
    high = [(x, y, 5) for x, y in outline]
    around = [(i, (i + 1) % 6, (i + 1) % 6 + 6, i + 6) for i in range(6)]
    for turn in range(6):
        order = [(i + turn) % 6 for i in range(6)]
        sides = [order[::-1], [it + 6 for it in order], *around]
        mesh = read_mesh("l.obj", as_obj([*low, *high], sides)).mesh

        assert mesh.is_closed
        assert mesh.volume == pytest.approx(600 * 5)
        assert mesh.area == pytest.approx(2 * 600 + 5 * 140)


def test_one_that_is_inside_out_is_turned_round():
    mesh = read_mesh("block.stl", binary(block_corners()[:, ::-1])).mesh

    assert mesh.volume == pytest.approx(8000)


def test_one_with_a_gap_has_no_volume(make: Make):
    model = ecad.new("Scan")
    with pytest.warns(UserWarning, match="It has gaps, so it has no volume"):
        [part] = model.import_file(
            make("scan.stl", binary(block_corners()[1:])), unit="mm"
        )

    assert part.size == (40, 20, 10)
    assert not part.mesh.is_closed
    with pytest.raises(ValueError, match='"scan" is a mesh with gaps'):
        _ = part.volume


@pytest.mark.parametrize(
    ("name", "data", "why"),
    [
        ("a.stl", b"", "That file is empty."),
        ("a.stl", b"PK\x03\x04 something else", "broken, or only half there"),
        ("a.stl", b"hello there", "broken, or only half there"),
        ("a.stl", binary(block_corners())[:-60], "broken, or only half there"),
        ("a.stl", written(block_corners())[:-120], "broken, or only half there"),
        ("a.stl", b"solid nothing\nendsolid nothing\n", "no triangles in that STL"),
        ("a.stl", binary([[0, 0, math.nan]] * 3), "broken, or only half there"),
        ("a.stl", binary([[1, 2, 3]] * 3), "There are only points in that STL"),
        ("a.stl", binary([[0, 0, 0], [1, 0, 0], [2, 0, 0]]), "have no size"),
        ("a.obj", b"hello there", "isn't an OBJ file"),
        ("a.obj", b"v 1 2 3\nv 4 5 6\nv 7 8 1\n", "There are only points"),
        ("a.obj", as_obj().replace(b"f 1 ", b"f 9 "), "broken, or only half there"),
        ("a.obj", as_obj().replace(b"f 1 ", b"f 0 "), "broken, or only half there"),
        ("a.obj", as_obj().replace(b"v 40 ", b"v forty "), "broken, or only half"),
        ("a.obj", as_obj() + b"v 1 2\n", "broken, or only half there"),
        ("a.obj", as_obj() + b"v 1 2 " + b"3" * 90, "broken, or only half there"),
    ],
)
def test_a_file_that_cant_be_used_says_why(
    make: Make, name: str, data: bytes, why: str
):
    model = ecad.new("Nothing")

    with pytest.raises(NotImported, match=why):
        model.import_file(make(name, data), unit="mm")
    assert not model.parts


def test_too_many_triangles_are_refused(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr("everydaycad.meshes.MOST_TRIANGLES", 11)

    for name, data in (
        ("a.stl", binary(block_corners())),
        ("a.stl", written(block_corners())),
        ("a.obj", as_obj()),
    ):
        with pytest.raises(NotImported, match="Make it coarser"):
            read_mesh(name, data)


def test_the_same_text_has_the_same_name_however_its_lines_end():
    """A binary file has no lines, so there every byte counts."""
    for name, data in (("a.obj", as_obj()), ("a.stl", written(block_corners()))):
        assert name_for(name, data) == name_for(name, data.replace(b"\n", b"\r\n"))
    data = binary(block_corners(), b"x\r\ny")
    assert name_for("a.stl", data) != name_for("a.stl", data.replace(b"\r\n", b"\n"))


def test_it_is_smooth_where_it_is_round_and_sharp_at_edges():
    points, triangles = ball()
    round_one = Mesh(points, triangles)
    places, normals, order = round_one.smooth

    assert len(places) == len(points)
    assert (normals * places / 10).sum(axis=1).min() > 0.999
    assert order.shape == triangles.shape
    assert len(round_one.lines) == 0

    block = read_mesh("block.obj", as_obj()).mesh
    places, normals, order = block.smooth
    assert len(places) == 24  # each corner is on three sides
    assert sorted(set(np.abs(normals).max(axis=1).tolist())) == [1]
    assert len(block.lines) == 12  # and not the ones across the sides
    assert np.linalg.norm(block.lines[:, 0] - block.lines[:, 1], axis=1).max() == 40


def test_a_big_one_is_quick():
    """300,000 triangles take about a second, so 40,000 are far below this."""
    points, triangles = ball(100)
    data = binary(points[triangles])

    async def in_time() -> MeshContents:
        async with asyncio.timeout(10):
            found = await asyncio.to_thread(read_mesh, "ball.stl", data)
            await asyncio.to_thread(lambda: (found.mesh.smooth, found.mesh.lines))
            return found

    found = asyncio.run(in_time())
    assert len(found) == 39_600
    assert found.mesh.is_closed


# In a model


def test_it_asks_for_the_unit_and_says_the_size(make: Make):
    model = ecad.new("Block")
    path = make()

    with pytest.raises(ValueError, match=r"It is 40 x 20 x 10, so .* unit=\"mm\""):
        model.import_file(path)
    assert not model.parts
    with pytest.raises(ValueError, match="unit"):
        model.import_file(path, unit=cast("Any", "yd"))
    [part] = model.import_file(path, unit="in")
    assert part.size == (1016, 508, 254)
    model.meshes["block"].unit = "cm"
    assert part.size == (400, 200, 100)
    assert part.volume == pytest.approx(8_000_000)


def test_it_is_kept_beside_the_file_and_needs_the_next_release(
    make: Make, tmp_path: Path
):
    model = ecad.new("Block")
    [part] = model.import_file(make(), unit="mm")
    path = model.save(tmp_path / "block.ecad.json")
    data = path.read_bytes()
    [kept] = (tmp_path / "imports").iterdir()

    assert json.loads(data)["needs"] == "0.2"
    assert named_in(data) == (kept.name,)
    again = ecad.open(path)
    assert again.parts["block"].size == part.size
    assert not again.problems

    kept.unlink()
    again = ecad.open(path)
    assert again.meshes["block"].is_missing
    assert [it.where for it in again.problems] == ["documents/block/steps/block/file"]
    with pytest.raises(ecad.BuildError, match="Put it back there"):
        _ = again.parts["block"].size


@pytest.mark.usefixtures("small_pictures")
def test_what_works_on_a_mesh(make: Make, tmp_path: Path):
    model = ecad.new("Around a block")
    [part] = model.import_file(make(), unit="mm")
    plate = model.add_part("Plate")
    sketch = plate.add_sketch("Outline")
    sketch.rectangle(40, 20)
    plate.extrude(sketch, 2)

    part.material = "steel"
    part.move((0, 0, 5))
    assert part.is_mesh
    assert not plate.is_mesh
    corner = part.mesh.nearest((41, 21, 0))
    assert corner == (40, 20, 5)
    assert ecad.distance(corner, plate) == pytest.approx(3)

    copy = model.insert_part(part)
    copy.turn(90)
    assert copy.is_mesh
    assert copy.size == part.size
    assert copy.mesh.size == pytest.approx((20, 40, 10))
    model.add_rigid_group("Together", [part, plate])
    plate.move((100, 0, 0))
    assert part.mesh.nearest((0, 0, 0)) == pytest.approx((100, 0, 5))
    copies = model.documents["around-a-block"].duplicate("Again").parts
    assert [it.is_mesh for it in copies.values()] == [True, False, True]

    cuts: list[Mapping[Axis, float] | None] = [None, {"y": 10}, {"x": 110, "z": 7}]
    for cut in cuts:
        picture = model.picture(tmp_path / "a.png", parts=[part], cut=cut)
        assert picture.stat().st_size > 2000
    model.picture(tmp_path / "a.png", close_up=part, realistic=True)
    assert not model.problems

    part.remove(dependents="remove")
    assert part.id not in [it.id for it in model.parts.values()]


def test_a_cut_shows_the_inside_of_a_mesh_as_of_a_solid(make: Make, tmp_path: Path):
    """The same block, as a mesh and extruded, gives nearly the same picture."""
    pictures: list[bytes] = []
    for is_mesh in (True, False):
        model = ecad.new("Block")
        if is_mesh:
            model.import_file(make(), unit="mm")
        else:
            part = model.add_part("Block")
            sketch = part.add_sketch("Outline")
            sketch.rectangle(40, 20)
            part.extrude(sketch, 10)
        path = model.picture(tmp_path / "a.png", size=(200, 150), cut={"y": 10})
        pictures.append(path.read_bytes())

    one, other = map(pixels, pictures)
    assert (np.abs(one - other).max(axis=2) > 40).mean() < 0.02


@pytest.mark.parametrize(
    ("at", "look_at", "cut"),
    [
        ((90, -80, 60), (20, 10, 5), None),
        ((90, -80, 60), (20, 10, 5), {"y": 10}),
        ((60, -50, 40), (20, 10, 5), {"x": 20, "z": 5}),
        ((10, 5, 9), (30, 14, 3), {"z": 5}),  # the cut goes on behind the camera
        ((38, 16, 8), (5, 2, 1), {"z": 5}),
        ((10, -5, 30), (30, 25, 0), {"x": 20}),
    ],
)
def test_a_camera_sees_a_mesh_as_a_solid(
    make: Make,
    tmp_path: Path,
    at: api.Place3,
    look_at: api.Place3,
    cut: Mapping[Axis, float] | None,
):
    found: list[np.ndarray] = []
    for is_mesh in (True, False):
        model = ecad.new("Block")
        if is_mesh:
            model.import_file(make(), unit="mm")
        else:
            part = model.add_part("Block")
            sketch = part.add_sketch("Outline")
            sketch.rectangle(40, 20)
            part.extrude(sketch, 10)
        camera = model.add_camera("Here", at, look_at)
        path = model.picture(
            tmp_path / "a.png", size=(200, 150), camera=camera, cut=cut
        )
        found.append(pixels(path.read_bytes()))

    one, other = found
    assert len(np.unique(other.reshape(-1, 3), axis=0)) > 5  # there is something
    assert (np.abs(one - other).max(axis=2) > 40).mean() < 0.02


def test_it_is_exported_with_triangles_but_not_as_step(make: Make, tmp_path: Path):
    model = machine()
    before = model.export(tmp_path / "before.stl")
    solid_triangles = model.exported_triangles or 0
    assert before.stat().st_size
    [part] = model.import_file(make(), unit="cm")
    part.move((0, 0, 7))

    model.export(tmp_path / "all.stl")
    assert model.exported_triangles == solid_triangles + 12
    model.export(tmp_path / "block.stl", [part])
    [again] = ecad.new("Again").import_file(tmp_path / "block.stl", unit="mm")
    assert again.size == (400, 200, 100)
    assert again.mesh.nearest((0, 0, 0)) == (0, 0, 7)

    [block] = read_3mf(model.export(tmp_path / "block.3mf", [part]))
    assert (block.name, len(block.triangles)) == ("block", 12)
    assert block.is_model and block.is_closed
    assert block.triangles.max(axis=(0, 1)).tolist() == [400, 200, 107]

    data = model.export(tmp_path / "all.glb").read_bytes()
    size = struct.unpack("<I", data[12:16])[0]
    glb = json.loads(data[20 : 20 + size])
    [node] = [it for it in glb["nodes"] if it["name"] == "block"]
    assert node["translation"] == [0, 0.007, 0]
    [spot] = glb["meshes"][node["mesh"]]["primitives"]
    assert glb["accessors"][spot["attributes"]["POSITION"]]["max"] == pytest.approx(
        [0.4, 0.1, 0]
    )

    # A texture fits on it at real size, laid on each side from straight ahead.
    chunk = data[20 + size + 8 :]
    points, uvs = (
        np.frombuffer(
            chunk,
            "<f4",
            glb["accessors"][at]["count"] * width,
            glb["bufferViews"][glb["accessors"][at]["bufferView"]]["byteOffset"]
            + glb["accessors"][at].get("byteOffset", 0),
        ).reshape(-1, width)
        for at, width in (
            (spot["attributes"]["POSITION"], 3),
            (spot["attributes"]["TEXCOORD_0"], 2),
        )
    )
    view = glb["accessors"][spot["indices"]]
    kind = {5121: "<u1", 5123: "<u2", 5125: "<u4"}[view["componentType"]]
    corners = np.frombuffer(
        chunk,
        kind,
        view["count"],
        glb["bufferViews"][view["bufferView"]]["byteOffset"]
        + view.get("byteOffset", 0),
    ).reshape(-1, 3)
    for one, other in ((0, 1), (1, 2), (2, 0)):
        a, b = corners[:, one], corners[:, other]
        real = np.linalg.norm(points[a] - points[b], axis=1)
        assert np.linalg.norm(uvs[a] - uvs[b], axis=1) == pytest.approx(real, rel=1e-4)

    with pytest.raises(ecad.BuildError, match="STEP only holds exact shapes"):
        model.export(tmp_path / "all.step")
    others = [it for it in model.parts.values() if it.id != part.id]
    model.export(tmp_path / "all.step", others)


def test_a_mesh_with_a_gap_is_only_a_surface_in_3mf(make: Make, tmp_path: Path):
    model = ecad.new("Open")
    [part] = model.import_file(make("a.obj", as_obj(CORNERS, SIDES[:-1])), unit="mm")
    [found] = read_3mf(model.export(tmp_path / "a.3mf", [part]))
    assert not found.is_model
    assert len(found.triangles) == 10


def test_a_mesh_that_is_there_twice_is_only_a_surface_in_3mf(
    make: Make, tmp_path: Path
):
    points, order = ball(60)
    twice = np.concatenate([points[order], points[order]])
    model = ecad.new("Twice")
    [part] = model.import_file(make("a.stl", binary(twice)), unit="mm")
    [found] = read_3mf(model.export(tmp_path / "a.3mf", [part]))
    assert not found.is_model
    assert len(found.triangles) == len(part.mesh.triangles)


def test_a_newer_file_takes_its_place(make: Make):
    model = ecad.new("Block")
    [part] = model.import_file(make(), unit="cm")
    part.move((1, 2, 3))
    copy = model.insert_part(part)
    newer = make("newer.obj", as_obj(np.array(CORNERS) * 2))

    done = model.update_import(part, newer)
    assert (done.parts, done.added, done.lost, done.broken) == (["block"], [], [], [])
    assert part.size == copy.size == (800, 400, 200)
    assert part.moved == (1, 2, 3)
    with pytest.raises(ValueError, match="another STL or OBJ file"):
        model.update_import(part, make("a.step", b"ISO-10303-21;"))


def test_the_history_says_what_came_in(make: Make):
    before = ecad.new("Block")
    after = ecad.new("Block")
    after.import_file(make(), unit="in")

    said = " ".join(map(str, compare(before, after)))
    assert "part block of all in block-" in said
    assert ".stl, in in" in said


# What doesn't work


def names_of(cls: type) -> set[str]:
    return {f"{cls.__name__}.{it}" for it in dir(cls) if not it.startswith("_")}


def listed(what: str) -> list[str]:
    rows = [it for row in works.TABLE["tools"] for it in row.get(what, [])]
    return [*rows, *works.TABLE["not_about_parts"].get(what, [])]


def test_everything_there_is_has_one_place_in_the_table():
    """If this fails, there is something new. Say in works.json whether it works on a
    mesh, and why not. `works.test.ts` does the same for the commands of the app."""
    there = names_of(api.Part) | names_of(api.Model) | names_of(api.Document)
    measures = {"distance", "closest_points", "angle"}
    assert sorted(listed("python")) == sorted(there | measures)

    schema = format.EcadFile.model_json_schema()["$defs"]

    def kinds(union: str) -> list[str]:
        found: list[str] = []
        for each in schema[union]["oneOf"]:
            kind = schema[each["$ref"].rpartition("/")[2]]["properties"]["kind"]
            found += kind.get("enum") or [kind["const"]]
        return sorted(found)

    assert sorted(it for it in listed("steps") if "/" not in it) == kinds("Step")
    assert sorted(listed("joints")) == kinds("Joint")
    assert sorted(listed("formats")) == sorted(
        {*exporting.KINDS.values(), *exporting.FLAT_KINDS.values()}
    )


def test_every_no_has_a_reason():
    for row in works.ROWS.values():
        for sort in ("exact", "mesh"):
            assert row[sort] is True or row[sort].endswith(".")


def test_everything_the_table_says_no_to_is_refused_with_its_reason(make: Make):
    model = ecad.new("Block")
    [part] = model.import_file(make(), unit="mm")
    plate = model.add_part("Plate")
    sketch = model.add_sketch("Outline")
    sketch.rectangle(40, 20)
    plate.extrude(sketch, 2)
    before = format.to_text(model.file)
    top = plate.face("extrude-1/top")
    calls: dict[str, Callable[[], object]] = {
        "Part.extrude": lambda: part.extrude(sketch, 2),
        "Part.cut": lambda: part.cut(sketch, 2),
        "Part.revolve": lambda: part.revolve(sketch, "X"),
        "Part.sweep": lambda: part.sweep(sketch, "x"),
        "Part.loft": lambda: part.loft([sketch, sketch]),
        "Part.hole": lambda: part.hole("XY", (0, 0), 3),
        "Part.fillet": lambda: part.fillet(["x"], 2),
        "Part.chamfer": lambda: part.chamfer(["x"], 2),
        "Part.shell": lambda: part.shell(2),
        "Part.thread": lambda: part.thread("x", "M6"),
        "Part.combine": lambda: part.combine(plate),
        "Part.array_line": lambda: part.array_line("x", "X", 5, count=2),
        "Part.array_circle": lambda: part.array_circle("x", "Z", count=2),
        "Part.array_curve": lambda: part.array_curve("x", "y", count=2),
        "Part.array_transform": lambda: part.array_transform("x", count=2),
        "Part.array_points": lambda: part.array_points("x", sketch, "p1"),
        "Model.array_line": lambda: model.array_line(part, "X", 50, count=2),
        "Model.array_circle": lambda: model.array_circle(part, "Z", count=2),
        "Model.array_curve": lambda: model.array_curve(part, "y", count=2),
        "Model.array_transform": lambda: model.array_transform(part, count=2),
        "Model.array_points": lambda: model.array_points(part, sketch, "p1"),
        "Part.mirror": lambda: part.mirror("XY"),
        "Part.mirrored_copy": lambda: part.mirrored_copy("XY"),
        "Model.add_revolute": lambda: model.add_revolute("a", plate, part, top),
        "Model.add_rigid": lambda: model.add_rigid("a", plate, part, top),
        "Model.add_slider": lambda: model.add_slider("a", plate, part, top),
        "Model.add_cylindrical": lambda: model.add_cylindrical("a", plate, part, top),
        "Model.add_pin_slot": lambda: model.add_pin_slot("a", plate, part, top),
        "Model.add_planar": lambda: model.add_planar("a", plate, part, top),
        "Model.add_ball": lambda: model.add_ball("a", plate, part, top),
        "Model.add_joint": lambda: model.add_joint("a", plate, part, top),
        "Model.add_align": lambda: model.add_align("a", plate, part, (top, top)),
        "Model.add_angle": lambda: model.add_angle("a", plate, part, (top, top), 5),
        "Model.add_center": lambda: model.add_center("a", plate, part, (top, top)),
        "Model.add_tangent": lambda: model.add_tangent("a", plate, part, (top, top)),
        "Part.solid": lambda: part.solid,
        "Part.faces": lambda: part.faces,
        "Part.edges": lambda: part.edges,
        "Part.corners": lambda: part.corners,
        "Part.face": lambda: part.face("x"),
        "Part.edge": lambda: part.edge("x"),
        "Part.corner": lambda: part.corner("x"),
        "Part.called": lambda: part.called("x"),
        "distance": lambda: ecad.distance(plate, part),
        "closest_points": lambda: ecad.closest_points(part, (0, 0, 0)),
        "angle": lambda: ecad.angle(part, top),
        "Model.overlaps": lambda: model.overlaps([part, plate]),
    }
    refused = {
        name: id
        for id, row in works.ROWS.items()
        for name in row.get("python", [])
        if row["mesh"] is not True
    }
    assert calls.keys() == refused.keys()
    for name, call in calls.items():
        with pytest.raises(ValueError) as error:
            call()
        assert str(error.value) == works.refusal("block", refused[name]), name
    assert format.to_text(model.file) == before

    with pytest.raises(ValueError, match="can't be joined to another part"):
        plate.combine(part)
    anything = cast(Any, part)
    for call, reason in (
        (lambda: plate.extrude(sketch, up_to="block/mesh"), "no faces to go up to"),
        (lambda: plate.extrude(sketch, up_to=anything), "no faces to go up to"),
        (lambda: model.export("a.stl", anything), "Give a list, even for one"),
        (lambda: plate.revolve(sketch, anything), "no edges to turn around"),
        (lambda: model.add_sketch("Other", on=anything), "no flat faces to sketch on"),
        (lambda: sketch.project(anything), "no edges to bring into a sketch"),
        (lambda: model.add_plane("Other", anything), "to put this on"),
    ):
        with pytest.raises(ValueError, match=reason):
            call()
    with pytest.raises(ValueError, match="Export it as STL"):
        _ = plate.mesh
    with pytest.warns(UserWarning, match='Left out: "block"'):
        assert model.overlaps() == []


def test_a_file_by_hand_gets_the_same_reasons(make: Make):
    model = ecad.new("Block")
    [part] = model.import_file(make(), unit="mm")
    copy = model.insert_part(part)
    plate = model.add_part("Plate")
    sketch = model.add_sketch("Outline")
    sketch.rectangle(40, 20)
    pushed = plate.extrude(sketch, 2)
    data = json.loads(format.to_text(model.file))
    [home] = data["documents"]
    push = next(it for it in home["steps"] if it["id"] == pushed.id)
    spot = {"kind": "center", "on": "block/mesh"}
    home["steps"] += [
        {**push, "id": "a", "part": part.id, "operation": "add"},
        {
            **push,
            "id": "b",
            "operation": "add",
            "extent": {"kind": "face", "face": "block/mesh"},
        },
        {
            "id": "c",
            "name": "c",
            "kind": "combine",
            "part": "plate",
            "operation": "cut",
            "others": [{"part": copy.id}],
        },
        {
            "id": "d",
            "name": "d",
            "kind": "insert",
            "part": "plate",
            "original": part.id,
            "across": "XY",
        },
        {
            "id": "e",
            "name": "e",
            "kind": "sketch",
            "on": "block-2/block/mesh",
            "points": [],
            "shapes": [],
            "constraints": [],
            "dimensions": [],
        },
        {"id": "f", "name": "f", "kind": "point", "place": spot},
    ]
    home["joints"] = [
        {
            "id": "j",
            "name": "j",
            "kind": "rigid",
            "parts": ["plate", copy.id],
            "places": [{"at": spot}],
        }
    ]
    file, problems = format.parse(json.dumps(data))
    assert file
    found = {it.where.removeprefix("documents/block/"): it.message for it in problems}

    for where, name, row in (
        ("steps/a/part", "block", "build"),
        ("steps/b/extent/face", "block", "upTo"),
        ("steps/c/others/item 1/part", "block 2", "combine"),
        ("steps/d/across", "block", "mirror"),
        ("steps/e/on", "block 2", "sketchOn"),
        ("steps/f/place/on", "block", "placeOn"),
        ("joints/j/parts", "block 2", "joint"),
    ):
        assert found[where] == works.refusal(name, row)


# In the app


def test_the_page_gets_the_size_and_then_the_mesh(tmp_path: Path):
    data = binary(block_corners()[1:])

    async def test(browser: Browser) -> None:
        (tmp_path / NAME).write_bytes(TWO_PLATES.read_bytes())
        ws, _ = await browser.open()
        await shapes(ws)
        url, ours = f"{browser.address}/imports", {"Origin": browser.address}
        reply = await browser.session.post(
            url, params={"name": "Block.stl"}, data=data, headers=ours
        )
        found = await reply.json()
        assert reply.status == 200, found
        assert found["solids"] == []
        assert found["mesh"] == {"size": [40, 20, 10], "triangles": 11}
        assert found["warnings"] == ["It has gaps, so it has no volume."]
        kept = tmp_path / "imports" / found["name"]
        assert kept.read_bytes() == data

        model = ecad.open(tmp_path / NAME)
        with pytest.warns(UserWarning, match="gaps"):
            [part] = model.import_file(kept, unit="cm")
        model.save()
        head, numbers = await shapes(ws)
        shape = next(it for it in head["parts"] if it["id"] == part.id)
        [face] = shape["faces"]
        assert (face["triangles"], face["name"]) == (11, f"{shape['id']}/mesh")
        assert (shape["edges"], shape["corners"]) == ([], [])
        assert shape["mesh"] == {"closed": False, "lines": 13}
        assert shape["middle"] == [200, 100, 50]
        sizes = (8 * shape["points"], 3 * 11, 6 * 13)
        assert numbers[-4 * sum(sizes) :] and len(numbers) % 4 == 0

        spot = {"part": part.id, "kind": "spot", "name": "400 200 100"}
        items = [spot, {**spot, "name": "400 200 0"}]
        about = {"name": NAME, "revision": head["revision"]}
        await ws.send_json({"kind": "measure", "id": 7, **about, "items": items})
        while (news := await ws.receive_json(timeout=30))["kind"] != "measured":
            pass
        assert news["distance"] == 100

    run(tmp_path, test, strange_engine)


def test_every_point_faces_somewhere_also_on_a_triangle_without_area():
    data = b"v 0 0 0\nv 1 0 0\nv 2 0 0\nv 0 1 0\nf 1 3 4\nf 1 2 3\n"
    _, normals, _ = read_mesh("a.obj", data).mesh.smooth
    assert np.linalg.norm(normals, axis=1) == pytest.approx(1)


def star(count: int) -> bytes:
    """One face with this many corners, every other one closer to the middle."""
    angles = [2 * math.pi * i / count for i in range(count)]
    far = [10 + 5 * (i % 2) for i in range(count)]
    lines = [
        f"v {r * math.cos(a)} {r * math.sin(a)} 0"
        for r, a in zip(far, angles, strict=True)
    ]
    return "\n".join([*lines, f"f {' '.join(map(str, range(1, count + 1)))}"]).encode()


def test_a_face_with_many_corners_that_bends_in():
    mesh = read_mesh("a.obj", star(400)).mesh
    assert len(mesh.triangles) == 398
    assert mesh.area == pytest.approx(200 * 10 * 15 * math.sin(math.pi / 200))
    with pytest.raises(NotImported, match="5,000 corners"):
        read_mesh("a.obj", star(5002))


def test_a_mark_at_the_start_of_the_text_is_left_out():
    data = b"\xef\xbb\xbfv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n"
    assert len(read_mesh("a.obj", data)) == 1
    corners = b"".join(b"vertex %d %d 0\n" % at for at in ((0, 0), (1, 0), (0, 1)))
    data = b"\xef\xbb\xbfsolid a\nouter loop\n" + corners + b"endloop\nendsolid"
    assert len(read_mesh("a.stl", data)) == 1


def test_a_unit_that_makes_no_sense_is_refused(make: Make):
    model = ecad.new("Block")
    path = make()
    [part] = model.import_file(path, unit="mm")
    big = path.with_name("big.obj")
    big.write_text("v 0 0 0\nv 5000 0 0\nv 0 1 0\nf 1 2 3\n")
    with pytest.raises(ValueError, match="it has to be between"):
        model.import_file(big, unit="m")
    assert list(model.parts) == [part.id]
    model.meshes[part.id].unit = "m"
    with pytest.raises(ValueError, match="Pass another unit"):
        model.update_import(part, big)
    other = path.with_name("a.ply")
    other.write_text("ply")
    with pytest.raises(ValueError, match="can be imported so far"):
        model.import_file(other, unit="mm")
