"""Lofts: from the file and the Python API, and what they are called afterwards.

Between two outlines that are alike, the volume is that of a pyramid without its top:
height / 3 * (A + B + sqrt(A * B)).
"""

from collections.abc import Sequence
from math import cos, pi, sin, sqrt, tau
from multiprocessing import Pipe
from pathlib import Path
from typing import Any

import pytest
from build123d import import_step
from dormant import dormant

import everydaycad as ecad
from everydaycad import LoftPoint, Outline, format
from everydaycad import format_types as ft
from everydaycad import message_types as mt
from everydaycad.api import Loft, Part, Sketch
from everydaycad.changes import compare
from everydaycad.drawing import draw
from everydaycad.format import parse, to_text
from everydaycad.measure import volume
from everydaycad.merge import merge
from everydaycad.rebuild import rebuild
from everydaycad.worker import Build, _Desk


def near(value: float, rel: float = 1e-6) -> Any:
    return pytest.approx(value, rel=rel, abs=1e-6)


def size(part: Part, again: bool = False) -> float:
    """Its volume, after a look at all that can be wrong with it."""
    built = part._model.rebuild()
    assert [str(problem) for problem in built.problems] == []
    solid = built.parts[part.id]
    assert solid.raw.is_valid and solid.shape.is_valid
    assert all(solid.names.values())  # Every face has a name,
    assert all(face.lasting for face in part.faces)  # and all of them last.
    exact = volume(solid.shape)
    drawn = draw(part.id, solid).part
    assert drawn.volume == near(exact)
    assert all(face.triangles for face in drawn.faces)
    if again:  # The same from the file, with nothing remembered.
        built = rebuild(parse(to_text(part._model.file))[0])
        assert not built.problems
        assert volume(built.parts[part.id].shape) == near(exact)
    return exact


def problem(model: ecad.Model) -> format.Problem:
    [only] = model.problems
    return only


def names(part: Part) -> set[str]:
    return {face.name for face in part.faces}


def all_names(part: Part) -> list[set[str]]:
    built = part._model.rebuild().parts[part.id]
    return [set(own) for own in built.names.values()]


def square(sketch: Sketch, wide: float, deep: float | None = None) -> None:
    deep = wide if deep is None else deep
    sketch.rectangle(wide, deep, at=(-wide / 2, -deep / 2))


def polygon(sketch: Sketch, corners: int, far: float, turned: float = 0) -> None:
    turns = [turned + tau * n / corners for n in range(corners)]
    sketch.path([(far * cos(it), far * sin(it)) for it in turns], closed=True)


class Stack:
    """Sketches above each other, each on a plane of its own."""

    def __init__(self) -> None:
        self.model = ecad.new("Test")
        self.part = self.model.add_part("Vase")

    def at(self, height: float, name: str) -> Sketch:
        if not height:
            return self.model.add_sketch(name)
        plane = self.model.add_plane(f"At {name}", on="XY", offset=height)
        return self.model.add_sketch(name, on=plane)


def frustum(a: float, b: float, height: float) -> float:
    return height / 3 * (a + b + sqrt(a * b))


def vase(*wide: float, step: float = 30, **how: Any) -> tuple[Stack, Loft]:
    """Squares above each other, called a, b, c and so on."""
    stack = Stack()
    sketches: list[Sketch] = []
    for n, each in enumerate(wide):
        sketch = stack.at(n * step, "abcdef"[n])
        square(sketch, each)
        sketches.append(sketch)
    return stack, stack.part.loft(sketches, name="Vase body", **how)


# What it makes


def test_goes_from_one_square_to_another() -> None:
    stack, loft = vase(40, 20)
    assert size(stack.part) == near(frustum(1600, 400, 30))
    assert loft.data.operation == "new"
    sides = {loft.side(f"l{n}", "a") for n in range(1, 5)}
    assert names(stack.part) == sides | {loft.start, loft.end}
    assert loft.start == "vase-body/end(s1)" and loft.end == "vase-body/end(s2)"
    assert all(face.kind == "plane" for face in stack.part.faces)
    # Each side has the name of its line on the other outline as well.
    [own] = [own for own in all_names(stack.part) if loft.side("l1", "b") in own]
    assert loft.side("l1", "a") in own


