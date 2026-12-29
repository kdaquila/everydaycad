"""Extrudes that go up to something. Each volume is worked out by hand."""

from collections.abc import Callable
from itertools import pairwise
from math import asin, cos, pi, radians, sqrt
from typing import Any

import pytest
from dormant import dormant

import everydaycad as ecad
from everydaycad.api import Extrude, Part, PathPoint, Sketch
from everydaycad.format_types import FaceExtent, PairConstraint
from everydaycad.measure import volume
from everydaycad.rebuild import rebuild


def near(value: float) -> Any:
    return pytest.approx(value, rel=1e-6)


def size(part: Part) -> float:
    built = part._model.rebuild()
    assert [str(problem) for problem in built.problems] == []
    solid = built.parts[part.id]
    assert solid.raw.is_valid and solid.shape.is_valid
    assert all(solid.names.values())  # Every face has a name.
    return volume(solid.shape)


def problem(model: ecad.Model) -> str:
    [only] = model.problems
    return str(only)


def bar(model: ecad.Model, name: str, *around: Any) -> tuple[Part, Extrude, list[str]]:
    """A part 100 mm long in y, from how it looks from the front, in x and z. Gives back
    its sides, one for each point it goes on from."""
    part = model.add_part(name)
    front = part.add_sketch(f"{name} front", on="XZ")
    drawn = front.path([*around], closed=True)
    step = part.extrude(front, 50, back=50, name=name)
    return part, step, [step.side(line) for line in drawn.shapes]


def square(part: Part, half: float, on: str = "XY", at: float = 0) -> Sketch:
    """From -half to half in x, and 10 mm wide in y."""
    sketch = part.add_sketch("Square", on=on)
    sketch.rectangle(2 * half, 10, at=(at - half, -5))
    return sketch


def under_arc(radius: float, half: float) -> float:
    """The area under the top of a circle, from -half to half."""
    return half * sqrt(radius**2 - half**2) + radius**2 * asin(half / radius)


@pytest.mark.parametrize("half", [5, 40])  # 40 is much wider than the face
def test_up_to_a_leaning_face(half: float):
    model = ecad.new("Test")
    # Its underside rises by 1 in every 4.
    _, _, sides = bar(model, "Roof", (-20, 45), (20, 55), (20, 80), (-20, 80))
    post = model.add_part("Post")
    up = post.extrude(square(post, half, at=3), up_to=sides[0])
    assert size(post) == near(2 * half * 10 * (50 + 3 / 4))
    assert post.face(up.top).area == near(2 * half * 10 * sqrt(1 + 1 / 16))
    assert post.face(up.bottom).area == near(2 * half * 10)


@pytest.mark.parametrize("half", [4, 10])  # 10 is exactly as wide as the cylinder
def test_up_to_the_outside_of_a_cylinder(half: float):
    model = ecad.new("Test")
    pipe = model.add_part("Pipe")
    round_ = pipe.add_sketch("Round", on="XZ")
    circle = round_.circle(20, at=(0, 50))
    across = pipe.extrude(round_, 50, back=50)
    post = model.add_part("Post")
    up = post.extrude(square(post, half), up_to=across.side(circle.circle_id))
    assert size(post) == near(10 * (2 * half * 50 - under_arc(10, half)))
    assert post.face(up.top).radius == near(10)


@pytest.mark.parametrize("half", [3, 8, 10])  # 8 and 10 go on past the face
def test_up_to_a_hollow_face(half: float):
    model = ecad.new("Test")
    block = model.add_part("Block")
    front = block.add_sketch("Front", on="XZ")
    # A hollow from x = -6 to 6, with its center at a height of 20.
    ends = front.path([(6, 28), (12, 28), (12, 50), (-12, 50), (-12, 28), (-6, 28)])
    arc = front.arc((6, 28), (-6, 28), 10)
    front.data.constraints += [
        PairConstraint(id=id, kind="coincident", items=(a, b))
        for id, a, b in (
            ("c90", ends.points[0], arc.start),
            ("c91", ends.points[-1], arc.end),
        )
    ]
    step = block.extrude(front, 50, back=50)
    post = model.add_part("Post")
    post.extrude(square(post, half), up_to=step.side(arc.arc_id))
    assert size(post) == near(10 * (2 * half * 20 + under_arc(10, half)))


