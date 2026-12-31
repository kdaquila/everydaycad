"""Pictures show the right parts, from the right side, in the right colors."""

import math
import struct
import zlib
from pathlib import Path
from typing import cast

import numpy as np
import pytest
from build123d import Plane, Solid
from test_pipeline import build

import everydaycad as ecad
from everydaycad.cutaway import Along, Axis, Opened, cut_away
from everydaycad.materials import KNOWN
from everydaycad.picture import BACKGROUND, CLASH, EDGE, PART_COLORS, View, draw

pytestmark = pytest.mark.usefixtures("nobody_else_saves")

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


def test_a_direction_and_a_named_side_show_the_same():
    box = Solid.make_box(40, 30, 20)
    assert draw([box], (0, -2, 0), SIZE) == draw([box], "front", SIZE)
    assert draw([box], (1, -1.4, 1.1), SIZE) == draw([box], "corner", SIZE)
    # Any other direction shows the sides that face it: here the left, back and bottom.
    seen = pixels(draw([box], (-1, 1, -1), SIZE)).reshape(-1, 3)
    corner = pixels(draw([box], "corner", SIZE)).reshape(-1, 3)
    assert {tuple(p) for p in seen if is_blue(p)} != {
        tuple(p) for p in corner if is_blue(p)
    }


@pytest.mark.parametrize("view", [(0, 0, 0), (1, 2), (1, float("nan"), 0)])
def test_a_direction_that_makes_no_sense(view: tuple[float, float, float]):
    with pytest.raises(ValueError, match="direction is x, y and z"):
        draw([Solid.make_box(1, 1, 1)], view)


def darkness(row: np.ndarray) -> np.ndarray:
    """Where in a row of pixels there is a line, one place for each."""
    dark = np.flatnonzero(row.sum(axis=1) < sum(rgb(EDGE)) + 60)
    return dark[np.flatnonzero(np.diff(dark, prepend=-9) > 1)]


def test_a_close_up_has_the_scale_you_ask_for():
    # 32 mm across 160 pixels is 5 for each mm. The box ends 4 mm right of the middle.
    box = Solid.make_box(100, 100, 100)
    image = pixels(draw([box], "front", SIZE, close_up=(96, 0, 50), across=32))
    assert is_blue(image[60, 0]) and is_blue(image[0, 90])
    assert image[60, 110].tolist() == rgb(BACKGROUND)
    [line] = darkness(image[60])
    assert abs(line - 100) <= 1


def test_a_close_up_fits_what_it_is_of():
    # The top, 40 x 30, takes up half the picture: 80 x 60 pixels.
    box = Solid.make_box(40, 30, 20)
    top = box.faces().sort_by()[-1]
    image = pixels(draw([box], "top", SIZE, close_up=top))
    left, right = darkness(image[60])
    assert abs(left - 40) <= 1 and abs(right - 120) <= 1
    # Without anything to look at, `across` keeps the middle of the model there.
    assert draw([box], "top", SIZE, across=80) == draw([box], "top", SIZE, close_up=top)


def test_a_close_up_is_not_too_close():
    # A corner has no size, so this shows an eighth of the box, not a single point.
    box = Solid.make_box(80, 80, 80)
    corner = box.vertices()[0]
    image = pixels(draw([box], "front", SIZE, close_up=corner))
    share = is_shown(image).mean()
    assert share == pytest.approx(0.25, abs=0.03)


def is_shown(image: np.ndarray) -> np.ndarray:
    return (image != rgb(BACKGROUND)).any(axis=2)


def test_a_close_up_of_nothing():
    with pytest.raises(ValueError, match="nothing to see there"):
        draw([Solid.make_box(1, 1, 1)], "front", SIZE, close_up=(50, 0, 0), across=1)
    with pytest.raises(ValueError, match="across has to be more than 0"):
        draw([Solid.make_box(1, 1, 1)], across=0)


def test_a_far_off_line_does_not_wrap_round_the_picture():
    # Up close, everything reaches the border. Nothing from one side shows on the other.
    box = Solid.make_box(100, 100, 100)
    image = pixels(draw([box], "front", SIZE, close_up=(50, 0, 50), across=10))
    assert (image == image[60, 80]).all()


