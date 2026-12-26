"""Faces, edges and corners have names that last, and can be measured by them."""

from math import pi

import pytest

import everydaycad as ecad
from everydaycad.api import Part
from everydaycad.shapes import NameLost


def plate(width: float = 60) -> tuple[ecad.Model, Part]:
    """60 x 40 x 8, with a corner on the origin."""
    model = ecad.new("Test")
    model.set_variable("width", width)
    part = model.add_part("Plate")
    sketch = part.add_sketch("Outline")
    sketch.rectangle("width", 40)
    part.extrude(sketch, 8)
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
    part.extrude(sketch, 8)
    slot = part.add_sketch("Slot outline", on="disc/top")
    slot.rectangle(10, 60, at=(-5, -30))
    part.cut(slot, 3, name="Slot")
    # Both ends of the slot's floor lie between the same two faces, and touch the same.
    ends = [e for e in part.edges if e.name.startswith("disc/o1 & slot/bottom")]
    assert [edge.name for edge in ends] == [
        "disc/o1 & slot/bottom (1 of 2)",
        "disc/o1 & slot/bottom (2 of 2)",
    ]
    assert not any(edge.lasting for edge in ends)
    for name in ("disc/o1 & slot/bottom", ends[0].name):
        with pytest.raises(NameLost):
            part.edge(name)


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
    other.extrude(sketch, 5)
    assert ecad.distance(part, other) == 40
