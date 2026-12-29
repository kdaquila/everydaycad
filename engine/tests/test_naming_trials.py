"""Do names last through the steps that couldn't be built when this was written?

These are trials, not the tools. Fillet and chamfer are real by now, with names of
their own, and `test_blend_names.py` tests those. Each trial calls Open CASCADE
directly, names the faces from what it reports, and checks every name against a place
where that face has to be. The results are under "Lasting names" in
`docs/engine-findings.md`. Whoever builds one of these tools can start from its
function here.

A name says in brackets what else a face was made from, if it takes more than one thing
to tell: `hollow/inside(plate/l1)`, or `pipe/l1(l12)` along the path's line l12.
"""

from collections.abc import Iterable, Mapping, Sequence
from itertools import pairwise
from math import cos, hypot, radians, sin

import pytest
from build123d import Compound, Edge, Face, Solid, Vector, Vertex, Wire
from nanocct import TopoDS
from nanocct.BRep import BRep_Tool
from nanocct.BRepBuilderAPI import (
    BRepBuilderAPI_MakeEdge,
    BRepBuilderAPI_Transform,
    BRepBuilderAPI_TransitionMode,
)
from nanocct.BRepFilletAPI import BRepFilletAPI_MakeChamfer, BRepFilletAPI_MakeFillet
from nanocct.BRepOffsetAPI import (
    BRepOffsetAPI_MakePipeShell,
    BRepOffsetAPI_MakeThickSolid,
    BRepOffsetAPI_ThruSections,
)
from nanocct.BRepPrimAPI import BRepPrimAPI_MakeRevol
from nanocct.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec
from nanocct.NCollection import NCollection_List

import everydaycad as ecad
from everydaycad import format_types as ft
from everydaycad.api import Part, Sketch
from everydaycad.naming import NamedSolid, combine, extrude, pass_on
from everydaycad.shapes import NameLost, find, find_shapes

type Place = tuple[float, float, float]
type Names = dict[Face, list[str]]


class Outline:
    """Straight lines through these corners. l1 goes from p1 to p2, and so on."""

    def __init__(self, *corners: Place, first: int = 1) -> None:
        ids = range(first, first + len(corners))
        self.points = {f"p{i}": Vertex(*at) for i, at in zip(ids, corners, strict=True)}
        ends = [*self.points.values()]
        self.lines = {
            f"l{i}": Edge(BRepBuilderAPI_MakeEdge(a.wrapped, b.wrapped).Edge())
            for i, a, b in zip(ids, ends, [*ends[1:], ends[0]], strict=True)
        }
        self.wire = Wire(list(self.lines.values()))


def box(step: str, x: float, y: float, z: float, at: Place = (0, 0, 0)) -> NamedSolid:
    a, b, c = at
    base = Outline((a, b, c), (a + x, b, c), (a + x, b + y, c), (a, b + y, c))
    way = Vector(0, 0, z)
    return extrude(
        step, Face(base.wire), base.lines.items(), base.points, way, reverse=False
    )


def named(step: str, solid: Solid, made: Mapping[Face, str]) -> NamedSolid:
    names = {face: [f"{step}/{made[face]}"] for face in solid.faces()}
    return NamedSolid(solid, names, (step,), {})


def faces(shapes: Iterable[TopoDS.TopoDS_Shape]) -> list[Face]:
    return [
        Face(TopoDS.Face(shape))
        for shape in shapes
        if not shape.IsNull() and shape.ShapeType().name == "TopAbs_FACE"
    ]


def check(solid: NamedSolid, expected: Mapping[str, Place]) -> None:
    """Each name finds one face, that face is at the place, and there are no others.
    Two names can find the same one, as flush faces become one face."""
    assert solid.shape.is_valid
    assert all(solid.raw_names.values()), "a face has no name"
    found = find_shapes(solid).faces
    left = {face.name for face in found}
    for name, place in expected.items():
        index = find("face", name, found)
        left.discard(found[index].name)
        face = found[index].shape
        others = [f.name for f in found if f.shape.distance_to(Vertex(*place)) < 1e-6]
        assert face.distance_to(Vertex(*place)) < 1e-6, f"{name} isn't at {place}"
        assert len(others) == 1, f"{place} is on {others}"
    assert not left


