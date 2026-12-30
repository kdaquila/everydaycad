"""Saved cameras: in the file, from Python, and in pictures."""

import json
import math
from pathlib import Path
from typing import Any, cast

import numpy as np
import pytest
from build123d import Cylinder, Plane, Solid
from test_picture import is_blue, pixels, rgb

import everydaycad as ecad
from everydaycad.apart import set_apart
from everydaycad.changes import compare
from everydaycad.format import FormatError, parse, to_text
from everydaycad.merge import merge
from everydaycad.picture import BACKGROUND, Camera, draw

pytestmark = pytest.mark.usefixtures("nobody_else_saves")

SIZE = (160, 120)
HALF_HIGH = math.tan(math.radians(16))


def box_model() -> ecad.Model:
    model = ecad.new("Box")
    part = model.add_part("Box")
    outline = part.add_sketch("Outline")
    outline.rectangle(40, 30)
    part.extrude(outline, 20)
    return model


def is_there(image: np.ndarray) -> np.ndarray:
    return (image != rgb(BACKGROUND)).any(axis=2)


def spread(row: np.ndarray) -> int:
    """How many pixels there are from the first that isn't background to the last."""
    [first, *_, last] = np.flatnonzero(row)
    return int(last - first + 1)


# In the file and from Python


def test_a_camera_is_saved_and_opened(tmp_path: Path):
    model = box_model()
    assert '"cameras"' not in to_text(model.file)
    camera = model.add_camera("Front view", (20, -200, 10), (20, 15, 10), shape=(16, 9))
    assert (camera.id, camera.lens, camera.turn) == ("front-view", "perspective", 0)
    path = model.save(tmp_path / "box.ecad.json")
    text = path.read_text(encoding="utf-8")
    assert json.loads(text)["needs"] == "0.2"

    again = ecad.open(path)
    camera = again.cameras["Front view"]
    assert camera.at == (20, -200, 10)
    assert camera.look_at == (20, 15, 10)
    assert camera.shape == (16, 9)
    assert again.documents["box"].cameras["front-view"].name == "Front view"
    assert to_text(again.file) == text


def test_a_camera_can_be_changed_copied_and_removed():
    model = box_model()
    camera = model.add_camera("Side", (200, 0, 0), (0, 0, 0))
    last = model.add_camera("Last", (0, 200, 0), (0, 0, 0))
    camera.change(at=(300, 0, 0), lens="orthographic")
    camera.rename("From the side")
    assert (camera.id, camera.name) == ("side", "From the side")
    assert (camera.at, camera.look_at) == ((300, 0, 0), (0, 0, 0))

    copy = camera.duplicate()
    assert [*model.cameras] == ["side", "from-the-side-copy", "last"]
    copy.change(turn=30, shape=(1, 1))
    assert (camera.turn, camera.shape, copy.at) == (0, (4, 3), (300, 0, 0))

    for each in (camera, copy, last):
        each.remove()
    assert '"cameras"' not in to_text(model.file)
    with pytest.raises(ValueError, match="isn't in this model"):
        camera.rename("Gone")


def test_a_camera_that_can_not_be():
    model = box_model()
    with pytest.raises(ValueError, match="look at another place"):
        model.add_camera("Same", (1, 2, 3), (1, 2, 3))
    with pytest.raises(ValueError, match="10 times"):
        model.add_camera("Thin", (1, 2, 3), (0, 0, 0), shape=(11, 1))
    with pytest.raises(ValueError):
        model.add_camera("Flat", (1, 2, 3), (0, 0, 0), shape=(0, 1))
    with pytest.raises(ecad.ArgumentError):
        model.add_camera("Odd", (1, 2, 3), (0, 0, 0), lens=cast(Any, "fisheye"))
    with pytest.raises(ValueError):
        model.add_camera("Lost", (0, 0, math.nan), (0, 0, 0))
    with pytest.raises(ValueError):
        model.add_camera("Endless", (0, 0, 5), (0, 0, 0), shape=(math.inf, 1))
    assert not model.cameras

    camera = model.add_camera("Good", (1, 2, 3), (0, 0, 0))
    with pytest.raises(ValueError, match="look at another place"):
        camera.change(look_at=(1, 2, 3))
    assert camera.look_at == (0, 0, 0)


def test_a_mistake_in_a_file_says_which_camera():
    model = box_model()
    model.add_camera("Good", (1, 2, 3), (0, 0, 0))
    text = to_text(model.file)
    [problem] = parse(text.replace("[0, 0, 0]", "[1, 2, 3]"))[1]
    assert "Camera Good" in str(problem)
    assert problem.where == "documents/box/cameras/good/look_at"
    with pytest.raises(FormatError, match="orthographic"):
        parse(text.replace('"shape"', '"lens": "flat", "shape"'))


