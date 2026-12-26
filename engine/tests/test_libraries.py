"""The two CAD libraries install and give right answers."""

import pytest
from build123d import Box, Plane
from planegcs import Sketch, SolveStatus


def test_build123d_makes_a_box():
    box = Box(60, 40, 8)

    assert box.is_valid
    assert box.volume == pytest.approx(60 * 40 * 8)
    assert len(box.faces()) == 6


def test_build123d_planes_face_the_way_the_file_format_says():
    facing_x_y = {
        name: [tuple(way) for way in (plane.z_dir, plane.x_dir, plane.y_dir)]
        for name, plane in {"XY": Plane.XY, "XZ": Plane.XZ, "YZ": Plane.YZ}.items()
    }

    assert facing_x_y == {
        "XY": [(0, 0, 1), (1, 0, 0), (0, 1, 0)],
        "XZ": [(0, -1, 0), (1, 0, 0), (0, 0, 1)],
        "YZ": [(1, 0, 0), (0, 1, 0), (0, 0, 1)],
    }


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
