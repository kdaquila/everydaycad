"""Building only what changed gives exactly what building from scratch does."""

import json
import random
import re
import sys
from collections.abc import Callable
from contextlib import suppress
from io import BytesIO
from math import hypot
from typing import Any, override

import pytest
from build123d import Compound, Solid, Vector, export_brep
from dormant import only_awake

import everydaycad as ecad
from everydaycad import drawing, format, naming, reach
from everydaycad import format_types as ft
from everydaycad import message_types as mt
from everydaycad import rebuild as module
from everydaycad.areas import find_areas
from everydaycad.format import to_text
from everydaycad.format_types import EcadFile
from everydaycad.formulas import Formulas
from everydaycad.memory import Memory, Shelf
from everydaycad.outside import with_outside
from everydaycad.rebuild import Outdated, Rebuild, rebuild
from everydaycad.solver import solve
from everydaycad.worker import After, Answer, Before, Build, Preview, Question, _Desk

type Data = dict[str, Any]


@pytest.fixture(scope="module", autouse=True)
def shared_memory() -> None:
    """Nothing is shared here, as building it is what these test."""


SOLID = {"extrude", "revolve", "sweep"}  # the steps that make something solid


class NoPipe:
    def send(self, obj: object, /) -> None: ...
    def recv(self) -> None: ...
    def poll(self, timeout: float, /) -> bool:
        return False


def sent(desk: _Desk, data: bytes) -> bytes:
    """What the page gets: every name, problem, measure, triangle, sketch and plane."""
    return desk._build(Build("a", "1", data)).message


def test_says_at_once_that_the_step_someone_waits_for_fails():
    heard: list[object] = []

    class Pipe(NoPipe):
        @override
        def send(self, obj: object, /) -> None:
            heard.append(obj)

    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("Outline")
    sketch.rectangle(20, 20)
    part.extrude(sketch, 8, name="Plate")
    part.fillet("plate/p1", 50, name="Soft")
    build = Build("a", "1", to_text(model.file).encode())
    for first, early in (("soft", 1), ("plate", 0), (None, 0)):
        heard.clear()
        answer = _Desk(Pipe())._do(Preview(1, 7, build, first))
        assert isinstance(answer, Answer)
        assert answer.is_last
        assert [(it.reply, it.is_last) for it in heard if isinstance(it, Answer)] == [
            (mt.Failing(kind="failing", reply_to=7), False)
        ] * early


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


def half_disc(x: float, y: float, radius: float) -> Data:
    ends = [[x - radius, y], [x + radius, y], [x, y]]
    return {
        "points": [{"id": f"p{i}", "at": at} for i, at in enumerate(ends, 1)],
        "shapes": [
            {"id": "l1", "kind": "line", "start": "p1", "end": "p2"},
            {"id": "a1", "kind": "arc", "center": "p3", "start": "p2", "end": "p1"},
        ],
        "constraints": [{"id": "c1", "kind": "midpoint", "items": ["p3", "l1"]}],
        "dimensions": [
            {"id": "d1", "kind": "distance", "items": ["l1"], "value": 2 * radius}
        ],
    }


def hill(x: float, y: float, height: float) -> Data:
    return {
        "points": [{"id": "p1", "at": [x, y]}, {"id": "p2", "at": [x + 8, y]}],
        "shapes": [
            {"id": "l1", "kind": "line", "start": "p1", "end": "p2"},
            {
                **{"id": "b1", "kind": "curve", "start": "p2", "end": "p1"},
                **{"start_handle": [1, height], "end_handle": [-1, height]},
            },
        ],
        "constraints": [],
        "dimensions": [
            {"id": "d1", "kind": "distance", "items": ["l1"], "value": "a + 1"}
        ],
    }


def crossing(x: float, y: float, w: float | str, h: float | str) -> Data:
    """A rectangle with a circle across one of its corners, so it has areas."""
    drawn = rectangle(x, y, w, h)
    drawn["points"].append({"id": "p5", "at": [x + 1, y + 1]})
    shape = {"id": "o1", "kind": "circle", "center": "p5", "radius": 2.5}
    drawn["shapes"].append(shape)
    return drawn


def some_areas(dice: random.Random, sketch: Data, variables: list[Data]) -> Any:
    """Some of the areas of a sketch, by name, or None for all of it."""
    try:
        drawn = with_outside(ft.Sketch.model_validate(sketch), {})
        formulas = Formulas(ft.Variable.model_validate(it) for it in variables)
        names = [it.around for it in find_areas(drawn, solve(drawn, formulas)).areas]
    except ValueError:
        return None
    if not names or dice.random() < 0.1:
        return None
    return [{"around": it} for it in dice.sample(names, dice.randint(1, len(names)))]


def tie(dice: random.Random, steps: list[Data], sketch: Data, number: int) -> None:
    """Hold a sketch to an edge or side of an earlier step, or to something in an
    earlier sketch, by a rule or a size."""
    drawn = [step for step in steps if step["kind"] == "sketch"]
    if drawn and dice.random() < 0.4:
        tie_to_sketch(dice, dice.choice(drawn[-3:]), sketch, number)
        return
    every = [step["id"] for step in steps if step["kind"] in SOLID]
    lines = [it["id"] for it in sketch["shapes"] if it["kind"] == "line"]
    if not every:
        return
    step = dice.choice(every)
    side = f"{step}/l{dice.randint(1, 4)}"
    edge = f"{side} & {step}/{dice.choice(['top', 'top', 'bottom', 'l1', 'l2'])}"
    if dice.random() < 0.4:
        size_of: Data = {"kind": "distance", "items": ["p1", edge], "value": size(dice)}
        if dice.random() < 0.5:
            size_of["items"][1] = side
        if lines and dice.random() < 0.4:
            sketch["constraints"].clear()
            size_of["items"][0] = dice.choice(lines)
            size_of |= {"kind": "angle", "value": dice.choice([30, 60, 90, 120])}
            size_of["reverse"] = dice.random() < 0.5
        sketch["dimensions"].append({"id": f"d{number}", **size_of})
        return
    kind = dice.choice(["coincident", "coincident", "parallel", "perpendicular"])
    item = "p1" if kind == "coincident" or not lines else dice.choice(lines)
    if kind != "coincident":  # Otherwise it is level already.
        sketch["constraints"].clear()
    rule = {"id": f"c{number}", "kind": kind, "items": [item, edge]}
    sketch["constraints"].append(rule)


