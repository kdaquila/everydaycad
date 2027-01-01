"""Turns a file's steps into solids. Data in, solids with named faces out.

With `Memory`, it only does what changed since an earlier build. The order of the
steps, every check and every message are still gone through each time. Only slow work is
looked up, and only where everything it depends on is in its key. So anything new that a
step reads has to go into its key as well. When in doubt, put in more: that only costs
time. `tests/test_memory.py` compares this with building from scratch.
"""

import math
from bisect import bisect_right
from collections.abc import (
    Callable,
    Collection,
    Iterable,
    Iterator,
    Mapping,
    MutableMapping,
    Sequence,
)
from contextlib import suppress
from dataclasses import dataclass, field, fields, replace
from functools import cache, cached_property, partial
from math import inf, isfinite
from time import monotonic, perf_counter
from typing import Any, Literal, NamedTuple, override

from build123d import (
    Axis,
    CenterOf,
    Compound,
    Edge,
    Face,
    GeomType,
    Plane,
    Solid,
    Vector,
)
from nanocct import TopoDS
from nanocct.BRepBuilderAPI import BRepBuilderAPI_Transform
from pydantic import BaseModel

from everydaycad.areas import AreaLost, FlatSketch, Region, SketchAreas
from everydaycad.arraying import (
    Item,
    Laid,
    Making,
    NotRepeated,
    Tool,
    Within,
    edges_on_copy,
    moved,
    other_half,
)
from everydaycad.blend import (
    Group,
    Kind,
    NotBlended,
    bend_after,
    sharp_end_after,
)
from everydaycad.blend_reasons import (
    Earlier,
    Place,
    Reason,
    Search,
    a_little_less,
    same_edge,
)
from everydaycad.blend_ways import (
    Behind,
    Tries,
    TwinTooSlow,
    Without,
    blend,
    ran_out_of_time,
)
from everydaycad.closest import instead, quoted
from everydaycad.combining import NotCombined, Other, called_from, combine_parts, put
from everydaycad.doubting import WrongResult
from everydaycad.faces import edge_in_space, make_face
from everydaycad.flat import TooClose, lined_up, read_shapes
from everydaycad.format import (
    CALLED,
    GEOMETRY,
    MARKERS,
    NOT_A_POINT,
    SLIDES,
    TURNED_ROUND,
    TURNS,
    WHOLE,
    Choice,
    FromSketch,
    MakesSolid,
    Marker,
    Note,
    Problem,
    check,
    combined,
    from_other,
    goes_outside,
    homes_of,
    in_words,
    is_corner,
    is_plane,
    kind_of,
    lean_problem,
    limits_of,
    on_copy,
    outlines_of,
    outside_fields,
    sketches_of,
    steps_used,
    strings,
    tagged,
    tags_of,
    used_up,
)
from everydaycad.format_types import (
    AlongAxis,
    AlongPath,
    AngleExtent,
    Arc,
    Array,
    AxisPlace,
    AxisStep,
    Chamfer,
    Circle,
    CircleArray,
    Combine,
    Conic,
    Curve,
    CurveArray,
    DistanceExtent,
    EcadDocument,
    EcadFile,
    Extrude,
    FaceExtent,
    Fillet,
    FilletGroup,
    HelixPath,
    Import,
    Insert,
    Joint,
    JointPlace,
    LeanPlace,
    Line,
    Loft,
    MeasuredPoint,
    MeetingAxis,
    MeetingPoint,
    Mesh,
    MiddlePlace,
    Mirror,
    OpenExtent,
    OutlineSection,
    PathItem,
    PlanePlace,
    PlaneStep,
    PointPlace,
    PointRef,
    PointsArray,
    PointSection,
    PointStep,
    Relationship,
    RelationshipSide,
    Revolute,
    Revolve,
    Shell,
    Sketch,
    SquareAxis,
    SquarePlace,
    Step,
    Sweep,
    Thread,
    ThroughAxis,
    ThroughPlace,
    TouchingPlace,
    UcsPlace,
    UcsStep,
)
from everydaycad.formulas import TOKEN, FormulaError, Formulas
from everydaycad.importing import MESH_READER, READER
from everydaycad.imports import ImportFiles, NotImported
from everydaycad.joints import Ranges, Tie, Value
from everydaycad.laying import Copy, Given, NotLaid, lay
from everydaycad.loft import (
    MeetingLine,
    NotLofted,
    Section,
    Tip,
    lines_between,
    loft,
)
from everydaycad.measure import location_of, transformation_of
from everydaycad.meeting import Pin, Spot
from everydaycad.memory import (
    Candidates,
    Key,
    Memory,
    Plain,
    Refused,
    Shelf,
    Wrong,
    axis_key,
    key_of,
    plane_key,
)
from everydaycad.meshes import Mesh as TriangleMesh
from everydaycad.meshes import PartMesh
from everydaycad.mirroring import keep_mirrored
from everydaycad.naming import (
    NamedSolid,
    Rounded,
    adds_up,
    combine,
    does_something,
    has_loose_piece,
)
from everydaycad.order import Order
from everydaycad.outside import Fixed, Outside, why_not_endless, with_outside
from everydaycad.places import (
    AXES,
    PLANES,
    NoPlace,
    SketchPlace,
    across,
    all_of,
    axis_through,
    coordinate_system,
    crossing,
    edge_axis,
    edge_center,
    edge_middle,
    edge_plane,
    face_center,
    face_plane,
    is_hollow,
    leaning,
    lifted,
    line_plane,
    meeting,
    middle_plane,
    place_on,
    plane_through,
    round_axis,
    seen_as_axis,
    seen_as_face,
    seen_as_plane,
    seen_as_point,
    seen_as_side,
    seen_from,
    square_plane,
    touching_plane,
)
from everydaycad.placing import DRAWN, Placing, Triple, in_wholes, mirroring
from everydaycad.projecting import NOT_ALIKE, fits, seen_as
from everydaycad.quarters import TILTED, Among, NoQuarter, quarter
from everydaycad.reach import (
    MISSES,
    ClosesUp,
    Misses,
    NotReached,
    Push,
    WrongFace,
    common,
    heights,
    in_the_way,
    own_copy,
    own_edge,
    push_through_next,
    push_to_face,
    push_to_next,
)
from everydaycad.relating import NO_MIDDLE, Side, aligned, angled, touching
from everydaycad.relations import inside
from everydaycad.repeating import (
    MIRRORED,
    Repeating,
    closure,
    first_part,
    is_of_parts,
    is_of_whole,
    loose_points,
    renamed,
    skipped,
    spread,
)
from everydaycad.revolve import (
    ALMOST,
    FULL,
    HALF,
    LEAST,
    FlatAxis,
    Turn,
    behind,
    crosses,
    join_along,
    lay_flat,
    revolve,
    revolve_across,
)
from everydaycad.shapes import (
    EdgeFinder,
    NameLost,
    Shapes,
    find,
    find_corner,
    find_edge,
    find_face,
    find_shapes,
)
from everydaycad.shell import NotHollowed, Walls, hollow
from everydaycad.sides import IN_PIECES, NoSide, side_line
from everydaycad.solver import SketchError, SolvedSketch, solve
from everydaycad.sweep import (
    PLACES,
    Broken,
    Helix,
    NotSwept,
    Piece,
    Seams,
    along,
    around,
    check_areas_apart,
    lay_path,
)
from everydaycad.tapering import (
    ScaledPush,
    Shape,
    TaperedPush,
    WrongWidth,
    middle,
    read_shape,
    settle,
)
from everydaycad.threads import (
    COMMON,
    Mark,
    Round,
    add_marks,
    end_at,
    sizes_for,
    turned_round,
)
from everydaycad.told import read_quarter, read_side

TRYING = 4
"""Seconds. How long it may try whether an earlier fillet can take an edge that fails
after it. That builds a part of the model again."""

INCH = 25.4  # mm

SOON = 0.15
"""Seconds. What takes longer than this is worth ending early for someone who waits."""

TARGET = "extent/face"
"""Where a step says which face it goes up to."""
AXIS = "axis"
"""Where a step says what it turns around."""
HELIX_AXIS = "path/axis"
REACH = "reach/face"
"""Where a thread says at which end it starts."""
ON_PART = (Fillet, Chamfer, Shell, Thread)
"""Steps that only go on faces and edges of their own part."""


WITHOUT: tuple[Without, ...] = "fillet", "chamfer", "both"

ROUGH = (
    "There is a crease or notch where this meets other edges. That can matter "
    "for a simulation."
)


class Outdated(Exception):
    """Nobody needs this rebuild any more."""


class StepError(ValueError):
    """A step that can't be built, with the reason in plain words."""


class PickAgain(StepError):
    """A step that can't be built until something else is picked for a field."""

    def __init__(
        self, field: str, name: str, message: str, among: list[str] | None = None
    ) -> None:
        super().__init__(message)
        self.among = among
        """The only names there are to pick from, if not everything will do."""
        self.field = field
        self.name = name
        """The name that can't be used."""


class WrongFields(StepError):
    """A step that can't be built until each of these fields is changed."""

    def __init__(self, wrong: Iterable[Wrong]) -> None:
        super().__init__("")
        self.wrong = tuple(wrong)
        self.ran_out_of_time = False
        """Then it may work when the computer is less busy."""
        self.goes_by_more = False
        """Whether other steps were changed to find out why."""


class _Astray(Exception):
    """Something that was built before can't be built again. This shouldn't happen."""


@dataclass(frozen=True)
class SketchResult:
    plane: Plane
    flat: FlatSketch
    source: Sketch = field(repr=False)

    @property
    def solved(self) -> SolvedSketch:
        return self.flat.solved

    @property
    def areas(self) -> SketchAreas:
        """What its lines close off. Raises `SketchError` if a line has no length."""
        return self.flat.areas


@dataclass(frozen=True)
class ArrayResult:
    middle: Vector
    """Of the original, as it is drawn. For whole parts, where it is now."""
    copies: list[Copy]
    """Also those that are skipped."""


@dataclass(frozen=True)
class Rebuild:
    parts: MutableMapping[str, NamedSolid] = field(default_factory=dict)
    """The solid of each part, by part id. A part that no step made yet isn't here."""
    meshes: MutableMapping[str, PartMesh] = field(default_factory=dict)
    """The parts that are a mesh, from an STL or OBJ file. Those have no solid."""
    threads: MutableMapping[str, tuple[Mark, ...]] = field(default_factory=dict)
    """The threads that are marked on each part, by part id. Only parts with any."""
    sketches: MutableMapping[str, SketchResult] = field(default_factory=dict)
    """Where each sketch lies and how it was solved, by step id."""
    places: MutableMapping[str, SketchPlace] = field(default_factory=dict)
    """Where each sketch lies, by step id, even if it couldn't be solved."""
    planes: MutableMapping[str, Plane] = field(default_factory=dict)
    """Every plane that a step made, by step id."""
    axes: MutableMapping[str, Axis] = field(default_factory=dict)
    points: MutableMapping[str, Vector] = field(default_factory=dict)
    ucs: MutableMapping[str, Plane] = field(default_factory=dict)
    """Every coordinate system, as the plane of its x and y."""
    joints: MutableMapping[str, tuple[Plane, Plane]] = field(default_factory=dict)
    """Where each joint sits on its first and its second part, by joint id, with the
    parts as they were drawn. One that has a problem isn't here, and holds nothing."""
    limits: dict[str, Ranges] = field(default_factory=dict)
    """Where joints stop, by joint id, in degrees and mm. Only those with limits."""
    ties: MutableMapping[str, Tie] = field(default_factory=dict)
    """What each relationship among those joints holds, by its id."""
    lofts: MutableMapping[str, "_Lofting"] = field(default_factory=dict)
    """Every loft whose outlines were found, by step id, to ask which corners meet."""
    arrays: MutableMapping[str, ArrayResult] = field(default_factory=dict)
    """Where the copies of each array go, by step id, also if they can't be made."""
    flips: dict[str, Placing] = field(default_factory=dict)
    """For each mirror and mirrored copy, to the other side of what it goes across."""
    problems: list[Problem] = field(default_factory=list)
    """What `format.check` found, and every step that couldn't be built. Such a step is
    left out, and the rest is built without it."""
    notes: list[Note] = field(default_factory=list)
    """What is good to know about steps that did work."""
    ends_at: str = ""
    """The step that this ends at, if it was asked for first and the rest would have
    taken longer. Then only its own part is here, as it is right after that step."""

    @property
    def copies(self) -> dict[str, list[str]]:
        """The numbers of the copies of each array, as `sync` needs them."""
        return {id: [it.id for it in array.copies] for id, array in self.arrays.items()}


def rebuild(
    file: EcadFile,
    is_outdated: Callable[[], bool] = lambda: False,
    memory: Memory | None = None,
    found: Iterable[Problem] | None = None,
    imports: ImportFiles | None = None,
    first: str | None = None,
    only: tuple[str, str] | None = None,
    stumble: Callable[[str], None] = lambda _: None,
    wanted: Collection[str] | None = None,
) -> Rebuild:
    """Build everything in a file.

    `is_outdated` is asked before each step, and while one takes long.
    If it says yes, this raises `Outdated`.
    `memory` is what earlier builds made. Without it, everything is built from scratch,
    and the result is the same. `found` is what `check` said, if it was asked already.
    `imports` finds the files that parts are imported from. Without it, none is there.
    `first` is a step that someone waits for. If all of it would take longer than
    `SOON`, this ends there, and `ends_at` says so.
    `only` is a document and one of its steps to end at, however quick the rest is. For
    a sketch, that gives every part as the sketch takes it.
    `stumble` is called with a fillet or chamfer that doesn't work in the usual way, as
    finding another way, or the reason, can take seconds.
    `wanted` are the only parts that someone asks for. The others are left out.
    """
    started = perf_counter()
    imports = imports or ImportFiles()
    problems = check(file) if found is None else list(found)
    memory = Memory() if memory is None else memory
    ending = _Ending(first, only, started)
    try:
        return _rebuild(
            *(file, is_outdated, memory, problems, imports, ending, stumble),
            wanted=wanted,
        )
    except _Astray:
        memory.forget()
        return _rebuild(
            *(file, is_outdated, memory, problems, imports, ending, stumble),
            wanted=wanted,
        )


@dataclass(frozen=True)
class _Ending:
    """The step that a build can end at, and since when it goes on."""

    first: str | None
    only: tuple[str, str] | None
    started: float

    def is_at(self, document: str, step: str) -> bool:
        return (document, step) == self.only if self.only else step == self.first

    def is_due(self) -> bool:
        return self.only is not None or perf_counter() - self.started > SOON


def _rebuild(
    file: EcadFile,
    is_outdated: Callable[[], bool],
    memory: Memory,
    found: list[Problem],
    imports: ImportFiles,
    ending: _Ending,
    stumble: Callable[[str], None],
    *,
    is_trial: bool = False,
    wanted: Collection[str] | None = None,
) -> Rebuild:
    """In a trial, a fillet or chamfer that fails doesn't look for the reason."""
    result = Rebuild(problems=list(found))
    formulas = Formulas(file.variables)
    for variable in file.variables:
        try:
            formulas.quantity(variable.name)
        except FormulaError as error:
            problem = Problem(f"variables/{variable.name}", str(error))
            result.problems.append(problem)
    bench = _Bench(file, memory, imports, stumble, is_trial=is_trial)
    order = Order(file)
    homes = homes_of(file)
    builders = [
        _Builder(document, number, formulas, result, bench, is_outdated, homes, order)
        for number, document in enumerate(file.documents)
    ]
    bench.homes = {
        part.id: number
        for number, document in enumerate(file.documents)
        for part in document.parts
    }
    asked: _Asked | None = None
    for number in order.building():
        if asked and ending.is_due():
            break
        home = bisect_right(order.starts, number) - 1
        at = number - order.starts[home]
        builders[home].build(at)
        document = file.documents[home]
        if ending.is_at(document.id, step := document.steps[at].id):
            asked = _Asked(step, home, at, len(result.problems))
    if asked and ending.is_due():
        return _end_at(asked, file, builders[asked.home], bench, result, len(found))
    for builder, document in zip(builders, file.documents, strict=True):
        builder.finish()
        used = used_up(document)
        for joint in document.joints:
            if not used.keys().isdisjoint(joint.parts):
                continue  # It rests.
            here = f"documents/{document.id}/joints/{joint.id}"
            builder.seat(joint, here)
            limits, problems = _limits_of(joint, formulas, here)
            result.problems.extend(p for p in problems if p not in result.problems)
            if limits:
                result.limits[joint.id] = limits
    made = bench.finished()
    if wanted is not None:
        made = {id: each for id, each in made.items() if id in wanted}
    for id, each in made.items():
        if is_outdated():
            raise Outdated
        result.parts[id] = bench.solid(each)
        if each.marks:
            result.threads[id] = each.marks
    if wanted is None:
        memory.last = {each.key: result.parts[id] for id, each in made.items()}
    _sort(file, result.problems, len(found))
    result.problems[:] = in_words(file, result.problems)
    return result


@dataclass(frozen=True)
class _Asked:
    """The step that someone waits for, once it is built."""

    step: str
    home: int
    at: int
    """The numbers of its document, and of the step in there."""
    problems: int
    """How many there were by then."""


def _end_at(
    asked: _Asked,
    file: EcadFile,
    builder: "_Builder",
    bench: "_Bench",
    result: Rebuild,
    start: int,
) -> Rebuild:
    """Leave out all but the part of that step, or for a sketch, all but the parts of
    its document as they are where it is made. What is wrong with the steps after it
    isn't known yet for all of them, so that is left out as well."""
    builder.finish()
    step = file.documents[asked.home].steps[asked.at]
    if isinstance(step, Sketch):
        for there in file.documents[asked.home].parts:
            if version := bench.version((asked.home, there.id), asked.at):
                result.parts[there.id] = bench.solid(version[1])
    part = getattr(step, "part", None)
    version = bench.version((asked.home, part), asked.at + 1) if part else None
    if part and version:
        result.parts[part] = bench.solid(version[1])
        if version[1].marks:
            result.threads[part] = version[1].marks
    del result.problems[asked.problems :]
    _sort(file, result.problems, start)
    result.problems[:] = in_words(file, result.problems)
    return replace(result, ends_at=asked.step)


def _sort(file: EcadFile, problems: list[Problem], start: int) -> None:
    """Put the problems from here on in the order of the file, as that isn't always the
    order in which things are built."""
    places: dict[tuple[str, ...], int] = {}
    for document in file.documents:
        for kind, things in (("steps", document.steps), ("joints", document.joints)):
            for thing in things:
                path = ("documents", document.id, kind, thing.id)
                places.setdefault(path, len(places))
    problems[start:] = sorted(
        problems[start:], key=lambda it: places.get(tuple(it.where.split("/")[:4]), -1)
    )


