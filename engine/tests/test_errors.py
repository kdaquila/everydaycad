"""What the messages say when a script or a file has a mistake in it.

Most of these are mistakes that an agent made with only the docs at hand. Each message
has to be enough to put it right.
"""

import json
import os
import warnings
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from build123d import Vector
from PIL import Image

import everydaycad as ecad
from everydaycad import closest, format
from everydaycad.format import FormatError, parse, to_text
from everydaycad.motion import look_at

BRACKET = Path(__file__).parents[2] / "examples" / "bracket.ecad.json"

# Scripts have no type checker, so these pass anything.
type Mistake = Callable[[Any, Any, Any], object]


def plate() -> tuple[ecad.Model, Any, Any]:
    model = ecad.new("Plate")
    model.set_variable("thick", 5)
    part = model.add_part("Plate")
    sketch = part.add_sketch("Base", on="XY")
    sketch.rectangle(60, 40)
    part.extrude(sketch, "thick", name="Plate")
    return model, part, sketch


def attribute(name: str, value: object) -> Mistake:
    return lambda model, part, sketch: setattr(part, name, value)


IN_SCRIPTS: list[tuple[Mistake, list[str]]] = [
    # In the wrong order
    (
        lambda model, part, sketch: part.fillet(2, "plate/p1"),
        ["edges and radius are the wrong way round", "fillet(edges, radius,"],
    ),
    (
        lambda model, part, sketch: part.extrude(5, sketch),
        ["sketch and distance are the wrong way round", "extrude(sketch, distance"],
    ),
    (
        lambda model, part, sketch: sketch.circle((10, 10), 5),
        ["diameter and at are the wrong way round", "circle(diameter, at)"],
    ),
    # The wrong kind of thing
    (
        lambda model, part, sketch: model.add_revolute("A", "Plate", part, (0, 0)),
        ["fixed has to be the part itself", 'model.parts["Plate"]'],
    ),
    (
        lambda model, part, sketch: model.add_revolute(
            "A", part, part, at=(0, 0, 0), direction="Z"
        ),
        ["direction has to be three numbers", 'For "Z" that is (0, 0, 1).'],
    ),
    (
        lambda model, part, sketch: part.extrude("base", 5),
        ["has to be the sketch itself", 'model.sketches["base"]'],
    ),
    (
        lambda model, part, sketch: sketch.horizontal(sketch.polygon),
        ["items has to be the id or name of something in the sketch"],
    ),
    (
        lambda model, part, sketch: sketch.coincident("p1", (0, 0)),
        ['For 0, 0 use "origin"'],
    ),
    (
        lambda model, part, sketch: sketch.dimension("l1", 80),
        ["Give a size by its name: value=80."],
    ),
    (
        lambda model, part, sketch: part.extrude(sketch, 5, areas=sketch.areas[0]),
        ["Give a list, even for one: areas=[...]."],
    ),
    (
        lambda model, part, sketch: model.export("a.stl", parts=["plate"]),
        ["the part itself", 'model.parts["plate"]'],
    ),
    (
        lambda model, part, sketch: model.export("a.svg", "plate/top"),
        ["only its name", 'part.face("plate/top")'],
    ),
    (
        lambda model, part, sketch: part.extrude(sketch, True),
        ["distance has to be a number", "not True"],
    ),
    (
        lambda model, part, sketch: ecad.PathPoint((30, 20)),  # type: ignore[bad-argument-type]
        ["x has to be a number", "by themselves: PathPoint(30, 20)."],
    ),
    (
        lambda model, part, sketch: ecad.distance("plate/top", part),  # type: ignore[bad-argument-type]
        ['part.face("plate/top")'],
    ),
    (
        lambda model, part, sketch: part.hole((15, 20), "plate/top", 6),
        ["on and at are the wrong way round", "hole(on, at, diameter, depth"],
    ),
    (
        lambda model, part, sketch: part.hole("plate/top", (9, 9), ecad.screw("M6")),
        ["diameter has to be a number", "such as its .normal"],
    ),
    (
        lambda model, part, sketch: part.hole("plate/top", (9, 9), radius=3),
        ["A hole goes by its diameter, which is twice that."],
    ),
    (
        lambda model, part, sketch: ecad.screw("m6"),
        ['no sizes for m6. Did you mean "M6"? There are for M2, '],
    ),
    (
        lambda model, part, sketch: ecad.screw(6),  # type: ignore[bad-argument-type]
        ["name has to be text, not 6."],
    ),
    (
        lambda model, part, sketch: part.turn("Z", 30),
        ["angle and around are the wrong way round"],
    ),
    (
        lambda model, part, sketch: part.turn(30, "z"),
        ['"X", "Y", "Z" or a direction, such as (1, 1, 0)', 'Did you mean "Z"?'],
    ),
    (
        lambda model, part, sketch: part.place((1, 2, 3), 30),
        ['an angle and what to turn around, such as (30, "Z"), not 30.'],
    ),
    (
        lambda model, part, sketch: setattr(part, "moved", (1, 2, 3)),
        ["moved of a Part can't be set. Use place(...)."],
    ),
    (
        lambda model, part, sketch: sketch.mirror("l1", "y"),
        ['curve or conic "y"', 'Or use "x-axis" or "y-axis".'],
    ),
    (
        lambda model, part, sketch: sketch.mirror("l1", axis="y-axis"),
        ['Say what to mirror across: about="l1"'],
    ),
    (
        lambda model, part, sketch: part.turn(30, "-Z"),
        ["For the other way, that is (0, 0, -1)."],
    ),
    (
        lambda model, part, sketch: part.hole(
            "plate/top", (9, 9), 6, countersink=ecad.screw("M6")
        ),
        ["Pass its .countersink."],
    ),
    (
        lambda model, part, sketch: part.hole("plate/top", (9, 9), None, 5),
        ["diameter has to be a number", "not None."],
    ),
    (
        lambda model, part, sketch: part.hole("plate/top", [(1, 2), (5,)], 3),
        ["What doesn't fit is (5,)."],
    ),
    (
        lambda model, part, sketch: sketch.turn("l1", 30, center=(0, 0)),
        ["For another place, use about=."],
    ),
    (
        lambda model, part, sketch: model.extrudes["plate"].move((1, 2, 3)),
        ['An Extrude has no "move". There is:'],
    ),
    (
        lambda model, part, sketch: sketch.points,
        ['A Sketch has no "points". sketch.data.points has them'],
    ),
    (
        lambda model, part, sketch: sketch.project("plate"),
        ["isn't an edge. An edge goes by the two faces beside it"],
    ),
    (
        lambda model, part, sketch: sketch.conic((0, 0), (9, 0), (5, 5), weight=1),
        ['conic has no "weight". Use rho, which is weight / (1 + weight).'],
    ),
    (
        lambda model, part, sketch: sketch.set_rho(0.5, "k1"),
        ["conic and rho are the wrong way round"],
    ),
    (
        lambda model, part, sketch: sketch.trace("side.png", height=60),
        ["Give its width, and its height follows."],
    ),
    (
        lambda model, part, sketch: sketch.project("Plate/l1 & Plate/top"),
        ['There is no step "Plate". Did you mean "plate"?'],
    ),
    (
        lambda model, part, sketch: sketch.project("plate/l1 & plate/top"),
        ["is made after this sketch. Project one that was made before it."],
    ),
    (
        lambda model, part, sketch: sketch.trace("side.png", 9, opacity=0.2),
        ["Use fade, which goes the other way: 1 - opacity."],
    ),
    # Names that aren't there
    (
        lambda model, part, sketch: part.extrude(sketch, depth=5),
        ['extrude has no "depth". Did you mean "distance"?', "It goes extrude("],
    ),
    (
        lambda model, part, sketch: part.cut(sketch, through=True),
        ["Without a distance it goes all the way through."],
    ),
    (
        lambda model, part, sketch: sketch.circle(radius=5),
        ["A circle goes by its diameter, which is twice that."],
    ),
    (
        lambda model, part, sketch: part.extrude(),
        ["extrude also needs sketch, which is the sketch itself"],
    ),
    (
        lambda model, part, sketch: part.cut(sketch, 5, 3),
        ["cut doesn't take 3 there", "go by name"],
    ),
    (
        lambda model, part, sketch: part.add_plane("Lean", on="XY", angle=15),
        ["angle doesn't go together with on", "toward_x"],
    ),
    # What was called a note before release 0.1
    (
        lambda model, part, sketch: model.set_variable("thick", 8, note="Birch"),
        ['set_variable has no "note". Did you mean "description"?'],
    ),
    (
        lambda model, part, sketch: part.extrude(sketch, 5, note="Birch"),
        ['extrude has no "note". Did you mean "description"?'],
    ),
    (attribute("note", "Birch"), ['no "note" to set. Did you mean "description"?']),
    (lambda model, part, sketch: part.note, ['no "note". Did you mean "description"']),
    (
        lambda model, part, sketch: model.variable_notes,
        ['Did you mean "variable_descriptions"?'],
    ),
    (
        lambda model, part, sketch: sketch.set_dimension("d1", 9, note="Birch"),
        ["A dimension has no description. Give its size a variable that has one."],
    ),
    (
        lambda model, part, sketch: sketch.dimension("l1", description="Birch"),
        ["A dimension has no description. Give its size a variable that has one."],
    ),
    (
        lambda model, part, sketch: model.save(description="Birch"),
        ['save has no "description". Did you mean "note"?'],
    ),
    (attribute("colour", "red"), ['no "colour" to set. There is: ']),
    (attribute("color", "#c0392b"), ['no "color" to set. A part has the color of its']),
    (attribute("name", "Lid"), ["can't be set. Use rename(...)."]),
    (attribute("volume", 5), ["can't be set. It follows from"]),
    (lambda model, part, sketch: part.volum, ['Did you mean "volume"?']),
    (lambda model, part, sketch: part.nothing, ["There is: ", "extrude"]),
    (
        lambda model, part, sketch: model.parts["Plat"],
        ['no part "Plat". Did you mean "plate"?'],
    ),
    (lambda model, part, sketch: model.parts[0], ["by its id or name, not 0"]),
    (
        lambda model, part, sketch: sketch.point_name("p9"),
        ['no point "p9". There is: p1, p2, p3, p4.'],
    ),
    (
        lambda model, part, sketch: part.face("plate/tpo"),
        ['no face "plate/tpo"', 'Did you mean "plate/top"?'],
    ),
    (
        lambda model, part, sketch: part.face("plate/l7"),
        ['no face "plate/l7"', "There is: plate/bottom, plate/l1"],
    ),
]


