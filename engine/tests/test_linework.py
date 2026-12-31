"""DXF and SVG files, written here, are brought into sketches and used there."""

import io
import json
import math
from collections import Counter
from collections.abc import Callable
from dataclasses import asdict
from itertools import count
from pathlib import Path

import ezdxf
import pytest
from test_server import Browser, run

import everydaycad as ecad
from everydaycad import linework
from everydaycad.api import Model, Sketch
from everydaycad.helper import TookTooLong
from everydaycad.linework import Linework, NotRead, read_lines
from everydaycad.versions import compare

type Code = tuple[int, object]


def svg(body: str, head: str = 'width="200mm" height="100mm" viewBox="0 0 200 100"'):
    """1 is 1 mm in it, if nothing else is said."""
    names = 'xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/1999/xlink"'
    return f"<svg {names} {head}>{body}</svg>".encode()


def entity(kind: str, *codes: Code) -> list[Code]:
    # The only ones that have to say this.
    named = {"SPLINE": "AcDbSpline", "ARC": "AcDbCircle", "ELLIPSE": "AcDbEllipse"}
    named["LWPOLYLINE"] = "AcDbPolyline"
    more = [(100, "AcDbEntity"), (8, "0"), (100, named[kind])] if kind in named else []
    return [(0, kind), *(more or [(8, "0")]), *codes]


def line(x: float, y: float, to_x: float, to_y: float, z: float = 0) -> list[Code]:
    return entity("LINE", (10, x), (20, y), (30, 0), (11, to_x), (21, to_y), (31, z))


def circle(x: float, y: float, radius: float, *more: Code) -> list[Code]:
    return entity("CIRCLE", (10, x), (20, y), (30, 0), (40, radius), *more)


def dxf(*entities: list[Code], unit: int = 4, blocks: dict[str, list[Code]] = {}):  # noqa: B006
    """As text, and with only what a file has to have. Unit 4 is mm."""
    codes: list[Code] = [(0, "SECTION"), (2, "HEADER"), (9, "$ACADVER"), (1, "AC1015")]
    codes += [(9, "$INSUNITS"), (70, unit), (0, "ENDSEC"), (0, "SECTION")]
    codes.append((2, "BLOCKS"))
    for name, inside in blocks.items():
        codes += [(0, "BLOCK"), (8, "0"), (2, name), (70, 0), (10, 0), (20, 0), (30, 0)]
        codes += [*inside, (0, "ENDBLK"), (8, "0")]
    codes += [(0, "ENDSEC"), (0, "SECTION"), (2, "ENTITIES")]
    codes += [code for one in entities for code in one]
    codes += [(0, "ENDSEC"), (0, "EOF")]
    return "".join(f"{code}\n{value}\n" for code, value in codes).encode()


def kinds(lines: Linework) -> dict[str, int]:
    return dict(Counter(shape["kind"] for shape in lines.shapes))


def one_sketch() -> tuple[Model, Sketch]:
    model = ecad.new("drawn")
    return model, model.add_part("Plate").add_sketch("outline")


type Import = Callable[..., Sketch]


@pytest.fixture
def brought(tmp_path: Path) -> Import:
    def bring(data: bytes, name: str = "plate.svg", **settings: object) -> Sketch:
        path = tmp_path / name
        path.write_bytes(data)
        model, sketch = one_sketch()
        sketch.import_file(path, **settings)  # pyrefly: ignore
        assert not model.problems
        return sketch

    return bring


def areas(sketch: Sketch) -> list[float]:
    return sorted(area.size for area in sketch.areas)


