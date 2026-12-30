"""STEP files, made here, are imported, built on, and swapped for newer ones."""

import asyncio
import json
import math
import re
import shutil
from collections.abc import Callable, Sequence
from pathlib import Path

import pytest
from aiohttp import ClientWebSocketResponse
from build123d import (
    Align,
    Box,
    Color,
    Compound,
    Cone,
    Cylinder,
    Face,
    GeomType,
    Location,
    Pos,
    Shape,
    Solid,
    Sphere,
    export_step,
    fillet,
)
from nanocct.STEPCAFControl import STEPCAFControl_Writer
from nanocct.STEPControl import STEPControl_StepModelType
from nanocct.TCollection import TCollection_ExtendedString
from nanocct.TDocStd import TDocStd_Document
from nanocct.XCAFApp import XCAFApp_Application
from nanocct.XCAFDoc import XCAFDoc_DocumentTool
from test_exporting import machine
from test_server import NAME, Browser, Message, run, shapes, strange_engine, text

import everydaycad as ecad
from everydaycad import format, importing, imports, reading, worker
from everydaycad.api import Import, Model, Part
from everydaycad.helper import TookTooLong
from everydaycad.imports import ImportFiles, NotImported
from everydaycad.measure import volume
from everydaycad.memory import Memory
from everydaycad.rebuild import Outdated, rebuild
from everydaycad.versions import compare

type Make = Callable[..., Path]


def block(
    height: float = 10, hole: float = 6, at: tuple[float, float] = (8, 5)
) -> Solid:
    """40 by 20, with its corner at the origin and one hole through it."""
    corner = (Align.MIN, Align.MIN, Align.MIN)
    shape = Box(40, 20, height, align=corner)
    shape -= Pos(*at, 0) * Cylinder(hole / 2, height * 3)
    return shape.solid()


@pytest.fixture
def make(tmp_path: Path) -> Make:
    """Writes a STEP file, as another program would."""

    def write(name: str, *shapes: Shape, labels: Sequence[str] = ()) -> Path:
        for shape, label in zip(shapes, labels, strict=False):
            shape.label = label
        path = tmp_path / "elsewhere" / f"{name}.step"
        path.parent.mkdir(exist_ok=True)
        whole = shapes[0] if len(shapes) == 1 else Compound(children=list(shapes))
        export_step(whole, path)
        return path

    return write


def imported(path: Path) -> tuple[Model, Part]:
    model = ecad.new("Test")
    [part] = model.import_file(path)
    return model, part


def step_of(model: Model, part: Part) -> Import:
    return next(it for it in model.imports.values() if it.data.part == part.id)


def boss_on(part: Part, face: str, at: tuple[float, float] = (0, 0)) -> None:
    sketch = part.add_sketch("Boss outline", on=face)
    sketch.circle(3, at=at)
    part.extrude(sketch, 5, name="Boss")


# What comes in


def test_a_solid_becomes_a_part(make: Make):
    model, part = imported(make("Motor mount", block()))
    assert (part.id, part.name) == ("motor-mount", "Motor mount")
    assert part.size == (40, 20, 10)
    assert part.volume == pytest.approx(8000 - 90 * math.pi)
    step = step_of(model, part)
    assert step.file.startswith("motor-mount-") and step.file.endswith(".step")
    assert step.solids == [step.solid]
    assert not model.problems and not step.is_missing


def test_names_colors_and_places(make: Make):
    arm = block().moved(Location((100, 0, 0), (0, 0, 90)))
    arm.color = Color(1, 0, 0)
    path = make("both", block(), arm, labels=["Base plate", "Arm"])
    model = ecad.new("Test")
    base, turned = model.import_file(path)
    assert (base.name, turned.name) == ("Base plate", "Arm")
    assert (base.material, turned.material) == ("plain", "red")
    assert model.materials["red"].color == "#ff0000"
    box = turned.solid.bounding_box()
    assert pytest.approx((80, 100)) == (box.min.X, box.max.X)


INCH = """( CONVERSION_BASED_UNIT('INCH',#9001) LENGTH_UNIT() NAMED_UNIT(#9002) );
#9001 = LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#9003);
#9002 = DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);
#9003 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );"""


