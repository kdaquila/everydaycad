"""The patterns that materials have on their surface in Realistic.

Each is a small gray picture in `textures`, which `tools/textures.py` draws. The page
and glTF files use the same ones. It is multiplied with the color of the material, so
white leaves that as it is. `looks.json` says how many mm wide each picture is, and
`unrolling.py` where every point of a part is on it.
"""

import struct
import zlib
from dataclasses import dataclass
from functools import cache
from pathlib import Path

import numpy as np
from numpy.typing import NDArray

from everydaycad.materials import NUMBERS

type Array = NDArray[np.float64]


@dataclass(frozen=True)
class Texture:
    png: bytes
    size: float
    """How many mm of a part it covers, before it starts again."""
    levels: tuple[Array, ...]
    """How much light it leaves, from 0 to 1. Each next one has half as many pixels, for
    parts that are far away."""

    def light(self, places: Array, step: Array) -> Array:
        """How much light it leaves at each of these places, which are u and v in mm.
        `step` is how many mm a pixel of the picture that is drawn covers there."""
        finest = self.size / len(self.levels[0])
        level = np.log2(np.maximum(step / finest, 1)).astype(np.int64)
        level = np.minimum(level, len(self.levels) - 1)
        found = np.zeros(len(places))
        for each in np.unique(level):
            there = level == each
            found[there] = self._smoothed(self.levels[each], places[there])
        return found

    def _smoothed(self, image: Array, places: Array) -> Array:
        count = len(image)
        # A pixel's light is in its middle.
        x, y = (places / self.size * count - 0.5).T
        left, top = np.floor(x), np.floor(y)
        right, down = x - left, y - top
        columns = left.astype(np.int64) % count, (left.astype(np.int64) + 1) % count
        rows = top.astype(np.int64) % count, (top.astype(np.int64) + 1) % count
        above = image[rows[0], columns[0]] * (1 - right)
        above += image[rows[0], columns[1]] * right
        below = image[rows[1], columns[0]] * (1 - right)
        below += image[rows[1], columns[1]] * right
        return above * (1 - down) + below * down


@cache
def texture(name: str) -> Texture:
    about = NUMBERS["textures"][name]
    png = Path(__file__).with_name("textures").joinpath(about["picture"]).read_bytes()
    gray = _pixels(png) / 255
    levels = [np.where(gray <= 0.04045, gray / 12.92, ((gray + 0.055) / 1.055) ** 2.4)]
    while (count := len(levels[-1])) % 2 == 0:
        pairs = levels[-1].reshape(count // 2, 2, count // 2, 2)
        levels.append(pairs.mean(axis=(1, 3)))
    levels.append(np.full((1, 1), levels[0].mean()))
    return Texture(png, float(about["size"]), tuple(levels))


def _pixels(png: bytes) -> NDArray[np.uint8]:
    """Only reads what `gray_png` writes: one block of data, and rows as they are."""
    wide, high = struct.unpack(">II", png[16:24])
    [size] = struct.unpack(">I", png[33:37])
    rows = np.frombuffer(zlib.decompress(png[41 : 41 + size]), np.uint8)
    return rows.reshape(high, wide + 1)[:, 1:]