def hill(model: ecad.Model) -> str:
    """The underside of a part, curved like a hill from x = -6 to 6."""
    _, _, sides = bar(
        model,
        "Block",
        PathPoint(-6, 20, "free", ahead=(0, 8)),
        PathPoint(6, 20, "free", behind=(0, 8)),
        (12, 20),
        (12, 50),
        (-12, 50),
        (-12, 20),
    )
    return sides[0]


def test_up_to_a_face_of_a_free_curve():
    model = ecad.new("Test")
    face = hill(model)
    post = model.add_part("Post")
    post.extrude(square(post, 6), up_to=face)
    # With its handles straight up, the curve covers 3/5 of a box as high as they are.
    assert size(post) == near(10 * (12 * 20 + 12 * 8 * 3 / 5))


def test_a_free_curve_has_no_more_than_there_is():
    model = ecad.new("Test")
    face = hill(model)
    post = model.add_part("Post")
    post.extrude(square(post, 7), up_to=face, name="Post")
    assert "doesn't reach across all of this" in problem(model)
    [lost] = model.problems
    assert lost.where.endswith("/steps/post/extent/face")
    assert face in [choice.name for choice in lost.choices]


def test_a_cylinder_that_is_too_thin_is_refused():
    model = ecad.new("Test")
    pipe = model.add_part("Pipe")
    round_ = pipe.add_sketch("Round", on="XZ")
    circle = round_.circle(20, at=(0, 50))
    across = pipe.extrude(round_, 50, back=50)
    post = model.add_part("Post")
    post.extrude(square(post, 11), up_to=across.side(circle.circle_id))
    assert "doesn't reach across all of this" in problem(model)


def plate() -> tuple[ecad.Model, Part, Extrude]:
    """60 x 40 x 10, around the origin."""
    model = ecad.new("Test")
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline")
    outline.rectangle(60, 40, at=(-30, -20))
    return model, part, part.extrude(outline, 10, name="Plate")


def test_from_inside_a_hole_to_its_wall():
    _, part, step = plate()
    hole = part.add_sketch("Hole", on=step.top)
    circle = hole.circle(20)
    wall = part.cut(hole).side(circle.circle_id)
    key = part.add_sketch("Key", on="YZ")
    key.rectangle(8, 4, at=(-4, 3))
    part.extrude(key, up_to=wall)
    added = 4 * under_arc(10, 4)
    assert size(part) == near(60 * 40 * 10 - pi * 100 * 10 + added)


def test_a_cut_up_to_a_face_and_an_add_the_other_way():
    _, part, step = plate()
    pocket = part.add_sketch("Pocket", on=step.top)
    pocket.rectangle(20, 20, at=(-25, -10))
    floor = part.cut(pocket, 4).bottom
    beside = part.add_sketch("Beside", on=step.top)
    beside.rectangle(10, 10, at=(5, -5))
    part.cut(beside, up_to=floor)
    assert size(part) == near(60 * 40 * 10 - 400 * 4 - 100 * 4)
    back = part.add_sketch("Back", on=floor)
    back.rectangle(5, 5, at=(-20, -2))
    part.extrude(back, up_to=step.top)
    assert size(part) == near(60 * 40 * 10 - 400 * 4 - 100 * 4 + 25 * 4)


def test_a_wedge_that_starts_with_nothing():
    """The face meets the sketch right at the edge of the outline."""
    model = ecad.new("Test")
    _, _, sides = bar(model, "Roof", (0, 0), (40, 20), (40, 40), (0, 40))
    post = model.add_part("Post")
    post.extrude(square(post, 10, at=10), up_to=sides[0])
    assert size(post) == near(20 * 10 / 2 * 10)


