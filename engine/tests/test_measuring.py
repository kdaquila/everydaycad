"""Distances and overlaps, checked against sizes worked out by hand."""

import math
from pathlib import Path
from typing import cast

import build123d as cad
import pytest
from build123d import Plane, Shape, Solid
from nanocct.BRepBuilderAPI import BRepBuilderAPI_Copy
from nanocct.BRepGProp import BRepGProp
from nanocct.BRepMesh import BRepMesh_IncrementalMesh
from nanocct.BRepOffset import BRepOffset_MakeOffset, BRepOffset_Mode
from nanocct.GeomAbs import GeomAbs_JoinType
from nanocct.GProp import GProp_GProps
from test_pipeline import build

import everydaycad as ecad
from everydaycad import format_types as ft
from everydaycad import measure
from everydaycad.api import Model, Part
from everydaycad.overlaps import find_overlaps

pytestmark = pytest.mark.usefixtures("nobody_else_saves")

close = pytest.approx


@pytest.fixture
def hinge(tmp_path: Path) -> Model:
    build(tmp_path / "hinge.ecad.json")
    return ecad.open(tmp_path / "hinge.ecad.json")


def plate_with_holes(model: Model) -> Part:
    """80 x 40 x 6, with holes of 8 at (15, 20) and 10 at (55, 20), and a 4 mm deep
    pocket of 6 at (35, 10)."""
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline")
    outline.rectangle(80, 40)
    plate = part.extrude(outline, 6, name="Plate")
    for name, size, at, depth in (
        ("Left", 8, (15, 20), None),
        ("Right", 10, (55, 20), None),
        ("Pocket", 6, (35, 10), 4),
    ):
        hole = part.add_sketch(f"{name} outline", on=plate.top)
        hole.circle(size, at=at)
        part.cut(hole, depth, name=name)
    return part


def test_distances_on_the_hinge(hinge: Model):
    base, arm = hinge.parts["base"], hinge.parts["arm"]
    # A pin of 6 in a hole of 6.4 leaves 0.2 all round, and the head sits 0.4 above.
    hole, pin = arm.face("arm-hole/o1"), base.face("pin/o1")
    assert ecad.distance(hole, pin) == 0.2
    assert ecad.distance(arm.face("arm/top"), base.face("head/bottom")) == 0.4
    assert ecad.distance(arm, base) == 0  # one lies on the other
    # From the middle of the head, 10 up, to the end of the base: 60 - 50 across, and 6
    # down to where that end stops.
    middle = base.edge("head/o1 & head/top").center
    assert middle == (50, 20, 10)
    assert ecad.distance(middle, base.face("base/l2")) == close(math.hypot(10, 6))

    start, end = ecad.closest_points(hole, pin)
    assert math.dist(start, end) == close(0.2)
    assert math.dist(start[:2], (50, 20)) == close(3.2)
    assert math.dist(end[:2], (50, 20)) == close(3)


def test_distances_on_a_plate_with_holes():
    model = ecad.new("Test")
    part = plate_with_holes(model)
    left, right = part.face("left/o1"), part.face("right/o1")
    pocket = part.face("pocket/bottom")
    # Centers 40 apart, less both radii.
    assert ecad.distance(left, right) == 40 - 4 - 5
    assert ecad.closest_points(left, right)[0][:2] == (19, 20)
    assert ecad.closest_points(left, right)[1][:2] == (50, 20)
    rims = [part.edge(f"plate/top & {name}/o1").center for name in ("left", "right")]
    assert rims[0] and rims[1]
    assert ecad.distance(rims[0], rims[1]) == 40
    # What is left under the pocket, and between it and the edge of the plate.
    assert ecad.distance(pocket, part.face("plate/bottom")) == 2
    assert ecad.distance(part.face("pocket/o1"), part.face("plate/l1")) == 7
    assert ecad.distance((0, 0, 9), part) == 3
    assert ecad.distance((0, 0, 0), (3, 4, 12)) == 13
    assert part.volume == close(80 * 40 * 6 - math.pi * (16 + 25) * 6 - math.pi * 9 * 4)


