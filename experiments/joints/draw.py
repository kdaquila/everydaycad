# /// script
# requires-python = "==3.13.*"
# dependencies = ["numpy==2.4.*", "threadpoolctl==3.6.0", "pillow"]
# ///
"""Makes clips of the four-bar and the piano action being dragged by their solver.
`uv run draw.py some-folder`"""

import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from mechanisms import Maker, four_bar, piano
from solver import Array, Drag, Pose, matrices

COLORS = ["#c08457", "#4f7cac", "#d1495b", "#3f8f6b", "#8465a8"]
FLAT = np.eye(3)[:2]
SHARP = 2  # drawn twice as big and made smaller, for smooth lines


def draw(m: Maker, drag: Drag, mouse: Array, view: tuple[float, float, float, float], text: str,
         trail: list[Array]) -> Image.Image:  # fmt: skip
    left, bottom, right, top = view
    scale = 760 * SHARP / (right - left)
    size = (760 * SHARP, round((top - bottom) * scale))
    image = Image.new("RGB", size, "#f7f7f5")
    pen = ImageDraw.Draw(image)

    def on(p) -> tuple[float, float]:
        return (p[0] - left) * scale, (top - p[1]) * scale

    def dot(p, r: float, fill: str, line: str = "#222222") -> None:
        x, y = on(p)
        r *= SHARP
        pen.ellipse(
            (x - r, y - r, x + r, y + r), fill=fill, outline=line, width=2 * SHARP
        )

    s, pose = drag.assembly, drag.pose
    rot = matrices(pose.turn)

    def place(part: int, p) -> Array:
        return pose.at[part] + rot[part] @ (np.array([*p, 0.0]) - s.centers[part])

    if len(trail) > 1:
        pen.line([on(p) for p in trail], fill="#b9b9b4", width=2 * SHARP)
    for i, name in enumerate(s.parts[1:], 1):
        points = [on(place(i, p)) for p in m.outlines[name]]
        if len(points) > 2:
            pen.polygon(points, fill=COLORS[i - 1], outline="#333333")
        else:
            pen.line(points, fill=COLORS[i - 1], width=12 * SHARP)
    for j in s.joints:
        p = pose.at[j.b] + rot[j.b] @ j.at_b
        fill = (
            "#ffd166" if j.kind == "pin-slot" else "#333333" if j.a == 0 else "#ffffff"
        )
        dot(p, 5, fill)
    x, y = on(mouse)
    r = 9 * SHARP
    pen.line((x - r, y, x + r, y), fill="#111111", width=2 * SHARP)
    pen.line((x, y - r, x, y + r), fill="#111111", width=2 * SHARP)
    pen.text(
        (14 * SHARP, 12 * SHARP),
        text,
        fill="#333333",
        font=ImageFont.load_default(15 * SHARP),
    )
    return image.resize((size[0] // SHARP, size[1] // SHARP), Image.Resampling.LANCZOS)


def save(frames: list[Image.Image], path: Path) -> None:
    small = [f.quantize(96) for f in frames]
    small[0].save(path, save_all=True, append_images=small[1:], duration=33, loop=0)
    print(path.name, len(frames), "frames")


def rod_middle(m: Maker, pose: Pose) -> Array:
    return pose.at[m.parts.index("rod")]


def main(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for name, sizes, text in (
        ("four-bar", (30, 80, 60, 90), "Four-bar: the crank follows the mouse all the way round"),
        ("four-bar-fold", (40, 100, 40, 100),
         "Parallelogram: folds flat twice a turn, and stays on its side"),
    ):  # fmt: skip
        m = four_bar(*sizes)
        s = m.done()
        spot = np.array([*m.outlines["crank"][1], 0.0])
        drag = Drag(s, s.start(), 1, spot, FLAT)
        size, first = math.hypot(*spot[:2]), math.atan2(spot[1], spot[0])
        frames, trail = [], []
        for t in np.linspace(0, 2 * math.pi, 121)[1:]:
            mouse = size * np.array([math.cos(first + t), math.sin(first + t)])
            drag.pull(mouse)
            trail.append(rod_middle(m, drag.pose))
            frames.append(draw(m, drag, mouse, (-60, -70, 160, 90), text, trail))
        save(frames, folder / f"{name}.gif")

    m = piano()
    s = m.done()
    spot = np.array([230.0, 8, 0])
    drag = Drag(s, s.start(), 1, spot, FLAT)
    frames = []
    for t in np.linspace(0, 2 * math.pi, 91)[1:]:
        mouse = spot[:2] + [0, 4 * (math.cos(t) - 1)]
        drag.pull(mouse)
        text = "Piano action, much simplified: the mouse presses the key"
        frames.append(draw(m, drag, mouse, (-250, -30, 250, 315), text, []))
    save(frames, folder / "piano-action.gif")
    frames[0].save(folder / "piano-action-rest.png")
    frames[44].save(folder / "piano-action-pressed.png")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
