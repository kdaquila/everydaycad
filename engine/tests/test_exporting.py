"""Exported STEP, STL and 3MF files are opened again and compared with the parts."""

import math
import struct
import zipfile
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from typing import Any
from xml.etree import ElementTree

import lib3mf
import numpy as np
import pytest
from build123d import Compound, Shape, Solid
from dormant import dormant
from nanocct.IFSelect import IFSelect_ReturnStatus
from nanocct.NCollection import NCollection_Sequence
from nanocct.Quantity import Quantity_ColorRGBA
from nanocct.STEPCAFControl import STEPCAFControl_Reader
from nanocct.STEPControl import STEPControl_Reader
from nanocct.TCollection import TCollection_ExtendedString
from nanocct.TDataStd import TDataStd_Name, TDataStd_TreeNode
from nanocct.TDF import TDF_Label
from nanocct.TDocStd import TDocStd_Document
from nanocct.TopoDS import TopoDS_Shape
from nanocct.XCAFApp import XCAFApp_Application
from nanocct.XCAFDoc import (
    XCAFDoc,
    XCAFDoc_ColorTool,
    XCAFDoc_ColorType,
    XCAFDoc_DocumentTool,
    XCAFDoc_MaterialTool,
    XCAFDoc_ShapeTool,
)

import everydaycad as ecad
from everydaycad.api import Part
from everydaycad.meshing import FINENESS, Fineness
from everydaycad.stl import is_closed

EXAMPLE = Path(__file__).parents[2] / "examples" / "two-plates.ecad.json"


class Product:
    """A part in a STEP file, as Open CASCADE reads it for other programs."""

    def __init__(self, label: TDF_Label) -> None:
        found, name = label.FindAttribute(TDataStd_Name.GetID_s())
        assert found and isinstance(name, TDataStd_Name)
        self.name = name.Get().ToExtString()
        shape = XCAFDoc_ShapeTool.GetShape_s(label)
        self.solids = _solids(shape)
        self.volume = sum(solid.volume for solid in self.solids)
        self.is_valid = all(solid.is_valid for solid in self.solids)
        self.color = _color(label)
        self.material = _material(label)


def _solids(shape: TopoDS_Shape) -> list[Solid]:
    return list(Compound([Shape.cast(shape)]).solids())


def _labels(
    fill: Callable[[NCollection_Sequence[TDF_Label]], object],
) -> list[TDF_Label]:
    labels = NCollection_Sequence[TDF_Label]()
    fill(labels)
    return list(labels)


def _color(label: TDF_Label) -> str | None:
    """A part in several pieces has its color on each of those."""
    color = Quantity_ColorRGBA()
    pieces = _labels(lambda it: XCAFDoc_ShapeTool.GetSubShapes_s(label, it))
    found = set[str]()
    for each in (label, *pieces):
        if XCAFDoc_ColorTool.GetColor_s(
            each, XCAFDoc_ColorType.XCAFDoc_ColorSurf, color
        ):
            found.add(Quantity_ColorRGBA.ColorToHex_s(color).ToCString().lower())
    assert len(found) <= 1
    return found.pop() if found else None


def _material(label: TDF_Label) -> str | None:
    found, node = label.FindAttribute(XCAFDoc.MaterialRefGUID_s())
    if not found:
        return None
    assert isinstance(node, TDataStd_TreeNode)
    return XCAFDoc_MaterialTool.GetMaterial_s(node.Father().Label())[1].ToCString()


def read_step(path: Path) -> list[Product]:
    document = TDocStd_Document(TCollection_ExtendedString("XmlOcaf"))
    XCAFApp_Application.GetApplication_s().InitDocument(document)
    reader = STEPCAFControl_Reader()
    reader.SetNameMode(True)
    reader.SetColorMode(True)
    reader.SetMatMode(True)
    assert reader.ReadFile(str(path)) == IFSelect_ReturnStatus.IFSelect_RetDone
    assert reader.Transfer(document)
    tool = XCAFDoc_DocumentTool.ShapeTool_s(document.Main())
    is_part = XCAFDoc_ShapeTool.IsAssembly_s
    return [Product(label) for label in _labels(tool.GetShapes) if not is_part(label)]


def read_solids(path: Path) -> list[Solid]:
    """Only the solids, as a program does that doesn't look at names."""
    reader = STEPControl_Reader()
    assert reader.ReadFile(str(path)) == IFSelect_ReturnStatus.IFSelect_RetDone
    reader.TransferRoots()
    shape = reader.OneShape()
    return _solids(shape)