def test_a_copy_of_a_document_has_cameras_of_its_own():
    model = box_model()
    model.add_camera("Front", (0, -200, 0), (0, 0, 0))
    copy = model.documents["box"].duplicate()
    assert [*copy.cameras] == ["front-2"]
    assert copy.cameras["front-2"].name == "Front"


def test_a_camera_builds_nothing_again():
    model = box_model()
    solid = model.parts["box"].solid
    model.add_camera("Front", (0, -200, 0), (0, 0, 0))
    assert model.parts["box"].solid is solid


# In the history, and with someone else's changes


def test_the_history_says_what_happened():
    model = box_model()
    before = model.file.model_copy(deep=True)
    camera = model.add_camera("Front", (0, -200, 0), (0, 0, 0))
    added = model.file.model_copy(deep=True)
    assert [*map(str, compare(before, added))] == [
        'Added camera "Front" at (0, -200, 0) mm, looking at (0, 0, 0).'
    ]
    camera.change(at=(0, -300, 0), look_at=(0, 0, 5), turn=5, lens="orthographic")
    moved = model.file.model_copy(deep=True)
    assert [*map(str, compare(added, moved))] == [
        'Camera "Front" is now at (0, -300, 0) mm, looking at (0, 0, 5), '
        "turned by 5 degrees.",
        'Lens of camera "Front" changed from perspective to orthographic.',
    ]
    camera.change(shape=(16, 9))
    [changed] = compare(moved, model.file)
    assert str(changed) == 'Shape of camera "Front" changed from 4:3 to 16:9.'
    assert [*map(str, compare(model.file, before))] == ['Removed camera "Front".']


def test_changes_to_cameras_are_combined():
    model = box_model()
    model.add_camera("Front", (0, -200, 0), (0, 0, 0))
    base = model.file
    ours, theirs = (ecad.Model(base.model_copy(deep=True)) for _ in range(2))
    ours.cameras["front"].rename("Ahead")
    ours.add_camera("Top", (0, 0, 200), (0, 0, 0))
    theirs.cameras["front"].change(at=(0, -300, 0))
    file, conflicts = merge(base, ours.file, theirs.file)
    assert not conflicts
    assert file
    both = ecad.Model(file).cameras
    assert [*both] == ["front", "top"]
    assert (both["front"].name, both["front"].at) == ("Ahead", (0, -300, 0))

    # Where it is and where it looks belong together.
    ours.cameras["front"].change(look_at=(0, 0, 10))
    file, conflicts = merge(base, ours.file, theirs.file)
    assert file is None
    assert len(conflicts) == 1


def test_two_new_cameras_with_one_id_are_kept_apart():
    base = box_model().file
    ours, theirs = (ecad.Model(base.model_copy(deep=True)) for _ in range(2))
    ours.add_camera("View", (0, 0, 200), (0, 0, 0))
    theirs.add_camera("View", (0, -200, 0), (0, 0, 0))
    file, _ = set_apart([base], ours.file, theirs.file)
    assert [*ecad.Model(file).cameras] == ["view-2"]


# Pictures


def test_what_is_far_away_is_smaller():
    near = Solid.make_box(10, 10, 10, Plane((-5, 0, 0)))
    far = Solid.make_box(10, 10, 10, Plane((-5, 100, 20)))
    camera = Camera((0, -100, 15), (0, 0, 15))
    image = is_there(pixels(draw([near, far], size=SIZE, camera=camera)))
    # Fronts at 100 and 200 mm: 120 pixels are 2 * 0.2867 * 100 mm at the first.
    pixel = 2 * HALF_HIGH * 100 / 120
    below, above = image[60 + round(10 / pixel)], image[60 - round(5 / pixel)]
    assert abs(spread(below) - 10 / pixel) <= 2
    assert abs(spread(above) - 10 / pixel / 2) <= 2

    flat = Camera((0, -100, 15), (0, 0, 15), is_flat=True)
    image = is_there(pixels(draw([near, far], size=SIZE, camera=flat)))
    for row in (60 + round(10 / pixel), 60 - round(10 / pixel)):
        assert abs(spread(image[row]) - 10 / pixel) <= 2


@pytest.mark.parametrize("is_flat", [False, True])
def test_the_nearest_hides_the_other(is_flat: bool):
    near = Solid.make_box(10, 10, 10, Plane((-5, 0, -5)))
    far = Solid.make_box(40, 10, 40, Plane((-20, 20, -20)))
    camera = Camera((0, -100, 0), (0, 0, 0), is_flat=is_flat)
    for parts in ([near, far], [far, near]):
        image = pixels(draw(parts, size=SIZE, camera=camera))
        assert is_blue(image[60, 80]) == (parts[0] is near)
        assert is_blue(image[60, 80 + 28]) == (parts[0] is far)