def test_goes_from_a_square_to_a_circle() -> None:
    stack = Stack()
    foot, neck = stack.at(0, "Foot"), stack.at(40, "Neck")
    square(foot, 40)
    neck.circle(20)
    loft = stack.part.loft([foot, neck])
    # The area at each height is a square of the height, so three of them are enough.
    middle = _between_square_and_circle(40, 10)
    assert size(stack.part, again=True) == near(
        40 / 6 * (1600 + 4 * middle + 100 * pi), 1e-5
    )
    assert len(stack.part.faces) == 6
    # The circle is one line, so all four sides are called after it, and each after
    # its own line of the square.
    assert {loft.side(f"l{n}", foot) for n in range(1, 5)} < names(stack.part)


def _between_square_and_circle(wide: float, radius: float) -> float:
    """The area halfway: a corner of the square meets the circle at 45 degrees."""
    count = 20_000
    places: list[complex] = []
    for n in range(count):
        t = n / count
        on_line = complex(wide / 2, wide * (t - 0.5))
        on_arc = radius * complex(cos((t - 0.5) * pi / 2), sin((t - 0.5) * pi / 2))
        places.append((on_line + on_arc) / 2)
    total = sum(
        (a.conjugate() * b).imag / 2
        for a, b in zip(places, [*places[1:], places[0] * 1j], strict=True)
    )
    return 4 * total


def test_ends_in_a_point() -> None:
    stack = Stack()
    foot, tip = stack.at(0, "Foot"), stack.model.add_point("Tip", at=(0, 0, 30))
    square(foot, 40)
    loft = stack.part.loft([foot, tip])
    assert size(stack.part, again=True) == near(1600 * 30 / 3)
    assert len(stack.part.faces) == 5
    assert loft.sections[1] == LoftPoint("tip/point", "point")
    with pytest.raises(ValueError, match="ends in a point"):
        _ = loft.end


def test_starts_in_a_point_of_a_sketch_and_a_corner() -> None:
    stack = Stack()
    foot = stack.at(0, "Foot")
    square(foot, 40)
    block = stack.model.add_part("Block")
    block.extrude(foot, 10)
    top = stack.at(40, "Top")
    square(top, 10)
    corner = next(it for it in block.corners if near(10) == it.at[2])
    stack.part.loft([corner, top])
    assert size(stack.part) == near(100 * 30 / 3)


def test_goes_straight_through_several() -> None:
    stack, loft = vase(40, 20, 30)
    want = frustum(1600, 400, 30) + frustum(400, 900, 30)
    assert size(stack.part) == near(want)
    assert len(stack.part.faces) == 10
    assert loft.side("l1", "b", "a") == "vase-body/l1(s2-s1)"
    with pytest.raises(ValueError, match="one on each side"):
        loft.side("l1", "b")
    below, above = loft.side("l1", "b", "a"), loft.side("l1", "b", "c")
    assert below != above
    assert stack.part.face(below).center[2] == near(12.5, 0.2)
    assert stack.part.face(above).center[2] > 30


def test_goes_smoothly_through_several() -> None:
    stack, loft = vase(40, 20, 40)
    straight = size(stack.part)
    loft.smooth = True
    # The curve through 20, 10 and 20 is a parabola.
    want = sum(weight * (40 - 80 * t * (1 - t)) ** 2 * 60 for t, weight in _gauss())
    assert size(stack.part, again=True) == near(want, 1e-5) != straight
    assert names(stack.part) == {
        *(loft.side(f"l{n}", "a") for n in range(1, 5)),
        *(loft.start, loft.end),
    }


