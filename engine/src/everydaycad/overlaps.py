"""Finds where parts take up the same space, from the exact shapes."""

from collections.abc import Mapping
from dataclasses import dataclass, field
from itertools import combinations
from typing import Any, override

from build123d import BoundBox, Compound, Shape, Solid
from nanocct import TopoDS
from nanocct.BRepAlgoAPI import BRepAlgoAPI_BooleanOperation, BRepAlgoAPI_Common
from nanocct.NCollection import NCollection_List

from everydaycad.doubting import WrongResult, check
from everydaycad.measure import Place, tidy, triple, volume

TOO_SMALL = 1e-6  # cubic mm. Less than this is only rounding error.


@dataclass(frozen=True)
class Overlap:
    """One place where two parts take up the same space."""

    parts: tuple[str, str]
    """Their ids."""
    volume: float
    """In cubic mm."""
    center: Place
    """The middle of its box."""
    size: Place
    """Its box in x, y and z."""
    exact: Solid = field(repr=False, compare=False)
    """The space they share, as a build123d solid."""

    @override
    def __str__(self) -> str:
        a, b = self.parts
        x, y, z = (f"{value:g}" for value in self.center)
        size = " x ".join(f"{value:g}" for value in self.size)
        space = f"{self.volume:g} cubic mm"
        return f"{a} and {b} overlap by {space}, {size} mm, around ({x}, {y}, {z})."


def find_overlaps(parts: Mapping[str, Solid | Compound]) -> list[Overlap]:
    """Every place where two of these overlap, biggest first. Touching isn't one."""
    boxes = {id: part.bounding_box() for id, part in parts.items()}
    found = [
        _overlap((a, b), solid)
        for a, b in combinations(parts, 2)
        if meet(boxes[a], boxes[b])
        for solid in _shared(a, parts[a], b, parts[b])
    ]
    found = [each for each in found if each.volume > TOO_SMALL]
    return sorted(found, key=lambda each: -each.volume)


def meet(a: BoundBox, b: BoundBox) -> bool:
    """Whether two boxes touch. If not, there is no need for the slow way."""
    near = 1e-6
    return all(
        low <= high + near
        for low, high in (
            *zip(a.min, b.max, strict=True),
            *zip(b.min, a.max, strict=True),
        )
    )


def _shared(
    a: str, first: Solid | Compound, b: str, second: Solid | Compound
) -> list[Solid]:
    work = BRepAlgoAPI_Common()
    result = run(work, first, second)
    if result is None:
        raise RuntimeError(f'Open CASCADE couldn\'t compare "{a}" with "{b}".')
    try:
        check(work, [first], [second])
    except WrongResult as error:
        message = (
            f'Open CASCADE can\'t work out how much "{a}" and "{b}" overlap. If one '
        )
        message += "of them has slanted sides, change their taper, widths or size a "
        raise RuntimeError(f"{message}little.") from error
    return list(result.solids())


def run(
    work: BRepAlgoAPI_BooleanOperation, first: Shape[Any], second: Shape[Any]
) -> Compound | None:
    """Carry out a step on two shapes. None if Open CASCADE can't."""
    for give, shape in ((work.SetArguments, first), (work.SetTools, second)):
        shapes = NCollection_List[TopoDS.TopoDS_Shape]()
        shapes.Append(shape.wrapped)
        give(shapes)
    work.Build()
    if not work.IsDone() or work.HasErrors():
        return None
    return Compound(TopoDS.Compound(work.Shape()))


def _overlap(parts: tuple[str, str], solid: Solid) -> Overlap:
    box = solid.bounding_box()
    return Overlap(
        parts, tidy(volume(solid)), triple(box.center()), triple(box.size), solid
    )
