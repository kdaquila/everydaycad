"""Edges that touch all the same things are told apart by where they start and end, and
which way they go: the two ends of a blade, and the long edges of a bar in a plate."""

import random
from collections import Counter
from math import cos, radians, sin

import pytest
from build123d import Axis, Edge, Face, Plane, Vector, Vertex, Wire

import everydaycad as ecad
from everydaycad import since
from everydaycad.api import Model, Part
from everydaycad.format import parse, to_text
from everydaycad.measure import Edge as Measured
from everydaycad.naming import NamedSolid, combine, extrude
from everydaycad.shapes import Found, NameLost, find, find_shapes

RIM = "bar/o1 & bar/top"
LONG = "plate/top & bar/o1"


def blade(wide: float = 6, turned: bool = False) -> tuple[Model, Part]:
    """A round bar with both sides cut flat, down to a round foot."""
    model = ecad.new("Test")
    part = model.add_part("Blade")
    outline = part.add_sketch("Outline")
    outline.circle(16)
    part.extrude(outline, 30, name="Bar")
    sides = part.add_sketch("Sides", on="bar/top")
    for low in (wide / 2, -wide / 2 - 20):
        low = -low - 20 if turned else low
        sides.rectangle(40, 20, at=(-20, low))
    part.cut(sides, 20, name="Cut")
    return model, part


def lying(on: str = "plane") -> tuple[Model, Part]:
    """A round bar that lies in a plate and ends within it."""
    model = ecad.new("Test")
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline")
    outline.rectangle(60, 40)
    part.extrude(outline, 6, name="Plate")
    circle = part.add_sketch("Circle", on=part.add_plane("Plane", "YZ", offset=10))
    circle.circle(10, at=(20, 7))
    part.extrude(circle, 40, name="Bar")
    return model, part


def alike(part: Part, base: str) -> list[Measured]:
    return [it for it in part.edges if it.name.partition("[")[0] == base]


def test_both_ends_of_a_blade_have_a_name_and_can_be_rounded():
    model, part = blade()
    ends = alike(part, RIM)
    assert len({it.name for it in ends}) == 2 and all(it.lasting for it in ends)
    assert all("[from cut/l" in it.name for it in ends)
    volume = part.volume
    sizes: list[float] = []
    for names in ([ends[0].name], [ends[1].name], [it.name for it in ends]):
        fillet = part.fillet(names, 0.5, name="Soft")
        assert model.problems == []
        sizes.append(volume - part.volume)
        fillet.remove()
    assert sizes[0] == pytest.approx(sizes[1], rel=1e-6)
    assert sizes[2] == pytest.approx(2 * sizes[0], rel=1e-6)


def test_the_long_edges_of_a_bar_in_a_plate_can_be_rounded():
    model, part = lying()
    edges = alike(part, LONG)
    assert {it.name for it in edges} == {
        f"{LONG}[from bar/bottom, to bar/top, along x]",
        f"{LONG}[from bar/top, to bar/bottom, along -x]",
    }
    part.fillet(edges, 0.5)
    assert model.problems == []


def test_a_name_finds_the_same_end_after_other_sizes():
    old, new = (alike(blade(wide)[1], RIM) for wide in (6, 11))
    part = blade(11)[1]
    for edge in old:
        side = edge.exact.position_at(0.5).X > 0
        assert (part.edge(edge.name).exact.position_at(0.5).X > 0) == side
    assert {it.name for it in old} == {it.name for it in new}


def test_a_sketch_that_was_turned_over_is_refused_in_plain_words():
    model, part = blade()
    name = alike(part, RIM)[0].name
    part.fillet(name, 0.5, name="Soft")
    text = to_text(model.file)
    # The two cuts have changed places, so each end goes the other way round.
    other = to_text(blade(turned=True)[0].file)
    changed = parse(text)[0]
    steps = changed.documents[0].steps
    at = next(i for i, it in enumerate(steps) if it.id == "sides")
    steps[at] = next(
        it for it in parse(other)[0].documents[0].steps if it.id == "sides"
    )
    [problem] = ecad.Model(changed).problems
    assert "Pick the edge again" in problem.message
    assert "starts and ends" in problem.message