def _limits_of(
    joint: Joint, formulas: Formulas, here: str
) -> tuple[dict[Value, tuple[float, float]], list[Problem]]:
    """Where a joint stops, in degrees and mm. Limits that are wrong don't count."""
    found: dict[Value, tuple[float, float]] = {}
    problems: list[Problem] = []
    for name, limits in limits_of(joint).items():
        is_turn = name == "limits"
        if joint.kind not in (TURNS if is_turn else SLIDES):
            continue  # `check` said so.
        work_out = formulas.angle if is_turn else formulas.length
        ends = [-inf, inf]
        before = len(problems)
        for at, (end, size) in enumerate((("min", limits.min), ("max", limits.max))):
            if size is None:
                continue
            try:
                ends[at] = work_out(size)
            except FormulaError as error:
                problems.append(Problem(f"{here}/{name}/{end}", str(error)))
        low, high = ends
        if low > high:
            problems.append(Problem(f"{here}/{name}", TURNED_ROUND))
        elif len(problems) == before and (not is_turn or isfinite(high - low)):
            found["angle" if is_turn else "distance"] = low, high
    return found, problems


@dataclass(frozen=True)
class _Made:
    """A part after one of its steps. Its solid is only fetched, or built again, when
    something needs it."""

    key: Key
    """Made from all that shapes it, so two with the same key are the same solid."""
    before: "_Made | None"
    steps: frozenset[str]
    """Those that made it. Every name on it starts with one of these."""
    build: Callable[[NamedSolid | None], NamedSolid]
    """Carries out the last step, given the solid before it."""
    marks: tuple[Mark, ...] = ()
    """The threads on it. The solid is the same without them, so the key doesn't have
    them."""
    twins: "Mapping[Without, _Made]" = field(default_factory=dict)
    """The same part without any of its fillets, its chamfers, or both. Only those
    that would be different. They are hardly ever built: see `blend_ways.py`."""
    blend: Kind | None = None
    """What the last step is, if it is one of those."""

    def without(self, kind: Without) -> "_Made":
        return self.twins.get(kind, self)


type _Version = tuple[int, _Made | None]
"""A part from the step at this place in the list on. None once a combine used it up."""


class _Bench:
    """The parts of all documents, after each step that changed them.

    Steps aren't always built in the order of the list, but each has to see the parts as
    they are at its place in there. So all versions stay. That takes next to nothing, as
    only the memory holds their solids."""

    def __init__(
        self,
        file: EcadFile,
        memory: Memory,
        imports: ImportFiles,
        stumble: Callable[[str], None],
        *,
        is_trial: bool,
    ) -> None:
        self.file = file
        self.is_trial = is_trial
        self.memory = memory
        self.imports = imports
        self.stumble = stumble
        self.homes: dict[str, int] = {}
        """The number of the document that each part is in."""
        self.versions: dict[tuple[int, str], list[_Version]] = {}
        """By the number of the document and the id of the part, from old to new."""
        self.sketch_keys: dict[str, Key] = {}
        self.meshes: dict[str, PartMesh] = {}
        """The parts that are a mesh, by their id."""
        self._held: dict[Key, NamedSolid] = {}

    def put(
        self, part: tuple[int, str], at: int, made: _Made, solid: NamedSolid | None
    ) -> None:
        versions = self.versions.setdefault(part, [])
        if versions and (before := versions[-1][1]):
            self._held.pop(before.key, None)
        versions.append((at, made))
        if solid:  # So that it stays for the next step, however little room there is.
            self._held[made.key] = solid
            self.memory.solids.put(made.key, solid)

    def version(self, part: tuple[int, str], at: int) -> tuple[int, _Made] | None:
        """A part as it is right before this place in the list, and since where."""
        for since, made in reversed(self.versions.get(part, ())):
            if since < at:
                return (since, made) if made else None
        return None

    def original(self, part: str) -> _Made | None:
        """What a copy of a part is made from: what it is after all its steps, or was
        when a combine used it up."""
        versions = self.versions.get((self.homes[part], part), ())
        return next((made for _, made in reversed(versions) if made), None)

    def finished(self) -> dict[str, _Made]:
        """The parts that are there in the end, in the order of the file."""
        started = sorted(self.versions.items(), key=lambda it: (it[0][0], it[1][0][0]))
        return {id: made for (_, id), it in started if (made := it[-1][1])}

    def solid(self, made: _Made) -> NamedSolid:
        waiting: list[_Made] = []
        solid = self._find(made)
        at = made
        while solid is None:
            waiting.append(at)
            if at.before is None:
                break
            at = at.before
            solid = self._find(at)
        for each in reversed(waiting):
            try:
                solid = each.build(solid)
            except (RuntimeError, ValueError) as error:
                raise _Astray from error
            self.memory.solids.put(each.key, solid)
        assert solid
        return solid

    def behind(self, part: _Made, kind: Kind) -> Behind:
        """What a part was like without its fillets, for one that comes next."""

        def twin(what: Without) -> NamedSolid | None:
            try:
                return self.solid(part.without(what))
            except _Astray as error:
                if ran_out_of_time(error):
                    raise TwinTooSlow from error
                return None  # A step goes by something that only a fillet made.

        @cache
        def earlier() -> list[Rounded]:
            found: list[Rounded] = []
            at: _Made | None = part
            while at:
                if at.blend == kind:
                    found += self.solid(at).rounded[-1:]
                at = at.before
            return found[::-1]

        @cache
        def bare() -> NamedSolid | None:
            other: Kind = "chamfer" if kind == "fillet" else "fillet"
            return twin("both") if other in part.twins else None

        return Behind(cache(partial(twin, kind)), earlier, bare)

    def _find(self, made: _Made) -> NamedSolid | None:
        return self._held.get(made.key) or self.memory.solid(made.key)


type AnyPlace = PlanePlace | AxisPlace | PointPlace | UcsPlace | JointPlace
JOINT_FIELDS = (
    "parts",
    "places",
    "at",
    "direction",
    "z_is",
    "x_is",
    "slides",
    "turns_around",
)
"""Where something wrong with a joint leaves it without a place."""

type Wanted = Literal[
    "flat", "round", "other", "straight", "circle", "curved", "corner"
]