def test_an_inch_file_has_the_right_size(make: Make):
    # build123d says millimetres whatever unit it is given, so this says it itself.
    path = make("inch", Pos(3, 0, 0) * Box(1, 2, 1))
    mm = "( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );"
    text = path.read_text()
    unit, others = INCH.split("\n", 1)
    text = text.replace(mm, unit).replace("DATA;\n", f"DATA;\n{others}\n", 1)
    assert "'INCH'" in text and "#9003 =" in text
    path.write_text(text)
    _, part = imported(path)
    assert part.size == pytest.approx((25.4, 50.8, 25.4))
    assert pytest.approx(3 * 25.4) == part.solid.center().X


def test_solids_with_one_name_are_told_apart_by_place(make: Make):
    screws = [Pos(x, 0, 0) * Cylinder(2, 10) for x in (0, 30)]
    path = make("screws", *screws, labels=["Screw", "Screw"])
    model = ecad.new("Test")
    assert [part.name for part in model.import_file(path)] == ["Screw", "Screw"]
    solids = [step.solid for step in model.imports.values()]
    assert solids == ["Screw at 0 0 0", "Screw at 30 0 0"]


def test_what_everydaycad_exports_comes_back_the_same(tmp_path: Path):
    before = machine()
    path = tmp_path / "machine.step"
    before.export(path)
    after = ecad.new("Back")
    after.import_file(path)
    old = [part for part in before.parts.values() if part.id in before.rebuild().parts]
    assert [part.name for part in after.parts.values()] == [part.name for part in old]
    for was, now in zip(old, after.parts.values(), strict=True):
        [a, b] = before.materials[was.material], after.materials[now.material]
        assert a.name == b.name
        assert b.color == (a.shaded_color or a.color)
        assert now.volume == pytest.approx(was.volume)
        a, b = was.solid.bounding_box(), now.solid.bounding_box()
        assert tuple(b.min) == pytest.approx(tuple(a.min), abs=1e-5)
        assert tuple(b.max) == pytest.approx(tuple(a.max), abs=1e-5)
    assert not after.problems


def test_faces_are_called_what_they_are(make: Make):
    shape = Box(40, 40, 20) + Pos(0, 0, 10) * Cylinder(8, 20)
    shape = fillet(shape.edges().filter_by(GeomType.CIRCLE), 2)
    down = (Align.CENTER, Align.CENTER, Align.MAX)
    shape -= Pos(12, 12, 0) * Cylinder(2, 20)
    shape -= Pos(12, 12, 10) * Cone(2, 5, 4, align=down)
    shape -= Pos(-20, -20, 10) * Sphere(5)
    _, part = imported(make("odd", shape.solid()))
    names = {face.name.removeprefix("odd/") for face in part.faces}
    assert {
        *("flat z 10", "flat -z -10", "flat x 20", "round z 0 0 d 16"),
        *("hole z 12 12 d 4", "inner ball -20 -20 10 d 10"),
    } <= names
    assert {name.split()[0] for name in names} == {
        *("flat", "round", "hole", "inner", "ring")
    }


# Building on it


def test_everything_works_on_its_faces(make: Make, tmp_path: Path):
    model, part = imported(make("block", block()))
    boss_on(part, "block/flat z 10", at=(30, 10))
    part.fillet("block/flat x 40 & block/flat z 10", 1, name="Soft")
    part.hole(part.face("block/flat z 10"), (20, 10), 5, name="Bore")
    other = model.add_part("Lid")
    lid = other.add_sketch("Lid outline", on="XY")
    lid.circle(4, at=(30, -10))
    other.extrude(lid, up_to=part.face("block/flat z 10"), name="Lid")
    part.add_axis("Hole", "block/hole z 8 5 d 6")
    assert not model.problems
    assert other.size[2] == pytest.approx(10)
    top, bottom = part.face("block/flat z 10"), part.face("block/flat -z 0")
    assert ecad.distance(top, bottom) == pytest.approx(10)
    assert part.face("block/hole z 8 5 d 6").radius == pytest.approx(3)
    assert model.picture(tmp_path / "cut.png", cut={"y": 10}).is_file()


