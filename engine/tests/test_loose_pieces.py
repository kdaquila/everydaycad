"""An add is flagged when a piece of it is loose, whatever else it joins."""

import random
from collections.abc import Iterable
from itertools import product

import pytest
from dormant import dormant, only_awake

import everydaycad as ecad
from everydaycad.api import Part
from everydaycad.format_types import Area
from everydaycad.rebuild import rebuild

LOOSE = "Some of this doesn't touch the part. Move it, or make it a part."
NOTHING = "This adds nothing. It is all inside the part."

type Box = tuple[float, float, float, float]
"""Width, height, and where the lower left corner is."""

FILLS_GAP = (20, 10, 20, 0)


def bar_in_two() -> tuple[ecad.Model, Part]:
    """60 x 10 x 10, without its middle 20."""
    model = ecad.new("Test")
    part = model.add_part("Bar")
    bar = part.add_sketch("Bar outline")
    bar.rectangle(60, 10)
    part.extrude(bar, 10, name="Bar")
    gap = part.add_sketch("Gap outline")
    gap.rectangle(*FILLS_GAP[:2], at=FILLS_GAP[2:])
    part.cut(gap, 10, name="Gap")
    return model, part


def add(
    part: Part,
    boxes: Iterable[Box],
    distance: float = 10,
    back: float | None = None,
    keep_lines: bool = False,
) -> None:
    sketch = part.add_sketch("More outline")
    for width, height, *at in boxes:
        sketch.rectangle(width, height, at=(at[0], at[1]))
    part.extrude(sketch, distance, back=back, keep_lines=keep_lines, name="More")


def messages(model: ecad.Model) -> list[str]:
    return [problem.message for problem in rebuild(model.file).problems]


@pytest.mark.parametrize("keep_lines", [False, dormant(True)])
@pytest.mark.parametrize("back", [None, 5])
@pytest.mark.parametrize(
    "loose",
    [
        [(10, 10, 100, 0)],
        # So there are more pieces than before.
        dormant([(10, 10, 100, 0), (10, 10, 120, 0)]),
        dormant([(10, 10, 60, 10)]),  # along an edge
        [(10, 10, 100, 0), (5, 5, 0, 10)],  # one of the two touches
    ],
)
def test_filling_a_gap_does_not_hide_a_loose_block(
    loose: list[Box], back: float | None, keep_lines: bool
):
    model, part = bar_in_two()
    add(part, [FILLS_GAP, *loose], back=back, keep_lines=keep_lines)
    assert messages(model) == [LOOSE]
    volumes = [solid.volume for solid in rebuild(model.file).parts["bar"].raw.solids()]
    assert volumes == pytest.approx([2000, 2000])  # The step is left out.


def test_touching_at_a_corner_is_loose():
    model, part = bar_in_two()
    sketch = part.add_sketch("More outline", on="bar/top[near bar/l2]")
    sketch.rectangle(5, 5, at=(60, 10))
    part.extrude(sketch, 5, name="Bar add")
    assert messages(model) == [LOOSE]


@pytest.mark.parametrize("keep_lines", [dormant(False), True])
@pytest.mark.parametrize(
    ("boxes", "pieces"),
    [
        ([FILLS_GAP], 1),
        ([(5, 10, 20, 0)], 2),  # on one piece only
        ([(5, 10, 20, 0), (5, 10, 60, 0)], 2),
        ([(30, 30, 35, -10)], 2),  # all round one piece, which has no face left
        ([(20, 10, 40, 0), (5, 10, 20, 0)], 2),  # one box is exactly one piece
        ([(80, 30, -10, -10)], 1),  # all round both
    ],
)
def test_adds_without_a_loose_block_are_fine(
    boxes: list[Box], pieces: int, keep_lines: bool
):
    model, part = bar_in_two()
    add(part, boxes, distance=12, back=2, keep_lines=keep_lines)
    assert messages(model) == []
    assert len(rebuild(model.file).parts["bar"].raw.solids()) == pieces


def test_a_tiny_piece_in_a_huge_block():
    model = ecad.new("Test")
    part = model.add_part("Bar")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(0.2, 0.2, at=(1, 1))
    sketch.rectangle(10, 10, at=(-20, 0))
    part.extrude(sketch, 0.2)
    add(part, [(2000, 2000, 0, 0)], distance=1000, back=1)
    assert messages(model) == []


def test_a_tiny_loose_block_beside_a_huge_part():
    model = ecad.new("Test")
    part = model.add_part("Bar")
    add(part, [(1000, 1000, 0, 0)], distance=1000)
    add(part, [(1, 1, 2000, 0)], distance=0.5)
    assert messages(model) == [LOOSE]


