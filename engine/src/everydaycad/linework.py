"""Brings the lines of DXF and SVG files into a sketch.

`reading_lines.py` reads them, in a process of its own. This says in plain words what
went wrong there and what was left out, and adds the shapes to a sketch. The page does
the last part in `web/src/state/linework.ts`, which `edits.python.test.ts` checks.
Keep this free of the CAD libraries.
"""

import json
import ntpath
import re
from collections.abc import Callable, Collection, Mapping
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Any, Literal

from everydaycad.copying import free_name
from everydaycad.format_types import (
    Arc,
    Circle,
    Conic,
    Curve,
    Line,
    Point,
    Shape,
    Sketch,
)
from everydaycad.helper import Helper, TookTooLong
from everydaycad.relations import points_of

PATIENCE = 30  # seconds that it may work on reading one file
BIGGEST = 20 * 1024 * 1024  # bytes
BIG = 2 * 1024 * 1024  # bytes. The helper would keep the memory it took for these.
KINDS: Mapping[str, Literal["dxf", "svg"]] = {".dxf": "dxf", ".svg": "svg"}
"""By how the name ends."""

type Unit = Literal["mm", "cm", "m", "in", "ft", "px", "pt"]
UNITS: Mapping[str, float] = {
    "mm": 1,
    "cm": 10,
    "m": 1000,
    "in": 25.4,
    "ft": 304.8,
    "px": 25.4 / 96,
    "pt": 25.4 / 72,
}
"""How many mm each is. A px is what browsers take it for, 96 to the inch."""
FAR = 10
"""A drawing that is this many times its own size away from 0, 0 isn't kept there."""
SMALLEST, LARGEST = 0.1, 1e6
"""mm. Outside of these it is the unit that is wrong. In a smaller one, short lines
would be nothing once their ends are rounded."""


class NotRead(ValueError):
    """The file can't be used. The message says why."""


WHY = {
    "unreadable": "That file is broken, or only half there. Export it again.",
    "not_dxf": "That isn't a DXF file, whatever its name says.",
    "not_svg": "That isn't an SVG file, whatever its name says.",
    "dwg": "That is a DWG file, which only AutoCAD can read well. Save it as DXF.",
    "entities": "That SVG file has entities that point to other files or to each "
    "other, which isn't safe to read. Save it as a plain SVG.",
    "deep": "Too much is inside each other in that file. Ungroup it where it was made, "
    "and export it again.",
    "many": "There is too much in that file: a sketch can take 3000 shapes from one. "
    "Export only the lines you need.",
    "busy": "The computer was too busy to read that file, so it was stopped. Close "
    "other programs, and try again.",
    "slow": f"That file takes more than {PATIENCE} seconds to read, so it was stopped. "
    "Export only the lines you need.",
    "nothing": "There are no lines in that file that a sketch can use.",
    "size": f"That file is bigger than {BIGGEST // 1024 // 1024} MB. Export only the "
    "lines you need.",
    "empty": "That file is empty.",
}

LEFT: Mapping[str, tuple[str, str]] = {
    "text": ("1 text", "{} texts"),
    "table": ("1 table", "{} tables"),
    "dimension": ("1 dimension", "{} dimensions"),
    "leader": ("1 note with an arrow", "{} notes with an arrow"),
    "hatch": ("1 hatch or filled area", "{} hatches or filled areas"),
    "picture": ("1 picture", "{} pictures"),
    "point": ("1 loose point", "{} loose points"),
    "endless": ("1 endless line", "{} endless lines"),
    "double": ("1 double line", "{} double lines"),
    "link": (
        "1 link to something that isn't in the file",
        "{} links to things that aren't in the file",
    ),
    "solid": ("1 solid or surface", "{} solids or surfaces"),
    "slanted": ("1 line that doesn't lie flat", "{} lines that don't lie flat"),
    "marker": ("the arrowheads on 1 line", "the arrowheads on {} lines"),
    "deep": ("1 block too deep inside others", "{} blocks too deep inside others"),
    "hidden": ("1 hidden thing", "{} hidden things"),
    "paper": ("1 thing on a paper layout", "{} things on paper layouts"),
    "broken": ("1 broken shape", "{} broken shapes"),
    "tiny": ("1 shape too small to see", "{} shapes too small to see"),
    "twice": (
        "1 shape that is there twice",
        "{} shapes that are there more than once",
    ),
    "other": ("1 other thing", "{} other things"),
}
"""What can be left out."""

