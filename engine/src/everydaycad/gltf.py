"""Writes parts and their hinges as one `.glb` file, for Blender and Godot.

Each part is one named node, in meters with Y up. A part that turns on a hinge sits
under the part that holds it, with its origin on the hinge, so turning the node swings
the part. The other parts keep the document's origin. A part that was moved has the mesh
that was drawn, and its node puts it in its place. What glTF has no place for goes
in `extras`, described in `docs/blender-and-godot.md`.

This is our own writer because build123d's leaves every part at the document's origin
and has no room for the hinges.
"""

import json
import math
import struct
from collections.abc import Iterator, Mapping
from typing import Any

import numpy as np
from build123d import Face
from nanocct.BRep import BRep_Tool
from nanocct.BRepLib import BRepLib_ToolTriangulatedShape
from nanocct.BRepMesh import BRepMesh_IncrementalMesh
from nanocct.BRepTools import BRepTools
from nanocct.TopAbs import TopAbs_Orientation
from nanocct.TopLoc import TopLoc_Location
from numpy.typing import NDArray

from everydaycad.api import BuildError
from everydaycad.format import Problem, in_words
from everydaycad.format_types import EcadDocument, EcadFile, Joint, Part
from everydaycad.formulas import Formulas
from everydaycad.looks import Look, linear_color, look_of
from everydaycad.naming import NamedSolid
from everydaycad.placing import ORIGIN, Placing, moving

type Array = NDArray[np.float64]
type Json = dict[str, Any]

# How far the flat pieces may stray from a curve: this share of the part's size, and
# this many radians per piece. Fine enough for a close-up.
DETAIL = 1 / 5000
SMOOTH = 0.1

# Numbers that glTF gives a meaning to.
FLOATS, WHOLE_NUMBERS = 5126, 5125
CORNERS, TRIANGLES = 34962, 34963


def to_glb(file: EcadFile, solids: Mapping[str, NamedSolid]) -> bytes:
    """The whole file, with the solid of each part by the part's id.

    A part without a solid is left out. Every size has to be one that works out.
    """
    return _Writer(Formulas(file.variables), solids).write(file)


