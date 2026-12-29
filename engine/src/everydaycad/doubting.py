"""Notices when Open CASCADE joins or cuts solids wrongly.

It can lose its way where a curved side crosses a face, and then give a solid that looks
sound but has the wrong size. It always had a warning ready where that was found, so
only a result with one is measured. That way, looking costs nothing for all the others.
See "Cuts that go wrong" in `docs/engine-findings.md`.
"""

from collections.abc import Sequence

from build123d import Compound, Solid
from nanocct import TopoDS
from nanocct.BOPAlgo import (
    BOPAlgo_AlertUnableToOrientTheShape,
    BOPAlgo_BOP,
    BOPAlgo_Operation,
)
from nanocct.BRepAlgoAPI import BRepAlgoAPI_BooleanOperation, BRepAlgoAPI_Splitter
from nanocct.Message import Message_Gravity
from nanocct.TopAbs import TopAbs_ShapeEnum

HARMLESS = BOPAlgo_AlertUnableToOrientTheShape
"""Common with whole balls and rounded corners. It never came with a wrong result."""

type Volumes = Sequence[Solid | Compound]


class WrongResult(RuntimeError):
    """Open CASCADE gave a solid, but not the right one."""

    def __init__(self) -> None:
        super().__init__("it can't work out where the solids meet")


def is_doubtful(work: BRepAlgoAPI_BooleanOperation | BRepAlgoAPI_Splitter) -> bool:
    if not work.HasWarnings():
        return False
    warnings = work.GetReport().GetAlerts(Message_Gravity.Message_Warning)
    return not all(isinstance(it, HARMLESS) for it in warnings)


def check(work: BRepAlgoAPI_BooleanOperation, first: Volumes, others: Volumes) -> None:
    """Raises `WrongResult` if it went wrong."""
    if is_doubtful(work) and not _adds_up(work, first, others):
        raise WrongResult


def check_split(work: BRepAlgoAPI_Splitter, whole: Solid | Compound) -> None:
    """The same for a solid that was only split."""
    from everydaycad.measure import volume

    if is_doubtful(work):
        size = volume(whole)
        if abs(volume(_compound(work.Shape())) - size) > 1e-3 + 1e-5 * size:
            raise WrongResult


def _adds_up(
    work: BRepAlgoAPI_BooleanOperation, first: Volumes, others: Volumes
) -> bool:
    """Whether what is only in the first, only in the others and in both have the volume
    together that they should. They are made from what is known already about where the
    solids meet, which takes far less time than a new cut."""
    from everydaycad.measure import is_simple, volume

    def piece(operation: BOPAlgo_Operation) -> float:
        builder = BOPAlgo_BOP()
        for it in first:
            builder.AddArgument(it.wrapped)
        for it in others:
            builder.AddTool(it.wrapped)
        builder.SetOperation(operation)
        builder.SetNonDestructive(True)
        builder.PerformWithFiller(work.DSFiller())
        return 0.0 if builder.HasErrors() else volume(_compound(builder.Shape()))

    both = piece(BOPAlgo_Operation.BOPAlgo_COMMON)
    is_cut = work.Operation() == BOPAlgo_Operation.BOPAlgo_CUT
    if is_cut and not both:
        # That fits together, but a whole hole was lost this way.
        return False
    left = piece(BOPAlgo_Operation.BOPAlgo_CUT)
    more = piece(BOPAlgo_Operation.BOPAlgo_CUT21)
    size, added = sum(map(volume, first)), sum(map(volume, others))
    # A big part with curves is only measured this well.
    near = 1e-7 if all(map(is_simple, first)) else 1e-5
    if abs(left + both - size) > 1e-3 + near * size + 1e-5 * added:
        return False
    # Several others can overlap, so only one is sure to have this much.
    if len(others) == 1 and abs(more + both - added) > 1e-3 + 2e-5 * added:
        return False
    if work.Operation() != BOPAlgo_Operation.BOPAlgo_FUSE:
        return True
    whole = left + both + more
    return abs(volume(_compound(work.Shape())) - whole) <= 1e-3 + near * whole


def _compound(shape: TopoDS.TopoDS_Shape) -> Compound:
    if shape.ShapeType() == TopAbs_ShapeEnum.TopAbs_COMPOUND:
        return Compound(TopoDS.Compound(shape))
    # Just the solid itself, if nothing splits it.
    return Compound(children=[Solid(TopoDS.Solid(shape))])
