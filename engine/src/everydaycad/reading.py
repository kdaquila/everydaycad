"""Reads STEP files, in a process of its own.

They come from anywhere, and Open CASCADE can crash on a broken one or never finish.
Nothing in Python can stop that. Here it only takes this process along, as in
`blending.py`, and it is started and spoken to in the same way: as a plain file, so it
can't import anything else of ours.

What comes back is every solid, where the file has it, with its name and color, and
what to call its faces and edges. Those names say what a surface is and where it lies.
So they mean the same in a newer version of the file, and nothing has to be compared.
"""

import faulthandler
import io
import json
import math
import os
import re
import sys
from collections import Counter
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from hashlib import sha256
from typing import Any, BinaryIO

from nanocct import TopoDS
from nanocct.APIHeaderSection import APIHeaderSection_MakeHeader
from nanocct.BinTools import BinTools
from nanocct.BRep import BRep_Builder, BRep_Tool
from nanocct.BRepAdaptor import BRepAdaptor_Surface
from nanocct.BRepBuilderAPI import BRepBuilderAPI_Copy, BRepBuilderAPI_Transform
from nanocct.BRepCheck import BRepCheck_Analyzer
from nanocct.BRepGProp import BRepGProp
from nanocct.GeomAbs import GeomAbs_SurfaceType as Surface
from nanocct.gp import gp_Ax1, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec
from nanocct.GProp import GProp_GProps
from nanocct.IFSelect import IFSelect_ReturnStatus
from nanocct.Message import Message
from nanocct.NCollection import (
    NCollection_IndexedMap__TopoDS_Shape__TopTools_ShapeMapHasher as Numbered,
)
from nanocct.NCollection import NCollection_Sequence__TDF_Label as Labels
from nanocct.Quantity import Quantity_Color, Quantity_TypeOfColor
from nanocct.ShapeFix import ShapeFix_Shape
from nanocct.ShapeUpgrade import ShapeUpgrade_UnifySameDomain
from nanocct.STEPCAFControl import STEPCAFControl_Reader
from nanocct.STEPConstruct import STEPConstruct_ExternRefs
from nanocct.StepRepr import StepRepr_PropertyDefinitionRepresentation
from nanocct.TCollection import TCollection_ExtendedString
from nanocct.TDataStd import TDataStd_Name
from nanocct.TDF import TDF_Label
from nanocct.TDocStd import TDocStd_Document
from nanocct.TopAbs import TopAbs_Orientation, TopAbs_ShapeEnum
from nanocct.TopExp import TopExp, TopExp_Explorer
from nanocct.TopLoc import TopLoc_Location
from nanocct.TopoDS import TopoDS_Compound, TopoDS_Face, TopoDS_Shape
from nanocct.XCAFApp import XCAFApp_Application
from nanocct.XCAFDoc import (
    XCAFDoc_ColorTool,
    XCAFDoc_ColorType,
    XCAFDoc_DocumentTool,
    XCAFDoc_ShapeTool,
)

SOLID = TopAbs_ShapeEnum.TopAbs_SOLID
FACE = TopAbs_ShapeEnum.TopAbs_FACE
VERTEX = TopAbs_ShapeEnum.TopAbs_VERTEX
EDGE = TopAbs_ShapeEnum.TopAbs_EDGE
COLORS = (XCAFDoc_ColorType.XCAFDoc_ColorSurf, XCAFDoc_ColorType.XCAFDoc_ColorGen)

MOST_SOLIDS = 1000
MOST_FACES = 50_000
DEEPEST = 100
"""How far assemblies can be inside each other."""
LONGEST_NAME = 100
OTHER_FILE = re.compile(rb"\bDOCUMENT_FILE\s*\(")
EMPTY_NAME = re.compile(
    "(solid|compound|shape|body|none|part|product|unnamed"
    "|open cascade.*|step translator.*)?[ _]?[0-9.]*",
    re.IGNORECASE,
)
"""What programs write when nobody gave it a name."""