# The steps


def revolve(step: str, outline: Outline, degrees: float) -> NamedSolid:
    """Around the z axis."""
    axis = gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1))
    work = BRepPrimAPI_MakeRevol(Face(outline.wire).wrapped, axis, radians(degrees))
    solid = Solid(TopoDS.Solid(work.Shape()))
    made: dict[Face, str] = {}
    if degrees < 360:
        [start], [end] = faces([work.FirstShape()]), faces([work.LastShape()])
        made |= {start: "start", end: "end"}
    for id, line in outline.lines.items():
        made |= dict.fromkeys(faces(work.Generated(line.wrapped)), id)
    # After a full turn, flat faces aren't reported. But the circles that the ends of a
    # line made are, and only its own face lies between those.
    for id, line in outline.lines.items():
        circles = {
            Edge(TopoDS.Edge(edge))
            for end in line.vertices()
            for edge in work.Generated(end.wrapped)
            if not BRep_Tool.Degenerated_s(TopoDS.Edge(edge))
        }
        if id not in made.values() and circles:
            own = [f for f in solid.faces() if f not in made if circles <= {*f.edges()}]
            [face] = own
            made[face] = id
    return named(step, solid, made)


def sweep(step: str, outline: Outline, path: Outline, *, rounded: bool) -> NamedSolid:
    """Along all but the last line of a path, with sharp or rounded turns."""
    along = dict([*path.lines.items()][:-1])
    work = BRepOffsetAPI_MakePipeShell(Wire(list(along.values())).wrapped)
    turn = BRepBuilderAPI_TransitionMode
    work.SetTransitionMode(
        turn.BRepBuilderAPI_RoundCorner if rounded else turn.BRepBuilderAPI_RightCorner
    )
    work.Add(outline.wire.wrapped)
    work.Build()
    assert work.MakeSolid()
    solid = Solid(TopoDS.Solid(work.Shape()))
    [start], [end] = faces([work.FirstShape()]), faces([work.LastShape()])
    made = {start: "start", end: "end"}
    by_path = {
        face: id
        for id, line in (path.points | along).items()
        for face in faces(work.Generated(line.wrapped))
    }
    for id, line in outline.lines.items():
        for face in faces(work.Generated(line.wrapped)):
            made[face] = f"{id}({by_path[face]})"
    return named(step, solid, made)


def loft(step: str, sections: Mapping[str, Outline], *, ruled: bool) -> NamedSolid:
    """A side is named after its line in the section where it starts."""
    work = BRepOffsetAPI_ThruSections(True, ruled)
    for section in sections.values():
        work.AddWire(section.wire.wrapped)
    work.Build()
    solid = Solid(TopoDS.Solid(work.Shape()))
    [start], [end] = faces([work.FirstShape()]), faces([work.LastShape()])
    made = {start: "start", end: "end"}
    # Each line reports every side in its row. Sections meet at their own lines, so
    # a side belongs to the first section that has an edge on it.
    for name, section in reversed([*sections.items()]):
        for id, line in section.lines.items():
            for face in faces(work.Generated(line.wrapped)):
                if face.distance_to(line) < 1e-6 and face not in (start, end):
                    made[face] = f"{id}({name})"
    return named(step, solid, made)


def shell(step: str, solid: NamedSolid, open: Sequence[str], wall: float) -> NamedSolid:
    """What is left of an opened face is the rim, and it keeps its name."""
    closing = NCollection_List[TopoDS.TopoDS_Shape]()
    for face, names in solid.raw_names.items():
        if set(names) & set(open):
            closing.Append(face.wrapped)
    work = BRepOffsetAPI_MakeThickSolid()
    work.MakeThickSolidByJoin(solid.raw.wrapped, closing, -wall, 1e-3)
    work.Build()
    result = Solid(TopoDS.Solid(work.Shape()))
    names = pass_on(solid.raw_names.items(), result.faces(), work.Modified)
    for face, old in solid.raw_names.items():
        for inside in faces(work.Generated(face.wrapped)):
            names[inside] = [f"{step}/inside({name})" for name in old]
    return NamedSolid(result, names, (*solid.steps, step), {})