def test_a_point_or_a_part_inside_another_is_no_distance_away():
    model = ecad.new("Test")
    part = plate_with_holes(model)
    assert ecad.distance((5, 5, 3), part) == 0
    assert ecad.closest_points((5, 5, 3), part) == ((5, 5, 3), (5, 5, 3))
    assert ecad.distance((15, 20, 3), part) == 4  # in the middle of the left hole


def test_measuring_a_name_says_what_to_pass(hinge: Model):
    with pytest.raises(TypeError, match=r'its part: part\.face\("arm/top'):
        ecad.distance(cast(Part, "arm/top"), hinge.parts["base"])
    with pytest.raises(ValueError, match="three numbers"):
        ecad.distance((math.nan, 0, 0), hinge.parts["base"])
    with pytest.raises(ValueError, match=r"not \('pin'"):
        ecad.distance(cast(Part, ("pin", 0, 0)), hinge.parts["base"])
    with pytest.raises(ValueError, match=r'no face "arm/up" at this .*There is'):
        hinge.parts["arm"].face("arm/up")


def test_a_hinge_that_fits_has_no_overlaps(hinge: Model):
    assert hinge.overlaps() == []
    # Nor with a hole that is exactly as big as the pin. They only touch.
    hinge.sketches["arm-hole-outline"].set_dimension("d1", "pin")
    assert hinge.overlaps() == []


def test_a_hole_that_is_too_small(hinge: Model):
    hinge.sketches["arm-hole-outline"].set_dimension("d1", "pin - 1")
    [found] = hinge.overlaps()
    # A ring from 5 to 6 across, as thick as the arm.
    assert found.parts == ("base", "arm")
    assert found.volume == close(math.pi * (9 - 6.25) * 4)
    assert found.center == close((50, 20, 6))
    assert found.size == close((6, 6, 4))
    assert str(found) == (
        "base and arm overlap by 34.5575 cubic mm, 6 x 6 x 4 mm, around (50, 20, 6)."
    )
    assert found.exact.volume == close(found.volume)


def test_every_place_is_listed_on_its_own():
    model = ecad.new("Test")
    plate_with_holes(model)
    for name, size, height in (("Snug", 8, 10), ("Wide", 12, 10), ("Post", 6, 5)):
        x = {"Snug": 15, "Wide": 55, "Post": 35}[name]
        part = model.add_part(name)
        outline = part.add_sketch(f"{name} outline")
        outline.circle(size, at=(x, 10 if name == "Post" else 20))
        part.extrude(outline, height)
    wide, post = model.overlaps()
    # A 12 mm rod in the 10 mm hole, and a post that fills the 2 mm under the pocket.
    assert (wide.parts, post.parts) == (("plate", "wide"), ("plate", "post"))
    assert wide.volume == close(math.pi * (36 - 25) * 6)
    assert post.volume == close(math.pi * 9 * 2)
    assert post.center == close((35, 10, 1))

    parts = model.parts
    assert model.overlaps([parts["plate"], parts["snug"]]) == []
    assert model.overlaps([parts["post"], parts["plate"]]) == [
        type(post)(("post", "plate"), post.volume, post.center, post.size, post.exact)
    ]
    assert model.overlaps([parts["plate"]]) == []


def test_two_overlaps_between_the_same_parts():
    fork = Solid.make_box(30, 10, 10)
    comb = Solid.make_box(5, 10, 10, Plane((0, 0, 8))).fuse(
        Solid.make_box(5, 10, 10, Plane((20, 0, 9))),
        Solid.make_box(30, 10, 5, Plane((0, 0, 15))),
    )
    assert isinstance(comb, Solid)
    found = find_overlaps({"fork": fork, "comb": comb})
    assert [each.volume for each in found] == close([100, 50])
    assert [each.center for each in found] == [(2.5, 5, 9), (22.5, 5, 9.5)]


