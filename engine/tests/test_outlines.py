"""Exported SVG and DXF files are opened again, and have the same size and shape."""

import re
from collections import Counter
from collections.abc import Callable
from pathlib import Path

import build123d as cad
import ezdxf
import pytest
from svgelements import SVG  # pyrefly: ignore

import everydaycad as ecad
from everydaycad.api import Part, Sketch
from everydaycad.measure import Face, area
from everydaycad.outlines import Piece, box_around, of_face, to_dxf, to_svg

BOTH = ["svg", "dxf"]


def everything() -> tuple[ecad.Model, Part, Sketch]:
    """A plate with holes of every kind of line, not one of them at 0, 0."""
    model = ecad.new("Test")
    plate = model.add_part("Plate")
    sketch = plate.add_sketch("Outline")
    sketch.rectangle(100, 60, at=(20, 10))
    sketch.circle(10, at=(30, 20))
    sketch.slot((40, 20), (60, 30), 8)
    for number, rho in enumerate((0.3, 0.5, 0.8)):  # ellipse, parabola, hyperbola
        x = 30 + 25 * number
        ends = (x, 45.0), (x + 15.0, 45.0)
        sketch.conic(*ends, (x + 4, 62), rho)
        sketch.path(ends)
    bend = ecad.PathPoint(80, 15, "free", ahead=(5, 15))
    sketch.path([bend, (110, 20), (100, 12)], closed=True)
    sketch.path([(20, 10), (400, 300)], construction=True)
    return model, plate, sketch


def areas_in(path: Path) -> list[float]:
    """What a sketch gets from it, without saying in which unit it is."""
    sketch = ecad.new("Back").add_part("Back").add_sketch("Back")
    drawing = sketch.import_file(path)
    assert drawing.left_out == []
    return sorted(area.size for area in sketch.areas)


@pytest.mark.parametrize("ending", BOTH)
def test_a_sketch_comes_back_the_same(tmp_path: Path, ending: str):
    model, _, sketch = everything()
    path = model.export(tmp_path / f"out.{ending}", sketch)
    assert model.exported_size == (100, 60)
    assert model.exported_triangles is None
    assert areas_in(path) == pytest.approx(
        sorted(area.size for area in sketch.areas), abs=0.005
    )


@pytest.mark.parametrize("ending", BOTH)
def test_a_face_comes_out_with_its_holes(tmp_path: Path, ending: str):
    model, plate, sketch = everything()
    around = max(sketch.areas, key=lambda area: area.size)
    plate.extrude(sketch, 5, areas=[around])
    top = next(face for face in plate.faces if face.name.endswith("/top"))
    path = model.export(tmp_path / f"out.{ending}", top)
    assert model.exported_size == (100, 60)
    found = areas_in(path)
    assert max(found) == pytest.approx(top.area, abs=0.005)
    assert sum(found) == pytest.approx(6000, abs=0.005)


def test_true_curves_stay_true(tmp_path: Path):
    model, _, sketch = everything()
    drawn = ezdxf.readfile(model.export(tmp_path / "out.dxf", sketch))
    kinds = Counter(entity.dxftype() for entity in drawn.modelspace())
    assert kinds == {
        "LINE": 4 + 2 + 3 + 2,
        "CIRCLE": 1,
        "ARC": 2,
        "ELLIPSE": 1,
        "SPLINE": 3,
    }
    assert not drawn.audit().errors
    assert drawn.header["$INSUNITS"] == 4  # mm
    assert drawn.header["$EXTMIN"][:2] == pytest.approx((20, 10))
    text = model.export(tmp_path / "out.svg", sketch).read_text()
    [path] = re.findall(r' d="(.*?)"', text)
    count = Counter(re.findall("[A-Z]", path))
    assert count["L"] == kinds["LINE"]
    assert count["A"] == 4 + 2 * 2 + 2  # quarters
    assert count["M"] == count["Z"] == 7


def test_another_reader_finds_the_same_size(tmp_path: Path):
    model, _, sketch = everything()
    path = model.export(tmp_path / "Säge & Co.svg", sketch)
    assert 'width="100mm" height="60mm" viewBox="0 0 100 60"' in path.read_text("utf-8")
    [shape] = [it for it in SVG.parse(path).elements() if hasattr(it, "segments")]
    inch = 96 / 25.4
    assert shape.bbox() == pytest.approx((0, 0, 100 * inch, 60 * inch), abs=1e-3)