def test_a_first_extrude_can_make_several_pieces():
    model = ecad.new("Test")
    part = model.add_part("Bar")
    add(part, [(10, 10, 0, 0), (10, 10, 20, 0)])
    assert messages(model) == []


@pytest.mark.parametrize(
    ("x", "expected"),
    [
        (0, []),  # The inner block is on the post, and the ring touches only that.
        (100, [LOOSE]),  # They touch each other, but not the post.
    ],
)
def test_new_blocks_that_touch_each_other(x: float, expected: list[str]):
    model = ecad.new("Test")
    part = model.add_part("Post")
    post = part.add_sketch("Post outline")
    post.rectangle(4, 4)
    part.extrude(post, 10, name="Post")
    more = part.add_sketch("More outline", on="post/top")
    more.rectangle(10, 10, at=(x - 3, -3))
    more.rectangle(20, 20, at=(x - 8, -8))
    lines = [shape.id for shape in more.data.shapes]
    step = part.extrude(more, 10, name="Post add")
    step.data.areas = [Area(around=lines[:4]), Area(around=lines[4:])]
    assert messages(model) == expected


# Random blocks on a grid of cubes, where what is loose can be worked out by counting.

type Cube = tuple[int, int, int]
type Block = tuple[int, int, int, int]


def random_blocks(dice: random.Random, count: int) -> list[Block]:
    """Rectangles that don't touch each other: left, bottom, right, top."""
    found: list[Block] = []
    largest = dice.choice([1, 2, 4, 7])
    for _ in range(40):
        x, y = dice.randint(-4, 3), dice.randint(-4, 3)
        block = (x, y, x + dice.randint(1, largest), y + dice.randint(1, largest))
        if len(found) < count and all(
            block[0] > other[2]
            or other[0] > block[2]
            or block[1] > other[3]
            or other[1] > block[3]
            for other in found
        ):
            found.append(block)
    return found


def cubes(blocks: list[Block], plane: str, low: int, high: int) -> set[Cube]:
    """What pushing them from `low` to `high`, along the way the plane faces, fills."""
    found: set[Cube] = set()
    for left, bottom, right, top in blocks:
        for a, b, c in product(
            range(left, right), range(bottom, top), range(low, high)
        ):
            found.add({"XY": (a, b, c), "XZ": (a, -c - 1, b), "YZ": (c, a, b)}[plane])
    return found


def has_loose(old: set[Cube], new: set[Cube]) -> bool:
    """Whether some of the new cubes can't be reached from the old ones, by going from
    face to face."""
    left = new - old
    waiting = list(old)
    while waiting:
        x, y, z = waiting.pop()
        for step in (-1, 1):
            for cube in ((x + step, y, z), (x, y + step, z), (x, y, z + step)):
                if cube in left:
                    left.remove(cube)
                    waiting.append(cube)
    return bool(left)


def trial(dice: random.Random) -> tuple[str, list[str]] | None:
    """What should be said about a random add, and what is. None if there is no part to
    add to, or the cut before it does nothing."""
    part = (model := ecad.new("Test")).add_part("Bar")

    def push(cut: bool, count: int) -> set[Cube]:
        plane = dice.choice(["XY", "XZ", "YZ"])
        sketch = part.add_sketch("Outline", on=plane)
        blocks = random_blocks(dice, count)
        for left, bottom, right, top in blocks:
            sketch.rectangle(right - left, top - bottom, at=(left, bottom))
        far, back = dice.randint(1, 4), dice.randint(0, 3)
        reverse = dice.random() < 0.5
        low, high = (-far, back) if reverse else (-back, far)
        if cut:
            part.cut(sketch, far, back=back or None, reverse=reverse)
        else:
            keep = bool(old) and dice.random() < 0.5
            part.extrude(
                sketch, far, back=back or None, reverse=reverse, keep_lines=keep
            )
        return cubes(blocks, plane, low, high)

    old: set[Cube] = set()
    old = push(False, dice.randint(1, 4))
    if dice.random() < 0.7:
        cut = push(True, dice.randint(1, 2))
        if not cut & old or not old - cut:
            return None
        old -= cut
    if messages(model):  # Open CASCADE broke the part that the add would go on.
        return None
    new = push(False, dice.randint(1, 4))
    expected = NOTHING if new <= old else LOOSE if has_loose(old, new) else ""
    return expected, messages(model)


@pytest.mark.parametrize("loose", [False, True])
@pytest.mark.parametrize("seed", only_awake(range(2), range(20)))
def test_random_blocks(seed: int, loose: bool):
    dice = random.Random(seed)
    while (found := trial(dice)) is None or (found[0] == LOOSE) != loose:
        pass
    expected, said = found
    assert said == ([expected] if expected else [])
