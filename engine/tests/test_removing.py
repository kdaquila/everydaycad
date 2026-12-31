"""Taking out steps, parts and lines of a sketch: what else goes, breaks or moves."""

import pytest

import everydaycad as ecad
from everydaycad.format import parse, to_text


def two_parts() -> ecad.Model:
    """An arm that stands on a base, and is drawn on a plane of that base."""
    model = ecad.new("Two parts")
    base = model.add_part("Base")
    outline = base.add_sketch("Base outline")
    outline.rectangle(60, 40)
    block = base.extrude(outline, 10, name="Base block")
    lid = base.add_plane("Lid", on=block.top, offset=20)
    idle = base.add_sketch("Idle")
    idle.circle(4)
    arm = model.add_part("Arm")
    arm_outline = arm.add_sketch("Arm outline", on=lid)
    arm_outline.rectangle(10, 10)
    arm.extrude(arm_outline, 5, name="Arm block")
    return model


def same(model: ecad.Model, text: str) -> bool:
    return to_text(model.file) == text


def test_dependents_are_named_all_the_way():
    model = two_parts()
    assert model.steps["base-outline"].dependents == [
        "base-block",
        "lid",
        "arm-outline",
        "arm-block",
    ]
    assert model.steps["arm-block"].dependents == []
    assert model.parts["base"].dependents == ["arm-outline", "arm-block"]


def test_refusing_changes_nothing_and_names_everything():
    model = two_parts()
    text = to_text(model.file)
    named = 'step "base-block", step "lid", step "arm-outline", step "arm-block"'
    with pytest.raises(ValueError, match=named):
        model.steps["base-outline"].remove()
    with pytest.raises(ValueError, match='Part "arm" is still used by step "arm-'):
        model.parts["arm"].remove()
    with pytest.raises(ValueError, match='"refuse", "remove" or "keep"'):
        model.steps["lid"].remove("all")  # pyrefly: ignore[bad-argument-type]
    assert same(model, text)


def test_a_step_goes_with_all_that_needs_it():
    model = two_parts()
    gone = model.steps["lid"].remove(dependents="remove")
    assert gone.steps == ["lid", "arm-outline", "arm-block"]
    assert not gone.broken
    assert not gone.moved
    assert not gone.reshaped
    assert [*model.steps] == ["base-outline", "base-block", "idle"]
    assert [*model.parts] == ["base", "arm"]
    assert not model.problems


def test_what_needs_a_step_can_stay_to_be_mended():
    model = two_parts()
    gone = model.steps["lid"].remove(dependents="keep")
    assert gone.steps == ["lid"]
    assert any("/steps/arm-outline" in problem.where for problem in gone.broken)
    parse(to_text(model.file))  # It can still be saved and opened.
    model.sketches["arm-outline"].put_on("XY")
    assert not model.problems


def test_a_part_leaves_what_other_parts_use():
    model = two_parts()
    model.sketches["arm-outline"].put_on("XY")
    shared = model.parts["base"].add_sketch("Shared")
    shared.circle(6)
    model.parts["arm"].cut(shared, 40, name="Shared hole")
    gone = model.parts["base"].remove(dependents="remove")
    assert gone.parts == ["base"]
    assert gone.freed == ["shared"]
    assert gone.steps == ["base-outline", "base-block", "lid", "idle"]
    assert not gone.broken
    assert model.sketches["shared"].data.part is None
    assert [*model.steps] == ["arm-outline", "arm-block", "shared", "shared-hole"]


def test_a_sketch_that_only_one_part_uses_belongs_to_it():
    """As in the list of the app. The file never says so."""
    model = two_parts()
    base, arm = model.parts["base"], model.parts["arm"]
    slot = model.add_sketch("Slot")
    slot.circle(3)
    assert slot.part is None
    first = base.cut(slot, 4, name="Base slot")
    assert slot.part and slot.part.id == "base"
    assert "slot" in [*base.steps]
    assert slot.data.part is None
    second = arm.cut(slot, 40, name="Arm slot")
    assert slot.part is None
    second.remove()
    first.remove()
    assert slot.part is None
    base.cut(slot, 4, name="Base slot")
    gone = base.remove(dependents="remove")
    assert "slot" in gone.steps