def tie_to_sketch(dice: random.Random, other: Data, sketch: Data, number: int) -> None:
    """To a point, or a shape of the same kind as one of its own if there is any."""
    rule: Data = {"id": f"c{number}", "kind": "coincident"}
    if dice.random() < 0.3:
        point = dice.choice(other["points"])["id"]
        rule["items"] = ["p1", f"{other['id']}/{point}"]
    else:
        own = dice.choice(sketch["shapes"])
        alike = [it for it in other["shapes"] if it["kind"] == own["kind"]]
        theirs = dice.choice(alike or other["shapes"])
        kinds = ["projected", "projected", "tangent", "parallel", "equal"]
        rule |= {"kind": dice.choice(kinds)}
        rule["items"] = [own["id"], f"{other['id']}/{theirs['id']}"]
    if dice.random() < 0.7:  # Otherwise it can clash.
        sketch["constraints"].clear()
        sketch["dimensions"].clear()
    sketch["constraints"].append(rule)


def place(dice: random.Random, steps: list[Data], part: str | None = None) -> str:
    """A plane, or a face that may be there, more often than not of this part."""
    every = [step for step in steps if step["kind"] in SOLID]
    own = [step for step in every if part in (None, step["part"])]
    extrudes = [step["id"] for step in (own if dice.random() < 0.8 else every)]
    planes = [step for step in steps if step["kind"] in {"plane", "ucs"}]
    if planes and dice.random() < 0.4:
        plane = dice.choice(planes)
        return f"{plane['id']}/{plane['kind']}"
    if not extrudes or dice.random() < 0.15:
        return dice.choice(["XY", "XY", "XZ", "YZ"])
    face = (
        f"{dice.choice(extrudes)}/{dice.choice(['top'] * 6 + ['bottom', 'l1', 'l2'])}"
    )
    if dice.random() < 0.1:
        return f"{face}[near {dice.choice(extrudes)}/l{dice.randint(1, 4)}]"
    return face


def until(dice: random.Random, steps: list[Data], on: str = "") -> Data:
    """Going up to something, instead of a distance. From a face, that is often the
    other end of the same step, as most others can't be reached."""
    if on.endswith("/top") and dice.random() < 0.7:
        return {"kind": "face", "face": on.replace("/top", "/bottom")}
    faces = [
        f"{step['id']}/{side}"
        for step in steps
        if step["kind"] in SOLID
        for side in ("top", "top", "bottom", "l1", "l3", "o1")
    ]
    if faces and dice.random() < 0.6:
        return {"kind": "face", "face": dice.choice(faces)}
    return {"kind": dice.choice(["all", "next"])}


def marker(dice: random.Random, steps: list[Data], part: str, id: str) -> Data:
    """A plane, axis, point or UCS, placed in any way there is."""
    drawn = [it for it in steps if it["kind"] == "sketch"]
    shapes = {it["id"]: [shape["id"] for shape in it["shapes"]] for it in drawn}
    # Each extrude, with the sides it has.
    sides = {
        it["id"]: shapes[it["sketch"]]
        for it in steps
        if it["kind"] in SOLID and it["sketch"] in shapes
    } or {"none": ["l1"]}

    def extrude(*having: str) -> str:
        """One with such a side, if there is any."""
        fitting = [id for id, all in sides.items() if {*having} & {*all}]
        return dice.choice(fitting or [*sides])

    def made(*kinds: str) -> list[str]:
        return [f"{it['id']}/{it['kind']}" for it in steps if it["kind"] in kinds]

    def item(kinds: set[str]) -> list[str]:
        """Something in a sketch."""
        return [
            f"{sketch['id']}/{it['id']}"
            for sketch in drawn[-3:]
            for it in sketch["shapes"]
            if it["kind"] in kinds
        ]

    def edge() -> str:
        step = extrude()
        side = dice.choice(sides[step])
        return f"{step}/{side} & {step}/{dice.choice(['top', 'top', 'bottom', 'l2'])}"

    def flat() -> str:
        there = made("plane", "ucs")
        return (
            dice.choice(there) if there and dice.random() < 0.3 else place(dice, steps)
        )

    def rod() -> str:
        return f"{extrude('o1', 'a1')}/{dice.choice(['o1', 'o1', 'a1', 'l1'])}"

    def straight() -> str:
        lines = [*made("axis", "ucs"), *item({"line", "arc", "circle"})]
        return dice.choice(
            [dice.choice([*lines, "X", "Y", "Z"]), edge(), edge(), rod()]
        )

    def point() -> Data:
        step, side = extrude("l4"), dice.randint(1, 3)
        corner = f"{step}/l{side} & {step}/l{side + 1} & {step}/top"
        spots = [f"{it['id']}/{at['id']}" for it in drawn[-2:] for at in it["points"]]
        kind, on = dice.choice(
            [
                ("point", dice.choice(["origin", *spots])),
                ("point", dice.choice(["origin", *made("plane", "point", "ucs")])),
                ("corner", corner),
                ("corner", corner),
                ("middle", dice.choice([edge(), *item({"line"})])),
                ("center", dice.choice([edge(), rod(), f"{step}/bottom"])),
                ("center", dice.choice([f"{step}/top", *item({"arc", "circle"})])),
            ]
        )
        return {"kind": kind, "on": on}

    def either() -> str:
        return dice.choice([flat, straight])()

    kind = dice.choice(["plane", "plane", "axis", "point", "ucs", "ucs"])
    ways: dict[str, list[Callable[[], Data]]] = {
        "plane": [
            lambda: {"kind": "lean", "on": flat(), "offset": size(dice)},
            lambda: {"kind": "middle", "between": [flat(), flat()]},
            lambda: {"kind": "through", "through": [point(), point(), point()]},
            lambda: {"kind": "square", "on": straight(), "through": point()},
            lambda: {
                "kind": "touching",
                "on": rod(),
                "angle": dice.choice([0, "tilt"]),
            },
        ],
        "axis": [
            lambda: {"kind": "along", "on": straight(), "reverse": dice.random() < 0.3},
            lambda: {"kind": "through", "through": [point(), point()]},
            lambda: {"kind": "square", "on": flat(), "through": point()},
            lambda: {"kind": "meeting", "between": [flat(), flat()]},
        ],
        "point": [
            point,
            lambda: {"kind": "measured", "on": flat(), "at": [size(dice), 1]},
            lambda: {"kind": "meeting", "on": straight(), "through": either()},
        ],
        "ucs": [
            lambda: {"at": point()},
            lambda: {"at": point(), "offset": [0, 0, dice.choice(["a / 2", 2])]},
            lambda: {"at": point(), "z": either(), "turn": dice.choice([0, "tilt"])},
            lambda: {
                **{"at": point(), "z": either(), "x": either()},
                **{"reverse": dice.random() < 0.5, "offset": [1, size(dice), 0]},
            },
        ],
    }
    where = dice.choice(ways[kind])()
    step = {"id": f"{id}-{kind}", "name": id, "kind": kind, "place": where}
    return {**step, "part": dice.choice([part, None])}


