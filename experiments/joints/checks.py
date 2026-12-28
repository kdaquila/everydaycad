"""Checks that share nothing with the solver's own equations."""

import math

import numpy as np

from solver import Array, Assembly

# What may differ between the two sides of a joint: a slide along x or z of its first
# part, a slide in the xy plane, and any turn. A turn about z is fine unless said.
SLIDES = {"slider": [2], "cylindrical": [2], "pin-slot": [0], "planar": [0, 1]}


def rotation(q: Array) -> Array:
    """Turns x, y and z one by one with the textbook formula."""
    w, v = q[0], q[1:]
    return np.array([e + 2 * np.cross(v, np.cross(v, e) + w * e) for e in np.eye(3)]).T


def apart(assembly: Assembly, at: Array, rot: list[Array]) -> tuple[float, float]:
    """The largest gap in mm, and the largest wrong angle in degrees, of any joint."""
    gap, wrong = 0.0, 0.0
    for j in assembly.joints:
        a = rot[j.a] @ j.frame_a
        b = rot[j.b] @ j.frame_b
        offset = a.T @ (at[j.b] + rot[j.b] @ j.at_b - at[j.a] - rot[j.a] @ j.at_a)
        offset[SLIDES.get(j.kind, [])] = 0
        gap = max(gap, float(np.linalg.norm(offset)))
        if j.kind != "ball":
            wrong = max(wrong, angle(a[:, 2], b[:, 2]))
        if j.kind in ("rigid", "slider"):
            wrong = max(wrong, angle(a[:, 0], b[:, 0]))
    for link in assembly.links:
        turned = []
        for id in (link.first, link.second):
            j = next(j for j in assembly.joints if j.id == id)
            a, b = rot[j.a] @ j.frame_a, rot[j.b] @ j.frame_b
            size = angle(a[:, 0], b[:, 0])
            turned.append(math.copysign(size, np.cross(a[:, 0], b[:, 0]) @ a[:, 2]))
        # A part that turned right round looks the same, so each number of turns is tried.
        offs = [
            turned[1] - link.ratio * (turned[0] + 360 * full) for full in range(-5, 6)
        ]
        wrong = max(wrong, min(abs((off + 180) % 360 - 180) for off in offs))
    return gap, wrong


def angle(u: Array, v: Array) -> float:
    return math.degrees(math.atan2(np.linalg.norm(np.cross(u, v)), u @ v))
