"""Shells: walls of the right thickness, messages, and never a wrong solid."""

from cmath import rect
from math import pi
from random import Random

import pytest
from build123d import export_step, import_step
from dormant import dormant, only_awake

import everydaycad as ecad
from everydaycad.api import Extrude, Part
from everydaycad.changes import compare
from everydaycad.format import check, parse, to_text
from everydaycad.measure import volume
from everydaycad.rebuild import rebuild
from everydaycad.shapes import find, find_shapes

WIDE, DEEP, HIGH = 60, 40, 20
BLOCK = WIDE * DEEP * HIGH


@pytest.fixture(scope="module", autouse=True)
def shared_memory() -> None:
    """Nothing is shared here, as building it is what these test."""


def block(high: float | str = HIGH) -> tuple[ecad.Model, Part, Extrude]:
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(WIDE, DEEP)
    return model, part, part.extrude(sketch, high, name="Plate")


def rod(across: float = 40) -> tuple[ecad.Model, Part]:
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    sketch.circle(across)
    part.extrude(sketch, HIGH, name="Rod")
    return model, part


def size_of(model: ecad.Model) -> float:
    built = model.rebuild()
    assert [str(problem) for problem in built.problems] == []
    [part] = built.parts.values()
    assert part.shape.is_valid
    assert len(part.shape.solids()) == 1
    return volume(part.shape)


def problem(model: ecad.Model) -> tuple[str, str]:
    [found] = model.problems
    return found.where.rpartition("steps/")[2], found.message


# Volumes, worked out by hand


def test_an_open_box():
    model, part, plate = block()
    part.shell(2, plate.top)
    assert size_of(model) == pytest.approx(BLOCK - 56 * 36 * 18)


def test_a_closed_box():
    model, part, _ = block()
    part.shell(2)
    assert size_of(model) == pytest.approx(BLOCK - 56 * 36 * 16)


def test_walls_outward_leave_the_part_as_the_hollow():
    model, part, plate = block()
    part.shell(2, plate.top, outward=True)
    assert size_of(model) == pytest.approx(64 * 44 * 22 - BLOCK)


def test_a_closed_box_outward():
    model, part, _ = block()
    part.shell(2, outward=True)
    assert size_of(model) == pytest.approx(64 * 44 * 24 - BLOCK)


@pytest.mark.parametrize("outward", [False, dormant(True)])
def test_walls_of_several_sizes_with_formulas(outward: bool):
    model, part, plate = block()
    model.set_variable("wall", 2)
    shell = part.shell("wall", [plate.top, "plate/l1"], outward=outward)
    shell.set_walls(plate.bottom, "wall * 2")
    shell.set_walls("plate/l2", 5)
    sign = 1 if outward else -1
    # l1 is along the width, and l2 along the depth.
    inner = (WIDE + sign * 7) * (DEEP + sign * 2) * (HIGH + sign * 4)
    assert size_of(model) == pytest.approx(abs(inner - BLOCK))


def test_a_pipe():
    model, part = rod()
    part.shell(3, ["rod/top", "rod/bottom"])
    assert size_of(model) == pytest.approx(pi * (20**2 - 17**2) * HIGH)


def test_around_a_hole():
    model, part, plate = block()
    holes = part.add_sketch("Holes", on=plate.top)
    holes.circle(10, at=(30, 20))
    part.cut(holes)
    part.shell(2, plate.top)
    # The hole gets a wall of its own, that stands in the hollow.
    hollow = (56 * 36 - pi * 7**2) * 18
    assert size_of(model) == pytest.approx(BLOCK - pi * 5**2 * HIGH - hollow)


def test_rounded_corners():
    model, part, plate = block()
    part.fillet(["plate/p1", "plate/p2", "plate/p3", "plate/p4"], 6)
    part.shell(2, plate.top)
    corner = 4 - pi
    solid = (WIDE * DEEP - corner * 6**2) * HIGH
    hollow = (56 * 36 - corner * 4**2) * 18
    assert size_of(model) == pytest.approx(solid - hollow)


