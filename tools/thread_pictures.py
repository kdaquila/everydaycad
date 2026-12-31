"""Draws one turn of a thread, into `engine/src/everydaycad/patterns`.

    uv run --project engine python tools/thread_pictures.py

It is all calculated here, so it has no license to look after. See `thread_pattern.py`.
"""

from pathlib import Path

import numpy as np
from numpy.typing import NDArray

from everydaycad.picture import color_png, gray_png
from everydaycad.thread_pattern import lean_at, light_at

FOLDER = Path(__file__).parents[1] / "engine" / "src" / "everydaycad" / "patterns"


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
    normal, shade = thread()
    (FOLDER / "thread-normal.png").write_bytes(color_png(normal))
    (FOLDER / "thread-shade.png").write_bytes(gray_png(shade))


if __name__ == "__main__":
    main()
