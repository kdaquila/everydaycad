"""Pictures to trace, which are kept beside the file."""

import os
import struct
import zlib
from pathlib import Path

import pytest
from test_server import Browser, run

import everydaycad as ecad
from everydaycad import pictures
from everydaycad.api import Model, Sketch
from everydaycad.changes import compare
from everydaycad.format import FormatError, parse, to_text
from everydaycad.merge import merge
from everydaycad.pictures import NotAPicture, find, keep, look, name_for

pytestmark = pytest.mark.usefixtures("nobody_else_saves")


def png(width: int = 40, height: int = 20, shade: int = 128) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    head = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    rows = (b"\0" + bytes([shade]) * width) * height
    parts = chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(rows))
    return b"\x89PNG\r\n\x1a\n" + parts + chunk(b"IEND", b"")


def jpeg(width: int, height: int, orientation: int | None = None) -> bytes:
    """Only the start of one, which is all that is looked at."""
    exif = b""
    if orientation:
        field = struct.pack("<HHIHH", 0x112, 3, 1, orientation, 0)
        tiff = b"II*\0" + struct.pack("<IH", 8, 1) + field + b"\0\0\0\0"
        exif = b"\xff\xe1" + struct.pack(">H", len(tiff) + 8) + b"Exif\0\0" + tiff
    frame = b"\xff\xc2" + struct.pack(">HBHHB", 11, 8, height, width, 1) + b"\1\x11\0"
    return b"\xff\xd8" + exif + frame


@pytest.fixture
def photo(tmp_path: Path) -> Path:
    folder = tmp_path / "elsewhere"
    folder.mkdir()
    path = folder / "Side View (2).PNG"
    path.write_bytes(png())
    return path


def traced(photo: Path) -> tuple[Model, Sketch]:
    model = ecad.new("Vase")
    sketch = model.add_part("Vase").add_sketch("Outline")
    sketch.trace(photo, 100)
    return model, sketch


# What is a picture


def test_what_they_are():
    assert look(png(30, 7)) == pictures.Seen("png", 30, 7)
    assert look(jpeg(30, 7)) == pictures.Seen("jpg", 30, 7)
    assert look(jpeg(30, 7, orientation=1)).width == 30
    # A photo that was taken with the camera turned.
    assert look(jpeg(30, 7, orientation=6)) == pictures.Seen("jpg", 7, 30)

    def webp(kind: bytes, rest: bytes) -> bytes:
        return b"RIFF\0\0\0\0WEBP" + kind + b"\0\0\0\0" + rest

    lossy = webp(b"VP8 ", b"\0\0\0\x9d\x01\x2a" + struct.pack("<HH", 30, 7))
    exact = webp(b"VP8L", b"\x2f" + struct.pack("<I", 29 | 6 << 14))
    more = webp(b"VP8X", b"\0\0\0\0" + b"\x1d\0\0" + b"\x06\0\0")
    for data in (lossy, exact, more):
        assert look(data) == pictures.Seen("webp", 30, 7)


@pytest.mark.parametrize(
    "data", [b"", b"<svg/>", b"GIF89a\1\0\1\0", png()[:18], b"\xff\xd8\xff", png(0, 5)]
)
def test_what_isnt_one(data: bytes):
    with pytest.raises(NotAPicture, match="Use PNG, JPEG or WebP"):
        look(data)


def test_too_big():
    with pytest.raises(NotAPicture, match="bigger than 20 MB"):
        look(png() + bytes(pictures.BIGGEST))
    with pytest.raises(NotAPicture, match="100 million is the most"):
        look(jpeg(20000, 20000))


def test_names():
    name, _ = name_for("../../Side View (2).PNG", png())
    assert name.startswith("side-view-2-") and name.endswith(".png")
    assert name == name_for("C:\\photos\\side view 2.png", png())[0]
    assert name != name_for("side view 2.png", png(shade=1))[0]
    assert name_for("...", png())[0].startswith("picture-")


