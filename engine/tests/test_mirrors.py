"""Mirrors: the other side is in its place, keeps its names, and follows along."""

from math import pi
from pathlib import Path

import numpy as np
import pytest
from build123d import Compound, GeomType, Solid, Vector, import_step
from test_arrays import HOLE, PLATE, plate, problem, size_of, with_hole, with_peg
from test_gltf import Glb

import everydaycad as ecad
from everydaycad.api import Helix, Model, Part
from everydaycad.changes import compare
from everydaycad.format import check, kind_of, parse, to_text
from everydaycad.placing import Placing, mirroring, moving, turning

BRACKET = 30 * 20 * 5 + 5 * 20 * 35 - pi * 3**2 * 5
SOFT = 20 * (4 - pi)
"""What a 2 mm fillet takes off an edge of 20 mm."""


def bracket() -> tuple[Model, Part]:
    """An L of 30 x 20 x 40 mm, 5 mm thick, with a hole near one corner of its foot, so
    that it is the same across no plane. The back of it is at x = 0."""
    model = ecad.new("Test")
    part = model.add_part("Bracket")
    foot = part.add_sketch("Foot")
    foot.rectangle(30, 20, at=(0, 0))
    base = part.extrude(foot, 5, name="Base")
    wall = part.add_sketch("Wall", on=base.top)
    wall.rectangle(5, 20, at=(0, 0))
    part.extrude(wall, 35, name="Back")
    spot = part.add_sketch("Spot", on=base.top)
    spot.circle(6, at=(20, 5))
    part.cut(spot, name="Hole")
    return model, part


def names(model: Model, part: str) -> set[str]:
    solid = model.rebuild().parts[part]
    return {name for own in solid.names.values() for name in own}


def looks_out(solid: Solid | Compound) -> bool:
    """Whether every flat face faces away from what is solid."""
    flat = [it for it in solid.faces() if it.geom_type == GeomType.PLANE]
    spots = [(it.center(), it.normal_at(it.center())) for it in flat]
    return all(not solid.is_inside(at + out * 0.01) for at, out in spots)


# Whole parts


def test_the_other_half_joins_without_a_seam():
    model, part = bracket()
    part.mirror("base/l4", name="Whole")
    assert size_of(model, "bracket") == pytest.approx(2 * BRACKET)
    solid = model.rebuild().parts["bracket"]
    # The sides of a T, its front and back, and the two holes.
    assert len(solid.shape.faces()) == 8 + 2 + 2
    [bottom] = [own for own in solid.names.values() if "base/bottom" in own]
    assert bottom == ["base/bottom", "whole/2(base/bottom)"]


def test_a_plane_that_is_not_on_the_part():
    model, part = bracket()
    plane = part.add_plane("Off", on="YZ", offset=-10)
    mirror = part.mirror(plane, name="Whole")
    where, message = problem(model)
    assert where == "whole"
    assert message.startswith("The other half wouldn't touch the part.")
    mirror.across = "YZ"
    assert size_of(model, "bracket") == pytest.approx(2 * BRACKET)


def test_a_part_that_crosses_the_plane_gets_what_is_on_either_side():
    model, part = bracket()
    part.add_plane("Middle", on="XZ", offset=-10)
    part.mirror("middle/plane")
    # The other half fills the hole, as there is no hole on that side.
    hole = pi * 3**2 * 5
    assert size_of(model, "bracket") == pytest.approx(BRACKET + hole, rel=1e-6)


def test_nothing_to_add_where_both_sides_are_the_same():
    model, part, _ = plate()
    part.mirror("YZ")
    assert problem(model)[1].startswith("The part is the same on both sides")


def test_a_quarter_makes_a_whole():
    model, part = bracket()
    part.mirror("base/l4", name="Half")
    part.mirror("base/l1", name="Whole")
    assert size_of(model, "bracket") == pytest.approx(4 * BRACKET)
    assert "whole/2(half/2(hole/o1))" in names(model, "bracket")
    part.fillet("base/l2 & base/top", 2)
    # That edge is one of 40 mm by now, and there is one at each end.
    assert size_of(model, "bracket") == pytest.approx(4 * (BRACKET - SOFT))