@pytest.mark.parametrize(
    ("underside", "message"),
    [
        (((20, 20), (20, 60), (40, 60), (40, 20)), "runs along the way"),  # upright
        (
            ((20, -5), (-20, -10), (-20, -30), (20, -30)),
            "never gets to that face",
        ),  # behind
        (((-20, -5), (20, 5), (20, 60), (-20, 60)), "or cuts through it"),
        (
            ((20, 20), (19.999, 60), (40, 60), (40, 20)),
            "runs along the way",
        ),  # farther than it can go
    ],
)
def test_says_why_a_face_cannot_be_reached(underside: Any, message: str):
    model = ecad.new("Test")
    _, _, sides = bar(model, "Roof", *underside)
    post = model.add_part("Post")
    post.extrude(square(post, 5), up_to=sides[0])
    assert message in problem(model)


def clamp(model: ecad.Model) -> tuple[Part, Extrude, list[str]]:
    """Open to the right. Its arms are at heights 0 to 10 and 30 to 50."""
    around = [
        (0, 0),
        (60, 0),
        (60, 10),
        (10, 10),
        (10, 30),
        (60, 30),
        (60, 50),
        (0, 50),
    ]
    return bar(model, "Clamp", *around)


def test_an_add_up_to_the_next_face():
    model = ecad.new("Test")
    part, _, sides = clamp(model)
    before = size(part)
    part.extrude(square(part, 5, on=sides[2], at=30), up_to="next")
    assert size(part) == near(before + 100 * 20)


def test_a_new_part_up_to_the_next_one():
    model = ecad.new("Test")
    pipe = model.add_part("Pipe")
    round_ = pipe.add_sketch("Round", on="XZ")
    round_.circle(20, at=(0, 50))
    pipe.extrude(round_, 50, back=50)
    post = model.add_part("Post")
    up = post.extrude(square(post, 4), up_to="next")
    assert size(post) == near(10 * (8 * 50 - under_arc(10, 4)))
    assert post.face(up.top).radius == near(10)


@pytest.mark.parametrize("on", ["face", "XY"])
def test_a_cut_through_the_next_wall(on: str):
    model = ecad.new("Test")
    part, _, sides = clamp(model)
    before = size(part)
    if on == "face":  # down through the upper arm, and not the lower one
        part.cut(square(part, 5, on=sides[6], at=30), up_to="next")
        assert size(part) == near(before - 100 * 20)
    else:  # from below, where it starts right at the lower arm
        part.cut(square(part, 5, at=30), up_to="next")
        assert size(part) == near(before - 100 * 10)


def test_a_cut_through_the_next_wall_from_some_way_off():
    model = ecad.new("Test")
    part, _, _ = clamp(model)
    before = size(part)
    sketch = part.add_sketch("From the side", on="YZ")
    sketch.rectangle(10, 10, at=(-5, 35))
    # The web is 10 thick, but the arm goes on behind it, all the way to 60.
    part.cut(sketch, up_to="next")
    assert size(part) == near(before - 100 * 60)


def test_next_is_refused_where_only_some_of_it_would_stop():
    model = ecad.new("Test")
    part, _, sides = clamp(model)
    part.extrude(square(part, 5, on=sides[0], at=30), up_to="next")
    assert "misses everything" in problem(model)  # It goes down, away from the part.
    model = ecad.new("Test")
    part, _, sides = clamp(model)
    # Half of it is beside the upper arm.
    ledge = bar(model, "Floor", (0, -20), (90, -20), (90, -10), (0, -10))[2][2]
    post = model.add_part("Post")
    post.extrude(square(post, 10, on=ledge, at=60), up_to="next")
    assert "misses everything" in problem(model)


def test_next_is_refused_when_something_is_in_the_way_of_a_part_of_it():
    model = ecad.new("Test")
    bar(model, "Ceiling", (-50, 40), (50, 40), (50, 50), (-50, 50))
    bar(model, "Shelf", (2, 20), (50, 20), (50, 25), (2, 25))
    post = model.add_part("Post")
    post.extrude(square(post, 5), up_to="next")
    assert "in the way of only some" in problem(model)