def test_faces_that_nothing_tells_apart_still_have_a_name(make: Make):
    # The teeth of a comb all end alike.
    comb = Box(90, 10, 5, align=(Align.MIN, Align.MIN, Align.MIN))
    for x in (10, 40, 70):
        comb += Pos(x, 5, 5) * Cylinder(3, 5, align=(Align.CENTER,) * 2 + (Align.MIN,))
    _, part = imported(make("comb", comb.solid()))
    assert all(face.lasting for face in _found(part).faces)
    assert all(edge.lasting for edge in _found(part).edges)
    tops = [face for face in part.faces if "flat z 10" in face.name]
    assert len(tops) == 3


def test_edges_keep_the_longer_names_that_older_files_use(make: Make):
    # A round housing meets both halves of its plate, and an edge can say which half.
    # Before that, the place was in the name.
    plate = Box(60, 20, 4, align=(Align.MIN, Align.MIN, Align.MIN))
    plate += Pos(30, 10, -10) * Cylinder(
        15, 30, align=(Align.CENTER,) * 2 + (Align.MIN,)
    )
    _, part = imported(make("plate", plate.solid()))
    lines = ("18.82 0 2", "41.18 0 2", "18.82 20 2", "41.18 20 2")
    for at in lines:
        edge = part.edge(f"plate/edge at {at} size 4")
        assert edge.lasting
        assert edge.length == pytest.approx(4)


def _found(part: Part):
    from everydaycad.shapes import find_shapes

    return find_shapes(part._model.rebuild().parts[part.id])


# A newer version


def test_what_stays_on_its_surface_keeps_its_name(make: Make):
    model, part = imported(make("block", block()))
    boss_on(part, "block/flat z 10", at=(30, 10))
    bigger = block() - Pos(20, 10, 0) * Cylinder(2, 50)
    done = model.update_import(part, make("block", bigger.solid()))
    assert (done.parts, done.added, done.lost) == (["block"], [], [])
    assert not done.broken and not model.problems
    assert part.volume == pytest.approx(volume(bigger) + 5 * math.pi * 2.25)


def test_a_face_that_moved_is_flagged_and_not_guessed(make: Make):
    model, part = imported(make("block", block()))
    boss_on(part, "block/flat z 10")
    done = model.update_import(part, make("block", block(height=12)))
    problem, _ = done.broken  # and the extrude of that sketch
    assert problem.where == "documents/test/steps/boss-outline/on"
    names = [choice.name for choice in problem.choices]
    assert "block/flat z 12" in names
    model.sketches["boss-outline"].put_on("block/flat z 12")
    assert not model.problems


def test_a_hole_of_another_size_is_another_face(make: Make):
    model, part = imported(make("block", block()))
    axis = part.add_axis("Bolt line", along="block/hole z 8 5 d 6")
    done = model.update_import(part, make("block", block(hole=7)))
    assert {it.where.split("/")[3] for it in done.broken} == {axis.id}


def test_solids_come_and_go(make: Make):
    first = make("kit", block(), Sphere(5), labels=["Block", "Knob"])
    model = ecad.new("Test")
    base, knob = model.import_file(first)
    base.rename("Main block")
    base.move((5, 0, 0))
    second = make(
        "kit", block(12), Pos(0, 50, 0) * Box(9, 9, 9), labels=["Block", "Leg"]
    )
    done = model.update_import(base, second)
    assert (done.parts, done.added, done.lost) == (["block"], ["leg"], ["knob"])
    assert (base.name, base.moved, base.size[2]) == ("Main block", (5, 0, 0), 12)
    [problem] = model.problems
    assert problem.where == "documents/test/steps/knob/solid"
    assert "There is: Block, Leg." in problem.message
    step = step_of(model, knob)
    with pytest.raises(ecad.NotFound, match="There is: Block, Leg"):
        step.solid = "Knob"
    step.solid = "Leg"
    assert not model.problems


def test_a_solid_that_was_deleted_here_stays_away(make: Make):
    model = ecad.new("Test")
    base, knob = model.import_file(
        make("kit", block(), Sphere(5), labels=["Block", "Knob"])
    )
    knob.remove("remove")
    newer = make("kit", block(12), Sphere(6), labels=["Block", "Knob"])
    assert model.update_import(base, newer).added == []


