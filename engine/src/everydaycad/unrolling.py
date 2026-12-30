"""Lays the faces of a part out flat at real size, so that a texture fits on them.

Each point of a face gets two numbers in mm, u and v. Seen from outside, the right of a
texture is where u grows, and its bottom where v grows, as in glTF. So nothing is
mirrored.

- u goes along the longest side of the part, as far as the face lets it.
- Both are measured from the part's origin, so a texture stays where it is when the part
  gets longer.
- A cylinder is unrolled by its exact radius. Once around is exactly its circumference
  further, also where the face closes. All pieces of a cylinder fit together, but for
  whole turns. A cone is rolled out flat, which is exact as well.
- What can't be laid flat, such as a ball, has its real size across its middle.

`docs/blender-and-gltf.md` says it for people who use the files.
"""

import math

import numpy as np
from build123d import Face, Shape
from nanocct.BRepAdaptor import BRepAdaptor_Surface
from nanocct.GeomAbs import GeomAbs_SurfaceType as Kind
from nanocct.gp import gp_Ax3, gp_Dir, gp_Pnt, gp_Vec
from numpy.typing import NDArray

from everydaycad.meshing import FaceMesh

type Array = NDArray[np.float64]

LONGER = 1.001
"""How much longer a side has to be to count as the longest. Otherwise rounding would
decide it for a cube."""
STEPS = 256
"""Pieces that a curve is measured in."""


class Unroller:
    """For one part. `shape` is all of it, as it was drawn.

    Make it before the part is cut into triangles, as measuring the part drops them.
    """

    def __init__(self, shape: Shape) -> None:
        box = shape.bounding_box()
        left = {i: size for i, size in enumerate(tuple(box.size))}
        self._sides: list[Array] = []
        """The directions of x, y and z, the longest side of the part first."""
        while left:
            longest = max(left.values())
            first = next(i for i, size in left.items() if size * LONGER >= longest)
            self._sides.append(np.eye(3)[first])
            del left[first]

    def lay_out(self, face: Face, mesh: FaceMesh) -> Array:
        """u and v of each point of the face's mesh."""
        points, normals = mesh.points, mesh.normals
        surface = BRepAdaptor_Surface(face.wrapped)
        kind = surface.GetType()
        if kind == Kind.GeomAbs_Plane or not mesh.made.HasUVNodes():
            return self.flat(points, normals.mean(axis=0))
        places = np.array(mesh.made.InternalUVNodes(), dtype=np.float64)
        if kind == Kind.GeomAbs_Cylinder:
            cylinder = surface.Cylinder()
            around = _Around(cylinder.Position())
            turned = around.angles(places[:, 0]) * cylinder.Radius()
            along = points @ around.axis
        elif kind == Kind.GeomAbs_Cone:
            cone = surface.Cone()
            around = _Around(cone.Position())
            tip = _numbers(cone.Apex())
            slant = np.linalg.norm(points - tip, axis=1)
            # Which way along the axis it gets wider.
            wider = math.copysign(1, float(((points - tip) @ around.axis).sum()))
            angles = around.angles(places[:, 0]) * abs(math.sin(cone.SemiAngle()))
            turned = slant * np.sin(angles)
            along = tip @ around.axis + wider * slant * np.cos(angles)
        else:
            return self._any(surface, places, points, normals)
        far = points - around.at
        far -= np.outer(far @ around.axis, around.axis)
        outward = math.copysign(1, float((far * normals).sum()))
        if abs(around.axis @ self._sides[0]) > math.sqrt(0.5):
            return np.stack((along, outward * turned), axis=1)
        return np.stack((outward * turned, -along), axis=1)

    def flat(self, points: Array, normal: Array) -> Array:
        """Straight onto a plane that faces this way."""
        normal = _unit(normal)
        # The longest side that isn't about square to the plane.
        right = next(side for side in self._sides if abs(side @ normal) < 0.995)
        right = _unit(right - (right @ normal) * normal)
        up = np.cross(normal, right)
        # So that the front and the back of a part are the same way up.
        if up @ (1e-6, 1e-3, 1) < 0:
            right, up = -right, -up
        return np.stack((points @ right, -(points @ up)), axis=1)

    def _any(
        self, surface: BRepAdaptor_Surface, places: Array, points: Array, out: Array
    ) -> Array:
        """Measured along the two lines through the middle of the face."""
        low, high = places.min(axis=0), places.max(axis=0)
        middle = (low + high) / 2
        if surface.GetType() == Kind.GeomAbs_Torus and high[1] - low[1] > 6:
            # Between the inside of the ring and its outside.
            middle[1] = math.pi / 2
        at, along_u, along_v = _slopes(surface, middle)
        # Lines that only go straight on, such as the walls of a curved outline.
        straight = (
            _numbers(surface.Direction())
            if surface.GetType() == Kind.GeomAbs_SurfaceOfExtrusion
            else None
        )

        def lengths(which: int, slope: Array) -> Array:
            """How far along each point is. Near the middle that is as on a plane."""
            values = np.linspace(low[which], high[which], STEPS + 1)
            line = np.array(
                [
                    _numbers(
                        surface.Value(v, middle[1])
                        if which == 0
                        else surface.Value(middle[0], v)
                    )
                    for v in values.tolist()
                ]
            )
            if straight is not None:
                line -= np.outer(line @ straight, straight)
            pieces = np.linalg.norm(np.diff(line, axis=0), axis=1)
            far = np.concatenate(([0], np.cumsum(pieces)))
            here = float(at @ _unit(slope))
            return (
                np.interp(places[:, which], values, far)
                - np.interp(middle[which], values, far)
                + here
            )

        if straight is not None:
            along_u = along_u - (along_u @ straight) * straight
        first, second = lengths(0, along_u), lengths(1, along_v)
        if straight is not None:
            # Exact, however crooked the outline is that goes along it.
            second = points @ straight
        nearest = int(((places - middle) ** 2).sum(axis=1).argmin())
        side = float(np.cross(along_u, along_v) @ out[nearest])
        outward = math.copysign(1, side)
        long = self._sides[0]
        if abs(_unit(along_u) @ long) >= abs(_unit(along_v) @ long) - 1e-6:
            return np.stack((first, -outward * second), axis=1)
        return np.stack((second, outward * first), axis=1)


