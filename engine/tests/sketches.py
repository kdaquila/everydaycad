"""Sketches to solve and drag, and a check of their constraints.

The check uses its own formulas, so a mistake in the solver's equations shows.
"""

import math
from collections.abc import Iterator

from pydantic import TypeAdapter

from everydaycad.format_types import (
    Arc,
    Conic,
    Constraint,
    Curve,
    Dimension,
    Line,
    Shape,
    Sketch,
    SymmetryConstraint,
)
from everydaycad.formulas import Formulas
from everydaycad.relations import Place, centers

type Spot = tuple[float, float]


class Drawing:
    """Builds a sketch, one thing at a time."""

    def __init__(self) -> None:
        self.points: dict[str, Spot] = {}
        self.shapes: list[dict[str, object]] = []
        self.constraints: list[dict[str, object]] = []
        self.dimensions: list[dict[str, object]] = []

    def point(self, x: float, y: float) -> str:
        id = f"p{len(self.points) + 1}"
        self.points[id] = (x, y)
        return id

    def _shape(self, letter: str, kind: str, **fields: object) -> str:
        id = f"{letter}{len(self.shapes) + 1}"
        self.shapes.append({"id": id, "kind": kind, **fields})
        return id

    def line(self, start: str, end: str) -> str:
        return self._shape("l", "line", start=start, end=end)

    def arc(self, center: str, start: str, end: str) -> str:
        return self._shape("a", "arc", center=center, start=start, end=end)

    def circle(self, center: str, radius: float) -> str:
        return self._shape("o", "circle", center=center, radius=radius)

    def curve(self, start: str, end: str) -> str:
        return self._shape("s", "curve", start=start, end=end)

    def rule(self, kind: str, *items: str, about: str | None = None) -> str:
        id = f"c{len(self.constraints) + 1}"
        more = {"about": about} if about else {}
        self.constraints.append({"id": id, "kind": kind, "items": items, **more})
        return id

    def size(self, kind: str, value: float | str, *items: str) -> str:
        id = f"d{len(self.dimensions) + 1}"
        self.dimensions.append(
            {"id": id, "kind": kind, "items": list(items), "value": value}
        )
        return id

    def rectangle(self, x: float, y: float, w: float, h: float) -> list[str]:
        """Level and upright, with no sizes. Gives its corners and then its lines."""
        spots = [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]
        p = [self.point(*spot) for spot in spots]
        lines = [self.line(p[n], p[(n + 1) % 4]) for n in range(4)]
        for n, line in enumerate(lines):
            self.rule("vertical" if n % 2 else "horizontal", line)
        return p + lines

    def sketch(self) -> Sketch:
        return Sketch(
            id="s",
            name="S",
            kind="sketch",
            on="XY",
            points=[{"id": id, "at": at} for id, at in self.points.items()],
            shapes=TypeAdapter(list[Shape]).validate_python(self.shapes),
            constraints=TypeAdapter(list[Constraint]).validate_python(self.constraints),
            dimensions=TypeAdapter(list[Dimension]).validate_python(self.dimensions),
        )

    @property
    def rules(self) -> int:
        return len(self.constraints) + len(self.dimensions)


def slanted(corners: int = 61) -> Drawing:
    """A wavy outline of slanted lines, with a fillet at every corner."""
    drawing = Drawing()
    middle = [
        (
            (150 + 25 * (-1) ** n) * math.cos(2 * math.pi * n / corners + 0.1),
            (150 + 25 * (-1) ** n) * math.sin(2 * math.pi * n / corners + 0.1),
        )
        for n in range(corners)
    ]
    ends: list[tuple[str, str]] = []
    radius = 2.0
    for n, corner in enumerate(middle):
        before = _way(corner, middle[n - 1])
        after = _way(corner, middle[(n + 1) % corners])
        half = math.acos(sum(a * b for a, b in zip(before, after, strict=True))) / 2
        along = radius / math.tan(half)
        start = _go(corner, before, along)
        end = _go(corner, after, along)
        out = _way((0, 0), (before[0] + after[0], before[1] + after[1]))
        center = _go(corner, out, radius / math.sin(half))
        a, b, c = (drawing.point(*spot) for spot in (start, end, center))
        left = before[0] * after[1] - before[1] * after[0] < 0
        drawing.arc(c, *((a, b) if left else (b, a)))
        ends.append((a, b))
    arcs = [str(shape["id"]) for shape in drawing.shapes]
    lines = [
        drawing.line(ends[n][1], ends[(n + 1) % corners][0]) for n in range(corners)
    ]
    for n, line in enumerate(lines):
        drawing.rule("tangent", line, arcs[n])
        drawing.rule("tangent", line, arcs[(n + 1) % corners])
        drawing.size("radius", radius, arcs[n])
        if n % 3 == 0:
            a, b = (drawing.points[p] for p in (ends[n][1], ends[(n + 1) % corners][0]))
            drawing.size("distance", math.dist(a, b), line)
    drawing.size("horizontal", abs(drawing.points[ends[0][0]][0]), "origin", ends[0][0])
    drawing.size("vertical", abs(drawing.points[ends[0][0]][1]), "origin", ends[0][0])
    return drawing