@pytest.mark.parametrize(("mistake", "messages"), IN_SCRIPTS)
def test_a_mistake_in_a_script(mistake: Mistake, messages: list[str]):
    model, part, sketch = plate()
    before = to_text(model.file)
    with pytest.raises((ValueError, TypeError, AttributeError)) as error:
        mistake(model, part, sketch)
    for message in messages:
        assert message in str(error.value)
    assert to_text(model.file) == before


def test_what_goes_past_the_checks_works(tmp_path: Path):
    """What the types allow, in the shapes that scripts have it."""
    model, part, sketch = plate()
    anything: Any = model
    anything.add_plane("A", "XY", between=None, offset=3)
    anything.add_ucs("B", "origin", z=None, offset=np.array([1.0, 2, 3]))
    sketch.circle(2, at=np.array([30.0, 10]))
    sketch.path([(20, 5), (25, 5), (25, 8)], closed=np.bool_(True))
    model.save(tmp_path / "plate.ecad.json", overwrite=1)  # type: ignore[bad-argument-type]
    [entry] = [it for it in os.scandir(tmp_path) if it.name == "plate.ecad.json"]
    assert ecad.open(entry).problems == []  # type: ignore[bad-argument-type]
    assert "Plate" in model.parts and "Plat" not in model.parts
    assert model.parts.get("Plat") is None
    part.fillet(
        (edge for edge in ["plate/p1", "plate/p2"]), radius=2, name="Plate fillet"
    )
    sketch.circle(5, at=[10, 10])
    part.material = model.add_material("Red", color="#c0392b")
    assert hasattr(part, "material") and not hasattr(part, "color")
    assert model.problems == []