def read_stl(path: Path) -> np.ndarray:
    """Its triangles, without any of our own code."""
    raw = path.read_bytes()
    assert not raw.startswith(b"solid")  # or programs would take it for text
    [count] = struct.unpack_from("<I", raw, 80)
    assert len(raw) == 84 + 50 * count
    rows = [struct.unpack_from("<12f", raw, 84 + 50 * i) for i in range(count)]
    table = np.array(rows, dtype=np.float64).reshape(-1, 4, 3)
    corners = table[:, 1:]
    out = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    assert (np.einsum("ij,ij->i", out, table[:, 0]) >= 0).all()
    return corners


class Object:
    """A part in a 3MF file, as the library of those who made the format reads it."""

    def __init__(self, model: Any, mesh: Any) -> None:
        self.name = mesh.GetName()
        self.is_model = mesh.GetType() == lib3mf.ObjectType.Model
        self.is_closed = mesh.IsManifoldAndOriented()
        points = np.array([list(it.Coordinates) for it in mesh.GetVertices()])
        order = [list(it.Indices) for it in mesh.GetTriangleIndices()]
        self.triangles: np.ndarray = points[order]
        group, number, has_one = mesh.GetObjectLevelProperty()
        assert has_one
        materials = model.GetBaseMaterialGroupByID(group)
        self.material = materials.GetName(number)
        color = materials.GetDisplayColor(number)
        shown = (color.Red, color.Green, color.Blue, color.Alpha)
        self.color = "#" + "".join(f"{it:02x}" for it in shown)


def read_3mf(path: Path) -> list[Object]:
    model: Any = lib3mf.get_wrapper().CreateModel()
    reader = model.QueryReader("3mf")
    reader.SetStrictModeActive(True)
    reader.ReadFromFile(str(path))
    assert reader.GetWarningCount() == 0
    assert model.GetUnit() == lib3mf.ModelUnit.MilliMeter
    found: list[Object] = []
    items = model.GetBuildItems()
    while items.MoveNext():
        item = items.GetCurrent()
        assert not item.HasObjectTransform()
        mesh = model.GetMeshObjectByID(item.GetObjectResourceID())
        found.append(Object(model, mesh))
    return found


def volume_of(triangles: np.ndarray) -> float:
    a, b, c = triangles[:, 0], triangles[:, 1], triangles[:, 2]
    return float(np.einsum("ij,ij->i", a, np.cross(b, c)).sum() / 6)


def gaps(triangles: np.ndarray) -> int:
    """Sides without another one beside them that runs the other way."""
    corners = [[tuple(corner) for corner in triangle] for triangle in triangles]
    sides = Counter((one[i], one[(i + 1) % 3]) for one in corners for i in range(3))
    return sum(count != sides[end, start] for (start, end), count in sides.items())


def named(model: ecad.Model, name: str) -> Part:
    [part] = [part for part in model.parts.values() if part.name == name]
    return part


def machine() -> ecad.Model:
    """Parts with much that can go wrong: round, thin, leaning, or in two pieces."""
    model = ecad.new("Säge & Co")
    plate = model.add_part("Plåte 'A' \\ 😀", material="steel")
    outline = plate.add_sketch("Outline")
    outline.rectangle(80, 50)
    slab = plate.extrude(outline, 8)
    holes = plate.add_sketch("Holes", on=slab.top)
    for x in (10, 30, 50, 70):
        holes.circle(2 + x / 20, at=(x, 25))
    plate.cut(holes)

    lean = model.add_plane("Lean", "XY", offset=30, toward_x=25)
    red = model.add_material("Red brass", finish="brass", color="#c0392b")
    red.shaded_color = "#d04a3c"
    tube = model.add_part("Tube", material=red)
    end = tube.add_sketch("End", on=lean)
    end.circle(12, at=(20, 20))
    end.circle(11.8, at=(20, 20))
    tube.extrude(end, 40, areas=[end.area_at((25.95, 20))])

    feet = model.add_part("Feet", material="acrylic")
    outline = feet.add_sketch("Outline")
    outline.rectangle(80, 50)
    bar = feet.extrude(outline, 5, reverse=True)
    gap = feet.add_sketch("Gap", on=bar.top)
    gap.rectangle(40, 70, at=(20, -10))
    feet.cut(gap)

    curved = model.add_part("Wave")
    wave = curved.add_sketch("Wave", on="XZ")
    bend = ecad.PathPoint(30, 60, type="symmetric", ahead=(5, 10))
    wave.path([(0, 60), bend, (30, 80), (0, 80)], closed=True)
    curved.extrude(wave, 12)
    return model