OURS = "EverydayCAD"
"""What `step.py` says made the file. One product is one part then, even if it is in
several pieces. Other programs put several solids in a product, each a thing by itself.
"""

type Reply = dict[str, Any]
type Triple = tuple[float, float, float]


class Failed(Exception):
    def __init__(self, why: str) -> None:
        super().__init__(why)
        self.reply: Reply = {"why": why}


@dataclass
class Found:
    """Something in the file that becomes a part."""

    name: str
    shape: TopoDS_Shape
    color: str | None
    material: str | None
    key: str = ""
    """What the step in our file calls it. No other has the same."""
    is_broken: bool = False


def read(data: bytes) -> tuple[Reply, TopoDS_Shape]:
    # Open CASCADE would open the files that these name, wherever they are, even on
    # other computers. It leaves alone what it doesn't know. Many only name a drawing.
    data, names_files = OTHER_FILE.subn(b"UNUSED_FILE(", data)
    reader = STEPCAFControl_Reader()
    reader.SetNameMode(True)
    reader.SetColorMode(True)
    status = reader.ReadStream("import", io.BytesIO(data))
    if status != IFSelect_ReturnStatus.IFSelect_RetDone:
        raise Failed("unreadable")
    links = STEPConstruct_ExternRefs(reader.Reader().WS())
    if links.LoadExternRefs() and links.NbExternRefs():
        raise Failed("links")

    document = TDocStd_Document(TCollection_ExtendedString("XmlOcaf"))
    XCAFApp_Application.GetApplication_s().InitDocument(document)
    XCAFDoc_DocumentTool.SetLengthUnit_s(document, 0.001)  # mm, whatever the file has
    if not reader.Transfer(document):
        raise Failed("nothing")
    walk = _Walk(document, _materials(reader), _maker(reader) == OURS)
    walk.all()
    if walk.is_hollow and names_files:
        raise Failed("links")
    if not walk.found:
        raise Failed("surfaces" if walk.loose else "nothing")

    builder, whole = BRep_Builder(), TopoDS_Compound()
    builder.MakeCompound(whole)
    faces = 0
    for one in walk.found:
        _repair(one)
        faces += number(one.shape, FACE).Extent()
        if faces > MOST_FACES:
            raise Failed("many")
        builder.Add(whole, one.shape)
    _give_keys(walk.found)
    solids = [
        {
            "name": "" if EMPTY_NAME.fullmatch(one.name) else one.name,
            "solid": one.key,
            "color": one.color,
            "material": one.material,
            "is_broken": one.is_broken,
            "faces": [_name_face(TopoDS.Face(it)) for it in each(one.shape, FACE)],
            "edges": [_name_edge(TopoDS.Edge(it)) for it in each(one.shape, EDGE)],
        }
        for one in walk.found
    ]
    return {"solids": solids, "loose": walk.loose}, whole


def number(shape: TopoDS_Shape, kind: TopAbs_ShapeEnum) -> Numbered:
    found = Numbered()
    TopExp.MapShapes_s(shape, kind, found)
    return found


def each(shape: TopoDS_Shape, kind: TopAbs_ShapeEnum) -> Iterator[TopoDS_Shape]:
    found = number(shape, kind)
    return (found.FindKey(at) for at in range(1, found.Extent() + 1))


# What is in the file