def test_a_cut_that_goes_out_and_in_again_is_refused():
    model = ecad.new("Test")
    part, _, sides = clamp(model)
    part.cut(square(part, 10, on=sides[6], at=10), up_to="next")
    assert "goes in again" in problem(model)


def test_the_first_part_has_nothing_to_go_up_to():
    model = ecad.new("Test")
    post = model.add_part("Post")
    post.extrude(square(post, 5), up_to="next")
    assert "There is no other part yet" in problem(model)


def test_a_lost_face_is_said_with_what_there_is_to_pick():
    model, part, step = plate()
    pocket = part.add_sketch("Pocket", on=step.top)
    circle = pocket.circle(8)
    wall = part.cut(pocket, 4, name="Plate cut")
    beside = part.add_sketch("Beside", on=step.top)
    beside.rectangle(10, 10, at=(5, -5))
    beside_cut = part.cut(beside, up_to=wall.bottom, name="Plate cut")
    assert size(part)
    beside_cut.data.extent = FaceExtent(kind="face", face=f"{step.id}/l9")
    [lost] = model.problems
    assert lost.where.endswith(f"/steps/{beside_cut.id}/extent/face")
    names = [choice.name for choice in lost.choices]
    assert names[0].startswith("plate/")
    assert wall.side(circle.circle_id) in names  # Round ones count here too.
    beside_cut.resize(up_to=wall.bottom)
    assert model.problems == []


def test_a_face_of_a_step_that_is_gone_comes_with_choices_too():
    model, part, step = plate()
    outline = part.add_sketch("Second", on=step.top)
    outline.rectangle(10, 10)
    second = part.extrude(outline, 5)
    second.data.extent = FaceExtent(kind="face", face="gone/top")
    [lost] = model.problems
    assert lost.where.endswith("/extent/face")
    assert step.top in [choice.name for choice in lost.choices]


def test_several_areas_each_go_up_to_the_face():
    model = ecad.new("Test")
    _, _, sides = bar(model, "Roof", (-40, 20), (40, 40), (40, 60), (-40, 60))
    post = model.add_part("Post")
    sketch = post.add_sketch("Two")
    sketch.rectangle(10, 10, at=(-20, 0))
    sketch.rectangle(10, 10, at=(10, 0))
    post.extrude(sketch, up_to=sides[0])
    # 30 high in the middle, and 1 more for every 4 to the right.
    assert size(post) == near(100 * (30 - 15 / 4) + 100 * (30 + 15 / 4))


def test_names_at_the_end_that_stopped_it_and_going_the_other_way():
    model, part, _ = plate()
    under = part.add_sketch("Under", on="XY")
    under.rectangle(10, 10, at=(-5, -5))
    _, floor, _ = bar(model, "Floor", (-50, -30), (50, -30), (50, -20), (-50, -20))
    leg = part.extrude(under, up_to=floor.side("l3"), reverse=True)
    assert size(part) == near(24000 + 100 * 20)
    assert part.face(leg.bottom).area == near(100)
    assert part.face(leg.bottom).center[2] == near(-20)


def test_the_api_takes_one_of_the_two():
    _, part, step = plate()
    outline = part.add_sketch("More", on=step.top)
    outline.rectangle(10, 10)
    with pytest.raises(ValueError, match="not both"):
        part.extrude(outline, 5, up_to="next")
    with pytest.raises(ValueError, match="Give a distance"):
        part.extrude(outline)
    with pytest.raises(ValueError, match="isn't the name of a face"):
        part.extrude(outline, up_to="everything")
    more = part.extrude(outline, 5)
    with pytest.raises(ValueError, match="Give a distance"):
        more.resize()
    more.resize("2 * 3", back=1)
    assert size(part) == near(24000 + 600)