def test_a_new_name_can_be_given_for_a_solid(make: Make):
    model = ecad.new("Test")
    base, knob = model.import_file(
        make("kit", block(), Sphere(5), labels=["Block", "Knob"])
    )
    newer = make("kit", block(), Sphere(6), labels=["Block", "Handle"])
    with pytest.raises(ecad.NotFound, match='no "Grip"'):
        model.update_import(base, newer, {"knob": "Grip"})
    done = model.update_import(base, newer, {"knob": "Handle"})
    assert (done.lost, done.added) == ([], [])
    assert knob.size == pytest.approx((6 * 2,) * 3)


# The file it is in


def test_it_is_kept_beside_the_file(make: Make, tmp_path: Path):
    source = make("block", block())
    model, part = imported(source)
    (tmp_path / "here").mkdir()
    path = model.save(tmp_path / "here" / "a.ecad.json")
    [kept] = (tmp_path / "here" / "imports").iterdir()
    assert kept.read_bytes() == source.read_bytes()
    source.unlink()

    again = ecad.open(path)
    assert again.parts["block"].size == part.size
    (tmp_path / "there").mkdir()
    copy = again.save(tmp_path / "there" / "b.ecad.json")
    assert (tmp_path / "there" / "imports" / kept.name).is_file()
    assert ecad.open(copy).parts["block"].size == part.size


def test_a_missing_one_stops_only_what_needs_it(make: Make, tmp_path: Path):
    model, part = imported(make("block", block()))
    boss_on(part, "block/flat z 10")
    other = model.add_part("Other")
    sketch = other.add_sketch("Circle", on="XY")
    sketch.circle(5)
    other.extrude(sketch, 5, name="Disk")
    path = model.save(tmp_path / "a.ecad.json")
    away = tmp_path / "away"
    (tmp_path / "imports").rename(away)

    model = ecad.open(path)
    assert "isn't in the folder called imports" in model.problems[0].message
    assert model.problems[0].where == "documents/test/steps/block/file"
    assert model.imports["block"].is_missing
    assert model.parts["other"].size == (5, 5, 5)
    model.save()
    away.rename(tmp_path / "imports")
    assert not model.problems


def test_one_that_was_changed_is_not_used(make: Make, tmp_path: Path):
    model, _ = imported(make("block", block()))
    path = model.save(tmp_path / "a.ecad.json")
    [kept] = (tmp_path / "imports").iterdir()
    text = kept.read_bytes().replace(b"\r\n", b"\n")
    kept.write_bytes(text.replace(b"\n", b"\r\n"))  # as git may do
    assert not ecad.open(path).problems
    kept.write_bytes(make("block", block(12)).read_bytes())
    [problem] = ecad.open(path).problems
    assert "isn't the file that was imported" in problem.message


@pytest.mark.parametrize(
    "name", ["../a-1a2b3c4d.step", "C:a-1a2b3c4d.step", "a.step", "a-1a2b3c4d.stl"]
)
def test_a_file_can_only_name_something_in_the_folder(make: Make, name: str):
    model, _ = imported(make("block", block()))
    text = format.to_text(model.file)
    text = text.replace(model.imports["block"].file, name)
    with pytest.raises(
        ecad.FormatError, match="STEP file in the folder called imports"
    ):
        format.parse(text)


def test_a_link_leads_nowhere(make: Make, tmp_path: Path):
    model, _ = imported(source := make("block", block()))
    path = model.save(tmp_path / "a.ecad.json")
    [kept] = (tmp_path / "imports").iterdir()
    kept.unlink()
    try:
        kept.symlink_to(source)
    except OSError:
        pytest.skip("This computer doesn't let us make links.")
    assert ecad.open(path).imports["block"].is_missing


# What can't be used


def refused(path: Path) -> str:
    model = ecad.new("Test")
    with pytest.raises(NotImported) as error:
        model.import_file(path)
    assert not model.file.documents[0].parts
    assert not model.file.documents[0].steps
    return str(error.value)