class _Walk:
    """Goes through products and assemblies, down to the solids."""

    def __init__(
        self, document: TDocStd_Document, materials: dict[str, str], is_ours: bool
    ) -> None:
        self._shapes = XCAFDoc_DocumentTool.ShapeTool_s(document.Main())
        self._colors = XCAFDoc_DocumentTool.ColorTool_s(document.Main())
        self._materials = materials
        self._is_ours = is_ours
        self.found: list[Found] = []
        self.loose = 0
        """How many faces aren't part of any solid."""
        self.is_hollow = False
        """Whether there is nothing at all in one of the products."""

    def all(self) -> None:
        roots = Labels()
        self._shapes.GetFreeShapes(roots)
        for root in roots:
            self._go(root, TopLoc_Location(), [], 0)

    def _go(
        self,
        label: TDF_Label,
        place: TopLoc_Location,
        above: list[TDF_Label],
        deep: int,
    ) -> None:
        """`above` are the places in assemblies that led here, the nearest first."""
        if deep > DEEPEST:
            raise Failed("many")
        if XCAFDoc_ShapeTool.IsAssembly_s(label):
            components = Labels()
            XCAFDoc_ShapeTool.GetComponents_s(label, components)
            for component in components:
                there = TDF_Label()
                if XCAFDoc_ShapeTool.GetReferredShape_s(component, there):
                    at = place.Multiplied(XCAFDoc_ShapeTool.GetLocation_s(component))
                    self._go(there, at, [component, *above], deep + 1)
            return
        shape = XCAFDoc_ShapeTool.GetShape_s(label)
        if shape.IsNull():
            return
        self.is_hollow |= not TopExp_Explorer(shape, VERTEX).More()
        loose = TopExp_Explorer(shape, FACE, SOLID)
        while loose.More():
            self.loose += 1
            loose.Next()
        solids = list(each(shape, SOLID))
        names = [clean(_name(it)) for it in (label, *above)]
        name = next(filter(None, names), "Solid")
        material = self._materials.get(_name(label))
        if self._is_ours and len(solids) > 1:
            solids_in = [solids]
        else:
            solids_in = [[solid] for solid in solids]
        for several in solids_in:
            if len(self.found) >= MOST_SOLIDS:
                raise Failed("many")
            color = self._color(label, above, several)
            placed = [_in_place(solid, place) for solid in several]
            self.found.append(Found(name, _as_one(placed), color, material))

    def _color(
        self, label: TDF_Label, above: list[TDF_Label], solids: list[TopoDS_Shape]
    ) -> str | None:
        """The one that says most about just this thing comes first."""
        for one in (*above[:1], label):
            if found := _color_of(one):
                return found
        for solid in solids:
            if found := self._color_on(solid):
                return found
        for higher in above[1:]:
            if found := _color_of(higher):
                return found
        # Some programs only color faces. Then the color of most of them is the one.
        by_color = Counter[str]()
        for solid in solids:
            for face in each(solid, FACE):
                if found := self._color_on(face):
                    by_color[found] += 1
        return by_color.most_common(1)[0][0] if by_color else None

    def _color_on(self, shape: TopoDS_Shape) -> str | None:
        color = Quantity_Color()
        for kind in COLORS:
            if self._colors.GetColor(shape, kind, color):
                return _in_hex(color)
        return None


def _color_of(label: TDF_Label) -> str | None:
    color = Quantity_Color()
    for kind in COLORS:
        if XCAFDoc_ColorTool.GetColor_s(label, kind, color):
            return _in_hex(color)
    return None


def _in_hex(color: Quantity_Color) -> str:
    parts = color.Values(Quantity_TypeOfColor.Quantity_TOC_sRGB)
    levels = [min(max(round(part * 255), 0), 255) for part in parts]
    return "#" + "".join(f"{level:02x}" for level in levels)


def _name(label: TDF_Label) -> str:
    found, name = label.FindAttribute(TDataStd_Name.GetID_s())
    if not found or not isinstance(name, TDataStd_Name):
        return ""
    return name.Get().ToExtString()


def clean(name: str) -> str:
    """Only what can be seen, on one line, and not too much of it."""
    plain = "".join(it if it.isprintable() else " " for it in name)
    return " ".join(plain.split())[:LONGEST_NAME].strip()


def _maker(reader: STEPCAFControl_Reader) -> str:
    head = APIHeaderSection_MakeHeader(reader.Reader().StepModel())
    return head.OriginatingSystem().ToCString() if head.HasFn() else ""