@pytest.mark.parametrize("is_first", [True, False])
def test_a_fillet_on_the_original_goes_on_the_other_side(is_first: bool):
    model, part = bracket()
    edge = "base/l2 & base/top"
    if is_first:
        part.fillet(edge, 2)
    mirror = part.mirror("base/l4", name="Whole")
    assert mirror.called(edge) == "whole/2(base/l2) & whole/2(base/top)"
    if not is_first:
        part.fillet(edge, 2)
    assert size_of(model, "bracket") == pytest.approx(2 * (BRACKET - SOFT))


def test_a_fillet_on_the_other_side_is_only_there():
    model, part = bracket()
    mirror = part.mirror("base/l4")
    part.fillet(mirror.called("base/l2 & base/top"), 2)
    assert size_of(model, "bracket") == pytest.approx(2 * BRACKET - SOFT)


@pytest.mark.parametrize("on, across", [("XY", "YZ"), ("XZ", "YZ"), ("YZ", "XZ")])
def test_two_halves_of_a_hole_are_one_hole(on: str, across: str):
    model = ecad.new("Test")
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline", on=on)
    outline.rectangle(40, 20, at=(0, -10))
    part.extrude(outline, 5, name="Base")
    spot = part.add_sketch("Spot", on=on)
    spot.circle(8, at=(0, 0))
    part.cut(spot, name="Hole")
    part.mirror(across, name="Whole")
    assert len(model.rebuild().parts["plate"].shape.faces()) == 7
    part.fillet("base/top & hole/o1", 0.5)
    assert not model.problems


def test_half_a_ring_makes_a_ring():
    model = ecad.new("Test")
    part = model.add_part("Ring")
    half = part.add_sketch("Half")
    half.arc((0, -10), (0, 10), 10)
    half.arc((0, -5), (0, 5), 5)
    half.path([(0, 10), (0, 5)])
    half.path([(0, -10), (0, -5)])
    part.extrude(half, 5, name="Base")
    part.mirror("YZ", name="Whole")
    assert size_of(model, "ring") == pytest.approx(75 * pi * 5)
    solid = model.rebuild().parts["ring"].shape
    assert solid.is_valid
    assert len(solid.faces()) == 4


# Steps of a part


def test_a_step_goes_on_the_other_side_with_its_fillet():
    model, part, peg = with_peg()
    part.chamfer("peg/o1 & peg/top", 0.5)
    one = size_of(model) - PLATE
    mirror = part.mirror("YZ", peg, name="Flip")
    assert [it.id for it in mirror.repeats] == ["peg"]
    assert size_of(model) == pytest.approx(PLATE + 2 * one)
    part.fillet("peg/o1 & base/top", 1)
    two = size_of(model) - PLATE
    mirror.remove()
    assert two == pytest.approx(2 * (size_of(model) - PLATE))


@pytest.mark.parametrize("is_first", [True, False])
def test_a_fillet_goes_along_where_the_other_side_is_on_another_face(is_first: bool):
    """A peg on the left end of a plate is on its right end there."""
    model, part, _ = plate()
    sketch = part.add_sketch("Lug", on="base/l4")
    sketch.circle(6, at=(5, 5))
    peg = part.extrude(sketch, 8, name="Peg")
    if is_first:
        part.fillet("peg/o1 & base/l4", 1)
    mirror = part.mirror("YZ", peg, name="Flip")
    if not is_first:
        part.fillet("peg/o1 & base/l4", 1)
    both = size_of(model) - PLATE
    mirror.remove()
    assert both == pytest.approx(2 * (size_of(model) - PLATE))


def test_a_cut_through_all_is_worked_out_again():
    model, part, hole = with_hole()
    part.mirror("YZ", hole)
    assert size_of(model) == pytest.approx(PLATE - 2 * HOLE)