@pytest.fixture(scope="module")
def made() -> ecad.Model:
    model = machine()
    assert model.problems == []
    assert len(named(model, "Feet").solid.solids()) == 2
    return model


def test_step_files_open_again_with_the_same_parts(made: ecad.Model, tmp_path: Path):
    path = made.export(tmp_path / "all.step")
    products = read_step(path)
    parts = list(made.parts.values())
    assert [it.name for it in products] == [part.name for part in parts]
    for product, part in zip(products, parts, strict=True):
        assert product.is_valid
        assert len(product.solids) == len(part.solid.solids())
        assert product.volume == pytest.approx(part.solid.volume, rel=1e-6)
    assert products[1].color == "#d04a3cff"  # as in Shaded
    assert len({it.color for it in products}) == 4
    # Open CASCADE itself doesn't look for the material of a part in several pieces.
    assert [it.material for it in products] == ["steel", "Red brass", None, None]
    text = path.read_text("ascii")
    assert "'acrylic'" in text
    # Nobody chose what the last one is made of, so the file doesn't say anything.
    assert text.count("'material name'") == 2 * 3
    assert "'plain'" not in text

    solids = read_solids(path)
    assert len(solids) == 5
    assert all(solid.is_valid for solid in solids)
    for solid, box in zip(solids[:1], [(80, 50, 8)], strict=True):
        assert tuple(solid.bounding_box().size) == pytest.approx(box, abs=1e-5)


def test_step_files_are_in_mm_and_say_nothing_about_the_computer(
    made: ecad.Model, tmp_path: Path
):
    text = made.export(tmp_path / "all.step").read_text("ascii")
    assert "SI_UNIT(.MILLI.,.METRE.)" in text
    assert str(tmp_path) not in text
    assert Path.home().name not in text
    assert "Open CASCADE STEP translator" not in text


def test_one_part_in_step(made: ecad.Model, tmp_path: Path):
    path = made.export(tmp_path / "tube.stp", [named(made, "Tube")])
    [product] = read_step(path)
    assert (product.name, product.material) == ("Tube", "Red brass")
    assert product.volume == pytest.approx(math.pi * (6**2 - 5.9**2) * 40)


@pytest.mark.parametrize("fineness", FINENESS)
def test_stl_meshes_are_closed(made: ecad.Model, tmp_path: Path, fineness: Fineness):
    for part in made.parts.values():
        path = made.export(tmp_path / "part.stl", [part], fineness=fineness)
        triangles = read_stl(path)
        assert gaps(triangles) == 0
        within = FINENESS[fineness][0]
        # Straying that far everywhere is the most it can differ.
        most = part.solid.area * within
        assert abs(volume_of(triangles) - part.solid.volume) <= most
        box = part.solid.bounding_box()
        corners = triangles.reshape(-1, 3)
        assert corners.min(axis=0) == pytest.approx(tuple(box.min), abs=within * 1.1)
        assert corners.max(axis=0) == pytest.approx(tuple(box.max), abs=within * 1.1)


def test_finer_is_closer(made: ecad.Model, tmp_path: Path):
    def off_by(fineness: Fineness | float) -> tuple[int, float]:
        path = made.export(
            tmp_path / "wave.stl", [named(made, "Wave")], fineness=fineness
        )
        triangles = read_stl(path)
        return len(triangles), abs(volume_of(triangles) - volume)

    volume = named(made, "Wave").solid.volume
    results = [off_by(each) for each in ("coarse", "normal", "fine")]
    counts, errors = zip(*results, strict=True)
    assert counts == tuple(sorted(counts))
    assert errors == tuple(sorted(errors, reverse=True))
    assert off_by(0.001)[1] < errors[-1]


def test_stl_says_its_units(made: ecad.Model, tmp_path: Path):
    raw = made.export(tmp_path / "all.stl").read_bytes()
    assert b"Units: millimeters" in raw[:80]


def test_an_open_mesh_is_noticed():
    corner, x, y, z = np.eye(4, 3, k=-1)
    tetrahedron = np.array([[corner, y, x], [corner, x, z], [corner, z, y], [x, y, z]])
    assert is_closed(tetrahedron.astype(np.float32))
    assert not is_closed(tetrahedron[:3].astype(np.float32))
    turned = tetrahedron.copy()
    turned[0] = turned[0][::-1]
    assert not is_closed(turned.astype(np.float32))
    assert not is_closed(np.zeros((0, 3, 3), np.float32))