def test_a_sketch_that_others_use_stays_when_its_part_goes():
    """A joint of other parts counts as well, and so does a new part."""
    model = two_parts()
    base, arm = model.parts["base"], model.parts["arm"]
    foot = model.add_part("Foot")
    outline = foot.add_sketch("Foot outline")
    outline.circle(5)
    foot.extrude(outline, 5)
    slot = model.add_sketch("Slot")
    slot.circle(3)
    base.cut(slot, 4, name="Base slot")
    assert slot.part and slot.part.id == "base"
    center = f"slot/{slot.data.points[0].id}"
    ball = model.add_ball("Ball", arm, foot, on=(center, center))
    assert slot.part is None
    ball.remove()
    assert slot.part and slot.part.id == "base"
    lid = model.add_part("Lid")
    lid.extrude(slot, 2)
    assert slot.part is None
    assert slot.data.part is None


def test_what_only_goes_along_is_not_left_behind():
    """The arm needs the base, so nothing that stays uses the sketch they share."""
    model = two_parts()
    shared = model.parts["base"].add_sketch("Shared")
    shared.circle(6)
    model.parts["arm"].cut(shared, 40, name="Shared hole")
    gone = model.parts["base"].remove(dependents="remove")
    assert not gone.freed
    assert not model.steps


def test_rounded_edges_and_revolves_are_named_too():
    """Also when a name is inside the name of a rounded side."""
    model = ecad.new("Rounded")
    part = model.add_part("Slab")
    outline = part.add_sketch("Outline")
    outline.rectangle(40, 30)
    part.extrude(outline, 10, name="Slab")
    profile = part.add_sketch("Profile", on="XZ")
    profile.rectangle(4, 20, at=(10, 0))
    around = part.add_sketch("Around", on="XZ")
    [axis] = around.path([(10, 0), (10, 30)], construction=True).shapes
    part.revolve(profile, around.line_name(axis), name="Post")
    corners = part.fillet("slab/p1", 5, name="Corners")
    part.chamfer(f"slab/bottom & {corners.side('slab/p1')}", 1, name="Foot")
    part.fillet("slab/p3", 2, name="Alone")
    part.fillet("post/p3", 1, name="Rim")
    assert not model.problems
    assert model.steps["corners"].dependents == ["foot"]
    assert model.steps["around"].dependents == ["post", "rim"]
    assert model.steps["post"].dependents == ["rim"]
    everything = ["post", "corners", "foot", "alone", "rim"]
    assert model.steps["slab"].dependents == everything
    with pytest.raises(ValueError, match='step "foot"'):
        corners.remove()
    gone = corners.remove(dependents="keep")
    assert ["/foot/" in problem.where for problem in gone.broken] == [True]


def test_a_revolve_that_makes_the_part_is_needed_by_what_changes_it():
    model = ecad.new("Turned")
    part = model.add_part("Knob")
    profile = part.add_sketch("Profile")
    profile.rectangle(8, 12)
    part.revolve(profile, "Y", name="Knob")
    part.fillet("knob/p3", 2, name="Rim")
    assert model.steps["knob"].dependents == ["rim"]
    model.steps["knob"].group = "Turning"
    assert model.steps["knob"].group == "Turning"


def test_joints_go_with_a_part():
    model = two_parts()
    base, arm = model.parts["base"], model.parts["arm"]
    model.add_revolute("Hinge", base, arm, at=(0, 0, 0), direction=(0, 0, 1))
    with pytest.raises(ValueError, match='joint "hinge"'):
        arm.remove()
    gone = arm.remove(dependents="remove")
    assert gone.joints == ["hinge"]
    assert gone.steps == ["arm-outline", "arm-block"]
    parse(to_text(model.file))


def test_what_only_building_shows_is_refused_too():
    """Nothing in the file says that the post stops at the shelf."""
    model = ecad.new("Up to next")
    shelf = model.add_part("Shelf")
    high = shelf.add_plane("High", on="XY", offset=30)
    board = shelf.add_sketch("Board", on=high)
    board.rectangle(50, 50, at=(-25, -25))
    top = shelf.extrude(board, 5, name="Shelf board")
    post = model.add_part("Post")
    foot = post.add_sketch("Foot")
    foot.circle(5)
    post.extrude(foot, up_to="next", name="Post block")
    assert not model.problems
    assert top.dependents == []
    text = to_text(model.file)
    with pytest.raises(ValueError, match="can't go without breaking something else"):
        top.remove()
    assert same(model, text)
    assert not model.problems
    gone = top.remove(dependents="keep")
    assert [problem.where.split("/")[3] for problem in gone.broken] == ["post-block"]