@pytest.mark.parametrize("is_flat", [False, True])
def test_a_turned_camera(is_flat: bool):
    """Turned counter-clockwise, a camera sees things turned clockwise."""
    up = Solid.make_box(4, 4, 25, Plane((-2, 0, 0)))
    cameras = [
        Camera((0, -100, 0), (0, 0, 0), turn, is_flat) for turn in (0, 90, 180, 270)
    ]
    shown = [is_there(pixels(draw([up], size=SIZE, camera=it))) for it in cameras]
    spots = [(35, 80), (60, 105), (85, 80), (60, 55)]
    for index, image in enumerate(shown):
        assert [bool(image[at]) for at in spots] == [n == index for n in range(4)]


def test_straight_down_has_x_to_the_right():
    along = Solid.make_box(25, 4, 4, Plane((0, -2, 0)))
    image = is_there(
        pixels(draw([along], size=SIZE, camera=Camera((0, 0, 100), (0, 0, 0))))
    )
    assert image[60, 105]
    assert not image[60, 55]


def test_what_is_behind_the_camera_does_not_show():
    """A long floor and a wall go on past the camera, and a ball is all behind it."""
    floor = Solid.make_box(20, 400, 1, Plane((-10, -200, -10)))
    ball = Solid.make_sphere(30, Plane((0, -150, 0)))
    camera = Camera((0, 0, 0), (0, 50, 0))
    alone = draw([floor], size=SIZE, camera=camera)
    image = is_there(pixels(alone))
    assert image[115, 80]
    assert not image[:55].any()
    # It gets narrower towards the far end.
    assert spread(image[115]) > 2 * spread(image[75])
    assert draw([floor, ball], size=SIZE, camera=camera) == alone
    with pytest.raises(ValueError, match="camera sees nothing"):
        draw([ball], size=SIZE, camera=camera)


def test_inside_a_tube():
    """Its round edges and faces are around the camera, and cross behind it."""
    tube = Cylinder(10, 200).solid() - Cylinder(8, 210)
    camera = Camera((0, 0, 0), (0, 0, -50))
    image = is_there(pixels(draw([cast(Any, tube)], size=SIZE, camera=camera)))
    assert not image[60, 80]
    assert image[60, 5]
    assert image[5, 80]


def test_a_picture_from_a_camera(tmp_path: Path):
    model = box_model()
    model.add_part("Empty")
    camera = model.add_camera("Front", (20, -200, 10), (20, 15, 10), shape=(16, 9))
    by_name = model.picture(tmp_path / "a.png", camera="Front").read_bytes()
    assert pixels(by_name).shape == (675, 1200, 3)
    assert model.picture(tmp_path / "b.png", camera=camera).read_bytes() == by_name
    small = model.picture(tmp_path / "c.png", camera=camera, size=(320, 180))
    assert pixels(small.read_bytes()).shape == (180, 320, 3)

    with pytest.raises(ValueError, match=r"16 to 9, so its size can be \(1200, 675\)"):
        model.picture(tmp_path / "d.png", camera=camera, size=(1200, 900))
    for more in ({"view": "top"}, {"close_up": (0, 0, 0)}, {"across": 20}):
        with pytest.raises(ValueError, match="already says where"):
            model.picture(tmp_path / "d.png", camera=camera, **cast(Any, more))
    with pytest.raises(ecad.NotFound, match='Did you mean "front"'):
        model.picture(tmp_path / "d.png", camera="Frnt")
    with pytest.raises(ValueError, match="isn't in this model"):
        box_model().picture(tmp_path / "d.png", camera=camera)


def test_a_camera_shows_the_parts_of_its_document(tmp_path: Path):
    model = box_model()
    other = model.add_document("Other")
    part = model.add_part("Wall", document=other)
    outline = part.add_sketch("Wall")
    outline.rectangle(400, 400, at=(-200, -200))
    part.extrude(outline, 400)
    camera = model.add_camera("Top", (20, 15, 900), (20, 15, 0), document="box")
    image = pixels(model.picture(tmp_path / "a.png", camera=camera).read_bytes())
    assert not is_there(image)[:300].any()


@pytest.mark.parametrize("along_plane", [False, True])
def test_a_cut_takes_the_side_that_the_camera_is_on(tmp_path: Path, along_plane: bool):
    """Though this one looks towards the other side of it, as it stands at a slant."""
    model = box_model()
    model.add_camera("Slant", (15, -200, 10), (10, 0, 10))
    here = model.add_plane("Middle", "YZ", offset=20) if along_plane else None
    cut: Any = {"on": here} if here else {"x": 20}
    path = model.picture(tmp_path / "cut.png", camera="Slant", cut=cut)
    # What is left starts at x = 20, which is right of the middle.
    seen = np.flatnonzero(is_there(pixels(path.read_bytes())).any(axis=0))
    assert seen.min() > 600
