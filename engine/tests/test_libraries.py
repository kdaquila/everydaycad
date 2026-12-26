"""The two CAD libraries install and give right answers."""

import pytest
from build123d import Box
from planegcs import Sketch, SolveStatus


def test_build123d_makes_a_box():
    box = Box(60, 40, 8)

    assert box.is_valid
    assert box.volume == pytest.approx(60 * 40 * 8)
    assert len(box.faces()) == 6


def test_planegcs_solves_a_line():
    sketch = Sketch()
    start = sketch.add_point(0, 0)
    end = sketch.add_point(9, 2)
    line = sketch.add_line(start, end)
    sketch.fix_point(start, 0, 0)
    sketch.horizontal(line)
    sketch.set_p2p_distance(start, end, 10)

    assert sketch.solve() == SolveStatus.Success
    assert sketch.get_point(end) == pytest.approx((10, 0))
