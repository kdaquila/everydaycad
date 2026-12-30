"""Faces are laid out flat at real size, so that a texture fits on them."""

import math
from collections.abc import Callable, Iterator

import numpy as np
import pytest
from build123d import (
    Axis,
    Box,
    Cone,
    Cylinder,
    Face,
    GeomType,
    Location,
    Plane,
    Pos,
    Rot,
    Shape,
    Solid,
    Sphere,
    Spline,
    Torus,
    Wire,
    extrude,
    fillet,
    make_face,
)

from everydaycad.meshing import FaceMesh, cut_into_triangles, read_mesh
from everydaycad.unrolling import Unroller

type Unrolled = tuple[Face, FaceMesh, np.ndarray]


def unrolled(shape: Shape) -> Iterator[Unrolled]:
    unroller = Unroller(shape)
    cut_into_triangles(shape, "fine")
    for face in shape.faces():
        mesh = read_mesh(face)
        assert mesh
        yield face, mesh, unroller.lay_out(face, mesh)


def stretches(mesh: FaceMesh, flat: np.ndarray) -> np.ndarray:
    """How much longer or shorter things get, at least and at most, by triangle. Both
    are 1 at real size. The second is below 0 where it is mirrored."""
    a, b, c = (mesh.points[mesh.triangles[:, i]] for i in range(3))
    right = (b - a) / np.linalg.norm(b - a, axis=1, keepdims=True)
    out = np.cross(b - a, c - a)
    wide = np.linalg.norm(out, axis=1)
    up = np.cross(out / wide[:, None], right)
    there = np.stack((b - a, c - a), axis=1)
    real = np.stack(
        (np.einsum("nij,nj->ni", there, right), np.einsum("nij,nj->ni", there, up)), 2
    )
    p, q, r = (flat[mesh.triangles[:, i]] * (1, -1) for i in range(3))
    laid = np.stack((q - p, r - p), axis=1)
    keep = wide > 1e-3 * wide.max()  # A sliver says nothing.
    change = np.linalg.solve(real[keep], laid[keep])
    sizes = np.linalg.svd(change, compute_uv=False)
    return sizes * np.stack((np.ones(len(sizes)), np.sign(np.linalg.det(change))), 1)


def curved_wall() -> Shape:
    line = Spline((0, 0), (20, 9), (45, -4), (60, 0))
    rest = Wire.make_polygon([(60, 0), (60, 30), (0, 30), (0, 0)], close=False)
    outline = Wire([*line.edges(), *rest.edges()])
    return extrude(make_face(outline), 25)


EXACT: dict[str, Callable[[], Shape]] = {
    "box": lambda: Box(40, 30, 20),
    "tall box": lambda: Box(10, 12, 90),
    "turned box": lambda: Rot(20, 35, 50) * Box(40, 30, 20),
    "rod": lambda: Cylinder(7, 60),
    "disc": lambda: Rot(90, 0, 0) * Cylinder(50, 4),
    "holes": lambda: (
        Box(60, 40, 20) - Cylinder(8, 30) - Rot(90, 0, 0) * Cylinder(3, 90)
    ),
    "cone": lambda: Cone(20, 5, 30),
    "point": lambda: Rot(180, 0, 0) * Cone(20, 0, 30),
    "countersink": lambda: Box(60, 40, 20) - Pos(0, 0, 8) * Cone(2, 12, 10),
    "fillet": lambda: fillet(Box(40, 30, 20).edges().filter_by(Axis.X), 4),
    "curved wall": curved_wall,
    "mirrored": lambda: (Pos(9, 0, 0) * Cylinder(5, 40)).mirror(Plane.YZ),
}


@pytest.mark.parametrize("name", EXACT)
def test_a_face_that_can_be_laid_flat_has_its_real_size(name: str):
    for face, mesh, flat in unrolled(EXACT[name]()):
        found = stretches(mesh, flat)
        # The triangles cut corners, so they are a bit smaller than the round face.
        assert found == pytest.approx(1, abs=0.01), face.geom_type


@pytest.mark.parametrize("shape", [Sphere(20), Torus(30, 8)], ids=["ball", "ring"])
def test_what_cannot_be_laid_flat_is_right_across_its_middle(shape: Shape):
    for _, mesh, flat in unrolled(shape):
        found = stretches(mesh, flat)
        assert (found[:, 1] > 0).all()  # and nothing is mirrored
        assert np.median(found[:, 1]) == pytest.approx(1, abs=0.05)


