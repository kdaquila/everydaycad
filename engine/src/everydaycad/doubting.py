"""Notices when Open CASCADE joins or cuts solids wrongly.

It can lose its way where a curved side crosses a face, and then give a solid that looks
sound but has the wrong size. Wherever that was found, it either had a warning ready or
left a corner loose. Looking for those takes next to no time, and measuring is slow, so
only a result with one of them is measured.
See "Cuts that go wrong" in `docs/engine-findings.md`.
"""

from collections.abc import Sequence

from build123d import Compound, Solid, Vector
from nanocct import TopoDS
from nanocct.BOPAlgo import (
    BOPAlgo_AlertUnableToOrientTheShape,
    BOPAlgo_BOP,
    BOPAlgo_Operation,
)
from nanocct.BRep import BRep_Tool
from nanocct.BRepAlgoAPI import BRepAlgoAPI_BooleanOperation, BRepAlgoAPI_Splitter
from nanocct.Message import Message_Gravity
from nanocct.ShapeAnalysis import ShapeAnalysis_ShapeTolerance
from nanocct.TopAbs import TopAbs_ShapeEnum

HARMLESS = BOPAlgo_AlertUnableToOrientTheShape
"""Common with whole balls and rounded corners. It never came with a wrong result."""

LOOSE = 0.01
"""mm. No cut was found wrong in which all corners are known better than this."""

NEAR = 1e-6
"""mm. Corners this near to each other are the same one."""

type Volumes = Sequence[Solid | Compound]


class WrongResult(RuntimeError):
    """Open CASCADE gave a solid, but not the right one."""

    def __init__(self) -> None:
        super().__init__("it can't work out where the solids meet")


def is_doubtful(
    work: BRepAlgoAPI_BooleanOperation | BRepAlgoAPI_Splitter, given: Volumes
) -> bool:
    """Whether what came of the `given` solids has to be measured."""
    if work.HasWarnings():
        warnings = work.GetReport().GetAlerts(Message_Gravity.Message_Warning)
        if not all(isinstance(it, HARMLESS) for it in warnings):
            return True
    # No corner is better known than its edges, so those needn't be looked at.
    corner = TopAbs_ShapeEnum.TopAbs_VERTEX
    if ShapeAnalysis_ShapeTolerance().Tolerance(work.Shape(), 1, corner) <= LOOSE:
        return False
    # An imported part can have loose corners of its own, and so can an earlier cut.
    old = [it for solid in given for it in _loose_corners(solid)]
    return any(
        not any((at - was).length < NEAR and off < 1.01 * most for was, most in old)
        for at, off in _loose_corners(_compound(work.Shape()))
    )


def _loose_corners(shape: Solid | Compound) -> list[tuple[Vector, float]]:
    """Where they are, and by how much."""
    found = ((it, BRep_Tool.Tolerance_s(it.wrapped)) for it in shape.vertices())
    return [(Vector(it), off) for it, off in found if off > LOOSE]


def check(work: BRepAlgoAPI_BooleanOperation, first: Volumes, others: Volumes) -> None:
    """Raises `WrongResult` if it went wrong."""
    if is_doubtful(work, [*first, *others]) and not _adds_up(work, first, others):
        raise WrongResult


def check_split(work: BRepAlgoAPI_Splitter, whole: Solid | Compound) -> None:
    """The same for a solid that was only split."""
    from everydaycad.measure import volume

    if is_doubtful(work, [whole]):
        size = volume(whole)
        if abs(volume(_compound(work.Shape())) - size) > 1e-3 + 1e-5 * size:
            raise WrongResult


def _adds_up(
    work: BRepAlgoAPI_BooleanOperation, first: Volumes, others: Volumes
) -> bool:
    """Whether its volume is what it has to be, by what the solids have in common. That
    is made from what is known already about where they meet, which takes far less time
    than a new cut. The most time goes into measuring, so it does as little as it can.
    """
    from everydaycad.measure import NotMeasured, is_simple, volume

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

    def others_do() -> bool:
        """Whether what is in the first and what is not are all of the other one."""
        more = piece(BOPAlgo_Operation.BOPAlgo_CUT21)
        return abs(more + both - added) <= 1e-3 + 2e-5 * added

    try:
        both = piece(BOPAlgo_Operation.BOPAlgo_COMMON)
        added = sum(map(volume, others))
    except NotMeasured:
        return False
    operation = work.Operation()
    if operation == BOPAlgo_Operation.BOPAlgo_CUT and not both:
        # That fits together, but a whole hole was lost this way.
        return False
    try:
        size = sum(map(volume, first))
        if operation != BOPAlgo_Operation.BOPAlgo_FUSE:
            made, want = piece(BOPAlgo_Operation.BOPAlgo_CUT), size - both
        else:
            made = volume(_compound(work.Shape()))
            # Several others can overlap, so what they add isn't known without this.
            is_one = len(others) == 1
            more = added - both if is_one else piece(BOPAlgo_Operation.BOPAlgo_CUT21)
            want = size + more
    except NotMeasured:
        # The part can have a face like that far from here, and nothing is wrong then.
        try:
            return len(others) == 1 and others_do()
        except NotMeasured:
            return False
    # A big part with curves is only measured this well.
    near = 1e-7 if all(map(is_simple, first)) else 1e-5
    return abs(made - want) <= 1e-3 + near * size + 1e-5 * added


def _compound(shape: TopoDS.TopoDS_Shape) -> Compound:
    if shape.ShapeType() == TopAbs_ShapeEnum.TopAbs_COMPOUND:
        return Compound(TopoDS.Compound(shape))
    # Just the solid itself, if nothing splits it.
    return Compound(children=[Solid(TopoDS.Solid(shape))])