def test_one_part_inside_another():
    outer, inner = Solid.make_box(9, 9, 9), Solid.make_box(2, 2, 2, Plane((1, 1, 1)))
    [found] = find_overlaps({"outer": outer, "inner": inner})
    assert (found.volume, found.size) == (8, (2, 2, 2))
    assert [each.volume for each in find_overlaps({"a": outer, "b": outer})] == [729]


def test_a_part_that_cannot_be_built(hinge: Model):
    plate = hinge.extrudes["arm"].data
    assert plate.extent.kind == "distance"
    plate.extent.distance = -1
    with pytest.raises(ecad.BuildError, match="more than 0"):
        hinge.overlaps()
    assert hinge.overlaps([hinge.parts["base"]]) == []


def test_parts_in_other_documents_are_not_compared():
    model = ecad.new("One")
    plate_with_holes(model)
    other = model.file.documents[0].model_copy(deep=True, update={"id": "two"})
    other.parts[0].id = "twin"
    for step in other.steps:
        step.id += "-twin"
        step.part = "twin"
        if isinstance(step, ft.Sketch):
            step.on = step.on.replace("plate/", "plate-twin/")
        elif isinstance(step, ft.Extrude):
            step.sketch += "-twin"
    model.file.documents.append(other)
    assert model.problems == []
    assert list(model.parts) == ["plate", "twin"]
    assert model.overlaps() == []


def test_split_and_renamed_faces(tmp_path: Path):
    """A 60 x 40 x 10 plate, cut in two halves on top by a groove from x = 20 to 30."""
    model = ecad.new("Test")
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline")
    shape = outline.rectangle(60, 40)
    outline.rename_shape(shape.right_line, "felt seat")
    plate = part.extrude(outline, 10, name="Plate")
    groove = part.add_sketch("Groove outline", on=plate.top)
    groove.rectangle(10, 40, at=(20, 0))
    part.cut(groove, 4, name="Groove")

    for length in (60, 80):
        outline.set_dimension(shape.width_id, length)
        left = part.face("plate/top[near plate/l4]")
        right = part.face("plate/top[near plate/felt seat]")
        seat = part.face("plate/felt seat")
        assert (left.area, right.area) == (20 * 40, (length - 30) * 40)
        assert ecad.distance(left, right) == 10
        assert ecad.distance(left, seat) == length - 20
        assert ecad.distance(right, part.face("groove/bottom")) == 4
        assert seat.name == part.face(plate.side("felt seat")).name

        # From above, 80 mm across 200 pixels, with this piece's middle in the middle.
        path = tmp_path / "piece.png"
        model.picture(path, "top", (200, 150), close_up=right, across=80)
        assert right.center == ((30 + length) / 2, 20, 10)
        by_point = tmp_path / "point.png"
        model.picture(by_point, "top", (200, 150), close_up=right.center, across=80)
        assert path.read_bytes() == by_point.read_bytes()
    with pytest.raises(ValueError, match='"plate/top" is now 2 faces'):
        part.face("plate/top")


def by_triangles(shape: Shape, *, volume: bool = True) -> float:
    """The volume or area of a mesh. With triangles of half the size, a quarter of what
    is missing is still missing, so that is added."""
    sizes: list[float] = []
    for turn in (0.2, 0.1):  # radians from one triangle to the next
        bare = BRepBuilderAPI_Copy(shape.wrapped, True, False).Shape()
        found = GProp_GProps()
        BRepMesh_IncrementalMesh(bare, 2 * turn**2, False, turn)
        if volume:
            BRepGProp.VolumeProperties_s(bare, found, False, False, True)
        else:
            BRepGProp.SurfaceProperties_s(bare, found, False, True)
        sizes.append(found.Mass())
    rough, fine = sizes
    return fine + (fine - rough) / 3


