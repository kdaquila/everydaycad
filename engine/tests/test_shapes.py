"""Faces, edges and corners have names that last, and can be measured by them."""

import random
from math import cos, pi, sin, sqrt

import pytest
from build123d import Edge as CadEdge
from build123d import Face as CadFace
from build123d import Vector, Wire
from dormant import only_awake

import everydaycad as ecad
from everydaycad.api import Part
from everydaycad.naming import extrude
from everydaycad.shapes import NameLost, find_shapes


def plate(width: float = 60) -> tuple[ecad.Model, Part]:
    """60 x 40 x 8, with a corner on the origin."""
    model = ecad.new("Test")
    model.set_variable("width", width)
    part = model.add_part("Plate")
    sketch = part.add_sketch("Outline")
    sketch.rectangle("width", 40)
    part.extrude(sketch, 8, name="Plate")
    return model, part


def groove(part: Part, at: float = 25, width: float = 10) -> None:
    sketch = part.add_sketch("Groove outline", on="plate/top")
    sketch.rectangle(width, 40, at=(at, 0))
    part.cut(sketch, 3, name="Groove")


def test_every_edge_and_corner_of_a_plate_has_a_name():
    _, part = plate()
    assert {edge.name for edge in part.edges} == {
        *(f"plate/bottom & plate/l{i}" for i in range(1, 5)),
        *(f"plate/l{i} & plate/top" for i in range(1, 5)),
        "plate/p1",
        "plate/p2",
        "plate/p3",
        "plate/p4",
    }
    assert part.edge("plate/top & plate/l1").length == 60
    assert part.edge("plate/p1") == part.edge("plate/l4 & plate/l1")
    assert part.edge("plate/p1").ends == [(0, 0, 0), (0, 0, 8)]
    assert len(part.corners) == 8
    assert part.corner("plate/l1 & plate/l2 & plate/top").at == (60, 0, 8)


def test_a_hole_has_two_round_edges_and_no_seam():
    _, part = plate()
    sketch = part.add_sketch("Hole outline", on="plate/top")
    sketch.circle(6, at=(20, 20))
    part.cut(sketch, name="Hole")
    assert len(part.edges) == 14
    assert len(part.corners) == 8
    edge = part.edge("hole/o1 & plate/top")
    assert (edge.kind, edge.radius, edge.center) == ("circle", 3, (20, 20, 8))
    assert edge.ends == []
    assert edge.length == pytest.approx(6 * pi)
    face = part.face("hole/o1")
    assert (face.kind, face.radius) == ("cylinder", 3)
    assert face.area == pytest.approx(6 * pi * 8)


def test_the_pieces_of_a_split_face_are_told_apart_by_what_they_touch():
    model, part = plate()
    groove(part)
    left = part.face("plate/top[near plate/l4]")
    assert (left.center, left.names) == ((12.5, 20, 8), ["plate/top"])
    with pytest.raises(
        NameLost, match=r"is now 2 faces: .*near plate/l2.*near plate/l4"
    ):
        part.face("plate/top")
    # An edge that was split is told apart the same way.
    assert part.edge("plate/l1 & plate/top[near plate/l4]").length == 25

    model.set_variable("width", 90)
    assert part.face("plate/top[near plate/l4]").area == 25 * 40
    assert part.face("plate/top[near plate/l2]").area == 55 * 40

    # A sketch can go on one piece.
    peg = part.add_sketch("Peg outline", on="plate/top[near plate/l4]")
    peg.circle(4, at=(10, 20))
    part.extrude(peg, 5, name="Peg")
    assert model.problems == []


def test_a_piece_that_was_cut_away_is_not_mistaken_for_the_other():
    _, part = plate()
    groove(part, at=0, width=30)  # takes the left piece with it
    assert part.face("plate/top").center == (45, 20, 8)
    assert part.face("plate/top[near plate/l2]").center == (45, 20, 8)
    with pytest.raises(NameLost, match="There is no face"):
        part.face("plate/top[near plate/l4]")


