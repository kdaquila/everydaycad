"""Circles and ellipses that a sketch sees at a slant, which come in as four conics."""

import math
import random
from collections.abc import Sequence

import pytest
from build123d import Edge, Plane, Vector

import everydaycad as ecad
from everydaycad import format_types as ft
from everydaycad.api import Model, Part, Sketch
from everydaycad.outside import Fixed
from everydaycad.places import all_of
from everydaycad.quarters import (
    STANDS_UP,
    TILTED,
    quarter_names,
    quarters,
    ring,
    which_quarters,
)
from everydaycad.relations import SketchError
from everydaycad.since import needed_by
from everydaycad.told import read_quarter

RIM = "peg/o1 & peg/top"


class Peg:
    """A round peg, and a sketch that leans over it."""

    def __init__(self, toward_x: float = 30, toward_y: float = 20) -> None:
        self.model: Model = ecad.new("Peg")
        self.part: Part = self.model.add_part("Peg")
        self.base: Sketch = self.part.add_sketch("Base")
        self.circle = self.base.circle(20, at=(5, 3))
        self.peg = self.part.extrude(self.base, 30, name="Peg")
        self.leaning = self.model.add_plane(
            "Leaning", toward_x=toward_x, toward_y=toward_y, offset=50
        )
        self.over: Sketch = self.part.add_sketch("Over", on=self.leaning.plane)

    def lean(self, toward_x: float, toward_y: float) -> None:
        place = self.leaning.data.place
        assert isinstance(place, ft.LeanPlace)
        place.toward_x, place.toward_y = toward_x, toward_y

    def messages(self) -> list[str]:
        return [it.message for it in self.model.problems]


@pytest.fixture
def peg() -> Peg:
    return Peg()


def tilted(plane: Plane, radius: float = 10) -> Edge:
    return Edge.make_circle(radius, plane)


def spots(points: Sequence[tuple[float, float]], rho: float) -> list[complex]:
    """Along a conic."""
    a, c, b = (complex(*it) for it in points)
    weight = rho / (1 - rho)
    found = list[complex]()
    for step in range(17):
        t = step / 16
        parts = (1 - t) ** 2, 2 * t * (1 - t) * weight, t**2
        found.append((a * parts[0] + c * parts[1] + b * parts[2]) / sum(parts))
    return found


def test_a_name_just_made_fits_one_quarter_and_all_four_are_the_ellipse():
    """On planes that lean every way, also those halfway between the axes."""
    rng = random.Random(392)
    ways = [Vector(1, 1, 1), Vector(1, -1, 0), Vector(0, 1, 1), Vector(-1, 2, 1)]
    ways += [Vector(*(rng.gauss(0, 1) for _ in range(3))) for _ in range(150)]
    seen = 0
    for way in ways:
        own = Vector(*(rng.gauss(0, 1) for _ in range(3)))
        sketch = Plane((1, 2, 3), z_dir=way)
        edge = tilted(Plane((4, -5, 6), z_dir=own), radius=12.5)
        if all_of(sketch, edge) != TILTED:
            continue
        seen += 1
        found = quarters(sketch, edge)
        names = quarter_names(sketch, edge, "x")
        assert len({*names}) == 4
        for number, name in enumerate(names):
            assert (told := read_quarter(name))
            assert which_quarters(found, [told.toward]) == [number]
        shape = ring(sketch, edge)
        assert shape
        for each in found:
            assert each.seen.rho is not None
            for spot in spots(each.seen.points, each.seen.rho):
                there = (spot - shape.center) / (shape.long / abs(shape.long))
                off = (there.real / abs(shape.long)) ** 2
                off += (there.imag / abs(shape.short)) ** 2
                assert off == pytest.approx(1, abs=1e-9)
    assert seen > 140