@pytest.mark.parametrize("times", [1, dormant(10)])
def test_goes_smoothly_from_a_slot_through_a_circle_and_back(times: int) -> None:
    stack = Stack()
    foot, belly, neck = (
        stack.at(30 * times * n, name) for n, name in enumerate(("a", "b", "c"))
    )
    for sketch in (foot, neck):
        sketch.slot((-20 * times, -3 * times), (20 * times, 5 * times), 10 * times)
    belly.circle(20 * times)
    stack.part.loft([foot, belly, neck], smooth=True)
    size(stack.part)
    assert len(stack.part.faces) == 6  # No slivers.


def _gauss() -> list[tuple[float, float]]:
    """Places and weights from 0 to 1 that add up exactly for a 5th power."""
    off = sqrt(3 / 5) / 2
    return [(0.5 - off, 5 / 18), (0.5, 8 / 18), (0.5 + off, 5 / 18)]


def test_with_two_outlines_smooth_makes_no_difference() -> None:
    stack, _ = vase(40, 20, smooth=True)
    assert size(stack.part) == near(frustum(1600, 400, 30))


@pytest.mark.parametrize(
    ("one", "other"), [(3, 4), (5, 4), dormant(3, 6), dormant(8, 3), dormant(7, 5)]
)
def test_outlines_with_different_numbers_of_lines(one: int, other: int) -> None:
    stack = Stack()
    foot, neck = stack.at(0, "Foot"), stack.at(30, "Neck")
    polygon(foot, one, 20)
    polygon(neck, other, 12, 0.1)
    loft = stack.part.loft([foot, neck])
    size(stack.part)
    found = names(stack.part)
    assert {loft.start, loft.end} < found
    # Every line of both has a side, and every corner of both meets a place.
    all_of_them = set[str]().union(*all_names(stack.part))
    assert {loft.side(f"l{n + 1}", foot) for n in range(one)} < all_of_them
    assert {loft.side(f"l{n + 1}", neck) for n in range(other)} < all_of_them
    meeting = loft.meeting()
    assert {a for a, _ in meeting} >= {f"foot/{it.id}" for it in foot.data.points}
    assert {b for _, b in meeting} >= {f"neck/{it.id}" for it in neck.data.points}


def test_holes_go_all_the_way_through() -> None:
    stack = Stack()
    foot, neck = stack.at(0, "Foot"), stack.at(30, "Neck")
    for sketch, wide in ((foot, 40), (neck, 20)):
        square(sketch, wide)
        sketch.circle(wide / 4)
    stack.part.loft([foot, neck])
    want = frustum(1600, 400, 30) - frustum(25 * pi, 25 / 4 * pi, 30)
    assert size(stack.part) == near(want)


def test_adds_to_a_part_and_cuts_one() -> None:
    stack = Stack()
    foot = stack.at(0, "Foot")
    square(foot, 40)
    stack.part.extrude(foot, 30)
    low, high = stack.at(30, "Low"), stack.at(50, "High")
    square(low, 20)
    square(high, 10)
    add = stack.part.loft([low, high])
    assert add.data.operation == "add"
    assert size(stack.part) == near(1600 * 30 + frustum(400, 100, 20))
    middle = stack.at(15, "Middle")
    middle.circle(4)
    ground = stack.model.add_sketch("Ground")
    ground.circle(8)
    cut = stack.part.loft([ground, middle], cut=True)
    taken = frustum(16 * pi, 4 * pi, 15)
    assert size(stack.part, again=True) == near(
        1600 * 30 + frustum(400, 100, 20) - taken, 1e-5
    )
    cut.operation = "add"
    assert (
        problem(stack.model).message == "This adds nothing. It is all inside the part."
    )


def test_goes_through_tilted_outlines_and_those_that_face_backward() -> None:
    stack = Stack()
    foot = stack.at(0, "Foot")
    square(foot, 20)
    plane = stack.model.add_plane("Lean", on="XY", offset=40, toward_x=30)
    lean = stack.model.add_sketch("Lean outline", on=plane)
    square(lean, 20)
    back = stack.model.add_plane("Back", on="XY", offset=-30, toward_x=180)
    under = stack.model.add_sketch("Under", on=back)
    square(under, 20)
    stack.part.loft([under, foot, lean])
    assert size(stack.part) > 400 * 30