class _Builder:
    """Carries out one document's steps."""

    def __init__(
        self,
        document: EcadDocument,
        number: int,
        formulas: Formulas,
        result: Rebuild,
        bench: _Bench,
        is_outdated: Callable[[], bool],
        homes: Mapping[str, EcadDocument],
        order: Order,
    ) -> None:
        self._homes = homes
        self._number = number
        self._order = order
        self._index = 0
        """The place in the list that everything is seen from now."""
        self._open: list[tuple[int, int, str, str, list[str] | None]] = []
        """Problems that still need what there is to pick from: which one, the place of
        its step, the field, the name in it, and the only ones that will do."""
        self._is_outdated = is_outdated
        self._document = document
        self._formulas = formulas
        self._result = result
        self._bench = bench
        self._memory = bench.memory
        self._steps = {step.id: step for step in document.steps}
        self._places = {step.id: at for at, step in enumerate(document.steps)}
        self._parts = [part.id for part in document.parts]
        self._shaped: dict[str, _Shaped] = {}
        """What each step adds or cuts, for the arrays that repeat it."""
        self._arrays: dict[str, _Array] = {}
        self._rough: set[str] = set()
        """The fillets and chamfers that left a crease or a notch."""
        """The steps with a corner that isn't smooth. One that a later step has made
        again together with its own isn't here any more."""

    def _keep_going(self) -> None:
        if self._is_outdated():
            raise Outdated

    def build(self, at: int) -> None:
        """Carry out the step at this place in the list."""
        self._index = at
        step = self._document.steps[at]
        self._keep_going()
        here = f"documents/{self._document.id}/steps/{step.id}"
        # A step that `check` found fault with is already listed. Skipping it means
        # the code below never meets a missing point or sketch.
        fine = outside_fields(step, here) if isinstance(step, Sketch) else set()
        if self._has_problem(step.id, fine):
            if isinstance(step, Sketch):
                self._add_choices(here, "on", step.on)
            elif isinstance(step, Extrude) and isinstance(step.extent, FaceExtent):
                self._add_choices(here, TARGET, step.extent.face)
            elif isinstance(step, Revolve):
                self._add_choices(here, AXIS, step.axis)
            elif isinstance(step, Sweep):
                path = step.path.model_dump(warnings=False)
                for where, key, text in strings(path, "path"):
                    if key in GEOMETRY:
                        self._add_choices(here, where, text)
            elif isinstance(step, Loft):
                for section in step.sections:
                    if isinstance(section, PointSection):
                        where = f"sections/{section.id}/at/on"
                        self._add_choices(here, where, section.at.on)
            elif isinstance(step, MARKERS):
                place = step.place.model_dump(warnings=False)
                for where, key, text in strings(place, "place"):
                    if key in GEOMETRY:
                        self._add_choices(here, where, text)
            elif isinstance(step, (Fillet, Chamfer)):
                for where, _, text in _edges_in(step):
                    self._add_choices(here, where, text)
            elif isinstance(step, Shell):
                for where, text in _faces_in(step):
                    self._add_choices(here, where, text)
            elif isinstance(step, Thread):
                self._add_choices(here, "face", step.face)
                if step.reach:
                    self._add_choices(here, REACH, step.reach.face)
            elif isinstance(step, Array):
                shape = step.shape.model_dump(warnings=False)
                for where, key, text in strings(shape, "shape"):
                    if key in GEOMETRY:
                        self._add_choices(here, where, text)
            elif isinstance(step, (Mirror, Insert)) and step.across:
                self._add_choices(here, ACROSS, step.across)
            return
        try:
            self._carry_out(step)
        except PickAgain as error:
            where = f"{here}/{error.field}"
            self._choose_later(error.field, error.name, error.among)
            self._result.problems.append(Problem(where, str(error)))
        except WrongFields as error:
            for it in error.wrong:
                self._result.problems.append(self._wrong_field(here, it))
        except AreaLost as error:
            self._result.problems.append(Problem(f"{here}/areas", str(error)))
        except (StepError, NoPlace, SketchError, FormulaError) as error:
            self._result.problems.append(Problem(here, str(error)))
        except (
            RuntimeError,
            ValueError,
        ) as error:  # Open CASCADE's, and build123d's
            message = f"Open CASCADE couldn't build this: {error}."
            self._result.problems.append(Problem(here, message))

    def _choose_later(
        self, field: str, lost: str, among: list[str] | None = None
    ) -> None:
        """The next problem needs what there is to pick from. That is found when all is
        built, as something earlier in the list can still be missing until then."""
        index = len(self._result.problems)
        self._open.append((index, self._index, field, lost, among))

    def finish(self) -> None:
        """Say what there is to pick from where a name is lost. From here on, everything
        is seen as it is after all steps."""
        problems = self._result.problems
        for index, at, where, lost, among in self._open:
            self._index = at
            found = self._choices(self._document.steps[at], where, lost)
            if among is not None:
                found = tuple(it for it in found if it.name in among)
            problems[index] = replace(problems[index], choices=found)
        self._index = len(self._document.steps)
        for step in sorted(self._rough):
            where = f"documents/{self._document.id}/steps/{step}"
            self._result.notes.append(Note(where, ROUGH))
        for id, array in self._arrays.items():
            if id in self._result.arrays or isinstance(array.step, Mirror):
                continue
            here = f"documents/{self._document.id}/steps/{id}"
            try:
                # The middle of a part is only known now.
                found = ArrayResult(array.middle(), array.all_copies())
                self._result.arrays[id] = found
            except WrongFields as error:
                problems += [self._wrong_field(here, it) for it in error.wrong]
            except StepError as error:
                problems.append(Problem(here, str(error)))

    def relate(self, joint: Relationship, here: str) -> None:
        """Find what a relationship is on, and what it holds, or what is wrong."""
        problems = self._result.problems
        before = len(problems)
        own = [it for it in problems if f"{it.where}/".startswith(f"{here}/")]
        for problem in own:  # `check` found that something is gone.
            for number, own_field, name in _names_on(joint):
                if problem.where == f"{here}/{own_field}":
                    choices = self._on_side(joint, number, name)
                    problems[problems.index(problem)] = replace(
                        problem, choices=choices
                    )
        if own:
            return
        sides: list[Side] = []
        for number, side in enumerate(joint.sides, 1):
            field = f"sides/item {number}"
            try:
                sides.append(self._side(joint, side, field))
            except PickAgain as error:
                choices = self._on_side(joint, number, error.name)
                where = f"{here}/{error.field}"
                problems.append(Problem(where, str(error), choices))
            except (StepError, NoPlace, SketchError, FormulaError) as error:
                problems.append(Problem(f"{here}/{field}", str(error)))
            except (RuntimeError, ValueError) as error:  # As in `build`.
                message = f"Open CASCADE couldn't find this: {error}."
                problems.append(Problem(f"{here}/{field}", message))
        size = "angle" if joint.kind == "angle" else "offset"
        value = 0.0
        try:
            if joint.angle is not None:
                value = self._formulas.angle(joint.angle)
            else:
                value = self._formulas.length(joint.offset)
        except FormulaError as error:
            problems.append(Problem(f"{here}/{size}", str(error)))
        if len(problems) > before:
            return
        both = sides[0], sides[1]
        is_flat = any(isinstance(side.thing, Plane) for side in both)
        has_middle = any(side.between for side in joint.sides)
        try:
            match joint.kind:
                case "center" if is_flat and not has_middle:
                    raise NoPlace(NO_MIDDLE)
                case "angle":
                    tied = angled(both, joint.reverse, value)
                case "tangent":
                    tied = touching(both, joint.reverse, value)
                case _:
                    tied = aligned(both, joint.reverse, value)
        except NoPlace as error:
            problems.append(Problem(here, str(error)))
            return
        self._result.joints[joint.id] = tied.on
        self._result.ties[joint.id] = tied.tie

    def _side(self, joint: Relationship, side: RelationshipSide, field: str) -> Side:
        if side.at is not None:
            return Side(self._point(side.at, f"{field}/at"))
        if side.between is not None:
            a, b = (
                self._flat(on, f"{field}/between/item {index}")
                for index, on in enumerate(side.between, 1)
            )
            return Side(middle_plane(a, b))
        assert side.on is not None  # `check` made sure
        way, radius = self._way(side.on, f"{field}/on")
        if joint.kind == "tangent" and isinstance(way, Axis):
            if not radius:
                message = f'"{side.on}" isn\'t a round face, so nothing can touch it.'
                raise PickAgain(f"{field}/on", side.on, f"{message} Pick another.")
            if self._is_hole(side.on, f"{field}/on"):
                radius = -radius
        return Side(way, radius)

    def _is_hole(self, on: str, field: str) -> bool:
        """Whether a round face has its material around it."""

        def find(solids: list[NamedSolid]) -> Vector:
            return Vector(1 if is_hollow(self._face(on, field, solids)) else 0, 0, 0)

        return self._look_up(self._memory.spots, on, "hollow", find).X > 0

    def _on_side(
        self, joint: Relationship, number: int, name: str
    ) -> tuple[Choice, ...]:
        """What could be there instead of something that is gone."""
        side, part = joint.sides[number - 1], joint.parts[number - 1]
        wanted: tuple[Wanted, ...] = ("flat", "round", "straight", "circle")
        if side.at is not None:
            points: dict[str, tuple[Wanted, ...]] = {
                "corner": ("corner",),
                "middle": ("straight",),
                "center": ("circle", "flat", "round"),
            }
            wanted = points.get(side.at.kind, ())
        elif side.between is not None:
            wanted = ("flat",)
        elif joint.kind == "tangent":
            wanted = ("round", "flat")
        return tuple(it for it in self._fitting(wanted, name) if it.part == part)

    def seat(self, joint: Joint, here: str) -> None:
        """Find where a joint sits on its parts, or say what is wrong with that."""
        if isinstance(joint, Relationship):
            self.relate(joint, here)
            return
        before = len(self._result.problems)
        # `check` can have found something already. Limits don't matter here.
        fields = tuple(f"{here}/{it}" for it in JOINT_FIELDS)
        is_wrong = any(
            it.where == here or it.where.startswith(fields)
            for it in self._result.problems
        )
        planes: list[Plane] = []
        for number, place in enumerate(joint.places or (), 1):
            field = f"places/item {number}"
            own = joint.parts if joint.places == [place] else (joint.parts[number - 1],)

            def on_own(
                there: str,
                name: str,
                place: JointPlace = place,
                own: tuple[str, ...] = own,
            ) -> tuple[Choice, ...]:
                """What could be there instead of something that is gone."""
                wanted = self._wanted_in(place, there, name)
                return tuple(it for it in self._fitting(wanted, name) if it.part in own)

            if is_wrong:
                texts = strings(place.model_dump(warnings=False), "place")
                names = {it: text for it, key, text in texts if key in GEOMETRY}
                for index, problem in enumerate(self._result.problems):
                    way = problem.where.removeprefix(f"{here}/{field}/")
                    if name := names.get(f"place/{way}"):
                        found = on_own(f"place/{way}", name)
                        changed = replace(problem, choices=found)
                        self._result.problems[index] = changed
                continue
            try:
                planes.append(self._ucs(place))
            except PickAgain as error:
                where = f"{here}/{field}{error.field.removeprefix('place')}"
                choices = on_own(error.field, error.name)
                self._result.problems.append(Problem(where, str(error), choices))
            except (StepError, NoPlace, SketchError, FormulaError) as error:
                problem = Problem(f"{here}/{field}", str(error))
                self._result.problems.append(problem)
            except (RuntimeError, ValueError) as error:  # As in `build`.
                message = f"Open CASCADE couldn't find this place: {error}."
                self._result.problems.append(Problem(f"{here}/{field}", message))
        if isinstance(joint, Revolute) and joint.at and joint.direction:
            at: list[float] = []
            for index, size in enumerate(joint.at, 1):
                try:
                    at.append(self._formulas.length(size))
                except FormulaError as error:
                    problem = Problem(f"{here}/at/item {index}", str(error))
                    if problem not in self._result.problems:
                        self._result.problems.append(problem)
            if len(at) == 3 and not is_wrong:
                most = max(map(abs, joint.direction))  # squaring a huge one is too much
                out = Vector(*(it / most for it in joint.direction)).normalized()
                planes.append(Plane(Vector(*at), across(out), out))
        if not is_wrong and len(self._result.problems) == before:
            self._result.joints[joint.id] = planes[0], planes[-1]

    def _wrong_field(self, here: str, wrong: Wrong) -> Problem:
        where = f"{here}/{wrong.field}"
        if not wrong.lost:
            return Problem(
                where, wrong.why, about=wrong.about and f"{here}/{wrong.about}"
            )
        if maker := self._broken_maker(wrong.lost):  # It may come back by itself.
            message = f'Step "{maker}" has a problem. Fix that first.'
            return Problem(where, message)
        self._choose_later(wrong.field, wrong.lost)
        return Problem(where, wrong.why)

    def _broken_maker(self, name: str) -> str | None:
        """A step that can't be built, and without which nothing has this name: one of
        those in it, or the combine that brings what they made to where it is used."""
        makers = steps_used("on", name)
        if found := next(filter(self._has_problem, makers), None):
            return found
        parts = {self._steps[it].part for it in makers if it in self._steps}
        return next(
            (
                step.id
                for step in self._document.steps
                if not parts.isdisjoint(combined(step)) and self._has_problem(step.id)
            ),
            None,
        )

    def _has_problem(self, step: str, fine: Collection[str] = ()) -> bool:
        """Apart from those in the fields in `fine`."""
        here = f"documents/{self._document.id}/steps/{step}/"
        return any(
            f"{p.where}/".startswith(here) and p.where not in fine
            for p in self._result.problems
        )

    def _add_choices(self, here: str, field: str, name: str) -> None:
        """For what is on something of a step that is gone, or that comes later."""
        for index, problem in enumerate(self._result.problems):
            if problem.where == f"{here}/{field}":
                self._open.append((index, self._index, field, name, None))

    def _choices(self, step: Step, field: str, lost: str) -> tuple[Choice, ...]:
        """What fits in this field instead of a lost name, as things are at this step.
        What is most like it comes first: pieces of it, then others of the same step."""
        only = step.part if isinstance(step, ON_PART) else None
        return self._fitting(self._wanted(step, field, lost), lost, only)

    def _fitting(
        self, wanted: tuple[Wanted, ...], lost: str, only: str | None = None
    ) -> tuple[Choice, ...]:
        """All things of these kinds, on one part or on any."""
        base = lost.partition("[")[0]
        maker = base.partition("/")[0] + "/"
        found: list[tuple[Choice, list[str]]] = []
        for part, there in self._candidates():
            if only is not None and part != only:
                continue
            for what in wanted:
                match what:
                    case "flat" | "round" | "other":
                        faces = {
                            "flat": there.faces,
                            "round": there.round_faces,
                            "other": there.other_faces,
                        }[what]
                        found += [(Choice("face", part, it), all) for it, all in faces]
                    case "straight" | "circle" | "curved":
                        edges = {
                            "straight": there.edges,
                            "circle": there.round_edges,
                            "curved": there.other_edges,
                        }[what]
                        found += [(Choice("edge", part, it), [it]) for it in edges]
                    case "corner":
                        found += [
                            (Choice("corner", part, it), [it]) for it in there.corners
                        ]
        found.sort(
            key=lambda it: (
                base not in it[1],
                not any(name.startswith(maker) for name in it[1]),
            )
        )
        return tuple(choice for choice, _ in found)

    def _wanted(self, step: Step, field: str, lost: str) -> tuple[Wanted, ...]:
        """What kinds of things fit in a field, and are most like what was in it."""
        # An extrude can go up to any face, and a wall can be at any.
        if field in {TARGET, REACH} or isinstance(step, Shell):
            return ("flat", "round", "other")
        if isinstance(step, (Fillet, Chamfer)):
            return ("straight", "circle", "curved")
        if isinstance(step, Thread):
            return ("round",)
        if field in {AXIS, HELIX_AXIS}:
            return ("straight", "round")
        if isinstance(step, Array):
            is_axis = field == ARRAY_AXIS
            return ("straight", "round" if is_axis else "circle", "curved")
        if isinstance(step, Sweep):
            return ("straight", "circle", "curved")
        if isinstance(step, Loft):
            section = next(it for it in step.sections if it.id == field.split("/")[1])
            assert isinstance(section, PointSection)
            return self._wanted_at(section.at, kind_of(self._document, lost))
        if not isinstance(step, MARKERS):
            return ("flat",)
        return self._wanted_in(step.place, field, lost)

    def _wanted_in(
        self,
        place: AnyPlace,
        field: str,
        lost: str,
    ) -> tuple[Wanted, ...]:
        """The same for a field of a place."""
        spot = field.split("/")[1]
        kind = kind_of(self._document, lost)
        edges: tuple[Wanted, ...] = () if kind == "face" else ("straight", "circle")
        if isinstance(place, LeanPlace):
            is_edge = place.face is not None and spot == "on"
            return ("straight",) if is_edge else ("flat",)
        if isinstance(place, TouchingPlace):
            return ("round",)
        if spot == "between" or (
            spot == "on" and isinstance(place, SquareAxis | MeasuredPoint)
        ):
            return ("flat",)
        if ref := _point_in(place, field):
            return self._wanted_at(ref, kind)
        if kind == "edge":
            return edges
        only_straight = spot == "on"
        return (("round",) if only_straight else ("flat", "round")) + edges

    @staticmethod
    def _wanted_at(
        ref: PointRef, kind: Literal["face", "edge"] | None
    ) -> tuple[Wanted, ...]:
        """The same for a point. `kind` is what it was on."""
        match ref.kind:
            case "corner":
                return ("corner",)
            case "middle":
                return ("straight",)
            case "center":
                faces: tuple[Wanted, ...] = () if kind == "edge" else ("flat", "round")
                return faces + (() if kind == "face" else ("circle",))
            case "point":  # Those aren't on a part.
                return ()

    def _candidates(self) -> Iterator[tuple[str, Candidates]]:
        """What there is to pick from on each part, as things are at this step. A copy
        of what this step shapes isn't in it, as neither could be built first."""
        start = self._order.starts[self._number]
        after = (
            self._order.users(start + self._index)
            if self._order.has_copies and self._index < len(self._document.steps)
            else ()
        )
        for part, made in self._made():
            version = self._version(part)
            if after and version and start + version[0] in after:
                continue
            candidates = self._memory.candidates.get(made.key)
            if candidates is None:
                candidates = _find_candidates(self._bench.solid(made))
                self._memory.candidates.put(made.key, candidates)
            yield part, candidates

    def _made(self) -> list[tuple[str, _Made]]:
        """This document's parts, as things are at this step."""
        found = ((id, self._version(id)) for id in self._parts)
        return [(id, version[1]) for id, version in found if version]

    def _version(self, part: str) -> tuple[int, _Made] | None:
        return self._bench.version((self._number, part), self._index)

    def _part(self, id: str) -> _Made | None:
        """One of them."""
        version = self._version(id)
        return version[1] if version else None

    def _carry_out(self, step: Step) -> None:
        match step:
            case Sketch():
                place = self._place(step.on)
                self._result.places[step.id] = place
                outside = self._outside(step, place.plane)
                self._result.places[step.id] = replace(place, outside=outside)
                # A constraint on something that is gone is left out, so this also has
                # to say which of them were found.
                tied = [(it, _spots(fixed)) for it, fixed in outside.items()]
                rules = (*step.dimensions, *step.constraints)
                if any(getattr(rule, "side", None) for rule in rules):
                    tied.append(("axes", tuple(_axes(place.plane))))
                key = key_of(self._text(step), *tied)
                flat = self._solve(step, outside, key)
                self._result.sketches[step.id] = SketchResult(place.plane, flat, step)
                self._bench.sketch_keys[step.id] = key_of(key, plane_key(place.plane))
            case PlaneStep():
                self._result.planes[step.id] = self._plane(step)
            case AxisStep():
                self._result.axes[step.id] = self._axis(step)
            case PointStep():
                self._result.points[step.id] = self._point_step(step)
            case UcsStep():
                self._result.ucs[step.id] = self._ucs(step.place)
            case Extrude():
                stop, stop_key = self._stop(step)
                self._make(step, _Extruding, stop, stop_key)
            case Revolve():
                axis = self._straight(step.axis, AXIS)
                self._make(step, _Revolving, axis, axis_key(axis))
            case Sweep():
                if isinstance(step.path, HelixPath):
                    axis = self._straight(step.path.axis, HELIX_AXIS)
                    self._make(step, _Coiling, axis, axis_key(axis))
                else:
                    pieces, keys = self._path(step.path)
                    self._make(step, _Sweeping, pieces, keys)
            case Loft():
                self._loft(step)
            case Fillet() | Chamfer():
                self._blend(step)
            case Shell():
                self._shell(step)
            case Thread():
                self._thread(step)
            case Combine():
                self._combine(step)
            case Import():
                self._import(step)
            case Mesh():
                self._mesh(step)
            case Insert():
                self._insert(step)
            case Array():
                self._array(step)
            case Mirror():
                self._mirror(step)

    def _text(self, step: Step) -> Key:
        """Stands for all that a step says, and what each variable in it comes to."""
        # What people call a step, how they describe it and how the list shows it change
        # nothing. Where the label of a dimension is doesn't either.
        left_out: dict[str, Any] = dict.fromkeys(("name", "description", "group"), True)
        if isinstance(step, Sketch):
            left_out["part"] = True
            left_out["dimensions"] = {"__all__": {"label"}}
        text = step.model_dump_json(exclude=left_out, warnings=False).encode()
        names = self._memory.names.get(key_of(text))
        if names is None:
            said = step.model_dump(exclude=left_out, warnings=False)
            # Any text can be a formula, so this doesn't need to know which are.
            texts = [it for _, _, it in strings(said)]
            tokens = (token["name"] for it in texts for token in TOKEN.finditer(it))
            names = tuple(sorted({name for name in tokens if name}))
            self._memory.names.put(key_of(text), names)
        return key_of(text, self._formulas.values(names))

    def _solve(self, sketch: Sketch, outside: Outside, key: Key) -> FlatSketch:
        flat = self._memory.flat.get(key)
        if flat is None:
            try:
                solved = solve(with_outside(sketch, outside), self._formulas)
                places = {id: complex(*at) for id, at in solved.points.items()}
                alike = keep_mirrored(lined_up(sketch, solved), places)
                flat = FlatSketch(alike, inside(solved))
            except (SketchError, FormulaError) as error:
                _raise_if_too_deep(error)
                flat = Refused(str(error))
            self._memory.flat.put(key, flat)
        if isinstance(flat, Refused):
            raise StepError(flat.why)
        return flat

    def _look_up[T](
        self,
        shelf: Shelf[T],
        on: str,
        more: Plain,
        find: Callable[[list[NamedSolid]], T],
    ) -> T:
        """Find something by the name of a face or edge, on any part.

        Every name says which step made the thing, so only parts with that step can have
        it. If it isn't there, all of them are searched, to say what there is instead.
        `more` is whatever else `find` depends on.
        """
        steps = set(steps_used("on", on.removesuffix(WHOLE)))
        near = [made for _, made in self._made() if steps & made.steps]
        key = key_of(on, more, tuple(made.key for made in near))
        found = shelf.get(key)
        if found is None:
            try:
                found = find([self._bench.solid(made) for made in near])
            except StepError:
                return find([self._bench.solid(made) for _, made in self._made()])
            shelf.put(key, found)
        return found

    def _outside(self, sketch: Sketch, plane: Plane) -> dict[str, Fixed]:
        """What the sketch is tied to outside it. A constraint or dimension on something
        that is gone is a problem, but the sketch is still built without it."""
        found: dict[str, Fixed] = {}
        here = f"documents/{self._document.id}/steps/{sketch.id}"
        rules = [("constraints", rule) for rule in sketch.constraints]
        rules += [("dimensions", rule) for rule in sketch.dimensions]
        quarters = _quarters_in(sketch)
        for kind, rule in rules:
            where = f"{here}/{kind}/{rule.id}"
            for name in sorted(goes_outside(rule)):
                # `check` already said so if the step that makes it isn't there.
                if any(p.where.startswith(f"{where}/") for p in self._result.problems):
                    continue
                try:
                    seen = self._seen_from(plane, name, quarters.get(name))
                except StepError as error:
                    self._result.problems.append(Problem(where, str(error)))
                    continue
                if wrong := why_not_endless(rule, {name: seen}):
                    self._result.problems.append(Problem(where, wrong))
                    continue
                if rule.kind == "projected":
                    shape = next(it for it in sketch.shapes if it.id == rule.items[0])
                    seen = seen_as(shape, seen)
                    if not fits(shape, seen):
                        self._result.problems.append(Problem(where, NOT_ALIKE))
                        continue
                    # Once a piece is trimmed off, it is only on the line of the edge.
                    with suppress(StepError):
                        plain = name.removesuffix(WHOLE)
                        along = replace(
                            self._seen_from(plane, plain), axes=_axes(plane)
                        )
                        found.setdefault(plain, along)
                found[name] = replace(seen, axes=_axes(plane))
        return found

    def _seen_from(self, plane: Plane, name: str, among: Among | None = None) -> Fixed:
        """`among` is for a quarter that the sketch has already."""
        plain = name.removesuffix(WHOLE)
        if (told := read_quarter(plain)) and not among:
            among = Among(told.edge, (told.toward,), 0)
        if among and plain == name:
            message = f"{name} is part of a tilted circle, and that can only be "
            raise StepError(f"{message}projected. Project it, and use what that gives.")
        id, _, item = (among.edge if among else plain).partition("/")
        which: Plain = (among.towards, among.at) if among else None
        more: Plain = plane_key(plane), which
        if isinstance(source := self._steps.get(id), Sketch):
            self._solved(id)  # Its key is only from this build if it was solved in it.
            key = key_of(name, more, self._bench.sketch_keys[id])
            seen = self._memory.outside.get(key)
            if seen is None:
                is_whole = name.endswith(WHOLE)
                seen = self._drawn_as(plane, source.id, item, is_whole, among)
                self._memory.outside.put(key, seen)
            return seen
        if isinstance(source, MARKERS):
            if name.endswith(WHOLE):
                raise StepError(_why_not_whole(source))
            return self._marker_as(plane, source)
        return self._look_up(
            self._memory.outside,
            name,
            more,
            lambda solids: self._find_outside(plane, name, solids, among),
        )

    def _marker_as(self, plane: Plane, step: Marker) -> Fixed:
        """What a plane, axis, point or UCS is to a sketch on this plane."""
        on = f"{step.id}/{step.kind}"
        match step:
            case PlaneStep():
                other = self._made_by(on, self._result.planes)
                seen = seen_as_plane(plane, other)
                if isinstance(seen, str):
                    raise StepError(f"{seen} Remove this, or tie it to something else.")
                return seen
            case AxisStep():
                return seen_as_axis(plane, self._made_by(on, self._result.axes))
            case PointStep():
                at = self._made_by(on, self._result.points)
            case UcsStep():
                at = self._made_by(on, self._result.ucs).origin
        return seen_as_point(plane, at)

    def _drawn_as(
        self,
        plane: Plane,
        id: str,
        item: str,
        is_whole: bool,
        among: Among | None = None,
    ) -> Fixed:
        """What a point or shape of an earlier sketch is to one on this plane. The
        same as an edge that is just as long, so it goes by one."""
        sketch = self._solved(id)
        name = f"{id}/{item}"
        if at := sketch.solved.points.get(item):
            if is_whole:
                raise StepError(f"{name} is a point. {NOT_A_POINT}")
            return seen_as_point(plane, lifted(sketch.plane, at, 0))
        try:
            edge = edge_drawn(sketch, item)
        except SketchError as error:
            message = f'In sketch "{id}": {error} Fix that first.'
            raise StepError(message) from error
        if is_whole:
            return _whole(plane, edge, among)
        shape = next(it for it in sketch.flat.source.shapes if it.id == item)
        if fixed := seen_from(plane, edge):
            return fixed
        if isinstance(shape, Curve | Conic):
            message = f"{name} is a curve, and those can only be projected. Project "
            raise StepError(f"{message}it, and use what that gives.")
        raise StepError(
            "A sketch can be tied to a straight line of another one that runs along "
            "it or goes through it, or to a circle or arc that lies flat in it "
            "or stands straight up from it."
        )

    def _find_outside(
        self,
        plane: Plane,
        name: str,
        solids: list[NamedSolid],
        among: Among | None = None,
    ) -> Fixed:
        is_whole = name.endswith(WHOLE)
        name = name.removesuffix(WHOLE)
        side = read_side(name)
        name = among.edge if among else name
        is_face = kind_of(self._document, name) == "face"
        try:
            if side:
                stretches = side_line(plane, find_face(side.face, solids), side)
                if is_whole and len(stretches) > 1:
                    raise StepError(f"{IN_PIECES} Delete this, and use one of those.")
                return seen_as_side(plane, stretches)
            if is_corner(name):
                if is_whole:
                    raise StepError(f"{name} is a corner. {NOT_A_POINT}")
                return seen_as_point(plane, Vector(find_corner(name, solids)))
            if is_face and is_whole:
                raise StepError("Only an edge can be projected, and this is a face.")
            if is_whole:
                return _whole(plane, find_edge(name, solids)[0], among)
            if is_face:
                fixed = seen_as_face(plane, find_face(name, solids))
            else:
                fixed = seen_from(plane, find_edge(name, solids)[0])
        except NoSide as error:
            message = f"{error} Remove this, or tie it to something else."
            raise StepError(message) from error
        except NameLost as error:
            if step := self._broken_maker(name):
                message = f'Step "{step}" has a problem. Fix that first.'
                raise StepError(message) from error
            message = f"What this is tied to can't be found: {error} Remove this, or "
            raise StepError(f"{message}tie it to something else.") from error
        if fixed is None and is_face:
            message = (
                "A sketch can be tied to a flat or round face that stands straight "
            )
            raise StepError(f"{message}up from it.")
        if fixed is None:
            message = (
                "A sketch can be tied to a straight edge that lies along it or goes "
            )
            raise StepError(
                f"{message}through it, or a round one that lies flat in it or "
                "stands straight up from it."
            )
        return fixed

    def _place(self, on: str) -> SketchPlace:
        if on in PLANES:
            return SketchPlace(PLANES[on])
        if is_plane(on):
            made = self._result.ucs if on.endswith("/ucs") else self._result.planes
            return SketchPlace(self._made_by(on, made))

        def find(solids: list[NamedSolid]) -> SketchPlace:
            place = place_on(self._face(on, "on", solids))
            if place is None:
                message = f"\"{on}\" isn't flat, so it can't hold a sketch."
                raise PickAgain("on", on, message)
            return place

        return self._look_up(self._memory.places, on, None, find)

    def _face(self, on: str, field: str, solids: list[NamedSolid]) -> Face:
        try:
            return find_face(on, solids)
        except NameLost as error:
            raise self._lost(on, field, error) from error

    def _lost(self, on: str, field: str, error: NameLost) -> StepError:
        # Picking another one is no help if this one comes back by itself.
        if step := self._broken_maker(on):
            return StepError(f'Step "{step}" has a problem. Fix that first.')
        return PickAgain(field, on, str(error))

    def _made_by[T](self, on: str, made: Mapping[str, T]) -> T:
        """The reference geometry that an earlier step made."""
        id = on.partition("/")[0]
        if id not in made:
            called = CALLED[self._steps[id].kind]
            called = called[0].upper() + called[1:]
            raise StepError(f'{called} "{id}" has a problem. Fix that first.')
        return made[id]

    def _plane(self, step: PlaneStep) -> Plane:
        match place := step.place:
            case LeanPlace():
                base = self._base(place.on, place.face)
                leans = [
                    self._formulas.angle(it) for it in (place.toward_x, place.toward_y)
                ]
                if wrong := lean_problem(*leans):
                    raise StepError(wrong)
                offset = self._formulas.length(place.offset)
                return leaning(base, self._at(place.at), leans[0], leans[1], offset)
            case MiddlePlace():
                return middle_plane(*self._between(place.between))
            case ThroughPlace():
                a, b, c = self._points(place)
                return plane_through(a, b, c)
            case SquarePlace():
                axis = self._straight(place.on, "place/on")
                return square_plane(axis, self._point(place.through, "place/through"))
            case TouchingPlace():
                way, radius = self._way(place.on, "place/on")
                if isinstance(way, Plane):
                    message = f"\"{place.on}\" isn't round, so this can't touch it."
                    raise PickAgain("place/on", place.on, message)
                return touching_plane(way, radius, self._formulas.angle(place.angle))

    def _axis(self, step: AxisStep) -> Axis:
        match place := step.place:
            case AlongAxis():
                axis = self._straight(place.on, "place/on")
            case ThroughAxis():
                a, b = self._points(place)
                axis = axis_through(a, b)
            case SquareAxis():
                at = self._point(place.through, "place/through")
                axis = Axis(at, self._flat(place.on, "place/on").z_dir)
            case MeetingAxis():
                axis = meeting(*self._between(place.between))
        if place.reverse:
            axis = Axis(axis.position, axis.direction * -1)
        return axis

    def _point_step(self, step: PointStep) -> Vector:
        match place := step.place:
            case PointRef():
                return self._point(place, "place")
            case MeasuredPoint():
                flat = self._flat(place.on, "place/on")
                offset = self._formulas.length(place.offset)
                return lifted(flat, self._at(place.at), offset)
            case MeetingPoint():
                axis = self._straight(place.on, "place/on")
                return crossing(axis, self._way(place.through, "place/through")[0])

    def _ucs(self, place: UcsPlace | JointPlace) -> Plane:
        x, y, z = (self._formulas.length(it) for it in place.offset or (0, 0, 0))
        middle = None
        if place.at is not None:
            at = self._point(place.at, "place/at")
        else:
            assert isinstance(place, JointPlace) and place.between  # `check` made sure
            a, b = self._between(place.between)
            middle = middle_plane(a, b)
            first, second = (  # The origin of a plane on a face can be beside it.
                self._point(PointRef(kind="center", on=on), "place/between")
                for on in place.between
            )
            at = (first + second) * 0.5
            at -= middle.z_dir * (at - middle.origin).dot(middle.z_dir)
        return coordinate_system(
            at,
            self._way(place.z, "place/z")[0] if place.z else middle,
            self._way(place.x, "place/x")[0] if place.x else None,
            place.reverse,
            self._formulas.angle(place.turn),
            (x, y, z),
        )

    def _at(self, at: tuple[float | str, float | str] | None) -> tuple[float, float]:
        across, up = at or (0, 0)
        return self._formulas.length(across), self._formulas.length(up)

    def _between(self, between: tuple[str, str]) -> tuple[Plane, Plane]:
        a, b = between
        return (
            self._flat(a, "place/between/item 1"),
            self._flat(b, "place/between/item 2"),
        )

    def _points(self, place: ThroughPlace | ThroughAxis) -> list[Vector]:
        return [
            self._point(ref, f"place/through/item {index}")
            for index, ref in enumerate(place.through, 1)
        ]

    def _flat(self, on: str, field: str) -> Plane:
        way, _ = self._way(on, field)
        if isinstance(way, Axis):
            raise PickAgain(field, on, f'"{on}" isn\'t flat. Pick a flat face.')
        return way

    def _straight(self, on: str, field: str) -> Axis:
        if on.endswith("/ucs"):  # Its z, though anywhere else it counts as flat.
            plane = self._way(on, field)[0]
            assert isinstance(plane, Plane)
            return Axis(plane.origin, plane.z_dir)
        way, _ = self._way(on, field)
        if isinstance(way, Plane):
            message = f'"{on}" is flat, so it gives no line. Pick an edge or a round'
            raise PickAgain(field, on, f"{message} face.")
        return way

    def _way(self, on: str, field: str) -> tuple[Plane | Axis, float]:
        """Anything with a direction: a plane if it is flat, or else a line, and the
        radius if it is round."""
        id, _, item = on.partition("/")
        source = self._steps.get(id)
        if on in AXES:
            return AXES[on], 0
        if is_plane(on):
            return self._place(on).plane, 0
        if isinstance(source, AxisStep):
            return self._made_by(on, self._result.axes), 0
        if isinstance(source, Sketch):
            sketch = self._solved(id)
            shape = next(shape for shape in source.shapes if shape.id == item)
            if isinstance(shape, Arc | Circle):
                at = lifted(sketch.plane, sketch.solved.points[shape.center], 0)
                return Axis(at, sketch.plane.z_dir), 0
            start, end = self._ends(source, sketch, item)
            if (end - start).length <= 1e-9:
                raise StepError(f'"{on}" has no length, so it points nowhere.')
            return Axis((start + end) * 0.5, end - start), 0

        def find(solids: list[NamedSolid]) -> tuple[Plane | Axis, float]:
            if kind_of(self._document, on) == "edge":
                try:
                    edge, _ = find_edge(on, solids)
                except NameLost as error:
                    raise self._lost(on, field, error) from error
                if axis := edge_axis(edge):
                    return axis, 0
                message = f'"{on}" is neither straight nor round. Pick another.'
                raise PickAgain(field, on, message)
            face = self._face(on, field, solids)
            if way := face_plane(face) or round_axis(face):
                return way, face.radius or 0
            message = f'"{on}" is neither flat nor part of a cylinder. Pick another.'
            raise PickAgain(field, on, message)

        return self._look_up(self._memory.ways, on, None, find)

    def _point(self, ref: PointRef, field: str) -> Vector:
        on, field = ref.on, f"{field}/on"
        id, _, item = on.partition("/")
        source = self._steps.get(id)
        if on == "origin":
            return Vector(0, 0, 0)
        if is_plane(on):
            return self._place(on).plane.origin
        if isinstance(source, PointStep):
            return self._made_by(on, self._result.points)
        if isinstance(source, Sketch):
            sketch = self._solved(id)
            if ref.kind == "point":
                return lifted(sketch.plane, sketch.solved.points[item], 0)
            if ref.kind == "center":
                axis = self._way(on, field)[0]
                assert isinstance(axis, Axis)
                return axis.position
            start, end = self._ends(source, sketch, item)
            return (start + end) * 0.5

        def find(solids: list[NamedSolid]) -> Vector:
            try:
                if ref.kind == "corner":
                    return Vector(find_corner(on, solids))
                if kind_of(self._document, on) == "edge":
                    edge, _ = find_edge(on, solids)
                    found = (edge_middle if ref.kind == "middle" else edge_center)(edge)
                else:
                    found = face_center(find_face(on, solids))
            except NameLost as error:
                raise self._lost(on, field, error) from error
            if found is None:
                raise PickAgain(field, on, f'"{on}" has no {ref.kind}. Pick another.')
            return found

        return self._look_up(self._memory.spots, on, ref.kind, find)

    def _solved(self, id: str) -> SketchResult:
        sketch = self._result.sketches.get(id)
        if sketch is None:
            raise StepError(f'Sketch "{id}" has a problem. Fix that first.')
        return sketch

    def _ends(
        self, source: Sketch, sketch: SketchResult, item: str
    ) -> tuple[Vector, Vector]:
        line = next(shape for shape in source.shapes if shape.id == item)
        assert isinstance(line, Line)  # `check` made sure
        points = sketch.solved.points
        start, end = points[line.start], points[line.end]
        return lifted(sketch.plane, start, 0), lifted(sketch.plane, end, 0)

    def _base(self, on: str, side: str | None) -> Plane:
        """What a leaning plane is measured from, and which way its x and y go."""
        id, _, item = on.partition("/")
        source = self._steps.get(id)
        if is_plane(on):
            return self._place(on).plane
        if isinstance(source, Sketch):
            sketch = self._solved(id)
            line = next(shape for shape in source.shapes if shape.id == item)
            assert isinstance(line, Line)  # `check` made sure
            points = sketch.solved.points
            plane = line_plane(sketch.plane, points[line.start], points[line.end])
            if plane is None:
                raise StepError(f'"{on}" has no length, so it points nowhere.')
            return plane
        return self._look_up(
            self._memory.bases,
            on,
            side,
            lambda solids: self._leaned_on(on, side, solids),
        )

    def _leaned_on(self, on: str, side: str | None, solids: list[NamedSolid]) -> Plane:
        """The same, on a flat face, or on an edge with a face beside it."""
        field = "place/on"
        if side is None:
            plane = face_plane(self._face(on, field, solids))
            if plane is None:
                message = f'"{on}" isn\'t flat, so no plane can lean from it.'
                raise PickAgain(field, on, message)
            return plane
        try:
            edge, faces = find_edge(on, solids)
        except NameLost as error:
            raise self._lost(on, field, error) from error
        try:
            face = faces[find("face", side, faces)].shape
        except NameLost as error:
            names = " and ".join(face.name for face in faces)
            message = f'"{side}" isn\'t beside this edge. It lies between {names}.'
            among = [face.name for face in faces]
            raise PickAgain("place/face", side, message, among) from error
        plane = edge_plane(edge, face)
        if plane is None:
            message = "A plane can only lean from a straight edge of a flat face."
            raise PickAgain(field, on, message)
        return plane

    def _path(self, path: AlongPath) -> tuple[list[Piece], Plain]:
        """The lines and curves of a path, and what those are made from."""
        return self._pieces_of(path.items, "path/items")

    def _pieces_of(
        self, items: Sequence[PathItem], where: str
    ) -> tuple[list[Piece], Plain]:
        pieces: list[Piece] = []
        keys: list[Plain] = []
        for item in items:
            on = item.on
            id, _, name = on.partition("/")
            source = self._steps.get(id)
            if isinstance(source, Sketch):
                sketch = self._solved(id)
                shape = read_shapes(source, sketch.solved, guides=True)[name]
                pieces.append(Piece.of_shape(item.id, on, shape, sketch.plane))
                keys.append((item.id, on, self._bench.sketch_keys[id]))
                continue

            field = f"{where}/{item.id}/on"
            edge = self._look_up(
                self._memory.edges,
                on,
                None,
                lambda solids, on=on, field=field: self._whole_edge(on, field, solids),
            )
            pieces.append(Piece.of_edge(item.id, on, edge))
            steps = set(steps_used("on", on))
            near = tuple(made.key for _, made in self._made() if steps & made.steps)
            keys.append((item.id, on, near))
        return pieces, tuple(keys)

    def _whole_edge(self, on: str, field: str, solids: list[NamedSolid]) -> Edge:
        try:
            edge, _ = find_edge(on, solids)
        except NameLost as error:
            raise self._lost(on, field, error) from error
        return own_edge(edge)

    def _make[S: FromSketch, G](
        self, step: S, make: "type[_Making[S, G]]", given: G, given_key: Plain
    ) -> None:
        """Make something solid from areas of a sketch. `given` is what else it needs
        from outside, and `given_key` stands for all of that."""
        sketch = self._steps[step.sketch]
        result = self._result.sketches.get(step.sketch)
        if not isinstance(sketch, Sketch) or result is None:
            raise StepError(f'Sketch "{step.sketch}" has a problem. Fix that first.')
        before = self._part(step.part)
        if before is None and step.operation != "new":
            message = f'Part "{step.part}" wasn\'t made. Fix the step that makes it.'
            raise StepError(message)

        making = make(step, sketch, result, self._formulas, given)
        texts = self._text(step), self._text(sketch)
        on = self._bench.sketch_keys[step.sketch]
        key = key_of(*texts, on, before.key if before else None, given_key)
        refused = self._change(step, key, before, making.build)
        if not refused:
            own = key_of(*texts, on, given_key)
            self._shaped[step.id] = _Shaped(making, own, before)
        if refused and refused.field == TARGET:
            assert isinstance(step, Extrude)
            assert isinstance(step.extent, FaceExtent)
            raise PickAgain(TARGET, step.extent.face, refused.why)
        if refused and refused.field == AXIS:
            if isinstance(step, Sweep):
                assert isinstance(step.path, HelixPath)
                raise PickAgain(HELIX_AXIS, step.path.axis, refused.why)
            assert isinstance(step, Revolve)
            raise PickAgain(AXIS, step.axis, refused.why)
        if refused and refused.wrong:
            raise WrongFields(refused.wrong)
        if refused:
            raise (AreaLost if refused.field == "areas" else StepError)(refused.why)

    def _loft(self, step: Loft) -> None:
        drawn: dict[str, SketchResult] = {}
        points: dict[str, Vector] = {}
        keys: list[Plain] = []
        wrong: list[Wrong] = []
        for section in step.sections:
            here = f"sections/{section.id}"
            if isinstance(section, PointSection):
                points[section.id] = at = self._point(section.at, f"{here}/at")
                keys.append(tuple(at))
            elif result := self._result.sketches.get(section.sketch):
                drawn[section.id] = result
                sketch = result.source
                on = self._bench.sketch_keys[section.sketch]
                # Refusals have its name.
                keys.append((sketch.name, self._text(sketch), on))
            else:
                message = f'Sketch "{section.sketch}" has a problem. Fix that first.'
                wrong.append(Wrong(here, message))
        if wrong:
            raise WrongFields(wrong)
        met = key_of(self._text(step), tuple(keys))
        lofting = _Lofting(step, drawn, points, self._memory.meeting, met)
        self._result.lofts[step.id] = lofting
        before = self._part(step.part)
        if before is None and step.operation != "new":
            message = f'Part "{step.part}" wasn\'t made. Fix the step that makes it.'
            raise StepError(message)
        key = key_of(self._text(step), before.key if before else None, tuple(keys))
        refused = self._change(step, key, before, lofting.build)
        if not refused:
            self._shaped[step.id] = _Shaped(lofting, met, before)
        if refused and refused.wrong:
            raise WrongFields(refused.wrong)
        if refused:
            raise StepError(refused.why)

    def _blend(self, step: Fillet | Chamfer) -> None:
        before = self._part(step.part)
        if before is None:
            message = f'Part "{step.part}" wasn\'t made. Fix the step that makes it.'
            raise StepError(message)
        # The key of the part stands for the arrays on it as well.
        key = key_of(self._text(step), before.key)
        arrays = tuple(self._arrays_before(self._index, before))
        blending = _Blending(
            *(step, self._formulas, self._keep_going),
            lambda: self._bench.stumble(step.id),
            arrays,
            None if self._bench.is_trial else self._earlier_at,
            INCH if self._bench.file.unit == "in" else 1,
            self._bench.behind(before, step.kind),
        )
        refused = self._change(
            *(step, key, before, blending.build),
            more=lambda: self._all_before(key),
            # The part of a twin has what is known about it with it.
            on_twin=lambda _: replace(blending, behind=None, earlier_at=None).build,
        )
        if refused:
            raise WrongFields(refused.wrong)

    def _all_before(self, key: Key) -> Key:
        """For why a step fails. That can come from trying other steps in another way,
        and it can have their names in it."""
        steps = self._document.steps[: self._index]
        return key_of(
            *(key, "why", self._bench.file.unit),
            tuple((step.name, self._text(step)) for step in steps),
            tuple(made.key for _, made in self._made()),
        )

    def _earlier_at(self, failed: "_Failed") -> "list[_EarlierBlend]":
        """The fillets and chamfers that end beside an edge, the last one first."""
        ends = set(failed.edge.vertices())
        steps: set[str] = set()
        for face, names in failed.part.names.items():
            if ends.isdisjoint(face.vertices()) or failed.edge in face.edges():
                continue
            steps |= {name.partition("/")[0] for name in names}
        until = monotonic() + TRYING
        return [
            _EarlierBlend(self, at, step, failed, until)
            for at, step in reversed([*enumerate(self._document.steps[: self._index])])
            if isinstance(step, (Fillet, Chamfer))
            and step.id in steps
            and step.part == failed.step.part
        ]

    def steps_until(self, id: str) -> list[Step]:
        """Those that come before this one."""
        return self._document.steps[: self._places[id]]

    def before(self, part: str, at: int) -> NamedSolid | None:
        """A part as it is right before the step at this place in the list."""
        version = self._bench.version((self._number, part), at)
        return self._bench.solid(version[1]) if version else None

    def works_with(self, news: Sequence[Step], until: float) -> bool | None:
        """Whether these steps work, in place of all up to here. None if that takes too
        long."""
        file, home = self._bench.file, self._document
        old = home.steps[: self._index + 1]
        steps = [*news, *home.steps[self._index + 1 :]]
        document = home.model_copy(update={"steps": steps})
        documents = [document if it is home else it for it in file.documents]
        changed = file.model_copy(update={"documents": documents})
        here = f"documents/{home.id}/steps/"
        own = {step.id for step in news}

        def wrong(problems: Iterable[Problem]) -> set[str]:
            found = {it.spot for it in problems if it.where.startswith(here)}
            return {it for it in found if it.removeprefix(here).split("/")[0] in own}

        known = wrong(self._result.problems)
        problems = check(changed)
        if wrong(problems) - known:
            return False
        part = old[-1].part
        last = next(it for it in reversed(news) if it.part == part)
        ending = _Ending(None, (home.id, last.id), 0)
        try:
            built = _rebuild(
                *(changed, lambda: self._is_outdated() or monotonic() > until),
                *(self._memory, problems, self._bench.imports, ending),
                lambda _: None,
                is_trial=True,
            )
        except Outdated:
            self._keep_going()
            return None
        except _Astray:
            return False
        news_of_it = wrong(built.problems) - known
        was_stopped = any(
            it.spot in news_of_it and it.message == TOO_BUSY for it in built.problems
        )
        return None if was_stopped else not news_of_it

    def _shell(self, step: Shell) -> None:
        before = self._part(step.part)
        if before is None:
            message = f'Part "{step.part}" wasn\'t made. Fix the step that makes it.'
            raise StepError(message)
        key = key_of(self._text(step), before.key)
        hollowing = _Hollowing(step, self._formulas, self._keep_going)
        refused = self._change(step, key, before, hollowing.build)
        if refused:
            raise WrongFields(refused.wrong)

    def _thread(self, step: Thread) -> None:
        """Mark a round face. The solid stays the same, so there is nothing to build,
        only to look up where that face is."""
        before = self._part(step.part)
        if before is None:
            message = f'Part "{step.part}" wasn\'t made. Fix the step that makes it.'
            raise StepError(message)
        face = self._round(before, step.face)
        if isinstance(face, Refused):
            message = (
                f"{face.why} Pick a round one, such as the side of a rod or a hole."
            )
            raise PickAgain("face", step.face, message)
        wrong: list[Wrong] = []
        if step.size is not None:
            pitch, width = COMMON[step.size].pitch, 2 * face.radius
            if not COMMON[step.size].fits(width, face.is_hole):
                what = "hole" if face.is_hole else "face"
                message = f"{step.size} doesn't fit this {what}, which is "
                message += f"{round(width, 3):g} mm wide. "
                fitting = sizes_for(width, face.is_hole)
                message += (
                    f"{' and '.join(fitting)} {'does' if len(fitting) == 1 else 'do'}."
                    if fitting
                    else "No common size does, so give the pitch instead."
                )
                wrong.append(Wrong("size", message))
        else:
            assert step.pitch is not None  # `check` made sure
            pitch = self._formulas.length(step.pitch)
            if pitch <= 0:
                wrong.append(Wrong("pitch", "The pitch has to be more than 0."))
        mark = Mark(
            **{it.name: getattr(face, it.name) for it in fields(Round)},
            step=step.id,
            face=step.face,
            pitch=pitch,
            size=step.size,
            is_left=step.left_handed,
        )
        if step.reach:
            if not self._starts(step, before, step.reach.face):
                mark = turned_round(mark)
            length = self._formulas.length(step.reach.distance)
            if length <= 0:
                message = "The length has to be more than 0."
                wrong.append(Wrong("reach/distance", message))
            elif length > face.length + 1e-6:
                message = f"This face is only {round(face.length, 3):g} mm long."
                wrong.append(Wrong("reach/distance", f"{message} Make this shorter."))
            mark = replace(mark, length=min(length, face.length), is_whole=False)
        if not wrong and (
            other := next((it for it in before.marks if mark.shared(it)), None)
        ):
            named = self._steps.get(other.step)
            by = f' from "{named.name}"' if named else ""
            message = f"There is a thread on this face already{by}. Pick another face, "
            wrong.append(Wrong("face", f"{message}or delete one of the two."))
        if wrong:
            raise WrongFields(wrong)
        marks = [mark]
        for array in self._arrays_before(self._index, before):
            marks += self._on_copies(marks, array, before)
        made = replace(before, marks=add_marks(before.marks, marks))
        self._bench.versions[self._number, step.part].append((self._index, made))

    def _round(self, part: _Made, name: str) -> Round | Refused:
        """Where a round face of a part is, or why there is none. Raises `StepError` if
        the face isn't there."""
        key = key_of("round", part.key, name)
        found = self._memory.rounds.get(key)
        if found is None:
            face = self._face(name, "face", [self._bench.solid(part)])
            found = Round.of(face) or Refused(f'"{name}" isn\'t a round face.')
            self._memory.rounds.put(key, found)
        return found

    def _starts(self, step: Thread, part: _Made, name: str) -> bool:
        """Whether a face touches the start of the one that has the thread, or else its
        end."""
        key = key_of("starts", part.key, step.face, name)
        if (found := self._memory.starts.get(key)) is None:
            solid = self._bench.solid(part)
            own = self._face(step.face, "face", [solid])
            other = self._face(name, REACH, [solid])
            there = Round.of(own)
            assert there
            shapes = find_shapes(solid)
            mine = {at for at, it in enumerate(shapes.faces) if it.shape == own}
            ends: dict[int, bool] = {}
            for at, _it in enumerate(shapes.faces):
                if at in mine:
                    continue
                shared = [
                    edge.shape
                    for edge in shapes.edges
                    if at in edge.faces and not mine.isdisjoint(edge.faces)
                ]
                if (is_start := end_at(there, shared)) is not None:
                    ends[at] = is_start
            picked = next(
                (at for at, it in enumerate(shapes.faces) if it.shape == other), None
            )
            if picked not in ends:
                message = f'"{name}" isn\'t at an end of the round face. Pick the face '
                message += "that the thread starts at."
                among = [shapes.faces[at].name for at in ends]
                raise PickAgain(REACH, name, message, among)
            found = ends[picked]
            self._memory.starts.put(key, found)
        return found

    def _on_copies(self, marks: Iterable[Mark], array: Laid, part: _Made) -> list[Mark]:
        """The threads on what an array or a mirror repeats, as they are on its copies.
        `part` has those copies."""
        found: list[Mark] = []
        for mark in marks:
            for copy, placing in zip(array.copies, array.placings, strict=True):
                name = renamed(mark.face, array.inside, array.id, copy)
                if name is None:
                    continue
                there = replace(mark.moved(placing), face=name)
                if mark.is_whole:
                    # The face can be longer there, as a hole through a thicker part is.
                    with suppress(StepError):
                        face = self._round(part, name)
                        if isinstance(face, Round) and there.shared(face):
                            there = there.along(face)
                found.append(there)
        return found

    def _combine(self, step: Combine) -> None:
        named = {part.id: part.name for part in self._document.parts}
        before = self._part(step.part)
        if before is None:
            message = f'Part "{step.part}" wasn\'t made. Fix the step that makes it.'
            raise StepError(message)
        found = [self._part(id) for id in combined(step)]
        wrong = [
            Wrong(f"others/item {number}/part", f"{named[id]} wasn't made. {FIX_MAKER}")
            for number, (id, made) in enumerate(
                zip(combined(step), found, strict=True), 1
            )
            if made is None
        ]
        if wrong:
            raise WrongFields(wrong)
        others = [made for made in found if made]
        given = _given_names(self._document) if step.keep else frozenset[str]()
        key = key_of(
            self._text(step),
            before.key,
            tuple(it.key for it in others),
            tuple(named[id] for id in combined(step)),  # Refusals have them.
            tuple(sorted(given)),
        )

        def build(
            part: NamedSolid | None, others: Sequence[_Made] = others
        ) -> NamedSolid:
            assert part
            used: list[Other] = []
            for other, made in zip(step.others, others, strict=True):
                solid = self._bench.solid(made)
                if step.keep:
                    solid = called_from(solid, step.id, given)
                used.append(Other(named[other.part], solid, Placing.of(other.place)))
            try:
                return combine_parts(
                    step.operation,
                    part,
                    used,
                    keep_lines=step.keep_lines,
                    keep_going=self._keep_going,
                )
            except NotCombined as error:
                where = f"others/item {error.other + 1}/part"
                raise WrongFields([Wrong(where, str(error))]) from error

        brought = frozenset[str]().union(*(it.steps for it in others if not step.keep))
        marks = [
            replace(
                mark.moved(Placing.of(other.place)),
                face=from_other(step.id, mark.face) if step.keep else mark.face,
            )
            for other, made in zip(step.others, others, strict=True)
            for mark in made.marks
        ]
        refused = self._change(
            *(step, key, before, build, brought, marks),
            on_twin=lambda kind: partial(
                build, others=[it.without(kind) for it in others]
            ),
            also=others,
        )
        if refused:
            raise WrongFields(refused.wrong)
        if not step.keep:
            for id in combined(step):
                self._bench.versions[self._number, id].append((self._index, None))

    def _import(self, step: Import) -> None:
        try:
            # What came of it isn't remembered here, as the file can come back.
            contents = READER.contents(step.file, self._bench.imports, self._keep_going)
        except NotImported as error:
            raise WrongFields([Wrong("file", str(error))]) from error
        solid = contents.solid(step.solid)
        if solid is None:
            there = instead(step.solid, [it.solid for it in contents.solids])
            message = f'There is no "{step.solid}" in this file any more. {there}'
            raise WrongFields([Wrong("solid", f"{message} Pick one.")])
        key = key_of(self._text(step), contents.sha256)
        self._change(step, key, None, lambda _: solid.named(step.id, self._keep_going))

    def _mesh(self, step: Mesh) -> None:
        files = self._bench.imports
        try:
            contents = MESH_READER.contents(step.file, files, self._keep_going)
        except NotImported as error:
            raise WrongFields([Wrong("file", str(error))]) from error
        self._put_mesh(step, contents.in_unit(step.unit))

    def _put_mesh(self, step: Mesh | Insert, mesh: TriangleMesh) -> None:
        """No other step can change it, so there is nothing to remember here."""
        made = PartMesh(step.id, mesh)
        self._bench.meshes[step.part] = self._result.meshes[step.part] = made

    def _insert(self, step: Insert) -> None:
        if mesh := self._bench.meshes.get(step.original):
            self._put_mesh(step, mesh.mesh)
            return
        home = self._homes[step.original]  # `check` made sure
        flip, plane = self._flip(step, step.across) if step.across else (None, None)
        original = self._bench.original(step.original)
        if original is None:
            name = next(it.name for it in home.parts if it.id == step.original)
            is_here = home is self._document
            called = f'"{name}"' if is_here else f'"{name}" in "{home.name}"'
            message = f"{called} has no shape, so there is nothing to copy. Look at "
            message += f"the steps that make it{'' if is_here else ' there'}."
            raise WrongFields([Wrong("original", message)])
        # Only those on it, or naming a line of another part would build this again.
        given = frozenset(
            it for it in _given_names(home) if it.partition("/")[0] in original.steps
        )
        # Its own solid is in the key by what it was made of, and all else that can tell
        # two of these apart is the step.
        place = self._place_of_copy(step)
        key = key_of(
            *("insert", step.id, original.key, tuple(sorted(given))),
            *((place.turn, place.moved) if place else ()),
            *(("across", plane) if plane else ()),
        )

        def build(_: NamedSolid | None, original: _Made = original) -> NamedSolid:
            solid = self._bench.solid(original)
            if flip:
                return put(solid.as_copy(step.id, given), flip)
            if place is None:
                return solid.as_copy(step.id, given)
            return solid.as_copy(step.id, given, location_of(place), place)

        there = flip or place or DRAWN
        marks = [
            replace(it.moved(there), face=on_copy(step.id, it.face))
            for it in original.marks
        ]
        self._change(
            *(step, key, None, build),
            marks=marks,
            on_twin=lambda kind: partial(build, original=original.without(kind)),
            also=[original],
        )

    def _place_of_copy(self, step: Insert) -> Placing | None:
        """Where the solid of this copy is seen from its original, if it is in an array.
        The array goes by where the parts are, and a copy has the same place as its
        original on top of this. That place is taken back first here."""
        if step.array is None:
            return None
        array = self._arrays.get(step.array)
        if array is None:
            raise StepError(f'Array "{step.array}" has a problem. Fix that first.')
        own = str(step.number)
        found = next((it for it in array.all_copies() if it.id == own), None)
        called = f"copy {own}" if own.isdecimal() else f'a copy at point "{own}"'
        if found is None or own in skipped(array.step):
            message = f'"{array.step.name}" doesn\'t make {called} any more. Delete '
            raise StepError(f"{message}this part, or bring the copy back.")
        # It can be of a part in the array that this one repeats.
        place = self._placed.get(step.original, DRAWN)
        return place.then(found.placing).then(place.undone)

    # Arrays

    def _array(self, step: Array) -> None:
        given, given_key = self._array_given(step)
        array = _Array(step, given, self._formulas, lambda: self._middle(step))
        if is_of_parts(step):
            # Only now and not later, so that what is wrong is said here. What needs the
            # middle of a part has to wait until that is built.
            if not array.needs_middle:
                array.all_copies()
            self._arrays[step.id] = array
            return
        self._repeat(step, array, given_key)

    def _repeat(self, step: Repeating, array: "_Array", given_key: Plain) -> None:
        """Put the copies of steps on their part. `given_key` stands for what says where
        they go."""
        assert step.part is not None
        before = self._part(step.part)
        if before is None:
            message = f'Part "{step.part}" wasn\'t made. Fix the step that makes it.'
            raise StepError(message)
        inside = frozenset(closure(self._steps, step))
        for id in step.repeats or ():
            if id not in self._shaped and id not in self._arrays:
                name = self._steps[id].name
                raise StepError(f'"{name}" has a problem. Fix that first.')
        left = skipped(step)
        copies = [it for it in array.all_copies() if it.id not in left]
        flip = copies[0].placing if isinstance(step, Mirror) else None
        placings = tuple(it.placing for it in copies)
        laid = Laid(step.id, inside, tuple(it.id for it in copies), placings, flip)
        originals = [it for id in step.repeats or () for it in self._items(id)]
        if len(originals) * len(copies) > MOST_IN_ALL:
            message = f"That makes {len(originals) * len(copies):,} copies, and an "
            raise StepError(f"{message}array can make up to {MOST_IN_ALL:,}.")
        if isinstance(step, Array):
            middle = array.middle()
            self._result.arrays[step.id] = ArrayResult(middle, array.all_copies())
        array.laid = laid
        array.copies = [Within(step.id, it.id, it.placing) for it in copies]

        ahead = tuple(self._arrays_before(self._index, before))
        work: list[tuple[Tool, list[Item]] | Fillet | Chamfer] = []
        keys: list[Key] = []
        for other in self._document.steps[: self._index]:
            if isinstance(other, (Fillet, Chamfer)):
                names = [edge for group in other.groups for edge in group.edges]
                every = spread(names, [it.for_spread for it in ahead])
                if any(renamed(it, inside, step.id, "2") for it in every):
                    if self._has_problem(other.id):
                        continue
                    work.append(other)
                    keys.append(self._text(other))
            elif own := [it for it in originals if it.step == other.id]:
                shaped = self._shaped[other.id]
                items = [it.on(copy) for copy in array.copies for it in own]
                work.append((self._tool(other.id, shaped), items))
                keys.append(shaped.key)
        left_out = _given_names(self._document)
        making = Making(
            *(laid, ahead, work, left_out, self._formulas.length, self._keep_going),
            is_mirror=isinstance(step, Mirror),
            behind=partial(self._bench.behind, before),
        )
        places = tuple(
            (it.copy, it.placing.turn, it.placing.moved) for it in array.copies
        )
        key = key_of(
            *(step.id, self._text(step), before.key, given_key, places),
            *(tuple(keys), tuple(sorted(left_out))),
        )
        refused = self._change(
            *(step, key, before, making.build),
            on_twin=lambda kind: making.without(kind).build,
        )
        if refused:
            raise StepError(refused.why)
        self._arrays[step.id] = array
        self._mark_copies(step, laid)

    def _mirror(self, step: Mirror) -> None:
        """An array with one copy, on the other side. Of a whole part that is all that
        it is by now, so nothing has to be made again."""
        flip, plane = self._flip(step, step.across)
        array = _Array(step, Given(), self._formulas, lambda: self._middle(step))
        array.put_at([Copy(MIRRORED, flip)])
        if not is_of_whole(step):
            self._repeat(step, array, plane)
            return
        before = self._part(step.part)
        if before is None:
            message = f'Part "{step.part}" wasn\'t made. Fix the step that makes it.'
            raise StepError(message)
        left_out = _given_names(self._document)
        key = key_of(
            *("mirror", step.id, before.key, plane, tuple(sorted(left_out))),
        )

        def build(part: NamedSolid | None) -> NamedSolid:
            assert part
            return other_half(step.id, part, flip, left_out, self._keep_going)

        if refused := self._change(step, key, before, build):
            raise StepError(refused.why)
        inside = frozenset(closure(self._steps, step))
        array.laid = Laid(step.id, inside, (MIRRORED,), (flip,), flip)
        self._arrays[step.id] = array
        self._mark_copies(step, array.laid)

    def _mark_copies(self, step: Repeating, array: Laid) -> None:
        """Take the threads along to the copies that were just made."""
        assert step.part is not None
        versions = self._bench.versions[self._number, step.part]
        at, made = versions[-1]
        if made and made.marks:
            marks = add_marks(made.marks, self._on_copies(made.marks, array, made))
            versions[-1] = at, replace(made, marks=marks)

    def _flip(self, step: Mirror | Insert, across: str) -> tuple[Placing, Plain]:
        """To the other side of a flat face or a plane, and what stands for that."""
        plane, _ = self._way(across, ACROSS)
        if not isinstance(plane, Plane):
            message = f'"{across}" isn\'t flat, so nothing can be mirrored across it.'
            raise PickAgain(ACROSS, across, f"{message} Pick a flat face or a plane.")
        flip = mirroring(tuple(plane.origin), tuple(plane.z_dir))
        self._result.flips[step.id] = flip
        return flip, (flip.turn, flip.moved)

    def _array_given(self, step: Array) -> tuple[Given, Plain]:
        """What an array goes by that is in the model. For whole parts that is where
        they are now, and otherwise where they were drawn."""
        shape = step.shape
        placed = self._placed if is_of_parts(step) else {}

        def place_at(name: str) -> Placing:
            made_by = self._steps.get(name.partition("/")[0])
            return placed.get(made_by.part or "", DRAWN) if made_by else DRAWN

        if isinstance(shape, PointsArray):
            result = self._solved(shape.sketch)
            loose = {shape.first, *loose_points(result.source)}
            plane, places = result.plane, result.solved.points
            points = {
                it.id: Vector(
                    plane.origin
                    + plane.x_dir * places[it.id][0]
                    + plane.y_dir * places[it.id][1]
                )
                for it in result.source.points
                if it.id in loose
            }
            at = place_at(shape.sketch)
            points = {id: Vector(*at.point(tuple(it))) for id, it in points.items()}
            return Given(points=points), self._bench.sketch_keys[shape.sketch]
        if isinstance(shape, CurveArray):
            pieces, keys = self._pieces_of(shape.path, "shape/path")
            pieces = [
                piece.moved(place_at(it.on))
                for piece, it in zip(pieces, shape.path, strict=True)
            ]
            return Given(pieces=pieces), keys
        if shape.axis is None:
            return Given(), None
        axis = self._straight(shape.axis, ARRAY_AXIS)
        at = place_at(shape.axis)
        if not at.is_drawn:
            position = Vector(*at.point(tuple(axis.position)))
            axis = Axis(position, Vector(*at.way(tuple(axis.direction))))
        return Given(axis), axis_key(axis)

    @cached_property
    def _placed(self) -> dict[str, Placing]:
        """Where the file has each part. One that is used up is where its whole is."""
        placings = {it.id: Placing.of(it.place) for it in self._document.parts}
        return placings | in_wholes(self._document, placings)

    def _items(self, id: str) -> list[Item]:
        """A step that is repeated, or all that an array in there makes."""
        array = self._arrays.get(id)
        if array is None:
            return [Item(id)]
        own = [it for each in array.step.repeats or () for it in self._items(each)]
        return own + [it.on(copy) for copy in array.copies for it in own]

    def _arrays_before(self, at: int, part: _Made) -> Iterator[Laid]:
        """The arrays that made something on a part."""
        for step in self._document.steps[:at]:
            array = self._arrays.get(step.id)
            if array and array.laid and step.id in part.steps:
                yield array.laid

    def _tool(self, id: str, shaped: "_Shaped") -> Tool:
        solid = shaped.solid
        step = solid.step
        made: list[NamedSolid] = []

        def pieces(part: NamedSolid, item: Item) -> list[NamedSolid]:
            if isinstance(solid, _Extruding) and not solid.is_fixed:
                # How far this goes depends on what is there. A sketch can't be flipped,
                # so for a mirror image all the rest is, and then what comes of it.
                place = item.placing
                back = place.undone if place.flipped else DRAWN
                there = solid if place.flipped else solid.elsewhere(item)
                if place.flipped:
                    part = put(part, back)
                if isinstance(step.extent, FaceExtent):
                    # That comes along if it is on something that is repeated too.
                    on = {*steps_used("face", step.extent.face)}
                    by = item.placed_by(
                        lambda array: not on.isdisjoint(self._inside(array))
                    )
                    assert isinstance(there.given, Face)
                    where = transformation_of(by.then(back))
                    face = BRepBuilderAPI_Transform(there.given.wrapped, where, True)
                    there = replace(there, given=Face(TopoDS.Face(face.Shape())))
                try:
                    found = there.pieces(part)
                    return [put(it, place) for it in found] if place.flipped else found
                except (StepError, NotReached) as error:
                    if str(error) == solid.MISSES:
                        return []
                    which = f"Copy {item.within[-1].copy} of"
                    if place.flipped:
                        which = "On the other side,"
                    message = f'{which} "{step.name}" doesn\'t work: {error}'
                    raise NotRepeated(message) from error
                except WrongResult as error:
                    raise NotRepeated(_missed(step)) from error
            if not made:
                before = self._bench.solid(shaped.before) if shaped.before else None
                made.extend(solid.pieces(before))
            return moved(made, item)

        def closely(
            part: NamedSolid, item: Item, copy: list[NamedSolid]
        ) -> list[NamedSolid] | None:
            # What stops at a face doesn't go past the part.
            if not isinstance(solid, _Extruding):
                return None
            if isinstance(solid.step.extent, FaceExtent):
                return None
            place = item.placing
            there = solid if place.flipped else solid.elsewhere(item)
            if place.flipped:
                part = put(part, place.undone)
                copy = [put(it, place.undone) for it in copy]
            try:
                closer = there.closely(part, copy)
                found = closer.pieces(part) if closer else None
                if found and place.flipped:
                    return [put(it, place) for it in found]
                return found
            except (StepError, NotReached, WrongWidth, WrongResult) as error:
                return [] if str(error) == solid.MISSES else None

        wrong = _missed(step)
        return Tool(step, solid.MISSES, solid.IS_CHECKED, pieces, closely, wrong)

    def _inside(self, array: str) -> set[str]:
        step = self._steps[array]
        assert isinstance(step, (Array, Mirror))
        return closure(self._steps, step)

    def _middle(self, step: Repeating) -> Vector:
        """The middle of what an array repeats, from the first thing in it."""
        if isinstance(step, Array) and is_of_parts(step):
            first = first_part(self._steps, step)
            made = self._bench.original(first) if first in self._bench.homes else None
            if first is None or made is None:
                raise StepError(f'Part "{first}" wasn\'t made. {FIX_MAKER}')
            center = self._bench.solid(made).raw.center(CenterOf.MASS)
            return Vector(*self._placed[first].point(tuple(center)))
        first = (step.repeats or [""])[0]
        while isinstance(inner := self._steps[first], (Array, Mirror)):
            first = (inner.repeats or [""])[0]
        shaped = self._shaped[first]
        if isinstance(shaped.solid, _Extruding):
            return shaped.solid.middle
        before = self._bench.solid(shaped.before) if shaped.before else None
        solids = [it.raw for it in shaped.solid.pieces(before)]
        whole = sum(it.volume for it in solids)
        at = Vector()
        for it in solids:
            at += it.center(CenterOf.MASS) * (it.volume / whole)
        return at

    def _change(
        self,
        step: MakesSolid
        | Fillet
        | Chamfer
        | Shell
        | Combine
        | Import
        | Insert
        | Repeating,
        key: Key,
        before: _Made | None,
        build: Callable[[NamedSolid | None], NamedSolid],
        brought: frozenset[str] = frozenset(),
        marks: Iterable[Mark] = (),
        more: Callable[[], Key] | None = None,
        on_twin: Callable[[Without], Callable[[NamedSolid | None], NamedSolid]]
        | None = None,
        also: Iterable[_Made] = (),
    ) -> Refused | None:
        """Carry out a step that changes a part, or say why it can't be. `brought` are
        the steps of other parts whose names are on it from now on, and `marks` the
        threads that come with them. `more` is the key for a refusal that goes by more
        than `key`. `on_twin` carries it out on the part without its fillets, or
        without its chamfers, if that goes another way, and `also` are the other parts
        that go into it."""
        steps = (before.steps if before else frozenset()) | brought | {step.id}
        had = before.marks if before else ()
        own_kind = step.kind if isinstance(step, (Fillet, Chamfer)) else None
        twins: dict[Without, _Made] = {}
        for kind in WITHOUT:
            if own_kind and kind in (own_kind, "both"):
                assert before
                twins[kind] = before.without(kind)
            elif any(kind in it.twins for it in (before, *also) if it):
                twins[kind] = _Made(
                    key_of("without", kind, key),
                    before.without(kind) if before else None,
                    steps,
                    on_twin(kind) if on_twin else build,
                )
        made = _Made(key, before, steps, build, add_marks(had, marks), twins, own_kind)
        solid = None
        has_run_out = False
        why_key = None if key in self._memory.made or not more else more()
        if key in self._memory.made:
            refused = self._memory.made.get(key)
        elif why_key and why_key in self._memory.made:
            refused = self._memory.made.get(why_key)
        else:
            solid_before = self._bench.solid(before) if before else None
            try:
                solid = build(solid_before)
                refused = None
            except WrongFields as error:
                refused = Refused("", wrong=error.wrong)
                has_run_out = error.ran_out_of_time
                key = why_key if why_key and error.goes_by_more else key
            except WrongWidth as error:
                _raise_if_too_deep(error)
                refused = Refused("", wrong=(error.wrong,))
            except (StepError, SketchError, FormulaError, AreaLost) as error:
                _raise_if_too_deep(error)
                at = "areas" if isinstance(error, AreaLost) else ""
                refused = Refused(str(error), at)
            except (WrongFace, _WrongAxis) as error:
                at = AXIS if isinstance(error, _WrongAxis) else TARGET
                refused = Refused(str(error), at)
            except NotRepeated as error:
                refused = Refused(str(error))
            except NotSwept as error:
                where = f"path/items/{error.piece}"
                wrong = (Wrong(where, str(error)),) if error.piece else ()
                refused = Refused("" if wrong else str(error), wrong=wrong)
            except NotLofted as error:
                where = f"sections/{error.section}" if error.section else ""
                where = f"matches/{error.pin}" if error.pin else where
                wrong = (Wrong(where, str(error)),) if where else ()
                refused = Refused("" if wrong else str(error), wrong=wrong)
            except NotReached as error:
                is_taper = isinstance(error, ClosesUp)
                wrong = (Wrong("taper", str(error)),) if is_taper else ()
                refused = Refused("" if wrong else str(error), wrong=wrong)
            except WrongResult:
                refused = Refused(_missed(step))
            # Any other error is Open CASCADE's. Those are tried again every time.
            if not has_run_out:
                self._memory.made.put(key, refused)
            if solid and (solid.made_anew or solid.is_rough):
                self._memory.blends.put(key, (solid.made_anew, solid.is_rough))
        if not refused:
            assert step.part is not None
            self._bench.put((self._number, step.part), self._index, made, solid)
            made_anew, is_rough = self._memory.blends.get(key) or ((), False)
            self._rough -= set(made_anew)
            if is_rough:
                self._rough.add(step.id)
        return refused

    def _stop(self, step: Extrude) -> tuple["_Stop", Plain]:
        """What an extrude goes up to, apart from its own part, and what that is made
        from."""
        if isinstance(step.extent, FaceExtent):
            name = step.extent.face
            target = self._look_up(
                self._memory.targets,
                name,
                None,
                lambda solids: own_copy(self._face(name, TARGET, solids)),
            )
            steps = set(steps_used("face", name))
            near = [made.key for _, made in self._made() if steps & made.steps]
            return target, tuple(near)
        is_next = isinstance(step.extent, OpenExtent) and step.extent.kind == "next"
        if is_next and step.operation == "new":
            others = [made for _, made in self._made()]
            keys = tuple(made.key for made in others)
            return lambda: [self._bench.solid(made) for made in others], keys
        return None, None