def test_a_bottom_rounding_half_as_big_as_the_part():
    model, part = rod(20)
    part.fillet("rod/bottom & rod/o1", 5)

    def cup(across: float, soft: float, high: float) -> float:
        flat = across - soft
        bottom = flat**2 * soft + pi * flat * soft**2 / 2 + 2 * soft**3 / 3
        return pi * (across**2 * (high - soft) + bottom)

    part.shell(2, "rod/top")
    assert size_of(model) == pytest.approx(cup(10, 5, HIGH) - cup(8, 3, HIGH - 2))


def test_outward_around_two_flush_extrudes():
    model = ecad.new("Test")
    part = model.add_part("Part")
    for name, wide, deep in (("Long", 60, 20), ("Up", 20, 60)):
        sketch = part.add_sketch(f"{name} outline")
        sketch.rectangle(wide, deep)
        part.extrude(sketch, 20, name=name)
    part.shell(2, "long/bottom", outward=True, name="Hollow")
    assert size_of(model) == pytest.approx(14912)
    [rim] = [face for face in part.faces if "long/bottom" in face.names]
    assert "up/bottom" in rim.names


def test_edges_can_be_rounded_after_outward_walls():
    model, part, plate = block()
    part.shell(2, plate.top, outward=True)
    part.fillet("shell-1/outside(plate/p1)", 1)
    before = 64 * 44 * 22 - BLOCK
    assert size_of(model) == pytest.approx(before - (4 - pi) / 4 * 22)


# Names


def test_later_steps_find_the_other_side_of_a_wall():
    model, part, plate = block()
    shell = part.shell(2, plate.top, name="Hollow")
    assert shell.inside(plate.bottom) == "hollow/inside(plate/bottom)"
    sketch = part.add_sketch("Post", on=shell.inside(plate.bottom))
    sketch.circle(10, at=(30, 20))
    part.extrude(sketch, 5, name="Post")
    part.fillet("hollow/inside(plate/p1)", 1)
    assert model.problems == []
    model.set_variable("high", 30)
    plate.resize("high")
    shell.resize(4)
    shell.open_faces("plate/l1")
    assert "isn't there" not in str(model.problems)


def test_everything_has_one_name():
    model, part, plate = block()
    shell = part.shell(2, plate.top, name="Hollow")
    shell.set_walls("plate/l1", 4)
    [made] = rebuild(model.file).parts.values()
    shapes = find_shapes(made)
    faces = [face.name for face in shapes.faces]
    assert sorted(faces) == sorted(
        [
            *(f"plate/{it}" for it in ("l1", "l2", "l3", "l4", "top", "bottom")),
            *(f"hollow/inside(plate/l{it})" for it in range(1, 5)),
            "hollow/inside(plate/bottom)",
        ]
    )
    edges = [edge.name for edge in shapes.edges]
    assert len(edges) == len(set(edges)) == 24
    for name in edges:
        assert shapes.edges[find("edge", name, shapes.edges)].name == name


def test_outward_names():
    _, part, plate = block()
    shell = part.shell(2, plate.top, outward=True, name="Hollow")
    outside = shell.inside("plate/l1")
    assert outside == "hollow/outside(plate/l1)"
    assert outside in {face.name for face in part.faces}


def test_a_face_with_two_names_has_two_inside():
    model, part, plate = block()
    sketch = part.add_sketch("Post")
    sketch.rectangle(10, 10, at=(20, 20))
    post = part.extrude(sketch, 30, name="Tower")
    shell = part.shell(2, post.top)
    names = {name for face in part.faces for name in face.names}
    assert {shell.inside(plate.bottom), shell.inside(post.bottom)} <= names
    assert model.problems == []


