"""Names of faces and edges last through fillets and chamfers.

Random parts are blended, changed and blended again. Every name is then checked against
where the face or edge has to be. Sizes are at most 1 mm and everything else is at least
4 mm apart, so whatever lies further away than a blend can move it is the wrong one.
"""

import random
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace

import pytest
from build123d import Axis, Edge, Face, Plane, Vector, Vertex, Wire
from dormant import only_awake
from nanocct.BRep import BRep_Tool
from nanocct.GeomAPI import GeomAPI_ProjectPointOnCurve, GeomAPI_ProjectPointOnSurf
from test_naming_trials import Outline, box

from everydaycad.blend import Group, Kind, NotBlended
from everydaycad.blend_ways import Behind, blend
from everydaycad.faces import FlatFace
from everydaycad.naming import NamedSolid, Rounded, combine, extrude
from everydaycad.revolve import Turn, revolve
from everydaycad.shapes import NameLost, Shapes, find, find_shapes


@pytest.fixture(scope="module", autouse=True)
def shared_memory() -> None:
    """Nothing is shared here, as building it is what these test."""


NEAR = 1.6  # mm, a little more than a blend of 1 mm can move an edge

type Place = tuple[float, float, float]


@dataclass(frozen=True)
class Shape:
    """A box or a rod that is added or cut out."""

    step: str
    operation: str
    size: Place
    at: Place
    is_round: bool = False
    turn: float = 0
    """Degrees, if it is made by turning a rectangle, with a hole if it is wide."""


@dataclass(frozen=True)
class Blend:
    step: str
    kind: Kind
    picks: tuple[tuple[float, tuple[str, ...]], ...]


type Recipe = list[Shape | Blend]

blended_before: dict[tuple[Shape | Blend, ...], tuple[NamedSolid | None, Counter[str]]]
blended_before = {}
"""What came of each blend in one run, by all the steps up to it. A run builds the same
start of a part several times, and only what comes after it is different."""


def rod(step: str, radius: float, height: float, at: Place) -> NamedSolid:
    circle = Edge.make_circle(radius, Plane(at))
    [edge] = (face := Face(Wire([circle]))).edges()
    way = Vector(0, 0, height)
    return extrude(step, face, [("o1", edge)], {}, way, reverse=False)


def turned(shape: Shape) -> NamedSolid:
    x, y, z = shape.at
    outer = shape.size[0] / 2
    inner = 2 if outer > 4 else 0
    corners = [(inner, 0), (outer, 0), (outer, shape.size[2]), (inner, shape.size[2])]
    outline = Outline(*((x + r, y, z + up) for r, up in corners))
    flat = FlatFace(Face(outline.wire), [*outline.lines.items()], outline.points)
    axis = Axis((x, y, z), (0, 0, 1))
    return revolve(shape.step, flat, axis, Turn(shape.turn))


def solid_of(shape: Shape) -> NamedSolid:
    if shape.turn:
        return turned(shape)
    if shape.is_round:
        return rod(shape.step, shape.size[0] / 2, shape.size[2], shape.at)
    return box(shape.step, *shape.size, shape.at)


def build(recipe: Recipe, tally: Counter[str]) -> NamedSolid | None:
    part: NamedSolid | None = None
    done: list[Rounded] = []
    for number, step in enumerate(recipe):
        if isinstance(step, Blend):
            assert part
            same = tuple(recipe[: number + 1])
            if same not in blended_before:
                back, counts = behind(recipe[:number], step, done), Counter[str]()
                blended_before[same] = blended(part, step, counts, back), counts
            after, counts = blended_before[same]
            tally.update(counts)
            if after:
                part = after
                done.append(part.rounded[-1])
        elif part is None:
            part = solid_of(step)
        else:
            how = "add" if step.operation == "add" else "cut"
            try:
                part = combine(how, part, [solid_of(step)])
            except RuntimeError:
                tally["not combined by Open CASCADE"] += 1
                return None
            if part is None or not part.raw.is_valid:
                return None
    return part