def blend(
    step: str, solid: NamedSolid, edges: Iterable[Edge], size: float, *, round: bool
) -> NamedSolid:
    """A fillet or a chamfer. What the new faces touch tells them apart."""
    make = BRepFilletAPI_MakeFillet if round else BRepFilletAPI_MakeChamfer
    work = make(solid.raw.wrapped)
    for edge in edges:
        work.Add(size, edge.wrapped)
    work.Build()
    [result] = Compound(TopoDS.Compound(work.Shape())).solids()
    names = pass_on(solid.raw_names.items(), result.faces(), work.Modified)
    for edge in solid.raw.edges():
        for face in faces(work.Generated(edge.wrapped)):
            names[face] = [f"{step}/side"]
    for vertex in solid.raw.vertices():
        for face in faces(work.Generated(vertex.wrapped)):
            names[face] = [f"{step}/corner"]
    return NamedSolid(result, names, (*solid.steps, step), {})


def copy(step: str, which: str, solid: NamedSolid, move: gp_Trsf) -> NamedSolid:
    """One copy of a pattern, or the other half of a mirror."""
    work = BRepBuilderAPI_Transform(solid.raw.wrapped, move, True)
    result = Solid(TopoDS.Solid(work.Shape()))
    names = {
        Face(TopoDS.Face(work.ModifiedShape(face.wrapped))): [
            f"{step}/{which}({name})" for name in old
        ]
        for face, old in solid.raw_names.items()
    }
    assert set(names) == set(result.faces())
    return NamedSolid(result, names, (step,), {})


def shifted(x: float) -> gp_Trsf:
    move = gp_Trsf()
    move.SetTranslation(gp_Vec(x, 0, 0))
    return move


def mirrored(x: float) -> gp_Trsf:
    move = gp_Trsf()
    move.SetMirror(gp_Ax2(gp_Pnt(x, 0, 0), gp_Dir(1, 0, 0)))
    return move


def edges_between(solid: NamedSolid, *pairs: tuple[str, str]) -> list[Edge]:
    names = solid.raw_names
    return [
        edge
        for a, b in pairs
        for one in solid.raw.faces()
        if a in names[one]
        for other in solid.raw.faces()
        if b in names[other]
        for edge in set(one.edges()) & set(other.edges())
    ]


def around(radius: float, z: float, degrees: float) -> Place:
    turn = radians(degrees)
    return radius * cos(turn), radius * sin(turn), z


# The trials


@pytest.mark.dormant  # The tool is real by now, with tests of its own.
@pytest.mark.parametrize("width", [5, 20, 45])
@pytest.mark.parametrize("degrees", [10, 90, 200, 359, 360])
@pytest.mark.parametrize("inner", [0, 10])
def test_revolve(inner: float, width: float, degrees: float):
    a, b = inner, inner + width
    ring = revolve("ring", Outline((a, 0, 0), (b, 0, 0), (b, 0, 5), (a, 0, 9)), degrees)
    m, half = (a + b) / 2, degrees / 2
    expected = {
        "ring/l1": around(m, 0, half),
        "ring/l2": around(b, 2, half),
        "ring/l3": around(m, 7, half),
    }
    if inner:  # A line on the axis makes no face.
        expected["ring/l4"] = around(a, 4, half)
    if degrees < 360:
        expected |= {"ring/start": (m, 0, 2), "ring/end": around(m, 2, degrees)}
    check(ring, expected)