def test_an_inside_edge_on_an_inserted_copy():
    model, part, plate = block()
    part.shell(2, plate.top, name="Hollow")
    copy = model.insert_part(part, document=model.add_document("Other"), name="Copy")
    copy.fillet("copy/hollow/inside(copy/plate/p1)", 1)
    assert model.problems == []
    with pytest.raises(ValueError, match="isn't an edge"):
        copy.fillet("copy/hollow/inside(copy/plate/l1)", 1)


def test_faces_that_came_with_another_part():
    model, part, plate = block()
    peg = model.add_part("Peg")
    sketch = peg.add_sketch("Peg outline")
    sketch.rectangle(10, 10, at=(20, 20))
    post = peg.extrude(sketch, 30, name="Post")
    combine = part.combine(peg)
    shell = part.shell(2, post.top, name="Hollow")
    shell.set_walls(plate.top, 3)
    names = {face.name for face in part.faces}
    assert shell.inside("post/l1") in names
    combine.keep = True
    assert shell.opened == [combine.called("post/top")]
    assert model.problems == []
    assert shell.inside(combine.called("post/l1")) in {it.name for it in part.faces}


def test_a_hollow_part_is_used_on_another():
    model, part, plate = block()
    part.shell(2, plate.top, name="Hollow")
    hollow = size_of(model)
    peg = model.add_part("Peg")
    sketch = peg.add_sketch("Peg outline")
    sketch.rectangle(10, 10, at=(20, 20))
    peg.extrude(sketch, 30, name="Post")
    combine = peg.combine(part)
    assert model.problems == []
    # The post goes through the bottom of the box, and stands in the hollow.
    assert peg.volume == pytest.approx(hollow + 10 * 10 * (30 - 2))
    assert "hollow/inside(plate/l1)" in {face.name for face in peg.faces}
    combine.keep = True
    combine.operation = "cut"
    assert model.problems == []
    assert peg.volume == pytest.approx(10 * 10 * (30 - 2))
    assert part.volume == pytest.approx(hollow)
    cut = combine.called("hollow/inside(plate/bottom)")
    assert cut in {face.name for face in peg.faces}


def test_a_lost_face_is_flagged_and_can_be_picked_again():
    model, part, plate = block()
    shell = part.shell(2, plate.top)
    shell.set_walls("plate/l1", 3)
    shell.data.open = ["plate/l9"]
    where, _ = problem(model)
    assert where == "shell-1/open/item 1"
    [found] = model.problems
    assert "plate/top" in str(found.choices or found)


# What doesn't fit


def test_walls_that_are_as_thick_as_half_the_part():
    model, part, plate = block()
    part.shell(20, plate.top)
    where, message = problem(model)
    assert where == "shell-1/thickness"
    assert message == (
        'Between "plate/l1" and "plate/l3" there are only 40 mm. '
        "That leaves no room for walls of 20 mm."
    )


def test_the_wall_with_a_thickness_of_its_own_is_flagged():
    model, part, plate = block()
    shell = part.shell(2, plate.top)
    shell.set_walls("plate/bottom", 25)
    where, message = problem(model)
    assert where == "shell-1/walls/item 1/thickness"
    assert '"plate/bottom"' in message


def test_a_rounding_as_big_as_the_wall():
    model, part, plate = block()
    part.fillet(["plate/p1"], 4, name="Round")
    part.shell(4, plate.top)
    where, message = problem(model)
    assert where == "shell-1/thickness"
    assert message.startswith(
        '"round/side(plate/p1)" has a radius of 4 mm, '
        "which doesn't work with a wall of 4 mm."
    )
    assert "It works up to about 3.9 mm." in message


