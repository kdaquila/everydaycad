"""Cuts parts into triangles, and reads those back."""

import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal

import numpy as np
from build123d import Face, Shape
from nanocct.BRep import BRep_Tool
from nanocct.BRepLib import BRepLib_ToolTriangulatedShape
from nanocct.BRepMesh import BRepMesh_IncrementalMesh
from nanocct.BRepTools import BRepTools
from nanocct.Poly import Poly_Triangulation
from nanocct.TopAbs import TopAbs_Orientation
from nanocct.TopLoc import TopLoc_Location
from numpy.typing import NDArray

type Fineness = Literal["coarse", "normal", "fine"]

# How far the triangles may stray from the real surface in mm, and how much they may
# turn from one to the next in degrees. The second keeps small holes round.
FINENESS: Mapping[Fineness, tuple[float, float]] = {
    "coarse": (0.5, 30),
    "normal": (0.1, 15),
    "fine": (0.01, 5),
}


def cut_into_triangles(shape: Shape, fineness: Fineness | float) -> None:
    """Open CASCADE keeps the triangles on the faces, where they can be read.
    A number is how far they may stray, in mm."""
    if isinstance(fineness, str):
        within, turn = FINENESS[fineness]
    else:
        within, turn = fineness, FINENESS["normal"][1]
    # Drop any that are there already, as they can be finer or coarser.
    BRepTools.Clean_s(shape.wrapped)
    BRepMesh_IncrementalMesh(shape.wrapped, within, False, math.radians(turn), True)


@dataclass(frozen=True)
class FaceMesh:
    """The triangles of one face, in the part's own space."""

    points: NDArray[np.float64]
    normals: NDArray[np.float64]
    """The exact way that the surface faces at each point, out of the part."""
    triangles: NDArray[np.int64]
    """Counterclockwise from outside, counting points from 0."""
    made: Poly_Triangulation
    """As Open CASCADE has it."""


def read_mesh(face: Face) -> FaceMesh | None:
    """None if Open CASCADE couldn't cut the face into triangles."""
    where = TopLoc_Location()
    mesh = BRep_Tool.Triangulation_s(face.wrapped, where)
    if not mesh:
        return None
    BRepLib_ToolTriangulatedShape.ComputeNormals_s(face.wrapped, mesh)
    points = np.array(mesh.InternalNodes(), dtype=np.float64)
    normals = np.array(mesh.InternalNormals(), dtype=np.float64)
    triangles = np.array(mesh.InternalTriangles(), dtype=np.int64) - 1
    if not where.IsIdentity():
        move = where.Transformation()
        moved = np.array([[move.Value(r, c) for c in range(1, 5)] for r in range(1, 4)])
        points = points @ moved[:, :3].T + moved[:, 3]
        normals = normals @ moved[:, :3].T
    if face.wrapped.Orientation() == TopAbs_Orientation.TopAbs_REVERSED:
        normals = -normals
        triangles = triangles[:, ::-1]
    return FaceMesh(points, normals, triangles, mesh)