def test_pieces_that_nothing_tells_apart_are_only_counted():
    part = ecad.new("Test").add_part("Disc")
    sketch = part.add_sketch("Outline")
    sketch.circle(40)
    part.extrude(sketch, 8, name="Disc")
    slot = part.add_sketch("Slot outline", on="disc/top")
    slot.rectangle(10, 60, at=(-5, -30))
    part.cut(slot, 3, name="Slot")
    # Both ends of the slot's floor lie between the same two faces, and touch the same.
    # Only where they start and end tells them apart.
    ends = [e for e in part.edges if e.name.startswith("disc/o1 & slot/bottom")]
    assert [edge.name for edge in ends] == [
        "disc/o1 & slot/bottom[from slot/l2, to slot/l4, along -x]",
        "disc/o1 & slot/bottom[from slot/l4, to slot/l2, along x]",
    ]
    assert all(edge.lasting for edge in ends)

    # Both rims of a hole across it go all the way round, so they don't start anywhere.
    hole = part.add_sketch("Hole outline", on="XZ")
    hole.circle(2, at=(0, 2.5))
    part.cut(hole, 30, back=30, name="Hole")
    rims = [e for e in part.edges if e.name.startswith("disc/o1 & hole/o1")]
    assert [edge.name for edge in rims] == [
        "disc/o1 & hole/o1 (1 of 2)",
        "disc/o1 & hole/o1 (2 of 2)",
    ]
    assert not any(edge.lasting for edge in rims)
    for name in ("disc/o1 & slot/bottom", "disc/o1 & hole/o1", rims[0].name):
        with pytest.raises(NameLost):
            part.edge(name)
    with pytest.raises(NameLost, match="nothing tells them apart"):
        part.edge("disc/o1 & hole/o1")


def test_the_oldest_name_is_the_one_to_go_by():
    _, part = plate()
    more = part.add_sketch("More outline", on="plate/l2")
    shape = more.rectangle(40, 8)
    annex = part.extrude(more, 20, name="Annex")
    flush, front = annex.side(shape.top_line), annex.side(shape.left_line)
    top = part.face(flush)
    assert top.name == "plate/top"
    assert set(top.names) == {"plate/top", flush}
    assert part.edge(f"{flush} & plate/l1") == part.edge(f"plate/top & {front}")


def test_distance_and_angle():
    model, part = plate()
    top, bottom, side = (part.face(f"plate/{n}") for n in ("top", "bottom", "l1"))
    assert ecad.distance(top, bottom) == 8
    assert ecad.distance(top, side) == 0
    assert ecad.angle(top, bottom) == 0
    assert ecad.angle(top, side) == 90
    assert ecad.angle(part.edge("plate/p1"), top) == 90
    assert ecad.angle(part.edge("plate/p1"), side) == 0
    corners = [
        part.corner(f"plate/{a} & plate/{b} & plate/top")
        for a, b in (("l1", "l4"), ("l2", "l3"))
    ]
    assert ecad.distance(*corners) == pytest.approx((60**2 + 40**2) ** 0.5)
    assert ecad.angle(*corners) is None

    other = model.add_part("Other")
    sketch = other.add_sketch("Far outline")
    sketch.rectangle(5, 5, at=(100, 0))
    other.extrude(sketch, 5, name="Other")
    assert ecad.distance(part, other) == 40


def boss(part: Part) -> None:
    """On top of the plate, and flush with it all around."""
    sketch = part.add_sketch("Boss outline", on="plate/top")
    sketch.rectangle(60, 40)
    part.extrude(sketch, 10, name="Boss")


def test_an_edge_keeps_the_names_of_all_the_points_that_made_it():
    _, part = plate()
    boss(part)
    whole = part.edge("plate/p1")
    assert part.edge("boss/p1") == whole
    assert whole.length == 18

    # With the plate's own piece cut away, its name doesn't move to the boss's.
    bite = part.add_sketch("Bite outline", on="plate/bottom")
    bite.rectangle(10, 10, at=(0, -10))
    part.cut(bite, 8, name="Bite")
    assert part.edge("boss/p1").ends == [(0, 0, 8), (0, 0, 18)]
    with pytest.raises(NameLost):
        part.edge("plate/p1")


def test_a_line_and_an_arc_that_meet_twice_make_two_edges():
    line = CadEdge.make_line((-10, 0), (10, 0))
    arc = CadEdge.make_three_point_arc((10, 0), (0, 10), (-10, 0))
    face = CadFace(Wire([line, arc]))
    sides = {
        "l1": face.edges().sort_by_distance((0, 0))[0],
        "a1": face.edges().sort_by_distance((0, 10))[0],
    }
    left, right = sorted(face.vertices(), key=lambda vertex: vertex.X)
    ends = {"p1": left, "p2": right}
    solid = extrude("disc", face, sides.items(), ends, Vector(0, 0, 5), reverse=False)
    rising = {
        edge.name: edge.shape.center().X
        for edge in find_shapes(solid).edges
        if len(edge.points) == 1
    }
    assert rising == {"disc/p1": -10, "disc/p2": 10}


