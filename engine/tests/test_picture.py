"""Pictures show the right parts, from the right side, in the right colors."""

import struct
import zlib
from pathlib import Path
from typing import cast

import numpy as np
import pytest
from build123d import Plane, Solid

import everydaycad as ecad
from everydaycad.picture import BACKGROUND, EDGE, View, draw

SIZE = (160, 120)


def pixels(png: bytes) -> np.ndarray:
    """Read back the simple kind of PNG that `draw` writes."""
    assert png.startswith(b"\x89PNG\r\n\x1a\n")
    width, height = struct.unpack(">II", png[16:24])
    start = png.index(b"IDAT") + 4
    [length] = struct.unpack(">I", png[start - 8 : start - 4])
    rows = zlib.decompress(png[start : start + length])
    lines = np.frombuffer(rows, np.uint8).reshape(height, 1 + width * 3)
    return lines[:, 1:].reshape(height, width, 3).astype(int)


def rgb(color: str) -> list[int]:
    return [int(color[i : i + 2], 16) for i in (1, 3, 5)]


def is_blue(pixel: np.ndarray) -> bool:
    return bool(pixel[2] > pixel[0] + 15)


def test_a_box_fills_the_middle_and_leaves_a_margin():
    image = pixels(draw([Solid.make_box(40, 30, 20)], "top", SIZE))
    assert image.shape == (120, 160, 3)
    assert image[0, 0].tolist() == rgb(BACKGROUND)
    assert is_blue(image[60, 80])
    middle = image[60]
    [left, *_, right] = np.flatnonzero((middle != rgb(BACKGROUND)).any(axis=1))
    # 40 x 30 in a 160 x 120 picture with 8% to spare: 134 pixels wide.
    assert abs(right - left - 134) <= 3
    darkest = middle[left - 1 : left + 3].sum(axis=1).min()
    assert darkest < sum(rgb(EDGE)) + 60


@pytest.mark.parametrize(
    ("view", "blue_first"),
    [("front", True), ("back", False), ("top", True), ("bottom", True)],
)
def test_sides_are_the_right_way_round(view: View, blue_first: bool):
    left = Solid.make_box(10, 10, 10)
    right = Solid.make_box(10, 10, 10, Plane((20, 0, 0)))
    image = pixels(draw([left, right], view, SIZE))
    assert is_blue(image[60, 30]) == blue_first
    assert is_blue(image[60, 130]) != blue_first


@pytest.mark.parametrize(("view", "blue"), [("front", True), ("back", False)])
def test_the_nearest_part_hides_the_other(view: View, blue: bool):
    near = Solid.make_box(10, 10, 10)
    far = Solid.make_box(10, 10, 10, Plane((0, 20, 0)))
    for parts in ([near, far], [far, near]):
        image = pixels(draw(parts, view, SIZE))
        assert is_blue(image[60, 80]) == (blue == (parts[0] is near))


def test_a_hole_shows_what_is_behind():
    model = ecad.new("Test")
    part = model.add_part("Ring")
    sketch = part.add_sketch("Outline")
    sketch.circle(40)
    sketch.circle(20)
    part.extrude(sketch, 5)
    image = pixels(draw([part.solid], "top", SIZE))
    assert image[60, 80].tolist() == rgb(BACKGROUND)
    assert is_blue(image[60, 80 + 37])


def test_only_writes_pictures(tmp_path: Path):
    model = ecad.new("Test")
    with pytest.raises(ValueError, match=r"\.png"):
        model.picture(tmp_path / "test.ecad.json")
    with pytest.raises(ValueError, match="nothing to draw"):
        model.picture(tmp_path / "test.png")
    assert list(tmp_path.iterdir()) == []


def test_lines_behind_a_thin_sheet_do_not_show():
    model = ecad.new("Test")
    part = model.add_part("Sheet")
    outline = part.add_sketch("Outline")
    outline.rectangle(200, 150)
    part.extrude(outline, 0.4)
    below = part.add_sketch("Below")
    below.circle(60, at=(100, 75))
    part.cut(below, 0.2)
    for view in ("top", "corner"):
        image = pixels(draw([part.solid], view))
        inner = image[450, 340:860]  # across the middle, clear of the outline
        assert (inner == inner[0]).all()


def test_an_unknown_view():
    with pytest.raises(ValueError, match=r'no view "iso"\. Pick one of corner, front'):
        draw([Solid.make_box(1, 1, 1)], cast(View, "iso"))