def test_holes_in_every_form():
    model, part, _ = plate()
    m6 = ecad.screw("M6")
    part.hole(
        "plate/top",
        np.array([10.0, 10]),
        m6.normal,
        counterbore=[11, 3],
        name="Plate cut",
    )
    part.hole(
        "plate/top",
        np.array([[30.0, 10], [45, 10]]),
        3,
        2,
        countersink=None,
        name="Plate cut",
    )
    part.hole(
        "plate/top",
        ((x, 30) for x in (10, 25)),
        3,
        countersink=m6.countersink,
        name="Plate cut",
    )
    part.hole(model.extrudes["plate"].top, [45, 30], "thick", name="Plate cut")
    assert model.problems == []


def test_parts_move_in_every_form():
    _, part, _ = plate()
    part.move(np.array([1.0, 2, 3]))
    part.move((np.float64(1), "thick", 0))
    part.move(Vector(1, 2, 3))
    part.move([1, 2, 3])
    assert part.moved == pytest.approx((4, 6 + 5, 9))
    part.put_back()
    for around in ("Z", (0, 0, 2), [0, 0, 1], np.array([0, 0, 1]), Vector(0, 0, 1)):
        part.turn(np.float64(10), around, about=Vector(0, 0, 0))
    angle, way = part.turned
    assert (angle, way) == (pytest.approx(50), pytest.approx((0, 0, 1)))
    part.place(part.moved, part.turned)
    assert part.turned == (pytest.approx(50), pytest.approx((0, 0, 1)))