class _Writer:
    def __init__(self, formulas: Formulas, solids: Mapping[str, NamedSolid]) -> None:
        self._formulas = formulas
        self._solids = solids
        self._data = bytearray()
        self._views: list[Json] = []
        self._accessors: list[Json] = []
        self._nodes: list[Json] = []
        self._meshes: list[Json] = []
        self._materials: list[Json] = []
        self._shared: dict[tuple[str, Look], int] = {}

    def write(self, file: EcadFile) -> bytes:
        roots = [root for home in file.documents for root in self._document(home)]
        gltf = {
            "asset": {"version": "2.0", "generator": "EverydayCAD"},
            "scene": 0,
            "scenes": [{"nodes": roots}],
            "nodes": self._nodes,
            "meshes": self._meshes,
            "materials": self._materials,
            "accessors": self._accessors,
            "bufferViews": self._views,
            "buffers": [{"byteLength": len(self._data)}],
        }
        text = json.dumps(gltf, separators=(",", ":")).encode()
        text += b" " * (-len(text) % 4)
        size = 28 + len(text) + len(self._data)
        return b"".join(
            (
                struct.pack("<4sII", b"glTF", 2, size),
                struct.pack("<I4s", len(text), b"JSON") + text,
                struct.pack("<I4s", len(self._data), b"BIN\0") + self._data,
            )
        )

    def _document(self, home: EcadDocument) -> list[int]:
        """Add a document's parts, and return the nodes that sit under no other."""
        holders = _holders(home, self._solids)
        pivots: dict[str, tuple[float, ...]] = {
            id: tuple(self._formulas.length(size) for size in joint.at)
            for id, joint in holders.items()
        }
        placings = {
            part.id: moving(pivots.get(part.id, ORIGIN)).then(Placing.of(part.place))
            for part in home.parts
        }
        nodes: dict[str, int] = {}
        for place, part in enumerate(home.parts):
            if part.id not in self._solids:
                continue
            pivot = np.array(pivots.get(part.id, ORIGIN))
            joint = holders.get(part.id)
            placing = placings[part.id]
            if joint:
                placing = placing.then(placings[joint.parts[0]].undone)
            extras: Json = {"part": part.id}
            if part.material:
                extras["material"] = part.material
            if joint:
                extras["hinge"] = self._hinge(joint, placing)
            nodes[part.id] = len(self._nodes)
            node: Json = {
                "name": part.name,
                "mesh": self._mesh(part, place, pivot),
                "translation": _meters(np.array(placing.moved)).tolist(),
                "extras": extras,
            }
            if placing.turned:
                w, *axis = placing.turn
                node["rotation"] = [*_y_up(np.array(axis)).tolist(), w]
            self._nodes.append(node)
        for id, joint in holders.items():
            holder = self._nodes[nodes[joint.parts[0]]]
            holder.setdefault("children", []).append(nodes[id])
        return [node for id, node in nodes.items() if id not in holders]

    def _hinge(self, joint: Joint, placing: Placing) -> Json:
        """`placing` is where the turning part is, seen from the part that holds it."""
        axis = np.array(joint.direction, dtype=float)
        axis /= np.abs(axis).max()  # first, as squaring a huge number is too much
        axis /= np.linalg.norm(axis)
        hinge: Json = {
            "id": joint.id,
            "name": joint.name,
            "fixed": joint.parts[0],
            "moving": joint.parts[1],
            "axis": _y_up(axis).tolist(),
        }
        if joint.limits:
            # They count from how the part was drawn, and a node turns on from now.
            w, *way = placing.turn
            now = math.degrees(2 * math.atan2(float(np.dot(way, axis)), w))
            now = round(now - 360 * round(now / 360), 9)
            hinge["min"] = self._formulas.angle(joint.limits.min) - now
            hinge["max"] = self._formulas.angle(joint.limits.max) - now
        return hinge

    def _mesh(self, part: Part, place: int, pivot: Array) -> int:
        """One mesh for the part, and which of its triangles belong to which face.
        `place` is the part's in its document, for a color as in the app."""
        solid = self._solids[part.id]
        shape = solid.shape
        # Drop any mesh that a picture left, so the same file always gives the same one.
        BRepTools.Clean_s(shape.wrapped)
        detail = shape.bounding_box().diagonal * DETAIL
        BRepMesh_IncrementalMesh(shape.wrapped, detail, False, SMOOTH, True)

        points: list[Array] = []
        normals: list[Array] = []
        triangles: list[NDArray[np.int64]] = []
        faces: list[Json] = []
        corner = start = 0
        for face in shape.faces():
            places, facing, order = _face_mesh(face)
            points.append(places)
            normals.append(facing)
            triangles.append(order + corner)
            names = solid.names[face]
            faces.append({"names": names, "start": start, "count": len(order)})
            corner += len(places)
            start += len(order)

        index = len(self._meshes)
        places = _meters(np.concatenate(points) - pivot).astype(np.float32)
        spot = self._add(places, "VEC3", FLOATS, CORNERS)
        self._accessors[spot] |= {
            "min": places.min(axis=0).tolist(),
            "max": places.max(axis=0).tolist(),
        }
        facing = _y_up(np.concatenate(normals)).astype(np.float32)
        order = np.concatenate(triangles).astype(np.uint32).ravel()
        piece = {
            "attributes": {
                "POSITION": spot,
                "NORMAL": self._add(facing, "VEC3", FLOATS, CORNERS),
            },
            "indices": self._add(order, "SCALAR", WHOLE_NUMBERS, TRIANGLES),
            "material": self._material(part, place),
        }
        self._meshes.append(
            {"name": part.name, "primitives": [piece], "extras": {"faces": faces}}
        )
        return index

    def _material(self, part: Part, place: int) -> int:
        """Parts of the same material and color share one. Without a material, the part
        has its own, by its own name."""
        look = look_of(part, place)
        key = (part.material, look) if part.material else (f"parts/{part.id}", look)
        if key not in self._shared:
            self._shared[key] = len(self._materials)
            material: Json = {
                "name": part.material or part.name,
                "pbrMetallicRoughness": {
                    "baseColorFactor": [
                        *linear_color(look.color).round(4).tolist(),
                        look.opacity,
                    ],
                    "metallicFactor": look.metalness,
                    "roughnessFactor": look.roughness,
                },
            }
            if look.opacity < 1:
                material["alphaMode"] = "BLEND"
            if part.material:
                material["extras"] = {"material": part.material}
            self._materials.append(material)
        return self._shared[key]

    def _add(
        self,
        items: NDArray[np.float32] | NDArray[np.uint32],
        kind: str,
        number: int,
        use: int,
    ) -> int:
        """Store a list of numbers. Each takes 4 bytes, so all of them stay aligned."""
        data = items.tobytes()
        self._views.append(
            {
                "buffer": 0,
                "byteOffset": len(self._data),
                "byteLength": len(data),
                "target": use,
            }
        )
        self._data += data
        self._accessors.append(
            {
                "bufferView": len(self._views) - 1,
                "componentType": number,
                "count": len(items),
                "type": kind,
            }
        )
        return len(self._accessors) - 1