# What meets


def test_a_match_turns_it_and_the_rest_follows() -> None:
    stack, loft = vase(40, 20)
    plain = size(stack.part)
    assert loft.meeting() == [(f"a/p{n}", f"b/p{n}") for n in range(1, 5)]
    loft.match([("a/p1", "b/p2")])
    turned = size(stack.part, again=True)
    assert turned < plain
    assert loft.meeting() == [
        ("a/p1", "b/p2"),
        ("a/p2", "b/p3"),
        ("a/p3", "b/p4"),
        ("a/p4", "b/p1"),
    ]
    assert loft.matches == [("a/p1", "b/p2")]
    loft.match(None)
    assert size(stack.part) == near(plain)


def test_a_match_can_be_on_a_circle() -> None:
    stack = Stack()
    foot, neck = stack.at(0, "Foot"), stack.at(40, "Neck")
    square(foot, 40)
    neck.circle(20)
    corner = foot.data.points[0].id
    circle = neck.data.shapes[0].id
    loft = stack.part.loft(
        [foot, neck], matches=[(f"foot/{corner}", (f"neck/{circle}", 0.75))]
    )
    size(stack.part)
    met = dict(loft.meeting())
    assert met[f"foot/{corner}"] == (f"neck/{circle}", near(0.75))


def test_matches_that_cross_are_refused() -> None:
    stack, loft = vase(40, 20)
    loft.match([("a/p1", "b/p1"), ("a/p2", "b/p3"), ("a/p3", "b/p2")])
    found = problem(stack.model)
    assert "/matches/m" in found.where
    assert "cross" in found.message


def test_a_match_between_outlines_that_are_not_neighbors_rests() -> None:
    stack, loft = vase(40, 20, 30, matches=[("a/p1", "b/p2")])
    turned = size(stack.part)
    a, b, c = loft.sections
    loft.go_through([b, c, a])
    assert loft.matches == [("a/p1", "b/p2")]
    assert ("a/p1", "b/p2") not in loft.meeting()
    loft.go_through([a, b, c])
    assert size(stack.part) == near(turned)
    loft.go_through([a, c])
    assert loft.data.matches is None


# Names that last


def test_names_stay_when_a_size_changes_or_the_order() -> None:
    stack, loft = vase(40, 20, 30, 10)
    a, b, c, d = loft.sections
    loft.go_through([a, b, c])
    before = all_names(stack.part)
    loft.go_through([c, b, a])
    assert loft.start == "vase-body/end(s3)"
    assert sorted(map(sorted, all_names(stack.part))) == sorted(map(sorted, before))
    # A new one at the end leaves the others as they were.
    loft.go_through([a, b, c, d])
    assert [it.id for it in loft.data.sections] == ["s1", "s2", "s3", "s4"]
    now = set[str]().union(*all_names(stack.part))
    assert set[str]().union(*before) - now == {"vase-body/end(s3)"}


def test_says_which_sketch_of_it_is_gone() -> None:
    stack, loft = vase(40, 20, 30)
    a, b, c = (stack.model.sketches[it] for it in "abc")
    b.remove(dependents="keep")
    with pytest.raises(ecad.NotFound, match='"b" of this loft is gone'):
        _ = loft.sections
    loft.go_through([a, c])
    assert size(stack.part) == near(frustum(1600, 900, 60))


def test_the_id_of_an_outline_that_is_gone_is_not_used_again() -> None:
    stack, loft = vase(40, 20, 30)
    stack.model.add_sketch("On top", on=stack.part.face(loft.end))
    a, b, _ = loft.sections
    loft.go_through([a, b])
    assert "gone" in str(problem(stack.model)) or "no face" in str(problem(stack.model))
    d = stack.at(60, "d")
    square(d, 10)
    loft.go_through([a, b, d])
    assert loft.data.sections[2].id == "s4"


