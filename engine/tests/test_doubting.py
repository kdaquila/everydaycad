"""Cuts and joins that Open CASCADE gets wrong without an error. See "Cuts that go wrong"
in `docs/engine-findings.md`."""

from typing import Any

import pytest
from build123d import Box, Cylinder, Pos, Solid, Sphere
from nanocct.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from nanocct.ShapeFix import ShapeFix_ShapeTolerance

import everydaycad as ecad
from everydaycad.api import Part, Sketch
from everydaycad.doubting import check, is_doubtful
from everydaycad.measure import volume
from everydaycad.naming import carry_out, list_of

HIGH = 8
FULL = 80 * 80 * HIGH


def free(x: float, y: float, **handles: tuple[float, float]) -> ecad.PathPoint:
    return ecad.PathPoint(x, y, type="free", **handles)


# With these, one corner of the hole came out loose by 1.6 mm. A hole that gets wider
# took away 99 mm3 too little.
LOOSE = [
    free(25.24, -3.93, ahead=(4.55, 3.67), behind=(-0.02, -0.04)),
    free(-0.32, 19.76, ahead=(-7.08, -4.89)),
    (-22.59, 8.83),
    (-2.97, -16.37),
]
# With these, nothing was taken away at all, and it said that the cut misses the part.
LOST = [
    free(17.74, -1.95, ahead=(4.25, 4.1)),
    free(3.95, 15.84, ahead=(-0.03, 0.01), behind=(6.44, 4.21)),
    (-22.22, 15.99),
    free(-13.39, -7.6, ahead=(1.82, -2.8)),
    free(0.87, -17.18, ahead=(2.53, -0.16), behind=(-0.3, -0.23)),
]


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


def pushed(points: Any, distance: float, taper: float) -> float:
    """How big it is by itself, where nothing is cut."""
    model = ecad.new("Test")
    part = model.add_part("Tool")
    part.extrude(outline(part, points, "XY"), distance, taper=taper)
    return size(part)


def size(part: Part) -> float:
    built = part._model.rebuild()
    assert [str(problem) for problem in built.problems] == []
    solid = built.parts[part.id]
    assert solid.raw.is_valid and all(solid.names.values())
    return volume(solid.shape)


@pytest.mark.parametrize(
    ("points", "taper", "distance"),
    [(LOOSE, -9.4, HIGH + 3), (LOST, -3.2, None)],
)
def test_a_slanted_cut_through_a_plate_takes_away_the_right_amount(
    points: Any, taper: float, distance: float | None
):
    _, part = plate()
    cut = part.cut(outline(part, points, "plate/top"), distance, taper=taper)
    want = FULL - pushed(points, HIGH, taper)
    assert size(part) == pytest.approx(want, abs=0.05)
    # Its sides are called what they always were.
    assert part.face(cut.side("s1")).area > 0


def test_from_a_sketch_above_the_plate():
    """It goes past the plate on both sides then."""
    _, part = plate()
    above = part.add_plane("Above", "plate/top", offset=5)
    part.cut(outline(part, LOOSE, above), 5 + HIGH + 2, taper=-9.4, reverse=True)
    want = pushed(LOOSE, 5 + HIGH, -9.4) - pushed(LOOSE, 5, -9.4)
    assert size(part) == pytest.approx(FULL - want, abs=0.05)


def test_copies_of_such_a_cut():
    _, part = plate(160)
    cut = part.cut(outline(part, LOOSE, "plate/top"), taper=-9.4)
    part.array_line(cut, count=2, by=(80, 0, 0))
    want = 2 * (FULL - pushed(LOOSE, HIGH, -9.4))
    assert size(part) == pytest.approx(want, abs=0.1)


def test_a_doubtful_result_that_is_right_is_kept():
    """What is added can't stop where the part ends. But Open CASCADE got this right."""
    _, part = plate()
    sketch = outline(part, LOOSE, "plate/top")
    part.extrude(sketch, HIGH + 3, taper=-9.4, reverse=True)
    want = pushed(LOOSE, HIGH + 3, -9.4) - pushed(LOOSE, HIGH, -9.4)
    assert size(part) == pytest.approx(FULL + want, abs=0.05)


def test_where_it_cannot_be_put_right_it_says_so():
    """No flat face lies along the sketch where this comes out."""
    model = ecad.new("Test")
    part = model.add_part("Slanted")
    front = part.add_sketch("Front", on="XZ")
    front.path([(-40, 0), (40, 0), (40, 8.5), (-40, 8)], closed=True)
    part.extrude(front, 40, back=40)
    part.cut(outline(part, LOOSE, "XY"), taper=-6)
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
    ShapeFix_ShapeTolerance().SetTolerance(solid.wrapped, by)
    return solid


def test_a_part_that_came_with_loose_corners_can_be_cut():
    whole = loosened(Box(20, 20, 10).solids()[0], 0.02)
    tool = Cylinder(3, 30).solids()[0]
    work = BRepAlgoAPI_Cut()
    assert carry_out(work, list_of([whole]), list_of([tool]))
    check(work, [whole], [tool])