def straight(blocks: int = 23) -> Drawing:
    """A row of level rectangles, each placed from the last, with a hole in each."""
    drawing = Drawing()
    before = "origin"
    for n in range(blocks):
        corners = drawing.rectangle(n * 30 + 5, 3 + n % 4, 20, 15 + n % 5)
        p, lines = corners[:4], corners[4:]
        x, y = drawing.points[p[0]]
        bx, by = drawing.points.get(before, (0, 0))
        drawing.size("horizontal", x - bx, before, p[0])
        if y == by:
            drawing.rule("horizontal", before, p[0])
        else:
            drawing.size("vertical", abs(y - by), before, p[0])
        if n % 3:
            drawing.size("distance", 20, lines[0])
        hole = drawing.point(x + 8, y + 7)
        circle = drawing.circle(hole, 3)
        drawing.size("diameter", 6, circle)
        drawing.size("horizontal", 8, p[0], hole)
        if n % 2:
            drawing.size("vertical", 7, p[0], hole)
        before = p[1]
    return drawing


def mixed(blocks: int = 20) -> Drawing:
    """Turned rectangles in a chain, with links, holes and equal sizes."""
    drawing = Drawing()
    last: list[str] | None = None
    for n in range(blocks):
        turn = 0.35 + 0.1 * (n % 3)
        w, h = (20.0, 12.0) if n % 2 else (24.0, 14.0)
        ox, oy = n * 40.0 + 10, 10.0 * (n % 3)
        cos, sin = math.cos(turn), math.sin(turn)
        spots = [(0, 0), (w, 0), (w, h), (0, h)]
        p = [
            drawing.point(ox + x * cos - y * sin, oy + x * sin + y * cos)
            for x, y in spots
        ]
        lines = [drawing.line(p[i], p[(i + 1) % 4]) for i in range(4)]
        drawing.rule("perpendicular", lines[0], lines[1])
        drawing.rule("parallel", lines[0], lines[2])
        drawing.rule("parallel", lines[1], lines[3])
        drawing.size("distance", w, lines[0])
        if n % 2:
            drawing.size("distance", h, p[0], lines[2])
        middle = drawing.point(
            ox + (w * cos - h * sin) / 2, oy + (w * sin + h * cos) / 2
        )
        across = drawing.line(p[0], p[2])
        drawing.rule("midpoint", middle, across)
        circle = drawing.circle(middle, 3)
        if n == 0:
            drawing.rule("horizontal", "origin", p[0])
            drawing.size("horizontal", ox, "origin", p[0])
            drawing.size("angle", math.degrees(turn), base(drawing), lines[0])
            drawing.size("radius", 3, circle)
        if last:
            drawing.rule("equal", last[1], circle)
            link = drawing.line(last[0], p[0])
            drawing.size(
                "distance",
                math.dist(*(drawing.points[i] for i in (last[0], p[0]))),
                link,
            )
            if n % 3 == 0:
                x = drawing.points[p[0]][0] - drawing.points[last[0]][0]
                drawing.size("horizontal", x, last[0], p[0])
            top = drawing.point(ox, oy + 60)
            drawing.circle(top, 5)
            drawing.rule("vertical", p[0], top)
            drawing.rule(
                "tangent",
                drawing.line(
                    drawing.point(ox - 9, oy + 65), drawing.point(ox + 9, oy + 65)
                ),
                f"o{len(drawing.shapes) - 1}",
            )
        last = [p[1], circle]
    return drawing


def base(drawing: Drawing) -> str:
    """A level line to measure angles from."""
    a, b = drawing.point(0, -20), drawing.point(30, -20)
    line = drawing.line(a, b)
    drawing.rule("horizontal", line)
    drawing.size("vertical", 20, "origin", a)
    drawing.rule("vertical", "origin", a)
    drawing.size("distance", 30, line)
    return line


