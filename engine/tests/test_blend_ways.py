"""Fillets and chamfers beside earlier ones: all together, and with a sharp twin."""

from collections import Counter
from collections.abc import Callable
from dataclasses import replace
from itertools import permutations
from multiprocessing import Pipe
from typing import Any

import pytest
from test_blend_names import meeting

import everydaycad as ecad
from everydaycad.api import Part
from everydaycad.blend import Group, NotBlended, _Blend, _No
from everydaycad.blend_ways import Behind, TwinTooSlow, blend, ran_out_of_time
from everydaycad.format import to_text
from everydaycad.message_types import Shapes
from everydaycad.shapes import find_shapes
from everydaycad.worker import Build, _Desk

FOOT = "plate/top & block/"
TOP = "block/top & block/"
NOTE = (
    "There is a crease or notch where this meets other edges. That can matter "
    "for a simulation."
)


def block() -> tuple[ecad.Model, Part]:
    """A block on a plate."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    under = part.add_sketch("Under")
    under.rectangle(60, 50)
    part.extrude(under, 10, name="Plate")
    on = part.add_sketch("On", on="plate/top")
    on.rectangle(30, 25, at=(15, 12))
    part.extrude(on, 20, name="Block")
    return model, part


def corner() -> tuple[ecad.Model, Part]:
    """An L, so the upright edge between `l3` and `l6` is an inner one."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    shape = part.add_sketch("Shape")
    shape.rectangle(50, 20)
    shape.rectangle(20, 50)
    part.extrude(shape, 20, name="Block", areas=shape.areas)
    return model, part


INNER = "block/l3 & block/l6"


def drill(part: Part, on: str = "plate/top", at: tuple[float, float] = (6, 44)) -> None:
    """Something else between two fillets, far from both."""
    hole = part.add_sketch("Drill", on=on)
    hole.circle(2, at=at)
    part.cut(hole, 2, name="Hole")


def drill_corner(part: Part) -> None:
    drill(part, "block/top", (9, 42))


def side_names(part: Part) -> set[str]:
    return {face.name for face in part.faces if "/side(" in face.name}


def test_every_order_of_edges_that_meet_gives_the_same():
    sizes: set[float] = set()
    for order in permutations([f"{FOOT}l1", f"{FOOT}l2", "block/p2"]):
        model, part = block()
        for edge in order:
            # Once an upright edge is round, the edge at its foot runs on around it.
            if all(edge != it.name for it in part.edges):
                continue
            part.fillet(edge, 3, name=edge.rpartition("/")[2])
        assert model.problems == []
        assert model.notes == []
        sizes.add(round(part.volume, 2))
    assert len(sizes) == 1


def between_hole(model: ecad.Model, part: Part) -> None:
    drill(part)


def between_join(model: ecad.Model, part: Part) -> None:
    peg = model.add_part("Peg")
    shape = peg.add_sketch("Shape")
    shape.circle(3, at=(6, 44))
    peg.extrude(shape, 15, name="Rod")
    part.combine(peg)


def between_row(model: ecad.Model, part: Part) -> None:
    drill(part)
    part.array_line("Hole", "X", 20, count=2, name="Row")


@pytest.mark.parametrize("between", [between_hole, between_join, between_row])
def test_something_else_between_two_fillets(
    between: Callable[[ecad.Model, Part], None],
):
    """Open CASCADE can't round the upright edge once its foot is round."""
    model, part = block()
    part.fillet(f"{FOOT}l1", 3, name="Foot")
    between(model, part)
    before = side_names(part)
    part.fillet("block/p2", 3, name="Upright")
    assert model.problems == []
    assert model.notes == []
    assert part.face("upright/side(block/p2)").radius == 3
    assert before < side_names(part)