def rods(model: ecad.Model, *places: tuple[float, float]) -> Part:
    """A part of round rods along y, 100 mm long, each by its height and radius."""
    part = model.add_part("Rods")
    front = part.add_sketch("Rods front", on="XZ")
    for height, radius in places:
        front.circle(2 * radius, at=(0, height))
    part.extrude(front, 50, back=50, name="Rods")
    return part


def frame(part: Part, wide: float, thick: float, at: float = 0) -> Sketch:
    """A square with a square hole in it."""
    sketch = part.add_sketch("Frame", on="XY")
    for side in (wide, wide - 2 * thick):
        sketch.rectangle(side, side, at=(at - side / 2, -side / 2))
    return sketch


@pytest.mark.parametrize("radii", [(10, 5), (5, 10), (5, 5), (10, 10)])
@pytest.mark.parametrize("half", [7, 12, 30])
def test_a_cut_through_the_next_of_two_rods(radii: tuple[float, float], half: float):
    """Also where it is wider than a rod, as the side is then one face all round."""
    model = ecad.new("Test")
    low, high = radii
    part = rods(model, (30, low), (70, high))
    part.cut(square(part, half), up_to="next")
    gone = 2 * under_arc(low, min(half, low)) * 10
    assert size(part) == near(pi * (low**2 + high**2) * 100 - gone)


ROUND = [PathPoint(0, 20, ahead=(15, 0)), PathPoint(0, 40, ahead=(-15, 0))]
LUMPY = [
    PathPoint(0, 20, ahead=(12, 0)),
    PathPoint(20, 35, ahead=(0, 8)),
    PathPoint(0, 40, ahead=(-15, 0)),
    PathPoint(-15, 28, ahead=(0, -6)),
]


@pytest.mark.parametrize("around", [ROUND, dormant(LUMPY)])
def test_a_cut_through_the_next_curved_thing(around: list[PathPoint]):
    model = ecad.new("Test")
    part = model.add_part("Part")
    front = part.add_sketch("Front", on="XZ")
    front.path(around, closed=True)
    part.extrude(front, 50, back=50)
    blob = size(part)
    front.rectangle(100, 10, at=(-50, 60))
    part.cut(square(part, 40), up_to="next")
    assert size(part) == near(blob * 0.9 + 100 * 10 * 100)


# A drop with its tip down. Its curves have no handle there, so they stand still. After
# a fifth of each, they are 2.4 mm from the middle.
DROP = [(0, 20), PathPoint(0, 40, ahead=(-25, 0))]
UNDER = 75 * (20 * 0.2**2 - 20 * 0.2**3 + 30 * 0.2**4 - 52 * 0.2**5 + 20 * 0.2**6)
"""The area under one of them up to there, down to the ground."""


def test_a_cut_through_the_next_thing_with_a_tip():
    model = ecad.new("Test")
    part, _, _ = bar(model, "Drop", *DROP)
    part.cut(square(part, 20), up_to="next")
    assert size(part) == near(2 * 150 * 90)


def test_an_extrude_up_to_the_next_thing_with_a_tip():
    model = ecad.new("Test")
    bar(model, "Drop", *DROP)
    post = model.add_part("Post")
    post.extrude(square(post, 2.4), up_to="next")
    assert size(post) == near(2 * UNDER * 10)


def test_up_to_a_face_that_starts_at_a_tip():
    model = ecad.new("Test")
    _, _, sides = bar(model, "Drop", *DROP)
    post = model.add_part("Post")
    post.extrude(square(post, 1.2, at=1.2), up_to=sides[0])
    assert size(post) == near(UNDER * 10)


@pytest.mark.parametrize("thick", [4, dormant(1), dormant(0.5), 0.1])
def test_a_thin_frame_cuts_only_the_next_wall(thick: float):
    model = ecad.new("Test")
    part = model.add_part("Pipe")
    front = part.add_sketch("Front", on="XZ")
    front.circle(60, at=(0, 50))
    front.circle(50, at=(0, 50))
    part.extrude(front, 50, back=50)
    part.cut(frame(part, 20, thick), up_to="next")

    def wall(half: float) -> float:
        return 2 * half * (under_arc(30, half) - under_arc(25, half))

    gone = wall(10) - wall(10 - thick)
    assert size(part) == near(pi * (30**2 - 25**2) * 100 - gone)


