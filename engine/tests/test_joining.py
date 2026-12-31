"""One point in place of two ends, and an end for each shape in place of one point."""

import math

import pytest

import everydaycad as ecad
from everydaycad import format
from everydaycad.api import Part, Sketch
from everydaycad.format_types import Point
from everydaycad.relations import SketchError


def near(at: object) -> object:
    return pytest.approx(at, abs=1e-5)


def outline(**closed: bool) -> tuple[ecad.Model, Part, Sketch]:
    """A plate whose outline has the ends p1 and p5 in one spot, held together."""
    model = ecad.new("Plate")
    part = model.add_part("Plate")
    sketch = part.add_sketch("Outline")
    sketch.path([(0, 0), (40, 0), (40, 30), (0, 30), (0, 0.5)])
    if closed.get("closed", True):
        sketch.coincident("p1", "p5")
        part.extrude(sketch, 10, name="Plate")
    return model, part, sketch


def rules(sketch: Sketch) -> list[tuple[str, tuple[str, ...]]]:
    return [(it.kind, tuple(it.items)) for it in sketch.data.constraints]


def ends(sketch: Sketch) -> dict[str, tuple[str, str]]:
    return {
        it.id: (it.start, it.end)
        for it in sketch.data.shapes
        if not isinstance(it, format.Circle)
    }


def test_two_ends_come_together_as_with_a_constraint():
    _, _, held = outline(closed=False)
    held.coincident("p1", "p5")
    _, _, sketch = outline(closed=False)
    edited = sketch.join("p1", "p5")
    assert (edited.point, edited.shapes, edited.lost) == ("p1", ["l1", "l4"], [])
    assert rules(sketch) == []
    assert ends(sketch)["l4"] == ("p4", "p1")
    there = held.places
    assert sketch.places == {id: near(there[id]) for id in ("p1", "p2", "p3", "p4")}


def test_ends_that_are_tied_already_become_one():
    model, part, sketch = outline()
    volume = part.volume
    edited = sketch.join("p1", "p5")
    assert (edited.lost, edited.broken, rules(sketch)) == (["c1"], [], [])
    assert (part.volume, model.problems) == (near(volume), [])


def dot(sketch: Sketch, name: str) -> None:
    """Tie a loose point to something outside."""
    first = sketch.path([(3, 3), (5, 6)]).points[0]
    sketch.coincident(first, name)


def test_a_fillet_on_the_edge_of_either_point_stays():
    # The edge goes by the first of two points in one spot.
    for both, stays in ((False, "p1"), (True, "p5")):
        model, part, sketch = outline()
        soft = part.fillet(["plate/p1"], 4, name="Soft")
        if both:
            dot(part.add_sketch("Other"), "outline/p5")
        volume = part.volume
        edited = sketch.join("p5", "p1")
        assert (edited.point, edited.broken, model.problems) == (stays, [], [])
        assert soft.sizes == [(4, [f"plate/{stays}"])]
        assert part.volume == near(volume)
        assert part.face(soft.side(f"plate/{stays}")).radius == near(4)


def test_every_name_of_the_point_follows():
    model, part, sketch = outline()
    dot(part.add_sketch("Keeps"), "outline/p5")
    soft = part.chamfer(["plate/p1"], 4, name="Soft")
    dot(part.add_sketch("On it", on=soft.side("plate/p1")), "outline/p2")
    other = model.add_document("Other")
    copy = model.insert_part(part, document=other)
    [side] = {name for face in copy.faces for name in face.names if "/p1" in name}
    dot(copy.add_sketch("Dot", on=side), "origin")
    assert model.problems == []
    volume = part.volume
    edited = sketch.join("p5", "p1")
    assert (edited.point, edited.broken, model.problems) == ("p5", [], [])
    text = format.to_text(model.file)
    assert "/p1" not in text
    assert side.replace("p1", "p5") in text
    assert "soft/side(plate/p5)" in text
    assert part.volume == near(volume)