def striped(image: np.ndarray, color: str) -> np.ndarray:
    """Where one part's color is darkened to 0.55, as the stripes on a cut are."""
    light = image / np.array(rgb(color))
    same = np.ptp(light, axis=2) < 0.12
    return same & (light.mean(axis=2) < 0.45) & (light.mean(axis=2) > 0.2)


def test_a_cut_shows_what_is_inside():
    # A 20 mm box with a 10 mm hollow. 40 mm across 160 pixels is 4 for each mm.
    hollow = Solid.make_box(10, 10, 10, Plane((5, 5, 5)))
    box = Solid.make_box(20, 20, 20).cut(hollow)
    assert isinstance(box, Solid)

    def look(cut: dict[Axis, float] | None) -> np.ndarray:
        return pixels(draw([box], "front", SIZE, across=40, cut=cut))

    assert len(darkness(look(None)[60])) == 2
    # Cut at 2 there are stripes, and no hollow yet. Cut at 10 there is one.
    before, through = look({"y": 2}), look({"y": 10})
    assert striped(before, PART_COLORS[0])[45:75, 65:95].any()
    assert not striped(through, PART_COLORS[0])[42:78, 62:98].any()
    assert striped(through, PART_COLORS[0])[22:38, 45:115].any()
    # Along the middle, the box's outline is 80 pixels apart and the hollow's is 40.
    row = through[60]
    walls = [
        np.flatnonzero(row[a:b].sum(axis=1) < 90) + a for a, b in ((55, 65), (95, 105))
    ]
    assert [len(wall) > 0 for wall in walls] == [True, True]


@pytest.mark.parametrize(
    ("view", "gone"), [("front", "near"), ("back", "far"), ("corner", "near")]
)
def test_a_cut_takes_away_the_side_of_the_viewer(view: View, gone: str):
    near = Solid.make_box(10, 10, 10)
    far = Solid.make_box(10, 10, 10, Plane((0, 20, 0)))
    image = pixels(draw([near, far], view, SIZE, cut={"y": 15}))
    assert image[is_shown(image)][:, 2].size
    blue = is_blue(np.median(image[is_shown(image)], axis=0))
    assert blue == (gone == "far")


def test_two_cuts_take_out_the_corner_between_them():
    box = Solid.make_box(20, 20, 20)
    view = (1, -1, 0)
    half = pixels(draw([box], view, SIZE, across=60, cut={"y": 10}))
    quarter = pixels(draw([box], view, SIZE, across=60, cut={"x": 10, "y": 10}))
    assert is_shown(quarter).sum() > is_shown(half).sum()
    assert (
        striped(quarter, PART_COLORS[0])[:, :80].any()
        and striped(quarter, PART_COLORS[0])[:, 80:].any()
    )


def test_a_cut_that_shows_nothing_new():
    box = [Solid.make_box(20, 20, 20)]
    with pytest.raises(
        ValueError, match=r"y = 30 mm misses\. The parts go from y = 0 to 20 mm"
    ):
        draw(box, "front", cut={"y": 30})
    with pytest.raises(ValueError, match=r"y = 0 mm misses"):
        draw(box, "front", cut={"y": 0})
    with pytest.raises(ValueError, match=r"seen from its edge\. Cut across y, or pick"):
        draw(box, "front", cut={"x": 10})
    with pytest.raises(ValueError, match=r'across x, y or z, not "w"'):
        draw(box, cut={cast(Axis, "w"): 10})


def test_a_cut_shows_the_gap_around_the_pin(tmp_path: Path):
    """The hinge, cut along y = 20: a 6 mm pin at x = 50 in a 6.4 mm hole."""
    build(tmp_path / "hinge.ecad.json")
    model = ecad.open(tmp_path / "hinge.ecad.json")
    model.parts["arm"].material = "wood"
    path = model.picture(
        tmp_path / "gap.png",
        "front",
        (600, 450),
        close_up=("length - 10", 20, "thickness * 1.5"),
        across="pin * 1.25",
        cut={"y": 20},
    )
    # 7.5 mm across 600 pixels is 80 for each mm. The pin is 47 to 53, the hole 46.8 to
    # 53.2, so there are lines 3 and 3.2 mm to each side of the middle.
    image = pixels(path.read_bytes())
    lines = np.flatnonzero(np.median(image, axis=0).sum(axis=1) < sum(rgb(EDGE)) + 60)
    for place in (300 - 256, 300 - 240, 300 + 240, 300 + 256):
        assert np.abs(lines - place).min() <= 1
    assert len(lines) <= 12
    middle = image[200:250]
    colors = [KNOWN[it.material].look.shaded for it in model.parts.values()]
    assert striped(middle, colors[0])[:, 100:500].any()
    assert striped(middle, colors[1])[:, :40].any()