type _Stop = Face | Callable[[], list[NamedSolid]] | None
"""A face, or the other parts. Those are only fetched when they are needed."""


FIX_MAKER = "Fix the step that makes it."
ARRAY_AXIS = "shape/axis"
ACROSS = "across"
TOO_BUSY = (
    "The computer was too busy to finish this, so it was stopped. Close other "
    "programs, and try again. In the app, any change does that."
)
MOST_IN_ALL = 2500
"""How many solids one array can add or cut, with those of the arrays in it."""


@dataclass(frozen=True)
class _Shaped:
    """What a step adds or cuts, without the part that it does that to."""

    solid: "_Solid[Any]"
    key: Key
    before: _Made | None


@dataclass
class _Array:
    """An array and where its copies go, or a mirror as one."""

    step: Repeating
    given: Given
    formulas: Formulas
    middle: Callable[[], Vector]
    laid: Laid | None = None
    """Only for one that repeats steps of a part."""
    copies: list[Within] = field(default_factory=list)
    """Those that aren't skipped, of one that repeats steps of a part."""
    _all: list[Copy] | None = None

    def put_at(self, copies: list[Copy]) -> None:
        self._all = copies

    @property
    def needs_middle(self) -> bool:
        assert isinstance(self.step, Array)
        shape = self.step.shape
        return isinstance(shape, CurveArray) or (
            isinstance(shape, CircleArray) and shape.distance is not None
        )

    def all_copies(self) -> list[Copy]:
        """Also those that are skipped."""
        if self._all is None:
            assert isinstance(self.step, Array)
            try:
                self._all = lay(self.step.shape, self.given, self.formulas, self.middle)
            except NotLaid as error:
                raise WrongFields([Wrong(error.field, str(error))]) from error
            except NotSwept as error:
                where = f"shape/path/{error.piece}" if error.piece else "shape/path"
                raise WrongFields([Wrong(where, str(error))]) from error
        return self._all