SHOWN: Mapping[str, tuple[str, str]] = {
    "clipped": (
        "1 thing is cut off by another shape in the file. Here all of it came in.",
        "{} things are cut off by another shape in the file. Here all of them came in.",
    ),
    "styles": (
        "1 style in the file can't be read here, so something hidden can have come in.",
        "{} styles in the file can't be read here, so hidden things can have come in.",
    ),
    "pivot": (
        "1 thing turns about a place of its own in the file, and can be in the wrong "
        "place here.",
        "{} things turn about a place of their own in the file, and can be in the "
        "wrong place here.",
    ),
}
"""What came in, but can look different."""


def _count(words: tuple[str, ...], many: int) -> str:
    return words[0] if many == 1 else words[1].format(many)


@dataclass(frozen=True)
class Linework:
    """What there is in a file, in its own unit."""

    name: str
    """What to call the drawing."""
    points: list[tuple[float, float]]
    smooth: list[int]
    """Which points curves go through smoothly."""
    shapes: list[dict[str, Any]]
    """As in the file format, but with numbers from 0 for its points."""
    box: tuple[float, float, float, float]
    """The lowest and highest x and y: x, y, x, y."""
    unit: Unit | None
    """None if the file doesn't say."""
    likely: Unit
    """The unit, or what is most likely."""
    keeps_place: bool
    """Whether it makes sense to leave it where the file has it."""
    warnings: list[str]
    """What was left out, and what else someone should know."""

    @property
    def size(self) -> tuple[float, float]:
        x0, y0, x1, y1 = self.box
        return x1 - x0, y1 - y0

    @property
    def middle(self) -> tuple[float, float]:
        x0, y0, x1, y1 = self.box
        return (x0 + x1) / 2, (y0 + y1) / 2


def kind_of(called: str) -> Literal["dxf", "svg"] | None:
    ending = re.search(r"\.[^.\\/]*$", called)
    return KINDS.get(ending[0].lower()) if ending else None


_helper = Helper("reading_lines.py", "reads drawings")


def read_lines(called: str, data: bytes) -> Linework:
    """What is in a DXF or SVG file with this name. Raises `NotRead` if it can't be
    used."""
    kind = kind_of(called)
    if not kind:
        raise NotRead("Only DXF and SVG files have lines for a sketch.")
    if len(data) > BIGGEST:
        raise NotRead(WHY["size"])
    if not data.strip():
        raise NotRead(WHY["empty"])
    job = {"kind": kind, "seconds": PATIENCE}
    try:
        try:
            _, sent = _helper.ask(job, data)
        except EOFError:  # Something else may have stopped it. A real crash comes back.
            _, sent = _helper.ask(job, data)
    except TookTooLong as error:
        raise NotRead(WHY["busy" if error.was_busy else "slow"]) from None
    except EOFError:
        raise NotRead(WHY["unreadable"]) from None
    if len(data) > BIG:
        _helper.stop()
    reply = json.loads(sent)
    left: dict[str, int] = reply.get("left", {})
    out = [_count(LEFT[it], left[it]) for it in LEFT if it in left]
    said = [f"Left out: {', '.join(out)}."] if out else []
    if "why" in reply:
        raise NotRead(" ".join([WHY[reply["why"]], *said]))
    said += [_count(SHOWN[it], left[it]) for it in SHOWN if it in left]
    if loose := reply["open_ends"]:
        ends = "1 end meets" if loose == 1 else f"{loose} ends meet"
        said.append(f"{ends} nothing, so those lines don't close off an area.")
    x0, y0, x1, y1 = box = tuple(reply["box"])
    size = max(x1 - x0, y1 - y0)
    is_near = max(abs(x0 + x1), abs(y0 + y1)) / 2 <= FAR * size
    if kind == "dxf" and not is_near:
        said.append("In the file it is far away from 0, 0, so its middle goes there.")
    unit = reply["unit"] or None
    return Linework(
        name=" ".join(re.sub(r"\.[^.]*$", "", ntpath.basename(called)).split())[:60]
        or "Drawing",
        points=[(x, y) for x, y in reply["points"]],
        smooth=reply["smooth"],
        shapes=reply["shapes"],
        box=box,
        unit=unit,
        likely=unit or ("mm" if kind == "dxf" else "px"),
        keeps_place=kind == "dxf" and is_near,
        warnings=said,
    )