@pytest.mark.dormant  # The tool is real by now, with tests of its own.
@pytest.mark.parametrize("length", [20, 50, 90])
@pytest.mark.parametrize("turns", [0, 1, 2, 3])
@pytest.mark.parametrize("rounded", [False, True])
def test_sweep(rounded: bool, turns: int, length: float):
    square = Outline((0, -2, -2), (0, 2, -2), (0, 2, 2), (0, -2, 2))
    n = length
    corners = [(0, 0, 0), (n, 0, 0), (n, 40, 0), (n + 30, 40, 0), (n + 30, 70, 0)]
    path = Outline(*corners[: turns + 2], first=11)
    pipe = sweep("pipe", square, path, rounded=rounded)
    end = {0: (n, 0, 0), 1: (n, 40, 0), 2: (n + 30, 40, 0), 3: (n + 30, 70, 0)}
    expected: dict[str, Place] = {"pipe/start": (0, 0, 0), "pipe/end": end[turns]}
    middles = [(n / 2, 0), (n, 20), (n + 15, 40), (n + 30, 55)][: turns + 1]
    for index, (x, y) in enumerate(middles):
        # l2 is on the left of the way it goes, and l4 on the right.
        left = (0, 2) if index % 2 == 0 else (-2, 0)
        for id, (dx, dy, z) in {
            "l1": (0, 0, -2),
            "l2": (*left, 0),
            "l3": (0, 0, 2),
            "l4": (-left[0], -left[1], 0),
        }.items():
            expected[f"pipe/{id}(l{11 + index})"] = (x + dx, y + dy, z)
    if rounded:  # A turn is a face of its own, made by a point of the path.
        for index, (x, y, _) in enumerate(corners[1 : turns + 1]):
            out = 1 if index % 2 == 0 else -1  # which side is outside the turn
            far = 2 / hypot(1, 1)
            turn = f"p{12 + index}"
            expected |= {
                f"pipe/l1({turn})": (x + out * 0.5, y - out * 0.5, -2),
                f"pipe/l3({turn})": (x + out * 0.5, y - out * 0.5, 2),
                f"pipe/{'l4' if out > 0 else 'l2'}({turn})": (
                    x + out * far,
                    y - out * far,
                    0,
                ),
            }
    check(pipe, expected)


def square(z: float, half: float) -> Outline:
    h = half
    return Outline((-h, -h, z), (h, -h, z), (h, h, z), (-h, h, z))


@pytest.mark.dormant  # The tool is real by now, with tests of its own.
@pytest.mark.parametrize("sizes", [(20, 10), (10, 20), (20, 10, 15), (20, 5, 20, 5)])
def test_loft_with_flat_sides(sizes: tuple[float, ...]):
    sections = {f"s{i}": square(30 * i, half) for i, half in enumerate(sizes)}
    vase = loft("vase", sections, ruled=True)
    expected: dict[str, Place] = {
        "vase/start": (0, 0, 0),
        "vase/end": (0, 0, 30 * (len(sizes) - 1)),
    }
    for i, (a, b) in enumerate(pairwise(sizes)):
        m, z = (a + b) / 2, 30 * i + 15
        for id, x, y in (("l1", 0, -m), ("l2", m, 0), ("l3", 0, m), ("l4", -m, 0)):
            expected[f"vase/{id}(s{i})"] = (x, y, z)
    check(vase, expected)


@pytest.mark.dormant  # The tool is real by now, with tests of its own.
@pytest.mark.parametrize("waist", [5, 12, 30])
def test_smooth_loft(waist: float):
    sections = {f"s{i}": square(30 * i, h) for i, h in enumerate((20, waist, 20))}
    vase = loft("vase", sections, ruled=False)
    w = waist
    check(
        vase,
        {
            "vase/start": (0, 0, 0),
            "vase/end": (0, 0, 60),
            "vase/l1(s0)": (0, -w, 30),
            "vase/l2(s0)": (w, 0, 30),
            "vase/l3(s0)": (0, w, 30),
            "vase/l4(s0)": (-w, 0, 30),
        },
    )


