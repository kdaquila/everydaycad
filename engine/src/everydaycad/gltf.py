"""Writes parts and their hinges as one `.glb` file, for Blender and Godot.

Each part is one named node, in meters with Y up. A part sits under the one that it is
joined to, so it goes where that goes. If it can swing on a hinge, its origin is on the
hinge, so turning the node swings the part. The same goes for other joints that turn.
The other parts keep the document's origin. A part that was moved has the mesh that was
drawn, and its node puts it in its place.

A node can only sit under one other, so some of the joints of a loop are left over. They
are listed in `extras`, as is all that glTF has no place for. It is described in
`docs/blender-and-gltf.md`.

This is our own writer because build123d's leaves every part at the document's origin
and has no room for the hinges.
"""

import json
import struct
from collections import deque
from collections.abc import Mapping, Set
from dataclasses import dataclass
from typing import Any

import numpy as np
from build123d import Plane
from numpy.typing import NDArray

from everydaycad.api import BuildError
from everydaycad.assembling import Assembly, Seats, turning_axis
from everydaycad.format import Problem, bodies, in_words
from everydaycad.format_types import EcadDocument, EcadFile, Joint, Part, Relationship
from everydaycad.freeing import free_in
from everydaycad.looks import linear_color
from everydaycad.materials import Dress, Look, dressed
from everydaycad.meshes import PartMesh
from everydaycad.meshing import Fineness, cut_into_triangles, read_mesh
from everydaycad.naming import NamedSolid
from everydaycad.placing import ORIGIN, Placing, moving
from everydaycad.texturing import texture
from everydaycad.thread_pattern import lay_threads, pictures
from everydaycad.threads import Mark
from everydaycad.unrolling import Unroller

type Array = NDArray[np.float64]
type Json = dict[str, Any]

# Numbers that glTF gives a meaning to.
FLOATS, WHOLE_NUMBERS = 5126, 5125
CORNERS, TRIANGLES = 34962, 34963
# How glTF says how large a texture is. Blender, Godot and three.js know it.
FITTING = "KHR_texture_transform"


