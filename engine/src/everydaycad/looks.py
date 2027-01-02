"""How each part looks, and the light on it.

`looks.json` has the numbers. The page reads the same file, so both show the same. Which
part has which look is in `materials.py`.
"""

from functools import cache

import numpy as np
from numpy.typing import NDArray

from everydaycad.light_box import LightBox
from everydaycad.materials import NUMBERS, Look

type Array = NDArray[np.float64]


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
    """The light in one picture. `toward` points at the viewer, and `right` is that in
    the picture. The box goes by both. With perspective, the viewer is another way for
    each place, so `on` and `lit` get it.

    What the box gives takes long to add up, so it is remembered for each way that a
    surface can face or mirror, to about half a degree. Parts often face the same ways.
    """

    def __init__(self, toward: Array, right: Array) -> None:
        self._box = LightBox(toward, right)
        self._around: Array | None = None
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
        lit = _lit(normals, toward, look, base, room)
        if look.sheen.amount:
            lit = _under_sheen(normals, toward, look, room, lit)
        if look.coat.amount:
            room = self._room(normals, toward, look.coat.roughness)
            lit = _under_coat(normals, toward, look, room, lit)
        return lit

    def _room(self, normals: Array, toward: Array, roughness: float) -> Array:
        """What the box gives from all around, and what a surface reflects of it."""
        reflected = 2 * _along(normals, toward)[:, None] * normals - toward
        soft = self._remembered(normals, None)
        return np.hstack((soft, self._remembered(reflected, _rough(roughness))))

    def _remembered(self, ways: Array, rough: float | None) -> Array:
        steps = (ways * STEPS).round().astype(np.int64) + STEPS
        wide = 2 * STEPS + 1
        asked, back = np.unique(steps @ (wide**2, wide, 1), return_inverse=True)
        known, given = self._known.get(rough, (asked[:0], np.empty((0, 1))))
        new = np.setdiff1d(asked, known)
        if len(new):
            each = np.stack(np.unravel_index(new, (wide, wide, wide)), axis=1) - STEPS
            each = _unit(each.astype(np.float64))
            pieces = np.array_split(each, len(each) // 500 + 1)
            more = [self._from_box(piece, rough) for piece in pieces]
            known = np.concatenate((known, new))
            order = np.argsort(known)
            known, given = known[order], np.concatenate((given, *more))[order]
            self._known[rough] = known, given
        return given[np.searchsorted(known, asked)][back.reshape(-1)]

    def _from_box(self, ways: Array, rough: float | None) -> Array:
        """What the box gives to a surface that faces each way, or with `rough`, what
        one reflects that mirrors that way."""
        if rough is not None:
            return _blurred(ways, rough**2, self._box)
        around = _all_around()
        if self._around is None:
            self._around = self._box.seen(around)[:, None]
        return np.maximum(ways @ around.T, 0) @ self._around * (4 / len(around))


STEPS = 100


def _rough(roughness: float) -> float:
    return max(roughness, 0.0525)


def _lit(normals: Array, toward: Array, look: Look, base: Array, room: Array) -> Array:
    """What the page's Realistic mode does, apart from shadows: a light box that
    reflects in the surface."""
    diffuse = base * (1 - look.metalness)
    # Under lacquer, paint and wood hardly mirror anything, as in the page's `layersOf`.
    bare = 1 - look.coat.amount
    mirror = 0.04 * bare * (1 - look.metalness) + base * look.metalness
    edge = bare * (1 - look.metalness) + look.metalness
    seen = np.clip(_along(normals, toward), 1e-3, 1)
    share, extra = _reflecting(seen, _rough(look.roughness))
    return diffuse * room[:, :1] + room[:, 1:] * (share * mirror + extra * edge)


def _under_coat(
    normals: Array, toward: Array, look: Look, room: Array, lit: Array
) -> Array:
    """The same with a clear, shiny layer over it. It keeps back what it reflects."""
    seen = np.clip(_along(normals, toward), 1e-3, 1)
    share, extra = _reflecting(seen, _rough(look.coat.roughness))
    shine = room[:, 1:] * (share * 0.04 + extra)
    held = (0.04 + 0.96 * (1 - seen) ** 5)[:, None]
    return lit * (1 - look.coat.amount * held) + look.coat.amount * shine


def _under_sheen(
    normals: Array, toward: Array, look: Look, room: Array, lit: Array
) -> Array:
    """The same with a soft glow at the edges, as three.js has it."""
    rough = max(look.sheen.roughness, 0.07)
    color = linear_color(look.sheen_color) * look.sheen.amount
    fit = 1 / (rough + 0.1)
    steep = -1.9362 + 1.0678 * rough + 0.4573 * rough**2 - 0.8469 * fit
    least = -0.6014 + 0.5538 * rough - 0.4670 * rough**2 - 0.1255 * fit
    seen = np.clip(_along(normals, toward), 1e-3, 1)
    glow = np.clip(np.exp(steep * seen + least), 0, 1)[:, None]
    return lit * (1 - color.max() * glow) + room[:, :1] * glow * color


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
def _all_around() -> Array:
    """Directions all around."""
    height, turn = _spiral(4096)
    z = 1 - 2 * height
    wide = np.sqrt(1 - z**2)
    return np.stack((wide * np.cos(turn), wide * np.sin(turn), z), axis=1)


def _blurred(ways: Array, alpha: float, box: LightBox) -> Array:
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
    light = box.seen(spread.reshape(-1, 3)).reshape(spread.shape[:2])
    return light @ (lean[:, 2:] / lean[:, 2].sum())


def _reflecting(seen: Array, rough: float) -> tuple[Array, Array]:
    """How much of the box a surface reflects: a share of its own color, and white.

    This is Karis' fit to the exact sum, which three.js used for years.
    """
    r = rough * np.array((-1, -0.0275, -0.572, 0.022)) + (1, 0.0425, 1.04, -0.04)
    a = np.minimum(r[0] ** 2, 2 ** (-9.28 * seen)) * r[0] + r[1]
    return (-1.04 * a + r[2])[:, None], (1.04 * a + r[3])[:, None]


def to_screen(color: Array) -> Array:
    """From light to the colors of a screen, as the page does in `lightBox.ts`."""
    film = NUMBERS["filmic"]
    stops = np.log2(np.maximum(color * film["exposure"] / 0.18, 1e-10))
    at = np.clip((stops - film["middle"]) / film["half"], -1, 1)
    shown = np.clip(np.polynomial.polynomial.polyval(at, film["powers"]), 0, 1)
    light = np.where(shown <= 0.04045, shown / 12.92, ((shown + 0.055) / 1.055) ** 2.4)
    c = np.minimum(light * film["brighter"], 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)