def _given_names(home: EcadDocument) -> frozenset[str]:
    """What the sides are called by the names that people gave to lines. Those can
    change, and only ids go in a file, so no copy has them."""
    return frozenset(
        f"{made.id}/{tagged(shape.name, tag)}"
        for sketch in home.steps
        if isinstance(sketch, Sketch)
        for shape in sketch.shapes
        if shape.name
        for made in home.steps
        if sketch.id in sketches_of(made)
        for tag in _tags_for(made, sketch.id)
    )


def _tags_for(step: Step, sketch: str) -> list[str]:
    """What a loft has in brackets after a line of this sketch. Others have none."""
    if not isinstance(step, Loft):
        return [""]
    ids = tags_of(step)
    ours = [it.id for it in outlines_of(step) if it.sketch == sketch]
    return ours + [f"{one}-{other}" for one in ours for other in ids]


class _WrongAxis(ValueError):
    """Another axis has to be picked."""


MISSED = (
    "Open CASCADE can't work out where this meets the part. Change its size, or where "
    "it starts, a little."
)


def _missed(step: Step) -> str:
    if isinstance(step, Extrude) and (step.taper or step.widths or step.end_size):
        message = (
            "Open CASCADE can't work out where the slanted sides of this meet the "
        )
        return message + "part. Change its taper, its widths or its size a little."
    return MISSED