# SVG


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        ('<rect x="10" y="10" width="40" height="20"/>', 800),
        ('<rect width="40" height="20" rx="5"/>', 800 - (4 - math.pi) * 25),
        ('<rect width="40" height="20" rx="8" ry="4"/>', 800 - (4 - math.pi) * 32),
        ('<circle cx="20" cy="20" r="10"/>', 100 * math.pi),
        ('<ellipse cx="20" cy="20" rx="10" ry="5"/>', 50 * math.pi),
        ('<polygon points="0,0 30,0 0,40"/>', 600),
        ('<path d="M0 0h10v10h-10z"/>', 100),
        ('<path d="M10-5l20 0 .5.5.5-.5 0 10-21 0z"/>', 210 - 0.25),
        ('<path d="M0 0 10 0 10 10 0 10Z"/>', 100),
        # Two half circles, with flags that nothing separates.
        ('<path d="M0 10a10 10 0 0120 0a10 10 0 01-20 0"/>', 100 * math.pi),
        # 2/3 of its box, as for every parabola.
        ('<path d="M0 0Q10 20 20 0Z"/>', 2 / 3 * 20 * 10),
        ('<path d="M0 0C0 20 20 20 20 0Z"/>', 240),
        # The transforms go from right to left: a circle of 10 by 5, turned and moved.
        (
            '<g transform="translate(50 50) rotate(30) scale(2 1)"><circle r="5"/></g>',
            50 * math.pi,
        ),
        ('<rect width="10" height="10" transform="matrix(1 0 .5 1 5 5)"/>', 100),
        ('<rect width="10" height="10" style="transform: scale(2)"/>', 400),
        (
            '<defs><symbol id="a" viewBox="0 0 10 10"><rect width="10" height="10"/>'
            '</symbol></defs><use x:href="#a" x="50" width="20" height="20"/>',
            400,
        ),
        ('<svg x="5" width="20" height="20" viewBox="0 0 2 2"><circle cx="1" cy="1" '
         'r="1"/></svg>', 100 * math.pi),
    ],
)  # fmt: skip
def test_the_area_of_an_svg_shape(brought: Import, body: str, expected: float):
    assert areas(brought(svg(body))) == pytest.approx([expected], rel=1e-4)


@pytest.mark.parametrize(
    ("head", "unit", "size"),
    [
        ('width="50mm" height="50mm" viewBox="0 0 100 100"', "mm", 5),
        ('width="1in" height="1in" viewBox="0 0 10 10"', "mm", 25.4),
        # It is fitted in, without changing its shape.
        ('width="100mm" height="10mm" viewBox="0 0 10 10"', "mm", 10),
        ('width="96" height="96"', None, 10),
        ('viewBox="0 0 10 10"', None, 10),
        ("", None, 10),
    ],
)
def test_the_unit_of_an_svg(head: str, unit: str | None, size: float):
    lines = read_lines("a.svg", svg('<rect width="10" height="10"/>', head))
    assert (lines.unit, lines.likely) == (unit, unit or "px")
    assert lines.size == pytest.approx((size, size))


def test_y_goes_up_and_the_middle_goes_to_0(brought: Import):
    sketch = brought(svg('<path d="M0 0H40V20z"/>'))
    at = sorted(point.at for point in sketch.data.points)
    assert at == [(-20, 10), (20, -10), (20, 10)]


def test_what_an_svg_has_that_a_sketch_cannot_hold(tmp_path: Path):
    body = """
      <style>.gone { display: none } .bare { fill: none }</style>
      <rect width="10" height="10"/><text>one</text><text>two</text><image/>
      <circle class="gone" r="5"/><path class="bare" d="M0 0h50"/>
      <use x:href="https://example.com/a.svg#b"/>
      <g clip-path="url(#c)"><rect x="20" width="10" height="10"/></g>
      <rect width="10" height="10"/>"""
    path = tmp_path / "all.svg"
    path.write_bytes(svg(body))
    _, sketch = one_sketch()
    with pytest.warns(UserWarning, match=r"all.svg: Left out: 2 texts, 1 picture"):
        drawing = sketch.import_file(path)
    assert drawing.left_out == [
        "Left out: 2 texts, 1 picture, 1 link to something that isn't in the file, "
        "2 hidden things, 4 shapes that are there more than once.",
        "1 thing is cut off by another shape in the file. Here all of it came in.",
    ]
    assert len(drawing.shapes) == 8