def test_a_loft_follows():
    model = ecad.new("Vase")
    foot = model.add_sketch("Foot")
    foot.path([(0, 0), (40, 0), (40, 30), (0, 30), (0, 0.5)])
    foot.coincident("p1", "p5")
    neck = model.add_sketch("Neck", on=model.add_plane("High", on="XY", offset=30))
    neck.rectangle(20, 10)
    part = model.add_part("Vase")
    vase = part.loft([foot, neck], name="Vase", matches=[("foot/p1", "neck/p1")])
    part.fillet(["vase/p1(s1-s2)"], 2, name="Soft")
    dot(part.add_sketch("Dot"), "foot/p5")
    assert model.problems == []
    volume = part.volume
    assert foot.join("p5", "p1").broken == []
    assert (model.problems, part.volume) == ([], near(volume))
    assert vase.data.matches
    assert vase.data.matches[0].places[0].item == "p5"
    assert "vase/p5(s1-s2)" in format.to_text(model.file)


def test_what_says_the_same_twice_goes():
    model, _, sketch = outline()
    corner = model.add_part("Block")
    base = corner.add_sketch("Base")
    base.rectangle(8, 8, at=(-8, -8))
    corner.extrude(base, 5, name="Block")
    model.parts["plate"].remove(dependents="remove")
    late = model.add_sketch("Late")
    late.path([(0, 1), (40, 0), (40, 30), (1, 0)])
    name = "block/l2 & block/l3 & block/top"
    late.coincident("p1", name)
    late.coincident("p4", name)
    assert sketch
    edited = late.join("p1", "p4")
    assert len(edited.lost) == 1
    assert rules(late) == [("coincident", ("p1", name))]
    assert late.places["p1"] == near((0, 0))
    assert model.problems == []


def test_constraints_go_on_with_the_point_that_stays():
    sketch = ecad.new("A").add_sketch("S")
    sketch.path([(0, 0), (40, 0), (40, 30)])
    sketch.path([(0, 1), (0, 30)])
    center = sketch.circle(4, at=(20, 40)).center
    level = sketch.vertical("p4", "p5")
    across = sketch.horizontal("p1", "p2")
    size = sketch.dimension("p4", "p2", value=40)
    same = sketch.dimension("p1", "p2", value=40)
    wide = sketch.dimension("p4", center, value=50)
    edited = sketch.join("p1", "p4")
    assert edited.lost == [same] or edited.lost == [size]
    assert {it.id: tuple(it.items) for it in sketch.data.constraints}[level] == (
        "p1",
        "p5",
    )
    assert across in sketch.constraints
    [far] = [it for it in sketch.data.dimensions if it.id == wide]
    assert "p1" in far.items
    assert math.dist(sketch.places["p1"], sketch.places[center]) == near(50)


def test_two_that_mirror_each_other_stay_on_the_line():
    sketch = ecad.new("A").add_sketch("S")
    sketch.path([(5, 0), (20, 10)])
    sketch.path([(-5, 0), (-20, 10)])
    sketch.symmetric("p1", "p3", "y-axis")
    sketch.symmetric("p2", "p4", "y-axis")
    sketch.join("p1", "p3")
    assert ("coincident", ("p1", "y-axis")) in rules(sketch)
    assert sketch.places["p1"][0] == near(0)


def test_a_formula_is_never_dropped():
    model = ecad.new("A")
    model.set_variable("wide", 40)
    sketch = model.add_sketch("S")
    sketch.path([(0, 0), (40, 0), (40, 30)])
    sketch.path([(0, 1), (0, 30)])
    sketch.dimension("p1", "p2", value=40)
    kept = sketch.dimension("p4", "p2", value="wide")
    edited = sketch.join("p1", "p4")
    assert kept not in edited.lost
    assert [it.value for it in sketch.data.dimensions] == ["wide"]


