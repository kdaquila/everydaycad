"""What surfaces reflect in a realistic picture: a white box around the parts, with one
dark opening where the camera looks in, and three upright lamps.

The page has the same in `lightBox.ts`, which says more about it. The numbers are in
`looks.json`.
"""

from functools import cache

import numpy as np
from numpy.typing import NDArray

from everydaycad.materials import NUMBERS

type Array = NDArray[np.float64]

SQUARES = 8
"""Each wall is worked out in this many squares across."""
ROUNDS = 16
"""How often light goes on from one wall to the next."""
PIECES = 12
"""How many each lamp counts as, one above the other."""

_WHITE: float = NUMBERS["box"]["white"]
_SIDES = ((0, 1), (0, -1), (1, 1), (1, -1), (2, -1))
"""The walls: x is right, y is up and z is towards the camera, where there is none."""


def _squares() -> tuple[Array, Array]:
    """The middle of each square, and which way it faces."""
    steps = (np.arange(SQUARES) + 0.5) / SQUARES * 2 - 1
    second, first = (each.ravel() for each in np.meshgrid(steps, steps, indexing="ij"))
    places = np.zeros((len(_SIDES), SQUARES**2, 3))
    inward = np.zeros_like(places)
    for wall, (axis, side) in enumerate(_SIDES):
        places[wall, :, axis] = side
        places[wall, :, (axis + 1) % 3] = first
        places[wall, :, (axis + 2) % 3] = second
        inward[wall, :, axis] = -side
    return places.reshape(-1, 3), inward.reshape(-1, 3)


@cache
def _shares() -> Array:
    """How much of the light from each square gets to each other one."""
    places, inward = _squares()
    size = (2 / SQUARES) ** 2
    between = places[None] - places[:, None]
    far = (between**2).sum(axis=2)
    facing = np.einsum("tfc,tc->tf", between, inward)
    facing *= -np.einsum("tfc,fc->tf", between, inward)
    far[far == 0] = 1  # A square and itself, which don't face each other.
    return np.maximum(facing, 0) / far * size / (np.pi * far + size)


class LightBox:
    """The box as it is for a camera. `back` points at the viewer, and `right` is that
    in the picture. Both are 1 long."""

    def __init__(self, back: Array, right: Array) -> None:
        up = np.cross(back, right)
        self._axes = np.array((right, up, back))
        # Along the ground. The lamps stay upright when the camera tilts or turns.
        to_camera = back * (1, 1, 0)
        if np.linalg.norm(to_camera) < 1e-6:  # From straight above or below.
            to_camera = up * (1, 1, 0) * -np.sign(back[2])
        to_camera = _unit(to_camera)
        self._lamps = [
            _Lamp(to_camera, **numbers) for numbers in NUMBERS["box"]["lamps"]
        ]
        self._bright = self._walls()

    def seen(self, ways: Array) -> Array:
        """How much light comes from each way. All of it is white."""
        light = self._wall(ways)
        for lamp in reversed(self._lamps):
            light[lamp.is_there(ways)] = lamp.glow
        return light

    def _walls(self) -> Array:
        """How bright each square is."""
        places, inward = (each @ self._axes for each in _squares())
        lit = np.zeros(len(places))
        for lamp in self._lamps:
            size = lamp.width * lamp.height / PIECES
            for piece in range(PIECES):
                between = lamp.middle - places
                between[:, 2] += ((piece + 0.5) / PIECES - 0.5) * lamp.height
                far = (between**2).sum(axis=1)
                here = (between * inward).sum(axis=1)
                there = -between @ lamp.shines
                is_lit = (here > 0) & (there > 0)
                given = _WHITE * lamp.glow * here * there * size
                lit += np.where(is_lit, given / (far * (np.pi * far + size)), 0)
        bright = lit
        for _ in range(ROUNDS):
            bright = lit + _WHITE * (_shares() @ bright)
        return bright.reshape(len(_SIDES), SQUARES, SQUARES)

    def _wall(self, ways: Array) -> Array:
        way = ways @ self._axes.T
        sizes = abs(way)
        axis = sizes.argmax(axis=1)
        light = np.zeros(len(ways))
        for wall, (its_axis, side) in enumerate(_SIDES):
            on = (axis == its_axis) & (way[:, its_axis] * side > 0)
            if not on.any():
                continue
            spot = way[on] / sizes[on, its_axis][:, None]
            x, y = (
                np.clip((spot[:, each % 3] / 2 + 0.5) * SQUARES - 0.5, 0, SQUARES - 1)
                for each in (its_axis + 1, its_axis + 2)
            )
            left = np.minimum(x.astype(int), SQUARES - 2)
            low = np.minimum(y.astype(int), SQUARES - 2)
            x, y = x - left, y - low
            at = self._bright[wall]
            below = at[low, left] * (1 - x) + at[low, left + 1] * x
            above = at[low + 1, left] * (1 - x) + at[low + 1, left + 1] * x
            light[on] = below * (1 - y) + above * y
        return light


class _Lamp:
    def __init__(
        self,
        to_camera: Array,
        aside: float,
        away: float,
        up: float,
        width: float,
        height: float,
        glow: float,
    ) -> None:
        turn = np.radians(aside)
        x, y, _ = to_camera
        cos, sin = np.cos(turn), np.sin(turn)
        out = np.array((x * cos - y * sin, x * sin + y * cos, 0))
        self.middle = out * away + (0, 0, up)
        self.along = np.cross((0, 0, 1), out)
        self.shines = -out
        self.width, self.height, self.glow = width, height, glow

    def is_there(self, ways: Array) -> NDArray[np.bool_]:
        along = ways @ self.shines
        far = self.middle @ self.shines / np.where(abs(along) < 1e-9, 1e-9, along)
        spot = ways * far[:, None] - self.middle
        there = (far > 0) & (abs(spot @ self.along) <= self.width / 2)
        return there & (abs(spot[:, 2]) <= self.height / 2)


def _unit(vector: Array) -> Array:
    return vector / np.linalg.norm(vector)