@pytest.mark.dormant  # `test_outward_around_two_flush_extrudes` goes the same way.
@pytest.mark.parametrize("outward", [False, True])
def test_flush_faces_do_not_fold_over(outward: bool):
    model, part, _ = block()
    sketch = part.add_sketch("Post outline")
    sketch.rectangle(10, 10)
    post = part.extrude(sketch, 30, name="Post")
    part.shell(2, post.top, outward=outward, name="Hollow")
    way = "outside" if outward else "inside"
    walls = [it for it in part.faces if f"hollow/{way}(post/l1)" in it.names]
    if outward:
        assert size_of(model) == pytest.approx(64 * 44 * 24 + 14 * 14 * 8 - 49000)
        assert [it.area for it in walls] == pytest.approx([64 * 24 + 14 * 8])
    else:
        assert size_of(model) == pytest.approx(49000 - 56 * 36 * 16 - 6 * 6 * 12)
        assert [it.area for it in walls] == pytest.approx([56 * 16 + 6 * 12])


@pytest.mark.parametrize("outward", [False, dormant(True)])
def test_a_wall_that_stands_on_an_open_face(outward: bool):
    model, part, plate = block()
    sketch = part.add_sketch("Post outline")
    sketch.rectangle(10, 40)
    part.extrude(sketch, 30, name="Post")
    shell = part.shell(2, plate.top, outward=outward)
    where, message = problem(model)
    assert where == "shell-1/open"
    assert message.startswith('The wall at "post/l2" stands on "plate/top"')
    shell.open_faces("post/l2")
    assert model.problems == []


def test_a_curve_that_ends_without_a_handle():
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    bow = ecad.PathPoint(30, 20, ahead=(0, 10))
    sketch.path([(0, 0), bow, (0, 40)], closed=True)
    leaf = part.extrude(sketch, 20, name="Leaf")
    part.shell(1, leaf.top)
    where, message = problem(model)
    assert where == "shell-1/thickness"
    assert message.startswith('"leaf/s1" has a curve that ends at a point without')


def test_smooth_neighbours_need_the_same_wall():
    model, part, plate = block()
    part.fillet(["plate/p1"], 6, name="Round")
    shell = part.shell(2, plate.top)
    shell.set_walls("plate/l1", 3)
    where, message = problem(model)
    assert where == "shell-1/walls/item 1/thickness"
    assert "runs on smoothly into" in message
    assert message.endswith("Give both the same thickness.")
    shell.set_walls("plate/l1", None)
    shell.open_faces("plate/l1")
    where, message = problem(model)
    assert where == "shell-1/open"
    assert 'Open "round/side(plate/p1)" too' in message


def test_every_face_open():
    model, part = rod()
    part.shell(2, ["rod/top", "rod/bottom", "rod/o1"])
    assert problem(model) == (
        "shell-1/open",
        "Every face is open, so there are no walls. Take one out.",
    )


def test_it_never_falls_apart():
    model, part, plate = block()
    sketch = part.add_sketch("Pocket", on=plate.top)
    sketch.circle(10, at=(30, 20))
    part.cut(sketch, 5, name="Pocket")
    part.shell(2, plate.top)
    where, message = problem(model)
    assert where == "shell-1/open"
    assert "would fall apart" in message


def test_a_part_in_two_pieces():
    model, part, _ = block()
    slit = part.add_sketch("Slit")
    slit.rectangle(10, DEEP, at=(20, 0))
    part.cut(slit)
    part.shell(1)
    where, message = problem(model)
    assert where == "shell-1/part"
    assert "several pieces" in message


def test_only_hollow_once():
    model, part, _ = block()
    part.shell(2)
    part.shell(0.5)
    where, message = problem(model)
    assert where == "shell-2/part"
    assert "hollow inside already" in message


def test_one_face_by_two_names():
    model, part, plate = block()
    lid = part.add_sketch("Lid", on=plate.top)
    side = lid.rectangle(WIDE, DEEP).right_line
    part.extrude(lid, 5, name="Lid")
    shell = part.shell(2, "plate/l2")
    shell.set_walls(f"lid-2/{side}", 3)
    where, message = problem(model)
    assert where == "shell-1/walls/item 1/faces/item 1"
    assert 'is the same face as "plate/l2"' in message