def _holders(home: EcadDocument, solids: Mapping[str, NamedSolid]) -> dict[str, Joint]:
    """The joint that each moving part hangs on. A node can only sit under one other."""
    holders: dict[str, Joint] = {}
    problems: list[Problem] = []
    groups = {part.id: {part.id} for part in home.parts}  # what is joined up so far
    for joint in home.joints:
        fixed, moving = joint.parts
        here = f"documents/{home.id}/joints/{joint.id}"
        for id in joint.parts:
            if id not in solids:
                problems.append(Problem(here, f'Nothing makes part "{id}" yet.'))
        if groups[fixed] is groups[moving]:
            message = (
                f'This closes a loop: "{fixed}" and "{moving}" are already joined. '
                "A loop can't be exported. Take out one of its joints."
            )
            problems.append(Problem(here, message))
            continue
        if moving in holders:
            message = (
                f'Part "{moving}" already turns on joint "{holders[moving].id}", and '
                "can only be exported under one part. Swap the parts of one of them, "
                "and turn its direction round so that angles still go the same way."
            )
            problems.append(Problem(here, message))
        holders[moving] = joint
        groups[fixed] |= groups[moving]
        for id in groups[fixed]:
            groups[id] = groups[fixed]
    if problems:
        raise BuildError(in_words({"documents": [home]}, problems))
    return holders


def _face_mesh(face: Face) -> tuple[Array, Array, NDArray[np.int64]]:
    """The corners of a meshed face, the exact way it faces at each, and its
    triangles."""
    place = TopLoc_Location()
    mesh = BRep_Tool.Triangulation_s(face.wrapped, place)
    if mesh is None:
        raise RuntimeError("Open CASCADE couldn't turn a face into triangles")
    BRepLib_ToolTriangulatedShape.ComputeNormals_s(face.wrapped, mesh)
    move = place.Transformation()

    def rows() -> Iterator[tuple[float, ...]]:
        for i in range(1, mesh.NbNodes() + 1):
            at, out = mesh.Node(i).Transformed(move), mesh.Normal(i).Transformed(move)
            yield at.X(), at.Y(), at.Z(), out.X(), out.Y(), out.Z()

    table = np.array(list(rows()))
    points, normals = table[:, :3], table[:, 3:]
    triangles = np.array(mesh.InternalTriangles(), dtype=np.int64) - 1
    if face.wrapped.Orientation() == TopAbs_Orientation.TopAbs_REVERSED:
        return points, -normals, triangles[:, ::-1]
    return points, normals, triangles


def _y_up(vectors: Array) -> Array:
    """From Z up to Y up. This only turns things, so angles keep their direction."""
    return vectors[..., [0, 2, 1]] * (1, 1, -1) + 0.0


def _meters(points: Array) -> Array:
    return _y_up(points) / 1000
