"""Random parts from labeled building blocks. The same seed gives the same part."""

from collections.abc import Callable, Collection
from math import atan2, cos, degrees, radians, sin
from random import Random

from build123d import (
    Align,
    Axis,
    Box,
    BuildLine,
    BuildSketch,
    Cone,
    Cylinder,
    Plane,
    Polygon,
    Polyline,
    Pos,
    Rectangle,
    RectangleRounded,
    RegularPolygon,
    Rot,
    Solid,
    Spline,
    extrude,
    loft,
    make_face,
)

DOWN = (Align.CENTER, Align.CENTER, Align.MIN)
FAR = 500


def near(random: Random, low: float, high: float) -> float:
    """Mostly a round number, as in real parts."""
    step = random.choice((0.1, 0.5, 0.5, 1))
    return max(low, min(high, round(random.uniform(low, high) / step) * step))


# Whole parts


def plate(random: Random) -> Solid:
    size = (near(random, 15, 80), near(random, 15, 60), near(random, 3, 25))
    return Box(*size, align=DOWN).solid()


def disc(random: Random) -> Solid:
    return Cylinder(near(random, 6, 30), near(random, 3, 40), align=DOWN).solid()


def soft_plate(random: Random) -> Solid:
    """With corners that are round already in the sketch."""
    long, wide = near(random, 20, 80), near(random, 15, 60)
    corner = near(random, 1, min(long, wide) / 2 - 1)
    return extrude(RectangleRounded(long, wide, corner), near(random, 3, 20)).solid()


def bracket(random: Random) -> Solid:
    long, high, deep = (near(random, 20, 60) for _ in range(3))
    wall = near(random, 3, 10)
    points = [(0, 0), (long, 0), (long, wall), (wall, wall), (wall, high), (0, high)]
    return extrude(Polygon(*points, align=None), deep).solid()


def prism(random: Random) -> Solid:
    count = random.choice((3, 5, 6, 8))
    return extrude(
        RegularPolygon(near(random, 8, 30), count), near(random, 4, 40)
    ).solid()


def blade(random: Random) -> Solid:
    """A round bar with both sides cut flat, down to a round foot."""
    radius, high = near(random, 5, 20), near(random, 15, 60)
    half = near(random, radius * 0.15, radius * 0.7)
    foot = random.choice((0, near(random, 2, high / 2)))
    part = Cylinder(radius, high, align=DOWN).solid()
    part = part.rotate(Axis.Z, random.choice((0, 0, 90, 37)))
    for side in (1, -1):
        away = Pos(0, side * (half + FAR / 2), foot)
        part = part - away * Box(FAR, FAR, FAR, align=DOWN)
    return part.solid()


def flat_rod(random: Random) -> Solid:
    """With one side cut flat, as a shaft for a knob."""
    radius, high = near(random, 3, 15), near(random, 15, 50)
    cut = Pos(0, near(random, 0.2, 0.8 * radius) + FAR / 2, near(random, 0, high / 2))
    part = Cylinder(radius, high, align=DOWN) - cut * Box(FAR, FAR, FAR, align=DOWN)
    return part.solid()


def taper(random: Random) -> Solid:
    """A block with slanted sides."""
    long, wide, high = near(random, 20, 60), near(random, 15, 40), near(random, 5, 30)
    less = 2 * high * sin(radians(random.uniform(2, 20)))
    less = min(less, wide * 0.7)
    top = Plane.XY.offset(high) * Rectangle(long - less, wide - less)
    return loft([Rectangle(long, wide), top]).solid()


def cone(random: Random) -> Solid:
    low, high = near(random, 8, 30), near(random, 2, 25)
    return Cone(low, high, near(random, 5, 40), align=DOWN).solid()


def wavy(random: Random) -> Solid:
    """With one side drawn as a curve."""
    long, wide = near(random, 30, 80), near(random, 15, 40)
    dips = [
        (long * at / 4, wide + random.uniform(-0.2, 0.2) * wide) for at in (1, 2, 3)
    ]
    with BuildSketch() as sketch:
        with BuildLine():
            Polyline((0, wide), (0, 0), (long, 0), (long, wide))
            Spline((long, wide), *reversed(dips), (0, wide))
        make_face()
    return extrude(sketch.sketch, near(random, 4, 25)).solid()