@pytest.mark.parametrize("size", ["-2", "wall - 2", "1 +"])
def test_a_thickness_that_is_none(size: str):
    model, part, _ = block()
    model.set_variable("wall", 2)
    part.shell(1).data.thickness = size
    where, _ = problem(model)
    assert where == "shell-1/thickness"


# Files and scripts


def test_the_file_holds_it():
    model, part, plate = block()
    shell = part.shell("2 + 1", plate.top, outward=True, description="For the lid")
    shell.set_walls(plate.bottom, 4)
    assert parse(to_text(model.file)) == (model.file, [])
    step = shell.data.model_dump(exclude_none=True)
    assert step == {
        "id": "shell-1",
        "name": shell.name,
        "kind": "shell",
        "description": "For the lid",
        "part": part.id,
        "thickness": "2 + 1",
        "open": ["plate/top"],
        "walls": [{"faces": ["plate/bottom"], "thickness": 4}],
        "outward": True,
    }


def test_the_file_refuses_what_is_no_face():
    model, part, _ = block()
    shell = part.shell(2)
    shell.data.open = ["plate/p1", "plate/top", "plate/top"]
    messages = [str(it) for it in check(model.file)]
    assert any("isn't a face" in it for it in messages)
    assert any("twice" in it for it in messages)


def test_a_script_can_change_it():
    model, part, plate = block()
    shell = part.shell(2, name="Hollow")
    assert model.shells["hollow"].thickness == 2
    assert (shell.opened, shell.walls, shell.outward) == ([], [], False)
    shell.open_faces([plate.top, part.face("plate/l1")])
    assert shell.opened == ["plate/top", "plate/l1"]
    shell.set_walls([plate.bottom, "plate/l2"], 3)
    shell.set_walls("plate/l2", 4)
    assert shell.walls == [(3, ["plate/bottom"]), (4, ["plate/l2"])]
    shell.close_faces("plate/l1")
    shell.open_faces("plate/l2")
    shell.set_walls("plate/bottom", None)
    assert shell.opened == ["plate/top", "plate/l2"]
    assert shell.walls == []
    shell.outward = True
    assert shell.outward
    assert model.problems == []


def test_what_python_refuses_right_away():
    model, part, plate = block()
    for size in (0, -1):
        with pytest.raises(ValueError, match="thickness"):
            part.shell(size)
    with pytest.raises(ValueError, match="isn't a face"):
        part.shell(1, "plate/p1")
    with pytest.raises(ValueError, match="isn't a face"):
        part.shell(1, "XY")
    with pytest.raises(TypeError):
        part.shell(1, 5)  # pyrefly: ignore[bad-argument-type]
    shell = part.shell(1, plate.top)
    with pytest.raises(ValueError, match="is open"):
        shell.set_walls(plate.top, 2)
    with pytest.raises(ValueError, match="is open"):
        shell.inside(plate.top)
    with pytest.raises(ValueError, match="isn't open"):
        shell.close_faces(plate.bottom)
    with pytest.raises(ValueError, match="at least one"):
        shell.open_faces([])
    assert len(model.shells) == 1


def test_a_copy_of_the_part_has_it_too():
    model, part, plate = block()
    part.shell(2, plate.top)
    model.documents["test"].duplicate_parts([part], (100, 0, 0))
    assert model.problems == []
    sizes = [volume(it.shape) for it in rebuild(model.file).parts.values()]
    assert sizes == pytest.approx([BLOCK - 56 * 36 * 18] * 2)