def test_what_isnt_a_step_file(tmp_path: Path, make: Make):
    path = tmp_path / "a.step"
    path.write_bytes(b"")
    assert refused(path) == "That file is empty."
    path.write_bytes(b"solid cube")
    assert "isn't a STEP file" in refused(path)
    good = make("block", block()).read_bytes()
    path.write_bytes(good[: len(good) // 3])
    assert "broken, or only half there" in refused(path)
    path.write_bytes(b"ISO-10303-21;\nHEADER;\nnonsense")
    assert "broken, or only half there" in refused(path)
    other = tmp_path / "a.igs"
    other.write_bytes(b"solid cube")
    assert "STL and OBJ files can be imported" in refused(other)


def test_too_big(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    path = tmp_path / "a.step"
    with path.open("wb") as out:
        out.truncate(imports.BIGGEST + 1)
    assert "bigger than 50 MB" in refused(path)


def test_surfaces_without_a_solid(make: Make):
    assert "only has surfaces" in refused(make("sheet", Face.make_rect(10, 10)))


def test_surfaces_beside_a_solid_are_left_out(make: Make):
    path = make("mixed", block(), Face.make_rect(5, 5))
    with pytest.warns(UserWarning, match="1 face left out"):
        parts = ecad.new("Test").import_file(path)
    assert len(parts) == 1


def test_a_file_that_points_to_others_is_not_followed(tmp_path: Path):
    document = TDocStd_Document(TCollection_ExtendedString("XmlOcaf"))
    XCAFApp_Application.GetApplication_s().InitDocument(document)
    shapes = XCAFDoc_DocumentTool.ShapeTool_s(document.Main())
    whole = Compound(children=[block(), Pos(50, 0, 0) * block()])
    shapes.AddShape(whole.wrapped, True)
    shapes.UpdateAssemblies()
    writer = STEPCAFControl_Writer()
    path = tmp_path / "whole.step"
    writer.Transfer(
        document, STEPControl_StepModelType.STEPControl_AsIs, str(tmp_path / "part_")
    )
    writer.Write(str(path))
    assert "only points to other files" in refused(path)


def test_too_many_solids(monkeypatch: pytest.MonkeyPatch, make: Make):
    monkeypatch.setattr(reading, "MOST_SOLIDS", 1)
    data = make("kit", block(), Sphere(5)).read_bytes()
    assert reading._answer(data)[0]["why"] == "many"


def test_one_that_takes_too_long_is_stopped(
    monkeypatch: pytest.MonkeyPatch, make: Make
):
    many = [Pos(x * 50, 0, 0) * block() for x in range(12)]
    data = make("slow", *many).read_bytes()
    importing.read_step(data)  # so that the helper is there
    monkeypatch.setattr(importing, "PATIENCE", 0.02)
    with pytest.raises(NotImported, match="seconds to read"):
        importing.read_step(data)
    monkeypatch.undo()
    assert len(importing.read_step(data).solids) == 12


def test_nobody_has_to_wait_for_it(monkeypatch: pytest.MonkeyPatch, make: Make):
    model, _ = imported(make("block", block()))
    [(name, data)] = model._imports.items()
    monkeypatch.setattr(
        importing,
        "READER",
        reader := importing.Reader(lambda _, data: importing.read_step(data), 200_000),
    )
    monkeypatch.setattr("everydaycad.rebuild.READER", reader)
    asked = iter([False, False, True])
    files = ImportFiles(held={name: data})
    with pytest.raises(Outdated):
        rebuild(model.file, lambda: next(asked, True), imports=files)
    built = rebuild(model.file, imports=files)
    assert not built.problems


# The rest of the engine


def test_a_part_is_made_only_once(make: Make):
    model, part = imported(make("block", block()))
    step = model.file.documents[0].steps[0]
    model.file.documents[0].steps.append(step.model_copy(update={"id": "twice"}))
    [problem] = model.problems
    assert "already made" in problem.message
    assert part.id in model.rebuild().parts


def test_removing_and_exporting(make: Make, tmp_path: Path):
    model, part = imported(make("block", block()))
    boss_on(part, "block/flat z 10")
    assert set(part.dependents) >= set()
    assert step_of(model, part).dependents == ["boss-outline", "boss"]
    out = tmp_path / "out.step"
    model.export(out)
    _, back = imported(out)
    assert back.volume == pytest.approx(part.volume)
    part.remove("remove")
    assert not model.file.documents[0].steps


def test_what_changed_in_words(make: Make):
    before = ecad.new("Test")
    after = ecad.new("Test")
    after.import_file(make("block", block()))
    said = [change.text for change in compare(before, after)]
    assert any("which makes part block of" in text for text in said)


def test_remembering_gives_the_same(make: Make):
    model, part = imported(make("block", block()))
    boss_on(part, "block/flat z 10")
    memory, files = Memory(), model._import_files
    first = rebuild(model.file, memory=memory, imports=files)
    again = rebuild(model.file, memory=memory, imports=files)
    assert again.parts["block"] is first.parts["block"]
    fresh = rebuild(model.file, imports=files)
    assert [*fresh.parts["block"].names.values()] == [
        *first.parts["block"].names.values()
    ]


# The server


def test_the_server_reads_and_keeps_it(tmp_path: Path, make: Make):
    source = make("Block", block())
    data = source.read_bytes()

    async def test(browser: Browser) -> None:
        url, post = f"{browser.address}/imports", browser.session.post
        ours = {"Origin": browser.address}
        ws, _ = await browser.open()
        reply = await post(url, params={"name": "Block.STP"}, data=data, headers=ours)
        found = await reply.json()
        assert reply.status == 200, found
        [solid] = found["solids"]
        assert solid.keys() == {"name", "solid", "material", "made"}
        kept = tmp_path / "imports" / found["name"]
        assert kept.read_bytes() == data
        again = await browser.session.get(f"{url}/{found['name']}")
        assert await again.json() == found

        for name, sent in (("a.step", b"nothing"), ("a.txt", data), ("a.step", b"")):
            reply = await post(url, params={"name": name}, data=sent, headers=ours)
            assert reply.status == 400 and await reply.text()
        assert len([*kept.parent.iterdir()]) == 1
        big = b"ISO-10303-21" + b" " * imports.BIGGEST
        reply = await post(url, params={"name": "a.step"}, data=big, headers=ours)
        assert reply.status == 400 and "50 MB" in await reply.text()
        assert (await browser.session.get(f"{url}/..%2F{NAME}")).status == 404
        for origin in ("null", "http://evil.example"):
            reply = await post(
                url, params={"name": "x"}, data=data, headers={"Origin": origin}
            )
            assert reply.status == 403

        names = []
        for posts in ((10, 14), (50, 10)), ((10, 10), (50, 14)):
            sent = make("posts", plate(*posts)).read_bytes()
            reply = await post(url, params={"name": "a.step"}, data=sent, headers=ours)
            found = await reply.json()
            names.append(found["name"])
        [solid] = found["solids"]
        swap = {"step": "a", "before": solid["solid"], "now": solid["solid"]}
        swap |= {"names": ["a/flat z 14", "a/flat z 4", "b/flat z 14"]}
        asked = {"before": names[0], "now": names[1], "steps": [swap]}
        reply = await post(f"{url}/compare", json=asked, headers=ours)
        lost = {"a/flat z 14": "a/flat z 14 at 10 10 14 size 64"}
        assert await reply.json() == {"names": lost, "problem": None}
        reply = await post(
            f"{url}/compare", json=asked | {"before": "../x.step"}, headers=ours
        )
        assert (await reply.json())["problem"]
        reply = await post(f"{url}/compare", json={}, headers=ours)
        assert reply.status == 400
        assert (await post(f"{url}/compare", json=asked)).status == 403

        # Putting a missing one back is seen, without anyone changing the file.
        model = ecad.new("Test")
        model.import_file(source)
        kept.unlink()
        file = json.loads(format.to_text(model.file))
        path = tmp_path / "new.ecad.json"
        path.write_text(format.to_text(model.file), encoding="utf-8", newline="\n")
        await ws.send_json({"id": 1, "kind": "open", "name": path.name})
        while (opened := await text(ws)).get("reply_to") != 1:
            pass
        assert opened["file"] == {key: it for key, it in file.items() if key != "needs"}
        built = await _shapes(ws, path.name)
        assert "isn't in the folder" in built["problems"][0]["message"]
        await asyncio.to_thread(shutil.copyfile, source, kept)
        built = await _shapes(ws, path.name)
        assert not built["problems"] and len(built["parts"]) == 1

    run(tmp_path, test, strange_engine)  # the shared one: a new one takes seconds


async def _shapes(ws: ClientWebSocketResponse, name: str) -> Message:
    while (found := (await shapes(ws))[0])["name"] != name:
        pass
    return found


def test_a_build_gets_more_time_for_its_first_reading(make: Make):
    model, _ = imported(make("block", block()))
    text = format.to_text(model.file).encode()
    assert worker._imports_in(worker.Build("a", "1", text)) == (
        model.imports["block"].file,
    )
    assert imports.named_in(format.to_text(ecad.new("x").file).encode()) == ()


def test_a_lost_name_lists_only_what_is_most_like_it(make: Make):
    shape = block(hole=6, at=(20, 10))
    for x in range(12):
        shape -= Pos(2 + 3 * x, 3, 0) * Cylinder(1, 50)
        shape -= Pos(2 + 3 * x, 17, 0) * Cylinder(1, 50)
    _, part = imported(make("sieve", shape.solid()))
    with pytest.raises(ecad.NotFound) as error:
        part.face("sieve/hole z 20 10 d 7")
    said = str(error.value)
    assert "There is: sieve/hole z 20 10 d 6, " in said
    assert said.endswith(" and 19 more.")


def plate(*posts: tuple[float, float]) -> Solid:
    """60 by 20 by 4, with square posts at these x, up to these heights."""
    shape = Box(60, 20, 4, align=(Align.MIN, Align.MIN, Align.MIN))
    for x, top in posts:
        middle = (Align.CENTER, Align.CENTER, Align.MIN)
        shape += Pos(x, 10, 0) * Box(8, 8, top, align=middle)
    return shape.solid()


def test_a_name_never_moves_to_a_face_somewhere_else(make: Make):
    model, part = imported(make("posts", plate((10, 14), (50, 10))))
    top, rim = "posts/flat z 14", "posts/flat y 14 & posts/flat z 14"
    part.fillet(rim, 1)
    post = part.add_sketch("On the first post", on=top)
    base = part.add_sketch("On the plate", on="posts/flat z 4")
    updated = model.update_import(part, make("posts", plate((10, 10), (50, 14))))
    assert len(updated.broken) == len(model.problems) == 2
    assert post.on == "posts/flat z 14 at 10 10 14 size 64"
    assert base.on == "posts/flat z 4"


def test_a_lost_name_stays_lost_until_its_face_is_back(make: Make):
    model, part = imported(make("posts", plate((10, 14), (50, 10))))
    post = part.add_sketch("On the first post", on="posts/flat z 14")
    for heights, is_lost in ((12, 10), True), ((12, 14), True), ((14, 10), False):
        newer = plate(*zip((10, 50), heights, strict=True))
        model.update_import(part, make("posts", newer))
        assert bool(model.problems) == is_lost
    assert post.on == "posts/flat z 14"


def test_a_solid_that_is_picked_later_is_not_guessed_on(make: Make):
    model, part = imported(make("posts", plate((10, 14), (50, 10))))
    part.add_sketch("On the first post", on="posts/flat z 14")
    part.add_sketch("Under it", on="posts/flat -z 0")
    path = make("posts", plate((10, 10), (50, 14)), Sphere(1), labels=["New", "Ball"])
    assert model.update_import(part, path).lost == ["posts"]
    step_of(model, part).solid = "New"
    [problem] = model.problems
    assert "/on-the-first-post" in problem.where


def test_a_face_that_still_covers_its_old_place_keeps_its_name(make: Make):
    model, part = imported(make("posts", plate((10, 14))))
    part.fillet("posts/flat y 14 & posts/flat z 14", 1)
    wider = plate((10, 14)) + Pos(16, 10, 9) * Box(8, 8, 10)
    assert not model.update_import(part, make("posts", wider.solid())).broken


def test_a_hole_from_the_other_side_is_another_hole(make: Make):
    def drilled(z: float) -> Solid:
        return (Box(20, 20, 20) - Pos(0, 0, z) * Cylinder(3, 10)).solid()

    model, part = imported(make("box", drilled(10)))
    part.add_axis("Drill", "box/hole z 0 0 d 6")
    assert len(model.update_import(part, make("box", drilled(-10))).broken) == 1


def test_a_solid_is_not_guessed_without_the_old_file(make: Make, tmp_path: Path):
    model = ecad.new("Test")
    path = make("kit", block(), Sphere(5), labels=["Block", "Knob"])
    _, knob = model.import_file(path)
    knob.remove("remove")
    saved = model.save(tmp_path / "kit.ecad.json")
    shutil.rmtree(tmp_path / "imports")
    model = ecad.open(saved)
    newer = make("kit", Sphere(6), labels=["Knob"])
    updated = model.update_import(model.parts["block"], newer)
    assert (updated.parts, updated.lost) == ([], ["block"])


def test_solids_in_one_spot_are_told_apart_by_shape(make: Make):
    def bars(*sizes: tuple[float, float]) -> Path:
        both = [Box(x, y, 4) for x, y in sizes]
        return make("bars", *both, labels=["Bar", "Bar"])

    model = ecad.new("Test")
    parts = model.import_file(bars((8, 2), (2, 8)))
    before = [part.size for part in parts]
    updated = model.update_import(parts[0], bars((2, 8), (8, 2)))
    assert not updated.lost and [part.size for part in parts] == before


def test_a_file_that_names_a_drawing_is_fine(make: Make):
    path = make("doc", block())
    text = path.read_text()
    [product] = re.findall(r"#(\d+) = PRODUCT_DEFINITION\(", text)
    more = f"""#9000 = DOCUMENT_TYPE('');
#9001 = DOCUMENT_FILE('drawing.pdf','','',#9000,'',$);
#9002 = APPLIED_DOCUMENT_REFERENCE(#9001,'',(#{product}));
ENDSEC;
END-ISO"""
    path.write_text(text.replace("ENDSEC;\nEND-ISO", more))
    assert imported(path)[1].size == (40, 20, 10)


def test_one_that_was_too_slow_can_be_tried_again(
    monkeypatch: pytest.MonkeyPatch, make: Make
):
    data = make("slow", block()).read_bytes()
    name = imports.name_for("slow.step", data)
    files, reader = (
        ImportFiles(held={name: data}),
        importing.Reader(lambda _, data: importing.read_step(data), 200_000),
    )
    with monkeypatch.context() as patch:
        patch.setattr(importing._helper, "ask", _too_slow)
        with pytest.raises(NotImported, match="seconds to read"):
            reader.contents(name, files)
    assert len(reader.contents(name, files).solids) == 1


def _too_slow(*_: object) -> None:
    raise TookTooLong


def test_joints_hold_imported_parts(make: Make, tmp_path: Path):
    def kit(z: float) -> Path:
        base = (Box(20, 20, 20) - Pos(0, 0, z) * Cylinder(3, 10)).solid()
        arm = (
            Pos(100, 0, 0) * (Box(40, 10, 4) - Pos(-15, 0, 0) * Cylinder(3, 9))
        ).solid()
        return make("kit", base, arm, labels=["Base", "Arm"])

    model = ecad.new("Test")
    base, arm = model.import_file(kit(10))
    assert (base.grounded, arm.grounded) == (True, False)
    pin = model.add_revolute(
        "Pin", base, arm, ("base/hole z 0 0 d 6", "arm/hole z 85 0 d 6")
    )
    pin.drive(angle=90)
    place = arm.moved
    assert place[:2] == pytest.approx((0, -85)) and not model.problems
    model.export(tmp_path / "both.step")
    _, back = ecad.new("Back").import_file(tmp_path / "both.step")
    apart = back.solid.center() - arm.solid.center()
    assert apart.length < 0.001 and back.volume == pytest.approx(arm.volume)

    # The hole comes from the other side now. That is another one, so nothing jumps.
    updated = model.update_import(base, kit(-10))
    assert [it.where.split("/")[2:4] for it in updated.broken] == [["joints", "pin"]]
    assert arm.moved == place


def test_names_on_a_whole_never_move_either_while_the_part_is_kept(make: Make):
    model, part = imported(make("posts", plate((10, 14), (50, 10))))
    base = model.add_part("Base")
    outline = base.add_sketch("Outline")
    outline.rectangle(60, 20)
    base.extrude(outline, 2)
    whole = base.combine(part, keep=True)
    first = base.add_sketch("First post", on=whole.called("posts/flat z 14"))
    base.add_sketch("Plate", on=whole.called("posts/flat z 4"))
    copy = model.insert_part(base, document=model.add_document("Other"))
    copy.add_sketch("Post of the copy", on=copy.called(first.on))
    updated = model.update_import(part, make("posts", plate((10, 10), (50, 14))))
    broken = {it.where.split("/")[3] for it in model.problems}
    assert broken == {"first-post", "post-of-the-copy"}
    assert len(updated.broken) == 2