def looked_up(part: Part) -> int:
    """Checks that every name finds its own thing again. Returns how many there were."""
    count = 0
    for things, find in (
        (part.faces, part.face),
        (part.edges, part.edge),
        (part.corners, part.corner),
    ):
        assert len({thing.name for thing in things}) == len(things)
        for thing in things:
            if thing.lasting:
                assert find(thing.name) is thing
                count += 1
    return count


def test_every_name_that_is_listed_can_be_looked_up():
    _, part = plate()
    more = part.add_sketch("More outline", on="plate/l2")
    shape = more.rectangle(40, 8)
    annex = part.extrude(more, 40, name="Annex")
    across = part.add_sketch("Across outline", on=annex.side(shape.top_line))
    across.rectangle(8, 40, at=(75, 0))
    part.cut(across, 3, name="Across")
    # The far piece is only the annex's, but the near one has that name as well.
    with pytest.raises(NameLost):
        part.face(annex.side(shape.top_line))
    assert looked_up(part) > 30


@pytest.mark.parametrize("seed", only_awake(range(3), range(8)))
def test_names_in_random_models(seed: int):
    chance = random.Random(seed)
    _, part = plate()
    for step in range(5):
        place = chance.choice(["XY", "XZ", "plate/bottom"])
        sketch = part.add_sketch(f"S{step}", on=place)
        width, height = chance.choice([5, 10, 60]), chance.choice([4, 8, 40])
        at = (chance.choice([-5, 0, 20, 45]), chance.choice([-20, 0, 4]))
        sketch.rectangle(width, height, at=at)
        if chance.random() < 0.5:
            made = part.cut(sketch, chance.choice([None, 3]), name=f"Cut {step}")
        else:
            distance, keep = chance.choice([8, 12]), chance.random() < 0.5
            made = part.extrude(sketch, distance, name=f"Add {step}", keep_lines=keep)
        try:
            assert part.volume
            assert part.solid.is_valid
        except ecad.BuildError:  # It missed the part.
            made.remove()
            sketch.remove()
    assert looked_up(part) > 20


def test_curved_edges_and_faces_are_measured_exactly():
    # A round hole, straight down through a steep slope.
    model = ecad.new("Test")
    wedge = model.add_part("Wedge")
    outline = wedge.add_sketch("Outline", on="XZ")
    corners = [(0, 0), (60, 0), (60, 10), (0, 310)]
    for start, end in zip(corners, corners[1:] + corners[:1], strict=True):
        outline._line(outline._point(*start), outline._point(*end))
    wedge.extrude(outline, 40)
    hole = wedge.add_sketch("Hole outline")
    hole.circle(20, at=(30, -20))
    wedge.cut(hole, name="Hole")
    [slanted] = [edge for edge in wedge.edges if edge.kind == "ellipse"]
    assert slanted.length == pytest.approx(213.938602, abs=1e-5)

    # Two round holes that cross.
    block = model.add_part("Block")
    outline = block.add_sketch("Block outline")
    outline.rectangle(60, 40)
    block.extrude(outline, 40)
    down, across = block.add_sketch("Down"), block.add_sketch("Across", on="XZ")
    down.circle(17, at=(30, 20))
    block.cut(down, name="Down hole")
    before = block.volume
    across.circle(16, at=(30, 20))
    block.cut(across, name="Across hole")
    assert block.face("down-hole/o1").area == pytest.approx(1657.17656, abs=1e-4)
    # What the second hole adds, by slices straight across both.
    slices, radius, other = 200_000, 8.0, 8.5
    both = 0.0
    for i in range(slices):
        turn = pi * ((i + 0.5) / slices - 0.5)  # evens out the ends
        x = radius * sin(turn)
        both += 4 * radius * cos(turn) * sqrt(other**2 - x**2) * radius * cos(turn)
    both *= pi / slices
    expected = before - pi * radius**2 * 40 + both
    assert block.volume == pytest.approx(expected, abs=1e-4)


