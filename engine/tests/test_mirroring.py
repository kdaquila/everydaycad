"""The mirror image of shapes in a sketch, which goes on following them."""

import math
from collections.abc import Callable

import pytest

import everydaycad as ecad
from everydaycad import format_types as ft
from everydaycad.api import Sketch
from everydaycad.flat import Bent, Straight, read_shapes
from everydaycad.format import check, parse, to_text
from everydaycad.merge import merge
from everydaycad.relations import SketchError

type Spot = tuple[float, float]


@pytest.fixture
def sketch() -> Sketch:
    return ecad.new("Mirror").add_part("Part").add_sketch("Outline")


def spot(sketch: Sketch, id: str) -> Spot:
    return next(point.at for point in sketch.data.points if point.id == id)


def near(at: Spot) -> object:
    return pytest.approx(at, abs=1e-5)


def curve(sketch: Sketch, id: str) -> ft.Curve:
    found = sketch.shape(id)
    assert isinstance(found, ft.Curve)
    return found


def bent(sketch: Sketch, id: str) -> tuple[complex, ...]:
    """The four places that say how a curve goes, as it is built."""
    result = sketch._model.rebuild().sketches[sketch.id]
    found = read_shapes(result.flat.source, result.solved)[id]
    if isinstance(found, Straight):  # One without handles.
        return found.start, found.end
    assert isinstance(found, Bent)
    return found.poles


def are_alike(sketch: Sketch, a: str, b: str) -> bool:
    """Whether two curves mirror each other in the y axis."""
    return all(
        abs(complex(-p.real, p.imag) - q) < 1e-5
        for p, q in zip(bent(sketch, a), bent(sketch, b), strict=True)
    )


def test_half_an_outline_gets_closed(sketch: Sketch):
    half = sketch.path([(0, 0), (30, 0), (20, 40), (0, 40)])
    image = sketch.mirror(half, "y-axis")

    assert len(image.shapes) == 3
    assert image.points[0] == half.points[0]
    assert spot(sketch, image.points[1]) == near((-30, 0))
    [area] = sketch.areas
    assert area.size == pytest.approx(2000)
    # Two points that are mirrored, and two that stay on the line.
    kinds = [rule.kind for rule in sketch.constraints.values()]
    assert kinds == ["coincident", "symmetric", "symmetric", "coincident"]
    assert check(sketch._model.file) == []


def test_the_image_follows_a_drag_from_either_side(sketch: Sketch):
    half = sketch.path([(0, 0), (30, 0), (20, 40), (0, 40)])
    image = sketch.mirror(half, "y-axis")

    sketch.drag(half.points[1], (50, 5))
    assert spot(sketch, half.points[1]) == near((50, 5))
    assert spot(sketch, image.points[1]) == near((-50, 5))
    sketch.drag(image.points[2], (-25, 60))
    assert spot(sketch, half.points[2]) == near((25, 60))


def test_the_image_adds_no_freedom(sketch: Sketch):
    shape = sketch.path([(10, 0), (30, 0), (20, 40)], closed=True)
    before = len(sketch.freedoms)
    sketch.mirror(shape, "y-axis")
    assert len(sketch.freedoms) == before


def test_across_a_slanted_line_that_turns(sketch: Sketch):
    line = sketch.path([(0, 0), (50, 50)], construction=True)
    [guide] = line.shapes
    circle = sketch.circle(10, at=(40, 0))
    image = sketch.mirror(circle, guide)
    assert spot(sketch, image.center) == near((0, 40))
    assert image.diameter_id == ""

    sketch.coincident(line.points[0], "origin")
    sketch.horizontal(guide)
    assert spot(sketch, image.center) == near((40, 0)) or spot(
        sketch, image.center
    ) == near((40, -0.0))