def test_other_steps_build_on_it() -> None:
    stack, loft = vase(40, 20)
    before = size(stack.part)
    side = loft.side("l1", "a")
    on_side = stack.model.add_sketch("Hole", on=stack.part.face(side))
    on_side.circle(4)
    stack.part.cut(on_side, 3)
    assert size(stack.part) == near(before - 4 * pi * 3)
    stack.part.fillet(
        [f"{loft.side(f'l{n}', 'a')} & {loft.end}" for n in range(1, 5)], 1
    )
    assert size(stack.part) < before


def test_names_that_people_gave_are_for_the_sides_too() -> None:
    stack, loft = vase(40, 20)
    a = stack.model.sketches["a"]
    a.rename_shape("l1", "felt seat")
    side = loft.side("felt seat", "a")
    assert side == "vase-body/l1(s1-s2)"
    named = stack.part.face("vase-body/felt seat(s1-s2)")
    assert named.center == stack.part.face(side).center
    # A file only has the id, as that name can change.
    on_it = stack.model.add_sketch("On it", on="vase-body/felt seat(s1-s2)")
    assert on_it.on == side


# What can't be


def refused(sections: Sequence[Any], stack: Stack, **how: Any) -> str:
    stack.part.loft(sections, **how)
    return problem(stack.model).message


def test_outlines_in_one_plane_are_refused() -> None:
    stack = Stack()
    one, other = stack.at(0, "One"), stack.at(0, "Other")
    square(one, 40)
    square(other, 10)
    assert "lie in one plane" in refused([one, other], stack)


def test_a_point_in_the_plane_of_the_outline_is_refused() -> None:
    stack = Stack()
    one = stack.at(0, "One")
    one.rectangle(40, 40)  # The origin is a corner of it.
    assert "lie in one plane" in refused([one, "origin"], stack)


def test_what_would_run_through_itself_is_refused() -> None:
    stack = Stack()
    one, other = stack.at(0, "One"), stack.at(10, "Other")
    square(one, 40)
    middle = stack.model.add_plane("Steep", on="XY", offset=5, toward_x=60)
    steep = stack.model.add_sketch("Steep outline", on=middle)
    square(steep, 40)
    square(other, 40)
    assert "run through itself" in refused([one, steep, other], stack)


def test_outlines_with_other_numbers_of_holes_are_refused() -> None:
    stack = Stack()
    one, other = stack.at(0, "One"), stack.at(10, "Other")
    square(one, 40)
    square(other, 40)
    other.circle(5)
    message = refused([one, other], stack)
    assert "Other has 1 hole, and One has no hole" in message


def test_areas_apart_from_each_other_are_refused_until_one_is_picked() -> None:
    stack = Stack()
    one, other = stack.at(0, "One"), stack.at(10, "Other")
    square(one, 40)
    other.circle(10, at=(-10, 0))
    other.circle(6, at=(10, 0))
    loft = stack.part.loft([one, other])
    found = problem(stack.model)
    assert "2 areas apart" in found.message and "sections/s2/areas" in found.where
    loft.go_through([one, Outline(other, [other.area_at((-10, 0))])])
    assert loft.data.sections[1].id == "s2"
    size(stack.part)


def test_the_api_says_what_does_not_fit() -> None:
    stack = Stack()
    one, other = stack.at(0, "One"), stack.at(10, "Other")
    square(one, 40)
    square(other, 40)
    tip = stack.model.add_point("Tip", at=(0, 0, 30))
    loft = stack.part.loft
    with pytest.raises(ValueError, match="two outlines"):
        loft([one])
    with pytest.raises(ValueError, match="not go through"):
        loft([one, tip, other])
    with pytest.raises(ValueError, match="twice"):
        loft([one, other, one])
    with pytest.raises(ValueError, match="nothing to cut"):
        loft([one, other], cut=True)
    with pytest.raises(ValueError, match="is a sketch"):
        loft([one, "other"])
    with pytest.raises(ValueError, match="how far along"):
        loft([one, other], matches=[("one/l1", "other/p1")])
    with pytest.raises(ValueError, match="isn't on an outline"):
        loft([one, other], matches=[("foot/p1", "other/p1")])
    assert not stack.model.lofts


