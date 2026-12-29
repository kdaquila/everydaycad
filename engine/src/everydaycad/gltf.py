"""Writes parts and their hinges as one `.glb` file, for Blender and Godot.

Each part is one named node, in meters with Y up. A part sits under the one that it is
joined to, so it goes where that goes. If it can swing on a hinge, its origin is on the
hinge, so turning the node swings the part. The same goes for other joints that turn.
The other parts keep the document's origin. A part that was moved has the mesh that was
drawn, and its node puts it in its place.

A node can only sit under one other, so some of the joints of a loop are left over. They
are listed in `extras`. A ready-made motion is an ordinary animation, worked out in
`baking.py`, that moves the parts of a loop together.
What glTF has no place for goes in `extras`, described in `docs/blender-and-godot.md`.

This is our own writer because build123d's leaves every part at the document's origin
and has no room for the hinges.
"""

import json
import struct
from collections import deque
from collections.abc import Iterator, Mapping, Set
from dataclasses import dataclass
from typing import Any

import numpy as np
from build123d import Face, Plane
from nanocct.BRep import BRep_Tool
from nanocct.BRepLib import BRepLib_ToolTriangulatedShape
from nanocct.BRepMesh import BRepMesh_IncrementalMesh
from nanocct.BRepTools import BRepTools
from nanocct.TopAbs import TopAbs_Orientation
from nanocct.TopLoc import TopLoc_Location
from numpy.typing import NDArray

from everydaycad.api import BuildError
from everydaycad.assembling import Assembly, Limits, Seats, seat_of
from everydaycad.baking import Baked, Course, bake
from everydaycad.format import ImpossibleMotion, Problem, bodies, in_words
from everydaycad.format_types import EcadDocument, EcadFile, Joint, Part, Relationship
from everydaycad.freeing import free_in
from everydaycad.looks import Look, dressed, linear_color, look_of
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


def to_glb(
    file: EcadFile,
    solids: Mapping[str, NamedSolid],
    seats: Seats,
    limits: Limits,
    assemblies: Mapping[str, Assembly],
    course: Course | None = None,
) -> bytes:
    """The whole file, with the solid of each part by the part's id.

    A part without a solid is left out. Every size has to be one that works out, and
    every joint has to hold. `assemblies` are by the document's id, and can have joints
    that the file leaves out. `course` is the motion that goes along.
    """
    return _Writer(solids, seats, limits, assemblies, course).write(file)


@dataclass(frozen=True)
class _Hang:
    """What a part's node sits under."""

    holder: str
    joint: Joint | None
    """None if a rigid group holds it there."""
    swings: bool
    """Whether it is a hinge that can turn by itself, without moving anything but what
    is under it."""