def test_only_such_a_name_needs_the_next_release_and_it_saves_as_it_is():
    rule = "names: an edge by where it starts and ends"
    # So that nothing else in the file needs a release.
    only = {rule: "0.2"}
    model, part = blade()
    part.fillet("bar/o1 & bar/bottom", 0.5, name="Foot")
    assert since.needed_by(model.file, only) is None
    part.fillet(alike(part, RIM)[0], 0.5, name="Soft")
    assert since.needed_by(model.file, only) == since.SINCE[rule] == "0.2"

    text = to_text(model.file)
    assert '"needs": "0.2"' in text
    again = ecad.Model(parse(text)[0])
    assert to_text(again.file) == text and again.problems == []
    assert again.parts[part.id].volume == part.volume


def test_what_had_a_name_keeps_it():
    # A housing at the end of a plate, and one that cuts its top in two.
    for size, more in ((10, ""), (30, "[near plate/top[near plate/l")):
        model = ecad.new("Test")
        part = model.add_part("Part")
        outline = part.add_sketch("Outline")
        outline.rectangle(60, 20)
        part.extrude(outline, 4, name="Plate")
        circle = part.add_sketch("Circle", on="plate/top")
        circle.circle(size, at=(30, 10))
        part.extrude(circle, 10, back=14 if more else None, name="Bar")
        for edge in alike(part, LONG):
            assert edge.lasting and edge.name.startswith(LONG + more)
            assert "[from" not in edge.name