def behind(recipe: Recipe, step: Blend, done: list[Rounded]) -> Behind:
    """As the rebuild has it: the same part without the steps of this kind."""
    kind = step.kind
    sharp = [it for it in recipe if not isinstance(it, Blend) or it.kind != kind]
    earlier = [it for it in done if it.kind == kind]
    return Behind(lambda: build(sharp, Counter()), lambda: earlier)


def blended(
    part: NamedSolid, step: Blend, tally: Counter[str], back: Behind
) -> NamedSolid | None:
    edges = find_shapes(part).edges
    groups: list[Group] = []
    for size, names in step.picks:
        try:
            found = [edges[find("edge", name, edges)].shape for name in names]
        except NameLost:
            tally["steps with a lost edge"] += 1
            return None
        groups.append(Group(size, found))
    try:
        result = blend(step.step, step.kind, part, groups, behind=back)
    except NotBlended as error:
        tally[f"refused: {error.why}"] += 1
        return None
    tally["blends"] += 1
    tally["all together"] += bool(result.made_anew)
    tally["rough"] += result.is_rough
    check_blend(part, step, result, tally)
    return result


def middle(edge: Edge) -> Vertex:
    return Vertex(*(edge @ 0.5))


def inside(face: Face) -> list[Vertex]:
    """Some places all over a face."""
    spots = [face.position_at(u / 4, v / 4) for u in (1, 2, 3) for v in (1, 2, 3)]
    found = [Vertex(*spot) for spot in spots]
    return [it for it in found if face.distance_to(it) < 1e-6]


def off_surface(face: Face, spot: Vertex) -> float:
    """How far a place is from the surface that a face is a part of."""
    surface = BRep_Tool.Surface_s(face.wrapped)
    return GeomAPI_ProjectPointOnSurf(spot.center().to_pnt(), surface).LowerDistance()


def off_line(edge: Edge, spot: Vertex) -> float:
    """How far a place is from the line or circle that an edge is a part of."""
    curve, _, _ = BRep_Tool.Curve_s(edge.wrapped)
    return GeomAPI_ProjectPointOnCurve(spot.center().to_pnt(), curve).LowerDistance()


def check_blend(
    before: NamedSolid, step: Blend, after: NamedSolid, tally: Counter[str]
) -> None:
    """Everything that was there is where it was, and what is new is at its edge."""
    assert after.raw.is_valid
    old = {name: [] for names in before.raw_names.values() for name in names}
    for face, names in before.raw_names.items():
        for name in names:
            old[name].append(face)
    own = f"{step.step}/"
    for face, names in after.raw_names.items():
        for name in names:
            if name.startswith(own):
                continue
            if name not in old:
                # Made again with this one, where it was in two pieces or had no corner.
                assert name.partition("/")[0] in after.made_anew, name
                tally["new names from steps before"] += 1
                continue
            for spot in inside(face):
                # It can grow a bit: a corner that stood on it uncovers it when rounded.
                assert min(it.distance_to(spot) for it in old[name]) < NEAR, name
                if name.partition("/")[0] in after.made_anew:
                    continue  # A corner can be another surface now.
                assert min(off_surface(it, spot) for it in old[name]) < 1e-5, name
            tally["old faces"] += 1
        if not names:
            tally["new faces without a name"] += 1

    lines = {name: [] for names in before.raw_edges.values() for name in names}
    for edge, names in before.raw_edges.items():
        for name in names:
            lines[name].append(edge)
    for edge, names in after.raw_edges.items():
        for name in names:
            gap = min(it.distance_to(middle(edge)) for it in lines[name])
            assert gap < 1e-5, name
            tally["old edges with a name of their own"] += 1

    # A side has to be nearest to the edge that it says it was.
    beside: dict[Edge, list[Face]] = {}
    for face in before.raw_names:
        for edge in face.edges():
            beside.setdefault(edge, []).append(face)
    was: dict[str, list[Edge]] = {}
    for edge, faces in beside.items():
        sides = [min(before.raw_names[face], key=before.age) for face in faces]
        points = before.raw_edges.get(edge)
        base = min(points) if points else "+".join(sorted(sides, key=before.age))
        was.setdefault(base, []).append(edge)
    for face, names in after.raw_names.items():
        for name in names:
            if not name.startswith(f"{own}side("):
                continue
            if any(it.startswith(f"{own}corner(") for it in names):
                continue  # The other names that a corner has, as if made one by one.
            source = name.removeprefix(f"{own}side(")[:-1]
            if source in was:
                spots = inside(face)
                reach = [min(it.distance_to(at) for it in was[source]) for at in spots]
                assert max(reach, default=0) < NEAR, name
                tally["new sides"] += 1
            else:  # Made on the joined shape, from several edges in line.
                parts = [it for it in was if it in source]
                assert parts, name
                tally["new sides of several edges"] += 1