def test_a_part_that_reaches_further_now_is_named():
    model = ecad.new("Two shelves")
    for name, height in (("Low", 30), ("High", 60)):
        shelf = model.add_part(name)
        board = shelf.add_sketch(
            f"{name} board", on=shelf.add_plane(f"{name} plane", on="XY", offset=height)
        )
        board.rectangle(50, 50, at=(-25, -25))
        shelf.extrude(board, 5, name=f"{name} block")
    post = model.add_part("Post")
    foot = post.add_sketch("Foot")
    foot.circle(5)
    post.extrude(foot, up_to="next", name="Post block")
    assert post.size[2] == 30
    gone = model.steps["low-block"].remove()
    assert gone.reshaped == ["post"]
    assert post.size[2] == 60


def test_steps_are_grouped_by_a_name():
    model = two_parts()
    lid, idle = model.steps["lid"], model.steps["idle"]
    lid.group = idle.group = "Guides"
    again = parse(to_text(model.file))[0]
    groups = [step.group for step in again.documents[0].steps]
    assert groups == [None, None, "Guides", "Guides", None, None]
    with pytest.raises(ValueError, match="group"):
        lid.group = ""
    lid.group = None
    assert lid.group is None


# Issue 94: changing the lines of a sketch that other things are on


def on_lines() -> ecad.Model:
    """A 60 by 40 block, with a point at the bottom of it to join lines at, and things
    that are on those lines."""
    model = ecad.new("On lines")
    part = model.add_part("Block")
    sketch = part.add_sketch("Outline")
    corners = [(0, 0), (20, 0), (60, 0), (60, 40), (0, 40)]
    sketch.path(corners, closed=True)
    part.extrude(sketch, 10, name="Block body", areas=[sketch.areas[0]])
    part.add_point("Halfway", at=sketch.line_name("l1"))
    part.add_axis("Along", along=sketch.line_name("l1"))
    part.add_plane("Far side", on=sketch.line_name("l2"), toward_y=30)
    assert not model.problems
    return model


def broken_steps(edited: "ecad.api.Edited") -> set[str]:
    return {problem.where.split("/")[3] for problem in edited.broken}


def test_closing_a_gap_says_what_moved_and_what_lost_its_line():
    model = on_lines()
    sketch = model.sketches["outline"]
    edited = sketch.close_gap("p2")
    assert edited.shapes == ["l1"]
    assert edited.moved == ["halfway"]
    assert broken_steps(edited) == {"far-side"}
    # The picked area goes on being the same one.
    assert model.parts["block"].volume == pytest.approx(60 * 40 * 10)
    assert model.points["halfway"].at == pytest.approx((30, 0, 0))


def test_adding_a_point_says_what_moved():
    model = on_lines()
    sketch = model.sketches["outline"]
    edited = sketch.split("l1", at=(10, 3))
    assert edited.point == "p6"
    assert edited.shapes == ["l1", "l6"]
    assert edited.moved == ["halfway"]
    assert not edited.broken
    assert model.points["halfway"].at == pytest.approx((5, 0, 0))
    assert model.parts["block"].volume == pytest.approx(60 * 40 * 10)


def test_deleting_a_line_says_what_was_on_it():
    model = on_lines()
    edited = model.sketches["outline"].remove_items("l1")
    assert broken_steps(edited) == {"block-body", "halfway", "along"}
    assert not edited.moved
    assert [shape.id for shape in model.sketches["outline"].data.shapes] == [
        "l2",
        "l3",
        "l4",
        "l5",
    ]


def test_what_a_deleted_size_held_stays_where_it_is():
    model = ecad.new("Held")
    sketch = model.add_part("Part").add_sketch("Outline")
    rectangle = sketch.rectangle(60, 40)
    width = next(iter(sketch.dimensions))
    sketch.set_dimension(width, 80)
    edited = sketch.remove_items(width)
    assert edited.lost == [width]
    across = [point.at for point in sketch.data.points]
    assert max(x for x, _ in across) - min(x for x, _ in across) == pytest.approx(80)
    assert rectangle