def read_file(path: Path) -> Linework:
    if path.stat().st_size > BIGGEST:
        raise NotRead(WHY["size"])
    return read_lines(path.name, path.read_bytes())


PREFIXES = {"line": "l", "arc": "a", "circle": "o", "curve": "s", "conic": "k"}


def add_lines(
    sketch: Sketch,
    lines: Linework,
    scale: float,
    shift: tuple[float, float],
    new_id: Callable[[str], str],
) -> tuple[str, list[str]]:
    """Add everything to a sketch, as one drawing: first times `scale`, and then moved.
    Gives back what the drawing is called, and the ids of its shapes."""
    size = max(lines.size) * scale
    if not SMALLEST <= size <= LARGEST:
        message = f"That would make it {size:g} mm big, and it has to be between"
        raise ValueError(f"{message} {SMALLEST:g} mm and {LARGEST / 1e6:g} km.")
    name = free_name([shape.drawing for shape in sketch.shapes], lines.name)
    smooth = set(lines.smooth)
    ids: list[str] = []
    for number, (x, y) in enumerate(lines.points):
        ids.append(new_id("p"))
        at = _rounded(x * scale + shift[0]), _rounded(y * scale + shift[1])
        type = "smooth" if number in smooth else "corner"
        sketch.points.append(Point(id=ids[-1], at=at, type=type))
    made: list[str] = []
    for shape in lines.shapes:
        id = new_id(PREFIXES[shape["kind"]])
        sketch.shapes.append(_shape(shape, id, name, ids, scale))
        made.append(id)
    return name, made


def _rounded(value: float, digits: int = 6) -> float:
    """A 5 goes up, as in the page. `round` goes to the even one."""
    near = round(value, digits)
    if abs(abs(value - near) * 10**digits - 0.5) < 1e-3:
        one = Decimal(1).scaleb(-digits)
        near = float(Decimal(value).quantize(one, ROUND_HALF_UP))
    return near + 0.0


def _shape(
    shape: Mapping[str, Any], id: str, drawing: str, ids: list[str], scale: float
) -> Shape:
    def point(field: str) -> str:
        return ids[shape[field]]

    def handle(field: str) -> tuple[float, float]:
        x, y = shape[field]
        return _rounded(x * scale), _rounded(y * scale)

    if shape["kind"] == "circle":
        radius = _rounded(shape["radius"] * scale)
        center = point("center")
        return Circle(
            id=id, kind="circle", drawing=drawing, center=center, radius=radius
        )
    start, end = point("start"), point("end")
    match shape["kind"]:
        case "line":
            return Line(id=id, kind="line", drawing=drawing, start=start, end=end)
        case "arc":
            return Arc(
                id=id,
                kind="arc",
                drawing=drawing,
                center=point("center"),
                start=start,
                end=end,
            )
        case "curve":
            return Curve(
                id=id,
                kind="curve",
                drawing=drawing,
                start=start,
                end=end,
                start_handle=handle("start_handle"),
                end_handle=handle("end_handle"),
            )
        case _:
            return Conic(
                id=id,
                kind="conic",
                drawing=drawing,
                start=start,
                end=end,
                corner=point("corner"),
                rho=_rounded(shape["rho"], 9),
            )


def scale_shapes(
    sketch: Sketch, shapes: Collection[str], by: float, about: tuple[float, float]
) -> None:
    """Make these shapes this many times as big. The place `about` stays."""
    points: set[str] = set()
    for shape in sketch.shapes:
        if shape.id not in shapes:
            continue
        points.update(points_of(shape))
        if isinstance(shape, Circle):
            shape.radius = _rounded(shape.radius * by)
        if isinstance(shape, Curve):
            for side in ("start_handle", "end_handle"):
                if handle := getattr(shape, side):
                    x, y = handle
                    setattr(shape, side, (_rounded(x * by), _rounded(y * by)))
    for point in sketch.points:
        if point.id in points:
            x, y = (a + (at - a) * by for a, at in zip(about, point.at, strict=True))
            point.at = _rounded(x), _rounded(y)