@pytest.mark.parametrize("thick", [2, 1, 0.5, 0.1])
def test_a_thin_frame_does_not_fill_what_is_behind_something(thick: float):
    model = ecad.new("Test")
    rods(model, (30, 10))
    bar(model, "Ceiling", (-50, 60), (50, 60), (50, 70), (-50, 70))
    post = model.add_part("Post")
    post.extrude(frame(post, 20, thick, at=5), up_to="next")
    assert "in the way of only some" in problem(model)


@pytest.mark.parametrize("height", [10, 9.99, 9, 0])
def test_a_cylinder_that_the_sketch_touches_is_refused(height: float):
    """It would otherwise go on to the far side."""
    model = ecad.new("Test")
    rods(model, (height, 10))
    post = model.add_part("Post")
    post.extrude(square(post, 8 if height else 12), up_to="rods/o1", name="Post")
    assert "touches the sketch or cuts through it" in problem(model)


def test_a_face_in_the_plane_of_the_sketch_is_refused():
    model = ecad.new("Test")
    _, step, _ = bar(model, "Block", (0, -10), (50, -10), (50, 0), (0, 0))
    post = model.add_part("Post")
    post.extrude(square(post, 5, at=20), up_to=step.side("l3"))
    assert "touches the sketch or cuts through it" in problem(model)


def flat_places(
    model: ecad.Model, on: Extrude
) -> dict[str, tuple[Any, Callable[[float, float], float]]]:
    """Every kind of thing with a plane of its own, facing up, and how high it is."""
    slab, part = on, model.parts["slab"]
    corners = [
        part.corner(f"slab/l{a} & slab/l{b} & slab/top")
        for a, b in ((1, 2), (2, 3), (3, 4))
    ]
    rod = model.add_part("Rod")
    front = rod.add_sketch("Rod front", on=model.add_plane("Up", "XZ", offset=-60))
    front.circle(8, at=(0, "high + 14"))
    side = rod.extrude(front, 5, name="Rod").side("o1")
    leaning = model.add_plane("Slope", slab.top, toward_x=30)
    return {
        "offset": (
            model.add_plane("Offset", slab.top, offset="gap"),
            lambda high, gap: high + gap,
        ),
        "middle": (
            model.add_plane("Middle", between=(slab.top, "XY")),
            lambda high, gap: high / 2,
        ),
        "through": (
            model.add_plane("Through", through=(corners[0], corners[1], corners[2])),
            lambda high, gap: high,
        ),
        "square": (
            model.add_plane("Square to", square_to="Z", through=corners[0]),
            lambda high, gap: high,
        ),
        "touching": (
            model.add_plane("Touching", touching=side, angle=90),
            lambda high, gap: high + 18,
        ),
        "leaning": (leaning, lambda high, gap: high),
        "ucs": (
            model.add_ucs("Frame", part.face(slab.top), offset=(1, 2, "gap")),
            lambda high, gap: high + gap,
        ),
        "leaning ucs": (
            model.add_ucs("Sloping frame", part.face(slab.top), z=leaning),
            lambda high, gap: high,
        ),
    }