def test_a_circle_gets_as_big_as_its_original(sketch: Sketch):
    circle = sketch.circle(10, at=(20, 5))
    image = sketch.mirror(circle, "y-axis")
    sketch.set_dimension(circle.diameter_id, 16)
    solved = sketch._model.rebuild().sketches[sketch.id].solved
    assert solved.radii[image.circle_id] == pytest.approx(8)


def test_an_arc_goes_the_other_way_round(sketch: Sketch):
    arc = sketch.arc((30, 0), (20, 10), 10)
    image = sketch.mirror(arc, "y-axis")
    found = sketch.shape(image.arc_id)
    assert isinstance(found, ft.Arc)
    assert spot(sketch, found.start) == near((-20, 10))
    assert spot(sketch, found.end) == near((-30, 0))
    # What it gives back is about the same points as the original.
    assert (image.start, image.end) == (found.end, found.start)


def test_a_slot_with_all_of_its_ties(sketch: Sketch):
    slot = sketch.slot((10, 10), (30, 20), 8)
    image = sketch.mirror(slot, "x-axis")
    assert sketch.freedoms == []
    assert len(sketch.areas) == 2
    assert sketch.areas[0].size == pytest.approx(sketch.areas[1].size)
    assert image.width_id == ""


def test_what_is_its_own_image_stays_as_it_is(sketch: Sketch):
    circle = sketch.circle(10, at=(0, 5))
    with pytest.raises(SketchError, match="there already"):
        sketch.mirror(circle, "y-axis")

    # The top runs across the line, and joins both sides.
    legs = sketch.path([(-10, 20), (10, 20), (12, 0)])
    top, right = legs.shapes
    count = len(sketch.data.shapes)
    image = sketch.mirror([circle.circle_id, top, right], "y-axis")
    assert image[:2] == [circle.circle_id, top]
    assert len(sketch.data.shapes) == count + 1
    left = sketch.shape(image[2])
    assert isinstance(left, ft.Line)
    assert left.start == legs.points[0]


@pytest.mark.parametrize("kind", ["rectangle", "slot", "hexagon", "circles", "curves"])
def test_what_has_its_image_already_isnt_doubled(sketch: Sketch, kind: str):
    shapes: object
    match kind:
        case "rectangle":
            shapes = sketch.rectangle(40, 20, at=(-20, 0))
        case "slot":
            shapes = sketch.slot((-20, 0), (20, 0), 8)
        case "hexagon":
            shapes = sketch.polygon(6, side=20)
        case "circles":
            pair = [sketch.circle(6, at=(x, 5)) for x in (-20, 20)]
            shapes = [each.circle_id for each in pair]
        case _:
            lower = ecad.PathPoint(0, 0, ahead=(20, 5), behind=(-20, 5), type="free")
            upper = ecad.PathPoint(0, 40, ahead=(-20, -5), behind=(20, -5), type="free")
            shapes = sketch.path([lower, upper], closed=True)
    before = sketch.data.model_dump()
    with pytest.raises(SketchError, match="there already"):
        sketch.mirror(shapes, "y-axis")  # pyrefly: ignore
    assert sketch.data.model_dump() == before


def test_nothing_to_mirror_says_so(sketch: Sketch):
    nothing: list[str] = []
    with pytest.raises(SketchError, match="nothing to mirror"):
        sketch.mirror(nothing, "y-axis")


def test_an_error_changes_nothing(sketch: Sketch):
    circle = sketch.circle(10, at=(20, 5))
    before = sketch.data.model_dump()
    for about in (circle.circle_id, "nothing"):
        with pytest.raises(ValueError):
            sketch.mirror(circle, about)
    assert sketch.data.model_dump() == before


# Curves


def leaf(sketch: Sketch) -> tuple[list[str], list[str], list[str], list[str]]:
    half = sketch.path(
        [
            ecad.PathPoint(0, 0, ahead=(10, 0)),
            ecad.PathPoint(20, 20, ahead=(4, 12)),
            (0, 50),
        ]
    )
    image = sketch.mirror(half, "y-axis")
    return half.points, half.shapes, image.points, image.shapes