# DXF


def test_the_shapes_of_a_dxf():
    outline = entity(
        "LWPOLYLINE", (90, 4), (70, 1), (10, 0), (20, 0), (10, 20), (20, 0), (42, 1),
        (10, 20), (20, 10), (10, 0), (20, 10),
    )  # fmt: skip
    arc = entity("ARC", (10, 50), (20, 0), (30, 0), (40, 5),
                 (100, "AcDbArc"), (50, 0), (51, 180))  # fmt: skip
    oval = entity("ELLIPSE", (10, 80), (20, 0), (30, 0), (11, 10), (21, 0), (31, 0),
                  (40, 0.5), (41, 0), (42, math.tau))  # fmt: skip
    spline = entity("SPLINE", (70, 8), (71, 3), (72, 8), (73, 4),
                    *((40, knot) for knot in (0, 0, 0, 0, 1, 1, 1, 1)),
                    (10, 100), (20, 0), (30, 0), (10, 100), (20, 20), (30, 0),
                    (10, 120), (20, 20), (30, 0),
                    (10, 120), (20, 0), (30, 0))  # fmt: skip
    data = dxf(outline, arc, line(45, 0, 55, 0), oval, spline, line(100, 0, 120, 0))
    lines = read_lines("all.dxf", data)
    assert kinds(lines) == {"line": 5, "arc": 2, "conic": 4, "curve": 1}
    assert (lines.unit, lines.keeps_place, lines.warnings) == ("mm", True, [])
    model, sketch = one_sketch()
    linework.add_lines(sketch.data, lines, 1, (0, 0), sketch._new_id)
    assert not model.problems
    pi = math.pi
    assert areas(sketch) == pytest.approx(
        sorted([200 + 12.5 * pi, 12.5 * pi, 50 * pi, 240]), rel=1e-4
    )


def test_a_smooth_spline_with_weights_stays_near(brought: Import):
    """A circle of three pieces of a third, as most programs write it."""
    half, high = 0.5, math.sqrt(3) / 2
    places = [(1, 0), (1, 2 * high), (-half, high), (-2, 0), (-half, -high),
              (1, -2 * high), (1, 0)]  # fmt: skip
    codes: list[Code] = [(70, 12), (71, 2), (72, 10), (73, 7)]
    codes += [(40, knot) for knot in (0, 0, 0, 1, 1, 2, 2, 3, 3, 3)]
    codes += [(41, weight) for weight in (1, half, 1, half, 1, half, 1)]
    for x, y in places:
        codes += [(10, x * 30), (20, y * 30), (30, 0)]
    sketch = brought(dxf(entity("SPLINE", *codes)), "round.dxf")
    assert {shape.kind for shape in sketch.data.shapes} == {"conic"}
    assert areas(sketch) == pytest.approx([900 * math.pi], rel=1e-6)


@pytest.mark.parametrize(
    ("unit", "says", "size"), [(4, "mm", 10), (1, "in", 254), (5, "cm", 100)]
)
def test_the_unit_of_a_dxf(brought: Import, unit: int, says: str, size: float):
    data = dxf(line(0, 0, 10, 0), unit=unit)
    assert read_lines("a.dxf", data).unit == says
    with pytest.warns(UserWarning, match="2 ends meet nothing"):
        sketch = brought(data, "a.dxf")
    assert sorted(point.at for point in sketch.data.points) == [(0, 0), (size, 0)]


def test_blocks_come_in_turned_and_scaled(brought: Import):
    insert = entity(
        "INSERT", (2, "HOLE"), (10, 40), (20, 0), (41, 2), (42, 1), (50, 90)
    )
    mirrored = entity("INSERT", (2, "HOLE"), (10, 80), (20, 0), (41, -1))
    data = dxf(insert, mirrored, blocks={"HOLE": circle(5, 0, 3)})
    sketch = brought(data, "b.dxf")
    assert areas(sketch) == pytest.approx([9 * math.pi, 18 * math.pi], rel=1e-4)
    [round] = [it for it in sketch.data.shapes if it.kind == "circle"]
    assert sketch.data.points[-1].id == round.center
    assert sketch.data.points[-1].at == (75, 0)