def an_edge(dice: random.Random, extrudes: list[Data]) -> str:
    """One that a rectangle has. It may be gone, or never have been there."""
    made = dice.choice(extrudes)
    step = made["id"]
    if made["kind"] == "sweep" and dice.random() < 0.8:
        tag = "" if made["path"]["kind"] == "helix" else "(s1)"
        line = f"{step}/l{dice.randint(1, 4)}{tag}"
        return dice.choice(
            [f"{step}/p{dice.randint(1, 4)}{tag}", f"{line} & {step}/end"]
        )
    if made["kind"] == "revolve" and dice.random() < 0.7:
        return f"{step}/p{dice.randint(1, 4)}"  # The others aren't there after a turn.
    line = f"{step}/l{dice.randint(1, 4)}"
    flat = f"{step}/{dice.choice(['top', 'bottom'])}"
    return dice.choice([f"{step}/p{dice.randint(1, 4)}", f"{line} & {flat}"])


def blended(
    dice: random.Random, extrudes: list[Data], part: str, id: str, size: Any = 0
) -> Data:
    """A fillet or a chamfer, now and then with two sizes."""
    kind = dice.choice(["fillet", "chamfer"])
    names = list(dict.fromkeys(an_edge(dice, extrudes) for _ in range(3)))
    field = "radius" if kind == "fillet" else "distance"
    groups = [names] if dice.random() < 0.6 else [names[:1], names[1:]]
    return {
        "id": id,
        "name": id,
        "kind": kind,
        "part": part,
        "groups": [
            {"edges": edges, field: size or dice.choice([0.5, 0.3, 1, "a / 12"])}
            for edges in groups
            if edges
        ],
    }


def turned(dice: random.Random) -> Data:
    """How far a revolve turns."""
    if dice.random() < 0.3:
        return {"kind": "full"}
    angle = dice.choice([30, 90, 180, 200, 270, 360, "tilt * 5", "a * 10"])
    if dice.random() < 0.05:
        angle = dice.choice([0, -20, 400, "gone"])
    return {"kind": "angle", "angle": angle, "both_ways": dice.random() < 0.3}


def around(dice: random.Random, steps: list[Data], sketch: Data) -> str:
    """What a revolve turns around: mostly a line of its own sketch, and otherwise
    anything straight, which often doesn't lie in the plane of the sketch."""
    lines = [it["id"] for it in sketch.get("shapes", []) if it["kind"] == "line"]
    if lines and dice.random() < 0.7:
        return f"{sketch['id']}/{dice.choice(lines)}"
    if dice.random() < 0.5:
        return dice.choice(["X", "Y", "Z"])
    fresh: Data = {}
    while fresh.get("place", {}).get("kind") != "along":
        fresh = marker(dice, steps, "", "x")
    return fresh["place"]["on"]


def route(dice: random.Random, steps: list[Data], id: str) -> tuple[list[Data], Data]:
    """Something to go along for an outline on XY, and the sketch that it is in, if it
    needs one."""
    if dice.random() < 0.3:
        path = {"kind": "helix", "axis": dice.choice(["X", "X", "Y", "Z"])}
        path |= {"pitch": dice.choice([25, "a * 5", 3]), "reverse": dice.random() < 0.5}
        far = {"turns": dice.choice([0.5, 1.2, "a / 6"])}
        return [], path | (far if dice.random() < 0.7 else {"height": "b * 2"})
    corners = {"corners": dice.choice(["sharp", "round"])}
    made = [step["id"] for step in steps if step["kind"] in SOLID]
    if made and dice.random() < 0.3:
        item = {"id": "s1", "on": f"{dice.choice(made)}/p{dice.randint(1, 4)}"}
        return [], {"kind": "along", "items": [item], **corners}
    x, up, out = dice.randint(1, 9), dice.randint(8, 20), dice.choice([-1, 1]) * 20
    ends = [[x, 0], [x, up], [x + out, up + dice.choice([0, 6])]]
    sketch: Data = {
        **{"id": f"{id}-r", "name": f"{id} route", "kind": "sketch", "on": "XZ"},
        "points": [{"id": f"p{i}", "at": at} for i, at in enumerate(ends, 1)],
        "shapes": [
            {"id": "l1", "kind": "line", "start": "p1", "end": "p2"},
            {"id": "l2", "kind": "line", "start": "p2", "end": "p3"},
        ],
        "constraints": [
            {"id": "c1", "kind": "vertical", "items": ["l1"]},
            {"id": "c2", "kind": "coincident", "items": ["p1", "x-axis"]},
        ],
        "dimensions": [
            {"id": "d1", "kind": "distance", "items": ["l1"], "value": "b + 8"}
        ],
    }
    items = [{"id": f"s{i}", "on": f"{id}-r/l{i}"} for i in (1, 2)]
    items = items[: dice.choice([1, 2, 2])]
    return [sketch], {"kind": "along", "items": items, **corners}


def with_ends(document: Data) -> None:
    """The ends of a revolve or a sweep have other names than those of an extrude."""
    others = {"revolve", "sweep"}
    revolves = {step["id"] for step in document["steps"] if step["kind"] in others}
    other = {"top": "end", "bottom": "start"}

    def swap(name: re.Match[str]) -> str:
        return f"{name[1]}/{other[name[2]]}" if name[1] in revolves else name[0]

    text = re.sub(r"([\w-]+)/(top|bottom)\b", swap, json.dumps(document["steps"]))
    document["steps"][:] = json.loads(text)