@pytest.mark.parametrize("is_along", [False, True])
def test_up_to_a_face(is_along: bool):
    """An arm from the left end to a wall that isn't in the middle. The face that it
    goes up to comes along only if that is mirrored too."""
    model, part, base = plate()
    wall = part.add_sketch("Wall spot", on=base.top)
    wall.rectangle(4, 60, at=(-20, -30))
    middle = part.extrude(wall, 20, name="Wall")
    start = part.add_plane("Start", on="YZ", offset=-50)
    side = part.add_sketch("Side", on=start)
    side.rectangle(8, 6, at=(3, 12))
    arm = part.extrude(side, up_to="wall/l4", name="Arm")
    assert size_of(model) == pytest.approx(PLATE + 4800 + 48 * 30)
    part.mirror("YZ", [middle, arm] if is_along else arm)
    # The other arm goes from x = 50 to the wall at 20, or to x = -20 through the wall.
    more = 4800 + 48 * 30 if is_along else 48 * (70 - 4)
    assert size_of(model) == pytest.approx(PLATE + 4800 + 48 * 30 + more)


def test_rows_and_grids():
    model, part, hole = with_hole()
    row = part.array_line(hole, "X", 10, count=3, name="Row")
    mirror = part.mirror("YZ", row, name="Flip")
    assert size_of(model) == pytest.approx(PLATE - 6 * HOLE)
    part.array_line(mirror, "Y", 20, count=3, name="Grid")
    assert size_of(model) == pytest.approx(PLATE - 18 * HOLE)
    deep = "grid/3(flip/2(row/3(hole/o1)))"
    assert deep in names(model, "plate")
    assert kind_of(model.file.documents[0], deep) == "face"


def test_what_cannot_be_mirrored():
    model, part, _ = with_peg()
    soft = part.fillet("peg/o1 & peg/top", 1)
    with pytest.raises(ValueError, match="can't be mirrored"):
        part.mirror("YZ", soft)
    with pytest.raises(ValueError, match="isn't flat"):
        part.mirror("peg/o1 & peg/top")
    with pytest.raises(ValueError, match="makes the part itself"):
        part.mirror("YZ", "base")
    mirror = part.mirror("base/l2", name="Whole")
    with pytest.raises(ValueError, match="other half of the whole part"):
        part.array_line("whole", "X", 10, count=2)
    mirror.across = "peg/o1"
    assert "isn't flat" in problem(model)[1]


def test_removing_what_is_mirrored():
    model, part, peg = with_peg()
    spot = part.add_sketch("Other spot", on="base/top")
    spot.circle(4, at=(-20, 0))
    other = part.extrude(spot, 5, name="Other")
    part.mirror("YZ", [peg, other], name="Flip")
    peg.remove()
    assert [it.id for it in model.mirrors["flip"].repeats] == ["other"]
    assert model.problems == []
    other.remove(dependents="remove")
    assert "flip" not in model.mirrors
    assert model.problems == []


# A part of its own


def test_a_mirrored_copy_follows_its_original():
    model, right = bracket()
    left = right.mirrored_copy("YZ", name="Left")
    assert left.volume == pytest.approx(BRACKET)
    box = model.rebuild().parts["left"].shape.bounding_box()
    assert pytest.approx((-30, 0)) == (box.min.X, box.max.X)
    assert left.called("hole/o1") == "left/hole/o1"
    right.fillet("base/l2 & base/top", 2)
    assert left.volume == pytest.approx(BRACKET - SOFT)
    left.fillet("left/base/l1 & left/base/l2", 1)
    assert left.volume < right.volume
    assert model.problems == []