def test_a_picture_of_some_parts_keeps_their_colors(tmp_path: Path):
    build(tmp_path / "hinge.ecad.json")
    model = ecad.open(tmp_path / "hinge.ecad.json")
    base, arm = model.parts["base"], model.parts["arm"]
    arm.material = "wood"
    path = tmp_path / "some.png"
    both = pixels(model.picture(path, "top", SIZE).read_bytes())
    only = pixels(model.picture(path, "top", SIZE, parts=[arm]).read_bytes())
    assert any(is_blue(p) for p in both.reshape(-1, 3))
    # The background is a little blue too, so only look at the part.
    assert not is_blue(np.median(only[is_shown(only)], axis=0))

    # A face of the part says which way to look at it.
    top = arm.face("arm/top")
    assert model.picture(path, top.normal, SIZE, parts=[arm]).read_bytes() == (
        model.picture(path, "top", SIZE, parts=[arm]).read_bytes()
    )

    path.unlink()
    with pytest.raises(TypeError, match=r"even for one: parts=\["):
        model.picture(path, parts=cast(list[ecad.api.Part], base))
    with pytest.raises(
        TypeError, match=r'the part itself.*that is model\.parts\["base"\]'
    ):
        model.picture(path, parts=cast(list[ecad.api.Part], ["base"]))
    with pytest.raises(ValueError, match="list of parts is empty"):
        model.picture(path, parts=[])
    with pytest.raises(ValueError, match="isn't in this model"):
        model.picture(path, parts=[ecad.new("Other").add_part("Base")])
    with pytest.raises(TypeError, match=r"from its part: part\.face"):
        model.picture(path, close_up=cast(ecad.api.Part, "arm/top"))
    with pytest.raises(ValueError, match="no variable"):
        model.picture(path, cut={"y": "depth"})
    assert not path.exists()


def is_red(image: np.ndarray) -> np.ndarray:
    return (np.abs(image - rgb(CLASH)) < 12).all(axis=2)


def test_a_cut_shows_an_overlap_in_red():
    a = Solid.make_box(20, 20, 20)
    b = Solid.make_box(20, 20, 30, Plane((10, 5, 0)))
    # 40 mm across 160 pixels is 4 for each mm. They share 10 x 20 mm.
    for parts in ([a, b], [b, a]):
        image = pixels(draw(parts, "front", SIZE, across=40, cut={"y": 10}))
        red = is_red(image)
        assert red.sum() == pytest.approx(40 * 80, rel=0.08)
        rows, columns = np.nonzero(red)
        assert np.ptp(columns) < 40 and np.ptp(rows) < 80
    assert not is_red(pixels(draw([a, b], "front", SIZE))).any()


def test_parts_that_only_touch_have_no_red():
    pin = Solid.make_cylinder(10, 20)
    block = Solid.make_box(40, 40, 20, Plane((-20, -20, 0))).cut(pin)
    assert isinstance(block, Solid)
    cuts: list[dict[Axis, float]] = [{"z": 10}, {"y": 3, "z": 5}]
    for cut in cuts:
        assert not is_red(
            pixels(draw([pin, block], (0, -0.01, 1), (600, 450), cut=cut))
        ).any()


def test_a_gap_beside_a_big_curve_is_the_right_width():
    # A 100 mm shaft in a 100.2 mm hole. 1 mm across 600 pixels makes the gap 60.
    shaft = Solid.make_cylinder(50, 10)
    ring = Solid.make_cylinder(60, 10).cut(Solid.make_cylinder(50.1, 10))
    assert isinstance(ring, Solid)
    slant = math.sqrt(0.5)
    middle = (50.05 * slant, 50.05 * slant, 10)
    png = draw([shaft, ring], "top", (600, 450), close_up=middle, across=1)
    image = pixels(png)
    # Along the slanted line through the middle, one step is 1.414 pixels.
    along = np.array([image[225 - i, 300 + i] for i in range(-60, 60)])
    gap = (along == rgb(BACKGROUND)).all(axis=1).sum() * math.sqrt(2)
    assert gap == pytest.approx(60, abs=5)  # the lines take up some of it