def test_says_why_not_and_changes_nothing():
    model = ecad.new("A")
    sketch = model.add_sketch("S")
    sketch.path([(0, 0), (40, 0), (40, 30)])
    arc = sketch.arc((0, 60), (0, 80), 10)
    alone = sketch.point((70, 70))
    far = sketch.dimension("p1", "p3", value=50)
    for a, b, why in (
        ("p1", "p2", "two ends of one line"),
        ("p1", "p3", f"clash with {far}|{far}|at once"),
        ("p1", "p1", "one point already"),
        ("p1", alone, "isn't the end"),
        ("p1", "p99", "no point"),
        (*ends(sketch)[arc.arc_id], "two ends of one arc"),
    ):
        text = format.to_text(model.file)
        with pytest.raises((SketchError, ecad.NotFound), match=why):
            sketch.join(a, b)
        assert format.to_text(model.file) == text


def test_two_curves_make_a_corner_and_keep_their_shape():
    sketch = ecad.new("A").add_sketch("S")
    for y, type in ((0, "smooth"), (0, "automatic")):
        at = 0 if type == "smooth" else 40
        sketch.path([(at, y), (at + 40, y), (at + 20, 30 + at)])
    sketch.set_point_type("p2", "smooth")
    sketch.set_point_type("p5", "automatic")
    sketch.join("p1", "p6")
    assert sketch.data.points[0].type in {"corner", "free"}
    assert {it.id: it.type for it in sketch.data.points}["p2"] == "smooth"

    bent = ecad.new("B").add_sketch("S")
    bent.path([(0, 0), (40, 0)])
    bent.path([(40, 0), (80, 0)])
    for line, end in (("l1", "end"), ("l2", "start")):
        bent.bend(line)
        bent.set_handle(line, end, (0, 10))
    before = [it.model_dump() for it in bent.data.shapes]
    bent.join("p2", "p3")
    types = {it.id: it.type for it in bent.data.points}
    assert types["p2"] == "free"
    before[1]["start"] = "p2"
    assert [it.model_dump() for it in bent.data.shapes] == before


def test_a_smooth_point_goes_on_with_a_construction_line_and_not_with_a_third():
    for is_guide in (True, False):
        sketch = ecad.new("A").add_sketch("S")
        sketch.path([(0, 0), (40, 0), (60, 30)])
        sketch.set_point_type("p2", "automatic")
        shape = sketch.shape("l1").model_dump()
        sketch.path([(40, 0), (40, -30)])
        sketch.set_construction("l3", construction=is_guide)
        sketch.join("p2", "p4")
        types = {it.id: it.type for it in sketch.data.points}
        assert types["p2"] == ("automatic" if is_guide else "free")
        now = sketch.shape("l1").model_dump()
        assert (now == shape) == is_guide
        assert is_guide or now["end_handle"] is not None


def test_separate_gives_each_an_end_and_the_first_keeps_what_held_it():
    model = ecad.new("A")
    part = model.add_part("Box")
    sketch = part.add_sketch("S")
    box = sketch.rectangle(40, 20)
    part.extrude(sketch, 5, name="Box")
    part.fillet("box/p1", 3, name="Soft")
    volume, places = part.volume, sketch.places
    edited = sketch.separate("p1")
    assert (edited.point, edited.shapes, edited.lost) == ("p1", [box.left_line], [])
    [new] = {*ends(sketch)["l4"]} - {"p4"}
    assert ends(sketch)["l1"][0] == "p1"
    assert ("coincident", ("p1", "origin")) in rules(sketch)
    assert sketch.places == places | {new: near(places["p1"])}
    assert (model.problems, part.volume) == ([], near(volume))
    sketch.move(new, (0, 5))
    assert sketch.places["p1"] == near((0, 0))
    assert sketch.places[new] == near((0, 5))
    sketch.join("p1", new)
    assert (model.problems, part.volume) == ([], near(volume))