@pytest.mark.parametrize("turn", [(0, 0, 0), (90, 0, 0), (0, 90, 0), (25, 40, 10)])
def test_a_round_face_closes_after_exactly_its_circumference(
    turn: tuple[float, float, float],
):
    [(_, mesh, flat)] = [
        each
        for each in unrolled(Rot(*turn) * Cylinder(7, 60))
        if each[0].geom_type == GeomType.CYLINDER
    ]
    # The points along the line where it closes are there twice.
    _, back, counts = np.unique(
        mesh.points.round(6), axis=0, return_inverse=True, return_counts=True
    )
    pairs = [np.flatnonzero(back.ravel() == i) for i in np.flatnonzero(counts == 2)]
    assert len(pairs) >= 2
    for a, b in pairs:
        assert sorted(abs(flat[a] - flat[b])) == pytest.approx([0, math.tau * 7])


def test_the_pieces_of_a_cylinder_go_on_into_each_other():
    """A slot cuts a rod's side in two. Apart from whole turns, both have the same u and
    v where they are the same place, so a thread runs on."""
    rod = Cylinder(7, 60)
    whole = next(it for it in unrolled(rod) if it[0].geom_type == GeomType.CYLINDER)
    slotted = rod - Pos(0, 0, 20) * Box(3, 30, 40)
    pieces = [it for it in unrolled(slotted) if it[0].geom_type == GeomType.CYLINDER]
    starts: list[complex] = []
    for _, mesh, flat in [whole, *pieces]:
        angle = np.arctan2(mesh.points[:, 1], mesh.points[:, 0]) * 7
        across = flat - np.stack((mesh.points[:, 2], angle), axis=1)
        assert across[:, 0] == pytest.approx(0, abs=1e-6)
        # The same start for each piece.
        start = np.exp(1j * across[:, 1] / 7)
        assert start == pytest.approx(start[0])
        starts.append(start[0])
    assert starts == pytest.approx([starts[0]] * len(starts))


def test_it_goes_along_the_longest_side_from_the_origin():
    """So a texture stays where it is when the part gets longer."""

    def at(length: float) -> dict[tuple[float, ...], tuple[float, ...]]:
        plate = Solid.make_box(length, 30, 20)
        return {
            (*mesh.points[i].round(6), *mesh.normals[i].round(6)): tuple(flat[i])
            for _, mesh, flat in unrolled(plate)
            for i in range(len(flat))
        }

    short, long = at(40), at(90)
    shared = short.keys() & long.keys()
    assert len(shared) >= 12
    for key in shared:
        assert short[key] == pytest.approx(long[key])
    # The top, seen from above: x goes right, and y up.
    assert short[40, 30, 20, 0, 0, 1] == pytest.approx((40, -30))
    # A tall part has it along z.
    post = Solid.make_box(20, 30, 90)
    [side] = [it for it in unrolled(post) if it[1].normals[0] @ (0, 1, 0) < -0.9]
    assert np.ptp(side[2][:, 0]) == pytest.approx(90)


def test_a_cube_goes_along_x():
    """Rounding doesn't pick its longest side."""
    cube = Solid.make_box(20, 20.000001, 20, Plane(Location((1, 2, 3))))
    [top] = [it for it in unrolled(cube) if it[1].normals[0] @ (0, 0, 1) > 0.9]
    assert top[2][:, 0] == pytest.approx(top[1].points[:, 0])


@pytest.mark.parametrize("turn", [0, 30, 60, 120, 200])
def test_it_goes_along_the_longest_side_also_if_that_is_at_an_angle(turn: float):
    bar = Rot(0, 0, turn) * Pos(60, 0, 0) * Box(120, 20, 5)
    for face, _, flat in unrolled(bar):
        wide, high = np.ptp(flat, axis=0)
        if face.area > 20 * 5 + 1:  # not the ends
            assert wide == pytest.approx(120, abs=1e-3)
            assert high < 20 + 1e-3


def test_all_sides_of_a_post_are_the_same_way_up():
    for face, mesh, flat in unrolled(Box(10, 12, 90)):
        if abs(face.normal_at().Z) < 0.5:
            assert flat[:, 0] == pytest.approx(mesh.points[:, 2])
