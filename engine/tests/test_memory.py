"""Building only what changed gives exactly what building from scratch does."""

import random
import re
import sys
from collections.abc import Callable
from contextlib import suppress
from io import BytesIO
from typing import Any

import pytest
from build123d import Vector, export_brep

import everydaycad as ecad
from everydaycad import format
from everydaycad import format_types as ft
from everydaycad import rebuild as module
from everydaycad.format_types import EcadFile
from everydaycad.memory import Memory, Shelf
from everydaycad.rebuild import Outdated, Rebuild, rebuild
from everydaycad.worker import Build, _Desk

type Data = dict[str, Any]


class NoPipe:
    def send(self, obj: object, /) -> None: ...
    def recv(self) -> None: ...
    def poll(self, timeout: float, /) -> bool:
        return False


def sent(desk: _Desk, data: bytes) -> bytes:
    """What the page gets: every name, problem, measure, triangle, sketch and plane."""
    return desk._build(Build("a", "1", data)).message


def exact(built: Rebuild) -> dict[str, tuple[bytes, list[list[str]], tuple[str, ...]]]:
    """Each solid as Open CASCADE writes it to a file, and all its names. The solid the
    next step would work on is in it too, with the lines it has to keep.

    Left out is Open CASCADE's note of whether a shape was ever put in another one. That
    is the first of the seven flags after each shape, and says nothing about its form.
    """

    def text(shape: Any) -> bytes:
        file = BytesIO()
        export_brep(shape, file)
        return re.sub(rb"(?m)^[01]([01]{6})(\s)", rb"\1\2", file.getvalue())

    return {
        id: (
            b"".join(map(text, (part.raw, *part.kept))),
            [*part.raw_names.values(), *part.raw_edges.values()],
            part.steps,
        )
        for id, part in built.parts.items()
    }


# Random files and edits. A size is a number or a formula, a sketch can lie on anything,
# and many of the edits break something.


def size(dice: random.Random, low: float = 1, high: float = 12) -> float | str:
    number = round(dice.uniform(low, high), 1)
    return dice.choice(
        [number, number, f"a + {number}", f"{number / 4:g} *\nb", "c", "a"]
        if dice.random() < 0.97
        else ["gone", "a +", 0, -0.0, -1, "1 / 0", "loop", '"\\b']
    )


def rectangle(x: float, y: float, w: float | str, h: float | str) -> Data:
    ends = [("p1", "p2"), ("p2", "p3"), ("p3", "p4"), ("p4", "p1")]
    at = [[x, y], [x + 10, y], [x + 10, y + 10], [x, y + 10]]
    return {
        "points": [{"id": f"p{i}", "at": at[i - 1]} for i in range(1, 5)],
        "shapes": [
            {"id": f"l{i}", "kind": "line", "start": a, "end": b}
            for i, (a, b) in enumerate(ends, 1)
        ],
        "constraints": [
            {"id": f"r{i}", "kind": kind, "items": [f"l{i}"]}
            for i, kind in enumerate(
                ["horizontal", "vertical", "horizontal", "vertical"], 1
            )
        ],
        "dimensions": [
            {"id": "d1", "kind": "distance", "items": ["l1"], "value": w},
            {"id": "d2", "kind": "distance", "items": ["l2"], "value": h},
        ],
    }


def circle(x: float, y: float, radius: float) -> Data:
    return {
        "points": [{"id": "p1", "at": [x, y]}],
        "shapes": [{"id": "o1", "kind": "circle", "center": "p1", "radius": radius}],
        "constraints": [],
        "dimensions": [],
    }


def place(dice: random.Random, steps: list[Data], part: str | None = None) -> str:
    """A plane, or a face that may be there, more often than not of this part."""
    every = [step for step in steps if step["kind"] == "extrude"]
    own = [step for step in every if part in (None, step["part"])]
    extrudes = [step["id"] for step in (own if dice.random() < 0.8 else every)]
    planes = [step["id"] for step in steps if step["kind"] == "plane"]
    if planes and dice.random() < 0.15:
        return f"{dice.choice(planes)}/plane"
    if not extrudes or dice.random() < 0.15:
        return dice.choice(["XY", "XY", "XZ", "YZ"])
    face = (
        f"{dice.choice(extrudes)}/{dice.choice(['top'] * 6 + ['bottom', 'l1', 'l2'])}"
    )
    if dice.random() < 0.1:
        return f"{face}[near {dice.choice(extrudes)}/l{dice.randint(1, 4)}]"
    return face