def _materials(reader: STEPCAFControl_Reader) -> dict[str, str]:
    """The material of each product, by its name. The reader of Open CASCADE misses some
    of these. If two products of one name have another one, neither gets any."""
    model = reader.Reader().StepModel()
    found: dict[str, set[str]] = {}
    for at in range(1, model.NbEntities() + 1):
        both = model.Entity(at)
        if not isinstance(both, StepRepr_PropertyDefinitionRepresentation):
            continue
        about = both.Definition().PropertyDefinition()
        if not about or about.Name().ToCString() != "material property":
            continue
        definition = about.Definition().ProductDefinition()
        items = both.UsedRepresentation()
        if not definition or not items or not items.NbItems():
            continue
        product = definition.Formation().OfProduct().Name().ToCString()
        found.setdefault(product, set()).add(items.ItemsValue(1).Name().ToCString())
    return {name: min(them) for name, them in found.items() if len(them) == 1}


# Making it solid and tidy


def _in_place(solid: TopoDS_Shape, place: TopLoc_Location) -> TopoDS_Shape:
    """The solid where it is, without a location of its own, and with nothing in it that
    another one has too."""
    move = gp_Trsf(place.Transformation())
    move.Multiply(solid.Location().Transformation())
    still = solid.Located(TopLoc_Location())
    return BRepBuilderAPI_Transform(still, move, True, True).Shape()


def _as_one(solids: Sequence[TopoDS_Shape]) -> TopoDS_Shape:
    if len(solids) == 1:
        return solids[0]
    whole = TopoDS_Compound()
    BRep_Builder().MakeCompound(whole)
    for solid in solids:
        BRep_Builder().Add(whole, solid)
    return whole


def _repair(one: Found) -> None:
    solids = [_repaired(it) for it in each(one.shape, SOLID)]
    one.is_broken = not all(is_fine for _, is_fine in solids)
    one.shape = _as_one([solid for solid, _ in solids])


def _repaired(solid: TopoDS_Shape) -> tuple[TopoDS_Shape, bool]:
    """One without lines that keep nothing apart, such as those that split round faces
    in two. And whether nothing is wrong with it."""
    if not is_fine(solid):
        work = ShapeFix_Shape(solid)
        work.Perform()
        fixed = list(each(work.Shape(), SOLID))
        if len(fixed) != 1 or not is_fine(fixed[0]):
            return solid, False
        solid = fixed[0]
    if volume(solid) < 0:  # Inside out, as when it was mirrored.
        solid = solid.Reversed()
    # Joining can break the solid that it is given.
    copy = BRepBuilderAPI_Copy(solid).Shape()
    joining = ShapeUpgrade_UnifySameDomain(copy, True, True, False)
    joining.Build()
    joined = list(each(joining.Shape(), SOLID))
    if len(joined) == 1 and is_fine(joined[0]) and _is_close(joined[0], solid):
        return joined[0], True
    return solid, True


def is_fine(shape: TopoDS_Shape) -> bool:
    return BRepCheck_Analyzer(shape).IsValid()


def _is_close(a: TopoDS_Shape, b: TopoDS_Shape) -> bool:
    return abs(volume(a) - volume(b)) <= 1e-6 * abs(volume(b))


def volume(shape: TopoDS_Shape) -> float:
    found = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape, found)
    return found.Mass()


# What to call them


def number_text(value: float) -> str:
    """In thousandths. A size such as 1.5875 (1/16 inch) lies right between two of them,
    and the smallest rounding error would tip it. So the borders are moved a bit, to
    where no size is on purpose."""
    text = f"{round(value + 0.000137, 3):.3f}".rstrip("0").rstrip(".")
    return "0" if text == "-0" else text


def numbers(values: Iterable[float]) -> str:
    return " ".join(map(number_text, values))


def _triple(at: Any) -> Triple:
    return at.X(), at.Y(), at.Z()


def _along(way: Triple) -> tuple[str, int | None]:
    """A direction in words, and which axis it follows, if one."""
    rounded = [round(it, 4) + 0.0 for it in way]
    for axis, name in enumerate("xyz"):
        if abs(rounded[axis]) == 1 and not any(rounded[:axis] + rounded[axis + 1 :]):
            return (name if rounded[axis] > 0 else f"-{name}"), axis
    return " ".join(f"{it:.4f}".rstrip("0").rstrip(".") for it in rounded), None