def test_nothing_about_the_computer_is_in_it(tmp_path: Path):
    model, _, sketch = everything()
    for ending in BOTH:
        text = model.export(tmp_path / f"out.{ending}", sketch).read_text()
        assert tmp_path.name not in text
        assert str(Path.home()) not in text


def triangle(tmp_path: Path, make: Callable[[Part], Face | Sketch]) -> list[complex]:
    model = ecad.new("Test")
    part = model.add_part("Wedge")
    sketch = part.add_sketch("Outline")
    sketch.path([(0, 0), (30, 0), (0, 10)], closed=True)
    part.extrude(sketch, 5)
    drawn = ezdxf.readfile(model.export(tmp_path / "out.dxf", make(part)))
    lines = [entity for entity in drawn.modelspace() if entity.dxftype() == "LINE"]
    ends = [at for line in lines for at in (line.dxf.start, line.dxf.end)]
    return [*{complex(round(at.x, 3), round(at.y, 3)) for at in ends}]


def handed(corners: list[complex]) -> bool:
    """Whether the short side is on the left, with the long one at the bottom."""
    square = next(
        at
        for at in corners
        if sorted(round(abs(at - it)) for it in corners) == [0, 10, 30]
    )
    long = next(at for at in corners if round(abs(at - square)) == 30) - square
    short = next(at for at in corners if round(abs(at - square)) == 10) - square
    return (short / long).imag > 0


def test_a_face_is_seen_from_outside(tmp_path: Path):
    def face(end: str) -> Callable[[Part], Face]:
        return lambda part: next(it for it in part.faces if it.name.endswith(end))

    assert handed(triangle(tmp_path, face("/top")))
    assert not handed(triangle(tmp_path, face("/bottom")))


def test_moving_a_part_does_not_turn_its_outline(tmp_path: Path):
    model = ecad.new("Test")
    part = model.add_part("Bar")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(40, 10)
    part.extrude(sketch, 5)
    part.turn(35, (1, 2, 3))
    top = next(it for it in part.faces if it.name.endswith("/top"))
    model.export(tmp_path / "out.svg", top)
    assert model.exported_size == (40, 10)


def oval(start: float = 0, end: float = 360) -> cad.Edge:
    leaning = cad.Plane((5, 3), x_dir=(2, 1), z_dir=(0, 0, 1))
    return cad.Edge.make_ellipse(20, 8, leaning, start, end)


def closed(edge: cad.Edge) -> cad.Face:
    return cad.Face(cad.Wire([edge, cad.Edge.make_line(edge @ 1, edge @ 0)]))


def wavy() -> cad.Edge:
    return cad.Edge.make_spline([(0, 0), (10, 9), (20, 2), (30, 12), (45, 0)])


@pytest.mark.parametrize(
    "make",
    [
        lambda: cad.Face(cad.Wire([oval()])),
        lambda: closed(oval(20, 250)),
        lambda: closed(oval(-50, 60)),
        lambda: closed(wavy()),
        # No format has this one, as it is beside a spline.
        lambda: cad.Face(cad.Wire(cad.Wire([oval()]).offset_2d(-2).edges())),
    ],
    ids=["ellipse", "most of one", "part of one", "spline", "beside an ellipse"],
)  # fmt: skip
@pytest.mark.parametrize("is_behind", [False, True])
def test_faces_with_other_curves(
    tmp_path: Path, make: Callable[[], cad.Face], is_behind: bool
):
    face = make()
    if is_behind:
        face = -face
    # Not flat on one of the usual planes either.
    face = cad.Pos(3, 4, 5) * cad.Rot(20, 30, 40) * face
    pieces = of_face(face)
    for name, data in (("a.svg", to_svg(pieces, "a")), ("a.dxf", to_dxf(pieces))):
        path = tmp_path / name
        path.write_bytes(data)
        assert max(areas_in(path)) == pytest.approx(area(face), abs=0.03)
    assert_box(pieces)