class _Around:
    """Angles about an axis, that are the same for every face around the same one."""

    def __init__(self, place: gp_Ax3) -> None:
        self.at = _numbers(place.Location())
        axis = _numbers(place.Direction())
        # The way that it points mostly, so that no face of it is the other way round.
        self.axis = axis * (1 if axis[np.argmax(abs(axis).round(6))] > 0 else -1)
        x, y = (_numbers(way) for way in (place.XDirection(), place.YDirection()))
        self._turns = math.copysign(1, float(np.cross(x, y) @ self.axis))
        side = np.eye(3)[np.argmin(abs(self.axis).round(6))]
        zero = _unit(side - (side @ self.axis) * self.axis)
        self._start = math.atan2(float(x @ np.cross(self.axis, zero)), float(x @ zero))

    def angles(self, turned: Array) -> Array:
        """From what Open CASCADE counts around this face."""
        found = self._start + self._turns * turned
        middle = float(found.min() + found.max()) / 2
        # The last digits must not decide it for a face that is all around.
        return found - math.tau * math.floor((middle + math.pi) / math.tau + 1e-6)


def _slopes(surface: BRepAdaptor_Surface, at: Array) -> tuple[Array, Array, Array]:
    """A point, and the two ways that the surface goes on from there."""
    point, u, v = gp_Pnt(), gp_Vec(), gp_Vec()
    surface.D1(float(at[0]), float(at[1]), point, u, v)
    return _numbers(point), _numbers(u), _numbers(v)


def _numbers(thing: gp_Pnt | gp_Vec | gp_Dir) -> Array:
    return np.array((thing.X(), thing.Y(), thing.Z()))


def _unit(vector: Array) -> Array:
    length = float(np.linalg.norm(vector))
    return vector / length if length > 0 else vector