@pytest.mark.parametrize("across", ["YZ", "base/l2", "post/l4"])
def test_a_mirrored_copy_lies_across_where_things_are_now(across: str):
    """Also if the original, or what it is mirrored across, was moved and turned."""
    model, right = bracket()
    post = model.add_part("Post")
    sketch = post.add_sketch("Post foot")
    sketch.rectangle(10, 10, at=(100, 0))
    post.extrude(sketch, 50, name="Post")
    right.place(moved=(7, 8, 9), turned=(30, "Z"))
    post.place(moved=(-3, 0, 0), turned=(20, "X"))
    at, out = Vector(0, 0, 0), Vector(1, 0, 0)
    place = Placing()
    if across != "YZ":
        owner = right if across.startswith("base") else post
        place = Placing.of(owner._part.place)
        [face] = [
            it
            for it, own in model.rebuild().parts[owner.id].names.items()
            if across in own
        ]
        at, out = face.center(), face.normal_at()
    flip = mirroring(place.point(tuple(at)), place.way(tuple(out)))
    left = right.mirrored_copy(across, name="Left")

    def spot(part: Part, name: str) -> tuple[float, float, float]:
        named = model.rebuild().parts[part.id].names
        [face] = [it for it, own in named.items() if name in own]
        return Placing.of(part._part.place).point(tuple(face.center()))

    for name in ("hole/o1", "base/l1", "back/top"):
        want = flip.point(spot(right, name))
        assert spot(left, f"left/{name}") == pytest.approx(want, abs=1e-6)
    assert left.volume == pytest.approx(BRACKET)


def test_changing_what_a_copy_is_mirrored_across():
    model, right = bracket()
    right.place(moved=(7, 0, 0))
    left = right.mirrored_copy("YZ", name="Left")
    step = model.inserts["left"]
    step.across = "base/l2"
    box = model.rebuild().parts["left"].shape.bounding_box()
    [face] = [
        it
        for it, own in model.rebuild().parts["bracket"].names.items()
        if "base/l2" in own
    ]
    edge = face.center().X
    x = Placing.of(left._part.place).point((box.max.X, 0, 0))[0]
    assert x == pytest.approx(2 * edge - 0 + 7)
    before = left._part.place
    with pytest.raises(ValueError, match="isn't flat"):
        step.across = "hole/o1"
    assert (step.across, left._part.place) == ("base/l2", before)
    plain = model.insert_part(right, name="Plain")
    with pytest.raises(ValueError, match="isn't mirrored"):
        model.inserts["plain"].across = "YZ"
    assert plain.volume == pytest.approx(BRACKET)


def test_another_original_for_a_mirrored_copy():
    model, right = bracket()
    left = right.mirrored_copy("YZ", name="Left")
    step = model.inserts["left"]
    home = next(iter(model.documents.values()))
    far = model.add_part("Far", document=model.add_document("Other"))
    sketch = far.add_sketch("Far foot")
    sketch.rectangle(40, 10, at=(0, 0))
    far.extrude(sketch, 5, name="Block")
    before = left._part.place
    with pytest.raises(ValueError, match="is in another document"):
        step.original = far
    assert (step.data.original, left._part.place) == ("bracket", before)
    step.original = model.insert_part(far, document=home, name="Near")
    assert left.volume == pytest.approx(2000)
    assert model.problems == []


def test_copies_of_a_mirrored_copy_stay_flipped():
    model, right = bracket()
    left = right.mirrored_copy("YZ", name="Left")
    home = next(iter(model.documents.values()))
    home.duplicate_parts([left], (0, 50, 0))
    [again] = [it for it in model.inserts.values() if it.id not in ("left",)]
    assert again.across == "YZ"
    box = model.rebuild().parts[again.data.part].shape.bounding_box()
    assert pytest.approx((-30, 0)) == (box.min.X, box.max.X)
    assert model.problems == []


def test_a_wrong_name_for_what_it_goes_across():
    _, right = bracket()
    with pytest.raises(TypeError, match='"YZ"'):
        right.mirror(axis="X")  # pyrefly: ignore