def test_a_cut_adds_no_line_to_a_round_side():
    # The round face closes on itself at +X, which is at pixel 98 from here.
    pin = Solid.make_cylinder(10, 20)
    image = pixels(draw([pin], (1, -0.5, 0), SIZE, across=40, cut={"y": -4}))
    assert is_shown(image)[60, 85:110].all()
    assert len(darkness(image[60, 85:110])) == 0


def test_a_cut_along_a_face_does_not_stripe_it(tmp_path: Path):
    build(tmp_path / "hinge.ecad.json")
    model = ecad.open(tmp_path / "hinge.ecad.json")
    path = tmp_path / "level.png"
    # At z = 4, the plate's own top is plain, and only the pin is really cut. The plate
    # is 134 pixels wide for 60 mm, so the pin is around x = 125.
    image = pixels(model.picture(path, "top", SIZE, cut={"z": 4}).read_bytes())
    plate, pin = image[30:90, 20:105], image[56:64, 120:130]
    assert (plate == plate[0, 0]).all()
    assert not (pin == plate[0, 0]).all()


@pytest.mark.parametrize("keep_lines", [True, False])
def test_a_cut_keeps_the_lines_that_the_part_has(keep_lines: bool):
    # Two 20 mm blocks side by side, so their tops meet in the middle of the picture.
    part = ecad.new("Test").add_part("Block")
    left = part.add_sketch("Left")
    left.rectangle(20, 20)
    part.extrude(left, 20)
    right = part.add_sketch("Right")
    right.rectangle(20, 20, at=(20, 0))
    part.extrude(right, 20, keep_lines=keep_lines)
    cuts: list[dict[Axis, float] | None] = [None, {"y": 5}]
    for cut in cuts:
        image = pixels(draw([part.solid], (0, -1, 1), SIZE, across=48, cut=cut))
        assert is_shown(image)[31, 72:88].all()  # on top, 2.5 mm behind the middle
        assert len(darkness(image[31, 72:88])) == (1 if keep_lines else 0)


def test_a_cut_where_a_part_ends_inside_another(tmp_path: Path):
    model = ecad.new("Test")
    path = tmp_path / "end.png"
    for name, size, height in (("Block", 30, 20), ("Pin", 10, 10)):
        part = model.add_part(name)
        outline = part.add_sketch(f"{name} outline")
        at = (30 - size) / 2
        outline.rectangle(size, size, at=(at, at))
        part.extrude(outline, height)
    # The pin's own end is on the cut, and 10 x 10 mm of it is in the block.
    image = pixels(model.picture(path, "top", SIZE, cut={"z": 10}).read_bytes())
    across = 120 * 0.84 / 3
    assert is_red(image).sum() == pytest.approx(across**2, rel=0.15)


def test_a_part_that_ends_at_the_cut_and_only_touches_has_no_red():
    below = Solid.make_box(30, 30, 10)
    above = Solid.make_box(10, 10, 10, Plane((10, 10, 10)))
    beside = Solid.make_box(10, 30, 20, Plane((30, 0, 0)))
    image = pixels(draw([below, above, beside], "top", SIZE, cut={"z": 10}))
    assert not is_red(image).any()


def test_how_deep_a_close_up_is_does_not_show():
    parts = [Solid.make_box(100, 40, 4), Solid.make_box(6, 6, 3, Plane((47, 17, 4)))]
    level = draw(parts, "top", SIZE, close_up=(50, 20, 4), across=20)
    for z in (-3000, 1000):
        assert draw(parts, "top", SIZE, close_up=(50, 20, z), across=20) == level


def test_a_cut_that_touches_a_round_side_adds_no_line():
    block = Solid.make_box(10, 30, 20)
    rod = Solid.make_cylinder(10, 20, Plane((30, 15, 0)))
    image = pixels(draw([block, rod], "front", SIZE, across=80, cut={"y": 5}))
    # The rod is at x = 20 to 40, and the middle of the picture at 20.
    assert is_shown(image)[60, 85:115].all()
    assert len(darkness(image[60, 85:115])) == 0