def test_what_changed_in_words():
    model, part, plate = block()
    before = model.file.model_copy(deep=True)
    shell = part.shell(2, plate.top, name="Hollow")
    [made] = compare(before, model.file)
    assert "with walls of 2 mm, open at" in str(made)
    before = model.file.model_copy(deep=True)
    shell.resize(3)
    shell.set_walls("plate/l1", 5)
    shell.outward = True
    text = "\n".join(map(str, compare(before, model.file)))
    assert "from 2 to 3 mm" in text
    assert "now has walls of 5 mm at plate/l1" in text
    assert "now puts its walls outward" in text
    before = model.file.model_copy(deep=True)
    shell.close_faces(plate.top)
    [closed] = compare(before, model.file)
    assert str(closed).endswith('Shell "Hollow" is closed now.')


def test_what_is_made_can_be_saved_as_step(tmp_path_factory: pytest.TempPathFactory):
    model, part, plate = block()
    part.shell(2, plate.top)
    [made] = rebuild(model.file).parts.values()
    file = tmp_path_factory.mktemp("step") / "it.step"
    export_step(made.shape, file)
    assert import_step(file).volume == pytest.approx(BLOCK - 56 * 36 * 18)


def test_names_stay_when_the_part_grows():
    _, part, plate = block()
    part.shell(2, plate.top, name="Hollow")
    plain = {face.name for face in part.faces}
    plate.resize(35)
    assert {face.name for face in part.faces} == plain


# Against walls worked out in another way


def cross(a: complex, b: complex) -> float:
    return (a.conjugate() * b).imag


def moved_in(corners: list[complex], walls: list[float]) -> list[complex] | None:
    """Where the lines meet after each has moved in, or nothing if one is used up."""
    count = len(corners)
    along = [corners[(i + 1) % count] - corners[i] for i in range(count)]
    along = [it / abs(it) for it in along]
    lines = [corners[i] + 1j * along[i] * walls[i] for i in range(count)]
    new = []
    for i in range(count):  # The corner between the line before it and its own.
        turn = cross(along[i - 1], along[i])
        far = cross(lines[i] - lines[i - 1], along[i]) / turn
        new.append(lines[i - 1] + along[i - 1] * far)
    left = [new[(i + 1) % count] - new[i] for i in range(count)]
    if any(
        (it * way.conjugate()).real < 0.05 for it, way in zip(left, along, strict=True)
    ):
        return None
    for i in range(count):
        for j in range(i + 2, count - (i == 0)):
            a, b, c, d = new[i], new[i] + left[i], new[j], new[j] + left[j]
            apart = cross(b - a, c - a) * cross(b - a, d - a) > 0
            if not apart and cross(d - c, a - c) * cross(d - c, b - c) <= 0:
                return None
    return new


def area(corners: list[complex]) -> float:
    return sum(cross(corners[i - 1], it) for i, it in enumerate(corners)) / 2


@pytest.mark.parametrize("seed", only_awake([38], range(1, 41)))
def test_random_outlines(seed: int):
    dice = Random(seed)
    count = dice.randint(3, 8)
    corners = [
        rect(dice.uniform(12, 40), 2 * pi * (i + dice.uniform(0, 0.6)) / count)
        for i in range(count)
    ]
    outward = dice.random() < 0.4
    usual = dice.choice([1, 2, 3, 6])
    walls = [dice.choice([usual, usual, usual / 2, usual * 1.5]) for _ in corners]
    floor, high = dice.choice([usual, 1.5]), 15

    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    lines = sketch.path([(it.real, it.imag) for it in corners], closed=True).shapes
    plate = part.extrude(sketch, high, name="Plate")
    shell = part.shell(usual, plate.top, outward=outward)
    shell.set_walls(plate.bottom, floor)
    for line, wall in zip(lines, walls, strict=True):
        shell.set_walls(plate.side(line), wall)

    sign = -1 if outward else 1
    new = moved_in(corners, [sign * it for it in walls])
    if new is None or (not outward and floor >= high):
        assert model.problems
        return
    hollow = area(new) * (high - sign * floor)
    assert size_of(model) == pytest.approx(abs(area(corners) * high - hollow), rel=1e-6)