@dataclass(frozen=True)
class _Solid[S: MakesSolid]:
    """One step that makes something solid from sketches, and adds it, cuts it or makes
    a part of it. It can only get at what is in the key of that step."""

    MISSES = "This cut misses the part. Check where the sketch is."
    IS_CHECKED = False
    """Whether to measure each time if Open CASCADE did it right."""

    step: S

    def pieces(self, part: NamedSolid | None) -> list[NamedSolid]:
        """What to add or cut, one solid or more for each area."""
        raise NotImplementedError

    def closely(
        self, part: NamedSolid, pieces: Sequence[NamedSolid]
    ) -> "_Solid[S] | None":
        """The same, but it stops right where the part ends, if it goes past a flat
        face there. Then Open CASCADE has less to work out. `pieces` are what it is made
        of without that."""
        return None

    def _combined(
        self, part: NamedSolid, *, keep: bool
    ) -> tuple[list[NamedSolid], NamedSolid | None]:
        """What it was made with too. Raises `WrongResult` if nothing works."""
        operation = self.step.operation
        assert operation != "new"
        pieces = self.pieces(part)
        with suppress(WrongResult):
            changed = combine(operation, part, pieces, keep_lines=keep, no_doubt=True)
            return pieces, changed
        if closer := self.closely(part, pieces):
            with suppress(WrongResult, NotReached, StepError, WrongWidth):
                others = closer.pieces(part)
                return others, combine(operation, part, others, keep_lines=keep)
        # Now it is worth measuring, which can take seconds.
        return pieces, combine(operation, part, pieces, keep_lines=keep)

    def build(self, part: NamedSolid | None) -> NamedSolid:
        step = self.step
        if part is None or step.operation == "new":
            pieces = self.pieces(part)
            new = combine("add", pieces[0], pieces[1:]) if pieces[1:] else pieces[0]
            assert new
            return new

        keep = step.operation == "add" and step.keep_lines
        pieces, changed = self._combined(part, keep=keep)
        if self.IS_CHECKED and not adds_up(step.operation, part, pieces, changed):
            raise StepError(MISSED)
        if changed is None:
            raise StepError("This cuts the whole part away.")
        # Where round faces just touch, Open CASCADE can give a solid that is inside out
        # in places, and say nothing.
        if not changed.is_valid:
            message = "Open CASCADE makes a broken solid here. Move or resize this a "
            raise StepError(f"{message}little, so that round faces don't just touch.")
        if step.operation == "add" and has_loose_piece(changed, part):
            message = "Some of this doesn't touch the part. Move it, or make it a part."
            raise StepError(message)
        if _about_same(changed.volume, part.volume):
            if does_something(step.operation, part, pieces):
                if adds_up(step.operation, part, pieces, changed):
                    return changed
                raise StepError(MISSED)
            if step.operation == "add":
                raise StepError("This adds nothing. It is all inside the part.")
            raise StepError(self.MISSES)
        return changed


@dataclass(frozen=True)
class _Making[S: FromSketch, G](_Solid[S]):
    """The same, from areas of one sketch: see `_make`."""

    sketch: Sketch
    result: SketchResult
    formulas: Formulas
    given: G

    def _regions(self) -> list[Region]:
        return _regions_of(self.step, self.result)

    @property
    def _called(self) -> dict[str, str]:
        return _called_in(self.sketch)


def _regions_of(it: FromSketch | OutlineSection, result: SketchResult) -> list[Region]:
    areas = result.areas
    if it.areas is None:
        return areas.whole()
    return areas.pick([area.around for area in it.areas])


def _called_in(sketch: Sketch) -> dict[str, str]:
    """The names that people gave to lines, by id."""
    return {shape.id: shape.name for shape in sketch.shapes if shape.name}


ROUNDING = 1e-4  # mm. How much the box around a face can be off.


