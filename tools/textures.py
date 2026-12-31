"""Draws the textures of materials, into `engine/src/everydaycad/textures`.

    uv run --project engine python tools/textures.py

All of them are calculated here, so they have no license to look after. Each is a small
square that goes on without a seam. Most look the same in every direction. The grain of
wood and the lines of brushing go from left to right, which is along the longest side of
a part. It is gray, and only darkens the color of the material: white leaves it as it
is. How many mm wide each is on a part is in `looks.json`, which also says which
material has which.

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


def noise(
    random: np.random.Generator, size: int, grain: float, wide: float, long: float = 1
) -> Array:
    """Soft spots of about `grain` pixels, from -1 to 1 for most of them. A larger
    `wide` mixes in smaller and larger ones. They can be `long` times as long from left
    to right as they are high."""
    across, down = np.meshgrid(*[np.fft.fftfreq(size)] * 2)
    far = np.hypot(across * long, down)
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


def sanded(random: np.random.Generator) -> Array:
    """Round and round, as for satin metal."""
    dark = hairs(random, 256, 2600, 45, 0.02)
    return 0.99 - 0.04 * noise(random, 256, 40, 0.5) - 0.13 * dark


def brushed(random: np.random.Generator) -> Array:
    """Fine lines, all one way."""
    fine = noise(random, 256, 1.6, 0.4, 30)
    return 0.89 + 0.13 * fine + 0.05 * noise(random, 256, 9, 0.6, 20)


def blasted(random: np.random.Generator) -> Array:
    """With fine beads."""
    return 0.9 + 0.13 * noise(random, 256, 2.5, 0.4)


def cast(random: np.random.Generator) -> Array:
    """Rough from the sand that it was cast in."""
    pits = np.clip(noise(random, 256, 5, 0.5) + 0.1, 0, 1.2)
    return 0.99 - 0.3 * pits + 0.05 * noise(random, 256, 30, 0.5)


def clouds(random: np.random.Generator) -> Array:
    """Polished by hand, with soft clouds and a few scratches."""
    dark = hairs(random, 256, 160, 50, 0.01)
    return 0.96 + 0.035 * noise(random, 256, 45, 0.5) - 0.07 * dark


def patina(random: np.random.Generator) -> Array:
    """Blotches, from years of air and hands."""
    spots = 0.7 * noise(random, 256, 34, 0.9) + 0.4 * noise(random, 256, 7, 0.6)
    return 0.87 + 0.19 * np.tanh(1.6 * spots)


def flakes(random: np.random.Generator) -> Array:
    """Tiny bits of metal in paint, some of which catch the light."""
    return 0.88 + 0.2 * noise(random, 256, 1.5, 0.3)


def boards(
    random: np.random.Generator, rings: int, bend: float, dark: float, pores: float
) -> Array:
    """The grain of wood that was sawn along the trunk."""
    size = 384
    across = np.arange(size)[:, None] / size * rings
    hill = across + bend * noise(random, size, 110, 0.35, 2.5)
    hill += 0.12 * noise(random, size, 12, 0.5, 9)
    ring = hill % 1
    # Slowly darker, and then light again at once, as the rings of a year are.
    ring = np.where(ring < 0.8, ring / 0.8, (1 - ring) / 0.2) ** 2
    holes = np.clip(noise(random, size, 2, 0.3, 14) - 0.4, 0, 1)
    fine = noise(random, size, 3, 0.6, 30)
    return 1 - dark * ring - pores * holes * (0.4 + 0.6 * ring) + 0.03 * (fine - 1)


def maple(random: np.random.Generator) -> Array:
    """Fine and even."""
    return boards(random, 7, 0.7, 0.13, 0.12)


def oak(random: np.random.Generator) -> Array:
    """Coarse, with long open pores."""
    return boards(random, 10, 1.1, 0.24, 0.75)


def walnut(random: np.random.Generator) -> Array:
    """Wavy, with dark bands."""
    bands = np.clip(noise(random, 384, 38, 0.5, 7), -1, 1)
    return boards(random, 6, 1.6, 0.25, 0.35) * (0.98 + 0.1 * bands)


def grain(random: np.random.Generator) -> Array:
    """The fine grain of a mold."""
    return 0.94 + 0.1 * noise(random, 256, 4, 0.25)


def felt(random: np.random.Generator) -> Array:
    """Fibers, pressed together every which way."""
    dark = hairs(random, 256, 6000, 26, 0.12)
    return 1.03 - 0.16 * dark + 0.04 * noise(random, 256, 28, 0.5)


def wool(random: np.random.Generator) -> Array:
    """Threads that go over and under each other."""
    size, threads = 256, 16
    wave = np.pi * threads * (np.arange(size) + 0.5) / size
    round_, there = abs(np.sin(wave)), np.sin(wave) > 0
    right, down = np.meshgrid(round_, round_)
    over = there[:, None] ^ there[None, :]
    light = np.where(over, down * (0.55 + 0.45 * right), right * (0.55 + 0.45 * down))
    dark = hairs(random, size, 2500, 12, 0.2)
    return 0.72 + 0.32 * light**0.6 - 0.1 * dark


def leather(random: np.random.Generator) -> Array:
    """Small bumps with creases between them."""
    size, count = 256, 22
    corners = np.stack(np.meshgrid(*[np.arange(count)] * 2), axis=-1).reshape(-1, 2)
    middles = (corners + random.uniform(0, 1, corners.shape)) * size / count
    spots = np.stack(np.meshgrid(*[np.arange(size)] * 2), axis=-1).reshape(-1, 1, 2)
    nearest = np.empty((0, 2))
    for some in np.array_split(spots, 32):
        away = abs(some - middles)
        away = np.minimum(away, size - away)
        far = np.sort(np.hypot(away[..., 0], away[..., 1]), axis=1)[:, :2]
        nearest = np.concatenate((nearest, far))
    crease = np.exp(-(nearest[:, 1] - nearest[:, 0]) / 1.6).reshape(size, size)
    return 0.99 - 0.38 * crease + 0.05 * noise(random, size, 40, 0.5)


def concrete(random: np.random.Generator) -> Array:
    """Blotches, sand, and a few small holes."""
    holes = np.clip(noise(random, 256, 7, 0.35) - 0.95, 0, 0.4)
    light = 0.9 + 0.07 * noise(random, 256, 50, 0.8) + 0.05 * noise(random, 256, 2, 0.5)
    return light - 1.3 * holes


def marble(random: np.random.Generator) -> Array:
    """Gray veins, some of them faint."""
    size = 384
    ridge = noise(random, size, 80, 0.5) + 0.22 * noise(random, size, 30, 0.6)
    thin = noise(random, size, 60, 0.4) + 0.2 * noise(random, size, 14, 0.6)
    strong = np.clip(0.55 + 0.6 * noise(random, size, 90, 0.4), 0, 1)
    veins = 0.5 * np.exp(-abs(ridge) / 0.06) * strong
    veins += 0.26 * np.exp(-abs(thin) / 0.035) * (1.1 - strong)
    return 0.98 - veins - 0.12 * np.exp(-abs(ridge) / 0.3) * strong


TEXTURES: dict[str, Callable[[np.random.Generator], Array]] = {
    each.__name__: each
    for each in (
        *(sanded, brushed, blasted, cast, clouds, patina, flakes, maple, oak, walnut),
        *(grain, felt, wool, leather, concrete, marble),
    )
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
        path = FOLDER / f"{name}.png"
        path.write_bytes(gray_png(draw(name)))
        print(f"{path.name}: {path.stat().st_size / 1000:.0f} kB")


if __name__ == "__main__":
    main()