def new_steps(dice: random.Random, steps: list[Data], part: str, id: str) -> list[Data]:
    if dice.random() < 0.15:
        on = place(dice, steps)
        side = None
        if dice.random() < 0.4 and (s := [s for s in steps if s["kind"] == "extrude"]):
            step = dice.choice(s)["id"]
            on, side = f"{step}/l1 & {step}/top", f"{step}/{dice.choice(['l1', 'top'])}"
        return [
            {
                "id": f"{id}-lean",
                "name": id,
                "kind": "plane",
                "part": dice.choice([part, None]),
                "place": {
                    "kind": "lean",
                    "on": on,
                    "face": side,
                    "toward_x": dice.choice([0, 20, "tilt"]),
                    "toward_y": dice.choice([0, -15]),
                },
            }
        ]
    is_first = not any(
        step["kind"] == "extrude" and step["part"] == part for step in steps
    )
    x, y = dice.randint(1, 9), dice.randint(1, 9)
    drawn = (
        rectangle(0, 0, dice.randint(12, 20), dice.choice(["a * 2", "b + 6", 15]))
        if is_first
        else rectangle(x, y, size(dice, 3), size(dice, 3))
        if dice.random() < 0.6
        else circle(x, y, dice.randint(1, 5))
    )
    if dice.random() < 0.3:
        drawn["shapes"][0]["name"] = f"edge {id}"
    on = place(dice, steps, None if is_first else part)
    operation = "new" if is_first else dice.choice(["add", "cut"])
    into = operation == "cut" and "/" in on  # from a face, a cut goes into the solid
    extent: Data = {"kind": "distance", "distance": size(dice)}
    if is_first:  # Nothing else can be built if this isn't.
        on = on if dice.random() < 0.4 else "XY"
        extent["distance"] = dice.choice([4, "a", "6 +\nb / 2"])
    if dice.random() < 0.3:
        extent["back"] = size(dice)
    if not is_first and dice.random() < 0.2:
        extent = {"kind": "all"}
    return [
        {
            "id": f"{id}-s",
            "name": id,
            "kind": "sketch",
            "part": part,
            "on": on,
            **drawn,
        },
        {
            "id": id,
            "name": id,
            "kind": "extrude",
            "part": part,
            "operation": operation,
            "sketch": f"{id}-s",
            "extent": extent,
            "reverse": into if dice.random() < 0.9 else not into,
            "keep_lines": dice.random() < 0.2,
        },
    ]


def new_file(dice: random.Random) -> Data:
    documents: list[Data] = []
    for name in ("one", "two"):
        steps: list[Data] = []
        parts = [f"{name}-{letter}" for letter in "ab"]
        for number in range(8 if name == "one" else 2):
            part = dice.choice(parts)
            steps += new_steps(dice, steps, part, f"{name}{number}")
        documents.append(
            {
                "id": name,
                "name": name,
                "parts": [{"id": part, "name": part} for part in parts],
                "steps": steps,
                "joints": [],
            }
        )
    values = {"a": 6, "b": 8, "c": "a + b / 4", "tilt": "a * 2 deg"}
    if dice.random() < 0.2:
        values["loop"] = "loop + 1"
    return {
        "version": 1,
        "variables": [{"name": name, "value": it} for name, it in values.items()],
        "documents": documents,
    }


