"""Writes parts as one STL file: only triangles, without names, colors or units.

Each part, or each piece of one, is a closed mesh of its own. That is checked before
anything is written, because a mesh with a gap is of no use for calculations.
"""

import struct
from collections.abc import Iterable, Mapping
from typing import Literal

import numpy as np
from build123d import Compound, Solid
from nanocct.BRep import BRep_Tool
from nanocct.BRepMesh import BRepMesh_IncrementalMesh
from nanocct.BRepTools import BRepTools
from nanocct.TopAbs import TopAbs_Orientation
from nanocct.TopLoc import TopLoc_Location
from numpy.typing import NDArray

from everydaycad.placing import DRAWN, Placing

type Fineness = Literal["coarse", "normal", "fine"]
type Triangles = NDArray[np.float32]
"""Three corners for each triangle, counterclockwise from outside."""

# How far the triangles may stray from the real surface in mm, and how much they may
# turn from one to the next in degrees. The second keeps small holes round.
FINENESS: Mapping[Fineness, tuple[float, float]] = {
    "coarse": (0.5, 30),
    "normal": (0.1, 15),
    "fine": (0.01, 5),
}
# There is no place in the file for this but the header, which few programs show.
HEADER = b"EverydayCAD. Units: millimeters"


class NotClosed(ValueError):
    """The triangles leave a gap."""


def to_triangles(
    shape: Solid | Compound, fineness: Fineness | float, placing: Placing = DRAWN
) -> Triangles:
    """The surface of a part. A number is how far the triangles may stray, in mm.

    `shape` is the part as it was drawn. It is moved to its place once it is triangles,
    so that it has the same ones wherever it is, and stays closed.
    """
    if isinstance(fineness, str):
        within, turn = FINENESS[fineness]
    else:
        within, turn = fineness, FINENESS["normal"][1]
    # Drop any mesh that is there already, as it can be finer or coarser.
    BRepTools.Clean_s(shape.wrapped)
    BRepMesh_IncrementalMesh(shape.wrapped, within, False, np.radians(turn), True)
    found: list[Triangles] = []
    for face in shape.faces():
        place = TopLoc_Location()
        mesh = BRep_Tool.Triangulation_s(face.wrapped, place)
        if mesh is None:
            raise NotClosed
        corners = np.asarray(mesh.InternalNodes(), dtype=np.float64)
        if not place.IsIdentity():
            move = place.Transformation()
            rows = [[move.Value(row, i) for i in range(1, 5)] for row in range(1, 4)]
            matrix = np.array(rows)
            corners = corners @ matrix[:, :3].T + matrix[:, 3]
        order = np.asarray(mesh.InternalTriangles(), dtype=np.int64) - 1
        if face.wrapped.Orientation() == TopAbs_Orientation.TopAbs_REVERSED:
            order = order[:, ::-1]
        found.append(corners.astype(np.float32)[order])
    triangles = np.concatenate(found)
    triangles = _without_slivers(triangles)
    if not is_closed(triangles):
        raise NotClosed
    if placing.is_drawn:
        return triangles
    # Corners in the same place get the same numbers here, so they still meet.
    exact = triangles.astype(np.float64) @ np.array(placing.matrix).T
    return _without_slivers((exact + placing.moved).astype(np.float32))


def _without_slivers(triangles: Triangles) -> Triangles:
    """A sliver can end up with two corners in the same place. Without it, the two
    triangles beside it meet there."""
    a, b, c = triangles[:, 0], triangles[:, 1], triangles[:, 2]
    is_flat = (a == b).all(axis=1) | (b == c).all(axis=1) | (c == a).all(axis=1)
    return triangles[~is_flat]


def is_closed(triangles: Triangles) -> bool:
    """Whether every side of a triangle has another beside it, running the other way."""
    if not len(triangles):
        return False
    corners = triangles.reshape(-1, 3) + 0.0  # so that -0 is the same as 0
    _, which = np.unique(corners, axis=0, return_inverse=True)
    order = which.reshape(-1, 3)
    start, end = order.ravel(), np.roll(order, -1, axis=1).ravel()
    size = order.max() + 1
    there, back = np.sort(start * size + end), np.sort(end * size + start)
    return bool((there == back).all())


def to_stl(meshes: Iterable[Triangles]) -> bytes:
    triangles = np.concatenate(list(meshes))
    out = np.zeros(
        len(triangles),
        dtype=[("normal", "<f4", 3), ("corners", "<f4", (3, 3)), ("extra", "<u2")],
    )
    exact = triangles.astype(np.float64)
    normals = np.cross(exact[:, 1] - exact[:, 0], exact[:, 2] - exact[:, 0])
    lengths = np.linalg.norm(normals, axis=1, keepdims=True)
    out["normal"] = np.divide(normals, lengths, where=lengths > 0, out=normals * 0)
    out["corners"] = triangles
    return HEADER.ljust(80) + struct.pack("<I", len(triangles)) + out.tobytes()
