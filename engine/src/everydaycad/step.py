"""Writes parts as one STEP file, with their exact solids.

Every part is a product with its name, and its own id from the file. Several parts sit
together in one assembly. Sizes are in millimeters.

Open CASCADE writes the shapes and colors. It leaves out the material of a part in
several pieces, so materials are added here, in the same place that it uses for others.

It can't write every name. It cuts long ones in the middle of a letter, and leaves in
what means something else in STEP. So it only gets a short word for each, and the real
names replace those in the finished text.
"""

import re
from collections.abc import Sequence
from dataclasses import dataclass

from build123d import Compound, Solid
from nanocct.APIHeaderSection import APIHeaderSection_MakeHeader
from nanocct.BRepBuilderAPI import BRepBuilderAPI_Transform
from nanocct.IFSelect import IFSelect_ReturnStatus
from nanocct.Interface import Interface_Static
from nanocct.Message import Message, Message_Gravity
from nanocct.NCollection import (
    NCollection_HArray1__Handle_StepRepr_RepresentationItem as Items,
)
from nanocct.Quantity import (
    Quantity_Color,
    Quantity_ColorRGBA,
    Quantity_TypeOfColor,
)
from nanocct.STEPCAFControl import STEPCAFControl_Writer
from nanocct.STEPControl import STEPControl_StepModelType
from nanocct.StepData import StepData_StepModel
from nanocct.StepRepr import (
    StepRepr_CharacterizedDefinition,
    StepRepr_DescriptiveRepresentationItem,
    StepRepr_NextAssemblyUsageOccurrence,
    StepRepr_PropertyDefinition,
    StepRepr_PropertyDefinitionRepresentation,
    StepRepr_Representation,
    StepRepr_RepresentationContext,
    StepRepr_RepresentedDefinition,
)
from nanocct.StepShape import (
    StepShape_ManifoldSolidBrep,
    StepShape_ShapeDefinitionRepresentation,
)
from nanocct.TCollection import TCollection_ExtendedString, TCollection_HAsciiString
from nanocct.TDataStd import TDataStd_Name
from nanocct.TDocStd import TDocStd_Document
from nanocct.TopLoc import TopLoc_Location
from nanocct.TopoDS import TopoDS_Shape
from nanocct.XCAFApp import XCAFApp_Application
from nanocct.XCAFDoc import XCAFDoc_ColorType, XCAFDoc_DocumentTool

from everydaycad.looks import screen_color
from everydaycad.materials import Look


@dataclass(frozen=True)
class StepPart:
    id: str
    name: str
    material: str | None
    """None if nobody chose one."""
    look: Look
    shape: Solid | Compound


def to_step(name: str, parts: Sequence[StepPart]) -> bytes:
    """`name` is what to call the parts together."""
    # Otherwise it prints pages about what it does.
    for printer in Message.DefaultMessenger_s().Printers():
        printer.SetTraceLevel(Message_Gravity.Message_Fail)

    document = TDocStd_Document(TCollection_ExtendedString("XmlOcaf"))
    XCAFApp_Application.GetApplication_s().InitDocument(document)
    XCAFDoc_DocumentTool.SetLengthUnit_s(document, 0.001)  # what 1 is, in meters
    shapes = XCAFDoc_DocumentTool.ShapeTool_s(document.Main())
    shapes.SetAutoNaming_s(False)
    colors = XCAFDoc_DocumentTool.ColorTool_s(document.Main())

    # They go by their number at first, as two parts can have the same name.
    whole = shapes.NewShape() if len(parts) > 1 else None
    if whole:
        TDataStd_Name.Set_s(whole, TCollection_ExtendedString("whole"))
    for number, part in enumerate(parts):
        called = TCollection_ExtendedString(str(number))
        label = shapes.AddShape(_in_place(part.shape), False)
        colors.SetColor(label, _color(part.look), XCAFDoc_ColorType.XCAFDoc_ColorSurf)
        TDataStd_Name.Set_s(label, called)
        if whole:
            place = shapes.AddComponent(whole, label, TopLoc_Location())
            TDataStd_Name.Set_s(place, called)
    if whole:
        shapes.UpdateAssemblies()

    writer = STEPCAFControl_Writer()
    writer.SetNameMode(True)
    writer.SetColorMode(True)
    writer.SetMaterialMode(False)
    # These are for the whole process, so something else may have changed them.
    Interface_Static.SetCVal_s("write.step.unit", "MM")
    Interface_Static.SetCVal_s("write.step.schema", "AP214IS")
    if not writer.Transfer(document, STEPControl_StepModelType.STEPControl_AsIs):
        raise RuntimeError("Open CASCADE couldn't put the parts in a STEP file")
    model = writer.Writer().Model()
    details = _Details(model, name, parts)
    details.add()
    status, text = writer.WriteStream()
    if status != IFSelect_ReturnStatus.IFSelect_RetDone:
        raise RuntimeError("Open CASCADE couldn't write the STEP file")
    return details.with_names(text).encode("ascii")