def every_kind() -> list[Drawing]:
    """Each has a few constraints of the kinds that the big sketches don't use."""
    mirror = Drawing()
    p = [
        mirror.point(*at)
        for at in ((0, 0), (3, 30), (9, 5), (22, 14), (-9, 6), (-20, 17))
    ]
    about = mirror.line(p[0], p[1])
    one, two = mirror.line(p[2], p[3]), mirror.line(p[5], p[4])
    mirror.rule("symmetric", one, two, about=about)
    circles = [mirror.circle(mirror.point(x, 25), 4) for x in (15, -9)]
    mirror.rule("symmetric", *circles, about=about)
    mirror.rule("symmetric", mirror.point(5, 1), mirror.point(-5, 2), about=about)

    lines = Drawing()
    p = [
        lines.point(*at)
        for at in ((0, 0), (20, 6), (1, 9), (21, 14), (30, 9), (44, 12))
    ]
    a, b, c = (lines.line(p[n], p[n + 1]) for n in (0, 2, 4))
    lines.size("distance", 8, a, b)
    lines.rule("coincident", a, c)
    lines.rule("equal", a, b)
    dot = lines.point(8, -9)
    lines.size("distance", 7, dot, a)
    lines.size("diameter", 30, b, dot)

    rounds = Drawing()
    p = [
        rounds.point(*at)
        for at in ((0, 0), (10, 0), (0, 10), (-9, 11), (-9, 15), (-13, 11))
    ]
    arc, small = rounds.arc(*p[:3]), rounds.arc(p[3], p[4], p[5])
    side = rounds.line(p[2], rounds.point(-20, 9))
    rounds.rule("tangent", arc, side)
    rounds.rule("tangent", side, small)
    outer = rounds.circle(rounds.point(30, 2), 19)
    inner = rounds.circle(rounds.point(24, 2), 13)
    rounds.rule("tangent", outer, inner)
    rounds.rule("tangent", outer, arc)
    rounds.rule("coincident", rounds.point(30, 21), outer)
    rounds.rule("equal", small, rounds.circle(rounds.point(50, 50), 5))

    chain = Drawing()  # Two arcs that run into each other, and an angle.
    p = [chain.point(*at) for at in ((0, 0), (10, 0), (0, 10), (0, 25), (-15, 25))]
    first, second = chain.arc(p[0], p[1], p[2]), chain.arc(p[3], p[4], p[2])
    chain.rule("tangent", first, second)
    chain.size("angle", -40, base(chain), chain.line(p[0], chain.point(20, -18)))
    middle = chain.point(9, -8)
    chain.rule("midpoint", middle, "l4")
    chain.rule("coincident", chain.point(5, -5), "l4")
    return [mirror, lines, rounds, chain, mixed(3), slanted(5), straight(3)]


def _way(a: Spot, b: Spot) -> Spot:
    length = math.dist(a, b)
    return (b[0] - a[0]) / length, (b[1] - a[1]) / length


def _go(a: Spot, way: Spot, length: float) -> Spot:
    return a[0] + way[0] * length, a[1] + way[1] * length


# Checking


def worst(sketch: Sketch, place: Place, formulas: Formulas | None = None) -> float:
    """How far off the worst constraint or dimension is, in mm."""
    return max((off for _, off in each_error(sketch, place, formulas)), default=0)