def test_what_a_dxf_has_that_a_sketch_cannot_hold():
    deep = {
        f"B{n}": [*entity("INSERT", (2, f"B{n + 1}"), (10, 0), (20, 0))]
        for n in range(30)
    }
    data = dxf(
        circle(0, 0, 5),
        entity("TEXT", (10, 0), (20, 0), (40, 1), (1, "hello")),
        entity("3DFACE", *((n, 1) for n in (10, 20, 30, 11, 21, 31, 12, 22, 32))),
        line(0, 0, 10, 10, z=10),
        entity("INSERT", (2, "B0"), (10, 0), (20, 0)),
        entity("INSERT", (2, "nowhere"), (10, 0), (20, 0)),
        entity("SOMETHINGNEW"),
        blocks=deep,
    )
    lines = read_lines("a.dxf", data)
    assert kinds(lines) == {"circle": 1}
    [said] = lines.warnings
    for words in ("1 text", "1 solid or surface", "1 line that doesn't lie flat",
                  "1 block too deep inside others", "2 links to things"):  # fmt: skip
        assert words in said


def test_far_from_0_it_goes_to_the_middle(brought: Import):
    data = dxf(circle(500_000, 300_000, 5))
    with pytest.warns(UserWarning, match="far away from 0, 0"):
        sketch = brought(data, "map.dxf")
    assert [point.at for point in sketch.data.points] == [(0, 0)]


# Ends and doubles


def test_ends_that_all_but_meet_are_joined():
    gap = 0.0005  # of 10
    lines = read_lines("a.dxf", dxf(line(0, 0, 10, 0), line(10, gap, 5, 8),
                                    line(5, 8, gap, 0)))  # fmt: skip
    assert (len(lines.points), lines.warnings) == (3, [])
    lines = read_lines("a.dxf", dxf(line(0, 0, 10, 0), line(10, 0.1, 5, 8)))
    assert len(lines.points) == 4


def test_the_same_line_comes_in_once():
    lines = read_lines("a.dxf", dxf(line(0, 0, 10, 0), line(10, 0, 0, 0)))
    assert kinds(lines) == {"line": 1}
    assert lines.warnings[0] == "Left out: 1 shape that is there twice."
    # Both start at the corner of the first one, a bit to either side of it.
    off = 0.09
    corner = line(0, 0, 0, 1000)
    pair = line(-off, 0, 10, 0), line(off, 0, 10, 0)
    lines = read_lines("a.dxf", dxf(corner, *pair))
    assert kinds(lines) == {"line": 2}


S: list[tuple[float, float]] = [(0, 0), (10, 20), (30, -20), (40, 0)]
"""A curve that crosses the straight line between its ends in the middle."""


def bent(places: list[tuple[float, float]]) -> list[Code]:
    knots: list[Code] = [(40, knot) for knot in (0, 0, 0, 0, 1, 1, 1, 1)]
    codes: list[Code] = [(70, 8), (71, 3), (72, 8), (73, 4), (74, 0), *knots]
    for x, y in places:
        codes += [(10, x), (20, y), (30, 0)]
    return entity("SPLINE", *codes)


def test_a_curve_across_a_line_with_its_ends_comes_in_from_a_dxf():
    both = [line(0, 0, 40, 0), bent(S)]
    lines = read_lines("a.dxf", dxf(*both))
    assert (kinds(lines), lines.warnings) == ({"line": 1, "curve": 1}, [])
    # Its mirror image has the same ends and the same middle too.
    lines = read_lines("a.dxf", dxf(*both, bent([(x, -y) for x, y in S])))
    assert (kinds(lines), lines.warnings) == ({"line": 1, "curve": 2}, [])
    lines = read_lines("a.dxf", dxf(*both, bent(S), bent(S[::-1])))
    assert kinds(lines) == {"line": 1, "curve": 1}
    assert lines.warnings == ["Left out: 2 shapes that are there more than once."]


