"""The mechanisms of the trial. All sizes are in mm, and all of them lie in the xy plane,
drawn where they fit together. `Maker` measures the joints from there."""

import math
from dataclasses import replace

import numpy as np

from solver import Array, Assembly, Joint, Link, X, Y, Z

type Point = tuple[float, float]


class Maker:
    def __init__(self) -> None:
        self.parts = ["ground"]
        self.centers: list[Array] = [np.zeros(3)]
        self.joints: list[Joint] = []
        self.links: list[Link] = []
        self.outlines: dict[str, list[Point]] = {}

    def part(self, name: str, *outline: Point) -> str:
        self.parts.append(name)
        self.centers.append(np.array([*np.mean(outline, axis=0), 0.0]))
        self.outlines[name] = list(outline)
        return name

    def joint(
        self,
        id: str,
        kind: str,
        a: str,
        b: str,
        at: Point | Array,
        x: Array = X,
        z: Array = Z,
        at_b: Point | None = None,
    ) -> None:
        """`at_b` is where it sits on the second part, if that isn't the same place."""
        a_, b_ = self.parts.index(a), self.parts.index(b)
        spot = np.array([*at, 0.0][:3])
        other = spot if at_b is None else np.array([*at_b, 0.0])
        frame = np.array([x, np.cross(z, x), z]).T
        self.joints.append(
            Joint(
                id,
                kind,
                a_,
                b_,
                spot - self.centers[a_],
                other - self.centers[b_],
                frame,
                frame,
            )
        )

    def link(self, id: str, first: str, second: str, ratio: float) -> None:
        self.links.append(Link(id, first, second, ratio))

    def done(self) -> Assembly:
        return Assembly(self.parts, np.array(self.centers), self.joints, self.links)


def chain(count: int, length: float = 40) -> Maker:
    """Links in a row, a bit bent. With one, it is a plain hinge."""
    m = Maker()
    at, held = (0.0, 0.0), "ground"
    for i in range(count):
        way = math.radians(20 + 15 * i)
        end = (at[0] + length * math.cos(way), at[1] + length * math.sin(way))
        name = m.part(f"link{i + 1}", at, end)
        m.joint(f"hinge{i + 1}", "revolute", held, name, at)
        at, held = end, name
    return m


def meet(a: Point, ra: float, b: Point, rb: float, side: int) -> Point:
    """Where two circles cross. `side` is 1 for the crossing left of the way from a to b."""
    d = math.dist(a, b)
    along = (ra**2 - rb**2 + d**2) / (2 * d)
    out = side * math.sqrt(max(ra**2 - along**2, 0))
    ux, uy = (b[0] - a[0]) / d, (b[1] - a[1]) / d
    return a[0] + along * ux - out * uy, a[1] + along * uy + out * ux


def four_bar(
    crank: float, rod: float, rocker: float, base: float, at: float = 60
) -> Maker:
    m = Maker()
    o, c = (0.0, 0.0), (base, 0.0)
    a = (crank * math.cos(math.radians(at)), crank * math.sin(math.radians(at)))
    b = meet(a, rod, c, rocker, 1)
    m.part("crank", o, a)
    m.part("rod", a, b)
    m.part("rocker", c, b)
    m.joint("O", "revolute", "ground", "crank", o)
    m.joint("A", "revolute", "crank", "rod", a)
    m.joint("B", "revolute", "rod", "rocker", b)
    m.joint("C", "revolute", "ground", "rocker", c)
    return m


def slider_crank(crank: float = 30, rod: float = 80, at: float = 60) -> Maker:
    m = Maker()
    o = (0.0, 0.0)
    a = (crank * math.cos(math.radians(at)), crank * math.sin(math.radians(at)))
    b = (a[0] + math.sqrt(rod**2 - a[1] ** 2), 0.0)
    m.part("crank", o, a)
    m.part("rod", a, b)
    m.part("piston", (b[0] - 10, -8), (b[0] + 10, -8), (b[0] + 10, 8), (b[0] - 10, 8))
    m.joint("O", "revolute", "ground", "crank", o)
    m.joint("A", "revolute", "crank", "rod", a)
    m.joint("B", "revolute", "rod", "piston", b)
    m.joint("S", "slider", "ground", "piston", b, x=Y, z=X)
    return m


def five_bar() -> Maker:
    m = Maker()
    o, c = (0.0, 0.0), (60.0, 0.0)
    a, d = (-20.0, 35.0), (80.0, 35.0)
    b = meet(a, 65, d, 65, 1)
    for name, p, q in (
        ("left", o, a),
        ("left rod", a, b),
        ("right rod", d, b),
        ("right", c, d),
    ):
        m.part(name, p, q)
    m.joint("O", "revolute", "ground", "left", o)
    m.joint("A", "revolute", "left", "left rod", a)
    m.joint("B", "revolute", "left rod", "right rod", b)
    m.joint("D", "revolute", "right", "right rod", d)
    m.joint("C", "revolute", "ground", "right", c)
    return m