def test_a_rectangle_can_be_taken_apart():
    sketch = ecad.new("A").add_sketch("S")
    sketch.rectangle(40, 20)
    for point in ("p1", "p2", "p3", "p4"):
        sketch.separate(point)
    used = [it for pair in ends(sketch).values() for it in pair]
    assert len(used) == len({*used}) == 8
    with pytest.raises(SketchError, match="Only one line"):
        sketch.separate("p1")


def test_separate_takes_a_polygon_and_a_smooth_run_apart():
    sketch = ecad.new("A").add_sketch("S")
    sketch.path([(0, 0), (30, 0), (15, 26)], closed=True)
    sketch.regular(["l1", "l2", "l3"])
    assert len(sketch.separate("p2").lost) == 1

    sketch = ecad.new("B").add_sketch("S")
    sketch.path([(0, 0), (40, 0), (60, 30)])
    sketch.set_point_type("p2", "automatic")
    sketch.separate("p2")
    curves = [it for it in sketch.data.shapes if isinstance(it, format.Curve)]
    assert [bool(it.end_handle or it.start_handle) for it in curves] == [True, True]
    assert {it.type for it in sketch.data.points} == {"corner", "free"}

    sketch = ecad.new("C").add_sketch("S")
    sketch.conic((0, 0), (30, 30), (30, 0), 0.5)
    sketch.conic("p2", (0, 60), (20, 60), 0.5)
    sketch.data.dimensions.clear()
    sketch.data.constraints.clear()
    tie = sketch.tangent("k1", "k2")
    assert sketch.separate("p2").lost == [tie]


def test_a_drawing_that_is_one_piece_is_not_taken_apart():
    sketch = ecad.new("A").add_sketch("S")
    sketch.path([(0, 0), (30, 0), (15, 26)])
    first, second = sketch.data.shapes
    first.drawing = second.drawing = "gasket"
    with pytest.raises(SketchError, match="held as one piece"):
        sketch.separate("p2")
    # Two that only touch there can go their own ways.
    second.drawing = "other"
    assert sketch.separate("p2").shapes == ["l2"]


def test_separate_never_moves_the_rest(monkeypatch: pytest.MonkeyPatch):
    from everydaycad import joining

    sketch = ecad.new("A").add_sketch("S")
    sketch.path([(0, 0), (30, 0), (15, 26)])

    def always(_before: object, _after: object) -> bool:
        return True

    monkeypatch.setattr(joining, "has_jumped", always)
    before = sketch.data.model_dump()
    with pytest.raises(SketchError, match="would move the rest"):
        sketch.separate("p2")
    assert sketch.data.model_dump() == before


def test_a_size_of_an_arc_goes_when_the_next_one_has_it_too():
    sketch = ecad.new("A").add_sketch("S")
    # Two arcs around p1, which only touch at p3 and p4.
    spots = [(0, 0), (10, 0), (0, 10), (0, 10), (-10, 0)]
    for n, at in enumerate(spots, 1):
        sketch.data.points.append(Point(id=f"p{n}", at=at))
    for id, start, end in (("a1", "p2", "p3"), ("a2", "p4", "p5")):
        arc = format.Arc(id=id, kind="arc", center="p1", start=start, end=end)
        sketch.data.shapes.append(arc)
        sketch.dimension(id, value=10)
    assert len(sketch.join("p3", "p4").lost) == 1
    assert len(sketch.data.dimensions) == 1


def test_a_joint_on_the_edge_follows():
    model, part, sketch = outline()
    dot(part.add_sketch("Keeps"), "outline/p5")
    lid = model.add_part("Lid")
    top = lid.add_sketch("Lid outline")
    top.rectangle(40, 30)
    lid.extrude(top, 5, name="Lid")
    model.add_joint("Hinge", part, lid, ("plate/p1", "lid/p1"), turns="z")
    assert model.problems == []
    edited = sketch.join("p5", "p1")
    assert (edited.point, edited.broken, model.problems) == ("p5", [], [])
    names = format.to_text(model.file)
    assert "plate/p1" not in names
    assert '"plate/p5"' in names