@pytest.mark.parametrize(("at", "length", "size"), [(12, 60, 0.5), (11, 56, 0.3)])
def test_a_ring_with_a_rounded_cut(at: float, length: float, size: float):
    model = ecad.new("Test")
    part = model.add_part("Ring")
    outline = part.add_sketch("Outline", on="XZ")
    outline.circle(20, at=(25, 30))
    part.revolve(outline, "Z", name="Ring")
    side = part.add_sketch("Side", on="XY")
    side.rectangle(20, length, at=(at, -length / 2))
    part.cut(side, name="Cut")
    sharp = part.volume
    part.fillet("ring/o1 & cut/l3", size)
    assert model.problems == []
    assert part.volume < sharp
    assert part.volume == close(by_triangles(part.solid), rel=3e-4)
    # And the page and Python can list its faces.
    assert sum(face.area for face in part.faces) == close(part.solid.area, rel=1e-4)


def test_a_round_bar_with_a_slot_from_a_conic():
    part = ecad.new("Test").add_part("Bar")
    outline = part.add_sketch("Outline")
    outline.circle(40)
    part.extrude(outline, 40, name="Bar")
    slot = part.add_sketch("Slot")
    conic = slot.conic((-10, 0), (10, 0), (0, 15), 0.95)
    slot.path([conic.start, conic.end])
    part.cut(slot, name="Slot")
    left = math.pi * 20**2 - slot.areas[0].size
    assert part.volume == close(40 * left, rel=2e-8)


def test_a_hollow_part_with_a_side_from_a_conic():
    part = ecad.new("Test").add_part("Cup")
    outline = part.add_sketch("Outline")
    conic = outline.conic((-20, 0), (20, 0), (0, 40), 0.85)
    outline.path([conic.start, conic.end])
    part.extrude(outline, 20, name="Cup")
    part.shell(1, "cup/top")
    # Its floor and all of its walls, by the flat faces at their ends.
    floor = part.face("cup/bottom").area
    rim = part.face("cup/top").area
    assert part.volume == close(floor + 19 * rim, rel=1e-4)


@pytest.mark.parametrize("handle", [20, 100, 300])
def test_the_side_of_an_extruded_curve(handle: float):
    part = ecad.new("Test").add_part("Part")
    outline = part.add_sketch("Outline")
    point = ecad.PathPoint
    ends = [
        point(-20, 0, ahead=(0, handle), type="free"),
        point(20, 0, behind=(0, handle), type="free"),
    ]
    outline.path(ends)
    outline.path([(-20, 0), (20, 0)])
    part.extrude(outline, 20, name="Arch")
    whole = max(edge.length for edge in part.edges) * 20
    assert part.face("arch/s1").area == close(whole, rel=1e-8)
    # A slope from 2 high at one end to 18 at the other leaves half, as both sides of
    # the arch are the same.
    slope = part.add_sketch("Slope", on="XZ")
    slope.path([(-20, 2), (20, 18), (20, 30), (-20, 30)], closed=True)
    part.cut(slope, name="Slope")
    assert part._model.problems == []
    assert part.face("arch/s1").area == close(whole / 2, rel=1e-7)


def test_a_low_side_high_above_its_sketch():
    part = ecad.new("Test").add_part("Part")
    outline = part.add_sketch("Outline")
    point = ecad.PathPoint
    outline.path(
        [
            point(-20, 0, ahead=(0, 20), type="free"),
            point(20, 0, behind=(0, 20), type="free"),
        ]
    )
    outline.path([(-20, 0), (20, 0)])
    part.extrude(outline, 10000, name="Arch")
    whole = max(edge.length for edge in part.edges if edge.kind != "line")
    slope = part.add_sketch("Slope", on="XZ")
    slope.path([(-30, -1), (30, -1), (30, 9999.87), (-30, 9999.93)], closed=True)
    part.cut(slope, name="Slope")
    assert part.face("arch/s1").area == close(whole * 0.1, rel=1e-6)