def test_curves_are_mirrored_with_their_handles(sketch: Sketch):
    _, own, _, image = leaf(sketch)
    assert all(are_alike(sketch, a, b) for a, b in zip(own, image, strict=True))
    assert len(sketch.areas) == 1


@pytest.mark.parametrize("from_image", [False, True])
def test_a_handle_moves_the_one_in_the_mirror(sketch: Sketch, from_image: bool):
    _, own, _, image = leaf(sketch)
    pulled = image if from_image else own
    sketch.set_handle(pulled[0], "end", (3, -9))
    handle = curve(sketch, pulled[0]).end_handle
    assert handle == near((3, -9))
    assert all(are_alike(sketch, a, b) for a, b in zip(own, image, strict=True))


def test_it_stays_smooth_where_it_meets_its_image(sketch: Sketch):
    _, own, _, image = leaf(sketch)
    sketch.set_handle(own[0], "start", (15, 6))
    assert curve(sketch, own[0]).start_handle == near((15, 0))
    assert curve(sketch, image[0]).start_handle == near((-15, 0))


@pytest.mark.parametrize("type", ["automatic", "corner", "free"])
@pytest.mark.parametrize("from_image", [False, True])
def test_the_type_of_a_point_goes_along(
    sketch: Sketch, type: ecad.api.PointType, from_image: bool
):
    points, own, image_points, image = leaf(sketch)
    sketch.set_point_type((image_points if from_image else points)[1], type)
    types = {point.id: point.type for point in sketch.data.points}
    assert types[points[1]] == types[image_points[1]] == type
    assert all(are_alike(sketch, a, b) for a, b in zip(own, image, strict=True))


def test_curves_turn_the_other_way_in_the_mirror(sketch: Sketch):
    shape = sketch.path(
        [ecad.PathPoint(20, 0, ahead=(9, 0)), ecad.PathPoint(30, 30, ahead=(-9, 3))],
        closed=True,
    )
    image = sketch.mirror(shape, "y-axis")
    area = sketch.areas[0].size
    for turned in (shape, image):
        sketch.turn(turned, 25)
        pairs = zip(shape.shapes, image.shapes, strict=True)
        assert all(are_alike(sketch, a, b) for a, b in pairs)
        sizes = [area.size for area in sketch.areas]
        assert sizes == pytest.approx([area, area])


def test_handles_follow_when_a_variable_turns_the_line(sketch: Sketch):
    model = sketch._model
    model.set_variable("lean", 90)
    guide = sketch.path([(0, 0), (0, 50)], construction=True)
    [line] = guide.shapes
    sketch.coincident(guide.points[0], "origin")
    sketch.dimension(line, "x-axis", value="lean")
    shape = sketch.path([ecad.PathPoint(20, 5, ahead=(9, 6)), (40, 30)])
    image = sketch.mirror(shape, line)

    model.set_variable("lean", 60)
    way = complex(math.cos(math.radians(60)), math.sin(math.radians(60)))
    for a, b in zip(
        bent(sketch, shape.shapes[0]), bent(sketch, image.shapes[0]), strict=True
    ):
        assert abs(way * way * a.conjugate() - b) < 1e-5


def test_two_curves_that_are_in_place_already_can_be_tied(sketch: Sketch):
    """Their points say nothing new then, but one still gets the shape of the other."""
    one = sketch.conic((10, 0), (0, 20), (10, 20), 0.5)
    other = sketch.conic((-10, 0), (0, 20), (-10, 20), 0.6)
    assert not sketch.loose

    def fullness() -> list[ft.Size]:
        return [it.rho for it in sketch.data.shapes if isinstance(it, ft.Conic)]

    sketch.symmetric(one.conic_id, other.conic_id, about="y-axis")
    assert fullness() == [0.5, 0.5]
    sketch.set_rho(other.conic_id, 0.7)
    assert fullness() == [0.7, 0.7]
    with pytest.raises(SketchError, match="holds that already"):
        sketch.symmetric(one.conic_id, other.conic_id, about="y-axis")