@pytest.mark.parametrize(
    "kind",
    [
        # The test of the sketch tools has the others awake.
        *("offset", "through", "leaning", "ucs"),
        *map(dormant, ("middle", "square", "touching", "leaning ucs")),
    ],
)
def test_from_every_kind_of_plane_up_to_a_face(kind: str):
    """And the solid follows when the plane moves, though its name stays the same."""
    model = ecad.new("Test")
    model.set_variable("high", 10)
    model.set_variable("gap", 5)
    slab = model.add_part("Slab")
    outline = slab.add_sketch("Outline")
    outline.rectangle(40, 40, at=(-20, -20))
    base = slab.extrude(outline, "high", name="Slab")
    _, _, sides = bar(model, "Roof", (-100, 60), (100, 60), (100, 70), (-100, 70))
    on, height = flat_places(model, base)[kind]
    post = model.add_part("Post", material="brass")
    disc = post.add_sketch("Disc", on=on)
    disc.circle(6)
    step = post.extrude(disc, up_to=sides[0])
    slope = cos(radians(30)) if "leaning" in kind else 1

    def from_scratch() -> float:
        return volume(rebuild(model.file).parts["post"].shape)

    for high, gap in ((10, 5), (16, 5), (16, 9), (10, 5)):
        model.set_variable("high", high)
        model.set_variable("gap", gap)
        z = height(high, gap)
        assert size(post) == near(pi * 9 * (60 - z) / slope)
    assert from_scratch() == near(pi * 9 * (60 - z) / slope)
    # Other ways to go from there.
    step.resize(7)
    assert size(post) == near(pi * 9 * 7)


@pytest.mark.parametrize("kind", ["plane", "ucs"])
def test_a_cut_from_inside_a_part_goes_both_ways(kind: str):
    model = ecad.new("Test")
    slab = model.add_part("Slab")
    outline = slab.add_sketch("Outline")
    outline.rectangle(40, 40, at=(-20, -20))
    slab.extrude(outline, 10, name="Slab")
    halfway = (
        slab.add_plane("Halfway", between=("slab/top", "XY"))
        if kind == "plane"
        else slab.add_ucs("Halfway", offset=(0, 0, 5))
    )
    disc = slab.add_sketch("Disc", on=halfway)
    disc.circle(6)
    cut = slab.cut(disc, name="Slab cut")
    assert not cut.data.reverse
    assert size(slab) == near(40 * 40 * 10 - pi * 9 * 10)
    cut.resize(up_to="slab/top")
    assert size(slab) == near(40 * 40 * 10 - pi * 9 * 5)


def test_from_a_leaning_plane_up_to_a_round_face():
    """Along the length of the cylinder, so that only the lean makes it longer."""
    model = ecad.new("Test")
    pipe = rods(model, (50, 10))
    ucs = model.add_ucs("Frame", z=model.add_plane("Slope", "XY", toward_y=30))
    post = model.add_part("Post")
    post.extrude(
        square(post, 4, on=ucs.ucs), up_to=pipe.face("rods/o1").name, name="Post"
    )
    # The sketch goes through the origin, and what it loses on one side of that it gains
    # on the other.
    under = 8 * 50 - under_arc(10, 4)
    assert size(post) == near(under * 10 / cos(radians(30)))


@pytest.mark.parametrize(
    "kind",
    [
        # The test of going up to a face has the others awake.
        *("middle", "square", "touching", "leaning ucs"),
        *map(dormant, ("offset", "through", "leaning", "ucs")),
    ],
)
def test_the_sketch_tools_on_every_kind_of_plane(kind: str):
    """Sizing, trimming, moving and turning, with an extrude on one of its areas."""
    model = ecad.new("Test")
    model.set_variable("high", 10)
    model.set_variable("gap", 5)
    slab = model.add_part("Slab")
    outline = slab.add_sketch("Outline")
    outline.rectangle(40, 40, at=(-20, -20))
    base = slab.extrude(outline, "high", name="Slab")
    on, _ = flat_places(model, base)[kind]
    post = model.add_part("Post")
    sketch = post.add_sketch("Drawn", on=on)
    box = sketch.path([(0, 0), (30, 0), (30, 10), (0, 10)], closed=True)
    for one, next_one in pairwise(box.shapes):
        sketch.perpendicular(one, next_one)
    # It goes across the box and sticks out on both sides.
    [divider] = sketch.path([(20, -5), (20, 15)]).shapes
    sketch.perpendicular(divider, box.shapes[2])
    sketch.dimension(box.shapes[3], divider, value=20)
    post.extrude(sketch, 4, areas=[sketch.area_at((5, 5))], name="Post")

    def check(expected: float) -> None:
        assert size(post) == near(expected)

    check(20 * 10 * 4)
    across = sketch.dimension(box.shapes[3], value=12)  # The left side.
    check(20 * 12 * 4)
    sketch.trim(divider, (20, 14))  # What sticks out changes nothing.
    check(20 * 12 * 4)
    sketch.trim(box.shapes[0], (28, 0))  # The box is open on the right now.
    check(20 * 12 * 4)
    sketch.set_dimension(across, "gap")
    check(20 * 5 * 4)
    everything = [shape.id for shape in sketch.data.shapes]
    sketch.move(everything, (3, "gap"))
    sketch.turn(everything, 30)
    check(20 * 5 * 4)
    model.set_variable("gap", 8)
    check(20 * 8 * 4)
    from_scratch = rebuild(model.file).parts["post"].shape
    assert volume(from_scratch) == near(20 * 8 * 4)
    # Without the line that closed it off, the extrude is flagged and not guessed at.
    sketch.shape(divider).construction = True
    [lost] = model.problems
    assert lost.where.endswith("/steps/post/areas")