def test_a_part_that_is_turned_around_nothing():
    model, part, _ = plate()
    part.turn(30)
    document = json.loads(to_text(model.file))
    document["documents"][0]["parts"][0]["place"]["turned"]["around"] = [0, 0, 0]
    _, problems = parse(json.dumps(document))
    assert [problem.place for problem in problems] == ["Part Plate"]
    assert "To turn it around z, give [0, 0, 1]." in problems[0].message


def test_edges_curves_and_pictures_in_every_form(tmp_path: Path):
    model, part, _ = plate()
    sketch = part.add_sketch("Over", on="plate/top")
    edges = [f"plate/{line} & plate/top" for line in ("l1", "l2", "l3")]
    assert sketch.project(edges[0]) == "l1"
    assert sketch.project(edge for edge in edges[1:2]) == ["l2"]
    assert sketch.project((part.edge(edges[2]),)) == ["l3"]
    spot = np.array([5.0, 8])
    conic = sketch.conic([0, 50], (10, "10 * thick"), (5, 58), np.float64(0.4))
    sketch.set_rho(conic.conic_id, np.float32(0.6))
    assert parse(to_text(model.file)) == (model.file, [])

    picture = tmp_path / "side.png"
    Image.new("RGB", (40, 20)).save(picture)
    sketch.trace(picture, np.int64(100), at=spot, fade=None)
    assert sketch.picture.at == (5, 8)
    sketch.place_picture(width=np.float64(50), at=spot, turn=None)
    sketch.scale_picture(spot, [9, 8], 8)
    assert sketch.picture.size == (100, 50)
    before = to_text(model.file)
    with pytest.raises(ValueError, match="width has to be more than 0, not -5"):
        sketch.place_picture(width=-5)
    with pytest.raises(ValueError, match="fade has to be at most 1, not 3"):
        sketch.place_picture(fade=3)
    with pytest.raises(ValueError, match="ordinary numbers"):
        sketch.scale_picture((0, 0), (1, 0), float("inf"))
    with pytest.raises(ValueError, match="too small"):
        sketch.place_picture(width=1e-9)
    assert to_text(model.file) == before
    with pytest.raises(FormatError, match=r"has 134 characters.* at most 120"):
        parse(before.replace(sketch.picture.file, f"{'a' * 130}.png"))
    text = before.replace(sketch.picture.file, "side.gif")
    with pytest.raises(FormatError, match=r"Over .*/picture/file\): .* a PNG, JPEG"):
        parse(text)


def test_what_a_script_passes_on():
    """What can only be gone through once, and None for what wasn't given."""
    _, part, sketch = plate()
    part.move(map(float, ["1", " 2", " 3"]))
    part.turn(30, about=(n for n in (0, 0, 0)))
    assert part.turned == (pytest.approx(30), pytest.approx((0, 0, 1)))
    sketch.copy("l1", by=map(int, ["70", "0"]))
    other = part.add_sketch("Other", on="plate/top")
    other.path([map(float, ["50", "30"]), (55, 35)])
    other.circle(5, at=dict(x=20, y=20).values())
    part.extrude(other, 5, reverse=None)
    with pytest.raises(ecad.ArgumentError, match=r"three sizes .* It takes 3, not 2"):
        part.move(map(float, ["1", "2"]))