@pytest.mark.dormant  # The tool is real by now, with tests of its own.
def test_a_loft_between_outlines_with_different_numbers_of_lines():
    sections = {
        "s0": square(0, 20),
        "s1": Outline((-10, -10, 30), (10, -10, 30), (0, 10, 30)),
    }
    solid = loft("vase", sections, ruled=True)
    assert all(solid.raw_names.values())
    # Open CASCADE cuts the square's lines up, so some make several sides. None of
    # those has a name that fits it alone, so a step that uses one is flagged.
    found = find_shapes(solid).faces
    split = [
        id
        for id in ("l1", "l2", "l3", "l4")
        if len([1 for face in found if face.fits(f"vase/{id}(s0)")]) > 1
    ]
    assert split
    for id in split:
        with pytest.raises(NameLost):
            find("face", f"vase/{id}(s0)", found)


@pytest.mark.dormant  # The tool is real by now, with tests of its own.
@pytest.mark.parametrize("size", [(60, 40, 20), (90, 40, 20), (30, 80, 50)])
@pytest.mark.parametrize("wall", [1, 4])
def test_shell(size: Place, wall: float):
    x, y, z = size
    plate = box("plate", x, y, z)
    outside = {
        "plate/l1": (x / 2, 0, z / 2),
        "plate/l2": (x, y / 2, z / 2),
        "plate/l3": (x / 2, y, z / 2),
        "plate/l4": (0, y / 2, z / 2),
        "plate/bottom": (x / 2, y / 2, 0),
    }
    inside = {
        "plate/l1": (x / 2, wall, z / 2),
        "plate/l2": (x - wall, y / 2, z / 2),
        "plate/l3": (x / 2, y - wall, z / 2),
        "plate/l4": (wall, y / 2, z / 2),
        "plate/bottom": (x / 2, y / 2, wall),
    }
    expected = outside | {f"hollow/inside({n})": at for n, at in inside.items()}
    rim = {"plate/top": (wall / 2, y / 2, z)}
    check(shell("hollow", plate, ["plate/top"], wall), expected | rim)

    # With another side open too, nothing is left of its inside, and the rest stays.
    for name in ("plate/l2", "hollow/inside(plate/l2)"):
        del expected[name]
    expected["plate/l2"] = (x, wall / 2, z / 2)
    both = shell("hollow", plate, ["plate/top", "plate/l2"], wall)
    # The two rims meet in one bent band of two faces.
    check(both, expected | rim)


@pytest.mark.dormant  # The tool is real by now, with tests of its own.
@pytest.mark.parametrize("round", [True, False])
@pytest.mark.parametrize("size", [1, 3])
@pytest.mark.parametrize("width", [30, 60, 90])
def test_fillet_and_chamfer(width: float, size: float, round: bool):
    plate = box("plate", width, 40, 8)
    pairs = [("plate/l1", "plate/top"), ("plate/l2", "plate/top")]
    pairs += [("plate/l1", "plate/l2"), ("plate/l3", "plate/l4")]
    edges = edges_between(plate, *pairs)
    assert len(edges) == 4
    blended = blend("soft", plate, edges, size, round=round)
    in_ = size * (1 - 2**-0.5) if round else size / 2
    w = width
    old = {
        "plate/top": (w / 2, 20, 8),
        "plate/bottom": (w / 2, 20, 0),
        "plate/l1": (w / 2, 0, 2),
        "plate/l2": (w, 20, 2),
        "plate/l3": (w / 2, 40, 2),
        "plate/l4": (0, 20, 2),
    }
    new = {
        "soft/side[near plate/l1, plate/top]": (w / 2, in_, 8 - in_),
        "soft/side[near plate/l2, plate/top]": (w - in_, 20, 8 - in_),
        "soft/side[near plate/l1, plate/l2]": (w - in_, in_, 2),
        "soft/side[near plate/l3, plate/l4]": (in_, 40 - in_, 4),
    }
    found = find_shapes(blended).faces
    [corner] = [face.shape for face in found if face.name == "soft/corner"]
    assert corner.distance_to(Vertex(w, 0, 8)) < 2 * size
    middle = corner.position_at(0.5, 0.5)
    check(blended, old | new | {"soft/corner": (middle.X, middle.Y, middle.Z)})