def _dot(a: Triple, b: Triple) -> float:
    return math.sumprod(a, b)


def _minus(a: Triple, b: Triple) -> Triple:
    return a[0] - b[0], a[1] - b[1], a[2] - b[2]


def _further(at: Triple, way: Triple, far: float) -> Triple:
    return at[0] + far * way[0], at[1] + far * way[1], at[2] + far * way[2]


def _line(at: Triple, way: Triple) -> str:
    """A line that goes on for ever, so it has no start and no direction."""
    lead = next(it for it in way if abs(it) > 5e-5)
    if lead < 0:
        way = (-way[0], -way[1], -way[2])
    along, axis = _along(way)
    if axis is not None:
        return f"{along} {numbers(it for i, it in enumerate(at) if i != axis)}"
    far = _dot(at, way)
    return f"{along} {numbers(a - far * w for a, w in zip(at, way, strict=True))}"


def _name_face(face: TopoDS_Face) -> list[str]:
    """What the surface is and where, and the same with the middle and size of the face.
    One that has no simple surface only has the second."""
    found = GProp_GProps()
    BRepGProp.SurfaceProperties_s(face, found)
    middle, size = _triple(found.CentreOfMass()), number_text(found.Mass())
    where = f"at {numbers(middle)} size {size}"
    surface = _name_surface(face)
    return [surface, f"{surface} {where}"] if surface else [f"curved {where}"]


def _name_surface(face: TopoDS_Face) -> str | None:
    surface = BRepAdaptor_Surface(face, True)
    kind = surface.GetType()
    across = (surface.FirstUParameter() + surface.LastUParameter()) / 2
    up = (surface.FirstVParameter() + surface.LastVParameter()) / 2
    if not all(map(math.isfinite, (across, up))) or max(abs(across), abs(up)) > 1e50:
        across = up = 0.0
    place, along_u, along_v = gp_Pnt(), gp_Vec(), gp_Vec()
    surface.D1(across, up, place, along_u, along_v)
    facing = _triple(along_u.Crossed(along_v))
    if face.Orientation() == TopAbs_Orientation.TopAbs_REVERSED:
        facing = (-facing[0], -facing[1], -facing[2])
    at = _triple(place)

    def outward(middle: Triple) -> bool:
        return _dot(facing, _minus(at, middle)) > 0

    match kind:
        case Surface.GeomAbs_Plane:
            size = math.hypot(*facing)
            way = (facing[0] / size, facing[1] / size, facing[2] / size)
            along, axis = _along(way)
            far = _dot(at, way) if axis is None else at[axis]
            return f"flat {along} {number_text(far)}"
        case Surface.GeomAbs_Cylinder:
            round_one = surface.Cylinder()
            middle, way = _axis(round_one.Axis())
            far = _dot(_minus(at, middle), way)
            beside = _further(middle, way, far)
            word = "round" if outward(beside) else "hole"
            width = number_text(2 * round_one.Radius())
            return f"{word} {_line(middle, way)} d {width}"
        case Surface.GeomAbs_Cone:
            cone = surface.Cone()
            tip = _triple(cone.Apex())
            _, way = _axis(cone.Axis())
            far = _dot(_minus(at, tip), way)
            if far < 0:  # It says which way the cone gets wider.
                way, far = (-way[0], -way[1], -way[2]), -far
            beside = _further(tip, way, far)
            word = "cone" if outward(beside) else "inner cone"
            angle = number_text(abs(math.degrees(cone.SemiAngle())))
            return f"{word} {_along(way)[0]} {numbers(tip)} a {angle}"
        case Surface.GeomAbs_Sphere:
            ball = surface.Sphere()
            middle = _triple(ball.Location())
            word = "ball" if outward(middle) else "inner ball"
            return f"{word} {numbers(middle)} d {number_text(2 * ball.Radius())}"
        case Surface.GeomAbs_Torus:
            ring = surface.Torus()
            middle, way = _axis(ring.Axis())
            spoke = surface.Value(across, 0.0), surface.Value(across, math.pi)
            start, end = map(_triple, spoke)
            tube = _further(start, _minus(end, start), 0.5)
            word = "ring" if outward(tube) else "inner ring"
            lead = next(it for it in way if abs(it) > 5e-5)
            if lead < 0:
                way = (-way[0], -way[1], -way[2])
            sizes = numbers((2 * ring.MajorRadius(), 2 * ring.MinorRadius()))
            return f"{word} {_along(way)[0]} {numbers(middle)} d {sizes}"
        case _:
            return None