def test_a_row_of_images_all_follow(sketch: Sketch):
    shape = sketch.path([ecad.PathPoint(20, 5, ahead=(9, 6)), (40, 30)])
    second = sketch.mirror(shape, "y-axis")
    third = sketch.mirror(second, "x-axis")
    sketch.set_handle(third.shapes[0], "start", (-4, -4))
    assert curve(sketch, second.shapes[0]).start_handle == near((-4, 4))
    assert curve(sketch, shape.shapes[0]).start_handle == near((4, 4))


@pytest.mark.parametrize("type", ["smooth", "symmetric"])
@pytest.mark.parametrize("from_image", [False, True])
def test_the_curve_beside_it_stays_in_line(
    sketch: Sketch, type: ecad.api.PointType, from_image: bool
):
    path = sketch.path([(10, 0), ecad.PathPoint(30, 10, ahead=(3, 6)), (20, 40)])
    sketch.set_point_type(path.points[1], type)
    [image] = sketch.mirror([path.shapes[0]], "y-axis")
    if from_image:
        sketch.set_handle(image, "end", (-3, -9))
    else:
        sketch.set_handle(path.shapes[0], "end", (3, -9))
    assert curve(sketch, path.shapes[0]).end_handle == near((3, -9))
    beside = curve(sketch, path.shapes[1]).start_handle
    assert beside
    assert beside[0] * -9 - beside[1] * 3 == pytest.approx(0, abs=1e-4)
    if type == "symmetric":
        assert beside == near((-3, 9))


def test_an_automatic_point_stays_automatic(sketch: Sketch):
    points = [
        (10, -20),
        ecad.PathPoint(12, 0, type="automatic"),
        ecad.PathPoint(30, 10, ahead=(3, 6)),
        (20, 40),
    ]
    path = sketch.path(points)
    [image] = sketch.mirror([path.shapes[1]], "y-axis")
    sketch.move([image], (-5, 2))
    assert curve(sketch, path.shapes[1]).start_handle is None


def leaning(sketch: Sketch) -> tuple[str, str, list[str]]:
    """A curve and its image, whose handles in the file are from before a turn."""
    model = sketch._model
    model.set_variable("lean", 90)
    guide = sketch.path([(0, 0), (0, 50)], construction=True)
    sketch.coincident(guide.points[0], "origin")
    sketch.dimension(guide.shapes[0], "x-axis", value="lean")
    ends = [
        ecad.PathPoint(20, 5, ahead=(9, 6)),
        ecad.PathPoint(40, 30, ahead=(5, 5)),
    ]
    [own] = sketch.path(ends).shapes
    [image] = sketch.mirror([own], guide.shapes[0])
    rules = [id for id, it in sketch.constraints.items() if it.kind == "symmetric"]
    model.set_variable("lean", 60)
    return own, image, rules


def test_old_handles_of_the_image_change_nothing(sketch: Sketch):
    own, image, _ = leaning(sketch)
    before = curve(sketch, own)
    sketch.set_handle(image, "start", (3, 9))
    assert curve(sketch, own).end_handle == near(before.end_handle or (0, 0))

    before = curve(sketch, own)
    sketch.move([image], (1, 1))
    assert curve(sketch, own).start_handle == near(before.start_handle or (0, 0))
    assert curve(sketch, own).end_handle == near(before.end_handle or (0, 0))


@pytest.mark.parametrize("what", ["rule", "original"])
def test_the_image_stays_when_it_is_by_itself(sketch: Sketch, what: str):
    own, image, rules = leaning(sketch)
    before = bent(sketch, image)
    sketch.remove_items(*(rules if what == "rule" else [own]))
    assert bent(sketch, image) == pytest.approx(before, abs=1e-5)


# Outside the sketch, and in the file