@pytest.mark.dormant  # The tool is real by now, with tests of its own.
@pytest.mark.parametrize("round", [True, False])
def test_a_blend_leaves_flush_faces_apart(round: bool):
    # Made on `shape`, where they are one face, the boss's names would spread to the
    # plate. Then they would still be there after the boss is cut away.
    joined = combine(
        "add", box("plate", 60, 40, 8), [box("boss", 60, 40, 10, (0, 0, 8))]
    )
    assert joined
    edges = edges_between(joined, ("plate/l1", "plate/l2"))
    blended = blend("soft", joined, edges, 3, round=round)
    assert len(blended.shape.faces()) == 7
    cut = combine("cut", blended, [box("off", 80, 60, 20, (-10, -10, 8))])
    assert cut
    names = {name for each in cut.names.values() for name in each}
    assert names == {
        *(f"plate/{side}" for side in ("l1", "l2", "l3", "l4", "bottom")),
        "off/bottom",
        "soft/side",
    }


@pytest.mark.parametrize("count", [1, 2, 4])
@pytest.mark.parametrize("gap", [10, 14])
def test_pattern(gap: float, count: int):
    plate = box("plate", 60, 40, 8)
    peg = box("peg", 5, 5, 6, (3, 10, 8))
    copies = [copy("row", str(i + 1), peg, shifted(gap * i)) for i in range(1, count)]
    solid = combine("add", plate, [peg, *copies])
    assert solid
    expected: dict[str, Place] = {
        "plate/top": (30, 38, 8),
        "plate/bottom": (30, 20, 0),
        "plate/l1": (30, 0, 4),
        "plate/l2": (60, 20, 4),
        "plate/l3": (30, 40, 4),
        "plate/l4": (0, 20, 4),
    }
    for i in range(count):
        x = 3 + gap * i
        for side, at in {
            "l1": (x + 2.5, 10, 11),
            "l2": (x + 5, 12.5, 11),
            "l3": (x + 2.5, 15, 11),
            "l4": (x, 12.5, 11),
            "top": (x + 2.5, 12.5, 14),
        }.items():
            name = f"row/{i + 1}(peg/{side})" if i else f"peg/{side}"
            expected[name] = at
    check(solid, expected)
    # A copy that isn't made any more is lost, and none of the others takes its place.
    with pytest.raises(NameLost):
        find("face", f"row/{count + 1}(peg/top)", find_shapes(solid).faces)


@pytest.mark.parametrize("width", [30, 60])
def test_mirror(width: float):
    w = width
    half = combine("cut", box("plate", w, 40, 8), [box("notch", 5, 50, 4, (9, -5, 5))])
    assert half
    # Onto its own side, so that the two halves become one part.
    whole = combine("add", half, [copy("flip", "copy", half, mirrored(0))])
    assert whole
    found = find_shapes(whole).faces
    middle = found[find("face", "plate/top[near notch/l4]", found)]
    assert tuple(middle.shape.center()) == pytest.approx((0, 20, 8))
    other = find("face", "flip/copy(plate/top)[near flip/copy(notch/l4)]", found)
    assert found[other] is middle
    check(
        whole,
        {
            "plate/top[near plate/l2]": (w - 1, 20, 8),
            "flip/copy(plate/top)[near flip/copy(plate/l2)]": (1 - w, 20, 8),
            "plate/top[near notch/l4]": (0, 20, 8),
            "plate/bottom": (0, 20, 0),
            "plate/l1": (0, 0, 2),
            "plate/l3": (0, 40, 2),
            "plate/l2": (w, 20, 4),
            "flip/copy(plate/l2)": (-w, 20, 4),
            **{
                name.format(side): (x * way, 20, z)
                for name, way in (("notch/{}", 1), ("flip/copy(notch/{})", -1))
                for side, x, z in (("l4", 9, 6), ("l2", 14, 6), ("bottom", 11, 5))
            },
        },
    )