def edit(dice: random.Random, data: Data, number: int) -> None:
    """Change something, whatever comes of it."""
    document = dice.choice(data["documents"][:1] * 3 + data["documents"][1:])
    steps: list[Data] = document["steps"]
    if not steps:
        return
    at = dice.randrange(len(steps))
    step = steps[at]
    sketches = [step for step in steps if step["kind"] == "sketch"] or [step]
    extrudes = [step for step in steps if step["kind"] == "extrude"] or [step]
    match dice.choice([*range(9), *range(15)]):  # what breaks the most, less often
        case 0 | 1:
            variable = dice.choice(data["variables"][:3])
            variable["value"] = dice.choice([size(dice), 3, 5, 9])
        case 2 | 3:
            dimensions = dice.choice(sketches).get("dimensions")
            if dimensions:
                dice.choice(dimensions)["value"] = size(dice)
        case 4 | 5:
            dice.choice(extrudes)["extent"] = {
                "kind": "distance",
                "distance": size(dice),
            }
        case 6:
            step = dice.choice(extrudes)
            step["reverse"] = not step.get("reverse", False)
        case 7:
            step = dice.choice(extrudes)
            step["operation"] = dice.choice(["add", "cut", "new"])
        case 8:
            step = dice.choice(sketches)
            step["on"] = place(dice, steps)
        case 9:
            del steps[at]
        case 10:
            other = dice.randrange(len(steps))
            steps[at], steps[other] = steps[other], steps[at]
        case 11:
            part = dice.choice(document["parts"])["id"]
            steps[at:at] = new_steps(dice, steps[:at], part, f"new{number}")
        case 12:  # the name of a step, or of a line, which names its side
            step["name"], step["note"] = f"name {number}", "a"
            for shape in dice.choice(sketches).get("shapes", [])[:1]:
                shape["name"] = f"line {number}"
        case 13:
            points = dice.choice(sketches).get("points")
            if points:
                dice.choice(points)["at"] = [dice.randint(-3, 9), dice.randint(-3, 9)]
        case _:
            document["parts"].reverse()
            step = dice.choice(extrudes)
            step["part"] = dice.choice(document["parts"])["id"]


def write(data: Data) -> bytes | None:
    """The file, or None if the schema doesn't allow it."""
    try:
        file = EcadFile.model_validate(data)
        text = format.to_text(file).encode()
        format.parse(text)
    except ValueError:
        return None
    return text


def session(seed: int, edits: int, make: Callable[[], Memory] = Memory) -> int:
    """Edit a file for a while, with undo and going back further, and compare after
    each step. Returns how many files were compared."""
    dice = random.Random(seed)
    data = new_file(dice)
    desk = _Desk(NoPipe())
    desk._memory = memory = make()
    history = [write(data)]
    assert history[0]
    wrong = 0  # how much is wrong with the file, as a broken one tests little
    undo = False
    for number in range(edits):
        if number:
            before = format.to_text(EcadFile.model_validate(data))
            if undo or dice.random() < 0.15:
                text = history[-2] if undo else dice.choice(history[-4:])
                assert text
                data = format.parse(text)[0].model_dump(mode="json", exclude_none=True)
            else:
                edit(dice, data, number)
                if write(data) is None:
                    data = format.parse(before)[0].model_dump(
                        mode="json", exclude_none=True
                    )
            history.append(write(data))
        text = history[-1]
        assert text
        assert sent(desk, text) == sent(_Desk(NoPipe()), text), (seed, number)
        file, _ = format.parse(text)
        ours, fresh = rebuild(file, memory=memory), rebuild(file)
        assert ours.problems == fresh.problems, (seed, number)
        undo = number > 0 and len(fresh.problems) > wrong and dice.random() < 0.7
        wrong = len(fresh.problems)
        assert exact(ours) == exact(fresh), (seed, number)
    return len(history)


@pytest.mark.parametrize("seed", range(12))
def test_random_edits_give_the_same_as_from_scratch(seed: int):
    session(seed, 8)


@pytest.mark.parametrize("seed", range(100, 106))
def test_the_same_with_hardly_any_memory(seed: int):
    def tiny() -> Memory:
        memory = Memory()
        for name in ("solids", "made", "solved", "places", "bases", "candidates"):
            shelf: Shelf[Any] = getattr(memory, name)
            shelf._limit = 20 if name == "solids" else 5
        return memory

    session(seed, 8, tiny)


# What is built again, and what isn't