def test_3mf_files_open_again_with_the_same_parts(made: ecad.Model, tmp_path: Path):
    path = made.export(tmp_path / "all.3mf")
    count = made.exported_triangles
    found = read_3mf(path)
    parts = list(made.parts.values())
    assert [it.name for it in found] == [part.name for part in parts]
    assert count == sum(len(it.triangles) for it in found)
    steel, brass, acrylic, plain = [(it.material, it.color) for it in found]
    assert steel[0] == "steel"
    assert brass == ("Red brass", "#d04a3cff")  # which is its color for Shaded
    assert acrylic[0] == "acrylic" and acrylic[1][-2:] < "ff"
    assert plain == ("No material", "#a9bccdff")
    for part, one in zip(parts, found, strict=True):
        assert one.is_model and one.is_closed
        in_stl = read_stl(made.export(tmp_path / "part.stl", [part]))
        assert one.triangles == pytest.approx(in_stl)

    again = made.export(tmp_path / "again.3mf")
    assert again.read_bytes() == path.read_bytes()
    [fine] = read_3mf(
        made.export(tmp_path / "fine.3mf", [named(made, "Wave")], fineness="fine")
    )
    assert len(fine.triangles) > len(found[-1].triangles)


def test_a_moved_part_is_in_its_place_in_3mf(tmp_path: Path):
    model = ecad.new("Moved")
    part = model.add_part("Block", material="steel")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(10, 20)
    part.extrude(sketch, 5)
    model.insert_part(part).move((-30, 0, 7))
    first, second = read_3mf(model.export(tmp_path / "a.3mf"))
    assert first.triangles.min(axis=(0, 1)).tolist() == [0, 0, 0]
    assert second.triangles.min(axis=(0, 1)).tolist() == [-30, 0, 7]
    assert second.material == "steel"


def test_a_part_that_touches_itself_is_still_a_solid_in_3mf(tmp_path: Path):
    """An edge may only have two triangles there, so its points have to be doubled."""
    model = ecad.new("Touching")

    def with_cuts(name: str, size: float, *places: tuple[float, float]) -> Part:
        part = model.add_part(name)
        outline = part.add_sketch("Outline")
        outline.rectangle(size, size)
        slab = part.extrude(outline, 5)
        for at in places:
            hole = part.add_sketch("Hole", on=slab.top)
            hole.rectangle(10, 10, at=at)
            part.cut(hole)
        return part

    one = with_cuts("Holes that meet", 60, (20, 20), (30, 30))
    two = with_cuts("Blocks that meet", 20, (0, 0), (10, 10))
    assert [len(it.solid.solids()) for it in (one, two)] == [1, 2]

    # Here the posts are one with the same slab at both ends of the edge.
    shut = model.add_part("Posts that meet")
    outline = shut.add_sketch("Outline")
    outline.rectangle(20, 20)
    slab = shut.extrude(outline, 5)
    for at in ((0, 0), (10, 10)):
        post = shut.add_sketch("Post", on=slab.top)
        post.rectangle(10, 10, at=at)
        shut.extrude(post, 5)
    lid = shut.add_sketch("Lid", on=model.add_plane("Up", "XY", offset=10))
    lid.rectangle(20, 20)
    shut.extrude(lid, 5)

    found = read_3mf(model.export(tmp_path / "a.3mf"))
    for part, it in zip((one, two, shut), found, strict=True):
        assert it.is_model and it.is_closed
        assert volume_of(it.triangles) == pytest.approx(part.volume)


def test_3mf_keeps_any_name(tmp_path: Path):
    names = ["<a href='x'> & \"b\"", " 日本\u3000😀\n\ttwo  spaces ", "bell \a\0"]
    model = ecad.new("</metadata> & \x01")
    for name in [*names, names[0]]:
        part = model.add_part(name)
        sketch = part.add_sketch("Outline")
        sketch.rectangle(10, 10)
        part.extrude(sketch, 5)
    with zipfile.ZipFile(model.export(tmp_path / "a.3mf")) as file:
        root = ElementTree.fromstring(file.read("3D/3dmodel.model"))
    core = "{http://schemas.microsoft.com/3dmanufacturing/core/2015/02}"
    said = [it.get("name") for it in root.iter(f"{core}object")]
    # XML can't have those last two at all.
    assert said == [*names[:2], "bell ", names[0]]
    assert root.findtext(f"{core}metadata") == "</metadata> & "