def to_glb(
    file: EcadFile,
    solids: Mapping[str, NamedSolid | PartMesh],
    seats: Seats,
    assemblies: Mapping[str, Assembly],
    fineness: Fineness | float,
    threads: Mapping[str, tuple[Mark, ...]] | None = None,
) -> tuple[bytes, int]:
    """The whole file, with the solid of each part by the part's id, and how many
    triangles are in it.

    A part without a solid is left out. Every size has to be one that works out, and
    every joint has to hold. `assemblies` are by the document's id, and can have joints
    that the file leaves out. `threads` are those that are marked on each part.
    """
    writer = _Writer(solids, seats, assemblies, fineness, threads or {})
    return writer.write(file), writer.triangles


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
        solids: Mapping[str, NamedSolid | PartMesh],
        seats: Seats,
        assemblies: Mapping[str, Assembly],
        fineness: Fineness | float,
        threads: Mapping[str, tuple[Mark, ...]],
    ) -> None:
        self.triangles = 0
        self._fineness: Fineness | float = fineness
        self._solids = solids
        self._threads = threads
        self._seats = seats
        self._assemblies = assemblies
        self._data = bytearray()
        self._views: list[Json] = []
        self._accessors: list[Json] = []
        self._nodes: list[Json] = []
        self._meshes: list[Json] = []
        self._materials: list[Json] = []
        self._images: list[Json] = []
        self._textures: dict[str, int] = {}
        self._is_fitted = False
        """Whether any material has a texture with a size."""
        self._shared: dict[tuple[str, bool], int] = {}
        self._dressed: dict[str, Dress] = {}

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
            **self._pictures(),
            "buffers": [{"byteLength": len(self._data)}],
        }
        used = {name for it in self._materials for name in it.get("extensions", {})}
        if self._textures:
            used.add(FITTING)
        if used:
            # Not as required ones, so that others show the part without them.
            gltf["extensionsUsed"] = sorted(used)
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
        placings = {
            id: moving(pivots.get(id, ORIGIN)).then(placing)
            for id, placing in assembly.placings.items()
        }
        loops = self._loops(home, hangs, pivots, assembly)
        nodes: dict[str, int] = {}
        for part in home.parts:
            if part.id not in self._solids:
                continue
            dress = self._dressed[part.id]
            pivot = np.array(pivots.get(part.id, ORIGIN))
            hang = hangs.get(part.id)
            placing = placings[part.id]
            if hang:
                placing = placing.then(placings[hang.holder].undone)
            extras: Json = {"part": part.id}
            if dress.name:
                extras["material"] = dress.name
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
                "mesh": self._mesh(part, dress, pivot),
                "translation": _meters(np.array(_steady(placing))).tolist(),
                "extras": extras,
            }
            if placing.turned:
                w, *axis = placing.turn
                node["rotation"] = [*_y_up(np.array(axis)).tolist(), w]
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
        return [node for id, node in nodes.items() if id not in hangs]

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
        axis = turning_axis(joint, seat)
        assert axis is not None  # as it is a hinge
        if joint.parts[0] == part:  # Then the angle grows as it turns the other way.
            axis = 0 - axis
        swing: Json = {"axis": _y_up(axis).tolist()}
        if limits := assembly.stops_at(joint.id, "angle"):
            # A node turns on from where the part is now.
            least, most = limits
            now = round(assembly.value(joint.id, "angle") or 0, 9)
            turns = (now, now + 360, now - 360)
            now = next((it for it in turns if least <= it <= most), now)
            swing["min"], swing["max"] = least - now, most - now
        return swing

    def _mesh(self, part: Part, dress: Dress, pivot: Array) -> int:
        """One mesh for the part, and which of its triangles belong to which face. What
        has a thread is a second piece, as that needs a material of its own."""
        solid = self._solids[part.id]
        if isinstance(solid, PartMesh):
            points, normals, laid_out, triangles = solid.mesh.laid_out
            turns = np.zeros((len(points), 2))
            faces: list[Json] = [
                {"names": [solid.name], "start": 0, "count": len(triangles)}
            ]
        else:
            points, normals, laid_out, turns, triangles, faces = self._faces(
                solid, self._threads.get(part.id, ())
            )
        self.triangles += len(triangles)

        index = len(self._meshes)
        on = turns[triangles[:, 0], 0] > 0
        pieces: list[Json] = []
        for is_thread, own in ((False, triangles[~on]), (True, triangles[on])):
            if not len(own):
                continue
            used = np.arange(len(points))
            if len(own) < len(triangles):
                used, own = np.unique(own, return_inverse=True)
            piece = self._piece(
                *(points[used] - pivot, normals[used], laid_out[used]),
                own.reshape(-1, 3),
            )
            if is_thread:
                uvs = turns[used].astype(np.float32)
                spot = self._add(uvs, "VEC2", FLOATS, CORNERS)
                piece["attributes"]["TEXCOORD_1"] = spot
            piece["material"] = self._material(dress, is_thread)
            pieces.append(piece)
        self._meshes.append(
            {"name": part.name, "primitives": pieces, "extras": {"faces": faces}}
        )
        return index

    def _piece(
        self, points: Array, normals: Array, laid_out: Array, triangles: Array
    ) -> Json:
        places = _meters(points).astype(np.float32)
        spot = self._add(places, "VEC3", FLOATS, CORNERS)
        self._accessors[spot] |= {
            "min": places.min(axis=0).tolist(),
            "max": places.max(axis=0).tolist(),
        }
        facing = _y_up(normals).astype(np.float32)
        # Blender counts v from the bottom, as 1 - v. This way both are 0 there at the
        # origin of the part, so that scaling a texture leaves it where it starts.
        uvs = (laid_out / 1000 + (0, 1)).astype(np.float32)
        order = triangles.astype(np.uint32).ravel()
        return {
            "attributes": {
                "POSITION": spot,
                "NORMAL": self._add(facing, "VEC3", FLOATS, CORNERS),
                "TEXCOORD_0": self._add(uvs, "VEC2", FLOATS, CORNERS),
            },
            "indices": self._add(order, "SCALAR", WHOLE_NUMBERS, TRIANGLES),
        }

    def _faces(
        self, solid: NamedSolid, marks: tuple[Mark, ...]
    ) -> tuple[Array, Array, Array, Array, NDArray[np.int64], list[Json]]:
        """Points, the way each faces, where each is on a texture and on the pattern of
        a thread, the triangles, and which are of which face. All triangles with a
        thread come last."""
        unroller = Unroller(solid.shape)
        cut_into_triangles(solid.shape, self._fineness)
        points: list[Array] = []
        normals: list[Array] = []
        laid_out: list[Array] = []
        turns: list[Array] = []
        runs: list[tuple[Json, NDArray[np.int64]]] = []
        threaded: list[tuple[Json, NDArray[np.int64]]] = []
        corner = 0
        for face in solid.shape.faces():
            mesh = read_mesh(face)
            if mesh is None:
                raise RuntimeError("Open CASCADE couldn't turn a face into triangles")
            names = {"names": solid.names[face]}
            values = np.hstack(
                (mesh.points, mesh.normals, unroller.lay_out(face, mesh))
            )
            own, places = mesh.triangles, np.zeros((len(values), 2))
            if pattern := lay_threads(face, mesh, values, marks):
                values, places = pattern.values, pattern.places
                own = pattern.triangles[~pattern.threaded]
                values[:, 3:6] /= np.linalg.norm(values[:, 3:6], axis=1)[:, None]
                for mark, there in pattern.marks:
                    thread: Json = {"pitch": mark.pitch, "left_handed": mark.is_left}
                    if mark.size:
                        thread["size"] = mark.size
                    on = pattern.triangles[there[pattern.triangles[:, 0]]]
                    threaded.append(({**names, "thread": thread}, on + corner))
            if len(own) or not pattern:
                runs.append((names, own + corner))
            points.append(values[:, :3])
            normals.append(values[:, 3:6])
            laid_out.append(values[:, 6:])
            turns.append(places)
            corner += len(values)
        faces: list[Json] = []
        start = 0
        for about, own in (*runs, *threaded):
            faces.append({**about, "start": start, "count": len(own)})
            start += len(own)
        return (
            np.concatenate(points),
            np.concatenate(normals),
            np.concatenate(laid_out),
            np.concatenate(turns),
            np.concatenate([own for _, own in (*runs, *threaded)]),
            faces,
        )

    def _material(self, dress: Dress, is_thread: bool = False) -> int:
        """Parts of the same material share one, and so do their threads. Only one that
        somebody chose is said in `extras`, so the plain one isn't."""
        look, key = dress.look, (dress.material, is_thread)
        if key not in self._shared:
            self._shared[key] = len(self._materials)
            material: Json = {
                "name": f"{dress.name or dress.material}{' thread' * is_thread}",
                "pbrMetallicRoughness": {
                    "baseColorFactor": [
                        *linear_color(look.color).round(4).tolist(),
                        look.opacity,
                    ],
                    "metallicFactor": look.metalness,
                    "roughnessFactor": look.roughness,
                },
            }
            if look.texture:
                pattern = texture(look.texture)
                self._is_fitted = True
                material["pbrMetallicRoughness"]["baseColorTexture"] = {
                    "index": self._texture(look.texture, pattern.png),
                    # The UV map is in meters, and this is how often it fits in one.
                    # In v, the part's origin is at 1.
                    "extensions": {
                        FITTING: {
                            "scale": [1000 / pattern.size] * 2,
                            "offset": [0, -1000 / pattern.size],
                        }
                    },
                }
            if is_thread:
                normal, shade = pictures()
                # Both go by the second UV map, where 1 is a turn of the thread.
                material["normalTexture"] = {
                    "index": self._texture("thread normal", normal),
                    "texCoord": 1,
                }
                material["occlusionTexture"] = {
                    "index": self._texture("thread shade", shade),
                    "texCoord": 1,
                }
            if look.opacity < 1:
                material["alphaMode"] = "BLEND"
            if layers := _layers(look):
                material["extensions"] = layers
            if is_thread and (coat := layers.get("KHR_materials_clearcoat")):
                # Or a glossy coat would lie on the thread as on a smooth rod.
                coat["clearcoatNormalTexture"] = material["normalTexture"]
            if dress.name:
                material["extras"] = {"material": dress.name}
            self._materials.append(material)
        return self._shared[key]

    def _texture(self, name: str, png: bytes) -> int:
        """Materials with the same texture share it."""
        if name not in self._textures:
            self._textures[name] = len(self._images)
            self._images.append(
                {
                    "name": name,
                    "mimeType": "image/png",
                    "bufferView": self._store(png),
                }
            )
        return self._textures[name]

    def _pictures(self) -> Json:
        if not self._images:
            return {}
        numbers = range(len(self._images))
        return {
            "images": self._images,
            # It repeats and is smoothed, also from far away.
            "samplers": [
                {"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}
            ],
            "textures": [{"source": i, "sampler": 0} for i in numbers],
        }

    def _store(self, data: bytes, **about: int) -> int:
        """Everything starts at a multiple of 4, as numbers have to."""
        view = {"buffer": 0, "byteOffset": len(self._data), "byteLength": len(data)}
        self._views.append(view | about)
        self._data += data + bytes(-len(data) % 4)
        return len(self._views) - 1

    def _add(
        self,
        items: NDArray[np.float32] | NDArray[np.uint32],
        kind: str,
        number: int,
        use: int,
    ) -> int:
        """Store a list of numbers. Each takes 4 bytes, so all of them stay aligned."""
        view = self._store(items.tobytes(), target=use)
        self._accessors.append(
            {
                "bufferView": view,
                "componentType": number,
                "count": len(items),
                "type": kind,
            }
        )
        return len(self._accessors) - 1


def _turns(joint: Joint) -> bool:
    return not isinstance(joint, Relationship) and free_in(joint)[1] is not None


def _steady(placing: Placing) -> tuple[float, float, float]:
    """How far it is moved, without the last digits, which are only rounding."""
    x, y, z = (round(each, 10) + 0.0 for each in placing.moved)
    return x, y, z


def _hangs(
    home: EcadDocument, solids: Mapping[str, NamedSolid | PartMesh]
) -> dict[str, _Hang]:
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


def _y_up(vectors: Array) -> Array:
    """From Z up to Y up. This only turns things, so angles keep their direction."""
    return vectors[..., [0, 2, 1]] * (1, 1, -1) + 0.0


def _meters(points: Array) -> Array:
    return _y_up(points) / 1000


def _layers(look: Look) -> Json:
    """What is on top of the surface, which plain glTF has no words for."""
    layers: Json = {}
    if look.coat.amount > 0:
        layers["KHR_materials_clearcoat"] = {
            "clearcoatFactor": look.coat.amount,
            "clearcoatRoughnessFactor": look.coat.roughness,
        }
    if look.sheen.amount > 0:
        # It has no amount of its own, so a weaker one has a darker color.
        color = linear_color(look.sheen.color) * look.sheen.amount
        layers["KHR_materials_sheen"] = {
            "sheenColorFactor": color.round(4).tolist(),
            "sheenRoughnessFactor": look.sheen.roughness,
        }
    return layers