def test_a_side_has_the_name_of_its_line_too():
    model, part = plate()
    outline = model.sketches["outline"]
    outline.rename_shape("l1", "felt seat")
    seat = part.face("plate/felt seat")
    assert seat.names == ["plate/l1", "plate/felt seat"]
    assert seat.name == "plate/l1"  # the id goes first, so old references still fit
    assert part.face("plate/l1") == seat
    assert part.edge("plate/felt seat & plate/top").length == 60
    assert model.extrudes["plate"].side("felt seat") == "plate/l1"

    # A sketch can be put there by name, and the file has the id.
    peg = part.add_sketch("Peg outline", on="plate/felt seat")
    assert peg.on == "plate/l1"
    peg.circle(4, at=(10, 4))
    part.extrude(peg, 5, name="Peg")
    outline.rename_shape("felt seat", "front")
    assert model.problems == []
    assert part.face("plate/front").names == ["plate/l1", "plate/front"]
    with pytest.raises(NameLost, match="There is no face"):
        part.face("plate/felt seat")

    groove(part)
    assert part.face("plate/l3[near plate/l4]") == part.face("plate/l3")
    outline.rename_shape("l4", "left end")
    assert part.face("plate/top[near plate/left end]").center == (12.5, 20, 8)


def test_a_name_that_two_lines_share_is_never_a_guess():
    model, part = plate()
    outline = model.sketches["outline"]
    for line in ("l1", "l3"):
        outline.rename_shape(line, "rail")
    with pytest.raises(NameLost, match="is now 2 faces: plate/l1, plate/l3"):
        part.face("plate/rail")
    with pytest.raises(ValueError, match="Use an id: l1, l3"):
        model.extrudes["plate"].side("rail")
    # Even if only one still has a side, as renaming that one would lose the sketch.
    wall = part.add_sketch("Wall outline", on="plate/l3")
    wall.rectangle(60, 8, at=(-60, 0))
    part.extrude(wall, 5, name="Wall")
    assert part.face("plate/rail") == part.face("plate/l1")
    with pytest.raises(ValueError, match="Use an id: l1, l3"):
        part.add_sketch("Lost", on="plate/rail")
    part.add_sketch("Lost", on="plate/l1").data.on = "plate/rail"
    assert "Use an id: l1, l3" in str(model.problems[0])


def tab(part: Part, start: float = 60, *, keep_lines: bool = True) -> None:
    """Flush with the plate, and 20 longer."""
    sketch = part.add_sketch("Tab outline")
    sketch.rectangle(80 - start, 40, at=(start, 0))
    part.extrude(sketch, 8, name="Tab", keep_lines=keep_lines)


@pytest.mark.parametrize("start", [60, 40])
def test_the_line_where_an_add_meets_the_part_can_stay(start: float):
    model, part = plate()
    tab(part, start)
    # Where they overlap, it was the plate's already, so the line is at its end.
    assert part.face("plate/top").area == pytest.approx(60 * 40)
    assert part.face("tab/top").area == pytest.approx(20 * 40)
    line = part.edge("plate/top & tab/top")
    assert sorted(line.ends) == [(60, 0, 8), (60, 40, 8)]
    assert (len(part.faces), len(part.edges)) == (10, 20)
    assert part.volume == pytest.approx(80 * 40 * 8)
    assert looked_up(part) == 10 + 20 + len(part.corners)

    tab_step = model.extrudes["tab"].data
    tab_step.keep_lines = False
    assert (len(part.faces), len(part.edges)) == (6, 12)
    assert part.face("plate/top") == part.face("tab/top")


def test_a_kept_line_lasts_through_later_steps():
    _, part = plate()
    tab(part)
    slot = part.add_sketch("Slot outline", on="plate/top")
    slot.rectangle(40, 10, at=(40, 15))
    part.cut(slot, 3, name="Slot")
    assert part.edge("plate/top & tab/top[near plate/l1, tab/l1]").length == 15
    assert part.face("slot/bottom").area == pytest.approx(400)
    # The next add doesn't ask for it, so only the older line stays.
    more = part.add_sketch("More outline")
    more.rectangle(20, 40, at=(80, 0))
    part.extrude(more, 8, name="More")
    assert part.face("more/top") == part.face("tab/top")
    assert part.face("plate/top") != part.face("tab/top")