def compare(old: Shapes, new: Shapes, tally: Counter[str]) -> None:
    """Every name of an edge in one version finds that edge in another version, or
    is refused. The same for faces."""
    for edge in old.edges:
        if not edge.lasting:
            tally["edges that are only counted"] += 1
            continue
        try:
            found = new.edges[find("edge", edge.name, new.edges)].shape
        except NameLost:
            tally["edge names refused"] += 1
            continue
        gap = min(
            found.distance_to(middle(edge.shape)), edge.shape.distance_to(middle(found))
        )
        if gap < NEAR:
            tally["edge names found"] += 1
            continue
        # What was picked is gone, and another piece of the same line is still there. It
        # is between the same faces, so the name can't tell.
        gap = min(
            off_line(found, middle(edge.shape)), off_line(edge.shape, middle(found))
        )
        assert gap < NEAR, (edge.name, gap)
        tally["edge names on another piece of the same line"] += 1
    for face in old.faces:
        if not face.lasting:
            continue
        try:
            found = new.faces[find("face", face.name, new.faces)].shape
        except NameLost:
            tally["face names refused"] += 1
            continue
        assert found.distance_to(face.shape) < NEAR, face.name
        tally["face names found"] += 1


def random_shape(dice: random.Random, step: str) -> Shape:
    def grid(low: int, high: int) -> int:
        return 4 * dice.randint(low, high)

    size = (grid(1, 5), grid(1, 5), dice.choice([4, 8, 12]))
    at = (grid(0, 9), grid(0, 6), dice.choice([0, 4, 8]))
    if dice.random() < 0.3:
        wide = dice.choice([4, 8, 12])
        size = (wide, wide, size[2])
        how = dice.choice(["add", "cut"])
        if dice.random() < 0.6:
            return Shape(step, how, size, at, turn=dice.choice([90, 180, 270, 360]))
        return Shape(step, how, size, at, is_round=True)
    return Shape(step, dice.choice(["add", "add", "cut"]), size, at)


def random_blend(dice: random.Random, step: str, part: NamedSolid) -> Blend:
    names = [edge.name for edge in find_shapes(part).edges if edge.lasting]
    dice.shuffle(names)
    count = dice.randint(1, 4)
    kind: Kind = "fillet" if dice.random() < 0.6 else "chamfer"
    first = (dice.choice([0.5, 0.8, 1]), tuple(names[:count]))
    if dice.random() < 0.4:
        return Blend(step, kind, (first, (0.6, tuple(names[count : count + 2]))))
    return Blend(step, kind, (first,))


def random_edit(dice: random.Random, recipe: Recipe) -> Recipe:
    """The same part with something changed, and nothing else moved."""
    edited = list(recipe)
    blends = [at for at, step in enumerate(edited) if isinstance(step, Blend)]
    match dice.randrange(5):
        case 0:
            edited.insert(dice.randint(1, len(edited)), random_shape(dice, "extra"))
        case 1 if len(edited) > 2:
            del edited[dice.randrange(1, len(edited))]
        case 2:
            at = dice.choice(blends)
            step = edited[at]
            assert isinstance(step, Blend)
            sizes = tuple((dice.choice([0.4, 0.7, 1]), it[1]) for it in step.picks)
            edited[at] = replace(step, picks=sizes)
        case 3:
            at = dice.choice(blends)
            step = edited[at]
            assert isinstance(step, Blend)
            size, names = step.picks[0]
            if len(names) > 1:
                edited[at] = replace(step, picks=((size, names[1:]), *step.picks[1:]))
        case _:
            at = dice.choice(blends)
            step = edited[at]
            assert isinstance(step, Blend)
            other: Kind = "chamfer" if step.kind == "fillet" else "fillet"
            edited[at] = replace(step, kind=other)
    return edited