def test_the_file_is_checked() -> None:
    stack, loft = vase(40, 20, matches=[("a/p1", "b/p2")])
    file = stack.model.file

    def wrong(**changed: Any) -> list[str]:
        copy = file.model_copy(deep=True)
        [step] = [it for it in copy.documents[0].steps if isinstance(it, ft.Loft)]
        for name, value in changed.items():
            setattr(step, name, value)
        return [it.message for it in format.check(parse(to_text(copy))[0])]

    a, b = loft.data.sections
    point = ft.PointSection(
        id="s3", kind="point", at=ft.PointRef(kind="point", on="origin")
    )
    assert not wrong()
    assert "not go through one" in wrong(sections=[a, point, b])[0]
    assert "twice" in wrong(sections=[a, b, a.model_copy(update={"id": "s3"})])[0]
    assert (
        'have the id "s1"' in wrong(sections=[a, b.model_copy(update={"id": "s1"})])[0]
    )

    def match(item: str, along: float | None = None) -> list[str]:
        one, other = (
            ft.OutlinePlace(section="s1", item=item, along=along),
            ft.OutlinePlace(section="s2", item="p1"),
        )
        return wrong(matches=[ft.LoftMatch(id="m1", places=(one, other))])

    assert not match("p1") and not match("l1", 0.5)
    assert 'has no point or line "p9"' in match("p9")[0]
    assert "nothing to go along" in match("p1", 0.5)[0]
    assert "how far along" in match("l1")[0]


# Together with the rest


def test_two_changes_to_a_loft_merge() -> None:
    stack, _ = vase(40, 20, 30)
    base = stack.model.file
    ours, theirs = base.model_copy(deep=True), base.model_copy(deep=True)

    def loft_in(file: ft.EcadFile) -> ft.Loft:
        return next(it for it in file.documents[0].steps if isinstance(it, ft.Loft))

    loft_in(ours).smooth = True
    loft_in(theirs).name = "Bowl"
    both, conflicts = merge(base, ours, theirs)
    assert both and not conflicts
    assert loft_in(both).smooth and loft_in(both).name == "Bowl"
    # A match on one side, and another order on the other, need a look.
    places = (
        ft.OutlinePlace(section="s1", item="p1"),
        ft.OutlinePlace(section="s2", item="p2"),
    )
    loft_in(ours).matches = [ft.LoftMatch(id="m1", places=places)]
    loft_in(theirs).sections.reverse()
    _, conflicts = merge(base, ours, theirs)
    assert conflicts
    said = [str(it) for it in compare(base, ours)]
    assert any("p1 of s1 with p2 of s2" in it for it in said)


def test_a_line_that_the_other_side_took_out_is_a_conflict() -> None:
    stack, _ = vase(40, 20)
    base = stack.model.file
    ours, theirs = base.model_copy(deep=True), base.model_copy(deep=True)
    [step] = [it for it in ours.documents[0].steps if isinstance(it, ft.Loft)]
    places = (
        ft.OutlinePlace(section="s1", item="p1"),
        ft.OutlinePlace(section="s2", item="p2"),
    )
    step.matches = [ft.LoftMatch(id="m1", places=places)]
    sketch = next(it for it in theirs.documents[0].steps if it.id == "b")
    assert isinstance(sketch, ft.Sketch)
    sketch.points = [it for it in sketch.points if it.id != "p2"]
    sketch.shapes = [
        it
        for it in sketch.shapes
        if isinstance(it, ft.Line) and "p2" not in {it.start, it.end}
    ]
    sketch.constraints.clear()
    sketch.dimensions.clear()
    _, conflicts = merge(base, ours, theirs)
    assert conflicts