def test_all_four_follow_the_part(peg: Peg):
    names = peg.over.quarters(RIM)
    assert names[0].startswith(f"{RIM}[quarter ")
    ids = peg.over.project(names)
    assert [it[0] for it in ids] == ["k"] * 4
    assert peg.over.freedoms == []
    lid = peg.model.add_part("Lid")
    lid.extrude(peg.over, 4, name="Lid")
    lean = math.hypot(math.tan(math.radians(30)), math.tan(math.radians(20)))
    ratio = 1 / math.hypot(1, lean)
    assert lid.volume == pytest.approx(math.pi * 100 * ratio * 4, rel=1e-6)
    [size] = [it for it in peg.base.data.dimensions if it.kind == "diameter"]
    size.value = 26
    peg.lean(35, 15)
    lean = math.hypot(math.tan(math.radians(35)), math.tan(math.radians(15)))
    ratio = 1 / math.hypot(1, lean)
    assert lid.volume == pytest.approx(math.pi * 169 * ratio * 4, rel=1e-6)
    assert peg.messages() == []


def test_a_circle_of_an_earlier_sketch(peg: Peg):
    name = peg.base.line_name(peg.circle.circle_id)
    names = peg.over.quarters(name)
    assert names[0].startswith("base/o1[quarter ")
    assert len(peg.over.project(names)) == 4
    assert peg.messages() == []


def test_an_ellipse(peg: Peg):
    """Where a peg is cut at a slant."""
    cutter = peg.part.add_sketch("Cutter", on="XZ")
    cutter.path([(-20, 12), (30, 24), (30, 60), (-20, 60)], closed=True)
    peg.part.cut(cutter, 100, back=100, name="Slant")
    [rim] = [it for it in peg.part.edges if "slant" in it.name and "peg/o1" in it.name]
    side = peg.part.add_sketch("Side", on="XY")
    # Straight from above it is the circle that it was cut from.
    [id] = side.project([rim.name])
    [round] = [it for it in side.data.shapes if it.id == id]
    assert isinstance(round, ft.Circle)
    with pytest.raises(SketchError, match="isn't a tilted circle"):
        side.quarters(rim.name)
    later = peg.part.add_sketch("Later", on=peg.leaning.plane)
    assert len(later.project(later.quarters(rim.name))) == 4
    assert peg.messages() == []


@pytest.mark.parametrize(
    ("lean", "said"),
    [
        ((0, 0), "looks like a circle from this sketch now"),
        ((-20, 30), "has turned so much"),
    ],
)
def test_what_is_not_clear_is_flagged(peg: Peg, lean: tuple[float, float], said: str):
    """Never about quarters, which nobody picked."""
    peg.over.project(peg.over.quarters(RIM))
    peg.lean(*lean)
    messages = peg.messages()
    assert messages
    for message in messages:
        assert said in message
        assert message.startswith("The tilted circle that this was projected from ")
        assert "quarter" not in message


def test_what_lies_flat_or_stands_straight_up_is_not_tilted():
    edge = tilted(Plane.XY)
    assert all_of(Plane.XY, edge) != TILTED
    assert all_of(Plane.XZ, edge) != TILTED  # That is a line.
    leaning = Plane((0, 0, 0), z_dir=(0, 1, 1e-7))
    seen = all_of(leaning, Edge.make_ellipse(9, 5, Plane.XY))
    assert isinstance(seen, Fixed)
    [a, b] = seen.points
    assert math.dist(a, b) == pytest.approx(18)
    hardly = Plane((0, 0, 0), z_dir=(0, 1, 5e-6))
    assert all_of(hardly, Edge.make_ellipse(9, 5, Plane.XY)) == STANDS_UP


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ((25, 0), (72, 0)),
        ((72, 0), (20, 0)),
        ((15, 8), (15, 3)),
        ((21, -10), (21, -13)),
    ],
)
def test_all_four_together_say_which_is_which(
    before: tuple[float, float], after: tuple[float, float]
):
    """Each by itself is about halfway between two of them there."""
    peg = Peg(*before)
    peg.over.project(peg.over.quarters(RIM))
    peg.lean(*after)
    assert peg.messages() == []
    assert peg.over.freedoms == []