def test_a_round_line_can_stay_and_nothing_is_lost_inside():
    part = ecad.new("Test").add_part("Pin")
    for on, name in (("XY", "Pin"), ("pin/top", "Tip")):
        sketch = part.add_sketch("Circle", on=on)
        sketch.circle(6)
        part.extrude(sketch, 10, name=name, keep_lines=on != "XY")
    assert part.edge("pin/o1 & tip/o1").center == (0, 0, 10)
    # This one adds only below the plate, and its top lies in the plate's.
    _, part = plate()
    post = part.add_sketch("Post outline")
    post.rectangle(10, 10, at=(20, 20))
    part.extrude(post, 8, back=5, name="Post", keep_lines=True)
    assert part.face("post/top") == part.face("plate/top")
    assert part.face("post/bottom").center == (25, 25, -5)


def boxes(*places: tuple[float, float, float, float, float, bool]) -> Part:
    """Boxes called a, b and c, by x, y, width, depth and height. Flag: keep lines."""
    part = ecad.new("Test").add_part("Part")
    for name, (x, y, width, depth, height, keep) in zip("abc", places, strict=True):
        sketch = part.add_sketch(f"{name} outline")
        sketch.rectangle(width, depth, at=(x, y))
        part.extrude(sketch, height, name=name, keep_lines=keep)
    return part


def test_a_line_goes_when_a_later_add_joins_both_sides_round_its_end():
    first, corner = (0, 0, 20, 20, 8, False), (20, 10, 10, 10, 8)
    part = boxes(first, (20, 0, 10, 10, 8, True), (*corner, False))
    assert part.face("a/top").names == ["a/top", "b/top", "c/top"]
    assert (len(part.faces), len(part.edges)) == (7, 15)  # a and b's fronts stay apart
    assert part.edge("a/l1 & b/l1").length == 8
    assert part.solid.is_valid

    part = boxes(first, (20, 0, 10, 10, 8, True), (*corner, True))
    assert part.edge("a/top & b/top").length == 10

    # This one used to give a solid with a face that touches itself.
    part = boxes(first, (5, 10, 15, 20, 4, True), (20, 10, 10, 20, 8, False))
    assert part.solid.is_valid
    assert part.face("a/bottom").names == ["a/bottom", "b/bottom", "c/bottom"]
    assert looked_up(part) > 20


def housing(
    kind: str = "upright", x: float = 30, wide: float = 30
) -> tuple[ecad.Model, Part]:
    """A plate of 60 x 20 x 4 with a round housing that cuts its top in two, so that it
    meets both halves of it."""
    model = ecad.new("Test")
    for name, value in {"x": x, "wide": wide, "length": 60}.items():
        model.set_variable(name, value)
    part = model.add_part("Plate")
    leaning = part.add_plane("Leaning", toward_y=25 if kind == "slanted" else 0)
    outline = part.add_sketch("Outline", on=leaning)
    outline.rectangle("length", 20)
    part.extrude(outline, 4, name="Plate")
    if kind == "lying":
        circle = part.add_sketch("Circle", on="XZ")
        circle.circle("wide", at=("x", 2))
        part.extrude(circle, 5, back=30, name="Housing")
    else:
        below = kind == "below"  # That sketch looks down, so its y goes the other way.
        circle = part.add_sketch("Circle", on="plate/bottom" if below else "XY")
        circle.circle("wide", at=("x", -9 if below else 9))
        part.extrude(circle, 25, back=15, name="Housing")
    return model, part


LEFT, RIGHT = (
    f"plate/top & housing/o1[near plate/top[near plate/{side}]]"
    for side in ("l4", "l2")
)


def reach(part: Part, name: str) -> tuple[float, float]:
    """How far an edge goes to the left and to the right."""
    box = part.edge(name).exact.bounding_box()
    return box.min.X, box.max.X


