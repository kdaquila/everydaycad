"""A name that someone copies in the app works in Python as it is."""

from collections.abc import Iterable
from pathlib import Path

import pytest
from test_arrays import with_peg

import everydaycad as ecad
from everydaycad.api import Model, Part

LONG = "plate/top & housing/o1[near plate/top[near plate/l4]]"


def reopened(model: Model, folder: Path) -> Model:
    """As a script has it that someone pastes a name into."""
    path = folder / "copied.ecad.json"
    model.save(path)
    return ecad.open(path)


def check(parts: Iterable[Part]) -> set[str]:
    """Looks up each name that the app copies, and gives them back."""
    copied: set[str] = set()
    for part in parts:
        for things, find in (
            (part.faces, part.face),
            (part.edges, part.edge),
            (part.corners, part.corner),
        ):
            for thing in things:
                if thing.lasting:
                    assert find(thing.name) == thing
                    copied.add(thing.name)
                else:
                    with pytest.raises(ecad.NotFound):
                        find(thing.name)
    return copied


def test_copies_in_arrays_mirrors_and_other_parts(tmp_path: Path):
    model, part, peg = with_peg()
    row = part.array_line(peg, "X", 20, count=2, name="Row")
    part.array_line(row, "Y", 20, count=2, name="Grid")
    part.mirror("YZ", peg, name="Flip")
    model.insert_part(part, name='Bob\'s "big" plate \\ 50% & more/less [near]')
    model = reopened(model, tmp_path)
    assert not model.problems

    copied = check(model.parts.values())
    first, second = model.parts
    assert {
        "peg/top",
        "row/2(peg/top)",
        "grid/2(row/2(peg/top))",
        "flip/2(peg/top)",
    } <= copied
    # The id of a part finds it, whatever signs are in its name.
    assert second.replace("-", "").isalnum()
    assert model.parts[second].name.startswith("Bob's")
    assert model.parts[second].called("grid/2(row/2(peg/top))") in copied

    # They can be built on too.
    on_copy = model.parts[first].add_sketch("On a copy", on="grid/2(row/2(peg/top))")
    on_copy.circle(2)
    model.parts[first].fillet("base/top & row/2(peg/o1)", 0.5)
    assert not model.problems


def test_long_names_and_what_is_only_counted(tmp_path: Path):
    model = ecad.new("Test")
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline")
    outline.rectangle(60, 40)
    part.extrude(outline, 8, name="Plate")
    round_one = part.add_sketch("Round", on="plate/top")
    round_one.circle(50, at=(30, 20))
    part.extrude(round_one, 10, name="Housing")
    # A hole across a disc has two rims, and nothing tells those apart.
    disc = model.add_part("Disc")
    rim = disc.add_sketch("Rim")
    rim.circle(40)
    disc.extrude(rim, 10, name="Disc")
    slot = disc.add_sketch("Slot outline", on="disc/top")
    slot.rectangle(60, 6, at=(-30, -3))
    disc.cut(slot, 4, name="Slot")
    hole = disc.add_sketch("Hole outline", on="XZ")
    hole.circle(2, at=(0, 3))
    disc.cut(hole, 30, back=30, name="Hole")
    model = reopened(model, tmp_path)

    copied = check(model.parts.values())
    assert LONG in copied
    every = {edge.name for edge in model.parts["disc"].edges}
    assert any(name.endswith("(1 of 2)") for name in every - copied)
    assert any("[from slot/" in name for name in copied)
