"""Holes, which leave a sketch and a cut. Each volume is worked out by hand."""

from math import pi

import pytest

import everydaycad as ecad
from everydaycad import format_types as ft
from everydaycad.api import Part
from everydaycad.format import parse, to_text
from everydaycad.screws import SCREWS


def plate() -> tuple[ecad.Model, Part]:
    model = ecad.new("Test")
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline")
    outline.rectangle(60, 40)
    part.extrude(outline, 20, name="Plate")
    return model, part


def gone(part: Part) -> float:
    """How much was cut out of the plate."""
    assert part._model.problems == []
    assert part.solid.is_valid
    return 60 * 40 * 20 - part.volume


def rod(diameter: float, height: float) -> float:
    return pi * (diameter / 2) ** 2 * height


def test_three_kinds():
    _, part = plate()
    m6 = ecad.screw("M6")
    cut = part.hole("plate/top", (15, 20), m6.normal, name="Plate cut")
    assert gone(part) == pytest.approx(rod(6.6, 20))
    cut.remove()
    cut = part.hole(
        "plate/top", (15, 20), m6.normal, counterbore=m6.counterbore, name="Plate cut"
    )
    assert gone(part) == pytest.approx(rod(6.6, 20 - 6.4) + rod(11, 6.4))
    cut.remove()
    part.hole(
        "plate/top",
        (15, 20),
        m6.normal,
        15,
        countersink=m6.countersink,
        name="Plate cut",
    )
    high = (13.71 - 6.6) / 2
    cone = pi * high * (6.855**2 + 6.855 * 3.3 + 3.3**2) / 3
    assert gone(part) == pytest.approx(rod(6.6, 15 - high) + cone)


def test_several_share_one_size():
    model, part = plate()
    model.set_variable("bolt", 6)
    places = [("bolt * 2", 10), (30, 10), (45, 30)]
    cut = part.hole("plate/top", places, "bolt", 5, name="Bolts")
    assert gone(part) == pytest.approx(3 * rod(6, 5))
    model.set_variable("bolt", 8)
    assert gone(part) == pytest.approx(3 * rod(8, 5))

    sketch = model.sketches[cut.data.sketch]
    assert sketch.loose == []
    [size] = [it.id for it in sketch.data.dimensions if it.kind == "diameter"]
    sketch.set_dimension(size, 4)
    assert gone(part) == pytest.approx(3 * rod(4, 5))


def test_what_it_leaves_is_ordinary():
    model, part = plate()
    before = len(part.steps)
    part.hole("plate/top", (15, 20), 5, countersink=10, angle=82, name="Plate cut")
    sketch, cut = list(part.steps.values())[before:]
    assert isinstance(sketch.data, ft.Sketch)
    assert isinstance(cut.data, ft.Extrude)
    assert cut.data.widths and cut.data.widths[0].taper == 41
    text = to_text(model.file)
    assert "hole" not in text.lower() and "countersink" not in text.lower()
    assert parse(text) == (model.file, [])


def test_what_is_wrong_adds_nothing():
    model, part = plate()
    before = to_text(model.file)
    hole = part.hole
    with pytest.raises(ValueError, match="wider than the hole"):
        hole("plate/top", (5, 5), 6, counterbore=(6, 2))
    with pytest.raises(ValueError, match="not both"):
        hole("plate/top", (5, 5), 6, counterbore=(8, 2), countersink=9)
    with pytest.raises(ValueError, match="angle is for a countersink"):
        hole("plate/top", (5, 5), 6, angle=82)
    with pytest.raises(ValueError, match="Say where"):
        hole("plate/top", [], 6)
    with pytest.raises(ValueError, match="more than 0"):
        hole("plate/top", (5, 5), 0)
    with pytest.raises(ValueError, match="more than 0"):
        hole("plate/top", (5, 5), 6, 0)
    with pytest.raises(ecad.FormulaError):
        hole("plate/top", [(5, 5), ("nothing", 5)], 6)
    assert to_text(model.file) == before


def test_an_angle_can_be_a_formula():
    model, part = plate()
    model.set_variable("head", "90 deg")
    part.hole("plate/top", (15, 20), 6, countersink=12, angle="head", name="Plate cut")
    cone = pi * 3 * (6**2 + 6 * 3 + 3**2) / 3
    assert gone(part) == pytest.approx(rod(6, 17) + cone)


def test_screws():
    """What each size has to be for the screw to go in and its head to fit."""
    assert list(SCREWS) == ["M2", "M2.5", "M3", "M4", "M5", "M6", "M8", "M10", "M12"]
    last = [0.0] * 5
    for name, screw in SCREWS.items():
        size = float(name[1:])
        assert size < screw.close < screw.normal < screw.loose
        assert screw.countersink and screw.countersink > 2 * size
        wide, deep = screw.counterbore or (0, 0)
        assert (wide > 0) == (size >= 3)
        if wide:
            # The head of a socket head cap screw is as high as the screw is thick.
            assert deep == pytest.approx(size + (0.4 if size < 8 else 0.6))
        now = [screw.close, screw.normal, screw.loose, wide, screw.countersink]
        assert all(b > a or b == 0 for a, b in zip(last, now, strict=True))
        last = now
    with pytest.raises(ecad.NotFound, match=r"There are for M2, M2\.5"):
        ecad.screw("M7")


def test_steps_without_a_name_are_named_after_their_tool():
    """As in the app, whatever they do. They count on together in each document."""
    model = ecad.new("Test")
    part = model.add_part("Extrude 3")  # The name of a part is taken too.
    outline = part.add_sketch("Outline")
    outline.rectangle(60, 40)
    slab = part.extrude(outline, 20)
    around = part.add_sketch("Around", on="XZ")
    around.rectangle(5, 30)
    part.revolve(around, "Z")
    part.hole(slab.top, (15, 20), 5)
    cut = part.cut(outline, 1)
    part.revolve(around, "Z", 90, cut=True)
    part.fillet("extrude-1/p2", 2)
    part.chamfer("extrude-1/p3", 2)
    named = {step.id: step.name for step in model.steps.values()}
    assert named == {
        "outline": "Outline",
        "extrude-1": "Extrude 1",
        "around": "Around",
        "revolve-1": "Revolve 1",
        "sketch-1": "Sketch 1",
        "extrude-2": "Extrude 2",
        "extrude-4": "Extrude 4",
        "revolve-2": "Revolve 2",
        "fillet-1": "Fillet 1",
        "chamfer-1": "Chamfer 1",
    }
    cut.operation = "add"
    assert cut.name == "Extrude 4"

    other = model.add_part("Lid", document=model.add_document("Other"))
    sketch = other.add_sketch("Lid outline")
    sketch.circle(5)
    assert other.extrude(sketch, 2).name == "Extrude 1"