@pytest.mark.parametrize(
    ("point", "message"),
    [("p1", "isn't between two lines or curves"), ("p9", "no point")],
)
def test_a_gap_that_cannot_be_closed_is_explained(point: str, message: str):
    model = ecad.new("Bent")
    sketch = model.add_part("Part").add_sketch("Outline")
    sketch.circle(10)
    text = to_text(model.file)
    with pytest.raises((ecad.SketchError, KeyError), match=message):
        sketch.close_gap(point)
    assert same(model, text)


def test_a_point_is_not_added_where_a_constraint_needs_the_whole_line():
    model = ecad.new("Equal")
    sketch = model.add_part("Part").add_sketch("Outline")
    sketch.rectangle(60, 40)
    a, b = (shape.id for shape in sketch.data.shapes[:2])
    sketch.remove_items(*sketch.dimensions)
    sketch.equal(a, b)
    with pytest.raises(ecad.SketchError, match="in one piece"):
        sketch.split(a, at=(1, 0))
    with pytest.raises(ecad.SketchError, match="at an end"):
        sketch.split(sketch.data.shapes[2].id, at=(500, 40))


def test_an_arc_becomes_two():
    model = ecad.new("Arc")
    sketch = model.add_part("Part").add_sketch("Outline")
    arc = sketch.arc((10, 0), (0, 10), 10)
    edited = sketch.split(arc.arc_id, at=(5, 5))
    assert len(edited.shapes) == 2
    new = next(point for point in sketch.data.points if point.id == edited.point)
    assert new.at == pytest.approx((50**0.5, 50**0.5), abs=1e-5)


def test_a_part_that_goes_up_to_a_face_that_changed_is_named():
    model = ecad.new("Reaching")
    body = model.add_part("Body")
    outline = body.add_sketch("Body outline")
    outline.rectangle(40, 20)
    body.extrude(outline, 30, name="Body")
    rod = model.add_part("Rod")
    end = rod.add_sketch("Rod end", on="YZ")
    end.rectangle(4, 4, at=(8, 10))
    rod.extrude(end, up_to="body/l2")
    assert not model.problems
    size = rod.volume
    done = outline.close_gap("p3")
    assert rod.volume != pytest.approx(size)
    assert done.reshaped == ["rod"]
    assert done.moved == []


def test_a_sketch_that_is_tied_to_an_edge_that_moved_has_moved():
    model = ecad.new("Tied")
    body = model.add_part("Body")
    outline = body.add_sketch("Body outline")
    outline.rectangle(40, 20)
    body.extrude(outline, 5, name="Body")
    pin = model.add_part("Pin")
    end = pin.add_sketch("Pin end")
    circle = end.circle(4, at=(52, 10))
    for dimension in list(end.data.dimensions):
        if dimension.id != circle.diameter_id:
            end.remove_dimension(dimension.id)
    end.dimension(circle.circle_id, "body/l2 & body/bottom", value=12)
    pin.extrude(end, 5)
    assert not model.problems
    done = outline.close_gap("p3")
    assert done.moved == ["pin-end"]
    assert done.reshaped == []  # It only went along.


@pytest.mark.parametrize(
    ("x", "name"),
    [
        (50, ["l1", "l3", "-l4", "-l2"]),
        (-20, ["l5", "l3", "-l4", "-l2"]),
        (10, ["l1", "l5", "l3", "-l4", "-l2"]),
    ],
)
def test_an_area_beside_a_part_of_a_line_is_followed(x: float, name: list[str]):
    model = ecad.new("Crossing")
    part = model.add_part("Part")
    sketch = part.add_sketch("Lines")
    sketch.path([(-30, 0), (60, 0)])
    sketch.path([(0, -10), (0, 30)])
    sketch.path([(20, -10), (20, 30)])
    sketch.path([(-30, 20), (60, 20)])
    step = part.extrude(sketch, 5, areas=[sketch.area_at((10, 10))])
    size = part.volume
    done = sketch.split("l1", at=(x, 0))
    assert not done.broken
    assert not model.problems
    assert part.volume == pytest.approx(size)
    assert step.data.areas is not None
    assert step.data.areas[0].around == name