def test_an_array_repeats_fillets_around_something_else():
    """The copies are rounded in all three ways too, and the original keeps its note."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    under = part.add_sketch("Under")
    under.rectangle(130, 60)
    part.extrude(under, 10, name="Plate")
    shape = part.add_sketch("Shape", on="plate/top")
    shape.rectangle(50, 20, at=(5, 5))
    shape.rectangle(20, 50, at=(5, 5))
    block = part.extrude(shape, 20, name="Block", areas=shape.areas)
    part.fillet(f"{TOP}l3", 1, name="First")
    drill(part, "block/top", (9, 42))
    part.fillet(INNER, 1, name="Inner")
    part.fillet(f"{TOP}l6", 9, name="Last")
    assert [note.place for note in model.notes] == ["Part, step Last"]
    drill(part, "plate/top", (120, 55))
    part.fillet(f"{TOP}l7", 1, name="End")
    part.array_line(block, "X", 62, count=2, name="Row")
    assert model.problems == []
    # On the copy all are made at once, and smooth. The notch on the original stays.
    assert [note.place for note in model.notes] == ["Part, step Last"]


def test_a_twin_that_took_too_long_is_tried_again():
    model, part = block()
    part.fillet(f"{FOOT}l1", 3, name="Foot")
    solid = replace(model.rebuild().parts[part.id], rounded=())
    edge = next(it for it in find_shapes(solid).edges if it.name == "block/p2")

    def sharp() -> None:
        try:
            try:
                no = NotBlended("slow", 0, 0)
                no.ran_out_of_time = True
                raise no
            except NotBlended as error:
                raise ValueError from error
        except ValueError as error:
            assert ran_out_of_time(error)
            raise TwinTooSlow from error

    groups = [Group(3, [edge.shape])]
    with pytest.raises(NotBlended) as caught:
        blend("Upright", "fillet", solid, groups, behind=Behind(sharp, tuple))
    assert caught.value.ran_out_of_time


def test_a_round_edge_further_away_can_still_be_in_the_way():
    """A boss covers the foot of the upright edge, so that only starts far above the
    fillet. Both are on the same wall."""
    model, part = block()
    part.fillet(f"{FOOT}l1", 3, name="Foot")
    beside = part.add_sketch("Beside", on="plate/top")
    beside.circle(8, at=(48, 12))
    part.extrude(beside, 12, name="Boss")
    part.fillet("block/p2", 2, name="Upright")
    assert model.problems == []
    assert "upright/side(block/p2)" in side_names(part)


def test_a_face_of_a_rescued_fillet_keeps_its_name():
    model, part = block()
    foot = part.fillet(f"{FOOT}l1", 3, name="Foot")
    drill(part)
    upright = part.fillet("block/p2", 3, name="Upright")
    names = {face.name for face in part.faces}
    for foot_size, size in ((2, 4), (4, 2), (3, 3)):
        foot.resize(foot_size)
        upright.resize(size)
        assert model.problems == []
        assert {face.name for face in part.faces} == names
        assert part.face("foot/side(plate/top+block/l1)").radius == foot_size
        assert part.face("upright/side(block/p2)").radius == size


def test_an_inner_corner_that_is_not_smooth_says_so():
    model, part = corner()
    part.fillet(f"{TOP}l3", 6, name="First")
    drill_corner(part)
    part.fillet(INNER, 6, name="Inner")
    assert model.notes == []
    last = part.fillet(f"{TOP}l6", 2, name="Last")
    assert model.problems == []
    [note] = model.notes
    assert note.message == NOTE
    assert note.where.endswith(f"/steps/{last.id}")
    assert note.place == "Part, step Last"
    last.remove()
    assert model.notes == []


def test_the_page_gets_the_note():
    model, part = corner()

    def shapes() -> Shapes:
        text = to_text(model.file).encode()
        message = _Desk(Pipe()[0])._build(Build("a.ecad.json", "r", text)).message
        size = int.from_bytes(message[:4], "little")
        return Shapes.model_validate_json(message[4 : 4 + size])

    part.fillet(f"{TOP}l3", 6, name="First")
    drill_corner(part)
    part.fillet(INNER, 6, name="Inner")
    assert shapes().notes is None
    part.fillet(f"{TOP}l6", 2, name="Last")
    sent = shapes()
    assert sent.problems == []
    assert [(it.where, it.message) for it in sent.notes or []] == [
        (note.where, note.message) for note in model.notes
    ]
    assert model.notes


def test_an_edge_that_runs_on_around_a_rounded_corner(monkeypatch: pytest.MonkeyPatch):
    """Open CASCADE can nearly always do this on the part itself, so here it may not.
    The rescue has to give the same."""
    real, refused = _Blend.attempt, list[_Blend]()

    def attempt(self: _Blend, *args: Any) -> Any:
        names = [name for own in self._solid.names.values() for name in own]
        if not any("/side(" in name for name in names):
            return real(self, *args)
        refused.append(self)
        return _No("failed", None)

    model, part = block()
    part.fillet("block/p2", 4, name="Upright")
    drill(part)
    rim = part.fillet(f"{TOP}l1", 2, name="Rim")
    volume, names = part.volume, {face.name for face in part.faces}
    assert "rim/side(block/l2+block/top)" in names
    rim.remove()
    monkeypatch.setattr(_Blend, "attempt", attempt)
    # A bit bigger, as the same again isn't made anew.
    part.fillet(f"{TOP}l1", 2.00001, name="Rim")
    assert model.problems == []
    assert model.notes == []
    assert refused
    assert part.volume == pytest.approx(volume, abs=0.01)
    # Each face is still found by the name that it had.
    assert len({str(part.face(name).center) for name in names}) == len(names)


def test_an_edge_that_an_earlier_fillet_made_longer():
    """The fillet at the foot of the next wall goes on past the corner."""
    model, part = block()
    part.fillet(f"{FOOT}l2", 6, name="Foot")
    drill(part)
    part.fillet("block/p2", 2, name="Upright")
    part.fillet(f"{FOOT}l1", 9, name="Last")
    assert model.problems == []
    assert part.face("last/side(plate/top+block/l1)").radius == 9


def test_a_bevel_beside_an_earlier_one():
    model, part = corner()
    part.chamfer(f"{TOP}l6", 2, name="First")
    drill_corner(part)
    part.chamfer(f"{TOP}l3", 5, name="Second")
    assert model.problems == []
    assert "second/side(block/l3+block/top)" in side_names(part)


@pytest.mark.parametrize("has_hole", [False, True])
def test_a_bevel_beside_an_earlier_fillet(has_hole: bool):
    model, part = block()
    part.fillet(f"{FOOT}l1", 3, name="Foot")
    if has_hole:
        drill(part)
    before = part.volume
    part.chamfer("block/p2", 3, name="Upright")
    assert model.problems == []
    assert "upright/side(block/p2)" in side_names(part)
    assert "foot/side(plate/top+block/l1)" in side_names(part)
    # Its foot is round, so it takes a bit less than the whole length.
    assert 60 < before - part.volume < 90 + 0.01


def test_bevels_that_meet_in_a_line_need_no_note():
    """Only a notch is worth one, as bevels always meet in a line."""
    model, part = block()
    part.chamfer(f"{TOP}l1", 3, name="First")
    drill(part)
    part.chamfer(f"{TOP}l2", 2, name="Second")
    part.chamfer("block/p2", 6, name="Upright")
    assert model.problems == []
    assert model.notes == []


def test_a_bevel_that_ends_in_a_notch_says_so():
    model, part = block()
    part.chamfer(f"{FOOT}l2", 6, name="First")
    drill(part)
    part.chamfer("block/p2", 2, name="Upright")
    part.chamfer(f"{FOOT}l1", 9, name="Last")
    assert model.problems == []
    assert "Part, step Last" in [note.place for note in model.notes]


def test_names_last_where_edges_meet():
    tally = meeting_tally(range(3))
    assert tally["all together"] > 0
    assert tally["edge names found"] > 0


def meeting_tally(seeds: range) -> Counter[str]:
    tally = Counter[str]()
    for seed in seeds:
        meeting(seed, tally)
    return tally