def assert_box(pieces: list[Piece]) -> None:
    many = [piece.at(n / 500) for piece in pieces for n in range(501)]
    wide, high = box_around(pieces).size
    xs, ys = [it.real for it in many], [it.imag for it in many]
    assert (max(xs) - min(xs), max(ys) - min(ys)) == pytest.approx(
        (wide, high), abs=1e-3
    )


def test_open_and_crossing_lines(tmp_path: Path):
    model = ecad.new("Test")
    sketch = model.add_part("Plate").add_sketch("Lines")
    sketch.path([(0, 0), (20, 0)])
    sketch.path([(20, 0), (20, 10), (0, 0)])
    sketch.path([(0, 0), (-10, 5)])
    sketch.path([(0, 0), (20, 0)])  # twice
    text = model.export(tmp_path / "out.svg", sketch).read_text()
    assert model.exported_size == (30, 10)
    assert text.count("L ") == 4
    level = model.add_part("Level").add_sketch("Level")
    level.path([(0, 0), (20, 0)])
    text = model.export(tmp_path / "out.svg", level).read_text()
    assert model.exported_size == (20, 0)
    assert 'viewBox="0 0 20 0.05"' in text  # or a program would show nothing


def test_what_cannot_be_exported(tmp_path: Path):
    model, plate, sketch = everything()
    path = tmp_path / "out.svg"
    with pytest.raises(ValueError, match="one sketch or one flat face"):
        model.export(path)
    with pytest.raises(ValueError, match="one sketch or one flat face"):
        model.export(path, [plate])
    with pytest.raises(ValueError, match="A sketch or a face goes in"):
        model.export(tmp_path / "out.step", sketch)
    with pytest.raises(ValueError, match="no fineness"):
        model.export(path, sketch, fineness="fine")
    with pytest.raises(ValueError, match="isn't in this model"):
        ecad.new("Other").export(path, sketch)
    empty = plate.add_sketch("Guides")
    empty.path([(0, 0), (5, 5)], construction=True)
    with pytest.raises(ValueError, match="Construction lines are left out"):
        model.export(path, empty)
    pin = model.add_part("Pin")
    round = pin.add_sketch("Round")
    round.circle(10)
    pin.extrude(round, 20)
    side = next(it for it in pin.faces if it.kind == "cylinder")
    with pytest.raises(ValueError, match="Only a flat face"):
        model.export(path, side)
    line = sketch.data.shapes[0]
    assert line.kind == "line"
    line.end = line.start
    with pytest.raises(ecad.BuildError, match='"Outline" has a problem') as caught:
        model.export(path, sketch)
    assert caught.value.problems
    assert not path.exists()


def test_a_curve_across_a_line_is_not_the_same_line(tmp_path: Path):
    """An S and a straight line can have the same ends, and the same middle."""
    model = ecad.new("Test")
    sketch = model.add_part("Sign").add_sketch("S")
    sketch.path([(0, 0), (40, 0)])
    start = ecad.PathPoint(0, 0, "free", ahead=(10, 20))
    sketch.path([start, ecad.PathPoint(40, 0, "free", behind=(-10, -20))])
    drawn = ezdxf.readfile(model.export(tmp_path / "out.dxf", sketch))
    kinds = sorted(entity.dxftype() for entity in drawn.modelspace())
    assert kinds == ["LINE", "SPLINE"]


def test_a_face_taken_before_a_later_step_is_as_it_is_now(tmp_path: Path):
    """The order of the faces changes with the cut, and so does this one."""
    model = ecad.new("Test")
    lid = model.add_part("Lid")
    sketch = lid.add_sketch("Outline")
    sketch.rectangle(60, 40)
    lid.extrude(sketch, 3)
    top = next(face for face in lid.faces if face.name.endswith("/top"))
    hole = lid.add_sketch("Hole")
    hole.circle(10, at=(20, 20))
    lid.cut(hole, 3)
    for _ in range(2):
        path = model.export(tmp_path / "out.svg", top)
        assert model.exported_size == (60, 40)
        assert len(areas_in(path)) == 2
    with pytest.raises(ValueError, match="isn't in this model"):
        ecad.new("Other").export(tmp_path / "other.svg", top)