def test_across_an_edge_that_moves(sketch: Sketch):
    model = sketch._model
    model.set_variable("wide", 40)
    sketch.rectangle("wide", 30)
    plate = model.parts["Part"].extrude(sketch, 5, name="Plate")
    holes = model.parts["Part"].add_sketch("Holes", on=plate.top)
    hole = holes.circle(4, at=(35, 10))
    right = sketch.data.shapes[1].id
    image = holes.mirror(hole, f"plate/{right} & plate/top")
    assert spot(holes, image.center) == near((45, 10))

    model.set_variable("wide", 50)
    solved = model.rebuild().sketches[holes.id].solved
    assert solved.points[image.center] == near((65, 10))
    with pytest.raises(SketchError, match="tied to"):
        holes.mirror(hole, "plate/l99 & plate/top")


def test_it_is_the_same_after_saving(sketch: Sketch):
    leaf(sketch)
    text = to_text(sketch._model.file)
    file, problems = parse(text)
    assert not problems
    assert to_text(file) == text


def test_without_its_constraints_it_is_a_shape_by_itself(sketch: Sketch):
    _, own, _, image = leaf(sketch)
    for id in list(sketch.constraints):
        sketch.remove_constraint(id)
    before = curve(sketch, image[0]).end_handle
    sketch.set_handle(own[0], "end", (3, -9))
    assert curve(sketch, image[0]).end_handle == before


def test_two_versions_of_a_mirrored_curve_are_combined(sketch: Sketch):
    path = [ecad.PathPoint(10, 0, ahead=(8, -4)), ecad.PathPoint(40, 20, ahead=(0, 9))]
    first = sketch.path(path)
    image = sketch.mirror(first, "y-axis")
    base = to_text(sketch._model.file)

    def version(change: Callable[[Sketch], object]) -> ft.EcadFile:
        model = ecad.new("Mirror")
        model.file, _ = parse(base)
        change(model.sketches[sketch.id])
        return model.file

    # One bends the original, and the other one moves the image and mirrors something.
    ours = version(lambda it: it.set_handle(first.shapes[0], "start", (12, 6)))

    def move(it: Sketch):
        it.drag(image.points[1], (-50, 25))
        it.mirror(it.circle(4, at=(20, 40)).circle_id, "y-axis")

    file, conflicts = merge(parse(base)[0], ours, version(move))
    assert file and conflicts == []
    assert check(file) == []
    model = ecad.new("Mirror")
    model.file = file
    both = model.sketches[sketch.id]
    assert both._model.problems == []
    assert are_alike(both, first.shapes[0], image.shapes[0])
    assert spot(both, first.points[1]) == near((50, 25))
    assert curve(both, first.shapes[0]).start_handle == near((12, 6))
    assert len(both.data.shapes) == 4


def test_handles_that_only_follow_are_no_conflict(sketch: Sketch):
    guide = sketch.path([(0, 0), (0, 50)], construction=True)
    [own] = sketch.path([ecad.PathPoint(20, 5, ahead=(9, 6)), (40, 30)]).shapes
    sketch.mirror([own], guide.shapes[0])
    base = to_text(sketch._model.file)

    def version(change: Callable[[Sketch], object]) -> ft.EcadFile:
        model = ecad.new("Mirror")
        model.file, _ = parse(base)
        change(model.sketches[sketch.id])
        return model.file

    def lean(it: Sketch):
        it.drag(guide.points[1], (10, 50))
        it.move(guide.points[1:], (1, 0))

    def pull(to: Spot) -> ft.EcadFile:
        return version(lambda it: it.set_handle(own, "start", to))

    file, conflicts = merge(parse(base)[0], pull((3, 9)), version(lean))
    assert file and conflicts == []
    # What is a conflict shows up once.
    _, conflicts = merge(parse(base)[0], pull((3, 9)), pull((9, 3)))
    assert len(conflicts) == 1
    assert own in conflicts[0].key
