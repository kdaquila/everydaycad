"""Cuts and joins that Open CASCADE gets wrong without an error.

See "Cuts that go wrong" in `docs/engine-findings.md`.
"""

from pathlib import Path
from typing import Any

import pytest
from build123d import Box, Cylinder, Pos, Solid, Sphere
from nanocct.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from nanocct.ShapeFix import ShapeFix_ShapeTolerance
from nanocct.TopAbs import TopAbs_ShapeEnum

import everydaycad as ecad
from everydaycad import doubting, measure
from everydaycad.api import Part, Sketch
from everydaycad.doubting import check, is_doubtful
from everydaycad.measure import volume
from everydaycad.naming import carry_out, list_of

HIGH = 8
FULL = 80 * 80 * HIGH


def free(x: float, y: float, **handles: tuple[float, float]) -> ecad.PathPoint:
    return ecad.PathPoint(x, y, type="free", **handles)


# Each has a taper with which Open CASCADE gets the cut wrong by itself. That comes from
# the very short handles. They have as few curves as they can, as each takes time.
# 93 mm3 too little is taken away.
LOOSE = [
    free(20.8, -1.3, ahead=(0.3, 3.3), behind=(-0.03, -0.02)),
    (-13.7, 12.9),
    (-18.7, -15),
]
# Nothing at all, and it said that the cut misses the part.
LOST = [
    free(24.6, 5.4, ahead=(-1.2, 1.5), behind=(-0.04, -0.02)),
    (-18.4, 9.9),
    (-25.1, -11.5),
]
# 354 mm3 too much. Nothing smaller was found that does this, so only one test has it.
WIDE = [
    (29.15, 3.08),
    free(18.56, 19.87, ahead=(-1.83, 2.73), behind=(2.5, -0.03)),
    (-15.66, 17.07),
    free(-25.98, -4.66, ahead=(0.01, -0.02), behind=(-3.23, 1.94)),
    free(-8.7, -17.35, ahead=(2.68, -0.26), behind=(-5.73, 4.44)),
    free(17.99, -19.34, ahead=(3.81, 0.6), behind=(0.65, -8.75)),
]
# How big they are by themselves, pushed 8 mm with those tapers and measured. Working
# this out in each test takes most of its time.
LOOSE_SIZE = 4982.657
LOST_SIZE = 4490.757


def plate(wide: float = 80) -> tuple[ecad.Model, Part]:
    model = ecad.new("Test")
    part = model.add_part("Plate")
    base = part.add_sketch("Base")
    base.rectangle(wide, 80, at=(-40, -40))
    part.extrude(base, HIGH, name="Plate")
    return model, part


def outline(part: Part, points: Any, on: Any) -> Sketch:
    sketch = part.add_sketch("Outline", on=on)
    sketch.path(points, closed=True)
    return sketch


def size(part: Part) -> float:
    built = part._model.rebuild()
    assert [str(problem) for problem in built.problems] == []
    solid = built.parts[part.id]
    assert solid.raw.is_valid and all(solid.names.values())
    return volume(solid.shape)


def test_a_slanted_cut_through_a_plate_takes_away_the_right_amount():
    _, part = plate()
    cut = part.cut(outline(part, LOOSE, "plate/top"), HIGH + 3, taper=-9)
    assert size(part) == pytest.approx(FULL - LOOSE_SIZE, abs=0.05)
    # Its sides are called what they always were.
    assert part.face(cut.side("s1")).area > 0


def test_from_a_sketch_above_the_plate():
    """It goes past the plate on both sides then."""
    _, part = plate()
    above = part.add_plane("Above", "plate/top", offset=5)
    part.cut(outline(part, LOOSE, above), 5 + HIGH + 2, taper=-9, reverse=True)
    want = 8698.869 - 2979.366  # by itself, 13 and 5 mm long
    assert size(part) == pytest.approx(FULL - want, abs=0.05)


def test_copies_of_such_a_cut():
    _, part = plate(160)
    cut = part.cut(outline(part, LOOSE, "plate/top"), taper=-9)
    # The third one is beside the plate.
    part.array_line(cut, count=3, by=(80, 0, 0))
    want = 2 * (FULL - LOOSE_SIZE)
    assert size(part) == pytest.approx(want, abs=0.1)


def test_the_mirror_image_of_such_a_cut():
    _, part = plate(160)
    cut = part.cut(outline(part, LOST, "plate/top"), taper=-8)
    part.mirror(part.add_plane("Middle", "YZ", offset=40), [cut])
    want = 2 * (FULL - LOST_SIZE)
    assert size(part) == pytest.approx(want, abs=0.1)


def test_beside_blocks_that_are_higher_and_lower():
    _, part = plate()
    for side in ("plate/top", "plate/bottom"):
        block = part.add_sketch("Block", on=side)
        block.rectangle(8, 8, at=(30, 30))
        part.extrude(block, 6)
    part.cut(outline(part, LOST, "plate/top"), taper=-8)
    want = FULL - LOST_SIZE + 2 * 8 * 8 * 6
    assert size(part) == pytest.approx(want, abs=0.05)