@pytest.mark.parametrize("turn", [0, 25])
def test_a_sketch_on_a_ucs_is_tied_to_edges_outside(turn: float):
    model = ecad.new("Test")
    model.set_variable("wide", 40)
    slab = model.add_part("Slab")
    outline = slab.add_sketch("Outline")
    outline.rectangle("wide", 40, at=(0, 0))
    base = slab.extrude(outline, 10, name="Slab")
    frame = model.add_ucs("Frame", slab.face(base.top), offset=(-8, 0, 0), turn=turn)
    post = model.add_part("Post")
    sketch = post.add_sketch("Disc", on=frame)
    disc = sketch.circle(6)
    sketch.remove_constraint("c1")  # It was on the origin.
    right = base.side("l2")
    sketch.dimension(disc.circle_id, f"{right} & {base.top}", value=5)
    post.extrude(sketch, 20)
    for wide in (40, 60, 40):
        model.set_variable("wide", wide)
        assert size(post) == near(pi * 9 * 20)
        # It stays on the same side of the edge, 5 mm from it.
        now, fresh = model.rebuild(), rebuild(model.file)
        centers = [built.parts["post"].shape.center().X for built in (now, fresh)]
        assert centers == [near(wide - 5)] * 2


def test_what_goes_by_the_middle_of_a_trimmed_line_moves_along():
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Lines")
    sketch.path([(0, 0), (40, 0)])
    sketch.path([(30, -10), (30, 10)])
    line = sketch.line_name("l1")
    leaning = model.add_plane("Leaning", on=line, toward_x=0)
    along = model.add_axis("Along", line)
    middle = model.add_point("Middle", line)
    frame = model.add_ucs("Frame", line, x=line)
    square = model.add_plane("Across", square_to=line, through=line)
    result = sketch.trim("l1", (38, 0))  # The end goes, and the start stays.
    assert result.moved == [middle.id, frame.id, square.id]
    assert model.problems == []
    built = model.rebuild()
    assert near(15) == built.points[middle.id].X
    assert near(15) == built.ucs[frame.id].origin.X
    # The other end goes too, by a line at x = 10.
    sketch.path([(10, -10), (10, 10)])
    result = sketch.trim("l1", (2, 0))
    assert result.moved == [leaning.id, middle.id, frame.id, square.id]
    assert along.id not in result.moved
    assert near(20) == model.rebuild().points[middle.id].X
    assert model.problems == []


def test_what_used_an_end_that_was_trimmed_off_is_a_problem():
    model = ecad.new("Test")
    sketch = model.add_part("Part").add_sketch("Lines")
    sketch.path([(0, 0), (40, 0)])
    sketch.path([(30, -10), (30, 10)])
    tip = model.add_point("Tip", sketch.point_name("p2"))
    start = model.add_point("Start", sketch.point_name("p1"))
    result = sketch.trim("l1", (38, 0))
    assert result.moved == []
    assert len(model.problems) == 1
    assert tip.id in str(model.problems[0])
    assert start.id in model.rebuild().points