def with_two_broken() -> tuple[ecad.Model, list[Part]]:
    model = ecad.new("Broken")
    parts = []
    for name in ("Good", "Bad", "Worse"):
        part = model.add_part(name)
        sketch = part.add_sketch("Outline")
        sketch.rectangle(10, 10)
        part.extrude(sketch, 5)
        if name != "Good":
            part.cut(sketch)  # which leaves nothing
        parts.append(part)
    return model, parts


@pytest.mark.parametrize("ending", ["step", "stl", "3mf", "glb"])
def test_every_part_with_a_problem_is_named(tmp_path: Path, ending: str):
    model, [good, bad, _] = with_two_broken()
    path = tmp_path / f"out.{ending}"
    with pytest.raises(ecad.BuildError) as caught:
        model.export(path)
    about = 'Nothing was exported, because "Bad" and "Worse" have a problem.'
    assert caught.value.about == about
    assert str(caught.value).startswith(about)
    assert len(caught.value.problems) == 2
    assert not path.exists()

    with pytest.raises(ecad.BuildError, match='"Bad" has a problem'):
        model.export(path, [good, bad])
    assert not path.exists()
    assert model.export(path, [good]).exists()


def test_broken_parts_with_the_same_name_are_all_counted(tmp_path: Path):
    model = ecad.new("Test")
    for _ in range(2):
        part = model.add_part("Bracket")
        sketch = part.add_sketch("Outline")
        sketch.rectangle(10, 10)
        part.extrude(sketch, 5)
        part.cut(sketch)
    with pytest.raises(ecad.BuildError) as caught:
        model.export(tmp_path / "out.step")
    assert caught.value.about == (
        'Nothing was exported, because "Bracket" (2 parts) have a problem.'
    )
    assert len(caught.value.problems) == 2


@pytest.mark.parametrize(
    "name",
    [
        # The last one has most of these together.
        dormant("é" * 36),
        dormant("日" * 200),
        dormant("😀" * 18),
        "取り付けプレート右側・上部のステンレス製のもの",
        "x" * 70 + "'",
        "x" * 70 + "\\y",
        r"\X2\00E9\X0\ \S\a A\N\B",
        dormant("'x'); */ /*"),
        dormant("Plate (5')"),
        "NAME-0-",
        "mixé日😀'\\z" * 15,
    ],
)
def test_step_keeps_any_name(tmp_path: Path, name: str):
    model = ecad.new(name)
    for _ in range(2):
        part = model.add_part(name)
        sketch = part.add_sketch("Outline")
        sketch.rectangle(10, 10)
        part.extrude(sketch, 5)
    path = model.export(tmp_path / "out.step")
    assert path.read_bytes().isascii()
    found = read_step(path)
    assert [part.name for part in found] == [name, name]


def test_what_is_wrong_with_the_question(made: ecad.Model, tmp_path: Path):
    with pytest.raises(ValueError, match="STEP has no fineness"):
        made.export(tmp_path / "a.step", fineness="fine")
    for wrong in ("finest", 0, -1, math.inf, True):
        with pytest.raises(ValueError, match='"coarse", "normal", "fine", or a number'):
            made.export(tmp_path / "a.stl", fineness=wrong)  # pyrefly: ignore
        with pytest.raises(ValueError, match='"coarse", "normal", "fine", or a number'):
            made.export(tmp_path / "a.glb", fineness=wrong)  # pyrefly: ignore
    with pytest.raises(ValueError, match="nothing to export"):
        ecad.new("Empty").export(tmp_path / "a.step")
    assert list(tmp_path.iterdir()) == []


def test_the_example_in_every_kind(tmp_path: Path):
    model = ecad.open(EXAMPLE)
    volumes = [part.solid.volume for part in model.parts.values()]
    products = read_step(model.export(tmp_path / "plates.step"))
    assert [it.volume for it in products] == pytest.approx(volumes)
    triangles = read_stl(model.export(tmp_path / "plates.stl", fineness="fine"))
    assert volume_of(triangles) == pytest.approx(sum(volumes), rel=1e-3)
    assert gaps(triangles) == 0
    assert model.export(tmp_path / "plates.glb").read_bytes().startswith(b"glTF")