def test_a_curve_across_a_line_with_its_ends_comes_in_from_an_svg():
    both = '<path d="M0 0H40"/><path d="M0 0C10 20 30-20 40 0"/>'
    lines = read_lines("a.svg", svg(both))
    assert (kinds(lines), lines.warnings) == ({"line": 1, "curve": 1}, [])
    again = '<path d="M0 0C10 20 30-20 40 0"/><path d="M40 0C30-20 10 20 0 0"/>'
    lines = read_lines("a.svg", svg(both + again))
    assert kinds(lines) == {"line": 1, "curve": 1}
    assert lines.warnings == ["Left out: 2 shapes that are there more than once."]


def test_an_arc_and_a_curve_along_it_are_the_same():
    k = 0.5522847498  # how far the handles go for a quarter of a circle
    arc = '<path d="M10 0A10 10 0 0 1 0 10"/>'
    curve = f'<path d="M0 10C{10 * k} 10 10 {10 * k} 10 0"/>'
    lines = read_lines("a.svg", svg(arc + curve))
    assert kinds(lines) == {"arc": 1}
    assert lines.warnings[0] == "Left out: 1 shape that is there twice."


# Files that are no good


def test_files_that_cannot_be_used():
    entities = "<!DOCTYPE svg [{}]>"
    elsewhere = '<!ENTITY a SYSTEM "file:///c:/windows/win.ini">'
    bomb = '<!ENTITY a "aaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">'
    loop = '<g id="a"><use x:href="#a"/><use x:href="#a"/></g>'
    whole = dxf(circle(0, 0, 5))
    many = "".join(f'<circle cx="{n}" r="5"/>' for n in range(3001))
    # 10 levels of ten copies each.
    copies = "".join(
        f'<g id="g{n}">{f"""<use x="1" x:href="#g{n - 1}"/>""" * 10}</g>'
        for n in range(1, 10)
    )
    copies = f'<defs><circle id="g0" r="1"/>{copies}</defs><use x:href="#g9"/>'
    for name, data, why in (
        ("a.svg", entities.format(elsewhere).encode() + svg("&a;"), "entities"),
        ("a.svg", entities.format(bomb).encode() + svg("&b;"), "entities"),
        ("a.svg", svg(loop), "deep"),
        ("a.svg", svg("<g>" * 200 + "</g>" * 200), "deep"),
        ("a.svg", svg(many), "many"),
        ("a.svg", svg(copies), "many"),
        ("a.svg", svg("")[:40], "unreadable"),
        ("a.svg", b"<html></html>", "not_svg"),
        ("a.svg", b" ", "empty"),
        ("a.svg", bytes(range(256)), "unreadable"),
        ("a.dxf", b"hello", "not_dxf"),
        ("a.dxf", b"AC1032" + bytes(50), "dwg"),
        ("a.dxf", whole[: len(whole) // 2], "unreadable"),
        ("a.dxf", dxf(), "nothing"),
        ("a.dxf", b"0" * (linework.BIGGEST + 1), "size"),
    ):
        with pytest.raises(NotRead) as caught:
            read_lines(name, data)
        assert str(caught.value) == linework.WHY[why], (name, data[:80])


def test_a_file_without_lines_says_what_is_in_it():
    with pytest.raises(NotRead, match=r"no lines in that .* Left out: 1 text\."):
        read_lines("a.svg", svg("<text>hi</text>"))


def test_a_file_that_takes_too_long(monkeypatch: pytest.MonkeyPatch):
    def slow(*_: object):
        raise TookTooLong

    monkeypatch.setattr(linework._helper, "ask", slow)
    with pytest.raises(NotRead, match="takes more than 30 seconds"):
        read_lines("a.svg", svg("<circle r='1'/>"))


# From Python

PLATE = svg('<rect width="40" height="20"/><circle cx="10" cy="10" r="3"/>')


def test_the_size_has_to_be_known(brought: Import):
    plain = svg('<rect width="96" height="48"/>', "")
    with pytest.raises(ValueError, match=r"only that it is 96 by 48 .* unit=\"px\""):
        brought(plain)
    for settings, size in (
        ({"unit": "px"}, 25.4),
        ({"unit": "mm"}, 96),
        ({"width": 10}, 10),
        ({"height": 10}, 20),
    ):
        xs = [point.at[0] for point in brought(plain, **settings).data.points]
        assert max(xs) - min(xs) == pytest.approx(size)
    with pytest.raises(ValueError, match="only one of"):
        brought(plain, width=1, height=2)
    with pytest.raises(ValueError, match=r"between 0\.1 mm and 1 km"):
        brought(plain, width=0.01)


def test_it_is_one_piece_until_it_is_let_go(brought: Import):
    sketch = brought(PLATE, at=(100, 0))
    model = sketch._model
    assert list(sketch.drawings) == ["plate"]
    [l1, *_] = sketch.drawings["plate"]
    before = {point.id: point.at for point in sketch.data.points}
    sketch.move(l1, (5, 7))
    moved = {point.id: point.at for point in sketch.data.points}
    assert moved == {id: pytest.approx((x + 5, y + 7)) for id, (x, y) in before.items()}
    sketch.let_go("plate")
    assert not list(sketch.drawings)
    sketch.move(l1, (0, 3))
    after = {point.id: point.at for point in sketch.data.points}
    assert sum(after[id] != pytest.approx(at) for id, at in moved.items()) == 2
    assert not model.problems


def test_a_size_holds_the_drawing_in_place(brought: Import):
    sketch = brought(PLATE)
    side = sketch.drawings["plate"][0]
    [hole] = [it for it in sketch.data.shapes if it.kind == "circle"]
    x, y = next(p.at for p in sketch.data.points if p.id == hole.center)
    assert (x, y) == (-10, 0)
    sketch.dimension("origin", hole.center, value=30)
    model = sketch._model
    assert not model.problems
    # The size of the plate itself can't change while it is held.
    with pytest.raises(ValueError, match=r"held as one piece\. Let go of it first"):
        sketch.dimension(side, value=50)
    sketch.let_go("plate")
    sketch.dimension(side, value=50)
    assert not model.problems


def test_a_known_length_sets_the_size(brought: Import):
    sketch = brought(PLATE)
    sketch.scale_drawing("plate", (-20, 0), (20, 0), 80)
    assert areas(sketch) == pytest.approx([36 * math.pi, 3200 - 36 * math.pi], rel=1e-4)
    with pytest.raises(ValueError, match="Two different places"):
        sketch.scale_drawing("plate", (0, 0), (0, 0), 80)


def test_extruding_a_drawing(brought: Import):
    sketch = brought(PLATE)
    plate = max(sketch.areas, key=lambda area: area.size)
    part = sketch._model.parts["plate"]
    part.extrude(sketch, 5, areas=[plate])
    assert part.volume == pytest.approx((800 - 9 * math.pi) * 5, rel=1e-3)


def test_a_second_drawing_gets_its_own_name(brought: Import, tmp_path: Path):
    sketch = brought(PLATE)
    drawing = sketch.import_file(tmp_path / "plate.svg", at=(100, 0))
    assert drawing.size == pytest.approx((40, 20))
    assert len(sketch.drawings) == 2
    ids = Counter(it.id for it in (*sketch.data.points, *sketch.data.shapes))
    assert max(ids.values()) == 1


def test_a_broken_file_changes_nothing(tmp_path: Path):
    path = tmp_path / "a.svg"
    path.write_bytes(b"<svg")
    model, sketch = one_sketch()
    before = model.file.model_dump_json()
    with pytest.raises(NotRead):
        sketch.import_file(path)
    assert model.file.model_dump_json() == before


def test_letting_go_is_one_sentence(brought: Import, tmp_path: Path):
    sketch = brought(PLATE)
    path = tmp_path / "plate.ecad.json"
    sketch._model.save(path)
    old = ecad.open(path)
    sketch.let_go("plate")
    [change] = compare(old, sketch._model)
    assert str(change) == (
        '4 lines and 1 circle in sketch "outline" are no longer held as one piece in '
        'drawing "plate".'
    )


def test_a_part_takes_only_steps(tmp_path: Path):
    path = tmp_path / "a.svg"
    path.write_bytes(PLATE)
    with pytest.raises(ValueError, match="A drawing goes into a sketch"):
        ecad.new("x").import_file(path)


def test_hundreds_of_shapes_come_in_and_move(brought: Import):
    holes = count()
    body = "".join(
        f'<circle cx="{next(holes) % 20 * 10 + 5}" cy="{row * 5 + 3}" r="1.5"/>'
        for row in range(15)
        for _ in range(20)
    )
    sketch = brought(svg(f'<rect width="200" height="80"/>{body}'))
    first = sketch.drawings["plate"][0]
    sketch.move(first, (10, 0))
    assert not sketch._model.problems
    assert len(sketch.data.shapes) == 304


def test_the_server_reads_it_and_keeps_nothing(tmp_path: Path):
    async def test(browser: Browser) -> None:
        url, post = f"{browser.address}/drawings", browser.session.post
        ours = {"Origin": browser.address}
        reply = await post(url, params={"name": "Plate.SVG"}, data=PLATE, headers=ours)
        found = await reply.json()
        assert reply.status == 200, found
        assert found == json.loads(json.dumps(asdict(read_lines("Plate.SVG", PLATE))))
        assert not (tmp_path / "imports").exists()
        for name, sent, why in (
            ("a.svg", b"<svg", "broken"),
            ("a.step", PLATE, "Only DXF and SVG"),
            ("a.svg", b" " * (linework.BIGGEST + 1), "20 MB"),
        ):
            reply = await post(url, params={"name": name}, data=sent, headers=ours)
            assert reply.status == 400 and why in await reply.text()
        for origin in ("http://evil.example", "null"):
            reply = await post(
                url, params={"name": "a.svg"}, data=PLATE, headers={"Origin": origin}
            )
            assert reply.status == 403

    run(tmp_path, test)


@pytest.mark.parametrize(
    "root", ['stroke="black"', 'style="stroke:red"', 'class="ink"'], ids=str
)
def test_styles_of_the_whole_svg_count(root: str):
    inside = '<style>.ink{stroke:#000}</style><path fill="none" d="M2 2H20V20Z"/>'
    lines = read_lines(
        "icon.svg",
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" {root}>'
        f"{inside}</svg>".encode(),
    )
    assert len(lines.shapes) == 3 and not lines.warnings


def svg_of(inside: str) -> linework.Linework:
    return read_lines(
        "it.svg",
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
        f"{inside}</svg>".encode(),
    )


@pytest.mark.parametrize(
    ("inside", "count", "said"),
    [
        ('<path d="M0 0H9" marker-end="url(#a)" stroke="red"/>', 1, "arrowheads"),
        ('<g mask="url(#m)"><path d="M0 0H9V9"/></g>', 2, "cut off"),
        ('<svg width="20" height="20"><path d="M0 0H90V9"/></svg>', 2, "cut off"),
        ("<style>g .h{display:none}</style><path d='M0 0H9V9'/>", 2, "style"),
        ("<style>@media print{.h{display:none}}</style><path d='M0 0H9V9'/>", 2, "sty"),
        ('<path style="transform:translate3d(1px,2px,0)" d="M0 0H9V9"/>', 2, "wrong"),
    ],
)
def test_what_an_svg_does_that_is_not_done_here_is_said(
    inside: str, count: int, said: str
):
    lines = svg_of(inside)
    assert len(lines.shapes) == count
    said_too = [it for it in lines.warnings if "ends meet nothing" not in it]
    assert [said in it for it in said_too] == [True]


@pytest.mark.parametrize(
    "inside",
    [
        # Rounding leaves a line of no length at the end of the first one.
        '<path d="m 0.1,0.2 0.1,0 0.1,0.3 -0.2,-0.3 z"/>',
        '<polygon points="0,0 10,0 10,10 0,0"/>',
        "<style>path.k{display:none} path.l{stroke:red}</style>"
        '<path class="k" d="M0 0H50"/><path class="l" fill="none" d="M0 0H9V9Z"/>',
    ],
)
def test_nothing_is_said_about_an_ordinary_outline(inside: str):
    lines = svg_of(inside)
    assert len(lines.shapes) == 3
    assert not [it for it in lines.warnings if "hidden" not in it]


def test_transforms_as_styles_write_them():
    lines = svg_of(
        '<path style="transform: translateX(1in) scaleY(2)" d="M0 0V10H9Z"/>'
    )
    assert not lines.warnings
    assert lines.box == pytest.approx((96, -20, 105, 0))


def test_a_curve_that_runs_past_its_ends_and_a_circle_squeezed_flat():
    [shape] = svg_of('<path d="M0 0C-50 0 150 0 100 0"/>').shapes
    assert shape["kind"] == "curve"
    flat = svg_of('<circle transform="scale(1,0)" cx="50" cy="9" r="20"/>')
    assert [it["kind"] for it in flat.shapes] == ["line"]
    assert flat.size == pytest.approx((40, 0))


@pytest.mark.parametrize("end", [6.28319, 6.283185, math.tau, 6.28318531])
def test_a_whole_ellipse_with_a_rounded_end(end: float):
    drawing = ezdxf.new()
    drawing.modelspace().add_ellipse((0, 0), (10, 0), 0.5, 0, end)
    file = io.StringIO()
    drawing.write(file)
    lines = read_lines("oval.dxf", file.getvalue().encode())
    assert [it["kind"] for it in lines.shapes] == ["conic"] * 4
    assert not lines.warnings


def test_scaling_is_refused_where_a_size_holds_it(tmp_path: Path):
    sketch = ecad.new("Plate").add_sketch("Outline")
    path = tmp_path / "plate.svg"
    path.write_bytes(PLATE)
    drawing = sketch.import_file(path)
    line = next(it.id for it in sketch.data.shapes if it.kind == "line")
    sketch.dimension(line)
    before = sketch.data.model_copy(deep=True)
    with pytest.raises(ecad.SketchError, match="held as one piece"):
        sketch.scale_drawing(drawing.name, (0, 0), (1, 0), 2)
    assert sketch.data == before


def test_two_people_who_import_other_files_with_one_name(tmp_path: Path):
    file = tmp_path / "both.ecad.json"
    model = ecad.new("Both")
    model.add_sketch("Outline")
    model.save(file)
    ours, theirs = ecad.open(file), ecad.open(file)
    for each, d in ((theirs, "M0 0H30V20Z"), (ours, "M0 0H50V10H9Z")):
        path = tmp_path / "gasket.svg"
        path.write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" width="60mm" viewBox="0 0 60 60">'
            f'<path d="{d}"/></svg>'
        )
        each.sketches["outline"].import_file(path)
    theirs.save()
    with pytest.warns(UserWarning, match='yours is called "gasket 2"'):
        ours.save()
    found = ecad.open(file).sketches["outline"].drawings
    assert {name: len(shapes) for name, shapes in found.items()} == {
        "gasket": 3,
        "gasket 2": 4,
    }


def test_two_drawings_with_a_point_together_move_together():
    model = ecad.new("Two")
    sketch = model.add_sketch("Outline")
    sketch.path([(0, 0), (10, 0), (10, 9), (0, 9)])
    for shape, name in zip(sketch.data.shapes, "abb", strict=True):
        shape.drawing = name
    first = sketch.data.shapes[0].id
    before = [point.at for point in sketch.data.points]
    sketch.move(first, by=(5, 0))
    after = [point.at for point in sketch.data.points]
    assert after == [(x + 5, y) for x, y in before]