class _Writer:
    def __init__(
        self,
        solids: Mapping[str, NamedSolid],
        seats: Seats,
        limits: Limits,
        assemblies: Mapping[str, Assembly],
        course: Course | None,
    ) -> None:
        self._solids = solids
        self._seats = seats
        self._limits = limits
        self._assemblies = assemblies
        self._course = course
        self._animations: list[Json] = []
        self._data = bytearray()
        self._views: list[Json] = []
        self._accessors: list[Json] = []
        self._nodes: list[Json] = []
        self._meshes: list[Json] = []
        self._materials: list[Json] = []
        self._shared: dict[tuple[str, Look], int] = {}
        self._dressed: dict[str, Part] = {}

    def write(self, file: EcadFile) -> bytes:
        self._dressed = dressed(file)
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
        if self._animations:
            gltf["animations"] = self._animations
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
        hangs = _hangs(home, self._solids)
        assembly = self._assemblies[home.id]
        seats = {
            id: self._seats[hang.joint.id][hang.joint.parts.index(id)]
            for id, hang in hangs.items()
            if hang.joint and _turns(hang.joint)
        }
        pivots: dict[str, tuple[float, float, float]] = {
            id: (seat.origin.X, seat.origin.Y, seat.origin.Z)
            for id, seat in seats.items()
        }
        own = [part.id for part in home.parts if part.id in self._solids]

        def seen(places: Mapping[str, Placing]) -> dict[str, Placing]:
            """Where each node is on the one that it sits under."""
            at = {id: moving(pivots.get(id, ORIGIN)).then(places[id]) for id in own}
            return {
                id: at[id].then(at[hangs[id].holder].undone) if id in hangs else at[id]
                for id in own
            }

        placings = seen(assembly.placings)
        loops = self._loops(home, hangs, pivots, assembly)
        nodes: dict[str, int] = {}
        for place, plain in enumerate(home.parts):
            if plain.id not in self._solids:
                continue
            part = self._dressed[plain.id]
            pivot = np.array(pivots.get(part.id, ORIGIN))
            hang = hangs.get(part.id)
            placing = placings[part.id]
            extras: Json = {"part": part.id}
            if part.material:
                extras["material"] = part.material
            if hang and hang.swings and hang.joint:
                seat = seats[part.id]
                extras["hinge"] = self._hinge(
                    hang.joint, hang.holder, part.id, seat, assembly
                )
            if part.id in loops:
                extras["loops"] = loops[part.id]
            nodes[part.id] = len(self._nodes)
            node: Json = {
                "name": part.name,
                "mesh": self._mesh(part, place, pivot),
                "translation": _meters(np.array(_steady(placing))).tolist(),
                "extras": extras,
            }
            if placing.turned:
                node["rotation"] = _rotation(placing)
            self._nodes.append(node)
        for joint in home.joints:
            for id in joint.parts:
                if (hang := hangs.get(id)) and hang.joint is joint:
                    holder = self._nodes[nodes[hang.holder]]
                    holder.setdefault("children", []).append(nodes[id])
        for id, hang in hangs.items():
            if hang.joint is None and {id, hang.holder} <= nodes.keys():
                holder = self._nodes[nodes[hang.holder]]
                holder.setdefault("children", []).append(nodes[id])
        course = self._course
        if course and any(it.id == course.joint for it in assembly.document.joints):
            sizes = {id: self._reach_of(id, pivots.get(id, ORIGIN)) for id in own}
            limits = self._limits.get(course.joint, {})
            self._animate(bake(assembly, course, limits, seen, sizes), nodes)
        return [node for id, node in nodes.items() if id not in hangs]

    def _reach_of(self, part: str, pivot: tuple[float, float, float]) -> float:
        """How far a part reaches from its node's origin, or a bit more."""
        box = self._solids[part].shape.bounding_box()
        far = np.maximum(
            np.abs(np.array([*box.min]) - pivot), np.abs(np.array([*box.max]) - pivot)
        )
        return float(np.linalg.norm(far))

    def _animate(self, baked: Baked, nodes: Mapping[str, int]) -> None:
        """Every node that moves goes from key to key, all of them at the same times."""
        course = baked.course
        if not baked.places:
            message = f'None of these parts move in the motion "{course.name}".'
            raise ImpossibleMotion(message)
        times = np.array(baked.shares) * course.seconds
        time = self._add(times.astype(np.float32), "SCALAR", FLOATS)
        self._accessors[time] |= {"min": [0], "max": [float(np.float32(times[-1]))]}
        samplers: list[Json] = []
        channels: list[Json] = []
        for part, places in baked.places.items():
            spots = _meters(np.array([_steady(it) for it in places]))
            turns = np.array([_rotation(it) for it in places])
            # The same turn can be written in two ways. The nearer one to the last key.
            flips = np.sign((turns[1:] * turns[:-1]).sum(axis=1))
            turns[1:] *= np.cumprod(flips)[:, None]
            for path, values, kind, least in (
                ("translation", spots, "VEC3", 1e-9),
                ("rotation", turns, "VEC4", 1e-8),
            ):
                if np.ptp(values, axis=0).max() <= least:
                    continue
                added = self._add(values.astype(np.float32), kind, FLOATS)
                channels.append(
                    {
                        "sampler": len(samplers),
                        "target": {"node": nodes[part], "path": path},
                    }
                )
                samplers.append(
                    {"input": time, "output": added, "interpolation": "LINEAR"}
                )
        self._animations.append(
            {
                "name": course.name,
                "samplers": samplers,
                "channels": channels,
                "extras": {
                    "joint": course.joint,
                    "moves": "turn" if course.what == "angle" else "slide",
                    "from": course.start,
                    "to": course.end,
                },
            }
        )

    def _loops(
        self,
        home: EcadDocument,
        hangs: Mapping[str, _Hang],
        pivots: Mapping[str, tuple[float, float, float]],
        assembly: Assembly,
    ) -> dict[str, list[Json]]:
        """The joints that no part hangs by, as both of their parts hang on something
        already. They are listed on the second part, or the first if that one stays."""
        body = bodies(home)
        used = {hang.joint.id for hang in hangs.values() if hang.joint}
        found: dict[str, list[Json]] = {}
        for joint in home.joints:
            a, b = joint.parts
            if joint.id in used or body[a] == body[b] or {a, b} <= assembly.staying:
                continue
            on, other = (a, b) if b in assembly.staying else (b, a)
            loop: Json = {
                "id": joint.id,
                "name": joint.name,
                "kind": joint.kind,
                "other": other,
            }
            if not isinstance(joint, Relationship):
                seats = dict(zip(joint.parts, self._seats[joint.id], strict=True))
                for key, id in (("at", on), ("other_at", other)):
                    spot = np.array([*seats[id].origin]) - pivots.get(id, ORIGIN)
                    loop[key] = _meters(spot.round(10)).tolist()
                if joint.kind == "revolute":
                    loop |= self._swing(joint, on, seats[on], assembly)
            found.setdefault(on, []).append(loop)
        return found

    def _hinge(
        self, joint: Joint, holder: str, part: str, seat: Plane, assembly: Assembly
    ) -> Json:
        return {
            "id": joint.id,
            "name": joint.name,
            "fixed": holder,
            "moving": part,
            **self._swing(joint, part, seat, assembly),
        }

    def _swing(self, joint: Joint, part: str, seat: Plane, assembly: Assembly) -> Json:
        """Which way a hinge points, and how far the part can turn from where it is.
        `seat` is where the hinge is on the part, as that was drawn."""
        axis = seat_of(joint, seat).ways[:, 2]
        if joint.parts[0] == part:  # Then the angle grows as it turns the other way.
            axis = 0 - axis
        swing: Json = {"axis": _y_up(axis).tolist()}
        if limits := self._limits.get(joint.id, {}).get("angle"):
            # A node turns on from where the part is now.
            least, most = limits
            now = round(assembly.value(joint.id, "angle") or 0, 9)
            turns = (now, now + 360, now - 360)
            now = next((it for it in turns if least <= it <= most), now)
            swing["min"], swing["max"] = least - now, most - now
        return swing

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
        use: int | None = None,
    ) -> int:
        """Store a list of numbers. Each takes 4 bytes, so all of them stay aligned."""
        data = items.tobytes()
        view = {
            "buffer": 0,
            "byteOffset": len(self._data),
            "byteLength": len(data),
        }
        if use is not None:
            view["target"] = use
        self._views.append(view)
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