class _Details:
    """Puts names, ids and materials in a STEP file that has the shapes."""

    def __init__(
        self, model: StepData_StepModel, name: str, parts: Sequence[StepPart]
    ) -> None:
        self._model = model
        self._name = name
        self._parts = parts
        self._names: list[str] = []

    def _word(self, name: str) -> TCollection_HAsciiString:
        """Stands for a name until the text is there."""
        self._names.append(name)
        return _text(f"NAME-{len(self._names) - 1}-")

    def with_names(self, text: str) -> str:
        text, count = re.subn(
            r"NAME-(\d+)-", lambda found: _in_step(self._names[int(found[1])]), text
        )
        if count < len(self._names):
            raise RuntimeError("Open CASCADE left a name out of the STEP file")
        return text

    def add(self) -> None:
        self._head()
        found = 0
        for entity in [
            self._model.Entity(i) for i in range(1, self._model.NbEntities() + 1)
        ]:
            if isinstance(entity, StepRepr_NextAssemblyUsageOccurrence):
                entity.SetName(self._word(self._parts[int(_read(entity.Name()))].name))
            elif isinstance(entity, StepShape_ShapeDefinitionRepresentation):
                found += self._product(entity)
        if found != len(self._parts):
            raise RuntimeError("Open CASCADE left a part out of the STEP file")

    def _head(self) -> None:
        head = APIHeaderSection_MakeHeader(self._model)
        head.SetName(self._word(self._name))
        head.SetOriginatingSystem(_text("EverydayCAD"))
        for blank in (head.SetAuthorValue, head.SetOrganizationValue):
            blank(1, _text(""))
        head.SetAuthorisation(_text(""))

    def _product(self, entity: StepShape_ShapeDefinitionRepresentation) -> bool:
        """Whether this is the shape of a part, and not of all together."""
        shape = entity.Definition().PropertyDefinition()
        # Where a part sits in the assembly has a shape too, without a product.
        definition = shape.Definition().ProductDefinition() if shape else None
        if not definition:
            return False
        product = definition.Formation().OfProduct()
        called = _read(product.Name())
        if called == "whole":
            product.SetName(self._word(self._name))
            product.SetId(_text("document"))
            return False
        part = self._parts[int(called)]
        product.SetName(self._word(part.name))
        product.SetId(self._word(f"parts/{part.id}"))
        content = entity.UsedRepresentation()
        context = content.ContextOfItems()
        for item in (content.ItemsValue(i + 1) for i in range(content.NbItems())):
            if isinstance(item, StepShape_ManifoldSolidBrep):
                item.SetName(self._word(part.name))
        if part.material:
            owner = StepRepr_CharacterizedDefinition()
            owner.SetValue(definition)
            self._material(part.material, owner, context)
        return True

    def _material(
        self,
        name: str,
        owner: StepRepr_CharacterizedDefinition,
        context: StepRepr_RepresentationContext,
    ) -> None:
        called = StepRepr_DescriptiveRepresentationItem()
        called.Init(self._word(name), _text(""))
        items = Items(1, 1)
        items.SetValue(1, called)
        content = StepRepr_Representation()
        content.Init(_text("material name"), items, context)
        about = StepRepr_PropertyDefinition()
        about.Init(_text("material property"), True, _text("material name"), owner)
        defined = StepRepr_RepresentedDefinition()
        defined.SetValue(about)
        both = StepRepr_PropertyDefinitionRepresentation()
        both.Init(defined, content)
        self._model.AddWithRefs(both)


def _in_place(shape: Solid | Compound) -> TopoDS_Shape:
    """The shape where it is, without a location of its own. With one, it would become
    an assembly around a part without a name or a color."""
    whole = shape.wrapped
    if whole.Location().IsIdentity():
        return whole
    move = whole.Location().Transformation()
    still = whole.Located(TopLoc_Location())
    return BRepBuilderAPI_Transform(still, move, True).Shape()


def _color(look: Look) -> Quantity_ColorRGBA:
    """Other CAD programs show a color as it is, like Shaded."""
    red, green, blue = screen_color(look.shaded).tolist()
    color = Quantity_Color(red, green, blue, Quantity_TypeOfColor.Quantity_TOC_sRGB)
    return Quantity_ColorRGBA(color, look.opacity)


def _text(text: str) -> TCollection_HAsciiString:
    return TCollection_HAsciiString(text)


def _read(text: TCollection_HAsciiString) -> str:
    return text.ToCString()


def _in_step(name: str) -> str:
    """A name as STEP writes it between quotes. It has its own way for other letters.
    Quotes and comment marks go that way too, as Open CASCADE can't read a file with a
    name like "Plate (5')" otherwise."""

    def code(found: re.Match[str]) -> str:
        letters = found[0]
        if letters == "\\":
            return letters * 2
        if max(letters) > "\uffff":
            return f"\\X4\\{letters.encode('utf-32-be').hex().upper()}\\X0\\"
        return f"\\X2\\{letters.encode('utf-16-be').hex().upper()}\\X0\\"

    return re.sub(r"\\|[^ -~]+|'|/\*|\*/", code, name)
