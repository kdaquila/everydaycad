"""Draws the texture of each material, into `engine/src/everydaycad/textures`.

    uv run --project engine python tools/textures.py

All of them are calculated here, so they have no license to look after. Each is a small
square that goes on without a seam, and looks the same in every direction. It is gray,
and only darkens the color of the material: white leaves it as it is. How many mm wide
each is on a part is in `looks.json`.

It also draws one turn of a thread, into `engine/src/everydaycad/patterns`. See
`thread_pattern.py`.
"""

from collections.abc import Callable
from pathlib import Path

import numpy as np
from numpy.typing import NDArray

from everydaycad.picture import color_png, gray_png
from everydaycad.thread_pattern import lean_at, light_at

type Array = NDArray[np.float64]

FOLDER = Path(__file__).parents[1] / "engine" / "src" / "everydaycad" / "textures"
PATTERNS = FOLDER.with_name("patterns")
LEVELS = 64
"""Fewer shades of gray make smaller files."""


def noise(random: np.random.Generator, size: int, grain: float, wide: float) -> Array:
    """Soft spots of about `grain` pixels, from -1 to 1 for most of them. A larger
    `wide` mixes in smaller and larger ones."""
    far = np.hypot(*np.meshgrid(*[np.fft.fftfreq(size)] * 2))
    ring = np.zeros_like(far)
    there = far > 0
    ring[there] = np.exp(-((np.log(far[there] * 2 * grain) / wide) ** 2) / 2)
    ring[there] /= far[there]
    spots = np.fft.ifft2(np.fft.fft2(random.standard_normal((size, size))) * ring).real
    return spots / spots.std() / 2


def hairs(
    random: np.random.Generator, size: int, count: int, long: float, bend: float
) -> Array:
    """Thin lines in every direction, where 1 is the darkest."""
    steps = int(long * 2)
    turn = random.uniform(0, 2 * np.pi, (count, 1))
    curve = np.cumsum(random.normal(0, bend, (count, steps)), axis=1)
    way = turn + curve
    x = random.uniform(0, size, (count, 1)) + np.cumsum(np.cos(way), axis=1) / 2
    y = random.uniform(0, size, (count, 1)) + np.cumsum(np.sin(way), axis=1) / 2
    dark = random.uniform(0.3, 1, (count, 1)) * np.sin(np.linspace(0, np.pi, steps))
    image = np.zeros((size, size))
    left, top = np.floor(x), np.floor(y)
    for dx in (0, 1):
        for dy in (0, 1):
            near = (1 - abs(x - left - dx)) * (1 - abs(y - top - dy))
            place = (top + dy).astype(int) % size, (left + dx).astype(int) % size
            np.add.at(image, place, near * dark / 2)
    return np.clip(image, 0, 1)


def steel(random: np.random.Generator) -> Array:
    """Sanded round and round."""
    dark = hairs(random, 256, 2600, 45, 0.02)
    return 0.99 - 0.04 * noise(random, 256, 40, 0.5) - 0.17 * dark


def cast_iron(random: np.random.Generator) -> Array:
    """Rough from the sand that it was cast in."""
    pits = np.clip(noise(random, 256, 5, 0.5) + 0.1, 0, 1.2)
    return 0.99 - 0.3 * pits + 0.05 * noise(random, 256, 30, 0.5)


def brass(random: np.random.Generator) -> Array:
    """Polished, with soft clouds."""
    dark = hairs(random, 256, 160, 50, 0.01)
    return 0.96 + 0.035 * noise(random, 256, 45, 0.5) - 0.07 * dark


def aluminum(random: np.random.Generator) -> Array:
    """Blasted with fine beads."""
    return 0.95 + 0.08 * noise(random, 256, 2.5, 0.4)


def wood(random: np.random.Generator) -> Array:
    """Burl, as ordinary grain would only go one way."""
    size = 384
    hill = 2.6 * noise(random, size, 75, 0.35) + 0.25 * noise(random, size, 14, 0.4)
    rings = (hill * 1.5) % 1
    # Slowly darker, and then light again at once, as the rings of a year are.
    rings = np.where(rings < 0.75, rings / 0.75, (1 - rings) / 0.25) ** 2
    pores = np.clip(noise(random, size, 2.5, 0.3) - 0.55, 0, 1)
    clouds = noise(random, size, 60, 0.5)
    return 1 - 0.17 * rings - 0.35 * pores + 0.05 * clouds


def felt(random: np.random.Generator) -> Array:
    """Fibers, pressed together every which way."""
    dark = hairs(random, 256, 6000, 26, 0.12)
    return 1.03 - 0.16 * dark + 0.04 * noise(random, 256, 28, 0.5)


def plastic(random: np.random.Generator) -> Array:
    """The fine grain of a mold."""
    return 0.94 + 0.1 * noise(random, 256, 4, 0.25)


def acrylic(random: np.random.Generator) -> Array:
    """Almost nothing."""
    return 0.97 + 0.03 * noise(random, 128, 30, 0.5)


TEXTURES: dict[str, Callable[[np.random.Generator], Array]] = {
    "steel": steel,
    "cast iron": cast_iron,
    "brass": brass,
    "aluminum": aluminum,
    "wood": wood,
    "felt": felt,
    "plastic": plastic,
    "acrylic": acrylic,
}


def draw(name: str) -> NDArray[np.uint8]:
    """The same each time."""
    place = list(TEXTURES).index(name)
    image = np.clip(TEXTURES[name](np.random.default_rng(243 + place)), 0, 1)
    levels = LEVELS - 1
    return ((image * levels).round() * (255 / levels)).round().astype(np.uint8)


def thread() -> tuple[NDArray[np.uint8], NDArray[np.uint8]]:
    """Which way the surface of a thread leans, as a normal map, and how much light gets
    there. Both only change from left to right, so a few rows are enough."""
    wide, high = 128, 4
    across = (np.arange(wide) + 0.5) / wide
    leans = lean_at(across)
    ways = np.stack((np.sin(leans), np.zeros(wide), np.cos(leans)), axis=1)
    normal = np.tile(((ways + 1) * 127.5).round().astype(np.uint8), (high, 1, 1))
    shade = np.tile((light_at(across) * 255).round().astype(np.uint8), (high, 1))
    return normal, shade


def main() -> None:
    PATTERNS.mkdir(exist_ok=True)
    normal, shade = thread()
    (PATTERNS / "thread-normal.png").write_bytes(color_png(normal))
    (PATTERNS / "thread-shade.png").write_bytes(gray_png(shade))
    FOLDER.mkdir(exist_ok=True)
    for name in TEXTURES:
        path = FOLDER / f"{name.replace(' ', '-')}.png"
        path.write_bytes(gray_png(draw(name)))
        print(f"{path.name}: {path.stat().st_size / 1000:.0f} kB")


if __name__ == "__main__":
    main()