@pytest.mark.parametrize("radius", [1, 10, 15])
def test_the_side_of_an_ellipse(radius: float):
    edge = cad.Edge.make_ellipse(20, radius)
    solid = Solid.extrude(cad.Face(cad.Wire([edge])), cad.Vector(0, 0, 20))
    side = max(solid.faces(), key=lambda face: face.geom_type != cad.GeomType.PLANE)
    turns = [math.tau * at / 100000 for at in range(100000)]
    around = sum(math.hypot(20 * math.sin(t), radius * math.cos(t)) for t in turns)
    assert measure.area(side) == close(around * math.tau / 100000 * 20, rel=1e-9)


@pytest.mark.parametrize("is_open", [False, True])
def test_a_curve_hollowed_outward(is_open: bool):
    part = ecad.new("Test").add_part("Part")
    outline = part.add_sketch("Outline")
    point = ecad.PathPoint
    outline.path(
        [
            point(-20, 0, ahead=(0, 100), type="free"),
            point(20, 0, behind=(0, 100), type="free"),
        ]
    )
    outline.path([(-20, 0), (20, 0)])
    part.extrude(outline, 20, name="Arch")
    size = 24 * 100
    around = 40 + max(edge.length for edge in part.edges)
    join = GeomAbs_JoinType.GeomAbs_Arc
    made = hollowed(part, "arch/top" if is_open else None, wall=2, join=join)
    # All that is at most 2 away from it: the sides, a quarter of a rod along each edge
    # and more in the corners, and all the corners together make one ball. An open part
    # has only half of what is above and below.
    beside = 2 * around * 20 + 2**2 * math.pi * 20
    ends = 2 * 2 * size + 2**2 * math.pi * around / 2 + 2**3 * math.pi * 4 / 3
    walls = beside + (ends / 2 if is_open else ends)
    whole = walls if is_open else walls + size * 20
    assert measure.volume(made) == close(whole, rel=3e-7)


@pytest.mark.parametrize("wall", [2, -2])
def test_a_closed_curve_hollowed_out(wall: float):
    part = ecad.new("Test").add_part("Part")
    outline = part.add_sketch("Outline")
    point = ecad.PathPoint
    ends = [
        point(-20, 0, ahead=(0, 25), behind=(0, -15), type="free"),
        point(20, 0, ahead=(0, -15), behind=(0, 25), type="free"),
    ]
    outline.path(ends, closed=True)
    part.extrude(outline, 20, name="Drop")
    size = 24 * (25 + 15)
    around = sum(edge.length for edge in part.edges if edge.kind != "line") / 2
    assert part.volume == close(size * 20)
    made = hollowed(part, None, wall=wall)
    other = (size + around * wall + math.pi * wall**2) * (20 + 2 * wall)
    assert measure.volume(made) == close(other, rel=1e-8)
    # The side moved out is longer by a full turn.
    faces = [face for face in made.faces() if face.geom_type != cad.GeomType.PLANE]
    sides = sum(map(measure.area, faces))
    longer = around + math.tau * wall
    assert sides == close(longer * (20 + 2 * wall), rel=1e-8)


@pytest.mark.parametrize("rho", [0.05, 0.6, 0.8, 0.95, 0.99])
def test_a_conic_with_an_end_size(rho: float):
    part = ecad.new("Test").add_part("Part")
    outline = part.add_sketch("Outline")
    conic = outline.conic((-20, 0), (20, 0), (0, 40), rho)
    outline.path([conic.start, conic.end])
    step = part.extrude(outline, 20, end_size=60)
    size = outline.areas[0].size
    assert part.volume == close(size * 20 / 3 * (1 + 0.6 + 0.6**2), rel=1e-7)
    side = part.face(f"{step.id}/{conic.conic_id}")
    assert side.area == close(by_triangles(side.exact, volume=False), rel=3e-4)