def test_building_and_joining_on_a_mirrored_copy():
    """Its faces look out, so a boss goes out, and a pin stands on it."""
    model, right = bracket()
    left = right.mirrored_copy("YZ", name="Left")
    on = left.add_sketch("Boss", on="left/back/top")
    on.circle(4)
    left.extrude(on, 3, name="Boss")
    assert pytest.approx(43) == model.rebuild().parts["left"].shape.bounding_box().max.Z
    pin = model.add_part("Pin")
    foot = pin.add_sketch("Pin foot")
    foot.circle(6)
    pin.extrude(foot, 10, name="Pin")
    model.add_revolute("Turn", left, pin, on=("left/hole/o1", "pin/o1"))
    assert model.problems == []
    x, y, _ = Placing.of(pin._part.place).point((0, 0, 0))
    assert (x, y) == pytest.approx((-20, 5))
    assert looks_out(model.rebuild().parts["left"].shape)


def test_a_right_handed_coil_comes_out_left_handed():
    model = ecad.new("Test")
    part = model.add_part("Coil")
    wire = part.add_sketch("Wire", on="XZ")
    wire.circle(2, at=(10, 0))
    part.sweep(wire, Helix("Z", 5, 1.25), name="Coil")
    copy = part.mirrored_copy("XZ", name="Left")
    assert copy.volume == pytest.approx(part.volume, rel=1e-6)
    parts = model.rebuild().parts
    # A quarter turn on, each is on its own side.
    spots = Vector(0, 10, 1.25), Vector(0, -10, 1.25)
    assert [parts["coil"].shape.is_inside(it) for it in spots] == [True, False]
    assert [parts["left"].shape.is_inside(it) for it in spots] == [False, True]
    assert model.problems == []


def test_exports_are_not_inside_out(tmp_path: Path):
    model, right = bracket()
    right.fillet("base/l2 & base/top", 2)
    left = right.mirrored_copy("YZ", name="Left")
    model.export(tmp_path / "both.step")
    solids = import_step(tmp_path / "both.step").solids()
    assert [it.volume for it in solids] == pytest.approx([left.volume] * 2)
    assert all(map(looks_out, solids))
    glb = Glb(model.export(tmp_path / "both.glb"))
    for part in ("bracket", "left"):
        points, normals, triangles = glb.mesh(part)
        a, b, c = (points[triangles[:, at]].astype(float) for at in range(3))
        out = np.cross(b - a, c - a)
        # The triangles close around what is solid, and shine the way that they face.
        size = np.einsum("ij,ij->i", a, np.cross(b, c)).sum() / 6 * 1e9
        assert size == pytest.approx(left.volume, rel=1e-3)
        shine = normals[triangles].mean(axis=1)
        assert (np.einsum("ij,ij->i", out, shine) > 0).all()


# The file


def test_the_file_reads_back_and_says_what_changed():
    model, right = bracket()
    right.mirror("base/l4", name="Whole")
    right.mirrored_copy("YZ", name="Left")
    file, problems = parse(to_text(model.file))
    assert problems == []
    assert to_text(file) == to_text(model.file)
    before = model.file.model_copy(deep=True)
    model.mirrors["whole"].across = "YZ"
    assert [str(it) for it in compare(before, model.file)] == [
        'Changed what mirror "Whole" is mirrored across from base/l4 to YZ.'
    ]
    insert = model.inserts["left"].data
    insert.array, insert.number = "whole", 2
    assert any("can't be mirrored too" in it.message for it in check(model.file))


def test_flipping_adds_up_and_can_be_undone():
    flip = mirroring((3, 0, 0), (1, 0, 0))
    assert flip.point((5, 6, 7)) == pytest.approx((1, 6, 7))
    place = turning(30, (0, 0, 1)).then(moving((1, 2, 3)))
    there = place.then(flip)
    assert there.point((5, 6, 7)) == pytest.approx(flip.point(place.point((5, 6, 7))))
    assert there.then(there.undone).point((5, 6, 7)) == pytest.approx((5, 6, 7))
    assert there.flipped
    assert not flip.then(flip).flipped