@pytest.mark.parametrize(("points", "taper"), [(WIDE, -4.87), (LOST, -8)])
def test_a_wrong_overlap_is_never_given(points: Any, taper: float):
    model, part = plate()
    tool = model.add_part("Tool")
    tool.extrude(outline(tool, points, "XY"), HIGH + 3, taper=taper)
    with pytest.raises(RuntimeError, match='how much "plate" and "tool" overlap'):
        model.overlaps()
    if points is LOST:
        part.combine(tool, "intersect")
        [problem] = model.problems
        assert "can't work out where Tool meets the part" in problem.message


def test_a_picture_is_never_cut_open_wrongly(tmp_path: Path):
    """This one showed nearly twice of what is left."""
    model, _ = plate()
    tool = model.add_part("Tool")
    tool.extrude(outline(tool, LOST, "XY"), HIGH + 6, taper=-8)
    with pytest.raises(RuntimeError, match="Move the cut a little"):
        model.picture(tmp_path / "open.png", parts=[tool], cut={"z": HIGH})


@pytest.mark.parametrize("up_to", ["next", "plate/bottom"])
def test_a_lost_cut_up_to_something_gives_the_real_reason(up_to: Any):
    model, part = plate()
    part.cut(outline(part, LOST, "plate/top"), up_to=up_to, taper=-8)
    [problem] = model.problems
    assert "can't work out where the slanted sides" in problem.message


def test_a_doubtful_result_that_is_right_is_kept():
    """What is added can't stop where the part ends. But Open CASCADE got this right."""
    _, part = plate()
    sketch = outline(part, LOOSE, "plate/top")
    part.extrude(sketch, HIGH + 3, taper=-2.5, reverse=True)
    want = 1793.27  # by itself, the last 3 of its 11 mm
    assert size(part) == pytest.approx(FULL + want, abs=0.05)


def test_where_it_cannot_be_put_right_it_says_so():
    """No flat face lies along the sketch where this comes out."""
    model = ecad.new("Test")
    part = model.add_part("Slanted")
    front = part.add_sketch("Front", on="XZ")
    front.path([(-40, 0), (40, 0), (40, 8.5), (-40, 8)], closed=True)
    part.extrude(front, 40, back=40)
    part.cut(outline(part, LOST, "XY"), taper=-3)
    [problem] = model.problems
    assert problem.message == (
        "Open CASCADE can't work out where the slanted sides of this meet the part. "
        "Change its taper, its widths or its size a little."
    )


ORDINARY = {
    "right through": Cylinder(3, 30),
    "a ball inside": Sphere(4),
    "half a ball": Pos(0, 0, 5) * Sphere(4),
    "flush with a side": Pos(5, 0, 0) * Box(10, 10, 10),
    "touching a side": Pos(15, 0, 0) * Box(10, 10, 10),
    "a round side touching": Pos(14, 0, 0) * Cylinder(4, 10),
    "a ball touching": Pos(0, 0, 9) * Sphere(4),
    "an edge touching": Pos(20, 20, 0) * Box(20, 20, 10),
    "nowhere near": Pos(50, 0, 0) * Box(10, 10, 10),
    "all of it": Box(40, 40, 40),
}


@pytest.mark.parametrize("name", ORDINARY)
def test_ordinary_shapes_are_never_doubted(name: str):
    whole, tool = Box(20, 20, 10).solids()[0], ORDINARY[name].solids()[0]
    for work in (BRepAlgoAPI_Cut(), BRepAlgoAPI_Fuse()):
        assert carry_out(work, list_of([whole]), list_of([tool]))
        assert not is_doubtful(work, [whole, tool])
        check(work, [whole], [tool])


def loosened(solid: Solid, by: float) -> Solid:
    corner = TopAbs_ShapeEnum.TopAbs_VERTEX
    ShapeFix_ShapeTolerance().SetTolerance(solid.wrapped, by, corner)
    return solid


def test_a_part_that_came_with_loose_corners_can_be_cut():
    whole = loosened(Box(20, 20, 10).solids()[0], 0.02)
    tool = Cylinder(3, 30).solids()[0]
    work = BRepAlgoAPI_Cut()
    assert carry_out(work, list_of([whole]), list_of([tool]))
    check(work, [whole], [tool])


def test_a_loose_corner_from_before_does_not_hide_a_new_one():
    whole = loosened(Box(20, 20, 10).solids()[0], 0.2)
    work = BRepAlgoAPI_Cut()
    tool = Cylinder(3, 30).solids()[0]
    assert carry_out(work, list_of([whole]), list_of([tool]))
    assert not is_doubtful(work, [whole, tool])
    fresh = Box(20, 20, 10).solids()[0]  # as if none of them had been loose before
    assert is_doubtful(work, [fresh, tool])


def test_a_part_that_cannot_be_measured_can_still_be_cut(
    monkeypatch: pytest.MonkeyPatch,
):
    def real_or_not(shape: Any) -> float:
        if shape.bounding_box().size.X > 15:
            raise measure.NotMeasured
        return volume(shape)

    def always(*_: Any) -> bool:
        return True

    whole, tool = Box(20, 20, 10).solids()[0], Cylinder(3, 30).solids()[0]
    work = BRepAlgoAPI_Cut()
    assert carry_out(work, list_of([whole]), list_of([tool]))
    monkeypatch.setattr(doubting, "is_doubtful", always)
    monkeypatch.setattr(measure, "volume", real_or_not)
    check(work, [whole], [tool])
