"""How each part looks, and the light on it.

`looks.json` has the numbers. The page reads the same file, so both show the same. A
part without a material looks painted, in a color that goes by its place in the list.
"""

import json
from dataclasses import dataclass, replace
from functools import cache
from pathlib import Path
from typing import Any, Literal

import numpy as np
from numpy.typing import NDArray

from everydaycad.format_types import Part

type Array = NDArray[np.float64]
type Light = Literal["studio", "workshop", "outdoors"]

_NUMBERS: dict[str, Any] = json.loads(
    Path(__file__).with_name("looks.json").read_text("utf-8")
)
MATERIALS: tuple[str, ...] = tuple(_NUMBERS["materials"])
LIGHTS: tuple[str, ...] = tuple(_NUMBERS["lights"])
# From docs/mockup, for parts that have no color of their own.
PART_COLORS = ["#a9bccd", "#d3b184", "#a8c3a0", "#c5a6bd", "#c3c08f"]


@dataclass(frozen=True)
class Look:
    """The color is as written for a screen. The rest is as in glTF, from 0 to 1."""

    color: str
    roughness: float
    metalness: float
    opacity: float


def look_of(part: Part, place: int) -> Look:
    """`place` picks the color of a part that has none of its own."""
    color = PART_COLORS[place % len(PART_COLORS)]
    look = Look(color=color, **_NUMBERS["paint"])
    if part.material:
        look = Look(**_NUMBERS["materials"][part.material])
    return replace(look, color=part.color) if part.color else look


def screen_color(text: str) -> Array:
    """Red, green and blue from 0 to 1, as written for a screen."""
    return np.array([int(text[i : i + 2], 16) / 255 for i in (1, 3, 5)])


def linear_color(text: str) -> Array:
    """The same by the amount of light, which is what sums about light need."""
    c = screen_color(text)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def is_dark(look: Look) -> bool:
    """Whether dark lines would get lost on it. The page has the same rule."""
    return float(screen_color(look.color) @ (0.2126, 0.7152, 0.0722)) < 0.25


def lit(normals: Array, toward: Array, look: Look, light: Light) -> Array:
    """The colors of a surface that faces these ways, as written for a screen.

    `toward` points at the viewer. This is what the page's Material preview does, apart
    from shadows: a room of glowing panels that reflect in the surface, and a sun.
    """
    known, back = np.unique(normals.round(4), axis=0, return_inverse=True)
    pieces = np.array_split(known, len(known) // 500 + 1)
    colors = [_lit(piece, toward, look, light) for piece in pieces]
    return np.concatenate(colors)[back.reshape(-1)]


def _lit(normals: Array, toward: Array, look: Look, light: Light) -> Array:
    preset = _NUMBERS["lights"][light]
    base = linear_color(look.color)
    diffuse = base * (1 - look.metalness)
    mirror = 0.04 * (1 - look.metalness) + base * look.metalness
    rough = max(look.roughness, 0.0525)
    alpha = rough**2
    seen = np.clip(normals @ toward, 1e-3, 1)

    # The room: what it gives from all around, and what the surface reflects of it.
    ways, glow = _room(light)
    soft = np.maximum(normals @ ways.T, 0) @ glow * (4 / len(ways))
    color = diffuse * soft
    reflected = 2 * (normals @ toward)[:, None] * normals - toward
    share, extra = _reflecting(seen, rough)
    color += _blurred(reflected, alpha, preset) * (share * mirror + extra)

    # The sun, with the same formulas that three.js uses.
    sun = _unit(np.array(preset["sun"]["from"], dtype=float))
    strength = np.pi * preset["sun"]["strength"] * linear_color(preset["sun"]["color"])
    hit = np.clip(normals @ sun, 0, 1)
    half = _unit(sun + toward)
    spread = alpha**2
    peak = np.clip(normals @ half, 0, 1) ** 2 * (spread - 1) + 1
    shade = hit * np.sqrt(spread + (1 - spread) * seen**2)
    shade += seen * np.sqrt(spread + (1 - spread) * hit**2)
    shine = spread / (np.pi * peak**2) * 0.5 / np.maximum(shade, 1e-6)
    bent = mirror + (1 - mirror) * (1 - np.clip(toward @ half, 0, 1)) ** 5
    color += hit[:, None] * strength * (diffuse / np.pi + shine[:, None] * bent)
    return _to_screen(color * _NUMBERS["exposure"])


def _unit(vector: Array) -> Array:
    return vector / np.linalg.norm(vector)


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
    return ways, _glow(ways, _NUMBERS["lights"][light])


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


def _to_screen(color: Array) -> Array:
    c = color / 0.6 @ _INTO.T
    c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.432951) + 0.238081)
    c = np.clip(c @ _BACK.T, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)