def test_a_copy_of_the_document_and_of_the_part_work() -> None:
    stack, _ = vase(40, 20)
    want = size(stack.part)
    other = stack.model.add_document("Other")
    copy = stack.model.insert_part(stack.part, document=other)
    assert volume(stack.model.rebuild().parts[copy.id].raw) == near(want)
    side = next(iter(names(copy)))
    assert side.partition("/")[2] in names(stack.part)


def test_changes_say_what_a_loft_does() -> None:
    stack, _ = vase(40, 20, 30)
    without = stack.model.file.model_copy(deep=True)
    without.documents[0].steps.pop()
    [said] = [str(it) for it in compare(without, stack.model.file)]
    assert "which makes part vase, from a to b to c" in said


def test_goes_out_as_step(tmp_path: Path) -> None:
    stack, _ = vase(40, 20, 40, smooth=True)
    want = size(stack.part)
    stack.model.export(tmp_path / "vase.step", parts=[stack.part])
    assert import_step(tmp_path / "vase.step").volume == near(want, 1e-4)


def test_splitting_a_line_keeps_the_area_that_a_loft_takes() -> None:
    stack = Stack()
    one, other = stack.at(0, "One"), stack.at(10, "Other")
    square(one, 40)
    square(other, 40)
    other.circle(6, at=(50, 0))
    stack.part.loft([one, Outline(other, [other.area_at((0, 0))])])
    want = size(stack.part)
    line = other.data.shapes[0].id
    other.split(line, (0, -20))
    assert len(other.data.shapes) == 6
    assert size(stack.part) == near(want)


def test_splitting_a_line_keeps_the_matches_on_it_where_they_are() -> None:
    for part, item, along in ((0.25, "l1", 0.5), (0.5, "p5", None), (0.75, "l5", 0.5)):
        stack, loft = vase(40, 20, matches=[(("a/l1", part), "b/p1")])
        want = size(stack.part)
        stack.model.sketches["a"].split("l1", (0, -20))
        spot = f"a/{item}" if along is None else (f"a/{item}", along)
        assert loft.matches == [(spot, "b/p1")]
        assert size(stack.part) == near(want)


def test_a_side_at_an_end_keeps_its_name_when_another_outline_comes_there() -> None:
    stack, loft = vase(20, 30, 20)
    a, b, c = loft.sections
    loft.go_through([b, c])
    assert isinstance(b, Outline)
    side = loft.side("l1", b)
    assert side in names(stack.part)
    on_side = stack.model.add_sketch("On it", on=stack.part.face(side))
    on_side.circle(2)
    center = stack.part.face(side).center
    loft.go_through([a, b, c])
    size(stack.part)
    assert stack.part.face(side).center == center


def test_which_corners_meet_is_only_worked_out_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stack, loft = vase(40, 20)
    met = loft.meeting()

    def again(*_: Any, **__: Any) -> None:
        raise AssertionError("worked out again")

    monkeypatch.setattr("everydaycad.rebuild.lines_between", again)
    stack.model.add_part("Other").extrude(stack.model.sketches["a"], 5)
    assert loft.meeting() == met


def test_the_page_hears_which_corners_meet() -> None:
    stack, loft = vase(40, 20)
    loft.match([("a/p1", "b/p2")])

    def lines() -> list[mt.MeetingLine]:
        desk = _Desk(Pipe()[0])
        data = to_text(stack.model.file).encode()
        message = desk._build(Build("a.ecad.json", "r", data)).message
        end = 4 + int.from_bytes(message[:4], "little")
        [shape] = mt.Shapes.model_validate_json(message[4:end]).lofts or []
        assert shape.id == loft.id
        return shape.lines

    found = lines()
    assert len(found) == 4
    [pinned] = [line for line in found if line.match]
    assert [(it.section, it.item) for it in pinned.places] == [
        ("s1", "p1"),
        ("s2", "p2"),
    ]
    assert pinned.at[0][2] == near(0) and pinned.at[1][2] == near(30)
    # Also when nothing can be made of it, as that is when somebody has to see them.
    loft.match([("a/p1", "b/p3"), ("a/p2", "b/p2")])
    assert problem(stack.model)
    assert len(lines()) >= 2
