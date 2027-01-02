"""The triangles that the 3D view and snapshots show."""

import numpy as np
import pytest
from build123d import Axis, Ellipse, extrude, fillet

import everydaycad as ecad
from everydaycad.api import Part
from everydaycad.drawing import FLATNESS, _cut_into_triangles, draw
from everydaycad.meshing import read_mesh


def drawn(model: ecad.Model, part: Part) -> dict[str, np.ndarray]:
    """The corners of the triangles of each face, by its name."""
    made = draw(part.id, model.rebuild().parts[part.id])
    count = made.part.points
    points = np.frombuffer(made.numbers, np.float32, count * 3).reshape(-1, 3)
    sizes = [face.triangles for face in made.part.faces]
    triangles = np.frombuffer(made.numbers, np.uint32, sum(sizes) * 3, count * 24)
    pieces = np.split(points[triangles.reshape(-1, 3)], np.cumsum(sizes)[:-1])
    names = [face.name for face in made.part.faces]
    return dict(zip(names, pieces, strict=True))


@pytest.mark.parametrize("fillet", [1, 3])
def test_a_rounded_rim_has_no_teeth(fillet: float):
    model = ecad.new("Test")
    part = model.add_part("Disc")
    sketch = part.add_sketch("Outline")
    sketch.circle(100, at=(0, 0))
    disc = part.extrude(sketch, 10, name="Disc")
    part.fillet([f"{disc.side('o1')} & {disc.top}"], fillet, name="Rim")

    def gap(at: np.ndarray) -> np.ndarray:
        """How far places are from the exact fillet."""
        x, y, z = np.moveaxis(at, -1, 0)
        out = np.hypot(x, y) - (50 - fillet)
        return np.abs(np.hypot(out, z - (10 - fillet)) - fillet)

    [rim] = [it for name, it in drawn(model, part).items() if name.startswith("rim")]
    sides = (rim + np.roll(rim, 1, axis=1)) / 2
    # A third of a pixel, when the disc is 720 pixels wide.
    assert max(gap(sides).max(), gap(rim.mean(axis=1)).max()) < 100 / 720 / 3


def test_no_face_is_left_empty():
    """The quick way for flat faces makes nothing of the curved side here."""
    model = ecad.new("Test")
    part = model.add_part("Arch")
    sketch = part.add_sketch("Outline")
    start = ecad.PathPoint(0, 0, ahead=(0, 20))
    sketch.path([start, ecad.PathPoint(30, 0, behind=(0, 20), type="free")])
    sketch.path([(0, 0), (30, 0)])
    sketch.path([(15, -10), (15, 30)])
    part.extrude(sketch, 5, areas=[sketch.area_at((20, 5))])
    faces = drawn(model, part)
    assert len(faces) == 5
    assert all(len(triangles) for triangles in faces.values())


def test_a_free_curved_face_is_not_cut_up_too_finely():
    """It was 25,316, when the inside of a face was as fine as its edges."""
    block = extrude(Ellipse(50, 20), 10)
    block = fillet(block.edges().sort_by(Axis.Z)[-1], 2)
    _cut_into_triangles(block, block.bounding_box().diagonal * FLATNESS)
    meshes = [read_mesh(face) for face in block.faces()]
    assert sum(len(mesh.triangles) for mesh in meshes if mesh) < 6000