@pytest.mark.parametrize(
    "name",
    ["../a.png", "a/b.png", "a\\b.png", "C:a.png", "/a.png", ".a.png", "a.svg", "a"],
)
def test_nothing_outside_the_folder(tmp_path: Path, photo: Path, name: str):
    (tmp_path / "pictures").mkdir()
    (tmp_path / "a.png").write_bytes(png())
    assert find(tmp_path, name) is None
    with pytest.raises(NotAPicture):
        keep(tmp_path, name, png())

    model, sketch = traced(photo)
    assert sketch.data.picture
    sketch.data.picture.file = name
    with pytest.raises(FormatError, match="without any folder in it"):
        model.save(tmp_path / "vase.ecad.json")
    assert not (tmp_path / "vase.ecad.json").exists()
    text = to_text(traced(photo)[0].file)
    good = name_for(photo.name, png())[0]
    bad = text.replace(good, name.replace("\\", "\\\\"))
    with pytest.raises(FormatError, match="without any folder in it"):
        parse(bad)


def test_a_link_leads_nowhere(tmp_path: Path):
    (tmp_path / "secret.png").write_bytes(png())
    (tmp_path / "pictures").mkdir()
    try:
        os.symlink(tmp_path / "secret.png", tmp_path / "pictures" / "a.png")
    except OSError:
        pytest.skip("Windows only lets some people make links.")
    assert find(tmp_path, "a.png") is None


# From Python


def test_a_picture_is_copied_beside_the_file(tmp_path: Path, photo: Path):
    model, sketch = traced(photo)
    assert not sketch.picture_is_missing
    model.save(tmp_path / "vase.ecad.json")
    [kept] = (tmp_path / "pictures").iterdir()
    assert kept.read_bytes() == photo.read_bytes()

    again = ecad.open(tmp_path / "vase.ecad.json").sketches["Outline"]
    assert again.picture and again.picture.file == kept.name
    assert again.picture.size == (100, 50)
    assert (again.picture.at, again.picture.turn, again.picture.fade) == (
        (0, 0),
        0,
        0.5,
    )
    assert not again.picture_is_missing


def test_a_copy_elsewhere_gets_the_picture_too(tmp_path: Path, photo: Path):
    traced(photo)[0].save(tmp_path / "vase.ecad.json")
    other = tmp_path / "other"
    other.mkdir()
    ecad.open(tmp_path / "vase.ecad.json").save(other / "vase.ecad.json")
    assert len([*(other / "pictures").iterdir()]) == 1


def test_one_that_got_too_big_stays_behind(tmp_path: Path, photo: Path):
    traced(photo)[0].save(tmp_path / "vase.ecad.json")
    [kept] = (tmp_path / "pictures").iterdir()
    kept.write_bytes(png() + bytes(pictures.BIGGEST))
    other = tmp_path / "other"
    other.mkdir()
    with pytest.warns(UserWarning, match="wasn't copied along"):
        ecad.open(tmp_path / "vase.ecad.json").save(other / "vase.ecad.json")
    assert ecad.open(other / "vase.ecad.json").sketches["Outline"].picture_is_missing


def test_a_file_called_pictures_is_in_the_way(tmp_path: Path, photo: Path):
    (tmp_path / "pictures").write_text("not a folder")
    with pytest.raises(NotAPicture, match="a file has that name"):
        traced(photo)[0].save(tmp_path / "vase.ecad.json")


def test_a_missing_one_stops_nothing(tmp_path: Path, photo: Path):
    model, sketch = traced(photo)
    sketch.rectangle(10, 10)
    model.parts["Vase"].extrude(sketch, 5)
    model.save(tmp_path / "vase.ecad.json")
    [kept] = (tmp_path / "pictures").iterdir()
    kept.unlink()

    model = ecad.open(tmp_path / "vase.ecad.json")
    sketch = model.sketches["Outline"]
    assert sketch.picture_is_missing
    assert model.problems == []
    assert model.parts["Vase"].volume == pytest.approx(500)
    model.set_variable("size", 3)
    model.save()

    # Another one takes its place, just as wide.
    sketch.place_picture(at=(5, 6), turn=10, fade=0.2)
    photo.write_bytes(png(40, 40))
    picture = sketch.trace(photo)
    assert picture.size == (100, 100)
    assert (picture.at, picture.turn, picture.fade) == ((5, 6), 10, 0.2)
    assert not sketch.picture_is_missing