BASES: dict[str, tuple[int, Callable[[Random], Solid]]] = {
    "plate": (6, plate),
    "soft plate": (3, soft_plate),
    "disc": (3, disc),
    "bracket": (3, bracket),
    "prism": (1, prism),
    "blade": (3, blade),
    "flat rod": (1, flat_rod),
    "taper": (2, taper),
    "cone": (1, cone),
    "wavy": (2, wavy),
}


# What is added to them, or cut away


def _spot(random: Random, part: Solid) -> tuple[float, float, float, float, float]:
    """A place on top of the part, how much room is there, and how high it is."""
    box = part.bounding_box()
    x = near(random, box.min.X, box.max.X)
    y = near(random, box.min.Y, box.max.Y)
    room = min(box.size.X, box.size.Y)
    return x, y, box.max.Z, room, box.size.Z


def boss(random: Random, part: Solid) -> Solid:
    x, y, top, room, high = _spot(random, part)
    peg = Cylinder(near(random, 1, room / 3), near(random, 2, 20) + high, align=DOWN)
    return part + Pos(x, y, top - high) * peg


def block(random: Random, part: Solid) -> Solid:
    x, y, top, room, high = _spot(random, part)
    size = near(random, 2, room / 1.5), near(random, 2, room / 1.5)
    turn = random.choice((0, 0, 0, 45, near(random, 5, 85)))
    peg = Box(*size, near(random, 2, 20) + high, align=DOWN)
    return part + Pos(x, y, top - high) * Rot(0, 0, turn) * peg


def hole(random: Random, part: Solid) -> Solid:
    x, y, top, room, high = _spot(random, part)
    deep = random.choice((FAR, near(random, 1, high)))
    drill = Cylinder(near(random, 1, room / 4), deep + FAR, align=DOWN)
    return part - Pos(x, y, top - deep) * drill


def pocket(random: Random, part: Solid) -> Solid:
    x, y, top, room, high = _spot(random, part)
    long, wide = near(random, 3, room), near(random, 3, room / 1.5)
    if random.random() < 0.4:
        corner = near(random, 0.5, min(long, wide) / 2 - 0.4)
        outline = RectangleRounded(long, wide, corner)
    else:
        outline = Rectangle(long, wide)
    deep = near(random, 1, high)
    return part - Pos(x, y, top - deep) * extrude(outline, deep + FAR)


def slot(random: Random, part: Solid) -> Solid:
    x, y, top, room, high = _spot(random, part)
    deep = near(random, 1, high * 0.8)
    turn = random.choice((0, 90))
    cut = Box(4 * FAR, near(random, 1, room / 3), FAR, align=DOWN)
    return part - Pos(x, y, top - deep) * Rot(0, 0, turn) * cut


def cross_hole(random: Random, part: Solid) -> Solid:
    """Through the part from the side."""
    box = part.bounding_box()
    radius = near(random, 1, max(1.5, box.size.Z / 3))
    at = Pos(near(random, box.min.X, box.max.X), 0, near(random, 0, box.max.Z))
    return part - at * Rot(90, 0, 0) * Cylinder(radius, 4 * FAR)


def rib(random: Random, part: Solid) -> Solid:
    x, y, top, _, high = _spot(random, part)
    wall, up = near(random, 1, 5), near(random, 3, 15)
    box = part.bounding_box()
    long = near(random, 4, box.size.X)
    points = [(-long / 2, -high), (long / 2, -high), (long / 2, 0), (-long / 2, up)]
    side = Plane.XZ.offset(-y - wall / 2) * Polygon(*points, align=None)
    return part + Pos(x, 0, top) * extrude(side, wall)


def slant(random: Random, part: Solid) -> Solid:
    """One corner cut off at a slant."""
    box = part.bounding_box()
    angle = random.uniform(15, 75)
    off = near(random, 1, min(box.size.X, box.size.Z) * 0.7)
    cut = Pos(box.max.X, 0, box.max.Z) * Rot(0, angle, 0) * Pos(0, 0, -off * 0.7)
    return part - cut * Box(4 * FAR, 4 * FAR, FAR, align=DOWN)


