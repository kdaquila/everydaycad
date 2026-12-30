"""Where the points of flat things are on a texture, as u and v in mm.

`unrolling.py` says what those are, and does the faces of solids. This is what it shares
with meshes, so keep it free of the CAD libraries.
"""

from collections.abc import Sequence

import numpy as np
from numpy.typing import NDArray

type Array = NDArray[np.float64]

LONGER = 1.001
"""How much longer a side has to be to count as the longest. Otherwise rounding would
decide it for a cube."""


def longest_first(size: Sequence[float]) -> list[Array]:
    """The directions of x, y and z, that of the longest side first."""
    left = dict(enumerate(size))
    sides: list[Array] = []
    while left:
        longest = max(left.values())
        first = next(i for i, long in left.items() if long * LONGER >= longest)
        sides.append(np.eye(3)[first])
        del left[first]
    return sides


def onto_plane(points: Array, normal: Array, sides: Sequence[Array]) -> Array:
    """Straight onto a plane that faces this way. u goes along the longest side that
    isn't about square to it."""
    normal = normal / max(float(np.linalg.norm(normal)), 1e-30)
    right = next(side for side in sides if abs(side @ normal) < 0.995)
    right = right - (right @ normal) * normal
    right /= np.linalg.norm(right)
    up = np.cross(normal, right)
    # So that all sides of a part are the same way up. For a post, that is along it.
    upward = right if abs(right[2]) > abs(up[2]) + 1e-6 else up
    if upward @ (1e-6, 1e-3, 1) < 0:
        right, up = -right, -up
    return np.stack((points @ right, -(points @ up)), axis=-1)


def from_its_sides(
    corners: Array, sides: Sequence[Array]
) -> tuple[Array, NDArray[np.int64]]:
    """For triangles that nobody knows the face of: each goes onto the side of a box
    that it faces most. So it is at real size where it is flat, and up to 1.7 times too
    large where it is slanted. Also says which of the 6 sides that is."""
    a, b, c = np.moveaxis(corners, 1, 0)
    facing = np.cross(b - a, c - a)
    axis = abs(facing).argmax(axis=1)
    which = 2 * axis + (facing[np.arange(len(axis)), axis] < 0)
    flat = np.zeros((*corners.shape[:2], 2))
    for side in range(6):
        way = np.eye(3)[side // 2] * (1 - 2 * (side % 2))
        there = which == side
        flat[there] = onto_plane(corners[there], way, sides)
    return flat, which