def test_the_tall_side_of_a_conic_with_an_end_size():
    part = ecad.new("Test").add_part("Part")
    outline = part.add_sketch("Outline")
    conic = outline.conic((-20, 0), (20, 0), (0, 120), 0.5)
    outline.path([conic.start, conic.end])
    step = part.extrude(outline, 20, end_size=60)
    # Added up from 8000 flat strips. It was 0.2% off.
    side = part.face(f"{step.id}/{conic.conic_id}")
    assert side.area == close(2205.36146, rel=1e-7)


def test_a_cup_that_flares():
    part = ecad.new("Test").add_part("Cup")
    outline = part.add_sketch("Outline")
    conic = outline.conic((-20, 0), (20, 0), (0, 40), 0.5)
    outline.path([conic.start, conic.end])
    part.extrude(outline, 20, end_size=130, name="Cup")
    cup = hollowed(part, "cup/top")
    # Open CASCADE calls its inside not valid once it is splines, but it is right.
    assert measure.volume(cup) == close(by_triangles(cup), rel=1e-4)


def hollowed(
    part: Part,
    top: str | None,
    wall: float = -1,
    join: GeomAbs_JoinType = GeomAbs_JoinType.GeomAbs_Intersection,
) -> Solid:
    """With walls inward, or outward if `wall` is more than 0. As `Part.shell` makes it,
    but without all that it looks into, which takes seconds here. Without a `top` to
    leave open, it is what is inside the other side of the walls, and no hollow."""
    work = BRepOffset_MakeOffset()
    mode = BRepOffset_Mode.BRepOffset_Skin
    work.Initialize(part.solid.wrapped, wall, 1e-5, mode, True, False, join)
    if top:
        work.AddFace(part.face(top).exact.wrapped)
        work.MakeThickSolid()
    else:
        work.MakeOffsetShape()
    return Shape(work.Shape()).solids()[0]


def test_a_bowl_from_a_conic():
    part = ecad.new("Test").add_part("Bowl")
    outline = part.add_sketch("Outline", on="XZ")
    conic = outline.conic((0, 0), (30, 30), (30, 0), 0.75)
    outline.path([conic.end, (0, 30), conic.start])
    part.revolve(outline, "Z", name="Bowl")
    [top] = [face.name for face in part.faces if face.kind == "plane"]
    bowl = hollowed(part, top)
    # It was 8 times too much, as Open CASCADE lost its way on the inside.
    # The wall is 1 thick, so it is between the areas of its two sides.
    inside, outside = sorted(measure.area(face) for face in bowl.faces())[1:]
    assert 6800 < inside < measure.volume(bowl) < outside < 7250


def test_a_curve_that_was_cut_beside_a_conic():
    part = ecad.new("Test").add_part("Part")
    outline = part.add_sketch("Outline")
    point = ecad.PathPoint
    ends = [point(0, 0, ahead=(0, 20)), point(30, 0, behind=(0, 20), type="free")]
    outline.path(ends)
    outline.path([(0, 0), (30, 0)])
    outline.path([(15, -10), (15, 30)])
    part.extrude(outline, 5, areas=[outline.area_at((20, 5))])
    assert part.volume == close(900, rel=1e-8)
    notch = part.add_sketch("Notch")
    conic = notch.conic((17, 1), (23, 1), (20, 8), 0.95)
    notch.path([conic.start, conic.end])
    part.cut(notch)
    assert part.volume == close(900 - 5 * notch.areas[0].size, rel=2e-8)


def test_what_cant_be_measured_is_said_in_plain_words(monkeypatch: pytest.MonkeyPatch):
    def refuse(*_: object) -> None:
        raise RuntimeError("Convert_TorusToBSplineSurface")

    part = ecad.new("Test").add_part("Cap")
    outline = part.add_sketch("Outline")
    conic = outline.conic((0, 0), (20, 0), (5, 15), 0.95)
    outline.path([conic.start, conic.end])
    part.extrude(outline, 10)
    monkeypatch.setattr(measure, "BRepBuilderAPI_NurbsConvert", refuse)
    with pytest.raises(RuntimeError, match="can't be measured exactly"):
        _ = part.volume