@dataclass(frozen=True)
class _Extruding(_Making[Extrude, _Stop]):
    MISSES = MISSES

    within: tuple[float, float] = (-math.inf, math.inf)
    """See `TaperedPush`."""

    @override
    def closely(
        self, part: NamedSolid, pieces: Sequence[NamedSolid]
    ) -> "_Extruding | None":
        if self.step.operation != "cut" or not read_shape(self.step, self.formulas):
            return None
        low, high = _flat_ends(part, self.result.plane, pieces)
        if (low, high) == self.within:
            return None
        return replace(self, within=(low, high))

    @override
    def pieces(self, part: NamedSolid | None) -> list[NamedSolid]:
        step, plane = self.step, self.result.plane
        way = plane.z_dir * (-1 if step.reverse else 1)
        shape = read_shape(step, self.formulas)
        pieces = self._pushed(way, part, shape)
        # What is made of cones and curves can go wrong where an outline almost touches
        # itself.
        if shape and not all(piece.raw.is_valid for piece in pieces):
            message = "Open CASCADE makes a broken solid here. Change the taper, the "
            raise StepError(message + "end size or a width a little.")
        return pieces

    @property
    def is_fixed(self) -> bool:
        """Whether it is the same wherever it is."""
        return isinstance(self.step.extent, DistanceExtent)

    @property
    def middle(self) -> Vector:
        """The middle of what is drawn, as how deep it goes can change."""
        faces = [
            make_face(self.result.areas, region, self.result.plane)
            for region in self._regions()
        ]
        whole = sum(it.face.area for it in faces)
        at = Vector()
        for it in faces:
            at += it.face.center(CenterOf.MASS) * (it.face.area / whole)
        return at

    def elsewhere(self, item: Item) -> "_Extruding":
        """The same on a copy."""
        place = item.placing
        plane = self.result.plane
        there = Plane(
            Vector(*place.point(tuple(plane.origin))),
            Vector(*place.way(tuple(plane.x_dir))),
            Vector(*place.way(tuple(plane.z_dir))),
        )
        return replace(self, result=replace(self.result, plane=there))

    def _pushed(
        self, way: Vector, part: NamedSolid | None, shape: Shape | None
    ) -> list[NamedSolid]:
        step, plane = self.step, self.result.plane
        match step.extent:
            case DistanceExtent():
                distance = self.formulas.length(step.extent.distance)
                if distance <= 0:
                    raise StepError("The distance has to be more than 0.")
                back = 0.0
                if step.extent.back is not None:
                    back = self.formulas.length(step.extent.back)
                    if back <= 0:
                        message = "The distance the other way has to be more than 0. "
                        raise StepError(message + "Leave it out to go one way.")
                return self._by_distance(way, distance, back, shape)
            case OpenExtent(kind="all") if (
                step.operation == "cut" and part and shape and shape.size != 1
            ):
                return self._scaled_through(way, part, shape)
            case OpenExtent(kind="all") if step.operation == "cut" and part and shape:
                return self._through(way, part, shape)
            case OpenExtent(kind="all") if step.operation == "cut" and part:
                # Just past the far side of a ball around the part.
                box = part.raw.bounding_box()
                size = (box.max - box.min).length
                offset = (box.center() - plane.origin).dot(way)
                distance = max(offset + size / 2, 0) + 1
                # From a plane both ways, as the part can be on either side.
                both = is_plane(self.sketch.on)
                back = max(size / 2 - offset, 0) + 1 if both else 0.0
                return self._by_distance(way, distance, back, None)
            case OpenExtent(kind="all"):
                raise StepError("Going through all only works for a cut.")
            case OpenExtent():
                pushes = self._pushes(way, 0, shape)
                if step.operation == "cut":
                    assert part
                    several = [
                        self._stopped(it, lambda push: push_through_next(push, part))
                        for it in pushes
                    ]
                else:
                    parts = [part] if part and not callable(self.given) else []
                    if callable(self.given):
                        parts = self.given()
                    if not parts:
                        message = "There is no other part yet to go up to. Use a "
                        raise StepError(message + "distance.")
                    several = [
                        self._stopped(it, lambda push: push_to_next(push, parts))
                        for it in pushes
                    ]
                    several = [
                        [_fitting(push, solid) for solid in solids]
                        for push, solids in zip(pushes, several, strict=True)
                    ]
                return [solid for solids in several for solid in solids]
            case FaceExtent():
                face = self.given
                assert isinstance(face, Face)
                return [
                    _fitting(push, solid)
                    for push in self._pushes(way, 0, shape)
                    for solid in self._stopped(
                        push, lambda push: [push_to_face(push, face)]
                    )
                ]

    def _stopped(
        self, push: Push, stop: Callable[[Push], list[NamedSolid]]
    ) -> list[NamedSolid]:
        """What is left once something stops it."""
        if not isinstance(push, ScaledPush):
            return stop(push)

        def stopped(push: ScaledPush) -> tuple[float, list[NamedSolid]]:
            made = stop(push)
            return max(_farthest(it.raw, push) for it in made), made

        _, made = settle(push, stopped)
        return made

    def _by_distance(
        self, way: Vector, distance: float, back: float, shape: Shape | None
    ) -> list[NamedSolid]:
        pushes = self._pushes(way, back, shape)
        length = distance if shape else distance + back
        return [push.by(length) for push in pushes]

    def _through(self, way: Vector, part: NamedSolid, shape: Shape) -> list[NamedSolid]:
        """All the way through. This goes no farther than it has to, as it may close up
        soon after."""
        low, high = heights(part.raw, self.result.plane)
        if self.step.reverse:
            low, high = -high, -low
        all_far, all_back = max(high, 0.0), max(-low, 0.0)
        room = 1.0
        # From a plane both ways, as the part can be on either side.
        both = is_plane(self.sketch.on)
        found: list[NamedSolid] = []
        for push in self._pushes(way, all_back + room if both else 0, shape):
            assert isinstance(push, TaperedPush)
            far, back = all_far, all_back
            if shape.slope > 0:
                # It stays inside its outline, so only what is ahead of that matters.
                far = self._last(push, way, far + room, part)
                back = self._last(push, way * -1, back + room, part) if both else 0.0
            behind = push.back
            if shape.slope and behind:
                rest = replace(push, shape=replace(shape, pieces=()))
                behind = max(min(rest.farthest(behind), behind), back + 1e-3)
            there = max(far, push.depth)
            length = max(push.farthest(there + room), there + 1e-3)
            found.append(replace(push, back=behind).by(length))
        return found

    def _scaled_through(
        self, way: Vector, part: NamedSolid, shape: Shape
    ) -> list[NamedSolid]:
        """The same with an end size. It has that where it comes out of the part, on
        each side, and goes on a bit farther to cut cleanly."""
        low, high = heights(part.raw, self.result.plane)
        most = max(abs(low), abs(high)) + 1

        def last(push: ScaledPush) -> tuple[float, list[NamedSolid]]:
            there = common(push.toward(most).raw, part.raw)
            if there is None:
                raise Misses
            return _farthest(there, push), []

        found: list[NamedSolid] = []
        for push in self._pushes(way, 0, shape):
            assert isinstance(push, ScaledPush)
            pushes = [push]
            # From a plane both ways, as the part can be on either side.
            if is_plane(self.sketch.on):
                turned = replace(push, way=way * -1, reverse=not push.reverse)
                pushes.append(replace(turned, shape=replace(shape, pieces=())))
            reaches: list[float | None] = []
            for each in pushes:
                try:
                    reaches.append(settle(each, last)[0].reach)
                except Misses:
                    # Only its widths can still meet the part on that side.
                    far = low if each.reverse else high
                    is_wide = each.widths and abs(far) > each.depth
                    reaches.append(abs(far) if is_wide else None)
            if not any(reaches):
                raise StepError(MISSES)
            # Where nothing is, it only has to be there.
            reach = reaches[0] or push.depth + 1
            back = reaches[1] if len(reaches) > 1 else None
            ready = replace(push, reach=reach, back_reach=back or 1)
            if back:
                other = replace(pushes[1], reach=back)
                ready = replace(ready, back=other.farthest(back + 1))
            found.append(ready.by(ready.farthest(reach + 1)))
        return found

    def _last(self, push: Push, way: Vector, length: float, part: NamedSolid) -> float:
        """How far this way the last of the part is that is straight ahead."""
        there = in_the_way(push.start, way * length, part.raw)
        if there is None:
            return 0.0
        return max(map(abs, heights(there, self.result.plane)))

    def _pushes(self, way: Vector, back: float, shape: Shape | None) -> Sequence[Push]:
        """Each area, ready to go this way, starting this far behind the sketch."""
        step, areas = self.step, self.result.areas
        if shape and shape.size != 1:
            return [
                self._scaled(way, back, shape, region) for region in self._regions()
            ]
        if shape:
            plane, called = self.result.plane, self._called
            return [
                TaperedPush(
                    step.id,
                    make_face(areas, region, plane),
                    way,
                    step.reverse,
                    called,
                    areas,
                    region,
                    plane,
                    shape,
                    back,
                    self.within,
                )
                for region in self._regions()
            ]
        plane = _moved(self.result.plane, way * -back) if back else self.result.plane
        called = self._called
        return [
            Push(step.id, make_face(areas, region, plane), way, step.reverse, called)
            for region in self._regions()
        ]

    def _scaled(
        self, way: Vector, back: float, shape: Shape, region: Region
    ) -> ScaledPush:
        step, areas, plane = self.step, self.result.areas, self.result.plane
        about = middle(region)
        if step.about is not None:
            at = self.result.solved.points[step.about.rpartition("/")[2]]
            about = complex(*at)
        extent = step.extent
        reach = 1.0  # until `settle` knows it
        if isinstance(extent, DistanceExtent):
            reach = self.formulas.length(extent.distance)
        return ScaledPush(
            step.id,
            make_face(areas, region, plane),
            way,
            step.reverse,
            self._called,
            areas,
            region,
            plane,
            shape,
            back,
            self.within,
            about,
            reach,
            back or 1.0,
        )


def _farthest(shape: Solid | Compound, push: ScaledPush) -> float:
    """How far from the sketch something gets, the way that this goes."""
    low, high = heights(shape, push.plane)
    far = -low if push.reverse else high
    # A box is a bit bigger than what is in it. A flat end is known exactly.
    for face in shape.faces():
        if face.geom_type != GeomType.PLANE:
            continue
        if abs(face.normal_at().dot(push.way)) < 1 - 1e-12:
            continue
        end = (face.center() - push.plane.origin).dot(push.way)
        if abs(end - far) < 1e-4:
            return end
    return far


def _flat_ends(
    part: NamedSolid, plane: Plane, pieces: Sequence[NamedSolid]
) -> tuple[float, float]:
    """Where a part ends below and above a plane, on the sides where it ends in a face
    that lies along the plane. Only what is above or below these pieces counts, so a
    higher block beside them doesn't matter."""
    back = plane.location.inverse()
    tools = [it.raw.moved(back).bounding_box() for it in pieces]
    near: list[tuple[Face, float, float]] = []
    for face in part.raw_names:
        box = face.moved(back).bounding_box()
        if any(
            box.min.X < it.max.X + ROUNDING
            and it.min.X < box.max.X + ROUNDING
            and box.min.Y < it.max.Y + ROUNDING
            and it.min.Y < box.max.Y + ROUNDING
            for it in tools
        ):
            near.append((face, box.min.Z, box.max.Z))
    ends = [-math.inf, math.inf]
    if not near:
        return ends[0], ends[1]
    low, high = min(it[1] for it in near), max(it[2] for it in near)
    for face, _, _ in near:
        if face.geom_type != GeomType.PLANE:
            continue
        if abs(face.normal_at().dot(plane.z_dir)) < 1 - 1e-12:
            continue
        at = (face.center() - plane.origin).dot(plane.z_dir)
        for side, end in enumerate((low, high)):
            if abs(at - end) < ROUNDING:
                ends[side] = at
    return ends[0], ends[1]


def _fitting(push: Push, made: NamedSolid) -> NamedSolid:
    """What something stopped, if that is nowhere before the end of the widths."""
    if not isinstance(push, TaperedPush) or not push.widths:
        return made
    ends = [face for face, names in made.raw_names.items() if push.far in names]
    places = [abs(it) for face in ends for it in heights(face, push.plane)]
    if min(places) < push.depth - ROUNDING:
        message = "The widths go farther than what this goes up to. Make them less "
        raise WrongWidth("widths", message + "deep, or go farther.")
    # Then the last ledge is part of the end, as with a distance.
    return made if max(places) > push.depth + ROUNDING else push.by(push.depth)


class _Revolving(_Making[Revolve, Axis]):
    MISSES = (
        "This cut misses the part. Check where the sketch and the axis are, or make it "
        "turn the opposite way."
    )

    @override
    def pieces(self, part: NamedSolid | None) -> list[NamedSolid]:
        step, plane, areas = self.step, self.result.plane, self.result.areas
        turn = self._turn()
        flat = _axis_in(plane, self.given, step.axis)
        regions = self._regions()
        start, called = behind(plane, flat.in_space(plane), turn), self._called
        axis = flat.in_space(plane)
        flat = replace(flat, goes_far=turn.angle > HALF)
        pieces: list[NamedSolid] = []
        for region in regions:
            if not crosses(region, flat):
                face = make_face(areas, join_along(region, flat), start, flat)
                pieces.append(revolve(step.id, face, axis, turn, called))
                continue
            if turn.angle > HALF + ALMOST:
                message = "This crosses its axis, so it would run into itself. For a "
                message += "full cross section, 180 degrees are enough. To turn it "
                raise StepError(message + "farther, keep each area on one side.")
            try:
                pieces += revolve_across(
                    step.id, self.result.flat, region, start, flat, turn, called
                )
            except TooClose:
                message = "A line of this almost lies on the axis. Move it onto that, "
                raise StepError(message + "or farther away.") from None
        if not all(piece.raw.is_valid for piece in pieces):
            message = (
                "Open CASCADE makes a broken solid here. Shapes in the sketch may "
            )
            message += "almost touch the axis. Move or resize something a little."
            raise StepError(message)
        return pieces

    def _turn(self) -> Turn:
        extent = self.step.extent
        if not isinstance(extent, AngleExtent):
            return Turn(FULL)
        angle = self.formulas.angle(extent.angle)
        if angle <= 0:
            message = "The angle has to be more than 0. To turn the opposite way, set "
            raise StepError(message + '"reverse".')
        if angle < LEAST:
            raise StepError(f"The angle has to be at least {LEAST} degrees.")
        if angle > FULL + ALMOST:
            raise StepError("The angle can be 360 degrees at most.")
        return Turn(angle, extent.both_ways, self.step.reverse)


@dataclass(frozen=True)
class _Sweeping(_Making[Sweep, list[Piece]]):
    """Along lines, curves and edges."""

    MISSES = "This cut misses the part. Check where the sketch and the path are."

    @override
    def pieces(self, part: NamedSolid | None) -> list[NamedSolid]:
        step, areas, regions = self.step, self.result.areas, self._regions()
        assert isinstance(step.path, AlongPath)
        # All areas go from the same place, so that they stay beside each other.
        at = sum(map(middle, regions)) / len(regions)
        path = lay_path(self.given, self.result.plane, at)
        is_rounded, called = step.path.corners == "round", self._called

        def sweep(region: Region, place: int = 0) -> NamedSolid:
            seams = Seams(region, path, is_rounded, place)
            face = make_face(areas, region, path.plane, seams)
            try:
                return along(
                    step.id, face, region, path, is_rounded=is_rounded, called=called
                )
            except Broken:
                if not path.turns or place + 1 == PLACES:
                    raise
                return sweep(region, place + 1)

        return [sweep(region) for region in regions]


@dataclass(frozen=True)
class _Coiling(_Making[Sweep, Axis]):
    """Along a helix."""

    MISSES = "This cut misses the part. Check where the sketch and the axis are."
    IS_CHECKED = True

    @override
    def pieces(self, part: NamedSolid | None) -> list[NamedSolid]:
        step, plane, areas = self.step, self.result.plane, self.result.areas
        assert isinstance(step.path, HelixPath)
        flat = _axis_in(plane, self.given, step.path.axis)
        helix, called = self._helix(step.path), self._called
        regions = self._regions()
        faces = [make_face(areas, region, plane) for region in regions]
        check_areas_apart([it.face for it in faces], helix)
        return [
            around(step.id, face, region, plane, flat, helix, called=called)
            for face, region in zip(faces, regions, strict=True)
        ]

    def _helix(self, path: HelixPath) -> Helix:
        pitch = self._above_zero("pitch", self.formulas.length(path.pitch))
        if path.turns is not None:
            turns = self._above_zero("turns", self.formulas.number(path.turns))
        else:
            assert path.height is not None  # `check` made sure
            height = self._above_zero("height", self.formulas.length(path.height))
            turns = height / pitch
        return Helix(self.given, pitch, turns, path.left_handed, path.reverse)

    def _above_zero(self, name: str, size: float) -> float:
        if size <= 0:
            raise WrongFields([Wrong(f"path/{name}", "This has to be more than 0.")])
        return size


ONE_AREA = (
    "This is {count} areas apart from each other, and a loft goes through one. Pick "
    "one, or make a loft for each."
)


@dataclass(frozen=True)
class _Lofting(_Solid[Loft]):
    """From one outline to the next."""

    MISSES = "This cut misses the part. Check where the outlines are."
    IS_CHECKED = True

    drawn: Mapping[str, SketchResult]
    """The sketch of every outline, by the id of that."""
    points: Mapping[str, Vector]
    known: Shelf[list[MeetingLine]]
    """What lofts had for `lines` before, each under its `key`."""
    key: Key

    @override
    def pieces(self, part: NamedSolid | None) -> list[NamedSolid]:
        step = self.step
        return [loft(step.id, self._sections, self._pins, smooth=step.smooth)]

    def lines(self) -> list[MeetingLine]:
        """Which corners meet, also if nothing can be made of that. There are none if
        the outlines themselves don't do."""
        if (lines := self.known.get(self.key)) is None:
            try:
                smooth = self.step.smooth
                lines = lines_between(self._sections, self._pins, smooth=smooth)
            except (NotLofted, WrongFields):
                lines = list[MeetingLine]()
            self.known.put(self.key, lines)
        return lines

    @cached_property
    def _sections(self) -> list[Section | Tip]:
        return [
            Tip(it.id, "The point", self.points[it.id])
            if isinstance(it, PointSection)
            else self._section(it)
            for it in self.step.sections
        ]

    def _section(self, it: OutlineSection) -> Section:
        result, here = self.drawn[it.id], f"sections/{it.id}"
        try:
            regions = _regions_of(it, result)
        except AreaLost as error:
            raise WrongFields([Wrong(f"{here}/areas", str(error))]) from error
        except SketchError as error:
            raise WrongFields([Wrong(here, str(error))]) from error
        if len(regions) > 1:
            message = ONE_AREA.format(count=len(regions))
            raise WrongFields([Wrong(f"{here}/areas", message)])
        source = result.source
        return Section(
            it.id,
            source.name,
            regions[0],
            result.areas,
            result.plane,
            _called_in(source),
        )

    @property
    def _pins(self) -> list[Pin]:
        return [
            Pin(
                match.id,
                (
                    (one.section, Spot(one.item, one.along)),
                    (other.section, Spot(other.item, other.along)),
                ),
            )
            for match in self.step.matches or []
            for one, other in [match.places]
        ]


def _axis_in(plane: Plane, axis: Axis, called: str) -> FlatAxis:
    """An axis as it lies in the plane of a sketch."""
    if flat := lay_flat(axis, plane):
        return flat
    message = f'"{called}" doesn\'t lie in the plane of the sketch. '
    fitting = [name for name in AXES if lay_flat(AXES[name], plane)]
    others = f"{quoted(fitting)}, or another" if fitting else "a"
    message += f"Pick {others} line that does, or move the sketch."
    raise _WrongAxis(message)


class _Called(NamedTuple):
    """An edge that is rounded or bevelled."""

    name: str
    place: int
    """Of the edge in the step that it is there for, counted from 1."""


