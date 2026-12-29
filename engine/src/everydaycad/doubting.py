"""Notices when Open CASCADE joins or cuts solids wrongly.

It can lose its way where a curved side crosses a face, and then give a solid that looks
sound but has the wrong size. Wherever that was found, it either had a warning ready or
left a corner loose. Looking for those takes next to no time, and measuring is slow, so
only a result with one of them is measured.
See "Cuts that go wrong" in `docs/engine-findings.md`.
"""

from collections.abc import Sequence

from build123d import Compound, Face, GeomType, Solid, Vector
from nanocct import TopoDS
from nanocct.BOPAlgo import (
    BOPAlgo_AlertUnableToOrientTheShape,
    BOPAlgo_BOP,
    BOPAlgo_Operation,
)
from nanocct.BRep import BRep_Tool
from nanocct.BRepAlgoAPI import BRepAlgoAPI_BooleanOperation, BRepAlgoAPI_Splitter
from nanocct.BRepClass3d import BRepClass3d_SolidClassifier
from nanocct.Message import Message_Gravity
from nanocct.ShapeAnalysis import ShapeAnalysis_ShapeTolerance
from nanocct.TopAbs import TopAbs_ShapeEnum, TopAbs_State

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


def check_split(work: BRepAlgoAPI_Splitter, whole: Solid | Compound, by: Face) -> None:
    """The same for a solid that was only split by a face."""
    from everydaycad.measure import volume

    if is_doubtful(work, [whole]):
        size = volume(whole)
        made = _compound(work.Shape())
        if abs(volume(made) - size) > 1e-3 + 1e-5 * size:
            raise WrongResult
        if len(made.solids()) == 1 and _runs_through(whole, by):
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
    if not both and _share_room(first, others):
        # That fits together, but a whole hole was lost this way.
        return False
    operation = work.Operation()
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
        # A big part with curves is only measured this well.
        is_exact = all(map(is_simple, first))
        near = 1e-7 if is_exact else 1e-5
        off = abs(made - want)
        if off <= 1e-3 + near * size + 1e-5 * added:
            return True
        # Some thin walls that follow a curve are only measured this well.
        is_near = not is_exact and off <= 5e-5 * size
        return is_near and len(others) == 1 and others_do()
    except NotMeasured:
        # The part can have a face like that far from here, and nothing is wrong then.
        try:
            return len(others) == 1 and others_do()
        except NotMeasured:
            return False


def _runs_through(whole: Solid | Compound, face: Face) -> bool:
    """Whether a flat face that is wide enough has some of a solid on both sides."""
    if face.geom_type != GeomType.PLANE:
        return False
    at, out = face.center(), face.normal_at()
    sides = [(corner.center() - at).dot(out) for corner in whole.vertices()]
    return min(sides) < -LOOSE and max(sides) > LOOSE


def _share_room(first: Volumes, others: Volumes) -> bool:
    """Whether an edge of one runs through the inside of another. This is worked out
    without Open CASCADE's cuts, for when those find nothing in common."""
    ones = [solid for it in first for solid in it.solids()]
    rest = [solid for it in others for solid in it.solids()]
    places = [k / 8 for k in range(1, 8)]
    for these, those in ((ones, rest), (rest, ones)):
        spots = [edge @ at for it in these for edge in it.edges() for at in places]
        for solid in those:
            box = solid.bounding_box()
            inside = BRepClass3d_SolidClassifier(solid.wrapped)
            for spot in spots:
                if all(
                    a < b < c for a, b, c in zip(box.min, spot, box.max, strict=True)
                ):
                    inside.Perform(spot.to_pnt(), LOOSE)
                    if inside.State() == TopAbs_State.TopAbs_IN:
                        return True
    return False


def _compound(shape: TopoDS.TopoDS_Shape) -> Compound:
    if shape.ShapeType() == TopAbs_ShapeEnum.TopAbs_COMPOUND:
        return Compound(TopoDS.Compound(shape))
    # Just the solid itself, if nothing splits it.
    return Compound(children=[Solid(TopoDS.Solid(shape))])