def _turns(joint: Joint) -> bool:
    return not isinstance(joint, Relationship) and free_in(joint)[1] is not None


def _rotation(placing: Placing) -> list[float]:
    """As glTF has it, with the cosine last."""
    w, *axis = placing.turn
    return [*_y_up(np.array(axis)).tolist(), w]


def _steady(placing: Placing) -> tuple[float, float, float]:
    """How far it is moved, without the last digits, which are only rounding."""
    x, y, z = (round(each, 10) + 0.0 for each in placing.moved)
    return x, y, z


def _hangs(home: EcadDocument, solids: Mapping[str, NamedSolid]) -> dict[str, _Hang]:
    """What each part hangs on, if anything. A node can only sit under one other, so
    this goes from joint to joint, starting at what stays where it is."""
    problems = [
        Problem(
            f"documents/{home.id}/joints/{joint.id}",
            f'Nothing makes part "{id}" yet.',
        )
        for joint in home.joints
        for id in joint.parts
        if id not in solids
    ]
    if problems:
        raise BuildError(in_words({"documents": [home]}, problems))
    joined: dict[str, list[Joint]] = {part.id: [] for part in home.parts}
    for joint in home.joints:
        for id in joint.parts:
            joined[id].append(joint)
    body = bodies(home)
    held_still = {body[part.id] for part in home.parts if part.grounded}
    # A part that a rigid group holds to one of those stays as well.
    grounded = [part.id for part in home.parts if body[part.id] in held_still]
    beside: dict[str, list[str]] = {}
    for id, on in body.items():
        beside.setdefault(on, []).append(id)
    # Without those, the first part of a joint holds the second, as far as that goes.
    held = {joint.parts[1] for joint in home.joints}
    rest = sorted(joined, key=lambda id: id in held)
    swinging = _swinging(home, set(grounded))

    hangs: dict[str, _Hang] = {}
    seen = set(grounded)
    queue = deque(grounded)
    for first in [None, *rest]:
        if first is not None and first not in seen:
            seen.add(first)
            queue.append(first)
        while queue:
            holder = queue.popleft()
            for other in beside[body[holder]]:
                if other not in seen:
                    seen.add(other)
                    queue.append(other)
                    hangs[other] = _Hang(holder, None, False)
            for joint in joined[holder]:
                a, b = joint.parts
                other = b if a == holder else a
                if other not in seen:
                    seen.add(other)
                    queue.append(other)
                    hangs[other] = _Hang(holder, joint, joint.id in swinging)
    return hangs


def _swinging(home: EcadDocument, grounded: Set[str]) -> set[str]:
    """The hinges that aren't in a loop. One in a loop, such as in a linkage, only turns
    together with others, so turning its node alone would tear the loop apart."""
    found: set[str] = set()
    for hinge in home.joints:
        if hinge.kind != "revolute":
            continue
        # What still hangs together without it. All that is grounded counts as one.
        root = bodies(home)
        root |= dict.fromkeys(grounded, min(grounded, default=""))  # Whole groups.

        def find(id: str, root: dict[str, str] = root) -> str:
            while root[id] != id:
                root[id] = id = root[root[id]]
            return id

        for joint in home.joints:
            if joint is not hinge:
                a, b = map(find, joint.parts)
                root[a] = b
        a, b = map(find, hinge.parts)
        if a != b:
            found.add(hinge.id)
    return found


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