FEATURES: dict[str, tuple[int, Callable[[Random, Solid], Solid]]] = {
    "boss": (3, boss),
    "block": (3, block),
    "hole": (3, hole),
    "pocket": (3, pocket),
    "slot": (2, slot),
    "cross hole": (1, cross_hole),
    "rib": (1, rib),
    "slant": (1, slant),
}


def pick[T](random: Random, things: dict[str, tuple[int, T]]) -> tuple[str, T]:
    names = list(things)
    name = random.choices(names, [things[it][0] for it in names])[0]
    return name, things[name][1]


def mixed(seed: int, without: Collection[int] = ()) -> tuple[list[str], Solid]:
    """Like a real part: something plain, with up to three things on it or in it.

    `without` leaves out some of those, and the others stay as they are."""
    random = Random(f"{seed} base")
    name, make = pick(random, BASES)
    part, names = make(random), [name]
    count = random.choices((0, 1, 2, 3), (1, 3, 3, 2))[0]
    for number in range(count):
        if number in without:
            continue
        random = Random(f"{seed} {number}")
        feature, change = pick(random, FEATURES)
        try:
            changed = change(random, part)
            solids = changed.solids()
        except Exception:  # Any of Open CASCADE's. That part goes on without it.
            continue
        if len(solids) == 1 and solids[0].is_valid and solids[0].volume > 1:
            part = solids[0]
            names.append(feature)
    return names, part


# One question each. Each gives a part and a place on the edge to try.


def wedge(random: Random, angle: float) -> tuple[Solid, tuple[float, float, float]]:
    """Two flat faces of the same width, at this angle."""
    side = 4 if 150 < angle < 210 else 20
    a = radians(min(angle, 360 - angle))
    points = [(0, 0), (side, 0), (side * cos(a), side * sin(a))]
    if angle > 180:
        # An inner edge: what is left of a block.
        points = [(0, 0), (side, 0), (side, -40), (-40, -40), (-40, side * sin(a))]
        points += [(side * cos(a), side * sin(a))]
    high = near(random, 10, 30)
    shape = extrude(Polygon(*points, align=None), high, dir=(0, 0, 1))
    return shape.solid(), (0, 0, high / 2)


def pyramid(random: Random, count: int) -> tuple[Solid, tuple[float, float, float]]:
    """An edge that goes up to a tip where `count` edges meet."""
    radius, high = near(random, 10, 25), near(random, 8, 30)
    base = RegularPolygon(radius, count)
    point = max((tuple(it) for it in base.vertices()), key=lambda it: it[0])
    part = extrude(base, FAR)
    for at in range(count):
        turn = 360 / count * (at + 0.5)
        inner = radius * cos(radians(180 / count))
        lean = Pos(inner, 0, 0) * Rot(0, _lean(inner, high), 0)
        cut = lean * Box(4 * FAR, 4 * FAR, 4 * FAR, align=(Align.MIN,) + DOWN[:1] * 2)
        part = part - Rot(0, 0, turn) * cut
    return part.solid(), (point[0] / 2, point[1] / 2, high / 2)


def uneven_tip(
    random: Random, count: int
) -> tuple[Solid, tuple[float, float, float]] | None:
    """As `pyramid`, but each side has a direction and a slant of its own."""
    high = near(random, 10, 25)
    turns = [360 / count * (at + random.uniform(-0.3, 0.3)) for at in range(count)]
    part = Pos(0, 0, -20) * Box(80, 80, 20 + high + 1, align=DOWN)
    for turn in turns:
        lean = Pos(0, 0, high) * Rot(0, 0, turn) * Rot(0, -random.uniform(25, 65), 0)
        cut = lean * Box(FAR, FAR, FAR, align=(Align.MIN, Align.CENTER, Align.CENTER))
        part = part - cut
    solid = part.solid()
    tips = [it for it in solid.vertices() if (it - (0, 0, high)).center().length < 1e-6]
    if len(tips) != 1:
        return None
    up = [it for it in solid.edges() if it.distance_to(tips[0]) < 1e-6]
    if len(up) != count:
        return None
    return solid, tuple(random.choice(up).position_at(0.5))


def _lean(inner: float, high: float) -> float:
    return -degrees(atan2(inner, high))