class Counter:
    """Builds a model over and over, and says which steps were carried out."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.memory = Memory()
        self._done: list[str] = []
        real = module.extrude

        def counted(step: str, *args: Any, **kwargs: Any) -> object:
            self._done.append(step)
            return real(step, *args, **kwargs)

        monkeypatch.setattr(module, "extrude", counted)

    def build(self, model: ecad.Model) -> tuple[Rebuild, list[str]]:
        self._done.clear()
        text = format.to_text(model.file)
        built = rebuild(format.parse(text)[0], memory=self.memory)
        done = [*self._done]
        assert exact(built) == exact(rebuild(format.parse(text)[0]))
        return built, done


@pytest.fixture
def counter(monkeypatch: pytest.MonkeyPatch) -> Counter:
    return Counter(monkeypatch)


def two_parts() -> ecad.Model:
    """A base with a post and a hole, and a lid that lies on the base."""
    model = ecad.new("Test")
    for name, value in (("width", 40), ("thick", 5), ("post", 6), ("lid", 3)):
        model.set_variable(name, value)
    base, lid = model.add_part("Base"), model.add_part("Lid")
    outline = base.add_sketch("Outline")
    outline.rectangle("width", 30)
    plate = base.extrude(outline, "thick")
    for name, at in (("Post", (10, 10)), ("Pin", (20, 20))):
        spot = base.add_sketch(f"{name} spot", on=plate.top)
        spot.circle(4, at=at)
        base.extrude(spot, "post", name=name)
    on_top = lid.add_sketch("Lid outline", on=plate.top)
    on_top.rectangle(8, 30, at=(25, 0))
    lid.extrude(on_top, "lid")
    return model


def test_only_what_changed_is_built_again(counter: Counter):
    model = two_parts()
    first, done = counter.build(model)
    assert done == ["base", "post", "pin", "lid"]
    same, done = counter.build(model)
    assert done == []
    assert all(same.parts[id] is first.parts[id] for id in first.parts)

    model.set_variable("lid", 4)  # another part
    built, done = counter.build(model)
    assert done == ["lid"]
    assert built.parts["base"] is first.parts["base"]

    model.set_variable("post", 7)  # later steps
    assert counter.build(model)[1] == ["post", "pin"]
    model.extrudes["pin"].data.reverse = True
    assert counter.build(model)[1] == ["pin"]

    model.set_variable("width", 50)  # the face that the lid lies on stays where it is
    assert counter.build(model)[1] == ["base", "post", "pin"]
    model.set_variable("thick", 6)  # and now it moves
    assert counter.build(model)[1] == ["base", "post", "pin", "lid"]

    model.set_variable("thick", 5)  # back to what it was before
    assert counter.build(model)[1] == []
    model.set_variable("unused", 1)
    model.steps["base"].rename("Another name")
    model.steps["base"].data.note = "width"
    assert counter.build(model)[1] == []


def test_the_value_of_a_formula_counts_and_not_how_it_is_written(counter: Counter):
    model = two_parts()
    model.set_variable("far", 3)  # in no other text, not even as an id
    model.set_variable("deep", "far * 1")
    model.extrudes["lid"].data.extent = ft.DistanceExtent(
        kind="distance", distance="1 +\ndeep"
    )
    counter.build(model)
    model.set_variable("far", "1 + 2")
    assert counter.build(model)[1] == []
    model.set_variable("far", 9)  # two formulas away, and after a new line
    assert counter.build(model)[1] == ["lid"]


def test_a_side_gets_the_new_name_of_its_line(counter: Counter):
    model = two_parts()
    counter.build(model)
    model.sketches["lid-outline"].data.shapes[0].name = "front edge"
    built, done = counter.build(model)
    assert done == ["lid"]
    names = [name for each in built.parts["lid"].names.values() for name in each]
    assert "lid/front edge" in names


def test_a_step_that_gets_room_again_is_built(counter: Counter):
    """What can't be built is remembered too, but only for exactly that."""
    model = two_parts()
    pin = model.extrudes["pin"].data
    pin.operation = "cut"
    built, _ = counter.build(model)
    assert "cut misses the part" in built.problems[0].message
    built, done = counter.build(model)
    assert (len(built.problems), done) == (1, [])
    pin.reverse = True
    built, done = counter.build(model)
    assert (built.problems, done) == ([], ["pin"])