def test_a_cut_that_touches_the_side_of_a_hole_adds_no_line():
    hole = Solid.make_cylinder(8, 20, Plane((20, 20, 0)))
    block = Solid.make_box(40, 40, 20).cut(hole)
    assert isinstance(block, Solid)
    for y in (12, 28):
        image = pixels(draw([block], "front", SIZE, across=60, cut={"y": y}))
        clean = pixels(draw([block], "front", SIZE, across=60, cut={"y": 35}))
        assert (image == clean).all()


def test_a_sliver_at_the_border_is_left_out():
    # The picture's corner cuts off a piece of the side that is too thin to draw.
    view = (2.1299745658699907, 0.11788122092305925, 0.48324365538900677)
    place = (0.611925939471803, 0.820696533101498, 0.12170206632168376)
    disc = Solid.make_cylinder(1, 0.1)
    across = 0.07165577021770526
    image = pixels(draw([disc], view, (80, 300), close_up=place, across=across))
    assert is_shown(image).any()


def test_the_line_round_a_big_curve_is_on_its_edge():
    slant = 2 * math.pi * 200.5 / 2000
    rim = (2500 * math.cos(slant), 2500 * math.sin(slant), 50)
    disc = Solid.make_cylinder(2500, 50)
    image = pixels(draw([disc], "top", (600, 450), close_up=rim, across=0.5))
    dark = image.sum(axis=2) < sum(rgb(EDGE)) + 60
    # Straight from the inside out: the part, the line, and then nothing.
    for row in (150, 225, 300):
        [line] = darkness(image[row])
        after = image[row, line + 4 :]
        assert (after == rgb(BACKGROUND)).all()
        assert is_shown(image)[row, :line].all() and dark[row, line]


def test_a_ball_can_be_cut():
    ball = Solid.make_sphere(30)
    for x in (-20, 1, 20.910723087304895):
        image = pixels(draw([ball], (1, -0.3, 0.2), SIZE, cut={"x": x}))
        assert is_blue(image[60, 80])


def test_nearly_straight_down_is_straight_down():
    box = [Solid.make_box(40, 20, 10)]
    down = (math.cos(math.pi / 2), 0, math.sin(math.pi / 2))
    assert draw(box, down, SIZE) == draw(box, "top", SIZE)


@pytest.mark.parametrize("size", [1200, (1200,), (12.5, 9), (0, 9), (10**5, 90)])
def test_a_size_that_makes_no_sense(size: object):
    with pytest.raises(ValueError, match="width and height in whole pixels"):
        draw([Solid.make_box(1, 1, 1)], size=cast(tuple[int, int], size))


def test_a_cut_that_says_too_little(tmp_path: Path):
    build(tmp_path / "hinge.ecad.json")
    model = ecad.open(tmp_path / "hinge.ecad.json")
    path = tmp_path / "cut.png"
    with pytest.raises(TypeError, match=r'such as \{"y": 20\}'):
        model.picture(path, cut=cast(dict[Axis, float], "y"))
    other = ecad.new("Other").add_part("Base")
    with pytest.raises(ValueError, match="isn't in this model"):
        model.picture(path, close_up=other)
    # Very close still works.
    model.picture(path, "top", SIZE, close_up=(53, 20, 10), across=0.0001)


def test_a_cut_along_a_plane_is_the_same_as_one_across_an_axis():
    box = Solid.make_box(20, 20, 20).cut(Solid.make_box(16, 16, 16, Plane((2, 2, 2))))
    cases: list[tuple[View, Plane, float, dict[Axis, float]]] = [
        ("front", Plane.XZ, -10, {"y": 10}),
        ("back", Plane.XZ, -10, {"y": 10}),
        ("corner", Plane((3, 3, 3)), 4, {"z": 7}),
    ]
    for view, plane, distance, cut in cases:
        one = pixels(draw([box], view, SIZE, cut=Along(plane, distance)))
        other = pixels(draw([box], view, SIZE, cut=cut))
        assert (one == other).all()