def test_a_hole_with_a_wrong_name_adds_nothing():
    model, part, _ = plate()
    before = to_text(model.file)
    with pytest.raises(ValueError, match="name can't be empty"):
        part.hole("plate/top", (9, 9), 3, name="")
    assert to_text(model.file) == before


def test_half_a_character_in_a_name_can_be_told():
    model, *_ = plate()
    text = to_text(model.file).replace('"name": "Base"', '"name": "a\\ud83d"')
    with pytest.raises(FormatError) as error:
        parse(text)
    assert "has half a character in it" in str(error.value)
    str(error.value).encode()
    for problem in error.value.problems:
        problem.place.encode()


def test_the_page_gets_no_places_in_the_file():
    """There the field is the one that someone just typed in."""
    _, _, sketch = plate()
    sketch.data.dimensions[0].value = "nope + 1"
    with pytest.raises(ecad.SketchError) as error:
        look_at(sketch.data, [])
    assert "Step Base (dimensions/d1/value): There is no var" in str(error.value)
    assert error.value.plain.startswith('There is no variable called "nope".')


def test_errors_that_were_there_before_still_fit():
    _, _, sketch = plate()
    with pytest.raises(ecad.FormulaError):
        sketch.circle((1, 1))
    with pytest.raises(ecad.NotFound):
        sketch.shape(1)


def test_every_method_that_a_message_names_is_there():
    for thing, attribute, method in (
        (plate()[0].add_axis("A", "X"), "axis", "place"),
        (plate()[2], "on", "put_on"),
    ):
        with pytest.raises(AttributeError, match=f"{attribute} of a.*Use {method}"):
            setattr(thing, attribute, "XY")
    with pytest.raises(AttributeError, match="follows from the rest"):
        plate()[1].edges = []


def test_a_new_variable_that_looks_like_a_slip():
    model, *_ = plate()
    with pytest.warns(UserWarning, match='variable "thikc", next to "thick"') as said:
        model.set_variable("thikc", 20)
    assert Path(said[0].filename).name == Path(__file__).name
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        for name in ("thick", "thick2", "width", "height", "thikc"):
            model.set_variable(name, 20)


@pytest.mark.parametrize(
    ("new", "old", "is_slip"),
    [
        ("lenght", "length", True),
        ("lengt", "length", True),
        ("wallThick", "wall_thick", True),
        ("lenkth", "length", True),
        ("rails", "rail", False),
        ("side_b", "side_a", False),
        ("offset_y", "offset_x", False),
        ("wall_in", "wall_on", False),
        ("hole2", "hole1", False),
        ("wide", "side", False),
        ("top", "top2", False),
    ],
)
def test_what_a_slip_is(new: str, old: str, is_slip: bool):
    assert closest.is_typo(new, old) == is_slip


def test_choosing_what_is_no_conflict(tmp_path: Path):
    model, *_ = plate()
    path = tmp_path / "plate.ecad.json"
    model.save(path)
    ours, theirs = ecad.open(path), ecad.open(path)
    theirs.set_variable("thick", 6)
    theirs.save()
    ours.set_variable("thick", 7)
    key = "variables/thick/value"
    with pytest.raises(ecad.ConflictError, match="You haven't seen these values yet"):
        ours.save(choose={key: "ours"})
    with pytest.raises(ecad.ConflictError, match='no "thick" to choose') as no:
        ours.save(choose={"thick": "ours"})
    assert f'Did you mean "{key}"?' in str(no.value)
    ours.save(choose={key: "ours"})
    assert ecad.open(path).variables["thick"] == 7


def test_bending_the_line_that_something_turns_around():
    model = ecad.new("Pulley")
    part = model.add_part("Pulley")
    side = part.add_sketch("Side", on="XZ")
    side.path([(0, 0), (20, 0), (20, 10), (0, 10)], closed=True)
    line = side.data.shapes[-1].id
    part.revolve(side, side.line_name(line))
    assert model.problems == []
    side.bend(line)
    assert f'"{line}" in sketch "side" is a curve now' in " ".join(
        map(str, model.problems)
    )


def test_an_axis_outside_the_sketch_says_which_ones_fit():
    model = ecad.new("Pulley")
    part = model.add_part("Pulley")
    side = part.add_sketch("Side", on="XZ")
    side.rectangle(5, 5, at=(10, 0))
    part.revolve(side, "Y")
    assert 'Pick "X" or "Z", or another line' in model.problems[0].message