def new_steps(
    dice: random.Random, steps: list[Data], part: str, id: str, variables: list[Data]
) -> list[Data]:
    if dice.random() < 0.25:
        return [marker(dice, steps, part, id)]
    if dice.random() < 0.15:
        on = place(dice, steps)
        side = None
        if dice.random() < 0.4 and (s := [s for s in steps if s["kind"] in SOLID]):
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
    here = [s for s in steps if s["kind"] in SOLID and s["part"] == part]
    if here and dice.random() < 0.25:
        return [blended(dice, here, part, id)]
    is_first = not here
    x, y = dice.randint(1, 9), dice.randint(1, 9)
    if is_first:
        wide, high = dice.randint(12, 20), dice.choice(["a * 2", "b + 6", 15])
        drawn = rectangle(0, 0, wide, high)
    else:
        match dice.randrange(10):
            case 0 | 1:
                drawn = circle(x, y, dice.randint(1, 5))
            case 2:
                drawn = half_disc(x, y, dice.randint(2, 5))
            case 3:
                drawn = hill(x, y, dice.randint(3, 9))
            case 4 | 5:
                drawn = crossing(x, y, size(dice, 4), size(dice, 4))
            case _:
                drawn = rectangle(x, y, size(dice, 3), size(dice, 3))
        if dice.random() < 0.3:
            tie(dice, steps, drawn, 20)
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
    is_placed = on.endswith(("/plane", "/ucs"))
    if not is_first and dice.random() < (0.7 if is_placed else 0.4):
        extent = until(dice, steps, on)
    sketch = {
        "id": f"{id}-s",
        "name": id,
        "kind": "sketch",
        "part": part,
        "on": on,
        **drawn,
    }
    has_areas = any(shape["id"] == "o1" for shape in drawn["shapes"][1:])
    if dice.random() < 0.15:
        needed, path = route(dice, steps, id)
        sketch["on"] = "XY" if dice.random() < 0.9 else on
        return [
            sketch,
            *needed,
            {
                "id": id,
                "name": id,
                "kind": "sweep",
                "part": part,
                "operation": operation,
                "sketch": f"{id}-s",
                "areas": some_areas(dice, sketch, variables) if has_areas else None,
                "path": path,
                "keep_lines": dice.random() < 0.2,
            },
        ]
    if dice.random() < 0.25:
        return [
            sketch,
            {
                "id": id,
                "name": id,
                "kind": "revolve",
                "part": part,
                "operation": operation,
                "sketch": f"{id}-s",
                "areas": some_areas(dice, sketch, variables) if has_areas else None,
                "axis": around(dice, steps, sketch),
                "extent": turned(dice),
                "reverse": dice.random() < 0.5,
                "keep_lines": dice.random() < 0.2,
            },
        ]
    return [
        sketch,
        {
            "id": id,
            "name": id,
            "kind": "extrude",
            "part": part,
            "operation": operation,
            "sketch": f"{id}-s",
            "areas": some_areas(dice, sketch, variables) if has_areas else None,
            "extent": extent,
            **shaped(dice, drawn, 0.1 if is_first else 0.3),
            "reverse": into if dice.random() < 0.9 else not into,
            "keep_lines": dice.random() < 0.2,
        },
    ]


def shaped(dice: random.Random, drawn: Data, often: float = 0.3) -> Data:
    """A taper and widths for an extrude, or neither."""

    def small() -> float | str:
        return dice.choice([0.2, 0.5, 1, 1.5, -0.3, -0.6, -1, "a / 10", "b / -20"])

    def lean() -> float | str:
        return dice.choice([2, 5, 12, -3, -8, "tilt / 2", 45, 88, 95, 0])

    def width(number: int) -> Data:
        made: Data = {"id": f"w{number}", "depth": dice.choice([0.5, 1, "a / 5", 2])}
        if is_round and dice.random() < 0.6:
            made["diameter"] = dice.choice([4, 7, "a + 2", 11])
        elif dice.random() < 0.9:
            made["out"] = small()
        if dice.random() < 0.4:
            made["taper"] = lean()
            if dice.random() < 0.3:
                del made["depth"]
        return made

    is_round = [it["kind"] for it in drawn.get("shapes", [])] == ["circle"]
    taper = lean() if dice.random() < often else None
    count = dice.choice([1, 1, 2, 3]) if dice.random() < often else 0
    numbers = dice.sample(range(1, 6), count)
    return {"taper": taper, "widths": [width(it) for it in numbers] or None}


def new_file(dice: random.Random) -> Data:
    values = {"a": 6, "b": 8, "c": "a + b / 4", "tilt": "a * 2 deg"}
    if dice.random() < 0.2:
        values["loop"] = "loop + 1"
    variables = [{"name": name, "value": it} for name, it in values.items()]
    documents: list[Data] = []
    for name in ("one", "two"):
        steps: list[Data] = []
        parts = [f"{name}-{letter}" for letter in "ab"]
        for number in range(8 if name == "one" else 2):
            part = dice.choice(parts)
            steps += new_steps(dice, steps, part, f"{name}{number}", variables)
        document: Data = {
            "id": name,
            "name": name,
            "parts": [{"id": part, "name": part} for part in parts],
            "steps": steps,
            "joints": [],
        }
        with_ends(document)
        documents.append(document)
    return {"version": 2, "variables": variables, "documents": documents}


def edit(dice: random.Random, data: Data, number: int) -> None:
    """Change something, whatever comes of it."""
    document = dice.choice(data["documents"][:1] * 3 + data["documents"][1:])
    steps: list[Data] = document["steps"]
    if not steps:
        return
    at = dice.randrange(len(steps))
    step = steps[at]
    sketches = [step for step in steps if step["kind"] == "sketch"] or [step]
    extrudes = [step for step in steps if step["kind"] in SOLID] or [step]
    # What breaks the most, less often.
    match dice.choice(
        [
            *range(9),
            *range(15),
            15,
            15,
            16,
            16,
            18,
            18,
            19,
            20,
            20,
            21,
            21,
            21,
        ]
    ):
        case 0 | 1:
            variable = dice.choice(data["variables"][:3])
            variable["value"] = dice.choice([size(dice), 3, 5, 9])
        case 2 | 3:
            dimensions = dice.choice(sketches).get("dimensions")
            if dimensions:
                dimension = dice.choice(dimensions)
                dimension["value"] = size(dice)
                if dice.random() < 0.3:
                    dimension["label"] = [dice.randint(-9, 9), dice.randint(-9, 9)]
        case 4 | 5:
            distance = {"kind": "distance", "distance": size(dice)}
            step = dice.choice(extrudes)
            drawn = next((it for it in steps if it["id"] == step.get("sketch")), {})
            if step["kind"] == "sweep":
                path = step["path"]
                if path["kind"] == "helix":
                    path["pitch"] = dice.choice([22, "a * 4", 40])
                else:
                    path["corners"] = dice.choice(["sharp", "round"])
            elif step["kind"] == "revolve":
                if dice.random() < 0.6:
                    step["extent"] = turned(dice)
                else:
                    step["axis"] = around(dice, steps[: steps.index(step)], drawn)
            else:
                other = until(dice, steps, drawn.get("on", ""))
                step["extent"] = distance if dice.random() < 0.6 else other
        case 6:
            step = dice.choice(extrudes)
            if step["kind"] != "sweep":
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
            before, id = steps[:at], f"new{number}"
            steps[at:at] = new_steps(dice, before, part, id, data["variables"])
        case 12:  # the name of a step, or of a line, which names its side
            step["name"], step["description"] = f"name {number}", "a"
            for shape in dice.choice(sketches).get("shapes", [])[:1]:
                shape["name"] = f"line {number}"
        case 13:
            points = dice.choice(sketches).get("points")
            if points:
                dice.choice(points)["at"] = [dice.randint(-3, 9), dice.randint(-3, 9)]
        case 15:
            some = [step for step in extrudes if step.get("areas")] or extrudes
            step = dice.choice(some)
            sketch = next((it for it in sketches if it["id"] == step.get("sketch")), {})
            step["areas"] = some_areas(dice, sketch, data["variables"])
        case 16:
            sketch = dice.choice(sketches)
            if sketch["kind"] == "sketch":
                if sketch.get("constraints") and dice.random() < 0.4:
                    sketch["constraints"].remove(dice.choice(sketch["constraints"]))
                else:
                    sketch.setdefault("constraints", [])
                    sketch.setdefault("dimensions", [])
                    tie(dice, steps[: steps.index(sketch)], sketch, 30 + number)
        case 18:
            made = [it for it in steps if "place" in it]
            if made:
                step = dice.choice(made)
                fresh: Data = {}
                while fresh.get("kind") != step["kind"]:
                    fresh = marker(dice, steps[: steps.index(step)], "", "x")
                step["place"] = fresh["place"]
        case 19:
            part = dice.choice(document["parts"])
            part["material"] = dice.choice(["brass", "acrylic", "plain"])
        case 20:
            made = [it for it in steps if "groups" in it]
            if made and extrudes != [steps[at]]:
                step = dice.choice(made)
                other = dice.choice([0.4, 0.8, "a / 10", 9])
                step.update(blended(dice, extrudes, step["part"], step["id"], other))
        case 21:
            made = [it for it in extrudes if it["kind"] == "extrude"]
            if made:
                step = dice.choice(made)
                drawn = next((it for it in steps if it["id"] == step["sketch"]), {})
                step.update(shaped(dice, drawn, 0.6))
        case _:
            document["parts"].reverse()
            step = dice.choice(extrudes)
            step["part"] = dice.choice(document["parts"])["id"]
    with_ends(document)


