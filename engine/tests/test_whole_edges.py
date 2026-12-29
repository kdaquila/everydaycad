"""An edge that the seam of a round face splits is one edge, and names in files from
before that still mean the same."""

from math import cos, pi, sin
from pathlib import Path

import numpy as np
import pytest
from build123d import export_step
from dormant import dormant

import everydaycad as ecad
from everydaycad.api import Part
from everydaycad.drawing import draw
from everydaycad.format import parse, to_text
from everydaycad.format_types import NoteSpot
from everydaycad.shapes import NameLost, find_corner, find_edge, find_shapes
from everydaycad.spots import find_spot, make_spot

RIM = "house/l4 & hole/o1"
FLOOR = "disc/o1 & slot/bottom"


@pytest.fixture(scope="module")
def holed() -> str:
    """The file of a house with a hole that goes in at the left of its roof, and comes
    out across the edge between the right wall and the floor."""
    return house(15)


def house(up: float) -> str:
    model = ecad.new("Test")
    part = model.add_part("House")
    outline = part.add_sketch("Outline", on="YZ")
    corners = [(-20, 0), (-20, 20), (0, 40), (20, 20), (20, 0)]
    points = [outline._point(*at) for at in corners]
    for start, end in zip(points, points[1:] + points[:1], strict=True):
        outline._line(start, end)
    part.extrude(outline, 100, name="House")
    hole = part.add_sketch("Hole outline", on="house/l2")
    hole.circle(6.6, at=(65, up))
    part.cut(hole, name="Hole")
    return to_text(model.file)


def opened(text: str) -> tuple[ecad.Model, Part]:
    model = ecad.Model(parse(text)[0])
    [part] = model.parts.values()
    return model, part


def slotted(start: float) -> tuple[ecad.Model, Part]:
    """A disc with a slot from this x to its right side, where its seam is."""
    model = ecad.new("Test")
    part = model.add_part("Disc")
    outline = part.add_sketch("Outline")
    outline.circle(40)
    part.extrude(outline, 8, name="Disc")
    slot = part.add_sketch("Slot outline", on="disc/top")
    slot.rectangle(30 - start, 10, at=(start, -5))
    part.cut(slot, 3, name="Slot")
    return model, part


def test_the_rim_of_a_hole_is_one_edge(holed: str):
    _, part = opened(holed)
    assert [edge.name for edge in part.edges if "hole/" in edge.name] == [
        "house/l5 & hole/o1",
        RIM,
        "house/l2 & hole/o1",
    ]
    rim = part.edge(RIM)
    assert (rim.lasting, rim.kind) == (True, "ellipse")
    assert rim.length == pytest.approx(13.83 + 1.22, abs=0.01)
    assert sorted(rim.ends) == [(61.813455, 20, 0), (68.186545, 20, 0)]
    # Where its pieces meet isn't a corner.
    assert len([it for it in part.corners if "hole/" in it.name]) == 2


def test_the_rim_stays_one_edge_when_the_hole_is_open_along_its_side():
    # It cuts the top of the roof too, which takes the seam away.
    model, part = opened(house(26))
    assert part.edge(RIM).length == pytest.approx(19.42, abs=0.01)
    part.fillet(RIM, 0.5)
    assert model.problems == []


@pytest.mark.parametrize("kind", ["fillet", dormant("chamfer")])
def test_the_rim_of_a_hole_can_be_rounded_and_saved(holed: str, kind: str):
    model, part = opened(holed)
    before = part.volume
    getattr(part, kind)(RIM, 1, name="Soft")
    assert model.problems == []
    assert part.solid.is_valid
    assert part.volume < before - 5
    _, again = opened(to_text(model.file))
    assert again.volume == part.volume


def test_an_edge_that_is_refused_is_the_one_that_was_picked(holed: str):
    model, part = opened(holed)
    fillet = part.fillet(RIM, 0.5, name="Soft")
    fillet.add_edges("house/l5 & house/bottom", 500)
    [problem] = model.problems
    assert '"house/l5 & house/bottom" can\'t be rounded' in problem.message


def test_its_line_is_drawn_from_end_to_end(holed: str):
    model, part = opened(holed)
    drawing = draw("house", model.rebuild().parts[part.id])
    [rim] = [edge for edge in drawing.part.edges if edge.name == RIM]
    assert rim.pieces and len(rim.pieces) == 2
    before = sum(e.points for e in drawing.part.edges[: drawing.part.edges.index(rim)])
    counted = sum(edge.points for edge in drawing.part.edges)
    lines = np.frombuffer(drawing.numbers, np.float32)[-3 * counted :].reshape(-1, 3)
    steps = np.diff(lines[before : before + rim.points], axis=0)
    long = np.linalg.norm(steps, axis=1)
    assert long.min() > 0
    assert long.sum() == pytest.approx(rim.length, rel=0.01)


def test_names_of_the_pieces_in_older_files_mean_the_whole_edge():
    model, part = slotted(0)
    whole = part.edge(FLOOR)
    assert (whole.kind, whole.radius, whole.center) == ("circle", 20, (0, 0, 5))
    pieces = [f"{FLOOR}[near slot/l1]", f"{FLOOR}[near slot/l3]"]
    for name in pieces:
        assert part.edge(name) is whole
    sizes: list[float] = []
    for names in ([FLOOR], pieces[:1], pieces):
        fillet = part.fillet(names, 1, name="Soft")
        assert model.problems == []
        sizes.append(part.volume)
        fillet.remove()
    assert sizes == [sizes[0]] * 3


