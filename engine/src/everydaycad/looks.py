"""How each part looks, and the light on it.

`looks.json` has the numbers. The page reads the same file, so both show the same. Which
part has which look is in `materials.py`.
"""

from functools import cache
from typing import Any, Literal

import numpy as np
from numpy.typing import NDArray

from everydaycad.materials import NUMBERS, Look

type Array = NDArray[np.float64]
type Light = Literal["studio", "workshop", "outdoors"]

LIGHTS: tuple[str, ...] = tuple(NUMBERS["lights"])


def screen_color(text: str) -> Array:
    """Red, green and blue from 0 to 1, as written for a screen."""
    return np.array([int(text[i : i + 2], 16) / 255 for i in (1, 3, 5)])


def linear_color(text: str) -> Array:
    """The same by the amount of light, which is what sums about light need."""
    c = screen_color(text)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def is_dark(color: str) -> bool:
    """Whether dark lines would get lost on it. The page has the same rule."""
    return float(screen_color(color) @ (0.2126, 0.7152, 0.0722)) < 0.25


class Lamps:
    """The light in one picture. `toward` points at the viewer, for a picture without
    perspective. With it, that is another way for each place, so `on` and `lit` get it.

    What the room gives takes long to add up, so it is remembered for each way that a
    surface can face or mirror, to about half a degree. Parts often face the same ways.
    """

    def __init__(self, light: Light, toward: Array) -> None:
        self._light: Light = light
        self._toward = toward
        # By how rough the surface is, or None for what comes from all around: which
        # ways are known, and what each gets.
        self._known: dict[float | None, tuple[NDArray[np.int64], Array]] = {}

    def on(self, normals: Array, look: Look, toward: Array | None = None) -> Array:
        """The colors of a surface that faces these ways, as written for a screen."""
        return to_screen(self.lit(normals, look, toward))

    def lit(self, normals: Array, look: Look, toward: Array | None = None) -> Array:
        """The same as light, for `to_screen`."""
        toward = np.broadcast_to(
            self._toward if toward is None else toward, normals.shape
        )
        base = linear_color(look.color)
        room = self._room(normals, toward, look.roughness)
        lit = _lit(normals, toward, look, base, self._light, room)
        if look.sheen.amount:
            lit = _under_sheen(normals, toward, look, self._light, room, lit)
        if look.coat.amount:
            room = self._room(normals, toward, look.coat.roughness)
            lit = _under_coat(normals, toward, look, self._light, room, lit)
        return lit * NUMBERS["exposure"]

    def _room(self, normals: Array, toward: Array, roughness: float) -> Array:
        """What the room gives from all around, and what a surface reflects of it."""
        reflected = 2 * _along(normals, toward)[:, None] * normals - toward
        soft = self._remembered(normals, None)
        return np.hstack((soft, self._remembered(reflected, _rough(roughness))))

    def _remembered(self, ways: Array, rough: float | None) -> Array:
        steps = (ways * STEPS).round().astype(np.int64) + STEPS
        wide = 2 * STEPS + 1
        asked, back = np.unique(steps @ (wide**2, wide, 1), return_inverse=True)
        known, given = self._known.get(rough, (asked[:0], np.empty((0, 3))))
        new = np.setdiff1d(asked, known)
        if len(new):
            each = np.stack(np.unravel_index(new, (wide, wide, wide)), axis=1) - STEPS
            each = _unit(each.astype(np.float64))
            pieces = np.array_split(each, len(each) // 500 + 1)
            more = [_from_room(piece, rough, self._light) for piece in pieces]
            known = np.concatenate((known, new))
            order = np.argsort(known)
            known, given = known[order], np.concatenate((given, *more))[order]
            self._known[rough] = known, given
        return given[np.searchsorted(known, asked)][back.reshape(-1)]


STEPS = 100


def _rough(roughness: float) -> float:
    return max(roughness, 0.0525)


def _from_room(ways: Array, rough: float | None, light: Light) -> Array:
    """What the room gives to a surface that faces each way, or with `rough`, what one
    reflects that mirrors that way."""
    if rough is not None:
        return _blurred(ways, rough**2, NUMBERS["lights"][light])
    around, glow = _room(light)
    return np.maximum(ways @ around.T, 0) @ glow * (4 / len(around))


def _lit(
    normals: Array, toward: Array, look: Look, base: Array, light: Light, room: Array
) -> Array:
    """What the page's Realistic mode does, apart from shadows: a room of glowing
    panels that reflect in the surface, and a sun."""
    diffuse = base * (1 - look.metalness)
    # Under lacquer, paint and wood hardly mirror anything, as in the page's `layersOf`.
    bare = 1 - look.coat.amount
    mirror = 0.04 * bare * (1 - look.metalness) + base * look.metalness
    edge = bare * (1 - look.metalness) + look.metalness
    rough = _rough(look.roughness)
    seen = np.clip(_along(normals, toward), 1e-3, 1)

    share, extra = _reflecting(seen, rough)
    color = diffuse * room[:, :3] + room[:, 3:] * (share * mirror + extra * edge)

    # The sun, with the same formulas that three.js uses.
    sun, strength = _sun(light)
    hit = np.clip(normals @ sun, 0, 1)
    shine = _shine(normals, toward, sun, rough, mirror, edge)
    return color + hit[:, None] * strength * (diffuse / np.pi + shine)


def _sun(light: Light) -> tuple[Array, Array]:
    """Which way it is, and how strong in each color."""
    sun = NUMBERS["lights"][light]["sun"]
    strength = np.pi * sun["strength"] * linear_color(sun["color"])
    return _unit(np.array(sun["from"], dtype=float)), strength


def _shine(
    normals: Array,
    toward: Array,
    sun: Array,
    rough: float,
    mirror: Array | float,
    edge: float = 1,
) -> Array:
    """The share of the sun that a surface reflects to the viewer. `mirror` is how much
    it mirrors straight on, and `edge` that at its very edge."""
    seen = np.clip(_along(normals, toward), 1e-3, 1)
    hit = np.clip(normals @ sun, 0, 1)
    half = _unit(sun + toward)
    spread = rough**4
    peak = np.clip(_along(normals, half), 0, 1) ** 2 * (spread - 1) + 1
    shade = hit * np.sqrt(spread + (1 - spread) * seen**2)
    shade += seen * np.sqrt(spread + (1 - spread) * hit**2)
    shine = spread / (np.pi * peak**2) * 0.5 / np.maximum(shade, 1e-6)
    bend = (1 - np.clip(_along(toward, half), 0, 1))[:, None] ** 5
    return shine[:, None] * (mirror + (edge - mirror) * bend)


def _under_coat(
    normals: Array, toward: Array, look: Look, light: Light, room: Array, lit: Array
) -> Array:
    """The same with a clear, shiny layer over it. It keeps back what it reflects."""
    rough = _rough(look.coat.roughness)
    seen = np.clip(_along(normals, toward), 1e-3, 1)
    share, extra = _reflecting(seen, rough)
    sun, strength = _sun(light)
    hit = np.clip(normals @ sun, 0, 1)[:, None] * strength
    shine = room[:, 3:] * (share * 0.04 + extra)
    shine += hit * _shine(normals, toward, sun, rough, 0.04)
    held = (0.04 + 0.96 * (1 - seen) ** 5)[:, None]
    return lit * (1 - look.coat.amount * held) + look.coat.amount * shine


def _under_sheen(
    normals: Array, toward: Array, look: Look, light: Light, room: Array, lit: Array
) -> Array:
    """The same with a soft glow at the edges, as three.js has it."""
    rough = max(look.sheen.roughness, 0.07)
    color = linear_color(look.sheen_color) * look.sheen.amount
    fit = 1 / (rough + 0.1)
    steep = -1.9362 + 1.0678 * rough + 0.4573 * rough**2 - 0.8469 * fit
    least = -0.6014 + 0.5538 * rough - 0.4670 * rough**2 - 0.1255 * fit
    seen = np.clip(_along(normals, toward), 1e-3, 1)
    glow = np.clip(np.exp(steep * seen + least), 0, 1)
    sun, strength = _sun(light)
    hit = np.clip(normals @ sun, 0, 1)
    side = np.maximum(
        1 - np.clip(_along(normals, _unit(sun + toward)), 0, 1) ** 2, 0.0078
    )
    spread = (2 + rough**-2) * side ** (rough**-2 / 2) / (2 * np.pi)
    spread *= np.clip(1 / (4 * np.maximum(hit + seen - hit * seen, 1e-6)), 0, 1)
    added = room[:, :3] * glow[:, None] + (hit * spread)[:, None] * strength
    return lit * (1 - color.max() * glow)[:, None] + added * color


def _unit(vector: Array) -> Array:
    return vector / np.linalg.norm(vector, axis=-1, keepdims=True)


def _along(some: Array, others: Array) -> Array:
    """How far each way goes along the other one beside it."""
    return (some * others).sum(axis=1)


def _spiral(count: int) -> tuple[Array, Array]:
    """Evenly spread numbers from 0 to 1, each with an angle."""
    steps = np.arange(count) + 0.5
    return steps / count, steps * np.pi * (3 - np.sqrt(5))


@cache
def _room(light: Light) -> tuple[Array, Array]:
    """Directions all around, and what glows in each."""
    height, turn = _spiral(4096)
    z = 1 - 2 * height
    wide = np.sqrt(1 - z**2)
    ways = np.stack((wide * np.cos(turn), wide * np.sin(turn), z), axis=1)
    return ways, _glow(ways, NUMBERS["lights"][light])


def _glow(ways: Array, preset: dict[str, Any]) -> Array:
    """What there is to see in each direction from the middle of the room."""
    colors = np.tile(np.array(preset["around"], dtype=float), (len(ways), 1))
    nearest = np.full(len(ways), np.inf)
    for panel in preset["panels"]:
        at = np.array(panel["at"], dtype=float)
        facing = -_unit(at)
        across = np.cross((0, 1, 0), facing)
        across = _unit(across) if np.linalg.norm(across) > 1e-6 else np.eye(3)[0]
        along = ways @ facing
        far = at @ facing / np.where(abs(along) < 1e-9, 1e-9, along)
        spot = ways * far[:, None] - at
        wide, tall = panel["size"]
        there = (far > 0) & (far < nearest)
        there &= abs(spot @ across) <= wide / 2
        there &= abs(spot @ np.cross(facing, across)) <= tall / 2
        colors[there] = panel["glow"]
        nearest[there] = far[there]
    return colors


def _blurred(ways: Array, alpha: float, preset: dict[str, Any]) -> Array:
    """What a surface of this roughness reflects from around each direction."""
    share, turn = _spiral(256)
    up = np.sqrt((1 - share) / (1 + (alpha**2 - 1) * share))
    out = np.sqrt(1 - up**2)
    # Each is how the reflection leans away from the way that a mirror would send it.
    lean = np.stack((out * np.cos(turn), out * np.sin(turn), up), axis=1)
    lean = 2 * lean[:, 2:] * lean - (0, 0, 1)
    lean = lean[lean[:, 2] > 0]
    side = np.where(abs(ways[:, 2:]) < 0.9, (0.0, 0.0, 1.0), (1.0, 0.0, 0.0))
    a = np.cross(side, ways)
    a /= np.linalg.norm(a, axis=1, keepdims=True)
    frame = np.stack((a, np.cross(ways, a), ways), axis=1)
    spread = np.einsum("sk,nkc->nsc", lean, frame)
    glow = _glow(spread.reshape(-1, 3), preset).reshape(*spread.shape)
    return np.einsum("s,nsc->nc", lean[:, 2] / lean[:, 2].sum(), glow)


def _reflecting(seen: Array, rough: float) -> tuple[Array, Array]:
    """How much of the room a surface reflects: a share of its own color, and white.

    This is Karis' fit to the exact sum, which three.js used for years.
    """
    r = rough * np.array((-1, -0.0275, -0.572, 0.022)) + (1, 0.0425, 1.04, -0.04)
    a = np.minimum(r[0] ** 2, 2 ** (-9.28 * seen)) * r[0] + r[1]
    return (-1.04 * a + r[2])[:, None], (1.04 * a + r[3])[:, None]


# The film look (ACES) that three.js has, by Stephen Hill.
_INTO = np.array(
    (
        (0.59719, 0.35458, 0.04823),
        (0.07600, 0.90834, 0.01566),
        (0.02840, 0.13383, 0.83777),
    )
)
_BACK = np.array(
    (
        (1.60475, -0.53108, -0.07367),
        (-0.10208, 1.10813, -0.00605),
        (-0.00327, -0.07276, 1.07602),
    )
)


def to_screen(color: Array) -> Array:
    """From light to the colors of a screen."""
    c = color / 0.6 @ _INTO.T
    c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.432951) + 0.238081)
    c = np.clip(c @ _BACK.T, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)