def test_a_whole_face_once_a_circle_has_another_shape(peg: Peg):
    """What is lost doesn't count as being there."""
    peg.over.project(peg.over.quarters(RIM))
    peg.lean(0, 0)
    assert len(peg.over.project_face(peg.peg.top)) == 1
    flat = Peg(0, 0)
    flat.over.project(RIM)
    flat.lean(30, 20)
    assert len(flat.over.project_face(flat.peg.top)) == 4


def test_a_second_name_for_the_same_quarter_is_flagged(peg: Peg):
    names = peg.over.quarters(RIM)
    [first, *_] = peg.over.project(names)
    told = read_quarter(names[0])
    assert told
    others = [
        f"{RIM}[quarter {words}]"
        for words in ("x", "-x", "y", "-y", "x and y", "-x and y", "x and -y",
                      "-x and -y", "x and z", "-x and -z", "x and -z", "-x and z",
                      "y and z", "-y and -z", "y and -z", "-y and z")
        if f"{RIM}[quarter {words}]" not in names
    ]  # fmt: skip
    twice = list[str]()
    for other in others:
        try:
            peg.over.project(other)
        except SketchError as error:
            twice.append(str(error))
    # Those that fit one of the four say that it is there, and no other comes in.
    assert any("in this sketch already" in it for it in twice)
    assert len(twice) == len(others)
    swapped = names[0].replace(RIM, "peg/top & peg/o1")
    with pytest.raises(SketchError, match="in this sketch already"):
        peg.over.project(swapped)
    # In a file by hand, two names can still say the same one.
    same = next(o for o, e in zip(others, twice, strict=True) if "already" in e)
    rules = [it for it in peg.over.data.constraints if it.kind == "projected"]
    spare = next(it for it in rules if it.items[0] != first)
    spare.items = (spare.items[0], same)
    assert peg.messages()


def test_only_project_takes_them(peg: Peg):
    [name, *_] = peg.over.quarters(RIM)
    with pytest.raises(SketchError, match=r"can only be\s+projected"):
        peg.over.dimension(name, "origin", value=3)
    with pytest.raises(SketchError, match=r"sketch\.quarters\(edge\)"):
        peg.over.project(RIM)
    assert peg.messages() == []


def test_a_whole_face_with_a_tilted_circle(peg: Peg):
    [first, *_] = peg.over.quarters(RIM)
    peg.over.project(first)
    # The one that is there already doesn't come in again.
    assert len(peg.over.project_face(peg.peg.top)) == 3
    with pytest.raises(SketchError, match="in this sketch already"):
        peg.over.project_face(peg.peg.top)


def test_a_file_with_one_says_what_it_needs(peg: Peg):
    fact = "names: a quarter of a tilted circle"
    since = {fact: "0.3"}
    assert needed_by(peg.model.file, since) is None
    peg.over.project(peg.over.quarters(RIM))
    assert needed_by(peg.model.file, since) == "0.3"


def test_how_far_off_the_four_are():
    """From the real circle, in the numbers that a file has."""
    for lean in (1, 20, 45, 70, 85):
        plane = Plane((0, 0, 0), z_dir=(math.sin(math.radians(lean)), 0.2, 1))
        edge = tilted(Plane.XY, radius=100)
        shape = ring(plane, edge)
        assert shape
        turn = shape.long / abs(shape.long)
        for each in quarters(plane, edge):
            rho = round(each.seen.rho or 0, 9)
            for spot in spots(each.seen.points, rho):
                at = (spot - shape.center) / turn
                there = complex(at.real / abs(shape.long), at.imag / abs(shape.short))
                assert abs(abs(there) - 1) * 100 < 1e-7