@dataclass(frozen=True)
class _Blending:
    """One fillet or chamfer. It can only get at what is in its key: see `_blend`."""

    step: Fillet | Chamfer
    formulas: Formulas
    keep_going: Callable[[], None]
    stumble: Callable[[], None]
    arrays: tuple[Laid, ...] = ()
    """Those on the part. An edge on an original stands for the ones on its copies."""
    earlier_at: "Callable[[_Failed], Sequence[Earlier]] | None" = None
    """What could be in the way of an edge. Without it, this is only a trial, and the
    reason isn't looked for. What that finds goes by more than the key."""
    unit: float = 1
    """What the file counts in, in mm."""
    behind: Behind | None = None

    def build(self, part: NamedSolid | None) -> NamedSolid:
        assert part
        shapes = find_shapes(part)
        wrong: list[Wrong] = []
        groups: list[Group] = []
        called: list[list[_Called]] = []
        for number, (size_name, size, names) in enumerate(self._groups(), 1):
            here = f"groups/item {number}"
            found: list[Edge] = []
            for place, name in enumerate(names, 1):
                try:
                    found.append(shapes.edges[find("edge", name, shapes.edges)].shape)
                except NameLost as error:
                    where = f"{here}/edges/item {place}"
                    wrong.append(Wrong(where, str(error), name))
            try:
                length = self.formulas.length(size)
                if length <= 0:
                    message = f"The {size_name} has to be more than 0."
                    wrong.append(Wrong(f"{here}/{size_name}", message))
            except FormulaError as error:
                _raise_if_too_deep(error)
                length = 0.0
                wrong.append(Wrong(f"{here}/{size_name}", str(error)))
            groups.append(Group(length, found))
            called.append([_Called(name, at) for at, name in enumerate(names, 1)])
        if wrong:
            raise WrongFields(wrong)
        if self.arrays:
            self._add_copies(EdgeFinder(part, shapes), groups, called)
        try:
            looking = self.keep_going, self.stumble
            return blend(
                *(self.step.id, self.step.kind, part, groups, *looking),
                behind=self.behind,
                is_trial=self.earlier_at is None,
            )
        except NotBlended as error:
            refusal = self._refuse(error, part, shapes, groups, called)
            refusal.goes_by_more = True
            raise refusal from error

    def _refuse(
        self,
        error: NotBlended,
        part: NamedSolid,
        shapes: Shapes,
        groups: list[Group],
        called: list[list[_Called]],
    ) -> WrongFields:
        size = groups[error.group].size
        name, place = called[error.group][error.edge]
        if self.earlier_at is None:
            why = TOO_BUSY if error.ran_out_of_time else error.why
            refusal = WrongFields([Wrong("groups", why)])
            refusal.ran_out_of_time = True  # So that it isn't remembered.
            return refusal
        if error.is_explained:
            refusal = WrongFields([self._explain(error, size, name, place)])
            refusal.ran_out_of_time = error.ran_out_of_time
            return refusal
        g, edge = error.group, groups[error.group].edges[error.edge]
        picked = [(g, e) for e, it in enumerate(called[g]) if it.place == place]
        search = Search(
            *(self.step.kind, part, groups, (g, error.edge), picked),
            *(self.keep_going, self.unit, self.behind),
        )
        original = groups[g].edges[place - 1]
        places = [[it.place for it in own] for own in called]
        failed = _Failed(self.step, part, edge, original, (g, place), size, places)
        failed.keep_going = self.keep_going
        reason = search.reason(self.earlier_at(failed))
        wrong = self._say(reason, g, name, place, size)
        if reason.is_hopeless(size):
            named = [(it.name, it.shape) for it in shapes.edges]
            more = bend_after(edge, named)
            more = more or sharp_end_after(edge, (it for _, it in named))
            wrong = replace(wrong, why=wrong.why + more)
        refusal = WrongFields([wrong])
        refusal.ran_out_of_time = (
            error.ran_out_of_time or search.has_run_out or failed.has_run_out
        )
        return refusal

    def _say(self, reason: Reason, g: int, name: str, place: int, size: float) -> Wrong:
        """What to say about an edge that can't be done. Only what was tried."""
        is_fillet = self.step.kind == "fillet"
        do, done = ("round", "rounded") if is_fillet else ("bevel", "bevelled")
        here = f"groups/item {g + 1}"
        where = f"{here}/edges/item {place}"
        together = " together with the other edges" if reason.is_together else ""
        if reason.way_out == "size":
            message = f'"{name}" can\'t be {done} by {size:g} mm'
            message += f"{together} here. " if together else ". "
            message += "All of them work" if together and reason.is_for_all else ""
            message = message if message[-1] != " " else f"{message}It works"
            message += f" up to about {reason.size:g} mm."
            size_name = list(self._groups())[g][0]
            return Wrong(f"{here}/{size_name}", message, about=where)
        message = f'Open CASCADE can\'t {do} "{name}"'
        if reason.earlier:
            message += f" after {reason.earlier}, which ends beside it."
        else:
            message += f"{together} here."
        message += {
            "earlier step": f" It works if you add this edge to {reason.earlier} "
            "instead.",
            "own step": " It works in a step of its own after this one.",
            "none": " No size that was tried works.",
        }[reason.way_out]
        return Wrong(where, message)

    def _add_copies(
        self, finder: EdgeFinder, groups: list[Group], called: list[list[_Called]]
    ) -> None:
        """The same edges on the copies of arrays. One that is in the step itself keeps
        the size that it has there."""
        taken = {edge for group in groups for edge in group.edges}
        arrays = [it.for_spread for it in self.arrays]
        made_by = {
            other: array
            for array in self.arrays
            if array.flip
            for _, _, names in self._groups()
            for name in names
            for copy in array.copies
            if (other := renamed(name, array.inside, array.id, copy))
        }
        for (_, _, names), group, own in zip(
            self._groups(), groups, called, strict=True
        ):
            for place, name in enumerate(names, 1):
                for copy in spread([name], arrays):
                    if copy == name:
                        continue
                    for edge in edges_on_copy(finder, name, copy, made_by.get(copy)):
                        if edge not in taken:
                            taken.add(edge)
                            group.edges.append(edge)
                            own.append(_Called(copy, place))

    def _groups(self) -> Iterator[tuple[str, float | str, list[str]]]:
        for group in self.step.groups:
            if isinstance(group, FilletGroup):
                yield "radius", group.radius, group.edges
            else:
                yield "distance", group.distance, group.edges

    def _explain(self, error: NotBlended, size: float, name: str, place: int) -> Wrong:
        """What to say where the cause is known, or why it can't be found out."""
        here = f"groups/item {error.group + 1}"
        size_name = list(self._groups())[error.group][0]
        done = "rounded" if self.step.kind == "fillet" else "bevelled"
        about = {
            "smooth": f'The faces beside "{name}" run on into each other, or all '
            f"but, so there is nothing to be {done}. Take it out.",
            "clash": f'"{name}" runs on smoothly into an edge with another size. Give '
            "both the same size, or take one out.",
            "twice": f'"{name}" is an edge that has another size in this step already, '
            "maybe by another name. Take one of them out.",
            "touching": f'"{name}" ends where two walls only just touch, so it can\'t '
            f"be {done}. Move or resize one of them a little.",
        }
        if why := about.get(error.why):
            return Wrong(f"{here}/edges/item {place}", why)
        if error.why == "uneven":
            message = f'"{name}" can\'t be bevelled by {size:g} mm, as Open CASCADE '
            message += "makes that wider at one end than at the other. Draw the bevel "
            message += "in the sketch instead."
            return Wrong(f"{here}/edges/item {place}", message)
        if error.is_unsure:
            message = f'"{name}", or an edge before it in this step, can\'t be {done}. '
            message += "Finding out which takes too long, so try them one by one."
            return Wrong(f"{here}/edges/item {place}", message)
        if error.why == "slow":
            message = f'Open CASCADE takes too long when "{name}" is {done} by '
            message += f"{size:g} mm, so it was stopped."
            return Wrong(f"{here}/edges/item {place}", message)
        assert error.why == "busy"
        return Wrong(f"{here}/{size_name}", TOO_BUSY)


@dataclass
class _Failed:
    """An edge that can't be rounded or bevelled, to find out what is in the way."""

    step: Fillet | Chamfer
    part: NamedSolid
    """As it is right before the step."""
    edge: Edge
    original: Edge
    """The one that the step names. The other can be one on a copy."""
    place: Place
    """The number of its group, and its place there as in the file, counted from 1."""
    size: float
    places: list[list[int]]
    """The same place for every edge of each group, also for those on copies."""
    keep_going: Callable[[], None] = lambda: None
    has_run_out: bool = False


@dataclass(frozen=True)
class _EarlierBlend:
    """A fillet or chamfer that ends beside an edge which fails after it."""

    builder: _Builder
    at: int
    """Its place in the list of steps."""
    step: Fillet | Chamfer
    failed: _Failed
    until: float

    @property
    def name(self) -> str:
        return self.step.name

    def can_take(self, others: Collection[Place]) -> bool:
        failed, step = self.failed, self.failed.step
        if self.step.kind != step.kind or not (before := self._before()):
            return False
        named = {it.shape: it.name for it in find_shapes(before).edges}
        edge = same_edge(failed.original, named)
        if not edge:
            return False
        kept = {(g, failed.places[g][e]) for g, e in others}
        took, left = with_moved(self.step, step, failed.place, kept, named[edge])
        steps = self.builder.steps_until(step.id)
        news = [took if it is self.step else it for it in steps]
        news += [left] if left else []
        # If the earlier one can't take it, nothing after that needs to be built.
        works = self.builder.works_with(news[: self.at + 1], self.until)
        works = works and self.builder.works_with(news, self.until)
        failed.has_run_out |= works is None
        return bool(works)

    def is_in_the_way(self) -> bool:
        if not (before := self._before()):
            return False
        edges = [it.shape for it in find_shapes(before).edges]
        edge = same_edge(self.failed.original, edges)
        if not edge:
            return False
        tries = Tries(self.failed.step.kind, before, self.failed.keep_going)
        works = tries.why_not([Group(self.failed.size, [edge])]) is None
        self.failed.has_run_out |= tries.was_slow
        return works

    def _before(self) -> NamedSolid | None:
        assert self.step.part is not None
        return self.builder.before(self.step.part, self.at)


def with_moved(
    to: Fillet | Chamfer,
    step: Fillet | Chamfer,
    place: Place,
    kept: Collection[Place],
    name: str,
) -> tuple[Fillet | Chamfer, Fillet | Chamfer | None]:
    """Two steps of the same kind, with an edge moved over to the first one with its
    size. The other one only has those that are `kept`, and is None without any."""

    def filled(step: Fillet | Chamfer, groups: list[Any]) -> Fillet | Chamfer:
        return step.model_copy(update={"groups": groups})

    def with_edges(group: Any, edges: list[str]) -> Any:
        return group.model_copy(update={"edges": edges})

    moved = with_edges(step.groups[place[0]], [name])
    took: list[Any] = [*to.groups]
    for at, group in enumerate(took):
        if with_edges(group, [name]) == moved:
            took[at] = with_edges(group, [*group.edges, name])
            break
    else:
        took.append(moved)
    left: list[Any] = []
    for g, group in enumerate(step.groups):
        edges = [it for at, it in enumerate(group.edges, 1) if (g, at) in kept]
        if edges:
            left.append(with_edges(group, edges))
    return filled(to, took), filled(step, left) if left else None


@dataclass(frozen=True)
class _Hollowing:
    """One shell. It can only get at what is in its key: see `_shell`."""

    step: Shell
    formulas: Formulas
    keep_going: Callable[[], None]

    def build(self, part: NamedSolid | None) -> NamedSolid:
        assert part
        shapes = find_shapes(part)
        step = self.step
        wrong: list[Wrong] = []
        usual = self._length(step.thickness, "thickness", wrong)
        thickness = dict.fromkeys(part.names, usual)
        fields = dict.fromkeys(part.names, "thickness")
        picked = {"open": ("open", 0.0, step.open or [])}
        for number, wall in enumerate(step.walls or [], 1):
            size = f"walls/item {number}/thickness"
            own = self._length(wall.thickness, size, wrong)
            picked[f"walls/item {number}/faces"] = (size, own, wall.faces)
        before: dict[Face, str] = {}
        for where, (size, own, names) in picked.items():
            for place, name in enumerate(names, 1):
                here = f"{where}/item {place}"
                try:
                    face = shapes.faces[find("face", name, shapes.faces)].shape
                except NameLost as error:
                    wrong.append(Wrong(here, str(error), name))
                    continue
                if face in before:
                    message = f'"{name}" is the same face as "{before[face]}", which '
                    wrong.append(Wrong(here, f"{message}this has already."))
                before[face] = name
                thickness[face], fields[face] = own, size
        if wrong:
            raise WrongFields(wrong)
        try:
            walls = Walls(thickness, step.outward)
            return hollow(step.id, part, walls, self.keep_going)
        except NotHollowed as error:
            called = {face.shape: face.name for face in shapes.faces}
            refusal = WrongFields([self._explain(error, thickness, fields, called)])
            refusal.ran_out_of_time = error.ran_out_of_time
            raise refusal from error

    def _length(self, size: float | str, field: str, wrong: list[Wrong]) -> float:
        try:
            length = self.formulas.length(size)
        except FormulaError as error:
            _raise_if_too_deep(error)
            wrong.append(Wrong(field, str(error)))
            return 0.0
        if length <= 0:
            wrong.append(Wrong(field, "The thickness has to be more than 0."))
        return length

    def _explain(
        self,
        error: NotHollowed,
        thickness: Mapping[Face, float],
        fields: Mapping[Face, str],
        called: Mapping[Face, str],
    ) -> Wrong:
        """What to say, at the field that made the wall where it fails."""
        face, other = error.face, error.other
        field = fields[face] if face else "thickness"
        name = f'"{called[face]}"' if face else ""
        other_name = f'"{called[other]}"' if other else ""
        wall = thickness[face] if face else 0.0
        match error.why:
            case "apart":
                message = (
                    "This part is in several pieces, and only one solid piece can "
                )
                return Wrong("part", f"{message}be hollowed out.")
            case "hollow":
                message = (
                    "This part is hollow inside already. A closed hollow can only "
                )
                return Wrong("part", f"{message}be made once.")
            case "nothing":
                message = "Every face is open, so there are no walls. Take one out."
                return Wrong("open", message)
            case "pieces" if face:
                message = f"Without the open faces, the wall at {name} is cut off from "
                message += "the others, and the part would fall apart. Open that one "
                return Wrong("open", f"{message}too, or one less.")
            case "clash" if face and other:
                message = f"{name} runs on smoothly into {other_name}. "
                if thickness[face] and thickness[other]:
                    message += "Give both the same thickness."
                    is_usual = fields[face] == "thickness"
                    return Wrong(fields[other if is_usual else face], message)
                shut = name if thickness[face] else other_name
                message += f"Open {shut} too, or make the shell before the rounding."
                return Wrong("open", message)
            case "room" if face and other and error.size is not None:
                far = f"{a_little_less(error.size, digits=3):g} mm"
                where = f"Across {name} there are only {far}"
                if face != other:
                    where = f"Between {name} and {other_name} there are only {far}"
                both = f"walls of {wall:g} mm"
                if not thickness[other]:
                    both = f"a wall of {wall:g} mm"
                elif thickness[other] != wall:
                    both = f"walls of {wall:g} and {thickness[other]:g} mm"
                return Wrong(field, f"{where}. That leaves no room for {both}.")
            case "round" if error.size is not None:
                radius = a_little_less(error.size, digits=3)
                message = f"{name} has a radius of {radius:g} mm, "
                message += f"which doesn't work with a wall of {wall:g} mm. "
                message += "Make the wall clearly thinner, or the shell before the "
                return Wrong(field, f"{message}rounding.{self._works(error, field)}")
            case "bend":
                message = f"{name} bends too tightly for a wall of {wall:g} mm."
                return Wrong(field, message + self._works(error, field))
            case "end":
                message = f"{name} has a curve that ends at a point without a handle, "
                message += "and no wall can be made along that. Give the curve a "
                return Wrong(field, f"{message}handle at both ends.")
            case "stands" if face and other:
                message = f"The wall at {name} stands on {other_name}, which is open, "
                message += "and Open CASCADE can't make that. Open both, or neither."
                return Wrong("open", message)
            case "slow":
                message = (
                    "Open CASCADE takes too long with walls of this thickness, so "
                )
                return Wrong(field, f"{message}it was stopped. Try another one.")
            case "busy":
                return Wrong(field, TOO_BUSY)
            case _:
                where = f" at {name}" if face else ""
                message = f"The walls don't come out right{where}."
                works = self._works(error, field)
                return Wrong(field, message + (works or " Try another thickness."))

    def _works(self, error: NotHollowed, field: str) -> str:
        """The largest thickness that works, if there is only one to change."""
        if not error.works or self.step.walls or field != "thickness":
            return ""
        size = self.formulas.length(self.step.thickness) * error.works
        return f" It works up to about {a_little_less(size):g} mm."


def _faces_in(step: Shell) -> list[tuple[str, str]]:
    texts = strings(step.model_dump(warnings=False, include={"open", "walls"}))
    return [(where, text) for where, key, text in texts if key in {"open", "faces"}]


def _edges_in(step: Fillet | Chamfer) -> list[tuple[str, str, str]]:
    texts = strings(step.model_dump(warnings=False, include={"groups"}))
    return [it for it in texts if it[1] == "edges"]


def _spots(fixed: Fixed) -> Plain:
    return fixed.radius, fixed.rho, fixed.endless, tuple(fixed.points)


AGAIN = "Pick it again, or delete this and project it again."


def _quarters_in(sketch: Sketch) -> dict[str, Among]:
    """The quarters of tilted circles that are projected into it."""
    circles: dict[frozenset[str], dict[str, str]] = {}
    for rule in sketch.constraints:
        name = rule.items[1] if rule.kind == "projected" else ""
        if part := read_quarter(name):
            circles.setdefault(part.faces, {})[name] = part.toward
    found: dict[str, Among] = {}
    for names in circles.values():
        for at, name in enumerate(names):
            if part := read_quarter(name):
                towards = tuple(names.values())
                found[f"{name}{WHOLE}"] = Among(part.edge, towards, at)
    return found


def _whole(plane: Plane, edge: Edge, among: Among | None) -> Fixed:
    """All of an edge for `projected`, or a quarter of it if it is a tilted circle."""
    seen = all_of(plane, edge)
    if among:
        try:
            return quarter(plane, edge, seen, among)
        except NoQuarter as error:
            # Picking takes nothing but a tilted circle in place of another.
            hint = "Delete these curves, and project it again."
            hint = AGAIN if seen == TILTED else hint
            raise StepError(f"{error} {hint}") from error
    if seen == TILTED:
        message = f"{TILTED} Delete this, and project it again. In Python, those four "
        raise StepError(f"{message}are sketch.quarters(edge).")
    if isinstance(seen, str):
        raise StepError(f"{seen} Delete this, or project something else.")
    return seen


def edge_drawn(sketch: SketchResult, item: str) -> Edge:
    """A shape of a solved sketch in space. Raises `SketchError` if it has a problem."""
    source = sketch.flat.source
    shape = next(it for it in source.shapes if it.id == item)
    alone = source.model_copy(update={"shapes": [shape]})
    flat = read_shapes(alone, sketch.solved, guides=True)[item]
    return edge_in_space(flat, sketch.plane)


def _why_not_whole(step: Marker) -> str:
    """Why this can't be projected."""
    name = f"{step.id}/{step.kind}"
    if isinstance(step, PointStep | UcsStep):
        return f"{name} is a point. {NOT_A_POINT}"
    message = f"{name} has no ends, so it can't be projected. A constraint or a"
    return f"{message} dimension can use it."


def _axes(plane: Plane) -> tuple[Triple, Triple]:
    x, y = plane.x_dir, plane.y_dir
    return (x.X, x.Y, x.Z), (y.X, y.Y, y.Z)


def _raise_if_too_deep(error: Exception) -> None:
    """How deeply a formula can be nested depends on what called this, and that isn't in
    any key. So this refusal can't be remembered."""
    cause: BaseException | None = error
    while cause:
        if isinstance(cause, RecursionError):
            raise error
        cause = cause.__cause__ or cause.__context__  # `from None` leaves it there.


def _moved(plane: Plane, by: Vector) -> Plane:
    return Plane(plane.origin + by, plane.x_dir, plane.z_dir)


def _about_same(a: float, b: float) -> bool:
    """So near that only a closer look can tell."""
    return abs(a - b) <= 1e-6 * max(a, b)


def _names_on(joint: Relationship) -> Iterator[tuple[int, str, str]]:
    """What a relationship names: which side, the field, and the name."""
    for number, side in enumerate(joint.sides, 1):
        there = f"sides/item {number}"
        for where, key, text in strings(side.model_dump(warnings=False), there):
            if key in GEOMETRY:
                yield number, where, text


def _point_in(place: BaseModel, field: str) -> PointRef | None:
    """The point that this field of a place belongs to, such as `place/at/on` or
    `place/through/item 2/on`."""
    at: object = place
    for name in field.split("/")[1:-1]:
        if name.startswith("item ") and isinstance(at, (tuple, list)):
            at = at[int(name.removeprefix("item ")) - 1]
        else:
            at = getattr(at, name, None)
    return at if isinstance(at, PointRef) else None


def _find_candidates(solid: NamedSolid) -> Candidates:
    shapes = find_shapes(solid)

    faces: dict[GeomType | None, list[tuple[str, list[str]]]] = {
        GeomType.PLANE: [],
        GeomType.CYLINDER: [],
        None: [],
    }
    for face in shapes.faces:
        if face.lasting:
            kind = face.shape.geom_type
            alike = faces[kind if kind in faces else None]
            alike.append((face.name, solid.names[face.shape]))

    def edges(kind: GeomType) -> list[str]:
        return [
            edge.name
            for edge in shapes.edges
            if edge.lasting and edge.shape.geom_type == kind
        ]

    return Candidates(
        faces=faces[GeomType.PLANE],
        edges=edges(GeomType.LINE),
        round_faces=faces[GeomType.CYLINDER],
        other_faces=faces[None],
        round_edges=edges(GeomType.CIRCLE),
        other_edges=[
            edge.name
            for edge in shapes.edges
            if edge.lasting
            and edge.shape.geom_type not in {GeomType.LINE, GeomType.CIRCLE}
        ],
        corners=[
            corner.name
            for corner in shapes.corners
            if corner.lasting and not corner.on_seam
        ],
    )