def test_a_later_cut_on_faces_from_all_of_these():
    """Names that say what made them pass through later steps like any other."""
    hollow = shell("hollow", box("plate", 60, 40, 20), ["plate/top"], 3)
    row = combine("add", hollow, [copy("row", "2", hollow, shifted(100))])
    assert row
    cut = combine("cut", row, [box("slot", 300, 6, 9, (-50, 17, 15))])
    assert cut
    found = find_shapes(cut).faces
    for name in ("hollow/inside(plate/l2)", "row/2(hollow/inside(plate/l2))"):
        assert found[find("face", name, found)].name == name
    front = "row/2(plate/top)[near row/2(plate/l1)]"
    assert found[find("face", front, found)].shape.center().X > 100
    with pytest.raises(NameLost, match="is now 2 faces"):
        find("face", "row/2(plate/top)", found)


# Adding and removing sketch lines, which can be built today


def drawn(corners: Sequence[tuple[float, float]]) -> tuple[ecad.Model, Sketch, Part]:
    """A plate with straight sides."""
    model = ecad.new("Test")
    part = model.add_part("Plate")
    sketch = part.add_sketch("Outline")
    points = [sketch._point(*at) for at in corners]
    for a, b in zip(points, [*points[1:], points[0]], strict=True):
        sketch._line(a, b)
    part.extrude(sketch, 8, name="Plate")
    return model, sketch, part


SQUARE = ((0, 0), (60, 0), (60, 40), (0, 40))


def line(sketch: Sketch, id: str) -> ft.Line:
    [found] = [shape for shape in sketch.data.shapes if shape.id == id]
    assert isinstance(found, ft.Line)
    return found


def test_a_line_added_across_a_corner():
    model, sketch, part = drawn(SQUARE)
    before = {f"plate/{id}": part.face(f"plate/{id}").normal for id in SIDES}
    cut = sketch._point(60, 10)  # l1 now ends at 50, and a new line goes up to l2
    next(p for p in sketch.data.points if p.id == "p2").at = (50, 0)
    line(sketch, "l2").start = cut
    added = sketch._line("p2", cut)
    assert added == "l5"
    assert {name: part.face(name).normal for name in before} == before
    assert part.face("plate/l5").area == pytest.approx(8 * hypot(10, 10))
    assert part.edge("plate/p2") == part.edge("plate/l1 & plate/l5")
    with pytest.raises(NameLost):  # They don't meet any more.
        part.edge("plate/l1 & plate/l2")
    assert model.problems == []


def test_a_line_taken_out():
    model, sketch, part = drawn([*SQUARE[:2], (60, 30), (50, 40), (0, 40)])
    post = part.add_sketch("Post outline", on="plate/l3")
    post.circle(2, at=(0, 4))
    # l3 is the slanted one. Without it, l2 goes up to where l4 starts.
    sketch.data.shapes[:] = [s for s in sketch.data.shapes if s.id != "l3"]
    sketch.data.points[:] = [p for p in sketch.data.points if p.id != "p3"]
    next(p for p in sketch.data.points if p.id == "p4").at = (60, 40)
    line(sketch, "l2").end = "p4"
    [problem] = model.problems
    assert 'There is no face "plate/l3"' in problem.message
    assert part.face("plate/l4").normal == (0, 1, 0)
    # Its id isn't used again while something still mentions it.
    assert sketch._new_id("l") == "l6"


def test_a_line_split_in_two():
    model, sketch, part = drawn(SQUARE)
    middle = sketch._point(30, 0)
    line(sketch, "l1").end = middle
    added = sketch._line(middle, "p2")
    # In line, the two are one face, and either name finds it.
    assert part.face("plate/l1").area == part.face(f"plate/{added}").area == 60 * 8
    next(p for p in sketch.data.points if p.id == middle).at = (30, -10)
    # Out of line, the old name stays with the old line, and that is the left half.
    assert part.face("plate/l1").center[0] == 15
    assert part.face(f"plate/{added}").center[0] == 45
    assert model.problems == []


def test_lines_drawn_in_another_order():
    _, sketch, part = drawn(SQUARE)
    before = {face.name: face.center for face in part.faces}
    sketch.data.shapes.reverse()
    sketch.data.points.reverse()
    assert {face.name: face.center for face in part.faces} == before


SIDES = ("l1", "l2", "l3", "l4")