@pytest.mark.parametrize("kind", ["upright", "below", "lying", "slanted"])
def test_both_edges_of_a_wide_housing_can_be_rounded_and_bevelled(kind: str):
    model, part = housing(kind, wide=30 if kind != "lying" else 14)
    assert all(edge.lasting for edge in part.edges)
    assert {LEFT, RIGHT} <= {edge.name for edge in part.edges}
    assert reach(part, LEFT)[1] <= 30 <= reach(part, RIGHT)[0]
    size = 0.4 if kind == "slanted" else 1.5  # There is less room at a sharp corner.
    left = part.fillet(LEFT, size, name="Left")
    right = part.chamfer(RIGHT, size, name="Right")
    assert not model.problems
    for step, its in ((left, LEFT), (right, RIGHT)):
        # The seam of a slanted one leaves its face in two pieces.
        new = [face for face in part.faces if step.side(its).split("[")[0] in face.name]
        middles = [face.exact.bounding_box().center().X for face in new]
        assert middles
        assert all((middle < 30) == (its == LEFT) for middle in middles)


def test_the_faces_of_two_such_fillets_have_names_of_their_own():
    model, part = housing()
    soft = part.fillet([LEFT, RIGHT], 1.5, name="Soft")
    assert not model.problems
    boxes = [part.face(soft.side(name)).exact.bounding_box() for name in (LEFT, RIGHT)]
    assert boxes[0].max.X < 30 < boxes[1].min.X
    assert all(thing.lasting for thing in (*part.faces, *part.edges))


def test_an_edge_of_a_wide_housing_stays_the_same_one_or_is_lost():
    model, part = housing()
    for name, value in {"wide": 24, "x": 26, "length": 70}.items():
        model.set_variable(name, value)
        x = model.work_out("x")
        assert reach(part, LEFT)[1] <= x <= reach(part, RIGHT)[0], name
    part.fillet(["plate/p1", "plate/p3"], 2)
    assert reach(part, LEFT)[1] <= 26 <= reach(part, RIGHT)[0]

    # On the other side the sketch looks the other way, so the housing sticks out at one
    # side only. The two edges are one then, and that has both names.
    model.sketches["circle"].put_on("plate/bottom")
    assert part.edge(LEFT) == part.edge(RIGHT) == part.edge("plate/top & housing/o1")

    # Over one end, only the edge at the other end is left.
    _, part = housing(x=5)
    assert reach(part, RIGHT)[0] > 5
    with pytest.raises(NameLost):
        part.edge(LEFT)
    _, part = housing(x=55)
    assert reach(part, LEFT)[1] < 55
    with pytest.raises(NameLost):
        part.edge(RIGHT)


def test_a_fillet_on_an_edge_that_is_gone_is_a_problem():
    model, part = housing()
    part.fillet(LEFT, 1.5, name="Soft")
    before = part.volume
    model.set_variable("x", 5)
    [problem] = model.problems
    assert LEFT in problem.message
    model.set_variable("x", 30)
    assert not model.problems
    assert part.volume == pytest.approx(before)


def test_where_two_halves_only_touch_each_edge_has_its_own():
    # As wide as the plate, the housing leaves both halves of the top with one point in
    # common at each side, and both edges end there.
    model = ecad.new("Test")
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline")
    outline.rectangle(60, 20)
    part.extrude(outline, 4, name="Plate")
    circle = part.add_sketch("Circle", on="plate/top")
    circle.circle(20, at=(30, 10))
    part.extrude(circle, 10, back=14, name="Housing")
    assert reach(part, LEFT)[1] == pytest.approx(30)
    assert reach(part, RIGHT)[0] == pytest.approx(30)


def test_names_that_go_by_a_seam_still_work_but_are_not_given_any_more():
    # The seam of the housing splits the edge at the right, so this only fits the left
    # one. If the seam came out at the left, it would fit the right one.
    _, part = housing()
    older = "housing/o1 & plate/top[near plate/l1, plate/l3]"
    assert part.edge(older).name == LEFT


def test_two_edges_between_all_the_same_faces_say_where_they_start_and_end():
    model = ecad.new("Test")
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline")
    outline.rectangle(60, 40)
    part.extrude(outline, 4, name="Plate")
    circle = part.add_sketch("Circle", on=part.add_plane("Inside", "YZ", offset=10))
    circle.circle(10, at=(20, 4))
    part.extrude(circle, 40, name="Housing")
    alike = [
        edge for edge in part.edges if edge.name.startswith("plate/top & housing/o1")
    ]
    assert [edge.lasting for edge in alike] == [True, True]
    assert all("[from housing/" in edge.name for edge in alike)
    with pytest.raises(NameLost, match=r"is now 2 edges.* Pick one"):
        part.edge("plate/top & housing/o1")
