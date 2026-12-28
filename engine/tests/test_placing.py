"""Where parts are once they have been moved, in plain numbers."""

import math
import random

import pytest

from everydaycad.format_types import PartPlace, Turn
from everydaycad.placing import AXES, DRAWN, Placing, moving, turning

FAR = (900.0, -700.0, 500.0)


def near(a: tuple[float, ...], b: tuple[float, ...], within: float = 1e-9) -> bool:
    return max(abs(x - y) for x, y in zip(a, b, strict=True)) <= within


def test_a_turn_goes_counterclockwise_and_comes_before_the_move() -> None:
    placing = turning(90, AXES["Z"]).then(moving((10, 0, 5)))
    assert placing.point((3, 0, 0)) == (10, 3, 5)
    assert placing.way((1, 0, 0)) == (0, 1, 0)


def test_a_turn_about_a_point_leaves_it_there() -> None:
    placing = turning(37, (1, 2, 3), about=(4, 5, 6))
    assert near(placing.point((4, 5, 6)), (4, 5, 6))
    assert near(placing.point((5, 7, 9)), (5, 7, 9))


def test_undone_puts_everything_back() -> None:
    placing = turning(37, (1, 2, 3)).then(moving(FAR))
    assert near(placing.undone.point(placing.point((7, 8, 9))), (7, 8, 9))
    assert placing.then(placing.undone).is_drawn


def test_nothing_is_written_for_a_part_where_it_was_drawn() -> None:
    assert DRAWN.written() is None
    there = turning(33, (1, 1, 0), about=(5, 5, 5)).then(moving((0.1, 0.2, 0.3)))
    back = moving((-0.1, -0.2, -0.3)).then(turning(-33, (1, 1, 0), about=(5, 5, 5)))
    assert there.then(back).written() is None
    assert turning(360, AXES["X"]).written() is None


def test_a_turn_is_written_so_that_people_can_read_it() -> None:
    def turned(degrees: float, around: tuple[float, float, float]) -> Turn | None:
        place = turning(degrees, around).written()
        return place.turned if place else None

    assert turned(30, (0, 0, 5)) == Turn(angle=30, around=(0, 0, 1))
    assert turned(30, (0, 0, -1)) == Turn(angle=-30, around=(0, 0, 1))
    assert turned(270, (1, 0, 0)) == Turn(angle=-90, around=(1, 0, 0))
    assert turned(-180, (0, 1, 0)) == Turn(angle=180, around=(0, 1, 0))
    place = moving((1, 0, 0)).written()
    assert place == PartPlace(moved=(1, 0, 0))


def test_a_turn_around_nothing_turns_nothing() -> None:
    place = PartPlace(turned=Turn(angle=30, around=(0, 0, 0)))
    assert Placing.of(place).is_drawn


@pytest.mark.parametrize("degrees", [0, 1e-7, 0.001, 90, 179.9999999, 180, 180.0000001])
def test_what_is_written_is_exact_near_the_hard_angles(degrees: float) -> None:
    for around in [*AXES.values(), (1, 1, 1), (1, -1, 0), (1e-9, 0, 1), (3, -2, 1)]:
        placing = turning(degrees, around, about=(12.3, -4.5, 6.7))
        assert near(Placing.of(placing.written()).point(FAR), placing.point(FAR))


def test_it_stays_exact_through_many_turns_that_are_written_each_time() -> None:
    dice = random.Random(124)
    exact = kept = DRAWN
    for _ in range(300):
        around = (dice.gauss(0, 1), dice.gauss(0, 1), dice.gauss(0, 1))
        turn = turning(dice.uniform(-200, 200), around, (1, 2, 3))
        exact = exact.then(turn)
        once = Placing.of(kept.written()).then(turn)
        assert near(Placing.of(once.written()).point(FAR), once.point(FAR), 2e-10)
        kept = once
    assert near(kept.point(FAR), exact.point(FAR))
    assert math.isclose(math.hypot(*kept.turn), 1, abs_tol=1e-15)


@pytest.mark.parametrize("around", [(0, 0, 1), (1, 2, 3)])
def test_all_the_way_round_in_steps_is_where_it_was_drawn(
    around: tuple[float, float, float],
) -> None:
    placing = DRAWN
    for _ in range(48):
        turn = turning(7.5, around, placing.point((20.0333, -117.25, 3.1)))
        placing = Placing.of(placing.then(turn).written())
    assert placing.is_drawn