# Files


def step(file: dict[str, Any], id: str) -> dict[str, Any]:
    return next(it for it in file["documents"][0]["steps"] if it["id"] == id)


def flat_distance(file: dict[str, Any]) -> None:
    del step(file, "plate")["extent"]
    step(file, "plate")["distance"] = 8


def two_mistakes(file: dict[str, Any]) -> None:
    file["documents"][0]["parts"][0]["material"] = "Very hard"
    del step(file, "hole-outline")["name"]


def diameter(file: dict[str, Any]) -> None:
    circle = step(file, "hole-outline")["shapes"][0]
    circle["diameter"] = circle.pop("radius") * 2


type Change = Callable[[dict[str, Any]], None]

IN_FILES: list[tuple[Change, list[str]]] = [
    (
        flat_distance,
        [
            "steps/plate/extent): is missing. It has to be an object",
            'It goes inside "extent": "extent": {"kind": "distance", "dis',
        ],
    ),
    (
        two_mistakes,
        [
            "steps/hole-outline/name): is missing.",
            "plate/material): has to be one built in",
        ],
    ),
    (
        diameter,
        ["o1/radius): is missing.", "o1/diameter): isn't a field here."],
    ),
    (
        lambda file: step(file, "hole-outline").update(on="plate"),
        [
            "Plate, step Hole outline (documents/bracket/steps/hole-outline/on)",
            'Say what of that step you mean: "plate/top".',
        ],
    ),
    (
        lambda file: step(file, "hole").update(areas=[["o1"]]),
        ['item 1): has to be an object, {...}, with "around", such as {"ar'],
    ),
    (
        lambda file: file.update(variables={"width": 60}),
        ["variables: has to be a list, [...]", "Put it in a list"],
    ),
]


@pytest.mark.parametrize(("change", "messages"), IN_FILES)
def test_a_mistake_in_the_form_of_a_file(change: Change, messages: list[str]):
    file = json.loads(BRACKET.read_text(encoding="utf-8"))
    change(file)
    with pytest.raises(FormatError) as error:
        parse(json.dumps(file))
    for message in messages:
        assert message in str(error.value)
    assert "pydantic" not in str(error.value).lower()


def test_broken_json_says_where():
    text = '{\n  "version": 2,\n  "variables": [],\n}'
    with pytest.raises(FormatError, match=r"At line 3, column 18, there is a comma"):
        parse(text)


def test_what_is_inside_a_text_is_not_explained_as_json():
    with pytest.raises(FormatError, match="text has to stay on one line"):
        parse('{"note": "one\n# two"}')


def test_half_a_character_is_found():
    file = json.loads(BRACKET.read_text(encoding="utf-8"))
    file["documents"][0]["parts"][0]["name"] = "Pl\ud800"
    with pytest.raises(FormatError, match="half a character") as error:
        parse(json.dumps(file))
    assert error.value.problems[0].where == "documents/bracket/parts/plate/name"


@pytest.mark.parametrize("on", ["outline", "pin"])
def test_no_name_is_made_up_for_what_has_nothing_flat(on: str):
    file = json.loads(BRACKET.read_text(encoding="utf-8"))
    step(file, "hole-outline")["on"] = on
    with pytest.raises(FormatError) as error:
        parse(json.dumps(file))
    assert "of that step you mean" not in str(error.value)


def test_steps_that_need_each_other():
    file = json.loads(BRACKET.read_text(encoding="utf-8"))
    step(file, "outline")["on"] = "plate/top"
    problems = parse(json.dumps(file))[1]
    assert problems[0].place == "Plate, step Outline"
    assert "Going in circles: outline needs plate needs outline." in str(problems[0])


def test_the_place_follows_the_names():
    file = parse(BRACKET.read_text(encoding="utf-8"))[0]
    where = "documents/bracket/steps/hole/sketch"
    problem = format.Problem(where, "is wrong.")
    file.documents[0].parts[0].name = "Lid"
    [found] = format.in_words(file, [problem])
    assert str(found) == f"Lid, step Screw hole ({where}): is wrong."
    assert found == problem  # the place is only words
    other = file.documents[0].model_copy(update={"id": "other", "name": "Other"})
    file.documents.append(other)
    assert format.in_words(file, [problem])[0].place == "Bracket, Lid, step Screw hole"