def test_an_error_of_open_cascade_is_not_remembered(
    counter: Counter, monkeypatch: pytest.MonkeyPatch
):
    model = two_parts()

    def fail(*_: object, **__: object) -> None:
        raise RuntimeError("out of memory")

    text = format.to_text(model.file)
    with monkeypatch.context() as patch:
        patch.setattr(module, "combine", fail)
        built = rebuild(format.parse(text)[0], memory=counter.memory)
        assert len(built.problems) == 2
    built, _ = counter.build(model)
    assert built.problems == []


def test_stopping_halfway_does_no_harm(counter: Counter):
    model = two_parts()
    file = format.parse(format.to_text(model.file))[0]
    for steps in range(12):
        left = iter([False] * steps)
        with suppress(Outdated):
            rebuild(file, lambda left=left: next(left, True), counter.memory)
    built, done = counter.build(model)
    assert (built.problems, done) == ([], [])


def test_changing_a_solid_in_a_script_changes_nothing_else():
    model = two_parts()
    base = model.parts["base"]
    box = base.solid.bounding_box()
    base.solid.position = (100, 0, 0)
    model.set_variable("lid", 5)
    assert base.solid.bounding_box().min == box.min


def test_changing_a_result_in_a_script_changes_nothing_else():
    def points(built: Rebuild) -> None:
        built.sketches["outline"].solved.points["p1"] = (9, 9)

    def radius(built: Rebuild) -> None:
        radii = built.sketches["post-spot"].solved.radii
        radii.update(dict.fromkeys(radii, 9))

    def plane(built: Rebuild) -> None:
        built.sketches["post-spot"].plane.origin = Vector(0, 0, 50)

    def outline(built: Rebuild) -> None:
        built.places["post-spot"].outline[0].points.clear()

    def raw(built: Rebuild) -> None:
        built.parts["base"].raw.position = (100, 0, 0)

    def names(built: Rebuild) -> None:
        for each in built.parts["base"].raw_names.values():
            each.append("base/other")

    for spoil in (points, radius, plane, outline, raw, names):
        model, other = two_parts(), two_parts()
        spoil(model.rebuild())
        for name in ("unused", "post", "thick"):
            model.set_variable(name, 7)
            other.set_variable(name, 7)
            other._memory = None  # so this one is built from scratch
            built, scratch = model.rebuild(), other.rebuild()
            assert exact(built) == exact(scratch), spoil.__name__
            assert repr(built.sketches) == repr(scratch.sketches), spoil.__name__
            assert built.places["post-spot"].outline == (
                scratch.places["post-spot"].outline
            )


def test_how_deep_a_script_is_when_it_builds_is_not_remembered():
    model = two_parts()
    file, _ = format.parse(format.to_text(model.file))
    [lid] = [step for step in file.documents[0].steps if step.id == "lid"]
    assert isinstance(lid, ft.Extrude)
    lid.extent = ft.DistanceExtent(
        kind="distance", distance="(" * 100 + "3" + ")" * 100
    )
    memory = Memory()

    def deep(calls: int) -> Rebuild:
        return deep(calls - 1) if calls else rebuild(file, memory=memory)

    assert "lid" not in deep(sys.getrecursionlimit() - 500).parts
    assert "lid" in rebuild(file, memory=memory).parts


def test_a_shelf_forgets_what_was_not_used_for_the_longest():
    shelf = Shelf[str](6, len)
    for key, thing in ((b"a", "aa"), (b"b", "bb"), (b"c", "cc")):
        shelf.put(key, thing)
    assert shelf.get(b"a") == "aa"
    shelf.put(b"d", "dd")
    assert [shelf.get(key) for key in (b"a", b"b", b"c", b"d")] == [
        *("aa", None, "cc", "dd")
    ]
    shelf.put(b"e", "too much")  # It still stays, as it was asked for last.
    assert (len(shelf), shelf.get(b"e"), shelf.used) == (1, "too much", 8)