def test_its_real_size(photo: Path):
    _, sketch = traced(photo)
    sketch.place_picture(at=(10, 0))
    picture = sketch.scale_picture((0, 0), (0, 20), 60)
    assert picture.size == (300, 150)
    assert picture.at == (30, 0)
    for a, b, distance in (((0, 0), (0, 0), 5), ((0, 0), (1, 0), 0)):
        with pytest.raises(ValueError, match="distance above 0"):
            sketch.scale_picture(a, b, distance)
    with pytest.raises(ValueError):
        sketch.place_picture(fade=2)
    with pytest.raises(ValueError):
        sketch.place_picture(width=-1)
    assert sketch.picture == picture


def test_taking_it_away_keeps_the_file(tmp_path: Path, photo: Path):
    model, sketch = traced(photo)
    model.save(tmp_path / "vase.ecad.json")
    sketch.remove_picture()
    model.save()
    assert sketch.picture is None
    assert len([*(tmp_path / "pictures").iterdir()]) == 1
    with pytest.raises(ValueError, match="has no picture"):
        sketch.place_picture(fade=0)


def test_width_is_needed_at_first(photo: Path):
    sketch = ecad.new("Vase").add_part("Vase").add_sketch("Outline")
    with pytest.raises(ValueError, match="how wide"):
        sketch.trace(photo)


def test_what_changed_in_words(photo: Path):
    model, sketch = traced(photo)
    before = model.file.model_copy(deep=True)
    sketch.place_picture(at=(5, 0), turn=90)
    [change] = compare(before, model.file)
    name = name_for(photo.name, png())[0]
    assert str(change) == (
        f'picture of sketch "Outline" changed from {name}, (100, 50) mm around '
        f"(0, 0) mm, 50% faded to {name}, (100, 50) mm around (5, 0) mm, turned 90 "
        "degrees, 50% faded."
    ).replace("picture", "Picture", 1)


def test_combining_two_versions(photo: Path):
    model, sketch = traced(photo)
    base = model.file.model_copy(deep=True)
    theirs = Model(base.model_copy(deep=True))
    sketch.place_picture(at=(5, 0))
    theirs.sketches["Outline"].rectangle(5, 5)
    both, conflicts = merge(base, model.file, theirs.file)
    assert both and not conflicts
    [step] = Model(both).sketches.values()
    assert step.picture and step.picture.at == (5, 0)
    assert len(step.data.shapes) == 4

    theirs.sketches["Outline"].place_picture(fade=0.9)
    _, conflicts = merge(base, model.file, theirs.file)
    assert len(conflicts) == 1


# From the page


def test_the_server_takes_and_shows_pictures(tmp_path: Path):
    async def test(browser: Browser) -> None:
        ours = {"Origin": browser.address}
        url = f"{browser.address}/pictures"
        post = browser.session.post
        reply = await post(url, params={"name": "a/B c.png"}, data=png(), headers=ours)
        kept = await reply.json()
        assert kept == {
            "name": name_for("B c.png", png())[0],
            "width": 40,
            "height": 20,
        }
        reply = await browser.session.get(f"{url}/{kept['name']}")
        assert reply.content_type == "image/png"
        assert await reply.read() == png()

        # It says plainly what it can't take.
        reply = await post(url, params={"name": "a.png"}, data=b"<svg/>", headers=ours)
        assert reply.status == 400
        assert "Use PNG, JPEG or WebP" in await reply.text()
        big = png() + bytes(pictures.BIGGEST)
        reply = await post(url, params={"name": "a.png"}, data=big, headers=ours)
        assert reply.status == 400
        assert "bigger than 20 MB" in await reply.text()

        # Nothing but pictures, and nothing for other websites.
        (tmp_path / "pictures" / "notes.png").write_text("not a picture")
        (tmp_path / "outside.png").write_bytes(png())
        lost = ["none.png", "notes.png", "..%2Foutside.png", "..%5Coutside.png"]
        for name in lost:
            reply = await browser.session.get(f"{url}/{name}")
            assert reply.status == 404, name
        strangers: list[dict[str, str]] = [{}, {"Origin": "https://example.com"}]
        for headers in strangers:
            reply = await post(url, params={"name": "x"}, data=png(), headers=headers)
            assert reply.status == 403
        strange = {"Sec-Fetch-Site": "cross-site"}
        reply = await browser.session.get(f"{url}/{kept['name']}", headers=strange)
        assert reply.status == 403

    run(tmp_path, test)
