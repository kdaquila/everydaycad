"""Draws what metal and the like have on their surface: `uv run --project engine python
tools/surfaces.py`.

A normal map says which way the surface leans at each spot, and a roughness map how
rough it is there. `looks.json` says how many mm wide each is.
"""

from pathlib import Path

import numpy as np
from numpy.typing import NDArray
from textures import noise

from everydaycad.picture import color_png, gray_png

type Array = NDArray[np.float64]

FOLDER = Path(__file__).parents[1] / "engine/src/everydaycad/surfaces"


def save(name: str, png: bytes) -> None:
    (FOLDER / f"{name}.png").write_bytes(png)
    print(f"{name}: {len(png) / 1000:.0f} kB")


def color(*channels: Array) -> bytes:
    """Three channels, from 0 to 1."""
    whole = np.clip(np.stack(channels, axis=-1), 0, 1)
    return color_png((whole * 255).round().astype(np.uint8))


def normal(right: Array, down: Array) -> bytes:
    """From how steeply it rises to the right and downward."""
    ways = np.stack((-right, -down, np.ones_like(right)), axis=-1)
    ways /= np.linalg.norm(ways, axis=-1, keepdims=True)
    return color(*np.moveaxis((ways + 1) / 2, -1, 0))


def gray(light: Array) -> bytes:
    return gray_png((np.clip(light, 0, 1) * 255).round().astype(np.uint8))


def brushed(random: np.random.Generator) -> None:
    """Fine lines from left to right, some of them a little deeper."""
    size = 512
    fine = noise(random, size, 0.8, 0.3, 110)
    deep = noise(random, size, 1, 0.3, 150)
    deep = np.sign(deep) * np.clip(abs(deep) - 1.6, 0, 2)
    save("brushed-normal", normal(np.zeros_like(fine), 0.05 * fine + 0.05 * deep))


def smudges(random: np.random.Generator) -> None:
    """Large and faint: a little smoother here and there."""
    size = 256
    light = 0.6 * noise(random, size, 35, 0.7) + 0.3 * noise(random, size, 9, 0.6)
    save("smudges", gray(0.88 + 0.08 * np.tanh(light)))


def spangled(random: np.random.Generator) -> None:
    """Crystals of zinc. Each leans its own way, and some are duller."""
    size, count = 512, 8
    corners = np.stack(np.meshgrid(*[np.arange(count)] * 2), axis=-1).reshape(-1, 2)
    middles = (corners + random.uniform(0, 1, corners.shape)) * size / count
    spots = np.stack(np.meshgrid(*[np.arange(size)] * 2), axis=-1).reshape(-1, 1, 2)
    owner = np.empty(0, np.int64)
    for some in np.array_split(spots, 32):
        away = abs(some - middles)
        away = np.minimum(away, size - away)
        owner = np.concatenate((owner, np.hypot(*np.moveaxis(away, -1, 0)).argmin(1)))
    owner = owner.reshape(size, size)
    right, down = random.normal(0, 0.05, (2, len(middles)))
    save("spangled-normal", normal(right[owner], down[owner]))
    save("spangled-roughness", gray(random.uniform(0.55, 1, len(middles))[owner]))


def carbon() -> None:
    """Flat strands, each over two others and then under two."""
    size, strands = 256, 8
    at = (np.arange(size) + 0.5) / size * strands
    x, y = np.meshgrid(at, at)
    across = (np.floor(x) + np.floor(y)) % 4 < 2  # These go from left to right.
    bend = 0.35
    over_x, over_y = 2 * (x % 1) - 1, 2 * (y % 1) - 1
    right = np.where(across, 0, -bend * over_x**3)
    down = np.where(across, -bend * over_y**3, 0)
    save("carbon-normal", normal(right, down))
    # Which way the strands run, for how they stretch what is mirrored.
    ways = np.where(across, 1, 0.5), np.where(across, 0.5, 1), np.ones_like(right)
    save("carbon-ways", color(*ways))


def spruce(random: np.random.Generator) -> None:
    """Straight, narrow rings, as in a soundboard. Each is pale, and gets darker toward
    a sharp edge. That hardly changes along the grain, so a few columns are enough."""
    wide, high, rings = 128, 1024, 72
    widths = random.uniform(0.7, 1.3, rings) * (1 + 0.3 * np.sin(np.arange(rings) / 9))
    edges = np.concatenate(([0], np.cumsum(widths))) / widths.sum() * high
    along = 2 * np.pi * np.arange(wide) / wide
    wave = 1.5 * np.sin(along + 1) + 0.6 * np.sin(2 * along)
    at = (np.arange(high)[:, None] + 0.5 + wave) % high
    ring = np.searchsorted(edges, at, side="right") - 1
    done = (at - edges[ring]) / (edges[ring + 1] - edges[ring])
    late = random.uniform(0.6, 1, rings)[ring] * done**5
    fine = 0.02 * noise(random, high, 1, 0.4, 60)[:, :: high // wide]
    pale = 1 - 0.05 * random.uniform(0, 1, rings)[ring] + fine
    save("spruce", color(*(pale - much * late for much in (0.16, 0.28, 0.42))))


def main() -> None:
    FOLDER.mkdir(exist_ok=True)
    brushed(np.random.default_rng(379))
    smudges(np.random.default_rng(380))
    spangled(np.random.default_rng(381))
    carbon()
    spruce(np.random.default_rng(382))


if __name__ == "__main__":
    main()