def test_pieces_of_a_straight_edge_are_not_told_apart_by_that():
    """They go the same way, so nothing would notice if their ends changed places."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    outline = part.add_sketch("Outline")
    outline.rectangle(60, 20)
    part.extrude(outline, 6, name="Plate")
    # Three slots across it, by the same two lines each.
    slot = part.add_sketch("Slot", on="plate/top")
    slot.rectangle(5, 40, at=(10, -10))
    cut = part.cut(slot, 3, name="Slot")
    part.array_line(cut, "X", 15, count=3, name="Row")
    assert not any("[from" in it.name for it in part.edges)
    assert all(it.run is None for it in find_shapes(part_solid(model)).edges)


def part_solid(model: Model) -> NamedSolid:
    [solid] = model.rebuild().parts.values()
    return solid


def test_a_copy_of_a_part_has_the_same_names_wherever_it_is():
    model, part = blade()
    names = [it.name for it in alike(part, RIM)]
    originals = [part.edge(it).exact.position_at(0.5) for it in names]
    plain = model.insert_part(part, name="Copy")
    image = part.mirrored_copy("YZ", name="Image")
    flat = part.mirrored_copy("XZ", name="Flat")
    for copy, way in ((plain, (1, 1)), (image, (-1, 1)), (flat, (1, -1))):
        found = copy
        for name, was in zip(names, originals, strict=True):
            its = found.edge(found.called(name))
            assert its.lasting and its.name == found.called(name)
            at = its.exact.position_at(0.5)
            assert (at.X > 0) == (was.X * way[0] > 0), (found.name, name)
        found.fillet(found.called(names[0]), 0.5)
    assert model.problems == []


@pytest.mark.parametrize("kind", ["turned", "line", "mirror", "mirror across"])
def test_a_fillet_goes_on_the_same_edge_of_every_copy(kind: str):
    """A small bar that lies in a plate, repeated, and then one long edge is rounded."""
    model = ecad.new("Test")
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline")
    outline.rectangle(100, 100, at=(-50, -50))
    part.extrude(outline, 6, name="Plate")
    circle = part.add_sketch("Circle", on=part.add_plane("Plane", "YZ", offset=15))
    circle.circle(10, at=(20, 7))
    bar = part.extrude(circle, 20, name="Bar")
    name = f"{LONG}[from bar/bottom, to bar/top, along x]"
    was = part.edge(name).exact.position_at(0.5)
    if kind == "turned":
        part.array_circle(bar, "Z", count=4, name="Row")
        spots = [Vector(was).rotate(Axis.Z, 90 * n) for n in range(4)]
    elif kind == "line":
        part.array_line(bar, "Y", 20, count=2, name="Row")
        spots = [was, was + Vector(0, 20, 0)]
    else:
        part.mirror("YZ" if kind == "mirror" else "XZ", bar, name="Row")
        flip = (-1, 1) if kind == "mirror" else (1, -1)
        spots = [was, Vector(was.X * flip[0], was.Y * flip[1], was.Z)]
    part.fillet(name, 0.5, name="Soft")
    assert model.problems == []
    made = [it for it in part.faces if it.name.startswith("soft/")]
    assert len(made) == len(spots)
    for spot in spots:  # Each new face is where that edge was, and not across the bar.
        assert min(it.exact.distance_to(Vertex(*spot)) for it in made) < 0.5


def test_a_fillet_goes_along_with_copies_of_copies():
    """The fillet comes before the array, whose copies are then mirrored."""
    model = ecad.new("Test")
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline")
    outline.rectangle(100, 100, at=(-50, -50))
    part.extrude(outline, 6, name="Plate")
    circle = part.add_sketch("Circle", on=part.add_plane("Plane", "YZ", offset=22))
    circle.circle(8, at=(8, 7))
    bar = part.extrude(circle, 20, name="Bar")
    name = f"{LONG}[from bar/bottom, to bar/top, along x]"
    was = part.edge(name).exact.position_at(0.5)
    part.fillet(name, 0.5, name="Soft")
    row = part.array_circle(bar, "Z", count=2, angle=90, name="Row")
    part.mirror("YZ", row, name="Flip")
    assert model.problems == []
    spots = [was, was.rotate(Axis.Z, 90)]
    spots += [Vector(-it.X, it.Y, it.Z) for it in spots]
    assert len(spots) == 4
    made = [it for it in part.faces if "soft/" in it.name]
    for face in made:
        middle = face.exact.center()
        assert min((middle - it).length for it in spots) < 1, (face.name, middle)
    assert len(made) == 4


def test_a_copy_without_that_edge_never_takes_the_next_one():
    """A post with six flat sides has six such edges, and some go nearly the same way."""
    model = ecad.new("Test")
    part = model.add_part("Part")
    outline = part.add_sketch("Outline")
    outline.rectangle(100, 40, at=(-20, -20))
    part.extrude(outline, 5, name="Plate")
    circle = part.add_sketch("Circle", on="plate/top")
    circle.circle(20)
    post = part.extrude(circle, 20, name="Post")
    sides = part.add_sketch("Sides", on="post/top")
    sides.circle(32)
    turns = [radians(15 + 60 * n) for n in range(6)]
    sides.path([(10.8 * cos(it), 10.8 * sin(it)) for it in turns], closed=True)
    cut = part.cut(sides, 10, name="Cut")
    part.array_line([post, cut], "X", 50, count=2, name="Row")
    base = "post/o1 & post/top"
    [edge] = [it for it in alike(part, base) if it.exact.position_at(0.5).X > 9]
    name = f"{base}[from cut/l1, to cut/l6, along -y]"
    assert part.edge(name).name == edge.name
    fillet = part.fillet(name, 0.3, name="Soft")
    assert sum("soft/" in it.name for it in part.faces) == 2

    fillet.remove()
    notch = part.add_sketch("Notch outline", on="post/top")
    notch.rectangle(6, 6, at=(50 + 6.7, -0.4))
    part.cut(notch, 3, name="Notch")
    part.fillet(name, 0.3, name="Soft")
    assert model.problems == []
    [made] = [it for it in part.faces if "soft/" in it.name]
    assert made.exact.center().X < 11


# Random ones


def flat(step: str, corners: list[Vector], way: Vector, first: int = 1) -> NamedSolid:
    ends = [*zip(corners, corners[1:] + corners[:1], strict=True)]
    face = Face(Wire([Edge.make_line(a, b) for a, b in ends]))
    middles = {f"l{at}": (a + b) / 2 for at, (a, b) in enumerate(ends, first)}
    lines = [
        (id, edge)
        for id, middle in middles.items()
        for edge in face.edges()
        if (edge.position_at(0.5) - middle).length < 1e-6
    ]
    return extrude(step, face, lines, {}, way, reverse=False)


def rod(at: Vector, way: Vector, radius: float) -> NamedSolid:
    circle = Edge.make_circle(radius, Plane(at, z_dir=way))
    [edge] = (face := Face(Wire([circle]))).edges()
    return extrude("bar", face, [("o1", edge)], {}, way, reverse=False)


def random_blade(dice: random.Random, flip: str) -> NamedSolid:
    radius, angle = dice.uniform(5, 9), radians(dice.uniform(-40, 40))
    wide, off = dice.uniform(2, radius), dice.uniform(-1, 1)
    far = 3 * radius

    def at(x: float, y: float) -> Vector:
        x, y = -x if "x" in flip else x, -y if "y" in flip else y
        return Vector(
            x * cos(angle) - y * sin(angle), x * sin(angle) + y * cos(angle), 5
        )

    high, low = off + wide / 2, off - wide / 2
    up = Vector(0, 0, 30)
    sides = [
        flat("cut", [at(-far, high), at(far, high), at(far, far), at(-far, far)], up),
        flat(
            "cut", [at(-far, low), at(-far, -far), at(far, -far), at(far, low)], up, 5
        ),
    ]
    made = combine("cut", rod(Vector(0, 0, 0), Vector(0, 0, 20), radius), sides)
    assert made
    return made


def random_bar(dice: random.Random, flip: str) -> NamedSolid:
    corners = [Vector(x, y, 0) for x, y in ((0, 0), (60, 0), (60, 40), (0, 40))]
    plate = flat("plate", corners, Vector(0, 0, 6))
    angle, long = radians(dice.uniform(-13, 13)), dice.uniform(15, 35)
    start = Vector(dice.uniform(5, 20), dice.uniform(14, 26), 6 + dice.uniform(-2, 2))
    way = Vector(long * cos(angle), long * sin(angle), 0)
    if flip:
        start, way = start + way, -way
    made = combine("add", plate, [rod(start, way, dice.uniform(5, 7))])
    assert made
    return made


def sides_of(edges: list[Found[Edge]], base: str, is_blade: bool) -> dict[str, bool]:
    """Which of the two edges each name is for."""
    two = [it for it in edges if it.name.startswith(f"{base}[") and it.lasting]
    assert len(two) == 2, [it.name for it in edges]
    places = {it.name: it.shape.position_at(0.5) for it in two}
    if is_blade:
        return {name: at.X > 0 for name, at in places.items()}
    middle = sum(at.Y for at in places.values()) / 2
    return {name: middle < at.Y for name, at in places.items()}


def session(seed: int, tally: Counter[str]) -> None:
    dice = random.Random(seed)
    for make, base in ((random_blade, RIM), (random_bar, LONG)):
        is_blade = make is random_blade
        old = sides_of(find_shapes(make(dice, "")).edges, base, is_blade)
        for flip in ("", "y", "xy"):
            edges = find_shapes(make(dice, flip)).edges
            new = sides_of(edges, base, is_blade)
            for name, side in old.items():
                what = f"{make.__name__}, {flip or 'sizes'}"
                try:
                    found = edges[find("edge", name, edges)]
                except NameLost:
                    tally[f"{what}: refused"] += 1
                    continue
                assert new[found.name] == side, (seed, name, flip)
                tally[f"{what}: found"] += 1


def test_no_name_is_ever_on_the_other_side():
    """`python tests/test_edge_ends.py 0 300` is a longer run by hand."""
    tally = Counter[str]()
    for seed in range(10):
        session(seed, tally)
    assert tally["random_blade, sizes: found"] + tally["random_bar, sizes: found"] > 30


if __name__ == "__main__":
    import sys

    total = Counter[str]()
    for number in range(int(sys.argv[1]), int(sys.argv[2])):
        session(number, total)
    for what, times in sorted(total.items()):
        print(what, times)