def combined(dice: random.Random, data: Data, number: int) -> None:
    """Use one part on the other, or change or undo that."""
    steps: list[Data] = data["documents"][0]["steps"]
    if made := [it for it in steps if it["kind"] == "combine"]:
        step = dice.choice(made)
        match dice.randrange(5):
            case 0:
                steps.remove(step)
            case 1:
                step["keep"] = not step.get("keep", False)
            case 2:
                step["others"][0]["place"] = {"moved": [dice.randint(-4, 4), 0, 2]}
            case _:
                step["operation"] = dice.choice(["join", "cut", "intersect"])
        return
    a, b = dice.sample(["one-a", "one-b"], 2)
    kind = {"kind": "combine", "operation": dice.choice(["join", "join", "cut"])}
    turned = {"angle": dice.choice([0, 30, 90]), "around": [0, 1, 0]}
    others = [{"part": b, "place": {"moved": [2, 1, 1], "turned": turned}}]
    kept = {"keep": dice.random() < 0.4}
    step = {"id": f"combine-{number}", "name": "Combine", **kind, **kept}
    at = len(steps) if dice.random() < 0.6 else dice.randrange(len(steps) // 2 + 1)
    steps.insert(at, {**step, "part": a, "others": others})


def write(data: Data) -> bytes | None:
    """The file, or None if the schema doesn't allow it."""
    try:
        file = EcadFile.model_validate(data)
        text = format.to_text(file).encode()
        format.parse(text)
    except ValueError:
        return None
    return text


def session(
    seed: int,
    edits: int,
    make: Callable[[], Memory] = Memory,
    *,
    combines: bool = False,
) -> int:
    """Edit a file for a while, with undo and going back further, and compare after
    each step. Returns how many files were compared."""
    dice, more = random.Random(seed), random.Random(seed)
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
                if combines and more.random() < 0.6:
                    combined(more, data, number)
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


# These two have every kind of step except a point, which the ones below have.
@pytest.mark.parametrize("seed", only_awake((2,), range(12)))
def test_random_edits_give_the_same_as_from_scratch(seed: int):
    session(seed, 8)


@pytest.mark.parametrize("seed", only_awake((3,), range(8)))
def test_the_same_while_parts_are_combined(seed: int):
    session(seed, 7, combines=True)


def test_all_that_is_measured_from_a_part_follows_it():
    """The random files seldom have a round part to measure from, so here is one."""
    model = ecad.new("Test")
    for name, value in (("wide", 40), ("high", 10), ("across", 8)):
        model.set_variable(name, value)
    part = model.add_part("Part")
    base = part.add_sketch("Base")
    base.rectangle("wide", 30)
    slab = part.extrude(base, "high", name="Slab")
    spot = part.add_sketch("Spot", on=slab.top)
    spot.circle("across", at=(15, 15))
    rod = part.extrude(spot, "high", name="Rod")
    side, rim = "rod/o1", part.edge("rod/o1 & rod/top")
    corner = part.corner("slab/l2 & slab/l3 & slab/top")
    plane = model.add_plane("Touch", touching=side, angle=30)
    model.add_plane("Out", slab.top, offset="high")
    model.add_plane("Middle", between=("slab/l2", rod.top))
    model.add_plane("Slope", through=(corner, rim, "origin"))
    model.add_plane("Cross", square_to=rim, through=rim)
    along = model.add_axis("Along", side)
    model.add_axis("Rim", rim, reverse=True)
    model.add_axis("Edge", "slab/l2 & slab/top")
    model.add_axis("Up", square_to="slab/l3", through=part.edge("slab/l2 & slab/top"))
    model.add_axis("Meet", where=("slab/l2", rod.top))
    model.add_point("Center", part.face(side))
    model.add_point("Spot point", on="slab/l2", at=(1, 2), offset="across")
    model.add_point("Hit", where=(along, slab.bottom))
    ucs = model.add_ucs("Frame", corner, z=plane, x="slab/l2 & slab/l3")
    peg = part.add_sketch("Peg", on=ucs)
    peg.circle(2)
    desk = _Desk(NoPipe())
    for name, value in (
        *(("wide", 40), ("wide", 50), ("high", 12), ("across", 6)),
        *(("wide", 40), ("across", 60), ("across", 8), ("high", 10)),
    ):
        model.set_variable(name, value)
        text = format.to_text(model.file).encode()
        assert sent(desk, text) == sent(_Desk(NoPipe()), text), (name, value)
        if value != 60:
            assert model.problems == []


@pytest.mark.parametrize("seed", only_awake((102,), range(100, 106)))
def test_the_same_with_hardly_any_memory(seed: int):
    def tiny() -> Memory:
        memory = Memory()
        for name in (
            "solids",
            "made",
            "flat",
            "places",
            "bases",
            "candidates",
            "outside",
            "targets",
        ):
            shelf: Shelf[Any] = getattr(memory, name)
            shelf._limit = 20 if name == "solids" else 5
        return memory

    session(seed, 5, tiny)


# What is built again, and what isn't


class Counter:
    """Builds a model over and over, and says which steps were carried out."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.memory = Memory()
        self._done: list[str] = []
        makers = ((module, name) for name in ("revolve", "along", "around", "blend"))
        watched = ((reach, "extrude"), *makers)
        for where, name in watched:
            monkeypatch.setattr(where, name, self._counted(getattr(where, name)))

    def _counted(self, real: Callable[..., object]) -> Callable[..., object]:
        def counted(step: str, *args: Any, **kwargs: Any) -> object:
            self._done.append(step)
            return real(step, *args, **kwargs)

        return counted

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
    plate = base.extrude(outline, "thick", name="Base")
    for name, at in (("Post", (10, 10)), ("Pin", (20, 20))):
        spot = base.add_sketch(f"{name} spot", on=plate.top)
        spot.circle(4, at=at)
        base.extrude(spot, "post", name=name)
    on_top = lid.add_sketch("Lid outline", on=plate.top)
    on_top.rectangle(8, 30, at=(25, 0))
    lid.extrude(on_top, "lid", name="Lid")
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
    model.steps["base"].data.description = "width"
    model.steps["outline"].group = model.steps["base"].group = "Bottom"
    model.sketches["post-spot"].data.part = None
    assert counter.build(model)[1] == []


def test_a_part_is_only_looked_over_once_for_each_step(
    monkeypatch: pytest.MonkeyPatch,
):
    """That takes the longest in a part with many steps, next to the steps."""
    seen: list[object] = []
    real = naming.is_valid

    def is_valid(shape: Solid | Compound) -> bool:
        seen.append(shape)
        return real(shape)

    monkeypatch.setattr(naming, "is_valid", is_valid)
    built = rebuild(two_parts().file)
    assert not built.problems
    assert all(part.names for part in built.parts.values())
    assert len(seen) == 2  # after the post and the pin


def test_a_sweep_is_built_again_when_its_path_changes(counter: Counter):
    model = two_parts()
    base = model.parts["base"]
    route = model.add_sketch("Route", on="XZ")
    route.path([(3, 5), (3, 20), (10, 20)])
    route.dimension("p1", "origin", value=5, kind="vertical")
    route.dimension("p1", "origin", value=3, kind="horizontal")
    route.vertical("l1")
    route.horizontal("l2")
    route.dimension("l2", value="post")
    ring = model.add_sketch("Ring", on=model.extrudes["base"].top)
    ring.circle(2, at=(3, 5))
    base.sweep(ring, [route.line_name("l1"), route.line_name("l2")], name="Rail")
    ring.set_dimension("d1", 2)
    first, done = counter.build(model)
    assert [str(problem) for problem in first.problems] == []
    assert done == ["base", "post", "pin", "lid", "rail"]
    assert counter.build(model)[1] == []

    model.set_variable("lid", 4)  # another part
    assert counter.build(model)[1] == ["lid"]
    model.sweeps["rail"].round_corners = True
    assert counter.build(model)[1] == ["rail"]
    model.set_variable("post", 7)  # what a line of the path goes by
    assert counter.build(model)[1] == ["post", "pin", "rail"]


def test_a_tie_to_a_sketch_only_goes_by_what_it_is_tied_to(counter: Counter):
    model = two_parts()
    guide = model.add_sketch("Guide", on="XY")
    ring = guide.circle(6, at=(12, 12))
    other = guide.circle(3, at=(60, 60))
    traced = model.add_sketch("Traced", on=model.extrudes["base"].top)
    traced.project(guide.line_name(ring.circle_id))
    model.parts["base"].extrude(traced, 2, name="Boss")
    counter.build(model)

    guide.set_dimension(other.diameter_id, 5)  # beside what it is tied to
    assert counter.build(model)[1] == []
    guide.set_dimension(ring.diameter_id, 8)
    built, done = counter.build(model)
    assert (built.problems, done) == ([], ["boss"])
    guide.set_dimension(ring.diameter_id, 6)
    assert counter.build(model)[1] == []


def test_a_fillet_is_built_again_when_its_edges_or_sizes_change(counter: Counter):
    model = two_parts()
    base, lid = model.parts["base"], model.parts["lid"]
    model.set_variable("soft", 2)
    corners = base.fillet(["base/p1", "base/p2"], "soft", name="Corners")
    lid.chamfer("lid/p1", 1, name="Bevel")
    done = counter.build(model)[1]
    assert done == ["base", "post", "pin", "lid", "corners", "bevel"]
    assert counter.build(model)[1] == []

    model.set_variable("soft", 3)
    assert counter.build(model)[1] == ["corners"]
    corners.add_edges("base/p3", 1)
    assert counter.build(model)[1] == ["corners"]
    corners.remove_edges("base/p1")
    assert counter.build(model)[1] == ["corners"]
    model.set_variable("post", 7)
    assert counter.build(model)[1] == ["post", "pin", "corners"]

    model.set_variable("soft", 90)  # and that it can't be done is remembered too
    built, done = counter.build(model)
    assert done == ["corners"]
    assert len(built.problems) == 1
    again, done = counter.build(model)
    assert done == []
    assert again.problems == built.problems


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


def test_what_it_goes_up_to_counts(counter: Counter):
    """The face can be on another part, and the next part can be any of them."""
    model = two_parts()
    outline = model.sketches["lid-outline"]
    outline.put_on("XY")
    lid = model.extrudes["lid"]
    lid.resize(up_to=model.extrudes["post"].top)
    built, _ = counter.build(model)
    assert built.problems == []
    assert built.parts["lid"].shape.volume == pytest.approx(8 * 30 * 11)
    model.set_variable("post", 8)
    built, done = counter.build(model)
    assert done == ["post", "pin", "lid"]
    assert built.parts["lid"].shape.volume == pytest.approx(8 * 30 * 13)

    # From above it comes down on the posts, or on the base if those are too low.
    above = model.parts["lid"].add_sketch("High up", on="XY")
    above.rectangle(1, 1, at=(100, 0))
    slab = model.add_part("Slab")
    ends = slab.add_sketch("Slab end", on="XZ")
    ends.rectangle(60, 5, at=(0, 40))
    slab.extrude(ends, 30, reverse=True, name="Slab")
    lid.resize(up_to="next")
    outline.data.on = "base/top"
    steps = model.file.documents[0].steps  # a new part can only stop at earlier ones
    steps.append(steps.pop(steps.index(lid.data)))
    built, _ = counter.build(model)
    assert built.problems == []
    assert built.parts["lid"].shape.volume == pytest.approx(8 * 30 * 35)
    ends.data.points[0].at = (0, 45)
    ends.set_dimension(ends.data.dimensions[-1].id, 45)
    built, done = counter.build(model)
    assert done == ["slab", "lid"]
    assert built.parts["lid"].shape.volume == pytest.approx(8 * 30 * 40)
    counter.build(model)
    assert counter.build(model)[1] == []


def test_what_it_turns_around_counts(counter: Counter):
    model = ecad.new("Test")
    model.set_variable("off", 0)
    block = model.add_part("Block")
    base = block.add_sketch("Base")
    base.rectangle(20, 20)
    slab = block.extrude(base, 5, name="Block")
    corner = model.add_point("Corner", on="XZ", at=("off", 0))
    axis = model.add_axis("Up", square_to="XY", through=corner)
    vase = model.add_part("Vase")
    side = vase.add_sketch("Side", on="XZ")
    side.rectangle(5, 5, at=(10, 0))
    step = vase.revolve(side, axis, 90, name="Vase")
    assert counter.build(model)[1] == ["block", "vase"]
    model.set_variable("off", -2)
    built, done = counter.build(model)
    assert done == ["vase"]
    assert built.problems == []
    model.set_variable("off", 2)
    assert counter.build(model)[1] == ["vase"]
    slab.data.name = "Other"  # another step
    assert "vase" not in counter.build(model)[1]
    step.resize(100)
    assert counter.build(model)[1] == ["vase"]
    step.turn_around(side.line_name("l4"))
    assert counter.build(model)[1] == ["vase"]
    # The same axis by another name is remembered too, but its step says other words.
    model.set_variable("off", 0)
    assert counter.build(model)[1] == []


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


def test_the_picked_areas_count(counter: Counter):
    model = ecad.new("Test")
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline")
    outline.rectangle(20, 20, at=(10, 10))
    outline.circle(10, at=(28, 17))
    left, both, right = outline.areas
    assert len({left.size, both.size, right.size}) == 3
    plate = part.extrude(outline, 5, areas=[left])
    first = counter.build(model)[0].parts["plate"].raw.volume
    for areas in ([both], [right], [left, both]):
        plate.pick_areas(areas)
        built, done = counter.build(model)
        assert done
        assert built.parts["plate"].raw.volume != pytest.approx(first)
    plate.pick_areas([left])
    built, done = counter.build(model)
    assert (built.parts["plate"].raw.volume, done) == (first, [])


def test_a_lost_area_is_still_a_problem_at_the_areas(counter: Counter):
    model = two_parts()
    base = model.parts["base"]
    spot = base.add_sketch("Cut spot")
    spot.rectangle(8, 8, at=(2, 2))
    spot.circle(3, at=(6, 6))
    hole = base.cut(spot, areas=[["o1"]], name="Hole")
    assert counter.build(model)[0].problems == []
    hole.pick_areas([["o1", "l1"]])  # Both are there, but not beside each other.
    for value in (1, 2, 3):  # The first time it is tried, and then it is remembered.
        model.set_variable("unused", value)
        built, _ = counter.build(model)
        fresh = rebuild(model.file)
        assert built.problems == fresh.problems
        [problem] = built.problems
        assert problem.where.endswith("/steps/hole/areas")


def test_a_sketch_follows_the_edge_it_is_tied_to(counter: Counter):
    model = two_parts()
    lid = model.parts["lid"]
    peg = lid.add_sketch("Peg spot")
    [line] = [peg._line(peg._point(0, 0), peg._point(4, 1))]
    [start] = [it.start for it in peg.data.shapes if isinstance(it, ft.Line)]
    peg.coincident(start, "base/l1 & base/l2")
    peg.parallel(line, "base/l2 & base/top")
    first, _ = counter.build(model)
    at = first.sketches["peg-spot"].solved.points[start]
    model.set_variable("width", 60)
    second, _ = counter.build(model)
    assert second.sketches["peg-spot"].solved.points[start] != at
    model.set_variable("width", 40)
    third, done = counter.build(model)
    assert third.sketches["peg-spot"].solved.points[start] == at
    assert done == []


def test_a_change_that_builds_nothing_draws_nothing(
    counter: Counter, monkeypatch: pytest.MonkeyPatch
):
    drawn: list[str] = []
    real = drawing.draw

    def counted(id: str, *made: Any) -> object:
        drawn.append(id)
        return real(id, *made)

    monkeypatch.setattr(drawing, "draw", counted)
    model, desk = two_parts(), _Desk(NoPipe())
    sent(desk, format.to_text(model.file).encode())
    assert sorted(drawn) == ["base", "lid"]
    counter._done.clear()
    drawn.clear()
    model.steps["base"].data.description = "Birch, as thick as width"
    model.parts["lid"].description = "Birch too"
    sent(desk, format.to_text(model.file).encode())
    assert (counter._done, drawn) == ([], [])


def test_a_sketch_has_its_new_name(counter: Counter):
    model = two_parts()
    counter.build(model)
    sketch = next(iter(model.sketches.values()))
    sketch.data.name = "Other"
    built, done = counter.build(model)
    assert (built.sketches[sketch.id].source.name, done) == ("Other", [])


def test_sorting_what_a_part_has_mixes_up_no_names():
    base = two_parts().parts["base"]
    before = [base.face(face.name).area for face in base.faces]
    names = [face.name for face in base.faces]
    base.faces.sort(key=lambda face: -face.area)
    base.edges.reverse()
    base.corners.clear()
    assert [base.face(name).area for name in names] == before
    assert base.edges and base.corners


def test_clearing_the_problems_hides_nothing():
    model = two_parts()
    model.extrudes["post"].data.sketch = "gone"
    model.problems.clear()
    assert model.problems


def test_a_tied_sketch_whose_face_is_gone_still_answers():
    model = ecad.new("Test")
    part = model.add_part("Plate")
    outline = part.add_sketch("Outline")
    outline.rectangle(20, 16)
    base = part.extrude(outline, 5, name="Base")
    top = part.add_sketch("On top", on=base.top)
    start = top._point(3, 3)
    top._line(start, top._point(6, 8))
    top.coincident(start, "base/l1 & base/l2")
    assert start not in top.loose
    base.data.sketch = "gone"
    assert start in top.loose  # What it was tied to is gone with the face.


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

    def placed(built: Rebuild) -> None:
        built.points["tip"].X = 9
        built.ucs["frame"].origin = Vector(9, 9, 9)
        built.axes["hinge"].position = Vector(9, 9, 9)

    model, other = two_parts(), two_parts()
    for each in (model, other):
        on = each.parts["base"]
        corner = on.corners[0].name
        each.add_point("Tip", corner)
        each.add_axis("Hinge", on.corners[0].name.rpartition(" & ")[0])
        each.add_ucs("Frame", corner, z="Y")
    result = model.rebuild()  # All at once, as each build takes a while.
    for spoil in (points, radius, plane, outline, raw, names, placed):
        spoil(result)
    for name in ("unused", "post", "thick"):
        model.set_variable(name, 7)
        other.set_variable(name, 7)
        other._memory = None  # so this one is built from scratch
        built, scratch = model.rebuild(), other.rebuild()
        assert exact(built) == exact(scratch)
        assert repr(built.sketches) == repr(scratch.sketches)
        for each in ("axes", "points", "ucs"):
            assert repr(getattr(built, each)) == repr(getattr(scratch, each))
        assert len(built.axes) == len(built.points) == len(built.ucs) == 1
        assert built.places["post-spot"].outline == scratch.places["post-spot"].outline


def test_can_end_at_the_step_that_someone_waits_for(monkeypatch: pytest.MonkeyPatch):
    model = two_parts()
    file = model.file
    memory = Memory()
    whole = rebuild(file, memory=memory, first="post")
    if not whole.ends_at:  # It may be a slow computer, and so end there already.
        assert whole.parts.keys() == {"base", "lid"}

    monkeypatch.setattr(module, "SOON", -1)
    model.set_variable("post", 7)
    built = rebuild(file, memory=memory, first="post")
    assert (built.ends_at, built.parts.keys()) == ("post", {"base"})
    until = file.model_copy(deep=True)
    until.documents[0].steps = until.documents[0].steps[:4]
    assert exact(built) == exact(rebuild(until))
    # The rest goes on from there, and comes out as always.
    scratch = rebuild(file)
    assert exact(rebuild(file, memory=memory)) == exact(scratch)

    # What is wrong with the step itself is said, with what to pick from instead, and
    # not what is wrong with later ones.
    model.sketches["pin-spot"].data.on = "base/gone"
    assert not rebuild(file, memory=memory, first="post").problems
    [problem] = rebuild(file, memory=memory, first="pin-spot").problems
    assert problem.where == "documents/test/steps/pin-spot/on"
    assert problem.choices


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


def test_the_page_gets_a_part_as_it_is_right_after_a_step(counter: Counter):
    model = two_parts()
    build = Build("a", "1", format.to_text(model.file).encode())
    desk = _Desk(NoPipe())
    whole = desk._build(build).message
    asked = {"id": 5, "name": "a.ecad.json", "revision": "1"}

    def after(step: str) -> mt.Shapes:
        at = mt.StepAt(document=model.file.documents[0].id, step=step)
        reply = desk._do(
            After(1, mt.ShowAfter(kind="show_after", at=at, **asked), build)
        )
        assert isinstance(reply, Answer) and isinstance(reply.reply, bytes)
        size = int.from_bytes(reply.reply[:4], "little")
        return mt.Shapes.model_validate_json(reply.reply[4 : 4 + size])

    done = len(counter._done)
    shown = after("base")
    assert (shown.reply_to, shown.ends_at, shown.revision) == (5, "base", "1")
    [base] = shown.parts
    assert base.id == "base" and base.volume == pytest.approx(40 * 30 * 5)
    [post] = after("post").parts
    assert post.volume > base.volume
    # Whatever is asked for, the engine has it already.
    assert len(counter._done) == done

    assert desk._build(build).message == whole


class Page:
    """Asks for a file as it was before one of its steps."""

    def __init__(self, model: ecad.Model) -> None:
        self.document = model.file.documents[0]
        self.build = Build("a", "1", format.to_text(model.file).encode())
        self.desk = _Desk(NoPipe())
        self.desk._build(self.build)
        self.asked = {"id": 5, "name": "a.ecad.json", "revision": "1"}

    def at(self, step: str) -> mt.StepAt:
        return mt.StepAt(document=self.document.id, step=step)

    def before(self, step: str, *parts: str) -> dict[str, mt.PartShape]:
        asked = [*(parts or (it.id for it in self.document.parts))]
        ask = mt.ShowBefore(
            kind="show_before", at=self.at(step), parts=asked, **self.asked
        )
        reply = self.desk._do(Before(1, ask, self.build))
        assert isinstance(reply, Answer) and isinstance(reply.reply, bytes)
        size = int.from_bytes(reply.reply[:4], "little")
        shapes = mt.Shapes.model_validate_json(reply.reply[4 : 4 + size])
        assert (shapes.reply_to, shapes.revision) == (5, "1")
        return {it.id: it for it in shapes.parts}

    def distance(
        self, one: tuple[str, str], other: tuple[str, str], before: str | None = None
    ) -> float | None:
        kind = "face" if one[1] else "part"
        ask = mt.Measure(
            kind="measure",
            items=[mt.Thing(kind=kind, part=it[0], name=it[1]) for it in (one, other)],
            before=self.at(before) if before else None,
            **self.asked,
        )
        reply = self.desk._do(Question(1, ask, self.build))
        assert isinstance(reply, Answer) and isinstance(reply.reply, mt.Measured)
        return reply.reply.distance


def test_the_page_gets_all_parts_as_they_are_before_a_step(counter: Counter):
    page = Page(two_parts())
    done = len(counter._done)
    volumes = {
        step: {id: round(it.volume) for id, it in page.before(step).items()}
        for step in ("outline", "post", "pin", "lid")
    }
    plate = 40 * 30 * 5
    assert volumes["outline"] == {}
    assert volumes["post"] == {"base": plate}
    assert volumes["pin"]["base"] < volumes["lid"]["base"]
    assert [*volumes["lid"]] == ["base"]
    # Only what is asked for comes, and the engine has all of it already.
    assert [*page.before("lid", "lid")] == []
    assert len(counter._done) == done
    top, pin = ("lid", "lid/top"), ("base", "pin/top")
    assert page.distance(pin, top) is not None
    assert page.distance(pin, top, "pin") is None


def test_a_copy_is_like_its_original_at_that_place():
    """It has the later steps of its original too, but not those that are left out."""
    model = ecad.new("Test")
    peg = model.add_part("Peg")
    outline = peg.add_sketch("Outline")
    outline.rectangle(10, 10)
    block = peg.extrude(outline, 10, name="Block")
    twin = model.insert_part(peg, name="Twin")
    more = peg.add_sketch("More", on=block.top)
    more.rectangle(4, 4)
    peg.extrude(more, 5, name="Knob")
    page = Page(model)
    whole = page.before("knob")
    assert whole["peg"].volume == pytest.approx(1000)
    assert whole[twin.id].volume == pytest.approx(1000)


def test_a_part_that_is_used_up_later_is_back_where_the_whole_has_it():
    model = ecad.new("Test")
    parts = [model.add_part(name) for name in ("Base", "Pin", "Far")]
    for at, part in zip((0, 10, 100), parts, strict=True):
        sketch = part.add_sketch(f"{part.name} outline")
        sketch.rectangle(10, 10, at=(at, 0))
        part.extrude(sketch, 10, name=f"{part.name} block")
    base, pin, far = parts
    base.combine(pin, name="Join")
    base.move((0, 50, 0))
    page = Page(model)
    assert [*page.before("join")] == ["base", "pin", "far"]
    pair = (pin.id, ""), (far.id, "")
    assert page.distance(*pair, "join") == pytest.approx(hypot(80, 40))