def _axis(axis: gp_Ax1) -> tuple[Triple, Triple]:
    way: gp_Dir = axis.Direction()
    return _triple(axis.Location()), _triple(way)


def _name_edge(edge: TopoDS.TopoDS_Edge) -> str | None:
    if BRep_Tool.Degenerated_s(edge):
        return None
    found = GProp_GProps()
    BRepGProp.LinearProperties_s(edge, found)
    size = number_text(found.Mass())
    return f"edge at {numbers(_triple(found.CentreOfMass()))} size {size}"


def _give_keys(found: Sequence[Found]) -> None:
    """Those that share a name are told apart by where they are, and by how big they are
    or what shape they have if that isn't enough. Not by their order, as that can be
    another one next time."""
    counts = Counter(one.name for one in found)
    placed: list[tuple[Found, str]] = []
    for one in found:
        if counts[one.name] == 1:
            one.key = one.name
            continue
        props = GProp_GProps()
        BRepGProp.VolumeProperties_s(one.shape, props)
        one.key = f"{one.name} at {numbers(_triple(props.CentreOfMass()))}"
        placed.append((one, f"{one.key} size {number_text(props.Mass())}"))
    counts = Counter(one.key for one in found)
    for one, longer in placed:
        if counts[one.key] > 1:
            one.key = longer
    counts = Counter(one.key for one in found)
    for one, _ in placed:
        if counts[one.key] > 1:
            faces = sorted(
                _name_face(TopoDS.Face(it))[-1] for it in each(one.shape, FACE)
            )
            shape = sha256("\n".join(faces).encode()).hexdigest()[:8]
            one.key = f"{one.key} shape {shape}"
    seen = Counter[str]()
    for one in found:  # These are the same in every way.
        seen[one.key] += 1
        if seen[one.key] > 1:
            one.key = f"{one.key} again {seen[one.key] - 1}"


# Talking to `importing.py`


def main() -> None:
    jobs = sys.stdin.buffer
    # Open CASCADE prints what it does, and that mustn't get between the replies.
    replies = os.fdopen(os.dup(1), "wb")
    nowhere = os.open(os.devnull, os.O_WRONLY)
    os.dup2(nowhere, 1)
    messenger = Message.DefaultMessenger_s()
    for printer in list(messenger.Printers()):
        messenger.RemovePrinter(printer)
    send(replies, {"pid": os.getpid()}, b"")  # ready
    with open(os.devnull, "w") as silent:
        while line := jobs.readline():
            job = json.loads(line)
            data = jobs.read(job["size"])
            # `helper.py` stops it when it has worked for too long. This is for when
            # nobody waits for it any more, and stops it from outside Python.
            faulthandler.dump_traceback_later(job["seconds"], exit=True, file=silent)
            reply, data = _answer(data)
            faulthandler.cancel_dump_traceback_later()
            send(replies, reply, data)


def _answer(data: bytes) -> tuple[Reply, bytes]:
    try:
        reply, whole = read(data)
        return reply, BinTools.Write_s(whole)
    except Failed as failure:
        return failure.reply, b""
    except Exception as error:
        return {"why": "unreadable", "error": str(error)}, b""


def send(stream: BinaryIO, header: Reply, data: bytes) -> None:
    stream.write(json.dumps({**header, "size": len(data)}).encode() + b"\n" + data)
    stream.flush()


if __name__ == "__main__":
    main()