def scissors(stages: int = 10) -> Maker:
    """A scissor lift: many loops in one mechanism, and one freedom."""
    m = Maker()
    for i in range(stages):
        low, high = 30.0 * i, 30.0 * (i + 1)
        up = m.part(f"up{i}", (0, low), (60, high))
        down = m.part(f"down{i}", (60, low), (0, high))
        if i == 0:
            m.joint("foot", "revolute", "ground", up, (0, 0))
            m.joint("sliding foot", "pin-slot", "ground", down, (60, 0))
        else:
            m.joint(f"left{i}", "revolute", f"down{i - 1}", up, (0, low))
            m.joint(f"right{i}", "revolute", f"up{i - 1}", down, (60, low))
        m.joint(f"middle{i}", "revolute", up, down, (30, low + 15))
    return m


def piano(jack_linked: bool = True) -> Maker:
    """An upright action, very much simplified, with round numbers rather than a real
    piano's. The player is on the right, the string on the left.

    Contacts are pin-slots: a point of one part that stays on a line of the other. A real
    contact can also open, which joints can't show."""
    m = Maker()
    balance, wippen, jack = (0.0, 0.0), (-190.0, 95.0), (-112.0, 100.0)
    butt, damper = (-130.0, 155.0), (-206.0, 150.0)
    capstan, tip, spoon = (-120.0, 70.0), (-114.0, 150.0), (-200.0, 110.0)
    m.part("key", (230, 8), (-135, 8), (-135, -8), (230, -8), (230, 8))
    m.part(
        "wippen", wippen, (-100, 100), (-100, 90), (-120, 70), (-185, 88), spoon, wippen
    )
    m.part(
        "jack",
        (-109, 100),
        tip,
        (-118, 150),
        (-116, 100),
        (-85, 98),
        (-85, 94),
        (-109, 100),
    )
    m.part(
        "butt", (-138, 155), tip, (-120, 168), (-160, 283), (-178, 281), (-178, 291),
        (-158, 291), (-128, 172), (-138, 155),
    )  # fmt: skip
    m.part(
        "damper", (-203, 110), (-209, 110), (-210, 225), (-225, 225), (-225, 250),
        (-218, 250), (-218, 232), (-204, 232), (-203, 110),
    )  # fmt: skip
    m.joint("balance rail", "revolute", "ground", "key", balance)
    m.joint("wippen flange", "revolute", "ground", "wippen", wippen)
    m.joint("jack flange", "revolute", "wippen", "jack", jack)
    m.joint("butt flange", "revolute", "ground", "butt", butt)
    m.joint("damper flange", "revolute", "ground", "damper", damper)
    # The capstan stands on the key and pushes along the wippen's underside.
    m.joint("capstan", "pin-slot", "key", "wippen", capstan)
    lean = np.array([math.cos(0.3), math.sin(0.3), 0])
    m.joint("jack tip", "pin-slot", "butt", "jack", tip, x=lean)
    m.joint("spoon", "pin-slot", "damper", "wippen", spoon, x=Y)
    if jack_linked:
        # Stands for the regulating button, which turns the jack away as the wippen rises.
        m.link("let-off", "wippen flange", "jack flange", -0.6)
    return m


def broken() -> dict[str, Maker]:
    """What the solver has to say something about."""
    found = {}
    m = found["piano, a second hinge on the same pin"] = piano()
    m.joint("extra", "revolute", "ground", "butt", (-130, 155))
    m = found["piano, a second hinge 5 mm away"] = piano()
    m.joint("extra", "revolute", "ground", "butt", (-130, 155), at_b=(-130, 160))
    m = found["piano, a hinge that locks it"] = piano()
    m.joint("extra", "revolute", "key", "butt", (-130, 155))
    m = found["piano, two motion links that disagree"] = piano()
    m.link("other", "wippen flange", "jack flange", -0.9)
    m = found["four-bar, with a brace"] = four_bar(30, 80, 60, 90)
    a, c = m.outlines["crank"][1], (90.0, 0.0)
    m.part("brace", a, c)
    m.joint("brace A", "revolute", "crank", "brace", a)
    m.joint("brace C", "revolute", "ground", "brace", c)
    m = found["four-bar, rod far too short"] = four_bar(30, 80, 60, 120)
    m.joints[2] = replace(m.joints[2], at_a=m.joints[2].at_a * -0.5)  # 20 mm long
    m = found["three parallel cranks"] = four_bar(40, 100, 40, 100)
    a, b = m.outlines["rod"]
    middle = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
    m.part("third", (50, 0), middle)
    m.joint("third bottom", "revolute", "ground", "third", (50, 0))
    m.joint("third top", "revolute", "rod", "third", middle)
    m = found["straight arm between two pins"] = Maker()
    m.part("one", (0, 0), (40, 0))
    m.part("two", (40, 0), (80, 0))
    m.joint("left", "revolute", "ground", "one", (0, 0))
    m.joint("middle", "revolute", "one", "two", (40, 0))
    m.joint("right", "revolute", "ground", "two", (80, 0))
    return found