def session(seed: int, tally: Counter[str], edits: int = 2) -> None:
    blended_before.clear()
    dice = random.Random(seed)
    recipe: Recipe = [Shape("plate", "new", (40, 28, 8), (0, 0, 0))]
    for number in range(dice.randint(0, 3)):
        recipe.append(random_shape(dice, f"s{number}"))
    quiet = Counter[str]()
    for step in ("soft", "rim"):
        part = build(recipe, quiet)
        if part is None:
            return
        recipe.append(random_blend(dice, step, part))
        if dice.random() < 0.3:
            recipe.append(random_shape(dice, f"after-{step}"))
    part = build(recipe, tally)
    if part is None:
        return
    first = find_shapes(part)
    for _ in range(edits):
        other = build(random_edit(dice, recipe), tally)
        if other is not None:
            compare(first, find_shapes(other), tally)
            tally["versions compared"] += 1


def meeting(seed: int, tally: Counter[str], edits: int = 3) -> None:
    """Edges that meet at a corner, rounded one by one, and mostly with something else
    between two of them. Then in other sizes, and in another order."""
    blended_before.clear()
    dice = random.Random(f"meeting {seed}")
    recipe: Recipe = [Shape("plate", "new", (40, 28, 8), (0, 0, 0))]
    recipe += [random_shape(dice, f"s{number}") for number in range(dice.randint(1, 3))]
    part = build(recipe, Counter())
    if part is None:
        return
    shapes = find_shapes(part)
    corners = [it for it in shapes.corners if not it.on_seam]
    corner = dice.choice(corners).shape
    names = [
        edge.name
        for edge in shapes.edges
        if edge.lasting and corner in edge.shape.vertices()
    ]
    dice.shuffle(names)
    kind: Kind = "fillet" if dice.random() < 0.8 else "chamfer"
    steps = [
        Blend(f"b{number}", kind, ((dice.choice([0.5, 0.5, 0.8]), (name,)),))
        for number, name in enumerate(names)
    ]
    between = random_shape(dice, "between")
    has_between = dice.random() < 0.6

    def ordered(steps: Sequence[Blend]) -> Recipe:
        more = [between] if has_between else []
        return [*recipe, *steps[:-1], *more, *steps[-1:]]

    part = build(ordered(steps), tally)
    if part is None:
        return
    first = find_shapes(part)
    for _ in range(edits):
        changed = [
            replace(it, picks=((dice.choice([0.3, 0.5, 0.9]), it.picks[0][1]),))
            for it in steps
        ]
        if dice.random() < 0.6:
            dice.shuffle(changed)
        other = build(ordered(changed), tally)
        if other is not None:
            compare(first, find_shapes(other), tally)
            tally["versions compared"] += 1


# Together, the awake ones have every way to be refused except "swallows", which takes
# longest, and edges that are lost, only counted, or make one side together.
@pytest.mark.parametrize("seed", only_awake((5, 9), range(12)))
def test_names_after_random_blends_and_edits(seed: int):
    session(seed, Counter())


def many(seeds: Sequence[int], run: Callable[..., None] = session) -> Counter[str]:
    """For a longer run by hand: `python tests/test_blend_names.py 0 1000`, and with
    `meeting` after that for edges that meet."""
    tally = Counter[str]()
    for seed in seeds:
        try:
            run(seed, tally)
        except AssertionError as error:
            tally["WRONG"] += 1
            print(seed, str(error)[:200], flush=True)
        except Exception as error:
            tally["CRASH"] += 1
            print(seed, repr(error)[:300], flush=True)
    return tally


if __name__ == "__main__":
    import sys

    run = meeting if "meeting" in sys.argv else session
    print(dict(many(range(int(sys.argv[1]), int(sys.argv[2])), run)))