def test_what_older_files_built_on_one_piece_stays_as_it_was():
    model, _ = slotted(0)
    solids = [*model.rebuild().parts.values()]
    whole, _ = find_edge(FLOOR, solids)
    piece, faces = find_edge(f"{FLOOR}[near slot/l1]", solids)
    assert piece.length == pytest.approx(whole.length / 2)
    assert [face.name for face in faces] == ["disc/o1", "slot/bottom"]


def test_an_edge_like_it_keeps_the_name_it_had():
    # The seam splits the right end of the slot. What it touches there is the same as
    # on the left, but no piece of it touches both sides.
    model, part = slotted(-30)
    left = part.edge(f"{FLOOR}[near slot/l1, slot/l3]")
    assert {x < 0 for x, _, _ in left.ends} == {True}
    part.fillet(left, 1, name="Soft")
    assert model.problems == []


def test_a_name_that_only_counts_says_why_it_cannot_be_used():
    model, part = slotted(-30)
    name = f"{FLOOR} (1 of 2)"
    assert name in {edge.name for edge in part.edges}
    with pytest.raises(NameLost, match="only counts edges that nothing tells") as error:
        part.edge(name)
    assert "Did you mean" not in str(error.value)
    with pytest.raises(NameLost, match="only counts faces"):
        part.face("disc/top (1 of 2)")
    with pytest.raises(NameLost, match="There is no edge"):
        part.edge("disc/nope (1 of 2)")
    part.fillet(name, 1, name="Soft")
    [problem] = model.problems
    assert "only counts edges that nothing tells apart" in problem.message


def test_notes_in_older_files_stay_where_they_were():
    model, part = slotted(0)
    solid = model.rebuild().parts[part.id]
    assert tuple(find_corner(FLOOR, [solid])) == pytest.approx((20, 0, 5))
    measured = part._drawn()

    def place(turn: float) -> tuple[float, float, float]:
        return 20 * cos(turn), 20 * sin(turn), 5

    # Both were measured from where the pieces met.
    older = {"part": "disc", "kind": "edge", "measured_from": FLOOR, "offset": [2]}
    for side, turn in (("l1", -0.1), ("l3", 0.1)):
        spot = NoteSpot.model_validate({**older, "on": f"{FLOOR}[near slot/{side}]"})
        thing, at = find_spot(spot, measured)
        assert thing.name == FLOOR
        assert at == pytest.approx(place(turn), abs=1e-3)
    on_face = {**older, "kind": "face", "on": "slot/bottom", "facing": [0, 0, 1]}
    spot = NoteSpot.model_validate({**on_face, "offset": [-0.5, 0.2, 0]})
    assert find_spot(spot, measured)[1] == pytest.approx((19.5, 0.2, 5))

    # New ones are measured from a real corner.
    new = make_spot("disc", part.edge(FLOOR), place(0.1), measured)
    assert new.on == FLOOR
    assert new.measured_from == f"{FLOOR} & slot/l3"
    assert find_spot(new, measured)[1] == pytest.approx(place(0.1), abs=2e-3)


def test_the_rim_of_a_hole_in_an_imported_part(holed: str, tmp_path: Path):
    _, part = opened(holed)
    export_step(part.solid, str(tmp_path / "house.step"))
    model = ecad.new("Test")
    [house] = model.import_file(tmp_path / "house.step")
    [rim] = [edge for edge in house.edges if edge.length == pytest.approx(15.047, 1e-3)]
    assert (rim.lasting, rim.name.count(" & "), "edge at" in rim.name) == (
        True,
        1,
        False,
    )
    # Files from before can have what one of its pieces was called.
    [found] = find_shapes(model.rebuild().parts[house.id]).edges[
        house.edges.index(rim) :
    ][:1]
    older = [name for name in found.points if "edge at" in name]
    assert len(older) == 2
    for name in older:
        assert house.edge(name) is rim
    house.fillet(older, 0.5)
    assert model.problems == []


def test_a_circle_between_two_round_faces_with_seams_in_other_places():
    model = ecad.new("Test")
    part = model.add_part("Disc")
    outline = part.add_sketch("Outline")
    outline.circle(20)
    part.extrude(outline, 5, name="Disc")
    section = part.add_sketch("Section", on="YZ")
    section.rectangle(6, 5, at=(0, 5))
    part.revolve(section, "Z", name="Knob")
    top = part.add_sketch("Top section", on="YZ")
    top.rectangle(10, 5, at=(0, 5))
    part.revolve(top, "Z", name="Wide")
    [solid] = model.rebuild().parts.values()
    [circle] = [it for it in find_shapes(solid).edges if len(it.pieces) > 1]
    edge = part.edge(circle.name)
    assert (edge.kind, edge.radius, edge.ends) == ("circle", 10, [])


def test_a_rim_that_goes_all_the_way_round_a_rod():
    # Both the rod and the hole have a seam that comes out in the rim. It isn't round.
    model = ecad.new("Test")
    part = model.add_part("Rod")
    outline = part.add_sketch("Outline")
    outline.circle(20)
    part.extrude(outline, 60, name="Rod")
    hole = part.add_sketch("Hole outline", on="YZ")
    hole.circle(8, at=(0, 30))
    part.cut(hole, 30, name="Hole")
    [solid] = model.rebuild().parts.values()
    shapes = find_shapes(solid)
    [rim] = [edge for edge in shapes.edges if edge.name == "rod/o1 & hole/o1"]
    assert rim.lasting
    assert len(rim.pieces) > 1
    assert part.edge(rim.name).ends == []
    assert part.edge(rim.name).length == pytest.approx(8 * pi, rel=0.02)
    part.fillet(rim.name, 0.5)
    assert model.problems == []