def each_error(
    sketch: Sketch, place: Place, formulas: Formulas | None = None
) -> Iterator[tuple[str, float]]:
    formulas = formulas or Formulas()
    at = place.points
    shapes = {shape.id: shape for shape in sketch.shapes}
    middles = centers(sketch)

    def ends(id: str) -> tuple[Spot, Spot]:
        line = shapes[id]
        assert isinstance(line, Line)
        return at[line.start], at[line.end]

    def from_line(p: Spot, line: str) -> float:
        a, b = ends(line)
        return abs(_cross(_sub(b, a), _sub(p, a))) / math.dist(a, b)

    def flip(p: Spot, line: str) -> Spot:
        a, b = (complex(*end) for end in ends(line))
        turned = a + (b - a) * ((complex(*p) - a) / (b - a)).conjugate()
        return turned.real, turned.imag

    def angle(line: str) -> float:
        a, b = ends(line)
        return math.atan2(b[1] - a[1], b[0] - a[0])

    def turned(a: str, b: str, by: float) -> float:
        return abs(math.remainder(angle(b) - angle(a) - by, math.pi)) * min(
            math.dist(*ends(a)), math.dist(*ends(b))
        )

    for shape in sketch.shapes:
        if isinstance(shape, Arc):
            radius = place.radii[shape.id]
            yield shape.id, abs(math.dist(at[shape.center], at[shape.start]) - radius)
            yield shape.id, abs(math.dist(at[shape.center], at[shape.end]) - radius)

    bent = {shape.id for shape in sketch.shapes if isinstance(shape, Curve | Conic)}
    for rule in sketch.constraints:
        if bent.intersection(rule.items) and rule.kind in {"coincident", "tangent"}:
            continue  # `curves.py` checks those.
        a, b = (*rule.items, rule.items[0])[:2]
        points = (
            ends(a) if len(rule.items) == 1 else tuple(at.get(i) for i in rule.items)
        )
        match rule.kind:
            case "horizontal" | "vertical":
                p, q = points
                assert p and q
                axis = 1 if rule.kind == "horizontal" else 0
                yield rule.id, abs(p[axis] - q[axis])
            case "coincident" if a in at and b in at:
                yield rule.id, math.dist(at[a], at[b])
            case "coincident" if a in at and b in middles:
                yield rule.id, abs(math.dist(at[a], at[middles[b]]) - place.radii[b])
            case "coincident" if a in at:
                yield rule.id, from_line(at[a], b)
            case "coincident":
                yield rule.id, max(from_line(end, a) for end in ends(b))
            case "midpoint":
                (px, py), (qx, qy) = ends(b)
                yield rule.id, math.dist(at[a], ((px + qx) / 2, (py + qy) / 2))
            case "equal" if a in middles:
                yield rule.id, abs(place.radii[a] - place.radii[b])
            case "equal":
                yield rule.id, abs(math.dist(*ends(a)) - math.dist(*ends(b)))
            case "parallel":
                yield rule.id, turned(a, b, 0)
            case "perpendicular":
                yield rule.id, turned(a, b, math.pi / 2)
            case "tangent":
                if a in middles and b in middles:
                    apart = math.dist(at[middles[a]], at[middles[b]])
                    r, s = place.radii[a], place.radii[b]
                    yield rule.id, min(abs(apart - r - s), abs(apart - abs(r - s)))
                else:
                    line, round = (a, b) if b in middles else (b, a)
                    away = from_line(at[middles[round]], line)
                    yield rule.id, abs(away - place.radii[round])
            case "symmetric" if a in at:
                yield rule.id, math.dist(flip(at[a], rule.about), at[b])
            case "symmetric" if a in middles:
                about = rule.about
                yield rule.id, math.dist(flip(at[middles[a]], about), at[middles[b]])
                yield rule.id, abs(place.radii[a] - place.radii[b])
            case _:
                assert isinstance(rule, SymmetryConstraint)
                (p, q), others = ends(a), ends(b)
                p, q = flip(p, rule.about), flip(q, rule.about)
                one = math.dist(p, others[0]) + math.dist(q, others[1])
                yield (
                    rule.id,
                    min(one, math.dist(p, others[1]) + math.dist(q, others[0])),
                )

    for size in sketch.dimensions:
        a, b = (*size.items, size.items[0])[:2]
        if size.kind == "angle":
            by = math.radians(formulas.angle(size.value))
            reach = min(math.dist(*ends(a)), math.dist(*ends(b)))
            yield (
                size.id,
                abs(math.remainder(angle(b) - angle(a) - by, math.tau)) * reach,
            )
            continue
        value = formulas.length(size.value)
        if a in middles:
            yield (
                size.id,
                abs(place.radii[a] * (1 if size.kind == "radius" else 2) - value),
            )
        elif len(size.items) == 1 or (a in at and b in at):
            p, q = ends(a) if len(size.items) == 1 else (at[a], at[b])
            lengths = {"horizontal": abs(p[0] - q[0]), "vertical": abs(p[1] - q[1])}
            yield size.id, abs(lengths.get(size.kind, math.dist(p, q)) - value)
        else:
            if a not in at and b in at:
                a, b = b, a
            points = [at[a]] if a in at else ends(a)
            twice = 2 if size.kind == "diameter" else 1
            yield size.id, max(abs(from_line(p, b) * twice - value) for p in points)


def flips(sketch: Sketch, before: Place, after: Place) -> list[str]:
    """Lines that turned by more than a right angle, and arcs that jumped past a full
    circle or nothing."""
    found: list[str] = []
    for shape in sketch.shapes:
        if isinstance(shape, Line):
            a, b = (
                _sub(p.points[shape.end], p.points[shape.start])
                for p in (before, after)
            )
            if a[0] * b[0] + a[1] * b[1] < 0:
                found.append(shape.id)
        elif isinstance(shape, Arc):
            sweeps = [_sweep(shape, place) for place in (before, after)]
            if abs(sweeps[0] - sweeps[1]) > math.pi:  # From nearly none to nearly all.
                found.append(shape.id)
    return found


def _sweep(arc: Arc, place: Place) -> float:
    (cx, cy), (ax, ay), (bx, by) = (
        place.points[id] for id in (arc.center, arc.start, arc.end)
    )
    return (math.atan2(by - cy, bx - cx) - math.atan2(ay - cy, ax - cx)) % math.tau


def _sub(a: Spot, b: Spot) -> Spot:
    return a[0] - b[0], a[1] - b[1]


def _cross(a: Spot, b: Spot) -> float:
    return a[0] * b[1] - a[1] * b[0]