def test_a_slanted_cut_has_a_solid_rim():
    box = Solid.make_box(20, 20, 20).cut(Solid.make_box(16, 16, 16, Plane((2, 2, 2))))
    slant = Plane((10, 10, 10), z_dir=(1, -1, 1))
    [opened] = cut_away([box], Along(slant), (1, -1, 1))
    # A hexagon through the middle of a cube, with a smaller one taken out of it.
    share = 3 * math.sqrt(3) / 4
    assert isinstance(opened, Opened)
    assert sum(face.area for face in opened.made) == pytest.approx(
        share * (20**2 - 16**2)
    )
    assert opened.shape.volume == pytest.approx((20**3 - 16**3) / 2)
    image = pixels(draw([box], (1, -1, 1), SIZE, across=40, cut=Along(slant)))
    assert striped(image, PART_COLORS[0]).any()


def test_a_cut_along_a_face_a_plane_or_a_name(tmp_path: Path):
    model = ecad.new("Box")
    part = model.add_part("Box")
    outline = part.add_sketch("Outline")
    outline.rectangle(40, 30)
    box = part.extrude(outline, 20, name="Box")
    inner = part.add_sketch("Inner", on="XY")
    inner.rectangle(30, 20, at=(5, 5))
    part.cut(inner, 15, name="Hollow")
    middle = part.add_plane("Middle", "XZ", offset=-15)
    model.set_variable("deep", 5)
    before = model.file.model_copy(deep=True)

    def look(name: str, view: View, cut: object) -> list[int]:
        path = tmp_path / f"{name}.png"
        model.picture(path, view, SIZE, cut=cast(dict[Axis, float], cut))
        return pixels(path.read_bytes()).ravel().tolist()

    top = part.face(box.top)
    above = look("z", "top", {"z": 15.5})
    for on in (top, box.top, "box/top"):
        assert look("on", "top", {"on": on, "distance": -4.5}) == above
    assert look("on", "top", {"on": top, "distance": "0.5 - deep"}) == above
    front = look("y", "front", {"y": 15})
    for cut in ({"on": middle}, {"on": middle.plane}, {"on": "XZ", "distance": -15}):
        assert look("on", "front", cut) == front
    assert model.file == before


def test_a_cut_along_a_named_face_while_another_part_is_broken(tmp_path: Path):
    model = ecad.new("Two")
    good, bad = model.add_part("Good"), model.add_part("Bad")
    model.set_variable("height", 5)
    for part, height in ((bad, "height"), (good, 10)):
        outline = part.add_sketch(f"{part.name} outline")
        outline.rectangle(20, 20)
        part.extrude(outline, height, name=part.name)
    model.set_variable("height", 0)

    def look(name: str) -> None:
        cut: ecad.api.CutWords = {"on": name, "distance": -2}
        model.picture(tmp_path / "cut.png", "top", SIZE, cut=cut, parts=[good])

    look("good/top")
    with pytest.raises(ecad.BuildError, match="more than 0"):
        look("bad/top")


def test_a_cut_along_a_plane_that_can_not_be(tmp_path: Path):
    build(tmp_path / "hinge.ecad.json")
    model = ecad.open(tmp_path / "hinge.ecad.json")

    def look(cut: object, view: View = "top") -> None:
        path = tmp_path / "cut.png"
        model.picture(path, view, SIZE, cut=cast(dict[Axis, float], cut))

    with pytest.raises(ValueError, match=r"99 mm misses\. The parts go from 0 to"):
        look({"on": "XY", "distance": 99})
    with pytest.raises(ValueError, match=r"only seen from its edge\. Pick another"):
        look({"on": "XZ", "distance": -10})
    with pytest.raises(ValueError, match='only has "on" and "distance", not "x"'):
        look({"on": "XY", "x": 10})
    with pytest.raises(ValueError, match="nothing/top"):
        look({"on": "nothing/top"})
    with pytest.raises(TypeError, match="not int"):
        look({"on": 4})
    round = next(f for part in model.parts.values() for f in part.faces if f.radius)
    with pytest.raises(ValueError, match="isn't flat"):
        look({"on": round})
    plane = ecad.new("Other").add_plane("Else", "XY")
    with pytest.raises(ValueError, match="isn't in this model"):
        look({"on": plane})
