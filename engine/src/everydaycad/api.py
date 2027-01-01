"""The Python API: make a model, change it, measure it and take its picture.

A `Model` only edits the data of its file. Solids are rebuilt from that data when
something asks for them, so they always match it. Loading this module doesn't load the
CAD libraries, which take seconds. The first measurement does.
"""

import itertools
import math
import re
import warnings
from collections.abc import (
    Callable,
    Collection,
    Iterable,
    Iterator,
    Mapping,
    MutableMapping,
    Sequence,
    Set,
)
from contextlib import suppress
from copy import deepcopy
from dataclasses import KW_ONLY, dataclass, replace
from functools import wraps
from itertools import chain, count, pairwise
from pathlib import Path
from typing import (
    TYPE_CHECKING,
    Any,
    Literal,
    Required,
    TypedDict,
    Unpack,
    cast,
    overload,
    override,
)

from pydantic import BaseModel, ValidationError

from everydaycad import (
    apart,
    belonging,
    bending,
    disk,
    duplicating,
    format,
    freeing,
    imports,
    pictures,
    removing,
    renaming,
    repeating,
    reshape,
    saving,
    syncing,
    working,
    works,
)
from everydaycad import format_types as ft
from everydaycad import materials as looks
from everydaycad.apart import change_texts
from everydaycad.brought import let_names_follow
from everydaycad.closest import closest, instead, is_typo, quoted
from everydaycad.format import FormatError, Note, NotFound, Problem
from everydaycad.format_types import Size
from everydaycad.formulas import Formulas
from everydaycad.freeing import Turns
from everydaycad.guard import guard_all
from everydaycad.imports import ImportFiles
from everydaycad.kept import SUFFIX, Author, Seen, Source, look, sha256
from everydaycad.merge import Side, shared_parts
from everydaycad.mirroring import keep_mirrored, leading
from everydaycad.order import why_not_copy
from everydaycad.placing import AXES, DRAWN, Placing, in_wholes, moving, turning

if TYPE_CHECKING:
    from build123d import Axis as ExactAxis
    from build123d import Compound, Solid, Vector
    from build123d import Edge as ExactEdge
    from build123d import Plane as ExactPlane

    from everydaycad.areas import SketchAreas
    from everydaycad.assembling import Assembly, Loose
    from everydaycad.cutaway import Axis as CutAxis
    from everydaycad.cutaway import Cut
    from everydaycad.effects import Effects
    from everydaycad.importing import Contents, ImportedSolid
    from everydaycad.joints import Value
    from everydaycad.looks import Light
    from everydaycad.measure import Corner, Edge, Exact, Face, Measured
    from everydaycad.measure import Place as Spot
    from everydaycad.memory import Memory
    from everydaycad.meshes import Mesh as TriangleMesh
    from everydaycad.meshes import MeshContents
    from everydaycad.meshing import Fineness
    from everydaycad.motion import Motion, Sway
    from everydaycad.outside import Outside
    from everydaycad.overlaps import Overlap
    from everydaycad.picture import Camera as ExactCamera
    from everydaycad.picture import View
    from everydaycad.rebuild import Rebuild, SketchResult
    from everydaycad.relations import Place
    from everydaycad.sizes import Kind
    from everydaycad.whereabouts import JointWhere, RelationshipWhere

type Lens = Literal["perspective", "orthographic"]
"""How a camera sees: with what is far away smaller, or everything at one scale."""

type Dependents = Literal["refuse", "remove", "keep"]
"""What to do with the steps that need one that is taken out."""

MOST_PULLS = 200  # for one drag, which takes a second or two at worst
HERE = str(Path(__file__).parent)
"""So that warnings point at the script, not in here."""

CORNERS = ((0, 0), (1, 0), (1, 1), (0, 1))
SIDED = {"distance", "diameter", "horizontal", "vertical"}
"""The dimensions that go one way or the other from something outside a sketch. It is
also in `whichside.py`, which takes longer to load."""


class BuildError(ValueError):
    """The model can't be built as it stands. `problems` says what to fix, and where."""

    def __init__(self, problems: list[Problem], about: str = "") -> None:
        super().__init__("\n".join([*filter(None, [about]), *map(str, problems)]))
        self.about = about
        self.problems = problems


class Lookup[T](Mapping[str, T]):
    """Things by id, or by name when only one has it. For reading, not for changing."""

    def __init__(
        self, what: str, things: dict[str, T], names: Mapping[str, str], hint: str = ""
    ) -> None:
        self._what = what
        self._things = things
        self._names = names
        self._hint = hint

    @override
    def __getitem__(self, key: str) -> T:
        if key in self._things:
            return self._things[key]
        ids = [id for id, name in self._names.items() if name == key]
        if len(ids) == 1:
            return self._things[ids[0]]
        if ids:
            message = f'More than one {self._what} is called "{key}". Use an id: '
            raise NotFound(f"{message}{', '.join(ids)}.")
        if not isinstance(key, str):  # a script can pass anything
            message = f"Find a {self._what} by its id or name, not {key!r}. There is: "
            raise NotFound(f"{message}{', '.join(self._things) or 'none'}.")
        near = closest(key, [*self._things, *self._names.values()])
        message = f'There is no {self._what} "{key}".'
        message += f' Did you mean "{near}"?' if near else ""
        there = ", ".join(self._things) or "none"
        raise NotFound(f"{message} There is: {there}.")

    def __setitem__(self, key: str, value: object) -> None:
        raise TypeError(f"This is only for looking things up. {self._hint}".strip())

    # These two don't need the message, which takes a while in a big model.

    @override
    def __contains__(self, key: object) -> bool:
        return key in self._things or (
            sum(name == key for name in self._names.values()) == 1
        )

    @override
    def get(self, key: str, default: Any = None) -> Any:
        return self[key] if key in self else default  # noqa: SIM401

    @override
    def __iter__(self) -> Iterator[str]:
        return iter(self._things)

    @override
    def __len__(self) -> int:
        return len(self._things)

    @override
    def __repr__(self) -> str:
        return repr(self._things)


class _Copies[T](MutableMapping[str, T]):
    """A copy of each thing, made when it is first asked for. Copying all of a big model
    takes longer than building one more step of it."""

    def __init__(self, things: Mapping[str, T], copy: Callable[[T], T]) -> None:
        self._things = dict(things)
        self._copy = copy
        self._copied: dict[str, T] = {}

    @override
    def __getitem__(self, key: str) -> T:
        if key not in self._copied:
            self._copied[key] = self._copy(self._things[key])
        return self._copied[key]

    @override
    def __setitem__(self, key: str, value: T) -> None:
        self._things[key] = self._copied[key] = value

    @override
    def __delitem__(self, key: str) -> None:
        del self._things[key]
        self._copied.pop(key, None)

    @override
    def __repr__(self) -> str:
        return repr(dict(self))

    @override
    def __contains__(self, key: object) -> bool:
        return key in self._things

    @override
    def __iter__(self) -> Iterator[str]:
        return iter(self._things)

    @override
    def __len__(self) -> int:
        return len(self._things)


def _make[T: BaseModel](model: type[T], /, **fields: object) -> T:
    """Make a piece of the file, or say in plain words what is wrong with it."""
    try:
        return model.model_validate(fields)
    except ValidationError as error:
        raise ValueError(format.explain(error, fields)) from None


def new(name: str) -> "Model":
    """Start an empty model, with one document of this name."""
    file = ft.EcadFile(version=2, variables=[], documents=[])
    id = format.new_id(file, "document", name)
    document = ft.EcadDocument(id=id, name=name, parts=[], steps=[], joints=[])
    file.documents.append(document)
    return Model(file)


def open(path: str | Path, *, by: str = "") -> "Model":
    """Open a file, to look at it or change it. `save` puts the changes back in it.

    Until your script ends, the app shows that it is working on the file. `by` is your
    name, for that.
    """
    seen = look(Path(path))
    model = Model(format.parse(seen.data)[0], seen)
    format.say_left_out(seen.path, seen.data)
    working.mark(seen.path, by.strip())
    model.path = Path(path)
    return model


def _source(seen: Seen) -> ft.BasedOn:
    return ft.BasedOn(file=seen.path.name, sha256=sha256(seen.data))


type Flat = "str | Plane | Ucs | Face"
"""Something flat: "XY", "XZ", "YZ", a face, a plane or a UCS."""
type Straight = "str | Axis | Ucs | Edge | Face"
"""Something straight: "X", "Y", "Z", an edge, a round face, a line of a sketch, an
axis, or a UCS, which goes by its z."""
type Around = Literal["X", "Y", "Z"] | tuple[float, float, float]
"""The line that a part turns around: an axis, or a direction."""

type Spotted = "str | Point | Plane | Ucs | Corner | Edge | Face"
"""Something with one point that is meant, as in `Part.add_point`."""


class PlaneWords(TypedDict, total=False):
    """The ways to place a plane. `Part.add_plane` says what they mean."""

    toward_x: Size
    toward_y: Size
    at: tuple[Size, Size]
    offset: Size
    face: "str | Face"
    between: tuple[Flat, Flat]
    through: "Spotted | tuple[Spotted, Spotted, Spotted]"
    square_to: Straight
    touching: "str | Face"
    angle: Size


class AxisWords(TypedDict, total=False):
    """The ways to place an axis. `Part.add_axis` says what they mean."""

    through: "Spotted | tuple[Spotted, Spotted]"
    square_to: Flat
    where: tuple[Flat, Flat]
    reverse: bool


class PointWords(TypedDict, total=False):
    """The ways to place a point. `Part.add_point` says what they mean."""

    on: Flat
    offset: Size
    where: "tuple[Straight, Flat | Straight]"


class UcsWords(TypedDict, total=False):
    """How a UCS lies. `Part.add_ucs` says what they mean."""

    z: "Flat | Straight"
    x: "Flat | Straight"
    reverse: bool
    turn: Size
    offset: tuple[Size, Size, Size]


@dataclass(frozen=True)
class JointPlace:
    """Where a joint sits on a part, when a face or an edge alone doesn't say enough.

    It works like `Part.add_ucs`: `at` is a point, and `z` and `x` are what its z and x
    go by. `reverse` turns it over, `turn` is in degrees around z, and `offset` moves it
    along its own x, y and z. A joint turns around z and slides along it.

    Without a `JointPlace`, z goes by what the joint sits on: the way a flat face faces,
    or along an edge or the axis of a round one. A point or a corner has no way of its
    own, so there z is the Z of the document.

    For `at`, two flat things in brackets are halfway between the two, such as
    `JointPlace((slot_left, slot_right))`. z then goes the way that the first one faces.
    """

    at: "Spotted | Pair"
    _: KW_ONLY
    z: "Flat | Straight | None" = None
    x: "Flat | Straight | None" = None
    reverse: bool = False
    turn: Size = 0
    offset: tuple[Size, Size, Size] = (0, 0, 0)


type Related = "Flat | Straight | Spotted"
"""One side of a relationship: something flat, straight or round, or a point."""
type Pair = "tuple[Flat, Flat]"
"""Two flat things, for what is halfway between them."""
type Span = tuple[Size | None, Size | None]
"""From where to where something goes. None if it doesn't stop on that side."""
type Seated = "JointPlace | Spotted | Pair"
"""Where a joint sits: a face, an edge, a corner, a point, a plane, a UCS, halfway
between two flat things, or a `JointPlace` made of those."""


class CutWords(TypedDict, total=False):
    """A cut along something flat, for `Model.picture`."""

    on: Required[Flat]
    distance: Size


class _Repeats[T]:
    """What a part and a model share: repeating things, as the Array tool in the app
    does. A part repeats its own steps, and a model whole parts."""

    def array_line(
        self,
        what: "T | str | Iterable[T | str]",
        along: "Straight | None" = None,
        distance: Size | None = None,
        *,
        count: Size,
        by: tuple[Size, Size, Size] | None = None,
        to_last: bool = False,
        both_ways: bool = False,
        reverse: bool = False,
        skip: "Iterable[int]" = (),
        name: str | None = None,
        description: str | None = None,
    ) -> "Array":
        """Repeat something in a row.

        On a part, `what` is one or several steps that add to it or cut it, and the
        copies are part of that part. On a model it is one or several whole parts, and
        each copy is a part of its own that follows the original. It can also be another
        array, which makes a grid.

        `along` is an axis, an edge, or "X", "Y" or "Z", and `distance` is how far from
        one to the next. Or give `by=(20, 10, 0)` in place of both. With `to_last` that
        is how far the last one is from the original. `count` is how many there are in
        all, with the original. It can be a formula.

        With `both_ways` the original is the middle one, so a hole on the center line
        makes a centered row. `count` then has to be odd, and with `to_last` the
        distance is from end to end. 2 and 3 are next to the original, 4 and 5 next to
        those, and so on.

        The original is number 1, and the copies go on from 2. A number stays with its
        copy when the count changes. `skip=[3, 4]` leaves those out.

        A fillet or chamfer on the original goes on every copy as well, whether you add
        it before the array or after it. One on a copy is only there. `Array.called`
        gives the names of faces and edges on copies.
        """
        _, home = self._array_home(what)
        axis = None if along is None else _name(home, along)
        shape = _make(
            ft.LineArray,
            kind="line",
            count=count,
            axis=axis,
            distance=distance,
            by=by,
            to_last=_yes(to_last),
            both_ways=_yes(both_ways),
            reverse=_yes(reverse),
        )
        return self._add_array(what, shape, skip, name, description)

    def array_circle(
        self,
        what: "T | str | Iterable[T | str]",
        around: "Straight",
        *,
        count: Size | None = None,
        distance: Size | None = None,
        angle: Size | None = None,
        both_ways: bool = False,
        reverse: bool = False,
        skip: "Iterable[int]" = (),
        name: str | None = None,
        description: str | None = None,
    ) -> "Array":
        """Repeat something around an axis, at the distance from it where the original
        is. The copies turn along. `what` and the rest is as for `array_line`.

        `around` is an axis, a straight edge, a round face, or "X", "Y" or "Z". They go
        all the way around, or over an `angle`, by the right-hand rule. Give `count`, or
        the `distance` between two along the circle. With `both_ways` the original is
        the middle one, and half of the `angle` goes each way.
        """
        _, home = self._array_home(what)
        axis = _name(home, around)
        shape = _make(
            ft.CircleArray,
            kind="circle",
            axis=axis,
            count=count,
            distance=distance,
            angle=angle,
            both_ways=_yes(both_ways),
            reverse=_yes(reverse),
        )
        return self._add_array(what, shape, skip, name, description)

    def array_curve(
        self,
        what: "T | str | Iterable[T | str]",
        path: "Alongs",
        *,
        count: Size | None = None,
        distance: Size | None = None,
        align: bool = True,
        reverse: bool = False,
        skip: "Iterable[int]" = (),
        name: str | None = None,
        description: str | None = None,
    ) -> "Array":
        """Repeat something along lines, curves and edges, which are given as for
        `Part.sweep`. `what` and the rest is as for `array_line`.

        It starts at the place on the curve that is nearest to the original, and goes on
        to its end. Give `count`, or the `distance` between two along the curve. With
        `align` each copy turns the way the curve does, and without it they all face the
        way the original does.
        """
        model, home = self._array_home(what)
        along = _sweep_path(model, home, path, False)
        assert isinstance(along, ft.AlongPath)
        shape = _make(
            ft.CurveArray,
            kind="curve",
            path=along.items,
            count=count,
            distance=distance,
            align=_yes(align),
            reverse=_yes(reverse),
        )
        return self._add_array(what, shape, skip, name, description)

    def array_transform(
        self,
        what: "T | str | Iterable[T | str]",
        *,
        count: Size,
        by: tuple[Size, Size, Size] | None = None,
        around: "Straight | None" = None,
        angle: Size | None = None,
        skip: "Iterable[int]" = (),
        name: str | None = None,
        description: str | None = None,
    ) -> "Array":
        """Repeat something, with each copy turned and then moved from the one before
        it. That makes a spiral or a stair. `what` and the rest is as for `array_line`.

        `around` is what each one is turned around, by `angle`, and `by` how far it is
        moved along X, Y and Z.
        """
        _, home = self._array_home(what)
        axis = None if around is None else _name(home, around)
        shape = _make(
            ft.TransformArray,
            kind="transform",
            count=count,
            by=by,
            axis=axis,
            angle=angle,
        )
        return self._add_array(what, shape, skip, name, description)

    def array_points(
        self,
        what: "T | str | Iterable[T | str]",
        sketch: "Sketch | str",
        first: str,
        *,
        skip: "Iterable[str]" = (),
        name: str | None = None,
        description: str | None = None,
    ) -> "Array":
        """Repeat something at the points of a sketch. `what` is as for `array_line`.

        `first` is the point where the original is, such as "p1". Every other point that
        no line or curve ends at gets a copy. A copy goes by the id of its point, also
        in `skip`: `skip=["p4"]`.
        """
        model, _ = self._array_home(what)
        found = model.sketches[sketch] if isinstance(sketch, str) else sketch
        shape = _make(ft.PointsArray, kind="points", sketch=found.id, first=first)
        return self._add_array(what, shape, skip, name, description)

    def _array_home(self, what: object) -> "tuple[Model, ft.EcadDocument]":
        raise NotImplementedError

    def _add_array(
        self,
        what: "T | str | Iterable[T | str]",
        shape: "ArrayShape",
        skip: "Iterable[int | str]",
        name: str | None,
        description: str | None,
    ) -> "Array":
        raise NotImplementedError


class Model(_Repeats["Part | Array"]):
    """A file's data. `file` holds all of it, and can be edited directly too."""

    def __init__(
        self,
        file: ft.EcadFile,
        seen: Seen | None = None,
        memory: "Memory | None" = None,
        folder: Path | None = None,
    ) -> None:
        """`folder` is where its pictures and imported files are, if it isn't in a file
        itself."""
        self.file = file
        self.path = seen.path if seen else None
        """The file this was opened from, or last saved as."""
        self._source: ft.BasedOn | None = None
        self._seen: list[Seen] = []
        """The versions this was made from. The first is of its own file."""
        self._base: ft.EcadFile | None = None
        """Its own file, when this model had everything that was in it."""
        self._asked: dict[str, str] = {}
        self._is_gone = False
        if seen:
            self._remember(seen)
        self._folder = folder
        self._built: tuple[tuple[object, ...], Rebuild] | None = None
        self._built_from: tuple[object, ...] | None = None
        """What there was when it was last built, to see that nothing changed."""
        self._memory = memory
        self._triangles: int | None = None
        self._flat_size: tuple[float, float] | None = None
        self._measured: dict[str, Measured] = {}
        self._pictures: dict[str, bytes] = {}
        """Pictures to trace that `save` still has to put beside the file."""
        self._imports: dict[str, bytes] = {}
        """Files to import from that `save` still has to put beside the file."""
        self._in_place: dict[str, tuple[Placing, Measured]] = {}
        self._assembled: dict[str, tuple[object, Assembly]] = {}

    # What is in it. Each of these finds things by id, or by name.

    @property
    def variables(self) -> Lookup[Size]:
        values = {variable.name: variable.value for variable in self.file.variables}
        return Lookup("variable", values, {}, "Use set_variable to change one.")

    @property
    def parts(self) -> Lookup["Part"]:
        found = {p.id: Part(self, p, d) for d in self.file.documents for p in d.parts}
        return Lookup("part", found, {id: part.name for id, part in found.items()})

    @property
    def documents(self) -> Lookup["Document"]:
        """Most files have one."""
        found = {home.id: Document(self, home) for home in self.file.documents}
        return Lookup("document", found, {id: it.name for id, it in found.items()})

    @property
    def steps(self) -> Lookup["AnyStep"]:
        """Every step of any kind, in order."""
        found = {
            id: step
            for document in self.documents.values()
            for id, step in document.steps.items()
        }
        return Lookup("step", found, {id: step.name for id, step in found.items()})

    @property
    def sketches(self) -> Lookup["Sketch"]:
        return self._find("sketch", Sketch)

    @property
    def planes(self) -> Lookup["Plane"]:
        """Every plane that was added. XY, XZ and YZ are always there."""
        return self._find("plane", Plane)

    @property
    def axes(self) -> Lookup["Axis"]:
        """Every axis that was added. X, Y and Z are always there."""
        return self._find("axis", Axis)

    @property
    def points(self) -> Lookup["Point"]:
        """Every point that was added. Those of a sketch are in the sketch."""
        return self._find("point", Point)

    @property
    def ucs(self) -> Lookup["Ucs"]:
        """Every coordinate system that was added."""
        return self._find("UCS", Ucs)

    @property
    def extrudes(self) -> Lookup["Extrude"]:
        """Everything extruded or cut."""
        return self._find("extrude", Extrude)

    @property
    def revolves(self) -> Lookup["Revolve"]:
        """Everything revolved, cuts included."""
        return self._find("revolve", Revolve)

    @property
    def sweeps(self) -> Lookup["Sweep"]:
        """Everything swept along a path or a helix, cuts included."""
        return self._find("sweep", Sweep)

    @property
    def lofts(self) -> Lookup["Loft"]:
        """Everything that goes from one outline to another, cuts included."""
        return self._find("loft", Loft)

    @property
    def fillets(self) -> Lookup["Fillet"]:
        return self._find("fillet", Fillet)

    @property
    def chamfers(self) -> Lookup["Chamfer"]:
        return self._find("chamfer", Chamfer)

    @property
    def shells(self) -> Lookup["Shell"]:
        """Everything that hollows out a part."""
        return self._find("shell", Shell)

    @property
    def threads(self) -> Lookup["Thread"]:
        """Every step that marks a round face as threaded. For the faces that have one,
        copies too, look at `Face.threads` of each in `Part.faces`."""
        return self._find("thread", Thread)

    @property
    def combines(self) -> Lookup["Combine"]:
        """Every step that joins parts, cuts one with another, or keeps what they
        share."""
        return self._find("combine", Combine)

    @property
    def arrays(self) -> Lookup["Array"]:
        """Everything that repeats steps or whole parts."""
        return self._find("array", Array)

    @property
    def mirrors(self) -> Lookup["Mirror"]:
        """The mirrors of parts and of steps by id, in every document. A mirror image
        that is a part of its own is in `inserts`."""
        return self._find("mirror", Mirror)

    @property
    def imports(self) -> Lookup["Import"]:
        """Everything that comes from another CAD program, one for each solid."""
        return self._find("import", Import)

    @property
    def meshes(self) -> Lookup["Mesh"]:
        """Everything that comes from an STL or OBJ file."""
        return self._find("mesh", Mesh)

    @property
    def inserts(self) -> Lookup["Insert"]:
        """Every copy that follows a part, by the step that makes it."""
        return self._find("inserted part", Insert)

    def _find[T: "AnyStep"](self, what: str, kind: type[T]) -> Lookup[T]:
        found = {
            step.id: step
            for home in self.file.documents
            for data in home.steps
            if isinstance(step := _step(self, data, home), kind)
        }
        return Lookup(what, found, {id: step.name for id, step in found.items()})

    @property
    def joints(self) -> Lookup["Joint"]:
        found = {
            j.id: Joint(self, j, d)
            for d in self.file.documents
            for j in d.joints
            if not isinstance(j, ft.Relationship)
        }
        return Lookup("joint", found, {id: it.name for id, it in found.items()})

    @property
    def relationships(self) -> Lookup["Relationship"]:
        """What was added with add_align, add_angle, add_center and add_tangent."""
        found = {
            j.id: Relationship(self, j, d)
            for d in self.file.documents
            for j in d.joints
            if isinstance(j, ft.Relationship)
        }
        return Lookup("relationship", found, {id: it.name for id, it in found.items()})

    @property
    def rigid_groups(self) -> Lookup["RigidGroup"]:
        """The rigid groups, which hold parts together as one."""
        homes = self.file.documents
        found = {
            it.id: RigidGroup(self, it, d) for d in homes for it in d.rigid_groups or []
        }
        return Lookup("rigid group", found, {id: it.name for id, it in found.items()})

    @property
    def cameras(self) -> Lookup["Camera"]:
        """The views that someone saved with a name."""
        homes = self.file.documents
        found = {it.id: Camera(self, it, d) for d in homes for it in d.cameras or []}
        return Lookup("camera", found, {id: it.name for id, it in found.items()})

    @property
    def materials(self) -> Lookup["Material"]:
        """Every material that a part can have, by id or name: those that are built in,
        and your own from `add_material`."""
        found = {id: Material(self, id) for id in looks.materials_in(self.file)}
        names = {it.id: it.name for it in self.file.materials or []}
        return Lookup("material", found, names, "Use add_material.")

    def add_material(
        self,
        name: str,
        *,
        base: ft.BuiltInMaterial = "plain",
        color: str | None = None,
        shaded_color: str | None = None,
    ) -> "Material":
        """Make a material of your own, which any part in the file can have.

        `base` is the built-in material that it is like in all but its color:
        `add_material("Red felt", base="felt", color="#c0392b")`. Without a color it
        has that of its base. See `Material` for what each of these is."""
        if color is None:
            color = looks.KNOWN[base].look.color
        id = format.new_id(self.file, "material", name)
        own = _make(
            ft.OwnMaterial,
            id=id,
            name=name,
            base=base,
            color=color,
            shaded_color=None if shaded_color == color else shaded_color,
        )
        self.file.materials = [*(self.file.materials or []), own]
        return Material(self, id)

    def _material(self, material: "Material | str") -> "Material":
        """One of this model, by whatever a script calls it."""
        if isinstance(material, Material):
            if material._model is not self:
                raise ValueError(f'Material "{material.id}" isn\'t in this model.')
            material._check_here()
            return material
        return self.materials[material]

    # Changing it

    @property
    def variable_descriptions(self) -> Lookup[str]:
        """What it says beside each variable that has a description."""
        variables = self.file.variables
        said = {it.name: it.description for it in variables if it.description}
        return Lookup("variable with a description", said, {}, "Use set_variable.")

    @property
    def unit(self) -> Literal["mm", "in"]:
        """What the app shows sizes in, and takes a plain number for that someone types
        there: "mm" or "in". Set it to change that.

        It changes nothing for a script: every number here is still in mm, whatever this
        says, and `"3/4 in"` is a size in both.
        """
        return self.file.unit

    @unit.setter
    def unit(self, unit: Literal["mm", "in"]) -> None:
        if unit not in ("mm", "in"):
            raise ValueError(f'The unit of a file is "mm" or "in", not "{unit}".')
        self.file.unit = unit

    def set_variable(
        self, name: str, value: Size, *, description: str | None = None
    ) -> None:
        """Add a variable, or change it. Leaving out the description keeps the old
        one, and "" takes it away."""
        self._check_variable_name(name)
        changed = _make(
            ft.Variable, name=name, value=value, description=description or None
        )
        variables = [v for v in self.file.variables if v.name != name]
        Formulas([*variables, changed]).quantity(name)  # refuses a bad formula
        for variable in self.file.variables:
            if variable.name == name:
                variable.value = value
                if description is not None:
                    variable.description = changed.description
                self._follow_arrays()
                return
        others = [it.name for it in self.file.variables if is_typo(name, it.name)]
        if others:
            text = f'This adds a new variable "{name}", next to "{others[0]}". If you '
            text += f'meant that one, use remove_variable("{name}") and set it instead.'
            warnings.warn(text, skip_file_prefixes=(HERE,))
        self.file.variables.append(changed)

    def _follow_arrays(self) -> None:
        """Add and take out the copies of whole parts, if how many can have changed."""
        homes = self.file.documents
        if any(repeating.is_of_parts(step) for home in homes for step in home.steps):
            self.rebuild()

    def work_out(self, size: Size) -> float:
        """The number that a formula or a variable comes to, in mm or degrees."""
        return Formulas(self.file.variables).quantity(size).value

    def rename_variable(self, name: str, new: str) -> None:
        """Give a variable another name. Every formula that uses it follows."""
        variable = self._variable(name)
        if new == name:
            return
        self._check_variable_name(new)
        if new in self.variables:
            raise ValueError(f'There is a variable "{new}" already.')
        _make(ft.Variable, name=new, value=variable.value)
        renaming.rename_variable(self.file, variable, new)

    def remove_variable(self, name: str) -> None:
        """Take out a variable. While a formula uses it, this is refused, and says
        where."""
        variable = self._variable(name)
        _refuse_if_used(f'Variable "{name}"', renaming.uses_of(self.file, name))
        self.file.variables.remove(variable)

    def _variable(self, name: str) -> ft.Variable:
        _ = self.variables[name]  # says what there is, if this isn't
        return next(it for it in self.file.variables if it.name == name)

    @staticmethod
    def _check_variable_name(name: str) -> None:
        if name in format.RESERVED:
            raise ValueError(f'Formulas already use the name "{name}". Pick another.')

    def add_document(self, name: str) -> "Document":
        """Add an empty document, after the others. With more than one, say which one a
        new part, sketch, plane and so on is for, with `document`."""
        id = format.new_id(self.file, "document", name)
        home = _make(ft.EcadDocument, id=id, name=name, parts=[], steps=[], joints=[])
        self.file.documents.append(home)
        return Document(self, home)

    def add_part(
        self,
        name: str,
        *,
        document: "Document | str | None" = None,
        material: "Material | str" = "plain",
        description: str | None = None,
    ) -> "Part":
        """Add a part. It stays empty until something is extruded into it.

        See `Part.material` for what it can be."""
        home = self._document(document)
        id = format.new_id(self.file, "part", name)
        look = self._material(material).id
        part = _make(ft.Part, id=id, name=name, material=look, description=description)
        home.parts.append(part)
        return Part(self, part, home)

    def insert_part(
        self,
        original: "Part | str",
        *,
        document: "Document | str | None" = None,
        name: str | None = None,
        description: str | None = None,
    ) -> "Part":
        """Put a copy of a part into a document. The original can be in the same
        document, or in another one of this file.

        The copy always has the shape that the original has after all its steps, also
        when that changes later, and its material until you give it another one.
        It starts where the original was drawn, and has a place, a name and joints of
        its own. Do this again for another copy.

        Everything works on it as on any other part, and what you add to it or cut from
        it stays with the copy. Its faces and edges have the names of the original, with
        the id of the copy's step in front: `crank-2/crank-bar/top`. `Part.called` gives
        those.

        The original can't be built on a copy of itself, also not by way of other parts,
        as neither could be built first. That is a problem at the copy. For a copy that
        doesn't follow the original, use `Document.duplicate_parts`.
        """
        home = self._document(document)
        part = self.parts[original] if isinstance(original, str) else original
        self._check_original(part)
        if name is None:
            chosen, id = format.name_copy(self.file, home, part.name)
        else:
            chosen, id = name, format.new_copy_id(self.file, name)
        made = _make(ft.Part, id=id, name=chosen, description=description)
        step = _make(
            ft.Insert,
            id=id,
            name=chosen,
            kind="insert",
            part=made.id,
            original=part.id,
        )
        home.parts.append(made)
        home.steps.append(step)
        return Part(self, made, home)

    @override
    def _array_home(self, what: object) -> "tuple[Model, ft.EcadDocument]":
        for it in self._repeated_parts(what):
            return self, it._home
        raise ValueError("Say what to repeat: one or several parts, or arrays of them.")

    def _repeated_parts(self, what: object) -> "list[Part | Array]":
        several = [what] if isinstance(what, str | Part | Array) else what
        assert isinstance(several, Iterable)
        found: list[Part | Array] = []
        for it in several:
            if isinstance(it, str):
                it = self.arrays[it] if it in self.arrays else self.parts[it]
            elif not isinstance(it, Part | Array):
                message = "A model repeats whole parts, and arrays of them. To repeat "
                raise TypeError(f"{message}steps, use the array methods of their part.")
            if isinstance(it, Part):
                self._check_original(it)
                works.check(it, "array")
            it._check_here()
            found.append(it)
        return found

    @override
    def _add_array(
        self,
        what: "Part | Array | str | Iterable[Part | Array | str]",
        shape: "ArrayShape",
        skip: "Iterable[int | str]",
        name: str | None,
        description: str | None,
    ) -> "Array":
        found = self._repeated_parts(what)
        home = found[0]._home
        for it in found:
            if it._home is not home:
                message = f'"{it.id}" is in another document. Repeat parts of one '
                raise ValueError(f"{message}document at a time.")
        name = name or _next_name(home, "Array")
        repeats = [it.id for it in found if isinstance(it, Array)]
        parts = [it.id for it in found if isinstance(it, Part)]
        step = _make(
            ft.Array,
            id=format.new_id(self.file, "step", name),
            name=name,
            kind="array",
            description=description,
            repeats=repeats or None,
            parts=parts or None,
            shape=shape,
            skip=_skips(skip),
        )
        _check_repeated(home, step)
        home.steps.append(step)
        self.rebuild()  # which adds the parts
        return Array(self, step, home)

    def _check_original(self, part: "Part") -> None:
        """Refuse a part that there can't be a copy of."""
        if part._model is not self:
            raise ValueError(f'Part "{part.id}" isn\'t in this model.')
        part._check_here()

    def import_file(
        self,
        path: str | Path,
        *,
        document: "Document | str | None" = None,
        unit: "MeshUnit | None" = None,
    ) -> list["Part"]:
        """Bring in what another program made: a STEP, STL or OBJ file, up to 50 MB.

        Every solid of a STEP file becomes a part, where the file has it and at the
        right size, with its name. A color that it has there becomes a material of your
        own, such as "Red plastic", unless one that is built in looks the same. All of
        that is yours to change after that. A solid without a name is called after the
        file. A file that can't be used raises `ValueError` and changes nothing, and
        what is left out or broken in it gives a warning.

        Everything works on such a part as on any other, but how it was made isn't in
        the file. Its faces are named after what they are and where, such as
        `motor/flat z 4` and `motor/hole z 20 10 d 8`. See `update_import` for a newer
        version of the file. `save` copies it into a folder called `imports` beside the
        file.

        An STL or OBJ file only has triangles. All of it becomes one part, a mesh to
        look at, move, measure points on and export as STL, 3MF or glTF. Nothing can be
        built on it: `Part.is_mesh` says so, and what doesn't work says why. Such a file
        doesn't say its unit, so give it as `unit`: "mm", "cm", "m", "in" or "ft".
        """
        home = self._document(document)
        if imports.MESH_NAME.search(str(path)):
            return [self._import_mesh(home, path, unit)]
        if unit is not None and Path(path).suffix.lower() in (".step", ".stp"):
            raise ValueError("Only STL and OBJ files need a unit. A STEP file has one.")
        name, contents = self._read_import(path)
        return [self._add_import(home, name, path, it) for it in contents.solids]

    def _import_mesh(
        self, home: ft.EcadDocument, path: str | Path, unit: "MeshUnit | None"
    ) -> "Part":
        if unit is not None:
            _check_unit(unit)
        file, data, contents = self._read_mesh(path)
        if unit is None:
            x, y, z = (f"{it:.4g}" for it in contents.mesh.size)
            message = f"{Path(path).name} doesn't say what unit it is in. It is {x} x "
            message += f'{y} x {z}, so if those are mm, pass unit="mm". It can be '
            raise ValueError(f"{message}{_units()}.")
        _check_big(contents, unit)
        self._keep_mesh(path, file, data, contents)
        name = " ".join(Path(path).stem.split()) or "Mesh"
        id = format.new_id(self.file, "part", name)
        part = _make(ft.Part, id=id, name=name, material=looks.PLAIN)
        step = _make(
            ft.Mesh,
            id=format.new_id(self.file, "step", name),
            name=name,
            kind="mesh",
            part=part.id,
            file=file,
            unit=unit,
        )
        home.parts.append(part)
        home.steps.append(step)
        return Part(self, part, home)

    def _update_mesh(
        self, home: ft.EcadDocument, source: ft.Mesh, path: str | Path
    ) -> "Updated":
        if not imports.MESH_NAME.search(str(path)):
            message = f'"{source.name}" is a mesh, so it needs another STL or OBJ file.'
            raise ValueError(message)
        file, data, contents = self._read_mesh(path)
        _check_big(contents, source.unit)
        built = self._with_problems()
        self._keep_mesh(path, file, data, contents)
        steps = [step for step in home.steps if isinstance(step, ft.Mesh)]
        ours = [step for step in steps if step.file == source.file]
        for step in ours:
            step.file = file
        parts = [step.part for step in ours]
        effects = self._effects(built, home, set(parts))
        return Updated(
            parts=parts,
            added=[],
            lost=[],
            moved=effects.moved,
            reshaped=effects.reshaped,
            broken=effects.broken,
        )

    @staticmethod
    def _read_mesh(path: str | Path) -> tuple[str, bytes, "MeshContents"]:
        from everydaycad.importing import MESH_READER

        data = imports.KEPT.load(Path(path))
        name = imports.name_for(Path(path).name, data)
        held = ImportFiles(held={name: data})
        return name, data, MESH_READER.contents(name, held)

    def _keep_mesh(
        self, path: str | Path, name: str, data: bytes, contents: "MeshContents"
    ) -> None:
        self._imports[name] = data
        for text in contents.warnings():
            text = f"{Path(path).name}: {text}"
            warnings.warn(text, skip_file_prefixes=(HERE,))

    def _read_import(self, path: str | Path) -> tuple[str, "Contents"]:
        from everydaycad.importing import READER

        path = Path(path)
        data = imports.KEPT.load(path)
        name = imports.name_for(path.name, data)
        if imports.is_mesh(name):
            message = (
                "That part came from a STEP file, and a mesh can't take its place."
            )
            raise ValueError(f"{message} Import the mesh as a part of its own.")
        contents = READER.contents(name, ImportFiles(held={name: data}))
        self._imports[name] = data
        for text in contents.warnings():
            warnings.warn(f"{path.name}: {text}", stacklevel=4)
        return name, contents

    def _add_import(
        self,
        home: ft.EcadDocument,
        file: str,
        path: str | Path,
        solid: "ImportedSolid",
    ) -> "Part":
        name = solid.name or " ".join(Path(path).stem.split()) or "Import"
        part = _make(
            ft.Part,
            id=format.new_id(self.file, "part", name),
            name=name,
            material=self._found_material(solid.material),
        )
        step = _make(
            ft.Import,
            id=format.new_id(self.file, "step", name),
            name=name,
            kind="import",
            part=part.id,
            file=file,
            solid=solid.solid,
        )
        home.parts.append(part)
        home.steps.append(step)
        return Part(self, part, home)

    def _found_material(self, found: "looks.Found") -> str:
        """The id of the material that an imported solid has, which can be a new one."""
        if found.color is None:
            return found.material or looks.PLAIN
        if same := looks.same_as(self.file, found):
            return same.id
        name = self._free_material_name(found.name)
        return self.add_material(name, base=found.base, color=found.color).id

    def _free_material_name(self, name: str) -> str:
        own = {it.name for it in self.file.materials or []}
        return looks.free_name({*looks.BUILT_IN, *own}, name)

    def update_import(
        self,
        old: "Part | Import | Mesh",
        path: str | Path,
        solids: Mapping[str, str] | None = None,
    ) -> "Updated":
        """Put a newer version of a file in place of the one that this part came from.

        This is for every part that came from that file. Each keeps its id, its name and
        look, where you moved it to and all that was built on it, and gets the shape of
        the solid with the same name in the new file. If each file has only one solid,
        the name doesn't matter. Solids that the old file didn't have become new parts.

        A face keeps its name if it still lies on the same surface, and at least partly
        where it was, whatever its outline is now. What was built on a face that moved,
        or on a hole that has another size, has a problem after this, and so does a part
        whose solid is gone. Nothing is ever guessed, so look at what this gives back.

        If a solid has another name now, say so in `solids`, by part:
        `{"motor": "Motor v2"}`. You can set `Import.solid` later too, but then that
        solid is a new part as well, and only faces that are exactly the same keep what
        was built on them. If the old file is missing, there is nothing to compare with,
        so look closely at what was built on the part.

        A mesh gets all that is in a newer STL or OBJ file, in the unit it has already.
        Set `Mesh.unit` if that is another one now.
        """
        from everydaycad.importing import READER

        if old._model is not self:
            raise ValueError(f'"{old.id}" isn\'t in this model.')
        old._check_here()
        home = old._home
        meshes = [step for step in home.steps if isinstance(step, ft.Mesh)]
        mesh = old.data if isinstance(old, Mesh) else None
        mesh = mesh or next((it for it in meshes if it.part == old.id), None)
        if mesh is not None:
            if solids:
                raise ValueError("A mesh has no solids, so leave those out.")
            return self._update_mesh(home, mesh, path)
        steps = [step for step in home.steps if isinstance(step, ft.Import)]
        source = old.data if isinstance(old, Import) else None
        source = source or next((it for it in steps if it.part == old.id), None)
        if source is None:
            raise ValueError(f'Part "{old.id}" wasn\'t imported.')
        ours = [step for step in steps if step.file == source.file]
        try:
            before = READER.contents(source.file, self._import_files)
            known = {it.solid for it in before.solids}
        except imports.NotImported:  # Then only those in use are known.
            before, known = None, {step.solid for step in ours}
        file, contents = self._read_import(path)
        there = {it.solid for it in contents.solids}
        if before and len(known) == len(there) == 1:
            renamed = dict(zip(known, there, strict=True))
        else:
            renamed = {name: name for name in known}
        picks = dict(solids or {})
        for part, solid in picks.items():
            if part not in {step.part for step in ours}:
                raise NotFound(f'No part "{part}" came from that file.')
            if solid not in there:
                raise NotFound(f'There is no "{solid}" in {Path(path).name}.')
        built = self._with_problems()
        for step in ours:
            earlier = before.solid(step.solid) if before else None
            step.file = file
            step.solid = picks.get(step.part, renamed.get(step.solid, step.solid))
            self._flag_elsewhere(home, step, earlier, contents.solid(step.solid))
        new = [it for it in contents.solids if it.solid not in renamed.values()]
        new = [it for it in new if it.solid not in {step.solid for step in ours}]
        added = [self._add_import(home, file, path, it) for it in new]
        parts = {step.part for step in ours}
        effects = self._effects(built, home, parts)
        return Updated(
            parts=[step.part for step in ours if step.solid in there],
            added=[part.id for part in added],
            lost=[step.part for step in ours if step.solid not in there],
            moved=effects.moved,
            reshaped=effects.reshaped,
            broken=effects.broken,
        )

    def _flag_elsewhere(
        self,
        home: ft.EcadDocument,
        step: ft.Import,
        before: "ImportedSolid | None",
        now: "ImportedSolid | None",
    ) -> None:
        """Names that lost their face, or would come to mean another one, now say where
        that was, so that they never fit anything else."""
        from everydaycad.elsewhere import elsewhere

        # Copies of the part have those faces too.
        copies = format.called_on_copies(self.file, step.part, step.id)
        for document, called in [(home, step.id), *copies]:
            texts = format.strings(document.model_dump(warnings=False))
            names = [text for _, key, text in texts if key in format.GEOMETRY]
            lost = elsewhere(called, before, now, names)

            def other_name(key: str, text: str, lost: dict[str, str] = lost) -> str:
                return lost.get(text, text) if key in format.GEOMETRY else text

            if lost:
                for item in (*document.steps, *document.joints):
                    change_texts(item, other_name)

    @property
    def _beside(self) -> Path | None:
        """The folder that its pictures and imported files are in."""
        return disk.real_path(self.path).parent if self.path else self._folder

    @property
    def _import_files(self) -> ImportFiles:
        return ImportFiles(self._beside, self._imports)

    def add_sketch(
        self,
        name: str,
        on: Flat = "XY",
        *,
        description: str | None = None,
        document: "Document | str | None" = None,
    ) -> "Sketch":
        """Start a sketch that isn't in a part yet. See `Part.add_sketch` for `on`."""
        return self._add_sketch(name, on, description, None, self._document(document))

    def _add_sketch(
        self,
        name: str,
        on: Flat,
        description: str | None,
        part: str | None,
        home: ft.EcadDocument,
    ) -> "Sketch":
        step = _make(
            ft.Sketch,
            id=format.new_id(self.file, "step", name),
            name=name,
            kind="sketch",
            description=description,
            part=part,
            on=_name(home, on),
            points=[],
            shapes=[],
            constraints=[],
            dimensions=[],
        )
        home.steps.append(step)
        return Sketch(self, step, home)

    def add_plane(
        self,
        name: str,
        on: "Flat | Straight | None" = None,
        *,
        description: str | None = None,
        document: "Document | str | None" = None,
        **place: "Unpack[PlaneWords]",
    ) -> "Plane":
        """Add a plane that isn't in a part. See `Part.add_plane`."""
        home = self._document(document)
        return self._add_plane(
            name, _plane(self, home, on, place), description, None, home
        )

    def add_axis(
        self,
        name: str,
        along: "Straight | None" = None,
        *,
        description: str | None = None,
        document: "Document | str | None" = None,
        **place: "Unpack[AxisWords]",
    ) -> "Axis":
        """Add an axis that isn't in a part. See `Part.add_axis`."""
        home = self._document(document)
        return self._add_axis(name, _axis(home, along, place), description, None, home)

    def add_point(
        self,
        name: str,
        at: "Spotted | tuple[Size, Size] | tuple[Size, Size, Size] | None" = None,
        *,
        description: str | None = None,
        document: "Document | str | None" = None,
        **place: "Unpack[PointWords]",
    ) -> "Point":
        """Add a point that isn't in a part. See `Part.add_point`."""
        home = self._document(document)
        return self._add_point(
            name, _point(self, home, at, place), description, None, home
        )

    def add_ucs(
        self,
        name: str,
        at: "Spotted" = "origin",
        *,
        description: str | None = None,
        document: "Document | str | None" = None,
        **place: "Unpack[UcsWords]",
    ) -> "Ucs":
        """Add a coordinate system that isn't in a part. See `Part.add_ucs`."""
        home = self._document(document)
        return self._add_ucs(name, _ucs(self, home, at, place), description, None, home)

    def _add_plane(
        self,
        name: str,
        place: ft.PlanePlace,
        description: str | None,
        part: str | None,
        home: ft.EcadDocument,
    ) -> "Plane":
        step = self._make_step(ft.PlaneStep, name, place, description, part, home)
        return Plane(self, step, home)

    def _add_axis(
        self,
        name: str,
        place: ft.AxisPlace,
        description: str | None,
        part: str | None,
        home: ft.EcadDocument,
    ) -> "Axis":
        step = self._make_step(ft.AxisStep, name, place, description, part, home)
        return Axis(self, step, home)

    def _add_point(
        self,
        name: str,
        place: ft.PointPlace,
        description: str | None,
        part: str | None,
        home: ft.EcadDocument,
    ) -> "Point":
        step = self._make_step(ft.PointStep, name, place, description, part, home)
        return Point(self, step, home)

    def _add_ucs(
        self,
        name: str,
        place: ft.UcsPlace,
        description: str | None,
        part: str | None,
        home: ft.EcadDocument,
    ) -> "Ucs":
        step = self._make_step(ft.UcsStep, name, place, description, part, home)
        return Ucs(self, step, home)

    def _make_step[T: format.Marker](
        self,
        model: type[T],
        name: str,
        place: BaseModel,
        description: str | None,
        part: str | None,
        home: ft.EcadDocument,
    ) -> T:
        step = _make(
            model,
            id=format.new_id(self.file, "step", name),
            name=name,
            kind=KINDS[model],
            description=description,
            part=part,
            place=place,
        )
        home.steps.append(step)
        return step

    def add_revolute(
        self,
        name: str,
        fixed: "Part",
        turning: "Part",
        on: "Seated | tuple[Seated, Seated] | None" = None,
        *,
        flip: bool | None = None,
        stay: bool = False,
        at: tuple[Size, Size, Size] | None = None,
        direction: tuple[float, float, float] | None = None,
        limits: tuple[Size, Size] | None = None,
        description: str | None = None,
    ) -> "Joint":
        """Add a hinge. The parts turn around the z of the places it sits on.

        `on` is one place on each part, such as `(base.edge("..."), arm.edge("..."))`
        for the rims of two holes. The parts are put together there: a grounded part
        stays, and so does the first one if neither is. Two flat faces meet face to
        face. `flip` turns the second place over, or with `flip=False` leaves
        two faces looking the same way. A single place, such as a UCS, is shared by both
        parts as they were drawn.

        With `stay=True` the parts stay where they are now, and the joint sits on the
        first place. The second one says which way to measure on its part.

        `limits` are the lowest and the highest angle in degrees, from where the x of
        both places line up, such as `(-90, 90)`. The parts never go past them, and a
        hinge that starts outside goes to the nearest one.

        `at` and `direction` say where the hinge is in plain numbers, in place of `on`.
        Those are for the parts as they were drawn, so they are refused once one of the
        parts is somewhere else.
        """
        self._check_joined(fixed, turning)
        line = (at, direction)
        if (on is None) == (line == (None, None)) or (on is None and None in line):
            raise ValueError(
                "Say where the hinge is: with on, or with at and direction."
            )
        formulas = Formulas(self.file.variables)
        for size in at or ():
            formulas.length(size)
        if at and not (fixed._placing.is_drawn and turning._placing.is_drawn):
            message = (
                "at and direction are for the parts as they were drawn, and one of"
            )
            message += " these was moved. Use on, with a face or an edge of each part."
            raise ValueError(message)
        return self._add_joint(
            ft.Revolute,
            "revolute",
            name,
            (fixed, turning),
            on,
            flip,
            description,
            stay,
            at=at,
            direction=direction,
            limits=self._limits(limits, "angle"),
        )

    def add_rigid(
        self,
        name: str,
        first: "Part",
        second: "Part",
        on: "Seated | tuple[Seated, Seated]",
        *,
        flip: bool | None = None,
        stay: bool = False,
        description: str | None = None,
    ) -> "Joint":
        """Hold two parts together as one. `on`, `flip` and `stay` are as in
        `add_revolute`, and x, y and z of both places line up."""
        return self._add_other(
            "rigid", name, (first, second), on, flip, description, stay
        )

    def add_slider(
        self,
        name: str,
        first: "Part",
        second: "Part",
        on: "Seated | tuple[Seated, Seated]",
        *,
        flip: bool | None = None,
        stay: bool = False,
        slide_limits: "Span | None" = None,
        description: str | None = None,
    ) -> "Joint":
        """Let two parts slide along the z of the places it sits on, without turning.
        `on`, `flip` and `stay` are as in `add_revolute`.

        `slide_limits` are the lowest and the highest distance in mm, from where the two
        places meet. None for one of them doesn't stop it that way: `(0, None)`."""
        more = {"slide_limits": self._limits(slide_limits, "distance")}
        return self._add_other(
            "slider", name, (first, second), on, flip, description, stay, **more
        )

    def add_cylindrical(
        self,
        name: str,
        first: "Part",
        second: "Part",
        on: "Seated | tuple[Seated, Seated]",
        *,
        flip: bool | None = None,
        stay: bool = False,
        limits: tuple[Size, Size] | None = None,
        slide_limits: "Span | None" = None,
        description: str | None = None,
    ) -> "Joint":
        """Let two parts slide along z and turn around it, as a rod in a sleeve does.
        `on`, `flip`, `stay` and `limits` are as in `add_revolute`, and `slide_limits`
        as in `add_slider`."""
        more = {
            "limits": self._limits(limits, "angle"),
            "slide_limits": self._limits(slide_limits, "distance"),
        }
        return self._add_other(
            "cylindrical", name, (first, second), on, flip, description, stay, **more
        )

    def add_pin_slot(
        self,
        name: str,
        slotted: "Part",
        pinned: "Part",
        on: "Seated | tuple[Seated, Seated]",
        *,
        flip: bool | None = None,
        stay: bool = False,
        limits: tuple[Size, Size] | None = None,
        slide_limits: "Span | None" = None,
        description: str | None = None,
    ) -> "Joint":
        """Let a pin turn around z, and slide along the x of the first place, which is
        the one with the slot. `on`, `flip`, `stay` and `limits` are as in
        `add_revolute`, and `slide_limits` as in `add_slider`. To say which way the slot
        goes, use `JointPlace(at, z=face, x=edge)`."""
        more = {
            "limits": self._limits(limits, "angle"),
            "slide_limits": self._limits(slide_limits, "distance"),
        }
        return self._add_other(
            "pin-slot", name, (slotted, pinned), on, flip, description, stay, **more
        )

    def add_planar(
        self,
        name: str,
        first: "Part",
        second: "Part",
        on: "Seated | tuple[Seated, Seated]",
        *,
        flip: bool | None = None,
        stay: bool = False,
        limits: tuple[Size, Size] | None = None,
        description: str | None = None,
    ) -> "Joint":
        """Let two parts slide over each other every way, and turn around z, as a book
        on a table does. `on`, `flip`, `stay` and `limits` are as in `add_revolute`."""
        more = {"limits": self._limits(limits, "angle")}
        return self._add_other(
            "planar", name, (first, second), on, flip, description, stay, **more
        )

    def add_ball(
        self,
        name: str,
        first: "Part",
        second: "Part",
        on: "Seated | tuple[Seated, Seated]",
        *,
        stay: bool = False,
        description: str | None = None,
    ) -> "Joint":
        """Let two parts turn every way around one point. `on` and `stay` are as
        in `add_revolute`."""
        return self._add_other(
            "ball", name, (first, second), on, False, description, stay
        )

    def add_joint(
        self,
        name: str,
        first: "Part",
        second: "Part",
        on: "Seated | tuple[Seated, Seated]",
        *,
        slides: "str | Sequence[str]" = "",
        turns: "Turns" = None,
        flip: bool | None = None,
        stay: bool = False,
        limits: tuple[Size, Size] | None = None,
        slide_limits: "Span | None" = None,
        description: str | None = None,
    ) -> "Joint":
        """Hold two parts together, apart from what you say is free.

        `slides` has the directions of the first place that the second part can slide
        along, such as `"xy"`. `turns` is the one it can turn around, or `"free"` to
        turn every way. All that is left out is held, so with neither it is rigid.

        If just this has a name, such as revolute for one turn, the joint is of that
        `kind`, and can have the limits that it can have. Any other one is `custom`, and
        has none.

        `on` and `stay` are as in `add_revolute`. The parts move as little as they can,
        so along what is free they stay where they are. `flip` turns the second place
        over. Left out, that is done if it turns the parts less.
        """
        self._check_joined(first, second)
        along = tuple(slides)
        if wrong := [it for it in along if it not in freeing.WAYS]:
            raise ValueError(f'It can slide along x, y and z, and not "{wrong[0]}".')
        if turns not in {None, "free", *freeing.WAYS}:
            message = f'It can turn around x, y or z, or be "free", and not "{turns}".'
            raise ValueError(message)
        if freeing.is_all_free(along, turns):
            raise ValueError("This leaves everything free, so it would hold nothing.")
        found = freeing.named(along, turns)
        both = (("limits", limits, "angle"), ("slide_limits", slide_limits, "distance"))
        kind = found.kind if found else "custom"
        more: dict[str, object] = {}
        for field, span, what in both:
            if span is None:
                continue
            if kind not in (format.TURNS if what == "angle" else format.SLIDES):
                raise ValueError(f"A {kind} joint can't have {field}.")
            more[field] = self._limits(span, what)
        model: type[ft.Revolute | ft.OtherJoint | ft.CustomJoint] = ft.OtherJoint
        if found is None:
            model = ft.CustomJoint
            free = [way for way in freeing.WAYS if way in along]
            more |= {"slides": free or None, "turns_around": turns}
        elif kind == "revolute":
            model = ft.Revolute
            more["z_is"] = found.z_is
        else:
            more |= {"z_is": found.z_is, "x_is": found.x_is}
        parts = (first, second)
        return self._add_joint(
            model,
            kind,
            name,
            parts,
            on,
            flip,
            description,
            stay,
            moves_least=True,
            **more,
        )

    def _add_other(
        self,
        kind: str,
        name: str,
        parts: "tuple[Part, Part]",
        on: "Seated | tuple[Seated, Seated]",
        flip: bool | None,
        description: str | None,
        stay: bool,
        **more: object,
    ) -> "Joint":
        self._check_joined(*parts)
        return self._add_joint(
            ft.OtherJoint,
            kind,
            name,
            parts,
            on,
            flip,
            description,
            stay,
            moves_least=False,
            **more,
        )

    def add_align(
        self,
        name: str,
        first: "Part",
        second: "Part",
        on: "tuple[Related, Related]",
        *,
        offset: Size = 0,
        reverse: bool | None = None,
        description: str | None = None,
    ) -> "Relationship":
        """Put something of one part on something of the other, and leave the parts free
        to move in every other way. Several of these do what one joint does.

        `on` has one thing on each part. Two flat things end up in one plane, two lines
        on one line, and two points in one spot. A line or a point can also go on
        something flat, and a point on a line. An edge, a round face or an axis is a
        line, and a corner or something from `add_point` is a point.

        `offset` keeps the other thing that far from the flat one, the way that it
        faces. With two flat ones, it counts from the first.

        `reverse` says whether the two face opposite ways, as faces do that lie against
        each other. Left out, it is whatever turns the parts the least from where they
        are now. A grounded part stays, and so does the first one if neither is.
        """
        return self._relate(
            "align", name, (first, second), on, reverse, description, offset
        )

    def add_angle(
        self,
        name: str,
        first: "Part",
        second: "Part",
        on: "tuple[Flat | Straight, Flat | Straight]",
        angle: Size,
        *,
        reverse: bool | None = None,
        description: str | None = None,
    ) -> "Relationship":
        """Keep an angle in degrees between two directions. It says nothing about where
        the parts are.

        Something flat has the direction that it faces, so two faces that lie against
        each other are at 180. Between something flat and a line it is the angle that
        the line rises: 0 lies along it, and 90 points straight out. `reverse` measures
        to the opposite direction of the second one. Left out, that is only done if one
        of them is a line and it turns the parts less. `on` is as in `add_align`.
        """
        return self._relate(
            "angle", name, (first, second), on, reverse, description, 0, angle
        )

    def add_center(
        self,
        name: str,
        first: "Part",
        second: "Part",
        on: "tuple[Related | Pair, Related | Pair]",
        *,
        reverse: bool | None = None,
        description: str | None = None,
    ) -> "Relationship":
        """Put something of one part halfway between two flat things of the other, such
        as a tab in its slot: `on=((slot_left, slot_right), (tab_left, tab_right))`. A
        side can also be a single thing, such as a round face for its middle line. Two
        round ones go on one line. `reverse` is as in `add_align`."""
        return self._relate("center", name, (first, second), on, reverse, description)

    def add_tangent(
        self,
        name: str,
        first: "Part",
        second: "Part",
        on: "tuple[Flat | Straight, Flat | Straight]",
        *,
        offset: Size = 0,
        reverse: bool = False,
        description: str | None = None,
    ) -> "Relationship":
        """Let a round face touch a flat one, or another round one, all along a line.
        They keep touching, also past where the faces end.

        A pin touches the wall of a hole from inside, and everything else from outside.
        `reverse` is for the other side of that. `offset` leaves a gap between the two.
        """
        parts = (first, second)
        return self._relate("tangent", name, parts, on, reverse, description, offset)

    def _relate(
        self,
        kind: str,
        name: str,
        parts: "tuple[Part, Part]",
        on: "tuple[Related | Pair, Related | Pair]",
        reverse: bool | None,
        description: str | None,
        offset: Size = 0,
        angle: Size | None = None,
    ) -> "Relationship":
        from everydaycad.assembling import is_nearer_reversed

        self._check_joined(*parts, "A relationship")
        home = parts[0]._home
        if not isinstance(on, tuple) or len(on) != 2:
            message = "Give one thing on each part, such as"
            raise ValueError(f'{message} (box.face("..."), lid.face("...")).')
        related = _make(
            ft.Relationship,
            id=format.new_id(self.file, "joint", name),
            name=name,
            kind=kind,
            description=description,
            parts=tuple(part.id for part in parts),
            sides=tuple(_side(home, it, kind == "center") for it in on),
            reverse=reverse or False,
            offset=offset,
            angle=angle,
        )
        now = [part._placing for part in parts]  # Before it holds them.
        home.joints.append(related)
        where = f"documents/{home.id}/joints/{related.id}"
        try:
            wrong = format.check(self.file) or self.rebuild().problems
            for problem in wrong:
                if f"{problem.where}/".startswith(f"{where}/"):
                    raise ValueError(f"{problem.message} Nothing was added.")
            built = self.rebuild()
            if reverse is None and related.id in built.ties:
                on_both, tie = built.joints[related.id], built.ties[related.id]
                related.reverse = is_nearer_reversed(on_both, tie, now)
            made = self._assembly(home, hold=parts[0].id)
        except BaseException:
            home.joints.remove(related)
            raise
        there = made.together_with(parts[0].id)
        self._write_places(home, {id: made.placings[id] for id in there})
        return Relationship(self, related, home)

    def _limits(self, limits: "Span | None", what: "Value") -> ft.Limits | None:
        """As the file has them. Raises for sizes that can't be used."""
        if limits is None:
            return None
        if len(limits) != 2:
            raise ValueError("Give the lowest and the highest, such as (-90, 90).")
        formulas = Formulas(self.file.variables)
        work_out = formulas.angle if what == "angle" else formulas.length
        low, high = (None if size is None else work_out(size) for size in limits)
        if low is None and high is None:
            raise ValueError("Give at least one of the two, or None for no limits.")
        if what == "angle" and (low is None or high is None):
            message = "Give both. A turn that only stops one way would come round to"
            raise ValueError(f"{message} the other side.")
        return _make(ft.Limits, min=limits[0], max=limits[1])

    def _check_joined(
        self, first: "Part", second: "Part", what: str = "A joint"
    ) -> None:
        for part in (first, second):
            if part._model is not self or not part._is_here():
                raise ValueError(f'Part "{part.id}" isn\'t in this model.')
            part._check_own()
            works.check(part, "joint")
        if first._home is not second._home:
            raise ValueError("Both parts have to be in the same document.")
        if first.id == second.id:
            raise ValueError(f"{what} needs two different parts.")
        if groups := format.groups_with(first._home, [first.id, second.id]):
            names = " and ".join(f'"{it.name}"' for it in groups)
            message = f'"{first.name}" and "{second.name}" are held together by rigid'
            message += f" group{'s' if len(groups) > 1 else ''} {names}, so they can't"
            raise ValueError(f"{message} move against each other. Nothing was added.")

    def _add_joint(
        self,
        model: "type[ft.Revolute | ft.OtherJoint | ft.CustomJoint]",
        kind: str,
        name: str,
        parts: "tuple[Part, Part]",
        on: "Seated | tuple[Seated, Seated] | None",
        flip: bool | None,
        description: str | None,
        stay: bool,
        *,
        moves_least: bool = False,
        **more: object,
    ) -> "Joint":
        """With `moves_least`, the places only meet where the joint holds them, and it
        is turned over if that is nearer. The older functions put them in one spot."""
        home = parts[0]._home
        if stay and not isinstance(on, tuple):
            message = "To let the parts stay where they are, say where on each of them,"
            raise ValueError(f"{message} such as (base.edge(...), arm.edge(...)).")
        joint = _make(
            model,
            id=format.new_id(self.file, "joint", name),
            name=name,
            kind=kind,
            description=description,
            parts=tuple(part.id for part in parts),
            places=None
            if on is None
            else _joint_places(self, parts, on, False if moves_least else flip),
            **more,
        )
        if stay and joint.places:
            bare = {"reverse": False, "turn": 0.0, "offset": None}
            joint.places[1] = joint.places[1].model_copy(update=bare)
        if moves_least and flip and len(joint.places or ()) != 2:
            raise ValueError("There is only one place here, so nothing to flip.")
        placings = self._assembly(home).placings if stay or moves_least else {}
        home.joints.append(joint)
        here = f"documents/{home.id}/joints/{joint.id}/"
        for problem in format.check(self.file):
            if problem.where.startswith(here):
                home.joints.remove(joint)
                raise ValueError(f"{problem.message} Nothing was added.")
        if stay:
            try:
                self._stay(home, joint, placings)
            except BaseException:
                home.joints.remove(joint)
                raise
        elif moves_least:
            try:
                self._turn_nearest(home, joint, flip, placings)
            except BaseException:
                home.joints.remove(joint)
                raise
        if joint.places:
            # Two parts that nothing grounds could both move. The first one stays.
            made = self._assembly(home, hold=parts[0].id)
            all_of_it = made.together_with(parts[0].id)
            if not moves_least:
                made = made.meeting(joint.id, self.rebuild().joints)
            self._write_places(home, {id: made.placings[id] for id in all_of_it})
        return Joint(self, joint, home)

    def add_rigid_group(
        self, name: str, parts: "Sequence[Part]", *, description: str | None = None
    ) -> "RigidGroup":
        """Hold two or more parts together as one, exactly as they are to each other.

        Whatever moves one of them moves all, and a size that changes in one of them
        doesn't move the others. If one of them is grounded, all of them stay. A part
        can be in several groups, and those then hold together as one too.

        Joints between them stay, but can't move while the group is there. The group is
        also quicker to drag than parts that rigid joints hold together.
        """
        ids = self._grouped(parts)
        home = parts[0]._home
        group = _make(
            ft.RigidGroup,
            id=format.new_id(self.file, "group", name),
            name=name,
            description=description,
            parts=ids,
        )
        self._keep_places(home)
        home.rigid_groups = [*(home.rigid_groups or []), group]
        return RigidGroup(self, group, home)

    def add_camera(
        self,
        name: str,
        at: "Place3",
        look_at: "Place3",
        *,
        turn: float = 0,
        lens: "Lens" = "perspective",
        shape: tuple[float, float] = (4, 3),
        document: "Document | str | None" = None,
    ) -> "Camera":
        """Save a view with a name, to go back to in the app and for `picture`.

        The camera is at `at`, and `look_at` is in the middle of its picture. Both are
        x, y and z in mm. The picture shows 32 degrees from top to bottom, so at
        `look_at` it is 0.57 times as high as the camera is far away. Up in it is +Z,
        and `turn` turns the camera around the way it looks, in degrees,
        counter-clockwise as seen from behind it. With `lens="orthographic"` there is no
        perspective. `shape` is how wide the picture is to how high.
        """
        home = self._document(document)
        camera = _camera(
            id=format.new_id(self.file, "camera", name),
            name=name,
            at=at,
            look_at=look_at,
            turn=turn,
            lens=lens,
            shape=shape,
        )
        home.cameras = [*(home.cameras or []), camera]
        return Camera(self, camera, home)

    def _grouped(
        self, parts: "Sequence[Part]", home: ft.EcadDocument | None = None
    ) -> list[str]:
        """The ids of the parts of a rigid group. Raises if they can't be in one."""
        if isinstance(parts, (str, Part)) or not all(
            isinstance(p, Part) for p in parts
        ):
            raise ValueError("Give the parts in a list, such as [left, right].")
        for part in parts:
            if part._model is not self or not part._is_here():
                raise ValueError(f'Part "{part.id}" isn\'t in this model.')
            part._check_own()
        ids = list(dict.fromkeys(part.id for part in parts))
        if len(ids) < 2:
            raise ValueError("A rigid group needs at least two different parts.")
        home = home or parts[0]._home
        if any(part._home is not home for part in parts):
            raise ValueError("All parts have to be in the same document.")
        return ids

    def _turn_nearest(
        self,
        home: ft.EcadDocument,
        joint: "ft.Revolute | ft.OtherJoint | ft.CustomJoint",
        flip: bool | None,
        placings: Mapping[str, Placing],
    ) -> None:
        """Turn the second place of a new joint over, if it says so or that is nearer.
        What turns around x or y also gets its 0 where that is nearer.
        `placings` is where the parts were before it."""
        from everydaycad.assembling import (
            frame_of,
            is_half_round,
            is_nearer_over,
            over,
        )

        seats = self._seats_of(home, joint)
        places = joint.places or []
        if len(places) != 2:
            return
        parts = [placings[id] for id in joint.parts]
        _, turns = freeing.free_in(joint)
        a, b = map(frame_of, seats)
        if is_nearer_over(joint, seats, parts) if flip is None else flip:
            places[1] = freeing.turned_over(places[1], turns)
            b = over(joint, b)
        if is_half_round(joint, (a, b), parts):
            places[1] = freeing.half_round(places[1], turns)

    def _seats_of(
        self,
        home: ft.EcadDocument,
        joint: "ft.Revolute | ft.OtherJoint | ft.CustomJoint",
    ) -> "tuple[ExactPlane, ExactPlane]":
        """Where a new joint sits on its parts. Raises if that can't be found."""
        built = self.rebuild()
        where = f"documents/{home.id}/joints/{joint.id}/"
        if wrong := [it for it in built.problems if it.where.startswith(where)]:
            raise ValueError(f"{wrong[0].message} Nothing was added.")
        return built.joints[joint.id]

    def _stay(
        self,
        home: ft.EcadDocument,
        joint: "ft.Revolute | ft.OtherJoint | ft.CustomJoint",
        placings: Mapping[str, Placing],
    ) -> None:
        """Change the places of a new joint, so that its parts stay where they are."""
        from everydaycad.assembling import CANT_STAY, sharing

        seats = self._seats_of(home, joint)
        parts = [placings[id] for id in joint.parts]
        places = sharing(joint, seats, parts)
        if places is None:
            raise ValueError(f"{CANT_STAY} Nothing was added.")
        joint.places = places

    def _assembly(self, home: ft.EcadDocument, hold: str | None = None) -> "Assembly":
        """Where the joints of a document put its parts."""
        from everydaycad.assembling import Assembly

        built = self.rebuild()
        if not self._built or built is not self._built[1]:
            raise BuildError(built.problems)  # The file itself isn't right.
        places = [
            (part.id, part.grounded, part.place and part.place.model_dump_json())
            for part in home.parts
        ]
        groups = [it.parts for it in home.rigid_groups or []]
        names = [it.name for it in home.rigid_groups or []]  # Problems mention them.
        key = (self._built[0], places, hold, deepcopy(groups), names)
        known = self._assembled.get(home.id)
        if known is None or known[0] != key:
            known = (
                key,
                Assembly(
                    home,
                    built.joints,
                    built.limits,
                    self._memory,
                    hold,
                    built.ties,
                ),
            )
            self._assembled[home.id] = known
        return known[1]

    def _keep_places(self, home: ft.EcadDocument) -> None:
        """Write down where the joints put the parts, in case they aren't there now.
        While something else is wrong with the file, nobody knows, so they stay."""
        built = self.rebuild()
        is_known = self._built is not None and built is self._built[1]
        if is_known and not _joins_as_drawn(home):
            self._write_places(home, self._assembly(home).placings)

    def _write_places(
        self, home: ft.EcadDocument, placings: Mapping[str, Placing]
    ) -> None:
        is_built = self._built_from == self._contents() and not _has_part_arrays(home)
        repeating.place_parts(home, placings)
        if is_built:  # Moving parts builds nothing again.
            self._built_from = self._contents()

    def _document(self, document: "Document | str | None") -> ft.EcadDocument:
        if document is None:
            if len(self.file.documents) == 1:
                return self.file.documents[0]
            there = ", ".join(self.documents)
            raise ValueError(f"Say which document, with document=. There is: {there}.")
        if isinstance(document, str):
            document = self.documents[document]
        if document._model is not self:
            raise ValueError(f'Document "{document.id}" isn\'t in this model.')
        document._check_here()
        return document.data

    # Building, measuring and drawing it

    def rebuild(self) -> "Rebuild":
        """Every solid and every problem. Unlike measuring, this never raises."""
        from everydaycad.memory import Memory
        from everydaycad.rebuild import Rebuild, rebuild

        now = self._contents()
        if self._built and self._built_from == now:
            return self._built[1]
        try:
            text = format.to_text(self.file)
            parts = [part for home in self.file.documents for part in home.parts]
            grouped = any(step.data.group for step in self.steps.values())
            if (
                grouped
                or self.file.materials
                or self.rigid_groups
                or self.cameras
                or any(
                    part.material not in {None, looks.PLAIN}
                    or part.place
                    or part.grounded is not None
                    for part in parts
                )
            ):
                # They build nothing, so what is built can stay.
                text = format.to_text(_only_shapes(self.file))
        except FormatError as error:
            return Rebuild(problems=list(error.problems))
        files = self._import_files
        key = (text, files.stamps(imports.used_in(self.file)))
        if self._built is None or self._built[0] != key:
            self._memory = self._memory or Memory()
            file, found = format.parse(text)
            built = rebuild(file, memory=self._memory, found=found, imports=files)
            # A script can change anything it gets, so it gets copies. Otherwise its
            # changes would be in what is remembered, and in every later rebuild.
            copies = replace(
                built,
                parts=_Copies(built.parts, lambda solid: solid.copy()),
                meshes=dict(built.meshes),
                sketches=_Copies(built.sketches, deepcopy),
                places=_Copies(built.places, deepcopy),
                planes=_Copies(built.planes, deepcopy),
                axes=_Copies(built.axes, deepcopy),
                points=_Copies(built.points, deepcopy),
                ucs=_Copies(built.ucs, deepcopy),
                joints=_Copies(built.joints, deepcopy),
                ties=dict(built.ties),
            )
            self._built = (key, copies)
            self._measured = {}
            self._in_place = {}
        if syncing.sync(self.file, self._built[1].copies):
            return self.rebuild()  # An array has more copies now, or fewer.
        self._built_from = now
        return self._built[1]

    def _contents(self) -> tuple[object, ...]:
        """All that is in the file, and which imported files are there, for comparing.
        Much quicker than its text."""
        files = self._import_files.stamps(imports.used_in(self.file))
        return repr(self.file.model_dump(warnings=False)), files

    @property
    def problems(self) -> list[Problem]:
        """What is wrong with the model, if anything."""
        built = self.rebuild()
        problems = built.problems
        homes = self.file.documents
        if not any(home.joints or any(it.place for it in home.parts) for home in homes):
            return list(problems)
        builds = format.check(_only_shapes(self.file))
        written = [it for it in format.check(self.file) if it not in builds]
        unmet = [
            problem
            for home in homes
            if self._built and built is self._built[1] and not _joins_as_drawn(home)
            for problem in self._assembly(home).problems
        ]
        return format.in_words(self.file, [*problems, *written, *unmet])

    @property
    def notes(self) -> list[Note]:
        """What is good to know about steps that are built, such as a rounded corner
        that has a crease. Nothing of this is wrong."""
        return format.notes_in_words(self.file, self.rebuild().notes)

    def _with_problems(self) -> "Rebuild":
        """How it is built, with all that is wrong, also with where the parts are."""
        return replace(self.rebuild(), problems=self.problems)

    def _effects(
        self,
        before: "Rebuild",
        home: ft.EcadDocument,
        parts: Set[str],
        sketch: str | None = None,
    ) -> "Effects":
        from everydaycad.effects import compare_builds

        return compare_builds(before, self._with_problems(), home, parts, sketch)

    def _remove(
        self,
        what: str,
        home: ft.EcadDocument,
        dependents: Dependents,
        *,
        steps: Set[str] = frozenset(),
        parts: Set[str] = frozenset(),
    ) -> "Removed":
        if dependents not in {"refuse", "remove", "keep"}:
            message = 'dependents has to be "refuse", "remove" or "keep"'
            raise ValueError(f'{message}, not "{dependents}".')
        removal = removing.plan(home, steps, parts)
        copies = removing.copies(self.file, parts, home, steps)
        if dependents == "refuse":
            belongs = belonging.belonging_in(home)
            inside = [
                f'step "{s.id}"'
                for s in home.steps
                if (s.part or belongs.get(s.id)) in parts
            ]
            others = [it for it in removing.named(home, removal) if it not in inside]
            named = removing.named_copies(copies, home)
            _refuse_if_used(what, [*inside, *others, *named])
        # A joint that goes lets go of its parts, and they stay where they are.
        places = [(part, part.place) for part in home.parts]
        grouped = [(group, group.parts) for group in home.rigid_groups or []]
        arrays = [
            (step, step.repeats, step.parts, step.skip)
            for step in home.steps
            if isinstance(step, ft.Array)
        ]
        self._keep_places(home)
        gone_too = copies if dependents == "remove" else []
        for document, _ in gone_too:
            self._keep_places(document)
        before = self._with_problems()
        old = home.model_copy(
            update={
                "parts": [*home.parts],
                "steps": [*home.steps],
                "joints": [*home.joints],
            }
        )
        in_parts = {step.id: step.part for step in home.steps}
        were_used = [it for it in format.used_up(home) if it not in removal.parts]
        is_all = dependents != "keep"
        removing.carry_out(home, removal, with_dependents=is_all)
        for document, more in gone_too:
            removing.carry_out(document, more, with_dependents=True)
        gone = {*removal.steps, *(removal.dependents if is_all else ())}
        for document, more in gone_too:
            if document is home:
                gone |= {*more.steps, *more.dependents}
        changed = {part for id, part in in_parts.items() if id in gone and part}
        effects = self._effects(before, home, changed)
        # Other problems are told about, but are no reason to stop.
        steps_broken = [
            it for it in effects.broken if re.search("/(steps|joints)/", it.where)
        ]
        if dependents == "refuse" and steps_broken:
            home.parts[:], home.steps[:] = old.parts, old.steps
            home.joints[:] = old.joints
            home.rigid_groups = old.rigid_groups
            for part, place in places:
                part.place = place
            for group, held in grouped:
                group.parts = held
            for array, repeats, repeated, skip in arrays:
                array.repeats, array.parts, array.skip = repeats, repeated, skip
            said = "\n".join(map(str, steps_broken))
            raise ValueError(
                f"{what} can't go without breaking something else.\n{said}"
            )
        others = [more for _, more in gone_too]
        return Removed(
            steps=[
                *(step.id for step in old.steps if step.id in gone),
                *(
                    id
                    for document, more in gone_too
                    if document is not home
                    for id in (*more.steps, *more.dependents)
                ),
            ],
            parts=[*removal.parts, *(id for it in others for id in it.parts)],
            joints=[*removal.joints, *(id for it in others for id in it.joints)],
            rigid_groups=[
                *removal.groups,
                *(id for it in others for id in it.groups),
            ],
            back=[
                id
                for id in were_used
                if id not in format.used_up(home) and id in self.parts
            ]
            + [
                id
                for document, more in gone_too
                if document is not home
                for id in more.back
            ],
            freed=[
                id for it in (removal, *others) for id in it.freed if id in self.steps
            ],
            moved=effects.moved,
            reshaped=effects.reshaped,
            broken=effects.broken,
        )

    def _blocking(self, home: ft.EcadDocument, steps: set[str]) -> list[Problem]:
        """The problems of these steps, and of those that make the originals of copies
        among them."""
        homes = format.homes_of(self.file)
        needed: dict[str, set[str]] = {}
        waiting = [(home, steps)]
        while waiting:
            home, steps = waiting.pop()
            new = steps - needed.setdefault(home.id, set())
            needed[home.id] |= new
            for step in home.steps:
                if step.id not in new or not isinstance(step, ft.Insert):
                    continue
                if other := homes.get(step.original):
                    behind = Part._steps_behind(other, set(), {step.original})
                    waiting.append((other, behind))
        return [
            problem
            for problem in self.rebuild().problems
            if any(_blocks(problem, id, steps) for id, steps in needed.items())
        ]

    def _measure(self, part: str) -> "Measured | None":
        """A part as far as it could be built, where it was drawn, or None if there is
        nothing."""
        from everydaycad.measure import measure

        parts = self.rebuild().parts
        if part in parts and part not in self._measured:
            self._measured[part] = measure(parts[part])
        return self._measured.get(part) if part in parts else None

    def picture(
        self,
        path: str | Path,
        view: "View | tuple[float, float, float]" = "corner",
        size: tuple[int, int] | None = None,
        *,
        camera: "Camera | str | None" = None,
        close_up: "Measurable | tuple[Size, Size, Size] | None" = None,
        across: Size | None = None,
        cut: "Mapping[CutAxis, Size] | CutWords | None" = None,
        parts: Iterable["Part"] | None = None,
        realistic: bool = False,
        light: "Light | None" = None,
    ) -> Path:
        """Save a PNG of every part, replacing any older picture of that name.

        `view` is a side to look from, or the direction from the model to the viewer.
        `close_up` puts a part, face, edge, corner or point in the middle, and
        `across` is how many mm the picture shows from left to right. `cut={"y": 20}`
        takes away what is in front of y = 20, and `cut={"on": face, "distance": -2}`
        what is in front of a flat face, plane or UCS, moved the way that faces. `parts`
        draws only those.

        Parts have the Simple color of their material. `realistic=True` shows them as
        Realistic does in the app, with `light` from the "studio", the "workshop" or
        "outdoors". Giving a `light` is enough for that.

        `camera` is a saved one, or its id or name, instead of `view`, `close_up` and
        `across`. The picture has its shape, and all parts of its document. `size` is
        1200 x 900 when left out, and for a camera 1200 along the longer side.
        """
        from everydaycad.picture import draw

        path = Path(path)
        if path.suffix.lower() != ".png":
            raise ValueError("A picture's name has to end in .png.")
        _check_folder(path)
        if isinstance(close_up, Part):
            self._these([close_up])  # refuses one from another model
        saved = self.cameras[camera] if isinstance(camera, str) else camera
        if saved:
            saved._check_here(self)
            if view != "corner" or close_up is not None or across is not None:
                message = "A camera already says where to look from and how close. "
                raise ValueError(f"{message}Leave out view, close_up and across.")
            size = saved._size(size)
        shown = self._these(parts)
        if saved and parts is None:
            here = {part.id for part in saved._home.parts}
            shown = [part for part in shown if part.id in here]
        if not shown:
            raise ValueError("There is nothing to draw yet.")
        length = Formulas(self.file.variables).length
        as_seen = looks.dressed(self.file)
        picture = draw(
            [
                part._drawn_mesh.moved(part._placing) if part.is_mesh else part.solid
                for part in shown
            ],
            view,
            size or (1200, 900),
            close_up=self._subject(close_up, length),
            across=None if across is None else length(across),
            cut=self._cut(cut, length) if cut else None,
            looks=[as_seen[part.id].look for part in shown],
            light=light or ("studio" if realistic else None),
            placings=[part._placing for part in shown],
            camera=saved._exact() if saved else None,
            threads=[self.rebuild().threads.get(part.id, ()) for part in shown],
        )
        path.write_bytes(picture)
        return path

    @staticmethod
    def _subject(
        thing: "Measurable | tuple[Size, Size, Size] | None",
        length: Callable[[Size], float],
    ) -> "Exact | TriangleMesh | Place3 | None":
        if thing is None:
            return None
        if isinstance(thing, Part) and thing.is_mesh:
            return thing._drawn_mesh.moved(thing._placing)
        return _exact(thing, length)

    def _cut(
        self,
        cut: "Mapping[CutAxis, Size] | CutWords",
        length: Callable[[Size], float],
    ) -> "Cut":
        """Where a picture is cut open, in numbers."""
        from everydaycad.cutaway import Along

        if "on" not in cut:
            return {axis: length(at) for axis, at in cut.items()}
        words = dict(cut)
        on, distance = words.pop("on"), words.pop("distance", 0)
        if words:
            message = 'A cut along something flat only has "on" and "distance"'
            raise ValueError(f'{message}, not "{next(iter(words))}".')
        return Along(self._flat(cast("Flat", on)), length(cast("Size", distance)))

    def _flat(self, on: Flat) -> "ExactPlane":
        """Where something flat lies."""
        from everydaycad.measure import Face
        from everydaycad.places import PLANES, face_plane

        match on:
            case Plane() | Ucs():
                if on._model is not self:
                    raise ValueError(f'"{on.id}" isn\'t in this model.')
                return self._with_its_part(on)
            case Face():
                plane = face_plane(on.exact)
                if plane is None:
                    raise ValueError(f'"{on.name}" isn\'t flat. Pick a flat face.')
                return plane
            case str():
                pass
            case _:  # a script can pass anything
                message = "Cut along a flat face, a plane, a UCS or a name"
                raise TypeError(f"{message}, not {type(on).__name__}.")
        if on in PLANES:
            return PLANES[on]
        id, _, item = on.partition("/")
        if item == "plane" and id in self.planes:
            return self._with_its_part(self.planes[id])
        if item == "ucs" and id in self.ucs:
            return self._with_its_part(self.ucs[id])
        return self._flat(self._face_called(on))

    def _with_its_part(self, flat: "Plane | Ucs") -> "ExactPlane":
        """Where a plane goes with its part, if that was moved."""
        exact, part = flat.exact, flat.data.part
        placing = self.parts[part]._placing if part else DRAWN
        if placing.is_drawn:
            return exact
        x, z = (placing.way(_triple(way)) for way in (exact.x_dir, exact.z_dir))
        return type(exact)(placing.point(_triple(exact.origin)), x, z)

    def _face_called(self, name: str) -> "Face":
        """The one face of any part with this name, such as `plate/top`."""
        from everydaycad.shapes import NameLost

        found: list[Face] = []
        lost: NameLost | BuildError | None = None
        for part in self._these(None):
            try:
                found.append(part.face(format.with_ids(part._home, name)))
            except (NameLost, BuildError) as error:
                # Another part can be broken without this having to stop. If nothing is
                # found, the part it is named after has the most to say about it.
                makes = part._home.steps
                is_own = any(
                    step.id == name.partition("/")[0] and step.part == part.id
                    for step in makes
                )
                lost = error if is_own or lost is None else lost
        if len(found) == 1:
            return found[0]
        if found:
            message = f'More than one part has a face "{name}". Pass the face itself'
            raise ValueError(f'{message}, such as part.face("{name}").')
        raise lost or ValueError(f'There is no face "{name}".')

    def overlaps(self, parts: Iterable["Part"] | None = None) -> list["Overlap"]:
        """Every place where two parts take up the same space, biggest first.

        Parts that only touch don't overlap. This can take a while with many parts, so
        it is only worked out when you ask. `parts` compares only those. A mesh can't be
        compared, so without `parts` it is left out, with a warning.
        """
        from everydaycad.overlaps import find_overlaps

        solids: dict[str, dict[str, Solid | Compound]] = {}
        asked = self._these(parts)
        if parts is None and (meshes := [it for it in asked if it.is_mesh]):
            names = ", ".join(f'"{it.name}"' for it in meshes)
            text = f"{works.why_not('overlaps')} Left out: {names}."
            warnings.warn(text, skip_file_prefixes=(HERE,))
            asked = [it for it in asked if not it.is_mesh]
        for part in asked:
            works.check(part, "overlaps")
            solids.setdefault(part._home.id, {})[part.id] = part.solid
        return [each for one in solids.values() for each in find_overlaps(one)]

    def _these(self, parts: Iterable["Part"] | None) -> list["Part"]:
        """The parts asked for, or every part that has something in it."""
        if parts is None:
            used = {id for home in self.file.documents for id in format.used_up(home)}
            every = [it for id, it in self.parts.items() if id not in used]
            return [part for part in every if part._has_steps()]
        asked = list(parts)
        for part in asked:
            if not isinstance(part, Part):  # a script may pass an id
                raise TypeError('Pass the parts themselves, as in model.parts["arm"].')
            if part._model is not self or not part._is_here():
                raise ValueError(f'Part "{part.id}" isn\'t in this model.')
        if not asked:
            raise ValueError("The list of parts is empty.")
        return list({part.id: part for part in asked}.values())

    def export(
        self,
        path: str | Path,
        parts: "Iterable[Part] | Sketch | Face | None" = None,
        *,
        fineness: "Fineness | float | None" = None,
    ) -> Path:
        """Save every part for other programs, replacing any older file of that name.

        How the name ends says what it is. `.step` has exact solids, with names, colors
        and materials. `.3mf` has those as well, with triangles, and `.stl` has only the
        triangles, in mm. `.glb` is for Blender and Godot and has the joints too: see
        `docs/blender-and-gltf.md`.

        `parts` exports only those. `fineness` is for files with triangles: "coarse",
        "normal", "fine", or how many mm the triangles may stray. Left out, glTF is
        fine, and STL and 3MF are normal. `exported_triangles` says how many there are.
        If a part has a problem, this raises `BuildError` and writes nothing.

        `.svg` and `.dxf` are for cutters, and take one sketch or one flat face instead
        of parts, such as `part.face("plate/top")`. It comes out in its real size, seen
        from outside, without construction lines. `exported_size` says how big that is.
        """
        from everydaycad.exporting import FLAT_KINDS, KINDS, export, export_flat
        from everydaycad.measure import Face

        path = Path(path)
        ending = path.suffix.lower()
        if ending not in KINDS and ending not in FLAT_KINDS:
            message = "The name of an export has to end in .step, .stl, .3mf, .glb,"
            raise ValueError(f"{message} .svg or .dxf.")
        _check_folder(path)
        if ending in FLAT_KINDS:
            if not isinstance(parts, Sketch | Face):
                message = f"An {ending} file is of one sketch or one flat face. Pass it"
                raise ValueError(f'{message}, such as part.face("plate/top").')
            if fineness is not None:
                raise ValueError("SVG and DXF have no fineness, as they keep curves.")
            if isinstance(parts, Sketch):
                if parts._model is not self:
                    raise ValueError(f'Sketch "{parts.id}" isn\'t in this model.')
            else:
                parts = self._as_drawn(parts)
            exported = export_flat(FLAT_KINDS[ending], parts, path.stem)
        elif isinstance(parts, Sketch | Face):
            message = "A sketch or a face goes in an .svg or .dxf file"
            raise ValueError(f"{message}, and an {ending} file is of whole parts.")
        else:
            exported = export(
                self,
                KINDS[ending],
                self._these(parts),
                fineness=fineness,
                name=path.stem,
                is_all=parts is None,
            )
        format.write_bytes(exported.data, path)
        self._triangles, self._flat_size = exported.triangles, exported.size
        return path

    def _as_drawn(self, face: "Face") -> "Face":
        """The same face as it is by now, where its part was drawn. So moving or turning
        the part doesn't turn its outline."""
        if not face.part or face.part._model is not self:
            raise ValueError(f'Face "{face.name}" isn\'t in this model.')
        part = self.parts[face.part.id]
        drawn = part._drawn()
        if face.lasting:
            return drawn.face(face.name)
        for index, each in enumerate(part._measured().faces):
            if each.exact is face.exact:
                return drawn.faces[index]
        message = (
            f'"{part.name}" has changed since face "{face.name}" was taken from it'
        )
        raise ValueError(f"{message}. Take it again.")

    @property
    def exported_size(self) -> tuple[float, float] | None:
        """How wide and high the last export was, in mm. None if it was of parts, or if
        nothing was exported yet."""
        return self._flat_size

    @property
    def exported_triangles(self) -> int | None:
        """How many triangles the last export made. None if it was STEP, which has
        none, or if nothing was exported yet."""
        return self._triangles

    # Saving it

    def save(
        self,
        path: str | Path | None = None,
        *,
        overwrite: bool = False,
        by: str = "",
        note: str = "",
        choose: Mapping[str, Side] | None = None,
    ) -> Path:
        """Save the file you opened, and return its path.

        What others changed in it meanwhile stays, and is in this model too afterwards.
        A warning says what that was. If both changed the same thing, this raises
        `ConflictError` with both values and saves nothing. Ask which one it should be,
        then use `choose`, such as `{"variables/length/value": "theirs"}`.

        `by` is your name, and `note` says in a few words what you did, for the app.

        Another path makes a second file, for trying something else. One that is there
        already is only replaced with `overwrite=True`.
        """
        if path is None and self.path is None:
            raise ValueError("This model is new, so say where to save it.")
        if path is None and overwrite:
            raise ValueError("Give the path of the file to overwrite.")
        if path is not None and not str(path).endswith(SUFFIX):
            raise ValueError(f"The file's name has to end in {SUFFIX}.")
        target = Path(path if path is not None else self.path or "")
        _check_folder(target)
        real = disk.real_path(target)
        in_place = self.path is not None and (
            path is None or real == disk.real_path(self.path)
        )
        file = self.file.model_copy()
        if self._source and not in_place:
            file.based_on = self._source
        format.to_text(file)  # refuses bad data before any writing
        self._save_pictures(real.parent)
        self._save_imports(real.parent)
        others = self._seen[1:] if in_place else self._seen
        request = saving.Request(
            path=real,
            file=file,
            by=Author(kind="script", name=by.strip()),
            base=self._base if in_place else None,
            note=note.strip(),
            seen=self._source.sha256 if in_place and self._source else "",
            choose=choose or {},
            asked=self._asked,
            replace=overwrite,
            make=path is not None and self._is_gone,
            made_from=tuple(filter(None, map(_kept, others))),
        )
        try:
            saved = saving.save(request)
        except saving.Clash as clash:
            from everydaycad.versions import ConflictError

            about = saving.why_still_open(clash, choose or {})
            self._asked = clash.asked
            raise ConflictError(clash.conflicts, about) from None
        except saving.Taken:
            message = f"{target} already exists. Pass overwrite=True to replace it."
            raise FileExistsError(message) from None
        except saving.Gone:
            self._is_gone = True  # After this, giving the path is on purpose.
            raise FileNotFoundError(
                f"{target} was deleted or moved, so nothing was saved. Say where to "
                "save it: save(path)."
            ) from None
        except saving.Unreadable as error:
            raise ValueError(
                f"{target} was changed by something else and can't be combined with "
                f"this, so nothing was saved. {error}"
            ) from None
        ours, base = saved.ours or self.file.model_copy(deep=True), self._base
        apart.rename(self.file, saved.renamed)
        _take_over(self.file, saved.file)
        if saved.path != real:
            target = saved.path
        self.path = target
        seen = Seen(target.absolute(), saved.data, saved.time)
        self._remember(seen)
        self._warn(saved, ours, base, "theirs" in (choose or {}).values())
        return target

    def _save_pictures(self, folder: Path) -> None:
        """Put the pictures that are used beside the file. One that is missing stays
        missing, and doesn't stop anything."""
        for picture in pictures.used_in(self.file):
            if data := self._pictures.get(picture.file):
                pictures.keep(folder, picture.file, data)
                continue
            found = self._find_picture(picture.file)
            if found is None or pictures.find(folder, picture.file):
                continue
            try:
                pictures.keep(folder, picture.file, pictures.load(found))
            except (pictures.NotAPicture, OSError) as error:
                message = f"The picture {picture.file} wasn't copied along. {error}"
                warnings.warn(message, stacklevel=4)

    def _find_picture(self, name: str) -> Path | None:
        return pictures.find(self._beside, name) if self._beside else None

    def _save_imports(self, folder: Path) -> None:
        """The same for files that parts are imported from."""
        for name in imports.used_in(self.file):
            if data := self._imports.get(name):
                imports.keep(folder, name, data)
                continue
            found = imports.KEPT.find(self._beside, name) if self._beside else None
            if found is None or imports.KEPT.find(folder, name):
                continue
            try:
                imports.keep(folder, name, self._import_files.load(name))
            except (imports.NotImported, OSError) as error:
                message = f"The imported file {name} wasn't copied along. {error}"
                warnings.warn(message, stacklevel=4)

    def rename_file(self, name: str) -> Path:
        """Give the file you opened or saved another name, in the same folder, and
        return its new path. Its history goes along, and an app that has it open
        follows.

        It needs no `.ecad.json` at the end. Changes that you didn't save yet stay
        unsaved.
        """
        if self.path is None:
            raise ValueError("This model isn't in a file yet. Give save a path.")
        name = name.strip().removesuffix(SUFFIX)
        if (
            not name
            or name.startswith(".")
            or re.search(r'[<>:"/\\|?*\x00-\x1f]', name)
        ):
            message = "A file's name can't start with a dot, or have any of these in it"
            raise ValueError(f'{message}: < > : " / \\ | ? *')
        old = self._where_now()
        target = old.with_name(f"{name}{SUFFIX}")
        if target.name == old.name:
            self.path = self.path.with_name(old.name)
            return self.path
        try:
            saving.rename(old, target)
        except saving.Taken:
            raise FileExistsError(f"There is a {target.name} already.") from None
        except saving.HasHistory:
            message = f"A file that is gone was called {target.name}, and its history"
            raise FileExistsError(f"{message} is kept. Use another name.") from None
        except saving.Gone:
            raise FileNotFoundError(f"{old} was deleted or moved.") from None
        except saving.CannotKeep:
            message = "The history of this folder can't be written, so it can't go"
            raise OSError(f"{message} along. The file has its old name.") from None
        self.path = self.path.with_name(target.name)
        seen = [replace(self._seen[0], path=target), *self._seen[1:]]
        self._seen, self._source = seen, _source(seen[0])
        return self.path

    def _where_now(self) -> Path:
        """Its own file, which someone else may have renamed."""
        assert self.path is not None
        known = {self._source.sha256} if self._source else set[str]()
        return saving.where_now(disk.real_path(self.path), known)

    def _remember(self, seen: Seen) -> None:
        """What the file held when this model had everything that is in it."""
        self._source = _source(seen)
        self._seen = [seen]
        self._base = format.parse(seen.data)[0]
        self._asked: dict[str, str] = {}
        self._is_gone = False

    def _warn(
        self,
        saved: saving.Saved,
        ours: ft.EcadFile,
        base: ft.EcadFile | None,
        has_theirs: bool,
    ) -> None:
        """The file is saved by now, so trouble here is only a warning."""
        name = saved.path.name
        said: list[str] = []
        names = [
            "the person in the app" if author.kind == "you" else str(author)
            for author in saved.by
        ]
        who = saving.and_list(names) or "someone else"
        if saved.came_in:
            about = f"{name} was changed by {who} while you worked. That is in it too "
            about += "now, and in this model:"
            if has_theirs:  # Those can be from before this model was opened.
                about = f'{name} has what you chose "theirs" for, and whatever else '
                about += "others changed while you worked. So in this model:"
            said.append(about + "".join(f"\n  {it}" for it in saved.came_in))
        if saved.left_out:
            said.append(f"{name} was changed while you worked. {saved.left_out}")
        said += apart.in_words(saved.renamed)
        if saved.theirs and base:
            said += shared_parts(base, ours, saved.theirs, saved.file)
            if problems := self.problems:
                sides = [Model(it, folder=self._beside) for it in (ours, saved.theirs)]
                known = [problem for side in sides for problem in side.problems]
                said += [
                    f"Can't be built together. {problem}"
                    for problem in problems
                    if problem not in known
                ]
        if saved.replaced:
            said.append(
                f"{name} had changes that aren't in it any more. The version before is "
                "in its history:" + "".join(f"\n  {it}" for it in saved.replaced)
            )
        if not saved.is_kept:
            said.append(
                f"{name} is saved, but its history couldn't be kept. There is no going "
                "back to this version later."
            )
        for text in said:
            warnings.warn(text, skip_file_prefixes=(HERE,))


def _kept(seen: Seen) -> Source | None:
    version = saving.keep(seen)
    return saving.source(version) if version else None


def _take_over(old: BaseModel, new: BaseModel) -> None:
    """Make one the same as the other, keeping the objects that are in both.

    A script may still hold those, and what it changes in them has to count.
    """
    for name in type(new).model_fields:
        before, after = getattr(old, name), getattr(new, name)
        if isinstance(before, list) and isinstance(after, list):
            left = list(before)
            before[:] = [_newer(_take(left, item), item) for item in after]
        else:
            setattr(old, name, _newer(before, after))


def _take(left: list[object], item: object) -> object:
    """Take out what this item was before. Without an id or a name, such as a group of
    edges, that is only something that hasn't changed."""
    name = _name_of(item)
    for index, old in enumerate(left):
        if old == item if name is None else _name_of(old) == name:
            return left.pop(index)
    return None


def _newer(before: object, after: object) -> object:
    if type(before) is type(after) and isinstance(before, BaseModel):
        assert isinstance(after, BaseModel)
        _take_over(before, after)
        return before
    return after


def _name_of(item: object) -> object:
    return getattr(item, "id", None) or getattr(item, "name", None)


def _steps(
    model: Model, home: ft.EcadDocument, steps: Iterable[ft.Step]
) -> Lookup["AnyStep"]:
    found = {step.id: _step(model, step, home) for step in steps}
    return Lookup("step", found, {id: step.name for id, step in found.items()})


def _yes(value: bool) -> bool:
    """A script can pass anything, and `save` would only complain much later."""
    if not isinstance(value, bool):
        raise ValueError(f"This has to be True or False, not {value!r}.")
    return value


type _Named = (
    Document | Material | Part | _Between[Any] | RigidGroup | Camera | Step[Any]
)


def _shown(thing: _Named) -> str:
    """What `print` shows."""
    return f"{type(thing).__name__} {thing.id} ({thing.name})"


class Document:
    """One document of a file: a list of parts, with the steps that make them."""

    def __init__(self, model: Model, data: ft.EcadDocument) -> None:
        self._model = model
        self.data = data
        """The document as it is in the file."""

    @override
    def __repr__(self) -> str:
        return _shown(self)

    @property
    def id(self) -> str:
        return self.data.id

    @property
    def name(self) -> str:
        return self.data.name

    def rename(self, name: str) -> None:
        """Change the name. The id stays, so nothing else changes."""
        self._check_here()
        _make(ft.Part, id=self.id, name=name)
        self.data.name = name

    @property
    def parts(self) -> Lookup["Part"]:
        found = {it.id: Part(self._model, it, self.data) for it in self.data.parts}
        return Lookup("part", found, {id: part.name for id, part in found.items()})

    @property
    def steps(self) -> Lookup["AnyStep"]:
        """Its steps, in the order in which they are built."""
        return _steps(self._model, self.data, self.data.steps)

    @property
    def joints(self) -> Lookup["Joint"]:
        found = {
            it.id: Joint(self._model, it, self.data)
            for it in self.data.joints
            if not isinstance(it, ft.Relationship)
        }
        return Lookup("joint", found, {id: it.name for id, it in found.items()})

    @property
    def relationships(self) -> Lookup["Relationship"]:
        """What add_align, add_angle, add_center and add_tangent added to it."""
        found = {
            it.id: Relationship(self._model, it, self.data)
            for it in self.data.joints
            if isinstance(it, ft.Relationship)
        }
        return Lookup("relationship", found, {id: it.name for id, it in found.items()})

    @property
    def rigid_groups(self) -> Lookup["RigidGroup"]:
        """Its rigid groups, which hold parts together as one."""
        groups = self.data.rigid_groups or []
        found = {it.id: RigidGroup(self._model, it, self.data) for it in groups}
        return Lookup("rigid group", found, {id: it.name for id, it in found.items()})

    @property
    def cameras(self) -> Lookup["Camera"]:
        """Its saved cameras."""
        found = {
            it.id: Camera(self._model, it, self.data) for it in self.data.cameras or []
        }
        return Lookup("camera", found, {id: it.name for id, it in found.items()})

    def loose(self) -> "Loose":
        """What the joints leave free: in how many ways it can still move (`count`), the
        ids of the `parts` and `joints` that can, the joints that do nothing (`idle`)
        and those that can't all be met (`clashing`). Parts without joints don't count.
        """
        self._check_here()
        return self._model._assembly(self.data).loose()

    def settle(self) -> None:
        """Write down where the parts are, after a changed size moved some of them.

        The file is right without this, as they are put together from it each time. It
        is for other programs that read `place` from the file themselves.
        """
        self._check_here()
        self._model._keep_places(self.data)

    def duplicate(self, name: str | None = None) -> "Document":
        """Put a copy right after it, with all that is in it. The copy has ids of its
        own, and goes by the same variables."""
        self._check_here()
        if name is not None:
            _make(ft.Part, id=self.id, name=name)
        copy = renaming.duplicate(self._model.file, self.data, name)
        return Document(self._model, copy)

    def duplicate_parts(
        self,
        parts: "Iterable[Part | str]",
        moved: tuple[Size, Size, Size],
        *,
        outside: "bool | Iterable[_Holding | str] | None" = None,
    ) -> "Duplicated":
        """Copy parts together with the joints, relationships and rigid groups between
        them, such as one more key of a piano. `moved` is how far from the originals the
        copies are.

        A part that is a copy of another one (see `Model.insert_part`) becomes
        one more copy of the same original, and follows that. Any other part gets steps
        of its own, so nothing that you change in the original changes the copy. The
        sketches and planes that those steps use come along, whatever part they are in.

        A joint to a part that isn't copied is made again for the copy if it leads to
        what is grounded, such as a frame. It sits as much farther along that part, so
        its limits and its angle mean the same. What only hangs on these parts stays
        with the originals. `outside` says it another way: True for every joint to a
        part that isn't copied, False for none, or the joints to take along. One that
        can't be made there raises `ValueError`, and nothing is added.

        The same goes for relationships, but those never change. So one comes along if
        it still holds where the copy is: an angle always does, and an align does if
        `moved` goes along the face. If you don't set `outside`, those that would pull
        the copy back, or have a problem already, are left out, and `left_out` of the
        result says why.

        A rigid group whose parts are all copied gets a copy. If only some of them are,
        the copies are put in the original group if that leads to what is grounded. They
        then need no joint of their own to what the group hangs on. Otherwise two or
        more of them get a group of their own. Copies that joints hold together go in
        only one group that moves, or in none if one of them goes with what stays.
        `outside` works for these groups as it does for joints: with True the copies are
        put in all of them, with False in none, and otherwise in those that it names.
        Both the group and joints to what it hangs on can keep the original from moving.

        Materials, limits and descriptions of parts, steps and joints come along. What
        stays where it is among these parts does so among the copies too, unless they
        hang on something that isn't copied. The first part, which stays without saying
        so, needs a joint or a rigid group with another copied part for that.

        A joint can have a single place, on a face or edge of one of its parts. If only
        one of them is copied, the copy gets a coordinate system there for its joint.
        """
        self._check_here()
        model, home = self._model, self.data
        chosen = [self.parts[it] if isinstance(it, str) else it for it in parts]
        if not chosen:
            raise ValueError("Say which parts to copy.")
        for part in chosen:
            if part._model is not model or part._home is not home:
                raise ValueError(f'Part "{part.id}" isn\'t in this document.')
            part._check_here()
            part._check_own()
        ids = {part.id for part in chosen}
        by = chosen[0]._lengths(moved)
        there = [it.id for it in duplicating.outside_joints(home, ids)]
        partly = [it.id for it in duplicating.outside_groups(home, ids)]
        built = model.rebuild()
        here = f"documents/{home.id}/joints/"
        wrong = [it.where for it in model.problems if it.where.startswith(here)]
        broken = {where.removeprefix(here).partition("/")[0] for where in wrong}
        # One that holds nothing now could hold the copy, and so move that.
        seats = {id: on for id, on in built.joints.items() if id not in broken}
        model._keep_places(home)
        left_out: dict[str, str] = {}
        into: list[str] = []
        if outside is None:
            into = [it.id for it in duplicating.grouped_with_ground(home, ids)]
            kept: list[str] = []
            for it in duplicating.held_by_ground(home, ids, into):
                why = None
                if isinstance(it, ft.Relationship):
                    why = duplicating.pulls_back(home, it, ids, by, seats, built.ties)
                if why:
                    left_out[it.id] = why
                else:
                    kept.append(it.id)
        elif isinstance(outside, bool):
            kept, into = (there, partly) if outside else ([], [])
        else:
            joints = {**self.joints, **self.relationships}
            every: dict[str, _Holding] = {**self.rigid_groups, **joints}
            names = {id: it.name for id, it in every.items()}
            find = Lookup("joint, relationship or rigid group", every, names)
            kept = []
            for it in outside:
                if isinstance(it, str) and it in joints and it in self.rigid_groups:
                    message = f'There is a joint and a rigid group "{it}". Pass the one'
                    message += f' you mean, such as model.rigid_groups["{it}"].'
                    raise ValueError(message)
                thing = find[it] if isinstance(it, str) else it
                is_group = isinstance(thing, RigidGroup)
                if thing.id not in (partly if is_group else there):
                    message = f'"{thing.id}" doesn\'t hold one of these parts to one'
                    message += f" that stays. Those that do: {[*there, *partly]}."
                    raise ValueError(message)
                (into if is_group else kept).append(thing.id)
        try:
            places = {
                id: {it.id: it.placing for it in array.copies}
                for id, array in built.arrays.items()
            }
            made = duplicating.duplicate(
                model.file, home, ids, by, kept, seats, built.ties, into, places
            )
        except duplicating.CantFollow as error:
            called = removing.word(error.joint).capitalize()
            message = f'{called} "{error.joint.id}" can\'t come along. {error} Or leave'
            message += " it out with outside=. Nothing was added."
            raise ValueError(message) from None

        def copied[T: Part | AnyStep | Joint | Relationship | RigidGroup](
            what: str, there: Lookup[T], ids: Mapping[str, str]
        ) -> Lookup[T]:
            names = {old: there[old].name for old in ids if old in there}
            found = {old: there[id] for old, id in ids.items() if old in there}
            return Lookup(f"copied {what}", found, names)

        return Duplicated(
            parts=copied("part", self.parts, made.parts),
            steps=copied("step", self.steps, made.steps),
            joints=copied("joint", self.joints, made.joints),
            relationships=copied("relationship", self.relationships, made.joints),
            rigid_groups=copied("rigid group", self.rigid_groups, made.groups),
            left_out=left_out,
        )

    def remove(self, dependents: Dependents = "refuse") -> "Removed":
        """Take out the document, with all that is in it. A file needs at least one.

        While other documents have copies of its parts, this is refused, and says which.
        With `dependents="remove"` those go too, and with `dependents="keep"` they stay,
        with a problem each.
        """
        self._check_here()
        model, home = self._model, self.data
        if len(model.file.documents) == 1:
            raise ValueError("This is the only document, and a file needs one.")
        if dependents not in {"refuse", "remove", "keep"}:
            message = 'dependents has to be "refuse", "remove" or "keep"'
            raise ValueError(f'{message}, not "{dependents}".')
        copies = removing.copies(model.file, {part.id for part in home.parts})
        if dependents == "refuse":
            _refuse_if_used(f'Document "{self.id}"', removing.named_copies(copies))
        gone_too = copies if dependents == "remove" else []
        for document, _ in gone_too:
            model._keep_places(document)
        before = model._with_problems() if copies else None
        for document, removal in gone_too:
            removing.carry_out(document, removal, with_dependents=True)
        documents = model.file.documents
        documents[:] = [each for each in documents if each is not home]
        others = [removal for _, removal in gone_too]
        return Removed(
            steps=[
                *(step.id for step in home.steps),
                *(id for it in others for id in (*it.steps, *it.dependents)),
            ],
            parts=[
                *(part.id for part in home.parts),
                *(id for it in others for id in it.parts),
            ],
            joints=[
                *(it.id for it in home.joints),
                *(i for it in others for i in it.joints),
            ],
            rigid_groups=[
                *(it.id for it in home.rigid_groups or []),
                *(i for it in others for i in it.groups),
            ],
            back=[id for it in others for id in it.back],
            freed=[id for it in others for id in it.freed],
            moved=[],
            reshaped=[],
            broken=model._effects(before, home, set()).broken if before else [],
        )

    def _check_here(self) -> None:
        if not any(each is self.data for each in self._model.file.documents):
            raise ValueError(f'Document "{self.id}" isn\'t in this model any more.')


class Material:
    """What parts have, and all that decides how they look.

    One that is built in can't be changed. Make one of your own with its base, with
    `Model.add_material` or `copy`. Changing that changes every part that has it.

    `base` is the built-in material that it is like in all but its color. `color` is
    for Realistic, which snapshots and `.glb` files show too. `shaded_color` is for
    Simple, plain pictures and STEP files.
    """

    def __init__(self, model: Model, id: str) -> None:
        self._model = model
        self._id = id
        self._own = next((it for it in model.file.materials or [] if it.id == id), None)

    @override
    def __repr__(self) -> str:
        return _shown(self)

    @property
    def id(self) -> str:
        return self._id if self._own is None else self._own.id

    @property
    def name(self) -> str:
        return self._id if self._own is None else self._own.name

    @property
    def is_built_in(self) -> bool:
        return self._own is None

    def rename(self, name: str) -> None:
        """Change the name. The id stays, so its parts keep it."""
        self._change(name=name)

    @property
    def base(self) -> ft.BuiltInMaterial:
        """The built-in material that it is like in all but its color, such as "felt" or
        "glossy plastic". One that is built in is its own."""
        if self._own is None:
            return cast(ft.BuiltInMaterial, self._id)
        return self._own.base

    @base.setter
    def base(self, base: ft.BuiltInMaterial) -> None:
        self._change(base=base)

    @property
    def color(self) -> str:
        """Its color in Realistic, such as "#c0392b"."""
        return self._look.color

    @color.setter
    def color(self, color: str) -> None:
        self._change(color=color)

    @property
    def shaded_color(self) -> str | None:
        """Its color in Simple, or None if that is the same as `color`."""
        return None if self._own is None else self._own.shaded_color

    @shaded_color.setter
    def shaded_color(self, color: str | None) -> None:
        self._change(shaded_color=color)

    @property
    def parts(self) -> "list[Part]":
        """Every part that has it, also the copies that have it from their original."""
        has = looks.materials_on(self._model.file)
        return [it for id, it in self._model.parts.items() if has[id] == self.id]

    def copy(self, name: str | None = None) -> "Material":
        """Make one of your own that looks the same. No part has it yet."""
        self._check_here()
        if name is None:
            name = self._model._free_material_name(format.split_name(self.name)[0])
            name = name[:1].upper() + name[1:]
        return self._model.add_material(
            name, base=self.base, color=self.color, shaded_color=self.shaded_color
        )

    def remove(self) -> "list[Part]":
        """Take it out of the file. Its parts get the plain one, and this gives back
        which those are. A copy goes on following its original."""
        own = self._changing()
        file = self._model.file
        file.materials = [it for it in file.materials or [] if it is not own] or None
        changed: list[Part] = []
        for part in self._model.parts.values():
            if part._part.material == own.id:
                part._part.material = looks.PLAIN
                changed.append(part)
        return changed

    @property
    def _look(self) -> "looks.Look":
        own = self._own
        return looks.KNOWN[self._id].look if own is None else looks.look_of(own)

    def _change(self, **values: str | None) -> None:
        own = self._changing()
        _make(ft.OwnMaterial, **{**dict(own), **values})
        for field, value in values.items():
            setattr(own, field, value)

    def _changing(self) -> ft.OwnMaterial:
        """The data of it, unless it can't be changed."""
        self._check_here()
        if self._own is None:
            message = f'"{self._id}" is built in, so it can\'t be changed. Make one of '
            message += f'your own from it: model.add_material("My {self._id}", '
            raise ValueError(f'{message}base="{self._id}").')
        return self._own

    def _check_here(self) -> None:
        if self._own is not None and not any(
            it is self._own for it in self._model.file.materials or []
        ):
            raise ValueError(f'Material "{self.id}" isn\'t in this model any more.')


@works.only_where_it_works
class Part(_Repeats["AnyStep"]):
    """One part of a model. If it is a mesh, not everything here works on it."""

    def __init__(self, model: Model, part: ft.Part, home: ft.EcadDocument) -> None:
        self._model = model
        self._part = part
        self._home = home

    @override
    def __repr__(self) -> str:
        return _shown(self)

    @property
    def id(self) -> str:
        return self._part.id

    @property
    def name(self) -> str:
        return self._part.name

    def rename(self, name: str) -> None:
        """Change the name. The id stays, so nothing else changes."""
        self._check_here()
        _make(ft.Part, id=self.id, name=name)
        self._part.name = name

    @property
    def description(self) -> str | None:
        return self._part.description

    @description.setter
    def description(self, description: str | None) -> None:
        made = _make(ft.Part, id=self.id, name=self.name, description=description)
        self._part.description = made.description or None

    @property
    def material(self) -> str:
        """The id of its material, which alone decides how it looks, and changes no
        shape. A new part has "plain", which says nothing about what it is made of. Many
        others are built in, such as "steel", "varnished oak" and "felt", and
        `Model.materials` has all of them. For another color, make a material of your
        own with `Model.add_material`.

        Set it to an id, a name or a `Material`. A copy has that of its original until
        you give it another one, and again once you set it to None."""
        return looks.materials_on(self._model.file)[self.id]

    @material.setter
    def material(self, material: "Material | str | None") -> None:
        self._check_here()
        if material is not None:
            self._part.material = self._model._material(material).id
        elif self._insert is None:
            message = (
                'Every part has a material. The one that new parts get is "plain".'
            )
            raise ValueError(message)
        else:
            self._part.material = None

    @property
    def follows_material(self) -> bool:
        """Whether it is a copy that has the material of its original."""
        return self._part.material is None and self._insert is not None

    # Where it is. Its steps always build it where it was drawn, so none of this changes
    # its shape, its names, or anything that is made from it.

    @property
    def moved(self) -> "Place3":
        """How far it is moved from where it was drawn, along x, y and z in mm."""
        return self._placing.moved

    @property
    def turned(self) -> "tuple[float, Place3] | None":
        """How it is turned from how it was drawn: the angle in degrees, and the
        direction it is turned around, such as (30, (0, 0, 1)). None if it isn't.

        Whatever it was turned around, this is what comes out as one turn about
        (0, 0, 0). `moved` comes after it.
        """
        return self._placing.turned

    def move(self, by: tuple[Size, Size, Size]) -> None:
        """Move it by this much along x, y and z, from where it is now."""
        self._put(self._placing.then(moving(self._lengths(by))))

    def turn(
        self,
        angle: Size,
        around: Around = "Z",
        about: tuple[Size, Size, Size] | None = None,
    ) -> None:
        """Turn it by this many degrees, from how it is now.

        `around` is "X", "Y", "Z" or a direction such as (1, 1, 0). When that points at
        you, the part turns counter-clockwise. The line it turns around goes through the
        middle of the part, or through the point `about`.
        """
        way = _way(around)
        center = self._middle() if about is None else self._lengths(about)
        self._put(self._placing.then(turning(self._degrees(angle), way, center)))

    def place(
        self,
        moved: tuple[Size, Size, Size] = (0, 0, 0),
        turned: tuple[Size, Around] | None = None,
    ) -> None:
        """Say afresh where it is, seen from where it was drawn. This takes what `moved`
        and `turned` give, so `b.place(a.moved, a.turned)` moves b as a was."""
        turn = DRAWN
        if turned is not None:
            angle, around = turned
            turn = turning(self._degrees(angle), _way(around))
        self._put(turn.then(moving(self._lengths(moved))))

    def drag(self, at: tuple[Size, Size, Size], to: tuple[Size, Size, Size]) -> float:
        """Pull a spot of the part to another place, as the mouse does in the app. Both
        are points in the document, and `at` is where the spot is now.

        What is joined to it comes along, and all of it moves as little as it can. If
        the joints don't let it get there, it goes as near as it can. Gives back how far
        off it still is, in mm."""
        start, end = self._lengths(at), self._lengths(to)
        if not self._is_joined:
            by = moving([b - a for a, b in zip(start, end, strict=True)])
            self._put(self._placing.then(by))
            return 0.0
        self._check_here()
        spot = self._placing.undone.point(start)
        grip = self._model._assembly(self._home).hold(self.id, spot)
        for _ in range(MOST_PULLS):
            if grip.pull(end):
                break
        self._model._write_places(self._home, grip.placings)
        return grip.off

    def put_back(self) -> None:
        """Put it back where it was drawn."""
        self._put(DRAWN)

    @property
    def grounded(self) -> bool:
        """Whether it stays where it is when joints move the others. The first part of a
        document does, until another part is grounded or this is set to False. Setting
        it to True on two parts grounds both. You can still move it yourself.

        A rigid group with a grounded part in it stays as a whole. This says nothing
        about that: it is only about the part itself."""
        return self.id in format.grounded(self._home)

    @grounded.setter
    def grounded(self, grounded: bool) -> None:
        self._check_here()
        self._model._keep_places(self._home)  # Others can be the ones to move now.
        others = [it for it in self._home.parts if it is not self._part]
        is_first = self._home.parts[0] is self._part
        if _yes(grounded):
            self._part.grounded = True
        else:  # The first one is grounded unless something says that it isn't.
            is_said = any(it.grounded for it in others)
            used = format.used_up(self._home).items()
            is_whole = any(step.part == self.id for _, step in used)
            is_first = is_first and not is_said
            self._part.grounded = False if is_first or is_whole else None

    @property
    def _placing(self) -> Placing:
        where = f"documents/{self._home.id}/parts/{self.id}/place"
        if wrong := format.place_problem(self._part, where):
            raise BuildError(format.in_words(self._model.file, [wrong]))
        if _joins_as_drawn(self._home):
            placings = {it.id: Placing.of(it.place) for it in self._home.parts}
        else:
            placings = self._model._assembly(self._home).placings
        # One that is used up is where it is on the whole.
        if self.id in format.used_up(self._home):
            return in_wholes(self._home, placings)[self.id]
        return placings[self.id]

    @property
    def _is_joined(self) -> bool:
        """Whether a joint or a rigid group can hold it to other parts."""
        things = (*self._home.joints, *(self._home.rigid_groups or []))
        return any(self.id in thing.parts for thing in things)

    def _put(self, placing: Placing) -> None:
        """What is joined to it comes along. If the joints don't let it, this raises,
        and nothing moves."""
        self._check_here()
        self._check_own()
        if self._is_joined:
            assembly = self._model._assembly(self._home)
            self._model._write_places(self._home, assembly.put(self.id, placing))
        else:
            repeating.place_parts(self._home, {self.id: placing})

    def _lengths(self, sizes: tuple[Size, Size, Size]) -> "Place3":
        length = Formulas(self._model.file.variables).length
        x, y, z = sizes
        return length(x), length(y), length(z)

    def _degrees(self, angle: Size) -> float:
        return Formulas(self._model.file.variables).angle(angle)

    def _middle(self) -> "Place3":
        """The middle of the box around it as it was drawn, and where that is now. So it
        is always the same spot on the part."""
        from everydaycad.measure import middle

        if self.is_mesh:
            return self._placing.point(self._drawn_mesh.middle)
        return self._placing.point(middle(self._drawn_solid))

    @property
    def steps(self) -> Lookup["AnyStep"]:
        """The steps that are in it, in the order in which they are built. Sketches that
        only this part uses are among them."""
        belongs = belonging.belonging_in(self._home)
        steps = (
            step
            for step in self._home.steps
            if (step.part or belongs.get(step.id)) == self.id
        )
        return _steps(self._model, self._home, steps)

    @property
    def dependents(self) -> list[str]:
        """The ids of the steps in other parts that can't be there without this one.
        `copies` has the parts that follow it."""
        self._check_here()
        return removing.plan(self._home, parts={self.id}).dependents

    def remove(self, dependents: Dependents = "refuse") -> "Removed":
        """Take out a part.

        While it has steps, or something else needs it, this is refused, and says what
        that is. With `dependents="remove"` all of that goes too. Only sketches, planes
        and so on that other parts use stay, and aren't in a part any more. With
        `dependents="keep"`, the steps of other parts stay as well, with a problem each.
        Gives back what went and what it did to the rest.
        """
        self._check_here()
        what = f'Part "{self.id}"'
        return self._model._remove(what, self._home, dependents, parts={self.id})

    def _is_here(self) -> bool:
        return self._home in self._model.file.documents and any(
            part is self._part for part in self._home.parts
        )

    def _check_here(self) -> None:
        if not self._is_here():
            raise ValueError(f'Part "{self.id}" isn\'t in this model any more.')

    @property
    def used_by(self) -> "Combine | None":
        """The step that made it part of another one, or None. It has no solid of its
        own from there on, and its joints, rigid groups and material rest. All of
        that is back once that step is gone, or keeps its parts."""
        step = format.used_up(self._home).get(self.id)
        return None if step is None else Combine(self._model, step, self._home)

    def _check_own(self) -> None:
        """Refuse one that is only a piece of another part now."""
        if by := self.used_by:
            message = f'Part "{self.id}" is used up by "{by.id}", so it is a piece of '
            message += f'part "{by.data.part}" now. Use that one, or remove '
            raise ValueError(f'{message}"{by.id}" first.')

    # Copies

    @property
    def original(self) -> "Part | None":
        """The part that this is a copy of, and follows. None if it isn't one, or if
        that part is gone. See `Model.insert_part`, and `Insert.original` to make it
        a copy of another one."""
        step = self._insert
        if step is None or step.original not in self._model.parts:
            return None
        return self._model.parts[step.original]

    @property
    def copies(self) -> list["Part"]:
        """The parts that are copies of this one, and follow it."""
        return [
            self._model.parts[step.part]
            for _, step in format.inserts_in(self._model.file)
            if step.original == self.id
        ]

    @property
    def _insert(self) -> ft.Insert | None:
        steps = (step for step in self._home.steps if isinstance(step, ft.Insert))
        return next((step for step in steps if step.part == self.id), None)

    def called(self, thing: "str | Face | Edge | Corner") -> str:
        """What this copy calls a face, edge or corner of its original:
        `crank_2.called(bar.top)` is `crank-2/crank-bar/top`."""
        step = self._insert
        if step is None:
            message = f'Part "{self.id}" isn\'t a copy of another part, so its faces'
            raise ValueError(f"{message} only have their own names.")
        original = self.original
        if original is None:
            raise ValueError(_lost_original(step))
        return format.on_copy(step.id, _name(original._home, thing))

    # Building it

    def add_sketch(
        self, name: str, on: Flat = "XY", *, description: str | None = None
    ) -> "Sketch":
        """Start a sketch on "XY", "XZ" or "YZ", on a plane or UCS, or on a face, such
        as `plate.top` for the `plate` that `extrude` gave back."""
        self._check_here()
        return self._model._add_sketch(name, on, description, self.id, self._home)

    def add_plane(
        self,
        name: str,
        on: "Flat | Straight | None" = None,
        *,
        description: str | None = None,
        **place: "Unpack[PlaneWords]",
    ) -> "Plane":
        """Add a plane to sketch on. There are five ways to say where it is.

        - `on`, with `offset`, `toward_x`, `toward_y`, `at` and `face`: that far from
          something, and leaning that many degrees each way about the point `at`. `on`
          is "XY", "XZ", "YZ", another plane, a UCS, a flat face, a line of a sketch,
          such as `sketch.line_name("l1")`, or a straight edge with one of its two faces
          in `face`. All of these go by the x and y of what it is measured from.
        - `between=(a, b)`: halfway between two flat things.
        - `through=(p, q, r)`: through three points. The first is its 0, 0, and x goes
          toward the second.
        - `square_to=line, through=p`: square to something straight, at a point.
        - `touching=face, angle=30`: against a round face, that far around it.
        """
        self._check_here()
        spot = _plane(self._model, self._home, on, place)
        return self._model._add_plane(name, spot, description, self.id, self._home)

    def add_axis(
        self,
        name: str,
        along: "Straight | None" = None,
        *,
        description: str | None = None,
        **place: "Unpack[AxisWords]",
    ) -> "Axis":
        """Add an axis: a line that goes on forever, and points one way.

        - `along`: a straight edge, a line of a sketch, or the center line of a round
          edge, a round face, or a circle or arc of a sketch.
        - `through=(p, q)`: through two points, from the first to the second.
        - `square_to=face, through=p`: straight out of something flat, at a point.
        - `where=(a, b)`: where two flat things meet.

        `reverse=True` makes it point the other way.
        """
        self._check_here()
        spot = _axis(self._home, along, place)
        return self._model._add_axis(name, spot, description, self.id, self._home)

    def add_point(
        self,
        name: str,
        at: "Spotted | tuple[Size, Size] | tuple[Size, Size, Size] | None" = None,
        *,
        description: str | None = None,
        **place: "Unpack[PointWords]",
    ) -> "Point":
        """Add a point.

        - `at`: a corner, the middle of a straight edge, or the center of a round edge
          or a face, such as `part.edge("slab/l1 & slab/top")`. Or the "origin", a point
          of a sketch, such as `sketch.point_name("p1")`, or three sizes: x, y and z.
        - `on=face, at=(x, y), offset=3`: that far along a flat thing, and out of it.
        - `where=(a, b)`: where something straight goes through something else.
        """
        self._check_here()
        spot = _point(self._model, self._home, at, place)
        return self._model._add_point(name, spot, description, self.id, self._home)

    def add_ucs(
        self,
        name: str,
        at: "Spotted" = "origin",
        *,
        description: str | None = None,
        **place: "Unpack[UcsWords]",
    ) -> "Ucs":
        """Add a coordinate system: a point with its own x, y and z.

        `at` is a point that is there already, as in `add_point`. `z` and `x` are what
        those two go by: anything straight, or anything flat, which counts as the way it
        faces. Without them, z is the document's Z, and x is as in a sketch on what z
        goes by. `reverse=True` turns it over, `turn` is in degrees around z, and
        `offset` moves it along its own x, y and z. Those happen in that order.
        """
        self._check_here()
        spot = _ucs(self._model, self._home, at, place)
        return self._model._add_ucs(name, spot, description, self.id, self._home)

    def extrude(
        self,
        sketch: "Sketch",
        distance: Size | None = None,
        *,
        up_to: "str | Face | None" = None,
        back: Size | None = None,
        name: str | None = None,
        reverse: bool = False,
        keep_lines: bool = False,
        description: str | None = None,
        areas: "Iterable[AreaName] | None" = None,
        taper: Size | None = None,
        end_size: Size | None = None,
        about: str | None = None,
        widths: "Iterable[Width]" = (),
    ) -> "Extrude":
        """Push a sketch into a solid, the way the sketch faces.

        The first one makes the part. A sketch that isn't in any part goes into this one
        then. Later ones add to it. Without a name it is called "Extrude 1", "Extrude 2"
        and so on, and so is a cut.
        Give a distance, or what it goes up to: a face, such as `lid.bottom`, or "next"
        for whatever comes next. A new part stops at the other parts, and an add at its
        own. `back` is how far it goes the other way too, with a distance.

        Where a later one meets the part, flush faces become one, unless `keep_lines` is
        set. `areas` takes only some of the sketch, such as
        `[sketch.area_at((5, 5))]`. It is needed where lines cross.

        `taper` is how many degrees the sides lean: more than 0 makes it narrower on the
        way, and less than 0 wider. Or give `end_size` instead, in percent: with 90, the
        outline ends at 90% of the sketch, all of it in proportion, holes too. An
        ellipse stays an ellipse then, which it doesn't with a taper. Each area scales
        about its middle, or about a point of the sketch, as in `about="p1"`. If it goes
        both ways, both ends have that size. If something stops it, it has that size at
        the farthest place of its end.

        `widths` are other widths on the way, one after another from the sketch, such as
        `[Width(depth=3, diameter=12)]` for a pin with a head. See `Width`. The taper or
        the end size is for what comes after them.
        """
        first = not self._has_steps()
        if first and keep_lines:
            raise ValueError("There is nothing to join yet, so no lines to keep.")
        extent = _extent(self._model, self._home, distance, back, up_to)
        if extent is None:
            raise ValueError("Give a distance, or what it goes up to, in up_to.")
        operation = "new" if first else "add"
        return self._extrude(
            sketch,
            extent,
            name,
            operation,
            reverse,
            description,
            areas,
            keep_lines=keep_lines,
            taper=taper,
            end_size=end_size,
            about=about,
            widths=widths,
        )

    def cut(
        self,
        sketch: "Sketch",
        distance: Size | None = None,
        *,
        up_to: "str | Face | None" = None,
        back: Size | None = None,
        name: str | None = None,
        reverse: bool | None = None,
        description: str | None = None,
        areas: "Iterable[AreaName] | None" = None,
        taper: Size | None = None,
        end_size: Size | None = None,
        about: str | None = None,
        widths: "Iterable[Width]" = (),
    ) -> "Extrude":
        """Cut a sketch out of the part, all the way through unless given a distance.

        `up_to` is a face to stop at, or "next" to go through the first wall it meets
        and leave the rest.

        From a face it goes into the solid. From a plane, all the way through is both
        ways, and anything else goes the way the plane faces. `reverse` turns it round,
        and `back` is how far it goes the other way too. `areas`, `taper`, `end_size`,
        `about` and `widths` are as in `extrude`. A cut all the way through has its end
        size where it comes out of the part.

        A counterbore is `widths=[Width(depth=6, diameter=11)]`, and a countersink
        `widths=[Width(diameter=12.6, taper=45)]`.
        """
        extent = _extent(self._model, self._home, distance, back, up_to)
        extent = extent or ft.OpenExtent(kind="all")
        return self._extrude(
            sketch,
            extent,
            name,
            "cut",
            reverse,
            description,
            areas,
            taper=taper,
            end_size=end_size,
            about=about,
            widths=widths,
        )

    def revolve(
        self,
        sketch: "Sketch",
        around: "Straight",
        angle: Size | None = None,
        *,
        cut: bool = False,
        both_ways: bool = False,
        name: str | None = None,
        reverse: bool = False,
        keep_lines: bool = False,
        description: str | None = None,
        areas: "Iterable[AreaName] | None" = None,
    ) -> "Revolve":
        """Turn a sketch around an axis, all the way round unless given an angle.

        `around` is anything straight that lies in the plane of the sketch: a line of
        the sketch, such as `sketch.line_name("l1")`, an edge, an axis, or "X", "Y" or
        "Z". The sketch can touch it. It can also cross it if it turns by 180 degrees
        at most, so a full cross section works. Then each side of the axis sweeps its
        own side, and at 180 degrees the two close up. See `Revolve.side`.

        The first step of a part makes it, and later ones add to it, or cut it with
        `cut=True`. It turns by the right-hand rule around the axis. `reverse` turns it
        the opposite way, and `both_ways` half of the angle each way. `keep_lines` and
        `areas` are as in `extrude`. Without a name it is called "Revolve 1" and so on.
        """
        first = not self._has_steps()
        if first and cut:
            raise ValueError("There is nothing to cut yet.")
        if keep_lines and (first or cut):
            raise ValueError("Only an add has lines to keep.")
        extent = _revolve_extent(self._model, angle, both_ways)
        self._check_sketch(sketch)
        if name is None:
            name = _next_name(self._home, "Revolve")
        step = _make(
            ft.Revolve,
            id=format.new_id(self._model.file, "step", name),
            name=name,
            kind="revolve",
            description=description,
            part=self.id,
            operation="new" if first else "cut" if cut else "add",
            sketch=sketch.id,
            areas=None if areas is None else sketch._name_areas(areas),
            axis=_name(self._home, around),
            extent=extent,
            reverse=reverse,
            keep_lines=keep_lines,
        )
        self._home.steps.append(step)
        return Revolve(self._model, step, self._home)

    def sweep(
        self,
        sketch: "Sketch",
        path: "Alongs | Helix",
        *,
        cut: bool = False,
        round_corners: bool = False,
        name: str | None = None,
        keep_lines: bool = False,
        description: str | None = None,
        areas: "Iterable[AreaName] | None" = None,
    ) -> "Sweep":
        """Move a sketch along a path, as for a pipe, a rail or a groove.

        `path` is another sketch, for all that is drawn in it apart from construction
        lines. Or it is one or a list of lines, arcs, circles and curves of sketches,
        and edges, that meet end to end, in any order:
        `[route.line_name("l1"), rise.line_name("a1")]`. The outline has to be at an end
        of the path and square to it, or anywhere on one that is closed.

        Sharp turns are cut at an angle, as in a picture frame. `round_corners` goes
        round the outside instead. A turn can't be sharper than the outline has room
        for.

        For a coil or a thread, pass `Helix(around, pitch, turns=...)`. The outline is
        beside the axis then, and in one plane with it.

        The first step of a part makes it, and later ones add to it, or cut it with
        `cut=True`. `keep_lines` and `areas` are as in `extrude`. Without a name it is
        called "Sweep 1" and so on.
        """
        first = not self._has_steps()
        if first and cut:
            raise ValueError("There is nothing to cut yet.")
        if keep_lines and (first or cut):
            raise ValueError("Only an add has lines to keep.")
        if round_corners and isinstance(path, Helix):
            raise ValueError("A helix has no corners to round.")
        self._check_sketch(sketch)
        along = _sweep_path(self._model, self._home, path, round_corners)
        if name is None:
            name = _next_name(self._home, "Sweep")
        step = _make(
            ft.Sweep,
            id=format.new_id(self._model.file, "step", name),
            name=name,
            kind="sweep",
            description=description,
            part=self.id,
            operation="new" if first else "cut" if cut else "add",
            sketch=sketch.id,
            areas=None if areas is None else sketch._name_areas(areas),
            path=along,
            keep_lines=keep_lines,
        )
        self._home.steps.append(step)
        return Sweep(self._model, step, self._home)

    def loft(
        self,
        sections: "Iterable[LoftSection]",
        *,
        cut: bool = False,
        smooth: bool = False,
        matches: "Iterable[tuple[OutlineSpot, OutlineSpot]] | None" = None,
        name: str | None = None,
        keep_lines: bool = False,
        description: str | None = None,
    ) -> "Loft":
        """Go from one outline to the next, such as from a square foot to a round neck.

        `sections` are two sketches or more, in order: `[foot, belly, neck]`. For some
        areas of one, pass `Outline(foot, areas=[...])`. The first or the last can be a
        point in place of an outline: "origin", "top/p1" of a sketch, a point that a
        step made, or a corner of a part. All outlines need as many holes.

        It goes straight from each to the next, or with `smooth` in one smooth surface
        through all of them. That needs three or more to make a difference.

        Corners meet the corners nearest to them, and left over ones a place along a
        line. If that comes out twisted, `matches` says what meets, and the rest goes by
        that: `[("foot/p1", "neck/p3")]`. For a place on a line or a circle, say how far
        along it is, from 0 to 1: `[("foot/p1", ("neck/c1", 0.25))]`. A circle starts at
        the right. `Loft.meeting` says what meets now.

        The first step of a part makes it, and later ones add to it, or cut it with
        `cut=True`. `keep_lines` is as in `extrude`. Without a name it is called
        "Loft 1" and so on.
        """
        first = not self._has_steps()
        if first and cut:
            raise ValueError("There is nothing to cut yet.")
        if keep_lines and (first or cut):
            raise ValueError("Only an add has lines to keep.")
        through = _loft_sections(self._model, self._home, sections)
        for section in through:
            if isinstance(section, ft.OutlineSection):
                self._check_sketch(self._model.sketches[section.sketch])
        if name is None:
            name = _next_name(self._home, "Loft")
        step = _make(
            ft.Loft,
            id=format.new_id(self._model.file, "step", name),
            name=name,
            kind="loft",
            description=description,
            part=self.id,
            operation="new" if first else "cut" if cut else "add",
            sections=through,
            smooth=_yes(smooth),
            matches=_loft_matches(self._model, through, matches),
            keep_lines=keep_lines,
        )
        self._home.steps.append(step)
        return Loft(self._model, step, self._home)

    def _check_sketch(self, sketch: "Sketch") -> None:
        if sketch._model is not self._model or not sketch._is_here():
            raise ValueError(f'Sketch "{sketch.id}" isn\'t in this model.')
        if sketch._home is not self._home:
            raise ValueError(f'Sketch "{sketch.id}" is in another document.')
        if not self._is_here():
            raise ValueError(f'Part "{self.id}" isn\'t in this model.')

    def hole(
        self,
        on: "Flat",
        at: "tuple[Size, Size] | Iterable[tuple[Size, Size]]",
        diameter: Size,
        depth: Size | None = None,
        *,
        counterbore: tuple[Size, Size] | None = None,
        countersink: Size | None = None,
        angle: Size | None = None,
        name: str | None = None,
        description: str | None = None,
    ) -> "Extrude":
        """Make a hole in a flat face, or several with the same size.

        `at` is where the center is, or a list of places, as in a sketch on that face.
        It goes all the way through unless given a depth. For the sizes that a screw
        needs, see `everydaycad.screw`.

        `counterbore` is a diameter and a depth, such as `(11, 6.4)`. `countersink` is
        the diameter at the face, and `angle` how wide its cone is, 90 degrees unless
        given.

        This is Quick hole in the app: a shortcut for a sketch with circles and a cut of
        it, and nothing more. Without a name, those are called as if you made them
        yourself, such as "Sketch 1" and "Extrude 2". It gives back the cut, and
        `model.sketches[cut.data.sketch]` is the sketch. The first circle has the
        diameter, and the others are kept equal to it.
        """
        self._check_here()
        places = _places(at)
        if counterbore is not None and countersink is not None:
            raise ValueError("Give a counterbore or a countersink, but not both.")
        if angle is not None and countersink is None:
            raise ValueError("The angle is for a countersink. Give its diameter too.")
        widths: list[Width] = []
        if counterbore is not None:
            wide, deep = counterbore
            widths = [Width(deep, diameter=wide)]
        elif countersink is not None:
            widths = [Width(diameter=countersink, taper=_half(angle))]
        _widths(self._model, self._home, widths)  # before anything is added
        across = _above_zero(self._model, "The diameter", diameter)
        for wide in (width.diameter for width in widths):
            if wide is not None and _above_zero(self._model, "It", wide) <= across:
                what = "counterbore" if countersink is None else "countersink"
                raise ValueError(f"The {what} has to be wider than the hole.")
        if depth is not None:
            _above_zero(self._model, "The depth", depth)
        lengths = Formulas(self._model.file.variables)
        for place in places:
            for value in place:
                lengths.length(value)

        outline = (
            _next_name(self._home, "Sketch") if name is None else f"{name} outline"
        )
        steps = self._home.steps
        before = len(steps)
        try:
            sketch = self.add_sketch(outline, on)
            first, *others = places
            made = sketch.circle(diameter, first)
            for place in others:
                sketch._same_circle(made.circle_id, place)
            return self.cut(
                sketch, depth, name=name, description=description, widths=widths
            )
        except BaseException:
            del steps[before:]
            raise

    def _extrude(
        self,
        sketch: "Sketch",
        extent: ft.Extent,
        name: str | None,
        operation: Literal["add", "cut", "new"],
        reverse: bool | None,
        description: str | None,
        areas: "Iterable[AreaName] | None",
        *,
        keep_lines: bool = False,
        taper: Size | None,
        end_size: Size | None,
        about: str | None,
        widths: "Iterable[Width]",
    ) -> "Extrude":
        self._check_sketch(sketch)
        _check_taper(self._model, taper)
        _check_end_size(self._model, end_size)
        if taper and end_size is not None:
            raise ValueError("Give a taper or an end size, but not both.")
        if about is not None and end_size is None:
            raise ValueError("Give an end_size too. Only that scales about a point.")
        if reverse is None:  # a cut from a face goes into the solid
            reverse = _usual_reverse(operation, sketch.on)
        if name is None:
            name = _next_name(self._home, "Extrude")
        step = _make(
            ft.Extrude,
            id=format.new_id(self._model.file, "step", name),
            name=name,
            kind="extrude",
            description=description,
            part=self.id,
            operation=operation,
            sketch=sketch.id,
            areas=None if areas is None else sketch._name_areas(areas),
            extent=extent,
            taper=taper,
            end_size=end_size,
            about=None if about is None else _about(sketch.data, about),
            widths=_widths(self._model, self._home, widths),
            reverse=reverse,
            keep_lines=keep_lines,
        )
        self._home.steps.append(step)
        return Extrude(self._model, step, self._home)

    def fillet(
        self,
        edges: "Edged | Iterable[Edged]",
        radius: Size,
        *,
        name: str | None = None,
        description: str | None = None,
    ) -> "Fillet":
        """Round edges, inside corners as well as outside ones.

        Pass edges, or their names, such as `plate.edge("plate/p1")` or
        "plate/l1 & plate/top". Those that an edge runs on into smoothly are rounded
        too. For more sizes in the same step, call `add_edges` on what this gives back.
        That makes corners where different sizes meet come out right.
        """
        self._check_here()
        group = _fillet_group(self._model, self._home, edges, radius)
        step = _make(
            ft.Fillet,
            **self._step_words("fillet", name, description),
            groups=[group],
        )
        self._home.steps.append(step)
        return Fillet(self._model, step, self._home)

    def chamfer(
        self,
        edges: "Edged | Iterable[Edged]",
        distance: Size,
        *,
        name: str | None = None,
        description: str | None = None,
    ) -> "Chamfer":
        """Bevel edges, by the same distance on both sides. The rest is as in
        `fillet`."""
        self._check_here()
        group = _chamfer_group(self._model, self._home, edges, distance)
        step = _make(
            ft.Chamfer,
            **self._step_words("chamfer", name, description),
            groups=[group],
        )
        self._home.steps.append(step)
        return Chamfer(self._model, step, self._home)

    def combine(
        self,
        others: "Part | Iterable[Part]",
        operation: "Combining" = "join",
        *,
        keep: bool = False,
        keep_lines: bool = False,
        name: str | None = None,
        description: str | None = None,
    ) -> "Combine":
        """Use other parts on this one: "join" makes them one, "cut" takes the others
        out of it, and "intersect" keeps only what is in all of them.

        They are used where they are now, also if joints put them there. Moving parts or
        joints later doesn't change that. The others are used up, unless you `keep` them
        as parts of their own too. A part that is used up has no solid any more, and its
        joints, rigid groups and material rest. `remove` this step to have it all
        back. `Part.used_by` says whether a part is.

        Faces of a part that is used up keep their names, such as `peg/top`. While it is
        kept there are two of each, so `Combine.called` gives those on this part.
        `keep_lines` keeps the lines where a join meets the part, between flush faces.
        """
        self._check_here()
        self._check_own()
        if operation not in format.CALLED_COMBINING:
            message = 'operation has to be "join", "cut" or "intersect"'
            raise ValueError(f'{message}, not "{operation}".')
        if _yes(keep_lines) and operation != "join":
            raise ValueError("Only a join has lines to keep.")
        model, home = self._model, self._home
        used = _others(self, others)
        model._keep_places(home)  # Joints of what is used up don't hold any more.
        name = name or _next_name(home, "Combine")
        step = _make(
            ft.Combine,
            id=format.new_id(model.file, "step", name),
            name=name,
            kind="combine",
            description=description,
            part=self.id,
            operation=operation,
            others=[_other_part(self, it) for it in used],
            keep=_yes(keep),
            keep_lines=keep_lines,
        )
        home.steps.append(step)
        return Combine(model, step, home)

    def shell(
        self,
        thickness: Size,
        open: "Faced | Iterable[Faced]" = (),
        *,
        outward: bool = False,
        name: str | None = None,
        description: str | None = None,
    ) -> "Shell":
        """Hollow out the part and leave walls along its faces, as for a box.

        `open` are the faces to take away, as they are or by name, such as `slab.top`.
        Without any, the part is hollow and closed. With `outward`, the walls go around
        the part instead, and the part as it was is the hollow. For walls with another
        thickness, call `set_walls` on what this gives back.
        """
        self._check_here()
        _above_zero(self._model, "The thickness", thickness)
        opened = _faces(self._home, open)
        step = _make(
            ft.Shell,
            **self._step_words("shell", name, description),
            thickness=thickness,
            open=opened or None,
            outward=_yes(outward),
        )
        self._home.steps.append(step)
        return Shell(self._model, step, self._home)

    def thread(
        self,
        face: "Faced",
        size: "ThreadSize | None" = None,
        *,
        pitch: Size | None = None,
        length: Size | None = None,
        start: "Faced | None" = None,
        left_handed: bool = False,
        name: str | None = None,
        description: str | None = None,
    ) -> "Thread":
        """Mark a round face as threaded, on a rod or in a hole. The shape stays a plain
        cylinder, also in STEP and STL files. A thread pattern shows on it in Realistic,
        in snapshots, in pictures with `realistic=True` and in `.glb` files.

        `size` is a common metric one, such as "M6", with its usual pitch. It has to fit
        the face: `ecad.thread_sizes` says which ones do. For any other, give a `pitch`
        instead.

        All of the face is threaded. With `length`, only that much is, from the face
        `start` on, such as `shaft.top`. That has to touch an end of the round one.

        A copy in an array, a mirror or an inserted part has the thread too. For a real
        thread, sweep a sketch along a `Helix`.
        """
        self._check_here()
        step = _make(
            ft.Thread,
            **self._step_words("thread", name, description),
            face=_one_face(self._home, face),
            **_thread_size(self._model, size, pitch),
            reach=_thread_reach(self._model, self._home, length, start),
            left_handed=_yes(left_handed),
        )
        self._home.steps.append(step)
        return Thread(self._model, step, self._home)

    def mirror(
        self,
        across: "Flat",
        what: "AnyStep | str | Iterable[AnyStep | str] | None" = None,
        *,
        name: str | None = None,
        description: str | None = None,
    ) -> "Mirror":
        """Make the other half of this part, and join the two without a line between
        them. Or, with `what`, put one or several steps on the other side as well: those
        that add to the part or cut it, arrays, and other mirrors of steps.

        `across` is a flat face, such as `plate.right`, a plane, a UCS, or "XY", "XZ" or
        "YZ". The half that is there has to reach it. A part can also go past it. Then
        whatever is on either side is on both.

        A fillet or chamfer on the original goes on the other side too, whether you add
        it before this or after it. One on the other side is only there. A step after
        this, such as a hole, is only where you put it. `Mirror.called` gives the names
        of faces and edges on the other side.

        For a mirror image that is a part of its own, use `mirrored_copy`.
        """
        self._check_here()
        self._check_own()
        step = _make(
            ft.Mirror,
            **self._step_words("mirror", name, description),
            across=_name(self._home, across),
            repeats=None if what is None else _steps_to_mirror(self._model, what),
        )
        _check_repeated(self._home, step)
        self._home.steps.append(step)
        return Mirror(self._model, step, self._home)

    def mirrored_copy(
        self,
        across: "Flat",
        *,
        name: str | None = None,
        description: str | None = None,
    ) -> "Part":
        """Make a part that is the mirror image of this one, such as a left bracket of a
        right one. It always has the shape of this part, flipped, as in
        `Model.insert_part`, and lies on the other side of `across`, as things are now.
        After that it has a place of its own.

        `across` is as for `mirror`, and can be anywhere. What goes round comes out the
        other way, so a right-handed thread is a left-handed one on the copy.
        """
        self._check_here()
        model, home = self._model, self._home
        model._check_original(self)
        on = _name(home, across)
        made = model.insert_part(
            self, document=home.id, name=name, description=description
        )
        step = made._insert
        assert step is not None
        try:
            _mirror_image(model, home, step, self.id, on)
        except ValueError:
            made.remove()
            raise
        return made

    @override
    def _array_home(self, what: object) -> "tuple[Model, ft.EcadDocument]":
        self._check_here()
        return self._model, self._home

    @override
    def _add_array(
        self,
        what: "AnyStep | str | Iterable[AnyStep | str]",
        shape: "ArrayShape",
        skip: "Iterable[int | str]",
        name: str | None,
        description: str | None,
    ) -> "Array":
        step = _make(
            ft.Array,
            **self._step_words("array", name, description),
            repeats=_steps_to_repeat(self._model, what),
            shape=shape,
            skip=_skips(skip),
        )
        _check_repeated(self._home, step)
        self._home.steps.append(step)
        return Array(self._model, step, self._home)

    def _step_words(
        self, kind: str, name: str | None, description: str | None
    ) -> dict[str, object]:
        name = name or _next_name(self._home, kind.capitalize())
        id = format.new_id(self._model.file, "step", name)
        return {
            "id": id,
            "name": name,
            "kind": kind,
            "description": description,
            "part": self.id,
        }

    def _has_steps(self) -> bool:
        return any(
            isinstance(step, (*format.MAKES_SOLID, ft.Import, ft.Insert, ft.Mesh))
            and step.part == self.id
            for step in self._home.steps
        )

    # Measuring it. Each of these raises BuildError if a step it depends on has a
    # problem, because the size of a part that is missing a step looks right and isn't.

    @property
    def solid(self) -> "Solid | Compound":
        """The build123d solid, for anything this API doesn't cover. Like all that is
        measured, it is where the part is now."""
        from everydaycad.measure import in_place

        return in_place(self._drawn_solid, self._placing)

    @property
    def is_mesh(self) -> bool:
        """Whether it came from an STL or OBJ file, or is a copy of such a part. Then it
        only has triangles, and what needs an exact shape raises `ValueError` with the
        reason."""
        return self.id in format.mesh_parts(self._model.file)

    @property
    def mesh(self) -> "TriangleMesh":
        """The triangles of a part that is a mesh, where it is now. `points` has x, y
        and z in mm for each point, `triangles` the numbers of three points for each,
        and `is_closed` says whether it has no gaps. `nearest((x, y, z))` is the point
        of it that is nearest to a place, to measure from."""
        return self._drawn_mesh.moved(self._placing)

    @property
    def _drawn_mesh(self) -> "TriangleMesh":
        built = self._model.rebuild()
        if blocking := self._model._blocking(self._home, self._depends_on()):
            raise BuildError(blocking)
        if self.id not in built.meshes:  # A copy of one that couldn't be read.
            raise BuildError(self._model.problems)
        return built.meshes[self.id].mesh

    @property
    def _drawn_solid(self) -> "Solid | Compound":
        built = self._model.rebuild()
        blocking = self._model._blocking(self._home, self._depends_on())
        if blocking:
            raise BuildError(blocking)
        if self.id not in built.parts and (by := self.used_by):
            message = f'It is used up by "{by.id}", so it is a piece of part '
            message += f'"{by.data.part}" now. Measure that one.'
            nothing = [Problem(f"parts/{self.id}", message)]
            raise BuildError(format.in_words(self._model.file, nothing))
        if self.id not in built.parts:
            message = (
                "Nothing makes it yet. Add an extrude, a revolve, a sweep or a loft."
            )
            nothing = [Problem(f"parts/{self.id}", message)]
            nothing = format.in_words(self._model.file, nothing)
            raise BuildError(built.problems if self._has_steps() else nothing)
        return built.parts[self.id].shape

    def _depends_on(self) -> set[str]:
        """The steps that shape this part, or a face that one of those is drawn on."""
        return self._steps_behind(self._home, set(), {self.id})

    @staticmethod
    def _steps_behind(
        home: ft.EcadDocument, steps: set[str], parts: Iterable[str] = ()
    ) -> set[str]:
        """These steps and those that shape these parts, with all that they need."""
        by_id = {step.id: step for step in home.steps}
        parts = set(parts)
        found = set(steps)
        for step in reversed(home.steps):  # a step only uses earlier ones
            if step.id in found or (format.builds(step) and step.part in parts):
                used = format.uses(step)
                parts.update(format.combined(step))
                found |= {step.id, *used}
                parts |= {
                    by_id[id].part or ""
                    for id in used
                    if id in by_id and format.builds(by_id[id])
                }
        return found

    @property
    def volume(self) -> float:
        """In cubic mm. A mesh with gaps has none, and raises `ValueError`."""
        from everydaycad.measure import volume

        if self.is_mesh:
            if not (mesh := self._drawn_mesh).is_closed:
                raise ValueError(f'"{self.name}" is a mesh with gaps, so it has none.')
            return _tidy(mesh.volume)
        return _tidy(volume(self._drawn_solid))

    @property
    def size(self) -> tuple[float, float, float]:
        """The part's box in x, y and z, as it was drawn. Turning the part doesn't
        change it."""
        from everydaycad.measure import triple

        if self.is_mesh:
            x, y, z = self._drawn_mesh.size
            return _tidy(x), _tidy(y), _tidy(z)
        return triple(self._drawn_solid.bounding_box().size)

    @property
    def faces(self) -> list["Face"]:
        return list(self._measured().faces)

    @property
    def edges(self) -> list["Edge"]:
        """Where two faces meet."""
        return list(self._measured().edges)

    @property
    def corners(self) -> list["Corner"]:
        """Where edges end."""
        measured = self._measured()
        found = zip(measured.corners, measured.shapes.corners, strict=True)
        return [corner for corner, it in found if not it.on_seam]

    def face(self, name: str) -> "Face":
        """The one face with this name, such as `plate/top`. Raises an error that says
        what there is, if the name doesn't fit exactly one."""
        return self._measured().face(name)

    def edge(self, name: str) -> "Edge":
        """The one edge with this name, such as `plate/l1 & plate/top`."""
        return self._measured().edge(name)

    def corner(self, name: str) -> "Corner":
        """The one corner with this name, such as `plate/l1 & plate/l2 & plate/top`."""
        return self._measured().corner(name)

    def _measured(self) -> "Measured":
        """Everything on it, where it is now."""
        from everydaycad.measure import all_in_place, face_threads

        drawn, placing = self._drawn(), self._placing
        known = self._model._in_place
        if self.id not in known or known[self.id][0] != placing:
            placed = all_in_place(drawn, placing)
            marks = self._model.rebuild().threads.get(self.id, ())
            faces = [
                replace(face, part=self, threads=face_threads(at_first.exact, marks))
                for at_first, face in zip(drawn.faces, placed.faces, strict=True)
            ]
            known[self.id] = (placing, replace(placed, faces=faces))
        return known[self.id][1]

    def _drawn(self) -> "Measured":
        """The same, where it was drawn."""
        _ = self._drawn_solid  # raises if it can't be built
        measured = self._model._measure(self.id)
        assert measured
        return measured


class _Between[T: ft.Joint]:
    """What joints and relationships have in common."""

    def __init__(self, model: Model, data: T, home: ft.EcadDocument) -> None:
        self._model = model
        self._home = home
        self.data = data
        """What the file has of it. Changing a field changes the model."""

    @override
    def __repr__(self) -> str:
        return _shown(self)

    @property
    def id(self) -> str:
        return self.data.id

    @property
    def name(self) -> str:
        return self.data.name

    def rename(self, name: str) -> None:
        """Change the name. The id stays."""
        self._check_here()
        _make(ft.Part, id=self.id, name=name)
        self.data.name = name

    @property
    def description(self) -> str | None:
        return self.data.description

    @description.setter
    def description(self, description: str | None) -> None:
        self._check_here()
        made = _make(ft.Part, id=self.id, name=self.name, description=description)
        self.data.description = made.description or None

    @property
    def parts(self) -> tuple[Part, Part]:
        """The first and the second part. In a hinge, angles say how far the second one
        turned from the first."""
        fixed, moving = self.data.parts
        return self._model.parts[fixed], self._model.parts[moving]

    @property
    def kind(self) -> str:
        """Such as "revolute", "pin-slot", "custom" or "align"."""
        return self.data.kind

    @property
    def left(self) -> tuple[int, int] | None:
        """In how many ways its two parts can still slide and turn against each other,
        with everything else that holds them. (0, 0) if they can't move, and None if it
        has a problem."""
        return self._model._assembly(self._home).left_between(self.id)

    @property
    def problem(self) -> str | None:
        """What is wrong with it, in words, or why it is off. None if it is fine. Raises
        `BuildError` if something is wrong with the file as a whole."""
        found = self._found()
        return found if isinstance(found, str) else None

    def _found(self) -> "tuple[Assembly, Rebuild] | str":
        """What says where it is, or why that isn't known."""
        self._check_here()
        here = f"documents/{self._home.id}/joints/{self.id}"

        def own(problems: Iterable[Problem]) -> str | None:
            found = (it for it in problems if f"{it.where}/".startswith(f"{here}/"))
            return next((it.message for it in found), None)

        # Not `Model.problems`, which checks the whole file again for each joint.
        built = self._model.rebuild()
        if message := own(built.problems):
            return message
        # Those of the file as a whole, such as an id that is there twice.
        if whole := [it for it in built.problems if "/" not in it.where]:
            raise BuildError(whole)
        assembly = self._model._assembly(self._home)
        if message := own(assembly.problems) or assembly.why_off(self.id):
            return message
        if behind := self._wrong_behind(assembly, built):
            return f"{behind} Fix that first, as this joint could be elsewhere then."
        return assembly, built

    def _wrong_behind(self, assembly: "Assembly", built: "Rebuild") -> Problem | None:
        """What is wrong with the parts that say where it is, if anything. A face can
        have its name and be elsewhere, as one of the steps that shape it is broken."""
        parts, joints = assembly.around(self.id)
        for part in self._home.parts:
            where = f"documents/{self._home.id}/parts/{part.id}/place"
            if part.id in parts and (wrong := format.place_problem(part, where)):
                return format.in_words(self._model.file, [wrong])[0]
        if not any("/steps/" in it.where for it in built.problems):
            return None  # This is quick, and what follows isn't.
        steps = {id for joint in joints for id in format.uses(joint)}
        steps = Part._steps_behind(self._home, steps, parts)
        return next(iter(self._model._blocking(self._home, steps)), None)

    def remove(self) -> None:
        """Take it out. The parts stay where they are."""
        self._check_here()
        self._model._keep_places(self._home)
        joints = self._home.joints
        joints[:] = [joint for joint in joints if joint is not self.data]

    def _check_here(self) -> None:
        here = self._home in self._model.file.documents
        if not here or not any(joint is self.data for joint in self._home.joints):
            what = type(self).__name__
            raise ValueError(f'{what} "{self.id}" isn\'t in this model any more.')


class Relationship(_Between[ft.Relationship]):
    """One thing about how two parts are to each other: `kind` is "align", "angle",
    "center" or "tangent"."""

    @property
    def offset(self) -> Size:
        """How far apart the two are, or the gap of a tangent. The parts go along when
        it changes."""
        return self.data.offset

    @offset.setter
    def offset(self, offset: Size) -> None:
        self._change("offset", offset)

    @property
    def angle(self) -> Size | None:
        """The angle that it keeps, in degrees. None for the other kinds."""
        return self.data.angle

    @angle.setter
    def angle(self, angle: Size) -> None:
        self._change("angle", angle)

    @property
    def reverse(self) -> bool:
        """Whether the two face opposite ways. See `Model.add_align`."""
        return self.data.reverse

    @reverse.setter
    def reverse(self, reverse: bool) -> None:
        self._change("reverse", reverse)

    @property
    def where(self) -> "RelationshipWhere | None":
        """What it holds, and where that is on both parts now, in numbers for other
        programs. None if it has a `problem`. Raises as that does. Reading it changes
        nothing."""
        from everydaycad.whereabouts import where_relationship

        found = self._found()
        if isinstance(found, str):
            return None
        assembly, built = found
        return where_relationship(
            self.data, assembly, built.joints, built.ties[self.id]
        )

    def _change(self, field: str, value: object) -> None:
        """Change one field, or raise and change nothing."""
        self._check_here()
        self._model._keep_places(self._home)
        old = getattr(self.data, field)
        fields = {**self.data.model_dump(), field: value}
        setattr(self.data, field, getattr(_make(ft.Relationship, **fields), field))
        where = f"documents/{self._home.id}/joints/{self.id}"
        try:
            wrong = format.check(self._model.file) or self._model.rebuild().problems
            for problem in wrong:
                if f"{problem.where}/".startswith(f"{where}/"):
                    raise ValueError(f"{problem.message} Nothing was changed.")
        except BaseException:
            setattr(self.data, field, old)
            raise


class Joint(_Between[ft.Revolute | ft.OtherJoint | ft.CustomJoint]):
    """Something that two parts move by."""

    @property
    def slides(self) -> str:
        """The directions of its first place that it can slide along, such as "xy", or
        nothing if it can't."""
        return "".join(freeing.free_in(self.data)[0])

    @property
    def turns(self) -> "Turns":
        """The direction of its places that it can turn around, such as "z". That is
        "free" if it can turn every way, and None if it can't turn."""
        return freeing.free_in(self.data)[1]

    @property
    def limits(self) -> tuple[Size, Size] | None:
        """The lowest and the highest angle in degrees, or None if it turns freely. If
        the joint is outside new limits, it goes to the nearest one."""
        limits = format.limits_of(self.data).get("limits")
        if limits is None or limits.min is None or limits.max is None:
            return None
        return limits.min, limits.max

    @limits.setter
    def limits(self, limits: tuple[Size, Size] | None) -> None:
        self._check_here()
        if isinstance(self.data, ft.CustomJoint) or self.kind not in format.TURNS:
            raise ValueError(f"A {self.kind} joint doesn't turn around one line.")
        self.data.limits = self._new_limits(limits, "angle")

    @property
    def slide_limits(self) -> "Span | None":
        """The same for how far it slides, in mm. None in place of one of the two if it
        only stops the other way."""
        limits = format.limits_of(self.data).get("slide_limits")
        return (limits.min, limits.max) if limits else None

    @slide_limits.setter
    def slide_limits(self, limits: "Span | None") -> None:
        self._check_here()
        if not isinstance(self.data, ft.OtherJoint) or self.kind not in format.SLIDES:
            raise ValueError(f"A {self.kind} joint doesn't slide one way.")
        self.data.slide_limits = self._new_limits(limits, "distance")

    def _new_limits(self, limits: "Span | None", what: "Value") -> ft.Limits | None:
        made = self._model._limits(limits, what)
        if made and made.min is not None and made.max is not None:
            formulas = Formulas(self._model.file.variables)
            work_out = formulas.angle if what == "angle" else formulas.length
            if work_out(made.min) > work_out(made.max):
                raise ValueError("The first is more than the second. Swap them.")
        return made

    @property
    def angle(self) -> float | None:
        """How far the second part is turned from the first, from -180 to 180 degrees,
        or within its limits. None for a joint without one angle, or with a problem."""
        return self._value("angle")

    @property
    def distance(self) -> float | None:
        """How far the second part has slid from the first, in mm. None for a joint that
        doesn't slide one way, or has a problem."""
        return self._value("distance")

    @property
    def where(self) -> "JointWhere | None":
        """Where it is and which way it points, with the parts where they are now, in
        numbers for other programs. None if it has a `problem`. Raises as that
        does. Reading it changes nothing."""
        from everydaycad.whereabouts import where_joint

        found = self._found()
        if isinstance(found, str):
            return None
        assembly, built = found
        return where_joint(self.data, assembly, built.joints)

    def _values(self) -> "list[Value]":
        from everydaycad.joints import values_of

        return values_of(self.data.kind)

    def _value(self, what: "Value") -> float | None:
        if what not in self._values():
            return None
        value = self._model._assembly(self._home).value(self.id, what)
        return None if value is None else _tidy(value)

    def drive(self, *, angle: Size | None = None, distance: Size | None = None) -> None:
        """Turn or slide the joint to this angle in degrees, or distance in mm. All that
        hangs together comes along, and stays there.

        If its limits or other joints don't let it get there, this raises and nothing
        moves.
        """
        self._check_here()
        formulas = Formulas(self._model.file.variables)
        wanted: dict[Value, float] = {}
        if angle is not None:
            wanted["angle"] = formulas.angle(angle)
        if distance is not None:
            wanted["distance"] = formulas.length(distance)
        if not wanted:
            raise ValueError("Say where to: with angle, distance, or both.")
        for what in wanted:
            if what not in self._values():
                raise ValueError(f"A {self.kind} joint has no {what} to set.")
        placings = self._model._assembly(self._home).drive(self.id, wanted)
        self._model._write_places(self._home, placings)


class RigidGroup:
    """Holds parts together as one."""

    def __init__(
        self, model: Model, data: ft.RigidGroup, home: ft.EcadDocument
    ) -> None:
        self._model = model
        self._home = home
        self.data = data
        """The group as it is in the file. Changing a field changes the model."""

    @override
    def __repr__(self) -> str:
        return _shown(self)

    @property
    def id(self) -> str:
        return self.data.id

    @property
    def name(self) -> str:
        return self.data.name

    def rename(self, name: str) -> None:
        """Change the name. The id stays."""
        self._check_here()
        _make(ft.Part, id=self.id, name=name)
        self.data.name = name

    @property
    def description(self) -> str | None:
        return self.data.description

    @description.setter
    def description(self, description: str | None) -> None:
        self._check_here()
        made = _make(ft.Part, id=self.id, name=self.name, description=description)
        self.data.description = made.description or None

    @property
    def parts(self) -> list[Part]:
        """The parts that it holds together. Set it to other parts to change that, such
        as `group.parts = [*group.parts, lid]`. All of them stay where they are."""
        return [self._model.parts[id] for id in self.data.parts]

    @parts.setter
    def parts(self, parts: Sequence[Part]) -> None:
        self._check_here()
        ids = self._model._grouped(parts, self._home)
        self._model._keep_places(self._home)
        self.data.parts = ids

    def remove(self) -> None:
        """Take it out. The parts stay where they are, and joints between them can move
        again."""
        self._check_here()
        self._model._keep_places(self._home)
        groups = self._home.rigid_groups or []
        self._home.rigid_groups = [it for it in groups if it is not self.data] or None

    def _check_here(self) -> None:
        here = self._home in self._model.file.documents
        groups = self._home.rigid_groups or []
        if not here or not any(it is self.data for it in groups):
            message = f'Rigid group "{self.id}" isn\'t in this model any more.'
            raise ValueError(message)


class Camera:
    """A view that was saved with a name."""

    def __init__(self, model: Model, data: ft.Camera, home: ft.EcadDocument) -> None:
        self._model = model
        self._home = home
        self.data = data
        """The camera as it is in the file."""

    @override
    def __repr__(self) -> str:
        return _shown(self)

    @property
    def id(self) -> str:
        return self.data.id

    @property
    def name(self) -> str:
        return self.data.name

    def rename(self, name: str) -> None:
        """Change the name. The id stays."""
        self._check_here()
        _make(ft.Part, id=self.id, name=name)
        self.data.name = name

    @property
    def at(self) -> "Place3":
        """Where it is."""
        return self.data.at

    @property
    def look_at(self) -> "Place3":
        """The place in the middle of its picture."""
        return self.data.look_at

    @property
    def turn(self) -> float:
        """How far it is turned around the way it looks, in degrees."""
        return self.data.turn

    @property
    def lens(self) -> "Lens":
        """ "perspective" or "orthographic"."""
        return self.data.lens

    @property
    def shape(self) -> tuple[float, float]:
        """How wide its picture is to how high."""
        return self.data.shape

    def change(
        self,
        *,
        at: "Place3 | None" = None,
        look_at: "Place3 | None" = None,
        turn: float | None = None,
        lens: "Lens | None" = None,
        shape: tuple[float, float] | None = None,
    ) -> None:
        """Change what you give it, as in `Model.add_camera`. The rest stays."""
        self._check_here()
        given = {"at": at, "look_at": look_at, "turn": turn, "lens": lens}
        given |= {"shape": shape}
        new = {field: value for field, value in given.items() if value is not None}
        made = _camera(**{**self.data.model_dump(), **new})
        for field in new:
            setattr(self.data, field, getattr(made, field))

    def duplicate(self, name: str | None = None) -> "Camera":
        """Add another one like it, right after it."""
        self._check_here()
        name = f"{self.name} copy" if name is None else name
        id = format.new_id(self._model.file, "camera", name)
        copy = _camera(**{**self.data.model_dump(), "id": id, "name": name})
        cameras = self._home.cameras or []
        place = next(n for n, it in enumerate(cameras, 1) if it is self.data)
        self._home.cameras = [*cameras[:place], copy, *cameras[place:]]
        return Camera(self._model, copy, self._home)

    def remove(self) -> None:
        """Take it out."""
        self._check_here()
        cameras = self._home.cameras or []
        self._home.cameras = [it for it in cameras if it is not self.data] or None

    def _check_here(self, model: Model | None = None) -> None:
        here = self._home in self._model.file.documents
        here &= any(it is self.data for it in self._home.cameras or [])
        if not here or (model and model is not self._model):
            raise ValueError(f'Camera "{self.id}" isn\'t in this model.')

    def _size(self, size: tuple[int, int] | None) -> tuple[int, int]:
        """The size of its picture in pixels. Another shape would show other things."""
        wide, high = self.shape
        most = max(size) if size else 1200
        fits = [round(most * it / max(wide, high)) for it in (wide, high)]
        if size and max(abs(a - b) for a, b in zip(size, fits, strict=True)) > 1:
            message = f'The picture of camera "{self.id}" is {wide:g} to {high:g}, so '
            raise ValueError(f"{message}its size can be ({fits[0]}, {fits[1]}).")
        return size or (fits[0], fits[1])

    def _exact(self) -> "ExactCamera":
        from everydaycad.picture import Camera

        is_flat = self.lens == "orthographic"
        return Camera(self.at, self.look_at, self.turn, is_flat)


def _camera(**fields: object) -> ft.Camera:
    made = _make(ft.Camera, **fields)
    if not all(map(math.isfinite, (*made.at, *made.look_at, made.turn, *made.shape))):
        raise ValueError("A camera's numbers can't be endless, or not a number.")
    if wrong := next(format.camera_problems(made), None):
        raise ValueError(wrong[1])
    return made


type _Holding = Joint | Relationship | RigidGroup


def _joins_as_drawn(home: ft.EcadDocument) -> bool:
    """Whether every joint plainly fits, without looking at any solid: all parts are
    where they were drawn, and each joint is one place that both parts share there, with
    no limits that 0 could be outside of."""
    return not home.joints or not (
        any(part.place for part in home.parts)
        or any(format.limits_of(joint) for joint in home.joints)
        or any(
            isinstance(joint, ft.Relationship) or len(joint.places or ()) == 2
            for joint in home.joints
        )
    )


def _joint_places(
    model: Model,
    parts: tuple[Part, Part],
    on: "Seated | tuple[Seated, Seated]",
    flip: bool | None,
) -> list[ft.JointPlace]:
    """Where a joint sits, as the file has it."""
    from everydaycad.measure import Face

    def found(thing: "Seated", part: Part) -> "Seated":
        """The thing itself, if this is the name of a face or an edge."""
        if not isinstance(thing, str):
            return thing
        match format.kind_of(part._home, format.with_ids(part._home, thing)):
            case "face":
                return part._drawn().face(thing)
            case "edge" if thing.partition("[")[0].count(" & ") < 2:
                return part._drawn().edge(thing)
            case _:
                return thing

    home = parts[0]._home
    if not isinstance(on, tuple):
        if flip:
            raise ValueError("There is only one place here, so nothing to flip.")
        thing: Seated = on
        if isinstance(on, str):  # It can be on either part.
            id = on.partition("/")[0]
            maker = next((step for step in home.steps if step.id == id), None)
            second = format.within(home).get(parts[1].id, set())
            thing = found(on, parts[bool(maker and maker.part in second)])
        return [_joint_place(model, home, thing)]
    if len(on) != 2:
        raise ValueError(f"A joint sits on one place, or on two, and not on {len(on)}.")
    first, second = (found(it, part) for it, part in zip(on, parts, strict=True))
    if flip is None:
        flip = all(
            isinstance(it, Face) and it.kind == "plane" for it in (first, second)
        )
    places = [_joint_place(model, home, it) for it in (first, second)]
    if flip:
        places[1].reverse = not places[1].reverse
    return places


def _side(
    home: ft.EcadDocument, thing: "Related | Pair", may_pair: bool
) -> ft.RelationshipSide:
    """One side of a relationship, as the file has it. An edge or a face counts as all
    of it, and not only its middle."""
    from everydaycad.measure import Corner

    if isinstance(thing, tuple):
        if not may_pair:
            raise ValueError("Only add_center takes two things on one side.")
        return _make(ft.RelationshipSide, between=_pair(home, "One side", thing))
    is_point = isinstance(thing, Corner | Point) or thing == "origin"
    if isinstance(thing, str) and not is_point:
        on = format.with_ids(home, thing)
        id, _, item = on.partition("/")
        step = next((it for it in home.steps if it.id == id), None)
        if isinstance(step, ft.Sketch):
            is_point = any(it.id == item for it in step.points)
        else:
            is_point = item == "point" or on.partition("[")[0].count(" & ") > 1
    if is_point:
        return _make(ft.RelationshipSide, at=_ref(home, thing))
    return _make(ft.RelationshipSide, on=_name(home, thing))


def _joint_place(model: Model, home: ft.EcadDocument, thing: "Seated") -> ft.JointPlace:
    if isinstance(thing, tuple):
        thing = JointPlace(thing)
    if isinstance(thing, JointPlace):
        words = UcsWords(reverse=_yes(thing.reverse), turn=thing.turn)
        if thing.z is not None:
            words["z"] = thing.z
        if thing.x is not None:
            words["x"] = thing.x
        words["offset"] = thing.offset
        at = "origin" if isinstance(thing.at, tuple) else thing.at
        ucs = _ucs(model, home, at, words)
        where: dict[str, object] = {"at": ucs.at}
        if isinstance(thing.at, tuple):
            where = {"between": _pair(home, "Halfway", thing.at)}
        return _make(ft.JointPlace, **ucs.model_dump(exclude={"at"}), **where)
    if isinstance(thing, Axis) or (isinstance(thing, str) and thing.endswith("/axis")):
        raise ValueError(
            "An axis goes on for ever, so say where on it: JointPlace(point, z=axis)."
        )
    at = _ref(home, thing)
    is_in_sketch = any(
        isinstance(step, ft.Sketch) and step.id == at.on.partition("/")[0]
        for step in home.steps
    )
    has_way = (
        at.kind == "middle"
        or (at.kind == "center" and not is_in_sketch)
        or (at.kind == "point" and at.on.endswith(("/plane", "/ucs")))
    )
    return _make(ft.JointPlace, at=at, z=at.on if has_way else None)


def _way(around: Around) -> "Place3":
    way = AXES.get(around) if isinstance(around, str) else tuple(around)
    if way is None:
        raise ValueError(f'Turn around "X", "Y", "Z" or a direction, not "{around}".')
    if len(way) != 3 or not all(map(math.isfinite, way)) or not any(way):
        raise ValueError(f"{way} isn't a direction. Give x, y and z, not all 0.")
    return way


def _has_part_arrays(home: ft.EcadDocument) -> bool:
    return any(repeating.is_of_parts(step) for step in home.steps)


def _only_shapes(file: ft.EcadFile) -> ft.EcadFile:
    def plain(part: ft.Part, place: ft.PartPlace | None) -> ft.Part:
        return ft.Part(
            id=part.id, name=part.name, description=part.description, place=place
        )

    def bare(home: ft.EcadDocument) -> list[ft.Part]:
        # An array of whole parts goes by where they are.
        keeps = _has_part_arrays(home)
        return [plain(it, it.place if keeps else None) for it in home.parts]

    documents = [
        it.model_copy(update={"parts": bare(it), "rigid_groups": None, "cameras": None})
        for it in file.documents
    ]
    for home in documents:
        home.steps = [step.model_copy(update={"group": None}) for step in home.steps]
    return file.model_copy(update={"documents": documents, "materials": None})


type Measurable = "Part | Face | Edge | Corner | Point"
type Place3 = tuple[float, float, float]


def distance(a: Measurable | Place3, b: Measurable | Place3) -> float:
    """The shortest way between two parts, faces, edges, corners or points, in mm. 0 if
    they touch or overlap."""
    from everydaycad import measure

    _check_whole(a, b)
    return measure.distance(_shape(a), _shape(b))


def closest_points(
    a: Measurable | Place3, b: Measurable | Place3
) -> tuple[Place3, Place3]:
    """Where that shortest way starts and ends. If several are as short, one of them."""
    from everydaycad import measure

    _check_whole(a, b)
    return measure.closest_points(_shape(a), _shape(b))


def angle(a: Measurable, b: Measurable) -> float | None:
    """Between two straight edges or flat faces, from 0 to 90 degrees. None for
    anything else."""
    from everydaycad import measure

    return measure.angle(_shape(a), _shape(b))


def _check_whole(*things: Measurable | Place3) -> None:
    for thing in things:
        if isinstance(thing, Part):
            works.check(thing, "measureWhole")


def _shape(thing: Measurable | Place3) -> "Exact":
    from build123d import Vertex

    exact = _exact(thing, _number)
    return Vertex(*exact) if isinstance(exact, tuple) else exact


def _number(value: Size) -> float:
    if isinstance(value, str) or not math.isfinite(value):
        raise ValueError(f'A point is three numbers here, in mm, not "{value}".')
    return float(value)


def _exact(
    thing: "Measurable | tuple[Size, Size, Size]", length: Callable[[Size], float]
) -> "Exact | Place3":
    """The exact shape of something, or the point. `length` reads each of its sizes."""
    from everydaycad.measure import Corner, Edge, Face

    match thing:
        case Part():
            return thing.solid
        case Face() | Edge() | Corner():
            return thing.exact
        case Point():
            part = thing.data.part
            placing = thing._model.parts[part]._placing if part else DRAWN
            x, y, z = placing.point(thing.at)
            return _tidy(x), _tidy(y), _tidy(z)
        case (x, y, z):
            return length(x), length(y), length(z)
        case _:  # a script may pass a name
            message = "Pass a part, face, edge or corner itself, or a point (x, y, z)"
            example = 'model.parts["arm"].face("arm/top")'
            raise TypeError(f"{message}. For a name, use {example}.")


def _tidy(value: float) -> float:
    from everydaycad.measure import tidy

    return tidy(value)


def _blocks(problem: Problem, document: str, steps: set[str]) -> bool:
    match problem.where.split("/"):
        case ["documents", id, "steps", step, *_]:
            return id == document and step in steps
        case ["variables", *_]:
            return False  # a step that uses a bad variable has a problem of its own
        case ["documents", _, "joints" | "rigid_groups" | "cameras", *_]:
            return False
        case _:
            return True


def _above_zero(model: Model, what: str, size: Size) -> float:
    length = Formulas(model.file.variables).length(size)
    if length <= 0:
        raise ValueError(f"{what} has to be more than 0.")
    return length


def _refuse_if_used(what: str, users: list[str]) -> None:
    if users:
        raise ValueError(f"{what} is still used by {', '.join(users)}.")


class Step[T: ft.Step]:
    """One step of a model."""

    def __init__(self, model: Model, data: T, home: ft.EcadDocument) -> None:
        self._model = model
        self._home = home
        self.data = data
        """The step as it is in the file. Changing a field changes the model."""

    @override
    def __repr__(self) -> str:
        return _shown(self)

    @property
    def id(self) -> str:
        return self.data.id

    @property
    def name(self) -> str:
        return self.data.name

    def rename(self, name: str) -> None:
        """Change the name. The id stays, so nothing else changes."""
        self._check_here()
        _make(ft.Part, id=self.id, name=name)
        self.data.name = name

    @property
    def description(self) -> str | None:
        return self.data.description

    @description.setter
    def description(self, description: str | None) -> None:
        self._check_here()
        made = _make(ft.Part, id=self.id, name=self.name, description=description)
        self.data.description = made.description or None

    @property
    def part(self) -> Part | None:
        """The part it is in, if any. A sketch that was made in none belongs to the part
        that uses it, while no other part does."""
        home = belonging.home_of(self._home, self.data)
        return None if home is None else self._model.parts[home]

    @property
    def group(self) -> str | None:
        """The name of the group it is shown in, in the list of the app, or None. Steps
        of one part with the same group are together. It changes no shape."""
        return self.data.group

    @group.setter
    def group(self, group: str | None) -> None:
        self._check_here()
        fields = {**self.data.model_dump(warnings=False), "group": group}
        self.data.group = _make(type(self.data), **fields).group

    @property
    def dependents(self) -> list[str]:
        """The ids of the steps that can't be there without this one, straight away or
        by way of another."""
        self._check_here()
        return removing.plan(self._home, {self.id}).dependents

    def remove(self, dependents: Dependents = "refuse") -> "Removed":
        """Take out a step.

        If something else would break, this is refused, and says what that is. With
        `dependents="remove"` the steps that need it go too. With `dependents="keep"`
        they stay, with a problem each, so that you can point them at something else.
        Gives back what went and what it did to the rest.
        """
        self._check_here()
        what = f'Step "{self.id}"'
        return self._model._remove(what, self._home, dependents, steps={self.id})

    def _is_here(self) -> bool:
        return self._home in self._model.file.documents and any(
            step is self.data for step in self._home.steps
        )

    def _check_here(self) -> None:
        if not self._is_here():
            raise ValueError(f'Step "{self.id}" isn\'t in this model any more.')


def _made_from(
    step: ft.Step, sketch: str
) -> Iterator[tuple[str, format.FromSketch | ft.OutlineSection]]:
    """What has areas of this sketch in a step, with a name for each."""
    if isinstance(step, ft.Loft):
        for section in format.outlines_of(step):
            if section.sketch == sketch:
                yield f"{step.id}/{section.id}", section
    elif isinstance(step, format.FROM_SKETCH) and step.sketch == sketch:
        yield step.id, step


def _follow_split(
    loft: ft.Loft, sketch: str, halves: tuple[str, str], point: str, part: float
) -> None:
    """Keep the matches on a line where they are, now that it is in two. `part` is how
    much of its length the first half has."""
    ours = {it.id for it in format.outlines_of(loft) if it.sketch == sketch}
    for match in loft.matches or []:
        for place in match.places:
            along = place.along
            if place.section not in ours or place.item != halves[0] or along is None:
                continue
            if abs(along - part) < 1e-6:
                place.item, place.along = point, None
            elif along < part:
                place.along = round(along / part, 6)
            else:
                place.item = halves[1]
                place.along = round((along - part) / (1 - part), 6)


type ThreadSize = ft.ThreadSize
type AnyStep = (
    Sketch
    | Plane
    | Axis
    | Point
    | Ucs
    | Extrude
    | Revolve
    | Sweep
    | Loft
    | Fillet
    | Chamfer
    | Shell
    | Thread
    | Combine
    | Import
    | Mesh
    | Insert
    | Array
    | Mirror
)
type ArrayShape = (
    ft.LineArray | ft.CircleArray | ft.CurveArray | ft.TransformArray | ft.PointsArray
)
type Operation = Literal["new", "add", "cut"]
type MeshUnit = Literal["mm", "cm", "m", "in", "ft"]
MESH_UNITS: tuple[MeshUnit, ...] = ("mm", "cm", "m", "in", "ft")
type Combining = Literal["join", "cut", "intersect"]


def _step(model: Model, data: ft.Step, home: ft.EcadDocument) -> AnyStep:
    """A step as what it is, such as an `Extrude`."""
    kinds: dict[str, Callable[[Model, Any, ft.EcadDocument], AnyStep]] = {
        "sketch": Sketch,
        "plane": Plane,
        "axis": Axis,
        "point": Point,
        "ucs": Ucs,
        "extrude": Extrude,
        "revolve": Revolve,
        "sweep": Sweep,
        "loft": Loft,
        "fillet": Fillet,
        "chamfer": Chamfer,
        "shell": Shell,
        "thread": Thread,
        "combine": Combine,
        "import": Import,
        "mesh": Mesh,
        "insert": Insert,
        "array": Array,
        "mirror": Mirror,
    }
    return kinds[data.kind](model, data, home)


KINDS: dict[type[format.Marker], str] = {
    ft.PlaneStep: "plane",
    ft.AxisStep: "axis",
    ft.PointStep: "point",
    ft.UcsStep: "ucs",
}


def _next_name(home: ft.EcadDocument, tool: str) -> str:
    """What the app calls a new step of this tool: "Extrude 1", then "Extrude 2"."""
    taken = {thing.name for thing in (*home.parts, *home.steps)}
    names = (f"{tool} {number}" for number in count(1))
    return next(name for name in names if name not in taken)


def _name(home: ft.EcadDocument, thing: "Flat | Straight | Spotted") -> str:
    """What the file calls something that a step can measure from."""
    match thing:
        case Plane():
            return thing.plane
        case Axis():
            return thing.axis
        case Point():
            return thing.point
        case Ucs():
            return thing.ucs
        case str():
            if thing.rpartition("/")[2] in format.SKETCH_AXES:
                raise ValueError(format.not_an_axis(thing.rpartition("/")[2]))
            return format.with_ids(home, thing)
        case _:
            pass
    from everydaycad.measure import Corner, Edge, Face

    if not isinstance(thing, Corner | Edge | Face):  # a script can pass anything
        message = "Pass a name, or a plane, axis, point, UCS, face, edge or corner"
        raise TypeError(f"{message}, not {type(thing).__name__}.")
    if not thing.lasting:
        message = f'Nothing tells "{thing.name}" apart from the others like it'
        raise ValueError(f"{message}, so it can't be used.")
    return thing.name


def _ref(home: ft.EcadDocument, thing: "Related | tuple[object, ...]") -> ft.PointRef:
    """The one point of something that is meant."""
    if isinstance(thing, tuple):
        message = f"This takes one point that is there already, not {thing}. For sizes,"
        raise ValueError(f"{message} add a point with add_point first, and pass that.")
    on = _name(home, thing)
    kind = "point"
    if isinstance(thing, str):
        id, _, item = on.partition("/")
        source = next((step for step in home.steps if step.id == id), None)
        base = on.partition("[")[0]
        if isinstance(source, ft.Sketch):
            shape = next((it for it in source.shapes if it.id == item), None)
            if shape is not None:
                kind = "middle" if isinstance(shape, ft.Line) else "center"
        elif base.count(" & ") > 1:
            kind = "corner"
        elif format.kind_of(home, on) == "edge":
            message = f'"{on}" is an edge. Pass the edge itself, as in part.edge("…"), '
            raise ValueError(
                f"{message}to use its middle, or its center if it's round."
            )
        elif format.kind_of(home, on) == "face":
            kind = "center"
    elif not isinstance(thing, Plane | Point | Ucs):
        from everydaycad.measure import Corner, Edge

        kind = "center"
        if isinstance(thing, Corner):
            kind = "corner"
        elif isinstance(thing, Edge) and thing.kind != "circle":
            kind = "middle"
    return _make(ft.PointRef, kind=kind, on=on)


def _one_way(
    given: Mapping[str, object], ways: Mapping[str, tuple[str, ...]], also: str = ""
) -> str:
    """Which of these ways to place something was used. Mixing two is refused. The first
    that is there counts, with the words that go with it, and `also` goes with all."""
    known = {word for way, more in ways.items() for word in (way, *more)}
    if unknown := given.keys() - known - {also}:
        raise TypeError(f"There is no {min(unknown)} here.")
    named = [word for word, value in given.items() if value is not None]
    way = next((way for way in ways if way in named), None)
    if way is None:
        raise ValueError(f"Say where it goes, with one of these: {', '.join(ways)}.")
    if extra := [word for word in named if word not in (way, also, *ways[way])]:
        fitting = ", ".join(word for word in (*ways[way], also) if word)
        hint = f"These do: {fitting}." if fitting else f"Leave out {extra[0]}."
        if way == "on" and extra[0] == "angle":
            hint = "To lean it, use toward_x=... or toward_y=..., in degrees."
        raise ValueError(f"{extra[0]} doesn't go together with {way}. {hint}")
    return way


def _refs(home: ft.EcadDocument, things: object, count: int) -> list[ft.PointRef]:
    if not isinstance(things, (tuple, list)) or len(things) != count:
        raise ValueError(f"through takes {count} points here.")
    return [_ref(home, it) for it in things]


def _one(
    home: ft.EcadDocument, thing: "Spotted | tuple[Spotted, ...] | None"
) -> ft.PointRef:
    if thing is None:
        raise ValueError("square_to also needs one point, in through.")
    return _ref(home, thing)


def _pair(
    home: ft.EcadDocument, word: str, things: "tuple[Flat | Straight, ...]"
) -> list[str]:
    if not isinstance(things, (tuple, list)) or len(things) != 2:
        raise ValueError(f"{word} takes two things.")
    return [_name(home, it) for it in things]


def _spot(model: Model, at: tuple[Size, ...]) -> tuple[Size, ...] | None:
    """Checked, and left out if it is where things are anyway."""
    formulas = Formulas(model.file.variables)
    sizes = [formulas.length(size) for size in at]
    is_moved = any(sizes) or any(isinstance(size, str) for size in at)
    return tuple(at) if is_moved else None


def _plane(
    model: Model,
    home: ft.EcadDocument,
    on: "Flat | Straight | None",
    words: PlaneWords,
) -> ft.PlanePlace:
    """Where a plane lies, once everything about it that can be checked was."""
    lean = ("toward_x", "toward_y", "at", "offset", "face")
    if on is None and not {"square_to", "touching", "between", "through"} & set(words):
        on = "XY"
    way = _one_way(
        {"on": on, **words},
        {
            "square_to": ("through",),
            "touching": ("angle",),
            "between": (),
            "through": (),
            "on": lean,
        },
    )
    formulas = Formulas(model.file.variables)
    match way, words:
        case "square_to", {"square_to": line}:
            on, point = _name(home, line), _one(home, words.get("through"))
            return _make(ft.SquarePlace, kind="square", on=on, through=point)
        case "touching", {"touching": round_face}:
            on, angle = _name(home, round_face), words.get("angle", 0)
            formulas.angle(angle)
            return _make(ft.TouchingPlace, kind="touching", on=on, angle=angle)
        case "between", {"between": two}:
            names = _pair(home, way, two)
            return _make(ft.MiddlePlace, kind="middle", between=names)
        case "through", {"through": three}:
            points = _refs(home, three, 3)
            return _make(ft.ThroughPlace, kind="through", through=points)
        case _:
            pass
    assert on is not None
    on, face = _name(home, on), words.get("face")
    if format.kind_of(home, on) == "edge" and face is None:
        raise ValueError(f'"{on}" is an edge. Say which of its two faces, in face.')
    toward_x, toward_y = words.get("toward_x", 0), words.get("toward_y", 0)
    if wrong := format.lean_problem(formulas.angle(toward_x), formulas.angle(toward_y)):
        raise ValueError(wrong)
    offset = words.get("offset", 0)
    formulas.length(offset)
    return _make(
        ft.LeanPlace,
        kind="lean",
        on=on,
        face=None if face is None else _name(home, face),
        at=_spot(model, words.get("at", (0, 0))),
        offset=offset,
        toward_x=toward_x,
        toward_y=toward_y,
    )


def _axis(
    home: ft.EcadDocument, along: "Straight | None", words: AxisWords
) -> ft.AxisPlace:
    ways = {"square_to": ("through",), "through": (), "where": (), "along": ()}
    way = _one_way({"along": along, **words}, ways, also="reverse")
    reverse = words.get("reverse", False)
    match way, words:
        case "square_to", {"square_to": flat}:
            on, point = _name(home, flat), _one(home, words.get("through"))
            return _make(
                ft.SquareAxis, kind="square", on=on, through=point, reverse=reverse
            )
        case "through", {"through": two}:
            points = _refs(home, two, 2)
            return _make(
                ft.ThroughAxis, kind="through", through=points, reverse=reverse
            )
        case "where", {"where": two}:
            names = _pair(home, way, two)
            return _make(ft.MeetingAxis, kind="meeting", between=names, reverse=reverse)
        case _:
            assert along is not None
            on = _name(home, along)
            return _make(ft.AlongAxis, kind="along", on=on, reverse=reverse)


def _point(
    model: Model,
    home: ft.EcadDocument,
    at: "Spotted | tuple[Size, Size] | tuple[Size, Size, Size] | None",
    words: PointWords,
) -> ft.PointPlace:
    ways = {"on": ("at", "offset"), "where": (), "at": ()}
    offset = words.get("offset", 0)
    if isinstance(at, tuple) and len(at) == 3 and not words:
        on, at, offset = "XY", (at[0], at[1]), at[2]
    else:
        way = _one_way({"at": at, **words}, ways)
        if way == "where" and (two := words.get("where")):
            on, through = _pair(home, way, two)
            return _make(ft.MeetingPoint, kind="meeting", on=on, through=through)
        on = words.get("on")
    if on is None:
        if at is None or isinstance(at, tuple):
            message = "Say what x and y are measured on, in on, or give x, y and z."
            raise ValueError(message)
        return _ref(home, at)
    if at is not None and not (isinstance(at, tuple) and len(at) == 2):
        raise ValueError("With on, at is how far along its x and y: at=(10, 5).")
    Formulas(model.file.variables).length(offset)
    spot = _spot(model, at or (0, 0))
    on = _name(home, on)
    return _make(ft.MeasuredPoint, kind="measured", on=on, at=spot, offset=offset)


def _ucs(
    model: Model, home: ft.EcadDocument, at: Spotted, words: UcsWords
) -> ft.UcsPlace:
    turn, z, x = words.get("turn", 0), words.get("z"), words.get("x")
    Formulas(model.file.variables).angle(turn)
    return _make(
        ft.UcsPlace,
        at=_ref(home, at),
        z=None if z is None else _name(home, z),
        x=None if x is None else _name(home, x),
        reverse=words.get("reverse", False),
        turn=turn,
        offset=_spot(model, words.get("offset", (0, 0, 0))),
    )


class _Marker[T: format.Marker](Step[T]):
    """What planes, axes, points and coordinate systems share."""

    def _found[R](self, there: Callable[["Rebuild"], Mapping[str, R]]) -> R:
        built = self._model.rebuild()
        made = there(built)
        if self.id not in made:
            needed = Part._steps_behind(self._home, {self.id})
            raise BuildError(self._model._blocking(self._home, needed))
        return made[self.id]


class Plane(_Marker[ft.PlaneStep]):
    """A plane to sketch on, or to measure from."""

    @property
    def plane(self) -> str:
        """Its name in the file, such as `pin-plane/plane`."""
        return f"{self.id}/plane"

    @property
    def origin(self) -> "Spot":
        """Where its 0, 0 is."""
        return _triple(self.exact.origin)

    @property
    def normal(self) -> "Spot":
        """The way it faces, and so the way a pin that stands on it points."""
        return _triple(self.exact.z_dir)

    @property
    def exact(self) -> "ExactPlane":
        """The build123d plane, for anything this API doesn't cover. Like measuring, it
        raises BuildError if something the plane needs has a problem."""
        return self._found(lambda built: built.planes)

    def place(
        self, on: "Flat | Straight | None" = None, **place: Unpack[PlaneWords]
    ) -> None:
        """Place it afresh, in any of the ways of `Part.add_plane`. Nothing stays of how
        it was placed before."""
        self._check_here()
        self.data.place = _plane(self._model, self._home, on, place)

    def lean(self, toward_x: Size | None = None, toward_y: Size | None = None) -> None:
        """Change how far it leans. What is left out stays the same."""
        self._put(toward_x=toward_x, toward_y=toward_y)

    def put_on(
        self,
        on: "Flat | Straight",
        *,
        face: "str | Face | None" = None,
        at: tuple[Size, Size] | None = None,
    ) -> None:
        """Measure it from something else, keeping its leans and `offset`. `at` stays
        the same if it is left out."""
        self._put(on, face, at)

    def _put(
        self,
        on: "Flat | Straight | None" = None,
        face: "str | Face | None" = None,
        at: tuple[Size, Size] | None = None,
        toward_x: Size | None = None,
        toward_y: Size | None = None,
    ) -> None:
        place = self.data.place
        if not isinstance(place, ft.LeanPlace):
            message = f'Plane "{self.id}" isn\'t measured from one flat thing, so it'
            raise ValueError(f"{message} can't lean. Use place to place it afresh.")
        self._check_here()
        words: PlaneWords = {
            "offset": place.offset,
            "toward_x": place.toward_x if toward_x is None else toward_x,
            "toward_y": place.toward_y if toward_y is None else toward_y,
        }
        if face := place.face if on is None else face:
            words["face"] = face
        if at := place.at if at is None else at:
            words["at"] = at
        on = place.on if on is None else on
        self.data.place = _plane(self._model, self._home, on, words)


class Axis(_Marker[ft.AxisStep]):
    """A line that goes on forever and points one way."""

    @property
    def axis(self) -> str:
        """Its name in the file, such as `hinge/axis`."""
        return f"{self.id}/axis"

    @property
    def at(self) -> "Spot":
        """One place on it, near what it goes by."""
        return _triple(self.exact.position)

    @property
    def direction(self) -> "Spot":
        """The way it points, 1 long."""
        return _triple(self.exact.direction)

    @property
    def exact(self) -> "ExactAxis":
        """The build123d axis. Raises BuildError if something it needs has a problem."""
        return self._found(lambda built: built.axes)

    def place(self, along: Straight | None = None, **place: Unpack[AxisWords]) -> None:
        """Place it afresh, in any of the ways of `Part.add_axis`."""
        self._check_here()
        self.data.place = _axis(self._home, along, place)


class Point(_Marker[ft.PointStep]):
    """A point in space. Points inside a sketch are only ids there."""

    @property
    def point(self) -> str:
        """Its name in the file, such as `tip/point`."""
        return f"{self.id}/point"

    @property
    def at(self) -> "Spot":
        """Where it is."""
        return _triple(self.exact)

    @property
    def exact(self) -> "Vector":
        """The same, for build123d. Raises BuildError if something it needs has a
        problem."""
        return self._found(lambda built: built.points)

    def place(
        self,
        at: "Spotted | tuple[Size, Size] | tuple[Size, Size, Size] | None" = None,
        **place: Unpack[PointWords],
    ) -> None:
        """Place it afresh, in any of the ways of `Part.add_point`."""
        self._check_here()
        self.data.place = _point(self._model, self._home, at, place)


class Ucs(_Marker[ft.UcsStep]):
    """A coordinate system: a point with its own x, y and z. A sketch on it goes by its
    x and y, and faces along its z."""

    @property
    def ucs(self) -> str:
        """Its name in the file, such as `wrist/ucs`."""
        return f"{self.id}/ucs"

    @property
    def origin(self) -> "Spot":
        """Where its 0, 0, 0 is."""
        return _triple(self.exact.origin)

    @property
    def x(self) -> "Spot":
        """The way its x goes, 1 long."""
        return _triple(self.exact.x_dir)

    @property
    def y(self) -> "Spot":
        return _triple(self.exact.y_dir)

    @property
    def z(self) -> "Spot":
        return _triple(self.exact.z_dir)

    @property
    def exact(self) -> "ExactPlane":
        """The build123d plane of its x and y. Raises BuildError if something it needs
        has a problem."""
        return self._found(lambda built: built.ucs)

    def place(self, at: Spotted = "origin", **place: Unpack[UcsWords]) -> None:
        """Place it afresh, as in `Part.add_ucs`. What is left out goes back to how a
        new one has it."""
        self._check_here()
        self.data.place = _ucs(self._model, self._home, at, place)


def _triple(vector: "Vector") -> "Spot":
    from everydaycad.measure import triple

    return triple(vector)


def _extent(
    model: Model,
    home: ft.EcadDocument,
    distance: Size | None,
    back: Size | None,
    up_to: "str | Face | None",
) -> ft.Extent | None:
    """How far something goes, or None if that wasn't said."""
    if up_to is not None:
        if distance is not None or back is not None:
            raise ValueError("Give a distance or what it goes up to, not both.")
        if up_to == "next":
            return ft.OpenExtent(kind="next")
        face = _name(home, up_to)
        meshes = format.mesh_parts(model.file)
        for step in home.steps:
            if step.part in meshes and step.id in format.steps_used("face", face):
                name = model.parts[step.part].name
                raise ValueError(works.refusal(name, "upTo"))
        if format.kind_of(home, face) != "face":
            raise ValueError(f'"{face}" isn\'t the name of a face, or "next".')
        return _make(ft.FaceExtent, kind="face", face=face)
    if distance is None:
        if back is not None:
            raise ValueError("Give the distance as well as how far to go back.")
        return None
    _above_zero(model, "The distance", distance)
    if back is not None:
        _above_zero(model, "The distance the other way", back)
    return _make(ft.DistanceExtent, kind="distance", distance=distance, back=back)


@dataclass(frozen=True)
class Width:
    """A piece of an extrude that is wider or narrower than its sketch.

    How wide it is where it starts, on the side of the sketch, is one of these:

    - `diameter`, for circles.
    - `out`: how far the outline is moved out, all the way round, for any shape. Less
      than 0 moves it in. Holes in the outline do the opposite.
    - Neither, for as wide as the sketch.

    `depth` is how deep this piece is by itself. With a `taper` it can be left out. Then
    it goes on until it is as wide as what comes next.
    """

    depth: Size | None = None
    _: KW_ONLY
    out: Size | None = None
    diameter: Size | None = None
    taper: Size | None = None
    """In degrees, as in `Part.extrude`."""
    id: str | None = None
    """What its faces are named after. A new one gets its own."""


type WidthName = Width | str


def _widths(
    model: Model, home: ft.EcadDocument, widths: Iterable[Width]
) -> list[ft.Width] | None:
    """As the file has them. New ones get an id of their own."""
    widths = list(widths)
    if not widths:
        return None  # as nearly always, and looking for ids takes time in a big file
    if wrong := [it for it in widths if not isinstance(it, Width)]:
        message = f"Pass each as Width(...), not {type(wrong[0]).__name__}."
        raise TypeError(message)
    taken = format.width_ids(model.file, home) | {it.id for it in widths if it.id}
    found: list[ft.Width] = []
    for width in widths:
        if width.out is not None and width.diameter is not None:
            raise ValueError("Give how far out it is, or its diameter, but not both.")
        if width.depth is None and not width.taper:
            message = "Give a width its depth, or a taper that gets it to the next one."
            raise ValueError(message)
        if width.depth is not None:
            _above_zero(model, "The depth", width.depth)
        if width.diameter is not None:
            _above_zero(model, "The diameter", width.diameter)
        Formulas(model.file.variables).length(width.out or 0)  # whether it works out
        _check_taper(model, width.taper)
        id = width.id or next(n for i in count(1) if (n := f"w{i}") not in taken)
        taken.add(id)
        found.append(
            _make(
                ft.Width,
                id=id,
                depth=width.depth,
                out=width.out,
                diameter=width.diameter,
                taper=width.taper,
            )
        )
    if len({width.id for width in found}) < len(found):
        raise ValueError("Two of these widths have the same id.")
    return found


def _places(
    at: tuple[Size, Size] | Iterable[tuple[Size, Size]],
) -> list[tuple[Size, Size]]:
    """One place, or several, as a list."""
    given = list(at)
    if len(given) == 2 and all(isinstance(value, int | float | str) for value in given):
        given = [cast("tuple[Size, Size]", (given[0], given[1]))]
    places: list[tuple[Size, Size]] = []
    for place in given:
        if isinstance(place, int | float | str) or len(place) != 2:
            raise ValueError("Give each place as (x, y).")
        places.append((place[0], place[1]))
    if not places:
        raise ValueError("Say where the hole goes, such as (10, 20).")
    return places


def _check_folder(path: Path) -> None:
    """A folder isn't made without a word, as its name may be a slip."""
    if not path.parent.is_dir():
        message = f'There is no folder "{path.parent}" for {path.name}. Make it first, '
        raise FileNotFoundError(f"{message}or use another one. Nothing was written.")


def _half(angle: Size | None) -> Size:
    """How far the sides of a cone lean, which is half of its angle."""
    if angle is None:
        return 45
    return f"({angle}) / 2" if isinstance(angle, str) else angle / 2


def _check_taper(model: Model, taper: Size | None) -> None:
    angle = Formulas(model.file.variables).angle(taper or 0)
    if wrong := format.taper_problem(angle):
        raise ValueError(wrong)


def _check_end_size(model: Model, size: Size | None) -> None:
    if size is None:
        return
    percent = Formulas(model.file.variables).number(size)
    if wrong := format.end_size_problem(percent):
        raise ValueError(wrong)


def _about(sketch: ft.Sketch, about: str) -> str:
    """The point of a sketch to scale about, by its id or its whole name."""
    name = about if "/" in about else f"{sketch.id}/{about}"
    if wrong := format.about_problem(name, sketch):
        raise NotFound(wrong)
    return name


def _revolve_extent(
    model: Model, angle: Size | None, both_ways: bool
) -> ft.RevolveExtent:
    if angle is None:
        if both_ways:
            raise ValueError("Give the angle, to turn half of it each way.")
        return ft.FullExtent(kind="full")
    if not 0 < Formulas(model.file.variables).angle(angle) <= 360:
        raise ValueError("The angle has to be more than 0, and at most 360 degrees.")
    return _make(ft.AngleExtent, kind="angle", angle=angle, both_ways=both_ways)


def _usual_reverse(operation: Operation, on: str) -> bool:
    """A cut goes into the face it is on, so against the way that the sketch faces."""
    return operation == "cut" and not format.is_plane(on)


class _Solid[T: format.MakesSolid](Step[T]):
    """Something solid made from sketches."""

    @property
    def operation(self) -> Operation:
        """What it does to its part: "new" makes it, "add" and "cut" change it.

        Changing it turns an extrude on a face round, unless it was turned round
        already: a cut goes into the face, and an add out of it.
        """
        return self.data.operation

    @operation.setter
    def operation(self, operation: Operation) -> None:
        self._check_here()
        if operation not in {"new", "add", "cut"}:
            raise ValueError(f'It has to be "new", "add" or "cut", not "{operation}".')
        if operation == self.data.operation:
            return
        if self.data.operation == "new":
            message = f'This is what makes part "{self.data.part}", so it has to stay'
            raise ValueError(f'{message} "new".')
        if operation == "new":
            message = f'This is a step of part "{self.data.part}". To make a new part,'
            raise ValueError(f"{message} extrude, revolve, sweep or loft in that one.")
        data = self.data
        if isinstance(data, ft.Extrude):
            if operation != "cut" and data.extent.kind == "all":
                message = "Only a cut goes through all. Give it a size with resize."
                raise ValueError(message)
            on = self._model.sketches[data.sketch].on
            if data.reverse == _usual_reverse(data.operation, on):
                data.reverse = _usual_reverse(operation, on)
        self.data.operation = operation
        if operation != "add":
            self.data.keep_lines = False

    @property
    def keep_lines(self) -> bool:
        """Whether the lines stay where a flush face of it meets the part."""
        return self.data.keep_lines

    @keep_lines.setter
    def keep_lines(self, keep_lines: bool) -> None:
        self._check_here()
        if _yes(keep_lines) and self.data.operation != "add":
            raise ValueError("Only an add has lines to keep.")
        self.data.keep_lines = keep_lines

    def put_in(self, part: Part) -> None:
        """Let it add to another part, or cut that one."""
        self._check_here()
        if part._model is not self._model or part._home is not self._home:
            raise ValueError(f'Part "{part.id}" isn\'t in the same document.')
        part._check_here()
        if part.id == self.data.part:
            return
        if self.data.operation == "new":
            message = f'This is what makes part "{self.data.part}", so it has to stay'
            raise ValueError(f"{message} there.")
        before = itertools.takewhile(lambda it: it is not self.data, self._home.steps)
        if not any(format.makes_part(step) and step.part == part.id for step in before):
            message = f'Nothing before this step makes part "{part.id}", so there is'
            raise ValueError(f"{message} nothing to add to or cut.")
        self.data.part = part.id


class _FromSketch[T: format.FromSketch](_Solid[T]):
    """Something solid made from one sketch."""

    def side(self, shape: str) -> str:
        """The side that a line, arc, circle or curve of its sketch made, by the id or
        name of that."""
        return f"{self.id}/{self._model.sketches[self.data.sketch].shape(shape).id}"

    @property
    def areas(self) -> list[list[str]] | None:
        """The areas of its sketch that it takes, or None for the whole sketch."""
        chosen = self.data.areas
        return None if chosen is None else [[*area.around] for area in chosen]

    def pick_areas(self, areas: "Iterable[AreaName] | None") -> None:
        """Take other areas of its sketch, as in `Part.extrude`. None takes it whole."""
        self._check_here()
        sketch = self._model.sketches[self.data.sketch]
        self.data.areas = None if areas is None else sketch._name_areas(areas)


class _Turnable[T: ft.Extrude | ft.Revolve](_FromSketch[T]):
    """Something that goes one way from its sketch, or the other."""

    @property
    def reverse(self) -> bool:
        """Whether it goes the other way: against the way its sketch faces, or against
        the right-hand rule."""
        return self.data.reverse

    @reverse.setter
    def reverse(self, reverse: bool) -> None:
        self._check_here()
        self.data.reverse = _yes(reverse)


class Extrude(_Turnable[ft.Extrude]):
    """Something extruded or cut, and the names of the faces it made."""

    @property
    def top(self) -> str:
        """The end on the side its sketch faces."""
        return f"{self.id}/top"

    @property
    def bottom(self) -> str:
        """The other end. For a pocket cut into a face, its floor."""
        return f"{self.id}/bottom"

    @override
    def side(self, shape: str, width: "WidthName | None" = None) -> str:
        """The side that a line, arc, circle or curve of its sketch made, by the id or
        name of that. `width` is for the side of one of its widths. With "back", it is
        the one on the way back from the sketch, if that has a side of its own."""
        side = super().side(shape)
        return side if width is None else format.tagged(side, self._tag(width))

    def ledge(self, width: "WidthName") -> str:
        """The flat ring where one of its widths ends, such as the floor of a
        counterbore. With "back", it is the one at the sketch."""
        return f"{self.id}/{format.tagged(format.LEDGE, self._tag(width))}"

    def _tag(self, width: "WidthName") -> str:
        id = width.id or "" if isinstance(width, Width) else width
        there = [it.id for it in self.data.widths or []]
        if id not in {format.BACK, *there}:
            message = f'"{self.id}" has no width "{id}". There is: '
            if isinstance(width, Width) and not width.id:
                message = f'A new Width has no name yet. Take it from "{self.id}" '
                raise ValueError(f"{message}itself, with widths.")
            raise NotFound(f"{message}{', '.join(there) or 'none'}.")
        return id

    @property
    def taper(self) -> Size | None:
        """How many degrees its sides lean, as in `Part.extrude`. None is straight."""
        return self.data.taper

    @taper.setter
    def taper(self, taper: Size | None) -> None:
        self._check_here()
        _check_taper(self._model, taper)
        if taper and self.data.end_size is not None:
            message = "It has an end size, and can't have both. Set end_size to None "
            raise ValueError(message + "first.")
        self.data.taper = taper

    @property
    def end_size(self) -> Size | None:
        """How big its outline is where it ends, in percent of the sketch, as in
        `Part.extrude`. None is as big as the sketch."""
        return self.data.end_size

    @end_size.setter
    def end_size(self, size: Size | None) -> None:
        self._check_here()
        _check_end_size(self._model, size)
        if size is not None and self.data.taper:
            message = "It has a taper, and can't have both. Set taper to None first."
            raise ValueError(message)
        self.data.end_size = size
        if size is None:
            self.data.about = None

    @property
    def about(self) -> str | None:
        """The point of its sketch that an end size scales about, such as "base/p1".
        None is the middle of each area."""
        return self.data.about

    @about.setter
    def about(self, about: str | None) -> None:
        self._check_here()
        if about is None:
            self.data.about = None
            return
        if self.data.end_size is None:
            raise ValueError("Set end_size first. Only that scales about a point.")
        sketch = self._model.sketches[self.data.sketch].data
        self.data.about = _about(sketch, about)

    @property
    def widths(self) -> tuple[Width, ...]:
        """Its other widths, from the sketch on, as in `Part.extrude`.

        Set it to a list with all that it should have. One from here keeps its id, and
        so the names of its faces. To change one, use `dataclasses.replace`. None or an
        empty list takes all of them out.
        """
        return tuple(
            Width(it.depth, out=it.out, diameter=it.diameter, taper=it.taper, id=it.id)
            for it in self.data.widths or []
        )

    @widths.setter
    def widths(self, widths: "Iterable[Width] | None") -> None:
        self._check_here()
        self.data.widths = _widths(self._model, self._home, widths or ())

    def resize(
        self,
        distance: Size | None = None,
        *,
        back: Size | None = None,
        up_to: "str | Face | None" = None,
    ) -> None:
        """Change how far it goes: a distance, or up to a face or "next", as in
        `Part.extrude`. With neither, a cut goes all the way through."""
        self._check_here()
        extent = _extent(self._model, self._home, distance, back, up_to)
        if extent is None and self.data.operation != "cut":
            raise ValueError("Give a distance, or what it goes up to, in up_to.")
        self.data.extent = extent or ft.OpenExtent(kind="all")


type AxisSide = Literal["start", "middle", "end", "left", "right", "above", "below"]


class Revolve(_Turnable[ft.Revolve]):
    """Something turned around an axis, and the names of the faces it made."""

    @override
    def side(self, shape: str, at: AxisSide | None = None) -> str:
        """The side that a line, arc, circle or curve of its sketch made, by the id or
        name of that. One that crosses the axis makes a side on each side of it: `at`
        says whether it is the one where the line has its "start" or its "end", or
        between two crossings, in the "middle". For a whole circle, it is where that
        half is in the sketch: "left" or "right" of an axis that goes up, and "above" or
        "below" one that lies flat."""
        side = super().side(shape)
        return side if at is None else format.tagged(side, at)

    @property
    def start(self) -> str:
        """The end where its sketch is, or the one behind it if it turns both ways.
        After a full turn there is none."""
        return f"{self.id}/start"

    @property
    def end(self) -> str:
        """The other end."""
        return f"{self.id}/end"

    @property
    def axis(self) -> str:
        """What it turns around, by its name in the file."""
        return self.data.axis

    def resize(self, angle: Size | None = None, *, both_ways: bool = False) -> None:
        """Change how far it turns, as in `Part.revolve`. Without an angle it goes all
        the way round."""
        self._check_here()
        self.data.extent = _revolve_extent(self._model, angle, both_ways)

    def turn_around(self, around: Straight) -> None:
        """Turn it around something else, as in `Part.revolve`."""
        self._check_here()
        self.data.axis = _name(self._home, around)


@dataclass(frozen=True)
class Helix:
    """What a coil or a thread goes along. Pass it as the path of `Part.sweep`."""

    around: "Straight"
    """The axis: anything straight, as in `Part.revolve`. The sketch has to lie in one
    plane with it, and beside it."""
    pitch: Size
    """How far it goes along the axis in one turn."""
    turns: Size | None = None
    """How many times it goes round, which doesn't have to be a whole number."""
    _: KW_ONLY
    height: Size | None = None
    """How far it goes along the axis in all, in place of `turns`."""
    left_handed: bool = False
    """Most screws are right-handed."""
    reverse: bool = False
    """Whether it goes against the axis. It stays right-handed or left-handed."""


type Alongs = "Sketch | Edge | str | Iterable[Edge | str]"


def _sweep_path(
    model: Model,
    home: ft.EcadDocument,
    path: Alongs | Helix,
    round_corners: bool,
    before: Sequence[ft.PathItem] = (),
) -> ft.AlongPath | ft.HelixPath:
    """As the file has it. What was in the path `before` keeps its id."""
    if isinstance(path, Helix):
        if (path.turns is None) == (path.height is None):
            both = "" if path.turns is None else ", but not both"
            raise ValueError(f"Say how far it goes with either turns or height{both}.")
        _above_zero(model, "The pitch", path.pitch)
        if path.height is not None:
            _above_zero(model, "The height", path.height)
        elif Formulas(model.file.variables).number(path.turns or 0) <= 0:
            raise ValueError("There have to be more than 0 turns.")
        return _make(
            ft.HelixPath,
            kind="helix",
            axis=_name(home, path.around),
            pitch=path.pitch,
            turns=path.turns,
            height=path.height,
            left_handed=_yes(path.left_handed),
            reverse=_yes(path.reverse),
        )
    from everydaycad.measure import Edge

    if isinstance(path, Sketch):
        drawn = [shape for shape in path.data.shapes if not shape.construction]
        several = [f"{path.id}/{shape.id}" for shape in drawn]
        if path._home is not home:
            raise ValueError(f'Sketch "{path.id}" is in another document.')
    else:
        several = [path] if isinstance(path, str | Edge) else list(path)
    if not several:
        raise ValueError("Pass at least one line or edge to go along.")
    names = [_name(home, each) for each in several]
    if len({*names}) < len(names):
        raise ValueError("The same line or edge is in the path twice.")
    sketches = {step.id for step in home.steps if isinstance(step, ft.Sketch)}
    for name in names:
        in_sketch = name.partition("/")[0] in sketches
        if not in_sketch and format.kind_of(home, name) == "face":
            message = (
                f'"{name}" isn\'t an edge or a line of a sketch, so nothing can go'
            )
            raise ValueError(f"{message} along it.")
    kept = {item.on: item.id for item in before}
    taken = format.width_ids(model.file, home)
    free = (id for n in count(1) if (id := f"s{n}") not in taken)
    items = [
        _make(ft.PathItem, id=kept.get(name) or next(free), on=name) for name in names
    ]
    corners = "round" if _yes(round_corners) else "sharp"
    return _make(ft.AlongPath, kind="along", items=items, corners=corners)


class Sweep(_FromSketch[ft.Sweep]):
    """Something swept along a path, and the names of the faces it made."""

    @property
    def start(self) -> str:
        """The end at its sketch. After a closed path there is none."""
        return f"{self.id}/start"

    @property
    def end(self) -> str:
        """The other end."""
        return f"{self.id}/end"

    @property
    def path(self) -> "tuple[str, ...] | Helix":
        """What it goes along: the names of lines and edges, or a `Helix`."""
        path = self.data.path
        if isinstance(path, ft.AlongPath):
            return tuple(item.on for item in path.items)
        return Helix(
            path.axis,
            path.pitch,
            path.turns,
            height=path.height,
            left_handed=path.left_handed,
            reverse=path.reverse,
        )

    def follow(self, path: "Alongs | Helix") -> None:
        """Go along something else, as in `Part.sweep`. What was in the path before
        keeps the names of its faces. To change a helix, use `dataclasses.replace`."""
        self._check_here()
        old = self.data.path
        before = old.items if isinstance(old, ft.AlongPath) else ()
        is_round = self.round_corners and not isinstance(path, Helix)
        self.data.path = _sweep_path(self._model, self._home, path, is_round, before)

    @property
    def round_corners(self) -> bool:
        """Whether it goes round the outside of sharp turns, in place of cutting them at
        an angle."""
        path = self.data.path
        return isinstance(path, ft.AlongPath) and path.corners == "round"

    @round_corners.setter
    def round_corners(self, round_corners: bool) -> None:
        self._check_here()
        if isinstance(self.data.path, ft.HelixPath):
            raise ValueError("A helix has no corners to round.")
        self.data.path.corners = "round" if _yes(round_corners) else "sharp"

    @override
    def side(
        self, shape: str, along: "Edge | str | None" = None, to: "Edge | str" = ""
    ) -> str:
        """The side that a line, arc, circle or curve of its sketch made, by the id or
        name of that. `along` says which piece of the path it is on, such as
        "route/l1", and is only needed if there are several. With `to`, it is the one
        that goes round the turn between those two, if turns are rounded."""
        side, path = super().side(shape), self.data.path
        if isinstance(path, ft.HelixPath):
            if along is not None:
                raise ValueError("Along a helix each line makes only one side.")
            return side
        there = [item.on for item in path.items]
        if along is None:
            if len(there) > 1:
                message = f"Say which piece of the path it is on: {quoted(there)}."
                raise ValueError(message)
            return format.tagged(side, path.items[0].id)
        ids = {item.on: item.id for item in path.items}
        tags: list[str] = []
        for each in (along, to) if to else (along,):
            name = _name(self._home, each)
            if name not in ids:
                message = f'"{name}" isn\'t in the path of "{self.id}". There is: '
                raise NotFound(f"{message}{quoted(there)}.")
            tags.append(ids[name])
        tags.sort(key=lambda id: (len(id), id))
        name = format.tagged(side, "-".join(tags))
        if to and len(there) == 2 and self.round_corners:
            other = format.tagged(side, "-".join(reversed(tags)))
            # Only a closed path can turn twice between the same two pieces.
            back = f"({'-'.join(reversed(tags))})"
            part = self._model.rebuild().parts.get(self.data.part)
            names = chain.from_iterable(part.raw_names.values()) if part else ()
            if any(it.startswith(f"{self.id}/") and back in it for it in names):
                message = "The path turns twice between those two. Use the name of "
                raise ValueError(f'{message}the one you mean: "{name}" or "{other}".')
        return name


@dataclass(frozen=True)
class Outline:
    """Some areas of a sketch, for `Part.loft` to go through. They have to lie side by
    side and make one."""

    sketch: "Sketch"
    areas: "Iterable[AreaName] | None" = None
    """As in `Part.extrude`. Without them it is the whole sketch."""


@dataclass(frozen=True)
class LoftPoint:
    """A point that a loft starts or ends in, as `Loft.sections` has it."""

    on: str
    kind: Literal["point", "corner", "middle", "center"]


type LoftSection = "Sketch | Outline | LoftPoint | Spotted"
type OutlineSpot = "str | tuple[str, float]"
"""A place on an outline: a point of its sketch such as "foot/p1", or a line, arc,
circle or curve with how far along it, such as `("neck/c1", 0.25)`."""


def _loft_sections(
    model: Model,
    home: ft.EcadDocument,
    sections: "Iterable[LoftSection]",
    before: Sequence[ft.LoftSection] = (),
) -> list[ft.LoftSection]:
    """As the file has it. What was in the loft `before` keeps its id."""
    if isinstance(sections, Sketch | Outline | str) or not isinstance(
        sections, Iterable
    ):
        raise ValueError("Pass a list of two outlines or more.")
    several = list(sections)
    if len(several) < 2:
        raise ValueError("A loft needs two outlines, or an outline and a point.")

    def key(section: ft.LoftSection) -> str:
        """What the same outline has in common."""
        if isinstance(section, ft.OutlineSection):
            return section.sketch
        return f"{section.at.kind} {section.at.on}"

    kept = {key(section): section.id for section in before}
    taken = format.width_ids(model.file, home)
    free = (id for n in count(1) if (id := f"s{n}") not in taken)
    made: list[ft.LoftSection] = []
    for each in several:
        if isinstance(each, Sketch):
            each = Outline(each)
        if isinstance(each, Outline):
            sketch, areas = each.sketch, each.areas
            if sketch._home is not home:
                raise ValueError(f'Sketch "{sketch.id}" is in another document.')
            section = _make(
                ft.OutlineSection,
                id="s1",
                kind="outline",
                sketch=sketch.id,
                areas=None if areas is None else sketch._name_areas(areas),
            )
        else:
            if isinstance(each, str) and any(
                isinstance(it, ft.Sketch) and it.id == each for it in home.steps
            ):
                message = f'"{each}" is a sketch. Pass the sketch itself, as in'
                raise ValueError(f'{message} model.sketches["{each}"].')
            at = (
                _make(ft.PointRef, kind=each.kind, on=each.on)
                if isinstance(each, LoftPoint)
                else _ref(home, each)
            )
            section = _make(ft.PointSection, id="s1", kind="point", at=at)
        if key(section) in {key(it) for it in made}:
            message = f'"{key(section)}" is in the loft twice. A sketch can only be in '
            raise ValueError(f"{message}it once.")
        section.id = kept.get(key(section)) or next(free)
        made.append(section)
    if any(isinstance(it, ft.PointSection) for it in made[1:-1]):
        message = "A loft can only start or end in a point, and not go through one."
        raise ValueError(message)
    if all(isinstance(it, ft.PointSection) for it in made):
        raise ValueError("A loft needs an outline, and not only points.")
    return made


def _loft_matches(
    model: Model,
    sections: Sequence[ft.LoftSection],
    matches: "Iterable[tuple[OutlineSpot, OutlineSpot]] | None",
) -> list[ft.LoftMatch] | None:
    if matches is None:
        return None
    ids = {it.sketch: it.id for it in sections if isinstance(it, ft.OutlineSection)}

    def place(spot: OutlineSpot) -> ft.OutlinePlace:
        name, along = (spot, None) if isinstance(spot, str) else spot
        sketch, _, item = name.partition("/")
        if sketch not in ids or not item:
            message = (
                f'"{name}" isn\'t on an outline of this loft. Pass the sketch and '
            )
            message += f'the point or line in it, such as "{next(iter(ids), "")}/p1".'
            raise ValueError(message)
        drawn = model.sketches[sketch]
        if any(point.id == item for point in drawn.data.points):
            if along is not None:
                raise ValueError(f'"{name}" is a point, so pass only its name.')
        else:
            item = drawn.shape(item).id
            if along is None:
                message = f'Say how far along "{name}" it is, from 0 to 1:'
                raise ValueError(f'{message} ("{name}", 0.5).')
        return _make(ft.OutlinePlace, section=ids[sketch], item=item, along=along)

    made: list[ft.LoftMatch] = []
    for number, both in enumerate(matches, 1):
        if isinstance(both, str) or len(both) != 2:
            message = "Each match is two places, such as"
            raise ValueError(f'{message} ("foot/p1", "neck/p3").')
        places = [place(it) for it in both]
        if places[0].section == places[1].section:
            raise ValueError("The two places of a match are on different outlines.")
        made.append(_make(ft.LoftMatch, id=f"m{number}", places=places))
    return made or None


class Loft(_Solid[ft.Loft]):
    """Something that goes from one outline to the next, and the names of its faces."""

    @property
    def sections(self) -> "tuple[Outline | LoftPoint, ...]":
        """What it goes through, in order."""
        there = self._model.sketches
        for it in format.outlines_of(self.data):
            if it.sketch not in there:
                message = f'Sketch "{it.sketch}" of this loft is gone. Pass all that it'
                raise NotFound(f"{message} should go through to go_through([...]).")
        return tuple(
            LoftPoint(it.at.on, it.at.kind)
            if isinstance(it, ft.PointSection)
            else Outline(
                self._model.sketches[it.sketch],
                None if it.areas is None else [[*area.around] for area in it.areas],
            )
            for it in self.data.sections
        )

    def go_through(self, sections: "Iterable[LoftSection]") -> None:
        """Take other outlines, or the same ones in another order, as in `Part.loft`.
        Those that stay keep the names of their faces, and the matches between them.
        For another order: `loft.go_through(reversed(loft.sections))`."""
        self._check_here()
        old = self.data
        through = _loft_sections(self._model, self._home, sections, old.sections)
        ids = {it.id for it in through if isinstance(it, ft.OutlineSection)}
        left = [
            match
            for match in old.matches or []
            if all(place.section in ids for place in match.places)
        ]
        old.sections, old.matches = through, left or None

    @property
    def smooth(self) -> bool:
        """Whether it is one smooth surface through all outlines."""
        return self.data.smooth

    @smooth.setter
    def smooth(self, smooth: bool) -> None:
        self._check_here()
        self.data.smooth = _yes(smooth)

    @property
    def matches(self) -> "list[tuple[OutlineSpot, OutlineSpot]]":
        """What was said to meet, as in `Part.loft`."""
        return [
            (self._spot_at(*one), self._spot_at(*other))
            for match in self.data.matches or []
            for one, other in [
                [(it.section, it.item, it.along) for it in match.places],
            ]
        ]

    def match(
        self, matches: "Iterable[tuple[OutlineSpot, OutlineSpot]] | None"
    ) -> None:
        """Say what meets, as in `Part.loft`, in place of what was said before. None
        leaves it all to EverydayCAD."""
        self._check_here()
        self.data.matches = _loft_matches(self._model, self.data.sections, matches)

    def meeting(self) -> "list[tuple[OutlineSpot, OutlineSpot]]":
        """Which corners meet now, from each outline to the next, whoever says so. What
        meets in a point isn't here. It is empty if an outline has a problem."""
        lofting = self._model.rebuild().lofts.get(self.id)
        return [
            (
                self._spot_at(line.sections[0], line.spots[0].on, line.spots[0].at),
                self._spot_at(line.sections[1], line.spots[1].on, line.spots[1].at),
            )
            for line in (lofting.lines() if lofting else ())
        ]

    def _spot_at(self, section: str, item: str, along: float | None) -> OutlineSpot:
        sketch = next(
            it.sketch for it in format.outlines_of(self.data) if it.id == section
        )
        name = f"{sketch}/{item}"
        return name if along is None else (name, along)

    @property
    def start(self) -> str:
        """The flat end at the first outline. At a point there is none."""
        return self._end(self.data.sections[0])

    @property
    def end(self) -> str:
        """The same at the last one."""
        return self._end(self.data.sections[-1])

    def _end(self, section: ft.LoftSection) -> str:
        if isinstance(section, ft.PointSection):
            raise ValueError("It ends in a point there, so there is no flat face.")
        return f"{self.id}/{format.tagged(format.END, section.id)}"

    def side(
        self,
        shape: str,
        of: "Sketch | Outline | str",
        to: "Sketch | Outline | LoftPoint | str | None" = None,
    ) -> str:
        """The side at a line, arc, circle or curve of an outline, by the id or name of
        that: `loft.side("l1", foot)`. A straight loft has two of them at an outline in
        the middle, so say `to` which outline it goes, or to which point."""
        section, sketch = self._outline(of)
        item = f"{self.id}/{self._model.sketches[sketch].shape(shape).id}"
        order = [it.id for it in self.data.sections]
        at = order.index(section)
        near = [*order[max(at - 1, 0) : at], *order[at + 1 : at + 2]]
        if to is None:
            if self.data.smooth and len(order) > 2:
                return format.tagged(item, section)
            if len(near) > 1:
                message = "There is one on each side of this outline. Say to which"
                raise ValueError(f"{message} outline the one you mean goes.")
            return format.tagged(item, f"{section}-{near[0]}")
        other = self._section_of(to)
        if other not in near:
            message = "Those two aren't next to each other in this loft."
            raise ValueError(message)
        return format.tagged(item, f"{section}-{other}")

    def _outline(self, of: "Sketch | Outline | str") -> tuple[str, str]:
        """The id of an outline in this loft, and that of its sketch."""
        sketch = of.sketch if isinstance(of, Outline) else of
        id = sketch.id if isinstance(sketch, Sketch) else sketch
        outlines = {it.sketch: it.id for it in format.outlines_of(self.data)}
        if id not in outlines:
            message = f'"{id}" isn\'t an outline of "{self.id}". There is: '
            raise NotFound(f"{message}{quoted(outlines)}.")
        return outlines[id], id

    def _section_of(self, it: "Sketch | Outline | LoftPoint | str") -> str:
        on = it.on if isinstance(it, LoftPoint) else it
        for section in self.data.sections:
            if isinstance(section, ft.PointSection) and section.at.on == on:
                return section.id
        if isinstance(it, LoftPoint):
            raise NotFound(f'"{it.on}" isn\'t in "{self.id}".')
        return self._outline(it)[0]


type Edged = "Edge | str"


def _edges(
    home: ft.EcadDocument, edges: "Edged | Iterable[Edged]", *, with_sides: bool = False
) -> list[str]:
    """`with_sides` takes side lines of round faces and quarters of tilted circles as
    well, which only a sketch can."""
    from everydaycad.measure import Edge
    from everydaycad.told import read_quarter, read_side

    # A script can pass anything.
    is_one = isinstance(edges, str | Edge) or not isinstance(edges, Iterable)
    several = [edges] if is_one else list(edges)
    if not several:
        raise ValueError("Pass at least one edge.")
    names: list[str] = []
    for each in several:
        if not isinstance(each, str | Edge):
            message = f"Pass edges, or their names, not {type(each).__name__}"
            raise TypeError(f'{message}. They are in part.edges and part.edge("…").')
        name = _name(home, each)
        is_side = with_sides and (read_side(name) or read_quarter(name))
        # `project` says itself what is wrong with a plane.
        if (format.is_plane(name) and not with_sides) or (
            not is_side and format.kind_of(home, name) == "face"
        ):
            message = f'"{name}" isn\'t an edge. An edge goes by the two faces beside'
            raise ValueError(
                f'{message} it, such as "plate/l1 & plate/top". For all around a '
                "face, pass a list of its edges."
            )
        if name not in names:
            names.append(name)
    return names


def _faces_of(edge: str) -> frozenset[str]:
    """The same for an edge whichever of its two faces is named first."""
    return frozenset(edge.split(" & "))


def _one_edge(home: ft.EcadDocument, edge: "Edged") -> str:
    names = _edges(home, edge)
    if len(names) > 1:
        raise ValueError("Pass one edge, not several.")
    return names[0]


def _fillet_group(
    model: Model, home: ft.EcadDocument, edges: "Edged | Iterable[Edged]", radius: Size
) -> ft.FilletGroup:
    _above_zero(model, "The radius", radius)
    return _make(ft.FilletGroup, edges=_edges(home, edges), radius=radius)


def _chamfer_group(
    model: Model,
    home: ft.EcadDocument,
    edges: "Edged | Iterable[Edged]",
    distance: Size,
) -> ft.ChamferGroup:
    _above_zero(model, "The distance", distance)
    return _make(ft.ChamferGroup, edges=_edges(home, edges), distance=distance)


def _point_between(home: ft.EcadDocument, sides: Sequence[str]) -> str | None:
    """The name of the edge between two sides of one extrude, revolve or loft, by the
    sketch point that their lines share, such as `plate/p2`."""
    parts = [side.partition("/") for side in sides]
    if len(parts) != 2 or parts[0][0] != parts[1][0]:
        return None
    step = next((it for it in home.steps if it.id == parts[0][0]), None)
    if not isinstance(step, format.MAKES_SOLID):
        return None
    named = [format.untagged(part[2]) for part in parts]
    tag = named[0][1]
    is_turned = isinstance(step, ft.Revolve)
    # Both have to be on the same width, if they are on one.
    if not is_turned and tag != named[1][1]:
        return None
    drawn = format.drawn_in(step, parts[0][2])
    for sketch in home.steps:
        if isinstance(sketch, ft.Sketch) and sketch.id == drawn:
            shapes = {shape.id: shape for shape in sketch.shapes}
            ends = [
                # What a revolve has in brackets is the end that it has of the line.
                {
                    getattr(shapes.get(item), end, None)
                    for end in ("start", "end")
                    if not is_turned or its in ("", end)
                }
                - {None}
                for item, its in named
            ]
            shared = ends[0] & ends[1]
            if len(shared) != 1 or named[0][0] == named[1][0]:
                return None
            [point] = map(str, shared)
            return f"{step.id}/{point if is_turned else format.tagged(point, tag)}"
    return None


class _Blend[T: ft.Fillet | ft.Chamfer](Step[T]):
    """What a fillet and a chamfer have in common."""

    @property
    def edges(self) -> list[str]:
        """The names of the edges that were picked, of all sizes. Not those that they
        run on into."""
        return [name for group in self.data.groups for name in group.edges]

    def side(self, edge: "Edged") -> str:
        """The name of the new face where this edge was."""
        from everydaycad.shapes import pieces_in

        name = _one_edge(self._home, edge)
        steps = [step.id for step in self._home.steps]
        meeting = name.partition("[")[0].split(" & ")
        if point := _point_between(self._home, meeting):
            meeting = [point]
        meeting.sort(key=lambda each: format.age(each, steps))
        side = f"{self.id}/side({'+'.join(meeting)})"
        # Two edges between the same faces make two of these, each beside its own piece.
        pieces = pieces_in(name)
        return f"{side}[near {', '.join(pieces)}]" if pieces else side

    def remove_edges(self, edges: "Edged | Iterable[Edged]") -> None:
        """Leave these edges as they were."""
        self._check_here()
        names = _edges(self._home, edges)
        if missing := [name for name in names if name not in self.edges]:
            there = ", ".join(self.edges)
            raise ValueError(f'"{missing[0]}" isn\'t in this step. There is: {there}.')
        if not {*self.edges} - {*names}:
            raise ValueError("That is every edge. Remove the step instead.")
        for group in self.data.groups:
            group.edges[:] = [name for name in group.edges if name not in names]
        for place in reversed(range(len(self.data.groups))):
            if not self.data.groups[place].edges:
                del self.data.groups[place]

    def _new(self, names: Iterable[str]) -> None:
        self._check_here()
        if twice := [name for name in names if name in self.edges]:
            message = f'"{twice[0]}" has a size in this step already.'
            raise ValueError(f"{message} Change it with resize, or remove it first.")

    def _of(self, edge: "Edged | None") -> int | None:
        """Which of the sizes is the one of this edge."""
        self._check_here()
        if edge is None:
            return None
        name = _one_edge(self._home, edge)
        for place, group in enumerate(self.data.groups):
            if name in group.edges:
                return place
        there = ", ".join(self.edges)
        raise ValueError(f'"{name}" isn\'t in this step. There is: {there}.')


class Fillet(_Blend[ft.Fillet]):
    """Rounded edges. One step can have several sizes."""

    @property
    def sizes(self) -> list[tuple[Size, list[str]]]:
        """Each radius, with the edges that have it."""
        return [(group.radius, [*group.edges]) for group in self.data.groups]

    def add_edges(self, edges: "Edged | Iterable[Edged]", radius: Size) -> None:
        """Round more edges in the same step, with a radius of their own."""
        group = _fillet_group(self._model, self._home, edges, radius)
        self._new(group.edges)
        self.data.groups.append(group)

    def resize(self, radius: Size, edge: "Edged | None" = None) -> None:
        """Change the radius that this edge has, together with the others that share it.
        Without an edge, of all of them."""
        place = self._of(edge)
        _above_zero(self._model, "The radius", radius)
        for at, group in enumerate(self.data.groups):
            if place in (None, at):
                self.data.groups[at] = _make(
                    ft.FilletGroup, edges=group.edges, radius=radius
                )


class Chamfer(_Blend[ft.Chamfer]):
    """Bevelled edges. One step can have several sizes."""

    @property
    def sizes(self) -> list[tuple[Size, list[str]]]:
        """Each distance, with the edges that have it."""
        return [(group.distance, [*group.edges]) for group in self.data.groups]

    def add_edges(self, edges: "Edged | Iterable[Edged]", distance: Size) -> None:
        """Bevel more edges in the same step, by a distance of their own."""
        group = _chamfer_group(self._model, self._home, edges, distance)
        self._new(group.edges)
        self.data.groups.append(group)

    def resize(self, distance: Size, edge: "Edged | None" = None) -> None:
        """Change the distance that this edge has, together with the others that share
        it. Without an edge, of all of them."""
        place = self._of(edge)
        _above_zero(self._model, "The distance", distance)
        for at, group in enumerate(self.data.groups):
            if place in (None, at):
                self.data.groups[at] = _make(
                    ft.ChamferGroup, edges=group.edges, distance=distance
                )


type Faced = "Face | str"


def _faces(home: ft.EcadDocument, faces: "Faced | Iterable[Faced]") -> list[str]:
    from everydaycad.measure import Face

    # A script can pass anything.
    is_one = isinstance(faces, str | Face) or not isinstance(faces, Iterable)
    names: list[str] = []
    for each in [faces] if is_one else list(faces):
        if not isinstance(each, str | Face):
            message = f"Pass faces, or their names, not {type(each).__name__}"
            raise TypeError(f'{message}. They are in part.faces and part.face("…").')
        name = _name(home, each)
        if format.is_plane(name) or format.kind_of(home, name) == "edge":
            message = f'"{name}" isn\'t a face. A face goes by the step that made it'
            raise ValueError(f'{message} and a side, such as "plate/top".')
        if name not in names:
            names.append(name)
    return names


class Shell(Step[ft.Shell]):
    """Hollows out a part and leaves walls."""

    @property
    def thickness(self) -> Size:
        """How thick the walls are, except for those in `walls`."""
        return self.data.thickness

    @property
    def opened(self) -> list[str]:
        """The names of the faces that are taken away."""
        return [*(self.data.open or [])]

    @property
    def walls(self) -> list[tuple[Size, list[str]]]:
        """Each other thickness, with the faces that have it."""
        return [(wall.thickness, [*wall.faces]) for wall in self.data.walls or []]

    @property
    def outward(self) -> bool:
        """Whether the walls go around the part as it was."""
        return self.data.outward

    @outward.setter
    def outward(self, outward: bool) -> None:
        self._check_here()
        self.data.outward = _yes(outward)

    def inside(self, face: "Faced") -> str:
        """The name of the other side of the wall at this face. That is inside, or
        outside if the walls go outward."""
        names = _faces(self._home, face)
        if len(names) != 1:
            raise ValueError("Pass one face.")
        if names[0] in self.opened:
            raise ValueError(f'"{names[0]}" is open, so there is no wall.')
        way = "outside" if self.data.outward else "inside"
        return f"{self.id}/{way}({names[0].partition('[')[0]})"

    def resize(self, thickness: Size) -> None:
        """Change how thick the walls are, except for those in `walls`."""
        self._check_here()
        _above_zero(self._model, "The thickness", thickness)
        self.data.thickness = thickness

    def open_faces(self, faces: "Faced | Iterable[Faced]") -> None:
        """Take these faces away too."""
        names = self._pick(faces)
        self._let_go(names)
        self.data.open = [*(self.data.open or []), *names]

    def close_faces(self, faces: "Faced | Iterable[Faced]") -> None:
        """Leave a wall at these faces again."""
        names = self._pick(faces)
        if missing := [name for name in names if name not in self.opened]:
            there = f"There is: {', '.join(self.opened)}." if self.opened else ""
            raise ValueError(f'"{missing[0]}" isn\'t open. {there}'.rstrip())
        self._let_go(names)

    def set_walls(
        self, faces: "Faced | Iterable[Faced]", thickness: Size | None
    ) -> None:
        """Give the walls at these faces a thickness of their own, or the usual one
        again with `None`."""
        names = self._pick(faces)
        if thickness is not None:
            _above_zero(self._model, "The thickness", thickness)
        if opened := [name for name in names if name in self.opened]:
            message = f'"{opened[0]}" is open, so it has no wall.'
            raise ValueError(f"{message} Close it first, with close_faces.")
        self._let_go(names)
        if thickness is not None:
            wall = _make(ft.ShellWall, faces=names, thickness=thickness)
            self.data.walls = [*(self.data.walls or []), wall]

    def _pick(self, faces: "Faced | Iterable[Faced]") -> list[str]:
        self._check_here()
        if names := _faces(self._home, faces):
            return names
        raise ValueError("Pass at least one face.")

    def _let_go(self, names: Collection[str]) -> None:
        """Make them faces with the usual wall."""
        self.data.open = [it for it in self.opened if it not in names] or None
        walls = [
            _make(ft.ShellWall, faces=left, thickness=wall.thickness)
            for wall in self.data.walls or []
            if (left := [it for it in wall.faces if it not in names])
        ]
        self.data.walls = walls or None


def _one_face(home: ft.EcadDocument, face: "Faced") -> str:
    names = _faces(home, face)
    if len(names) != 1:
        raise ValueError("Pass one face.")
    return names[0]


def _thread_size(
    model: Model, size: str | None, pitch: Size | None
) -> dict[str, object]:
    if (size is None) == (pitch is None):
        message = 'Give a common size, such as "M6", or a pitch, and not both.'
        raise ValueError(message)
    if pitch is not None:
        _above_zero(model, "The pitch", pitch)
    return {"size": size, "pitch": pitch}


def _thread_reach(
    model: Model, home: ft.EcadDocument, length: Size | None, start: "Faced | None"
) -> ft.ThreadReach | None:
    if (length is None) != (start is None):
        message = "Give a length together with start, the face at the end that the "
        raise ValueError(f"{message}thread starts from, such as shaft.top.")
    if length is None or start is None:
        return None
    _above_zero(model, "The length", length)
    return _make(ft.ThreadReach, face=_one_face(home, start), distance=length)


class Thread(Step[ft.Thread]):
    """Marks a round face as threaded. The shape stays a plain cylinder."""

    @property
    def face(self) -> str:
        """The name of the face that it is on."""
        return self.data.face

    @property
    def size(self) -> str | None:
        """A common size, such as "M6". None if it only has a pitch."""
        return self.data.size

    @property
    def pitch(self) -> Size:
        """How far one turn goes along the axis. A common size has its usual one."""
        if self.data.pitch is not None:
            return self.data.pitch
        from everydaycad.threads import COMMON

        assert self.data.size is not None
        return COMMON[self.data.size].pitch

    @property
    def length(self) -> Size | None:
        """How far it goes from `start`, or None if all of the face is threaded."""
        return self.data.reach.distance if self.data.reach else None

    @property
    def start(self) -> str | None:
        """The name of the face that it starts at, if it isn't on all of its face."""
        return self.data.reach.face if self.data.reach else None

    @property
    def left_handed(self) -> bool:
        """Whether it goes the opposite way of most threads."""
        return self.data.left_handed

    @left_handed.setter
    def left_handed(self, left_handed: bool) -> None:
        self._check_here()
        self.data.left_handed = _yes(left_handed)

    def resize(
        self, size: "ThreadSize | None" = None, *, pitch: Size | None = None
    ) -> None:
        """Give it another common size, such as "M8", or a pitch instead."""
        self._check_here()
        _thread_size(self._model, size, pitch)
        self.data.size, self.data.pitch = size, pitch

    def move_to(self, face: "Faced") -> None:
        """Put it on another round face. If it has a length, set that again after this,
        as the other face has other ends."""
        self._check_here()
        self.data.face = _one_face(self._home, face)

    def set_length(self, length: Size | None, start: "Faced | None" = None) -> None:
        """Thread only this much, from the face `start` on. That can be left out to keep
        the one there is. `None` threads all of the face again."""
        self._check_here()
        if start is None and length is not None:
            start = self.start
        self.data.reach = _thread_reach(self._model, self._home, length, start)


def thread_sizes(face: "Face") -> list[str]:
    """The common sizes that fit a round face, such as `part.face("shaft/c1")`, the most
    likely one first. Empty if none does.

    A rod is as wide as its thread. A hole can be that wide too, or narrower, as it is
    before the thread is cut: 5 mm for M6."""
    from everydaycad.measure import Face
    from everydaycad.threads import Round, sizes_for

    if not isinstance(face, Face):
        message = 'Pass a face of a part, such as part.face("shaft/c1"), not '
        raise TypeError(f"{message}{type(face).__name__}.")
    there = Round.of(face.exact)
    if there is None:
        raise ValueError(f"\"{face.name}\" isn't round, so it can't have a thread.")
    return sizes_for(2 * there.radius, there.is_hole)


def _others(part: Part, others: "Part | Iterable[Part]") -> list[Part]:
    """What to use on this part, once it is known that it can be."""
    found = [others] if isinstance(others, Part) else list(others)
    if not found:
        raise ValueError("Say which parts to use on it.")
    for it in found:
        if it._model is not part._model or it._home is not part._home:
            raise ValueError(f'Part "{it.id}" isn\'t in the same document.')
        it._check_here()
        works.check(it, "combine")
        if it.id == part.id:
            raise ValueError("A part can't be combined with itself. Pass another one.")
    return list({it.id: it for it in found}.values())


def _other_part(part: Part, other: Part) -> ft.OtherPart:
    """One of them where it is now, seen from the part."""
    other._check_own()
    place = other._placing.then(part._placing.undone).written()
    return ft.OtherPart(part=other.id, place=place)


class Combine(Step[ft.Combine]):
    """Parts that are used on another one. See `Part.combine`."""

    @property
    def operation(self) -> Combining:
        return self.data.operation

    @operation.setter
    def operation(self, operation: Combining) -> None:
        self._check_here()
        if operation not in format.CALLED_COMBINING:
            message = 'The operation has to be "join", "cut" or "intersect"'
            raise ValueError(f'{message}, not "{operation}".')
        self.data.operation = operation
        if operation != "join":
            self.data.keep_lines = False

    @property
    def parts(self) -> list[Part]:
        """The parts that are used, in order. Change them with `use`."""
        return [self._model.parts[it.part] for it in self.data.others]

    def use(self, others: "Part | Iterable[Part]") -> None:
        """Use these parts instead. Those that it had already stay where they are on the
        part, and new ones are used where they are now."""
        self._check_here()
        part = self._model.parts[self.data.part]
        now = {it.part: it for it in self.data.others}
        found = _others(part, others)
        self._model._keep_places(self._home)
        chosen = [now.get(it.id) or _other_part(part, it) for it in found]
        self._change({"others": chosen})

    def _change(self, chosen: dict[str, object]) -> None:
        """Change it, with the names of what it brought and the places of what it no
        longer uses up."""
        home, file = self._home, self._model.file
        were, was = removing.whereabouts(home), self.data.model_copy()
        for field, value in chosen.items():
            setattr(self.data, field, value)
        steps = format.all_steps(home, format.homes_of(file))
        let_names_follow(home, was, self.data, steps)
        removing.bring_back(home, were)

    def place_again(self) -> None:
        """Use the parts where they are now. Only for parts that are kept, as others
        aren't anywhere else."""
        self._check_here()
        if not self.data.keep:
            raise ValueError("Only parts that are kept can be somewhere else since.")
        part = self._model.parts[self.data.part]
        self.data.others = [
            it
            if (other := self._model.parts[it.part]).used_by
            else _other_part(part, other)
            for it in self.data.others
        ]

    @property
    def keep(self) -> bool:
        """Whether the parts that it uses stay parts of their own too. That changes what
        their faces are called on this part. Later steps and joints follow."""
        return self.data.keep

    @keep.setter
    def keep(self, keep: bool) -> None:
        self._check_here()
        self._model._keep_places(self._home)
        self._change({"keep": _yes(keep)})

    @property
    def keep_lines(self) -> bool:
        """Whether the lines stay where a join meets the part, between flush faces."""
        return self.data.keep_lines

    @keep_lines.setter
    def keep_lines(self, keep_lines: bool) -> None:
        self._check_here()
        if _yes(keep_lines) and self.data.operation != "join":
            raise ValueError("Only a join has lines to keep.")
        self.data.keep_lines = keep_lines

    def called(self, thing: "str | Face | Edge") -> str:
        """What a face or edge of a part that it uses is called on this one. That is the
        same, unless the part is kept: then `peg/top` is `combine-1/from(peg/top)`."""
        name = _name(self._home, thing)
        if not self.data.keep:
            return name
        # Each face that is in it: `peg/l1 & peg/top[near peg/l2]` has three.
        return re.sub(
            r"[^&,\[\]\s/]+/[^&,\[\]]*[^&,\[\]\s]",
            lambda found: format.from_other(self.id, found[0]),
            name,
        )


class Import(Step[ft.Import]):
    """A solid from another CAD program. See `Model.import_file`."""

    @property
    def file(self) -> str:
        """What the file is called in the folder `imports`."""
        return self.data.file

    @property
    def solid(self) -> str:
        """What it is called in the file. Set this to use another solid of it."""
        return self.data.solid

    @solid.setter
    def solid(self, solid: str) -> None:
        from everydaycad.importing import READER

        self._check_here()
        if solid not in (there := self.solids):
            message = f'There is no "{solid}" in this file. There is: '
            raise NotFound(f"{message}{', '.join(there)}.")
        contents = READER.contents(self.file, self._model._import_files)
        before, now = contents.solid(self.data.solid), contents.solid(solid)
        self.data.solid = solid
        self._model._flag_elsewhere(self._home, self.data, before, now)

    @property
    def solids(self) -> list[str]:
        """What every solid in the file is called."""
        from everydaycad.importing import READER

        contents = READER.contents(self.file, self._model._import_files)
        return [it.solid for it in contents.solids]

    @property
    def is_missing(self) -> bool:
        """Whether the file isn't in the folder `imports`. Put it back there, or use
        `Model.update_import`."""
        return self._model._import_files.stamp(self.file) is None


class Mesh(Step[ft.Mesh]):
    """All that is in an STL or OBJ file. See `Model.import_file`."""

    @property
    def file(self) -> str:
        """What the file is called in the folder `imports`."""
        return self.data.file

    @property
    def unit(self) -> "MeshUnit":
        """What one unit in the file stands for."""
        return self.data.unit

    @unit.setter
    def unit(self, unit: "MeshUnit") -> None:
        self._check_here()
        _check_unit(unit)
        from everydaycad.importing import MESH_READER

        with suppress(imports.NotImported):  # Then that is a problem already.
            files = self._model._import_files
            _check_big(MESH_READER.contents(self.file, files), unit)
        self.data.unit = unit

    @property
    def is_missing(self) -> bool:
        """Whether the file isn't in the folder `imports`. Put it back there, or use
        `Model.update_import`."""
        return self._model._import_files.stamp(self.file) is None


def _check_unit(unit: str) -> None:
    if unit not in MESH_UNITS:
        raise ValueError(f'The unit is {_units()}, not "{unit}".')


def _check_big(contents: "MeshContents", unit: "MeshUnit") -> None:
    """With the wrong unit, a part can be so big or small that nothing works on it."""
    from everydaycad.linework import LARGEST, SMALLEST

    size = max(contents.in_unit(unit).size)
    if not SMALLEST <= size <= LARGEST:
        message = f'With unit="{unit}" it would be {size:g} mm big, and it has to be '
        limits = f"between {SMALLEST:g} mm and {LARGEST / 1e6:g} km"
        raise ValueError(f"{message}{limits}. Pass another unit.")


def _units() -> str:
    *most, last = (f'"{it}"' for it in MESH_UNITS)
    return f"{', '.join(most)} or {last}"


def _lost_original(step: ft.Insert) -> str:
    return (
        f'The part that "{step.id}" is a copy of, "{step.original}", isn\'t in this '
        "file any more. Set `original` of that step to another part."
    )


class Insert(Step[ft.Insert]):
    """A copy that follows a part. See `Model.insert_part`."""

    @property
    def original(self) -> Part:
        """The part that it is a copy of. Set this to make it a copy of another one.
        What you built on its faces goes by the steps of the original, so that has a
        problem then. A part that needs this copy itself is refused."""
        if self.data.original not in self._model.parts:
            raise ValueError(_lost_original(self.data))
        return self._model.parts[self.data.original]

    @original.setter
    def original(self, original: "Part | str") -> None:
        self._check_here()
        part = self._model.parts[original] if isinstance(original, str) else original
        self._model._check_original(part)
        if self.data.array is not None:
            message = f'"{self.data.array}" says what this is a copy of. Change that '
            raise ValueError(f"{message}array, or skip this copy and insert another.")
        if wrong := why_not_copy(self._model.file, self.id, part.id):
            raise ValueError(wrong)
        if self.data.across is None:
            self.data.original = part.id
        else:
            _mirror_image(self._model, self._home, self.data, part.id, self.data.across)

    @property
    def across(self) -> str | None:
        """What it is mirrored across, for a copy that `Part.mirrored_copy` made. Set it
        to mirror across another face, plane or UCS. That puts it on the other side of
        that, as things are now."""
        return self.data.across

    @across.setter
    def across(self, across: "Flat") -> None:
        self._check_here()
        if self.data.across is None:
            message = "This copy isn't mirrored. Make one that is with mirrored_copy on"
            raise ValueError(f"{message} the original.")
        on = _name(self._home, across)
        _mirror_image(self._model, self._home, self.data, self.data.original, on)


def _mirror_image(
    model: Model, home: ft.EcadDocument, step: ft.Insert, original: str, across: str
) -> None:
    """Make a copy the mirror image of a part, on the other side of `across` as things
    are now. Changes nothing if that can't be."""
    if all(part.id != original for part in home.parts):
        message = f'Part "{original}" is in another document. A mirror image needs its '
        message += "original beside it, so put a copy of that part in this document "
        raise ValueError(f"{message}with insert_part, and use that.")
    was = step.original, step.across
    model._keep_places(home)
    step.original, step.across = original, across
    try:
        _check_repeated(home, step)
        built = model.rebuild()
        if (flip := built.flips.get(step.id)) is None:
            here = f"documents/{home.id}/steps/{step.id}"
            found = (it for it in built.problems if it.where.startswith(here))
            wrong = next(found, None) or next(iter(built.problems))
            raise ValueError(wrong.message)
    except ValueError:
        step.original, step.across = was
        raise
    # It is flipped where the original was drawn, and has the place that puts it on the
    # other side of where that is now.
    places = {part.id: Placing.of(part.place) for part in home.parts}
    places |= in_wholes(home, places)
    maker = across.partition("/")[0]
    owner = next((it.part for it in home.steps if it.id == maker), None)
    at = places.get(owner or "", DRAWN)
    there = at.undone.then(flip).then(at)
    [part] = [it for it in home.parts if it.id == step.part]
    part.place = flip.then(places[original]).then(there).written()


def _skips(copies: "Iterable[int | str]") -> list[int | str] | None:
    return removing.in_order({*copies}) or None


def _steps_to_repeat(model: Model, what: object) -> list[str]:
    is_one = isinstance(what, str | Part) or hasattr(what, "data")
    several: object = [what] if is_one else what
    assert isinstance(several, Iterable)
    found: list[str] = []
    for it in several:
        if isinstance(it, Part):
            message = "A part repeats its own steps. To repeat whole parts, use "
            raise TypeError(f"{message}model.array_line and so on.")
        step = model.steps[it] if isinstance(it, str) else it
        if step._model is not model:
            raise ValueError(f'Step "{step.id}" isn\'t in this model.')
        step._check_here()
        if step.id not in found:
            found.append(step.id)
    if not found:
        raise ValueError("Say which steps to repeat.")
    return found


def _steps_to_mirror(model: Model, what: object) -> list[str]:
    if isinstance(what, Part):
        message = "This mirrors steps of the part. Leave it out to mirror all of it, or"
        raise TypeError(f"{message} use the mirror method of the other part.")
    return _steps_to_repeat(model, what)


def _check_repeated(
    home: ft.EcadDocument, array: ft.Array | ft.Mirror | ft.Insert
) -> None:
    """Refuse what `check` would find fault with, before anything changes."""
    trial = home.model_copy()
    trial.steps = [step for step in home.steps if step.id != array.id]
    place = next(
        (at for at, it in enumerate(home.steps) if it.id == array.id), len(trial.steps)
    )
    trial.steps.insert(place, array)
    here = f"documents/{home.id}/steps/{array.id}/"
    for problem in format.check_document(trial):
        if f"{problem.where}/".startswith(here):
            raise ValueError(problem.message)


class Array(Step[ft.Array]):
    """Something that is repeated. See `Part.array_line`, and the other `array_...`
    methods of a part and of the model."""

    @property
    def repeats(self) -> "list[AnyStep | Part]":
        """The steps, or the whole parts, with the arrays among them."""
        model = self._model
        steps = [model.steps[id] for id in self.data.repeats or ()]
        return [*(model.parts[id] for id in self.data.parts or ()), *steps]

    def use(
        self, what: "AnyStep | Part | str | Iterable[AnyStep | Part | str]"
    ) -> None:
        """Repeat these instead."""
        self._check_here()
        if self.data.part is not None:
            self._change(repeats=_steps_to_repeat(self._model, what))
            return
        found = self._model._repeated_parts(what)
        self._change(
            repeats=[it.id for it in found if isinstance(it, Array)] or None,
            parts=[it.id for it in found if isinstance(it, Part)] or None,
        )

    def _change(self, **fields: object) -> None:
        self._check_here()
        old = {name: getattr(self.data, name) for name in fields}
        made = _make(ft.Array, **{**self.data.model_dump(warnings=False), **fields})
        _check_repeated(self._home, made)
        for name in old:
            setattr(self.data, name, getattr(made, name))
        if self.data.part is None:
            self._model.rebuild()

    def _set(self, **fields: object) -> None:
        shape = self.data.shape.model_dump(warnings=False)
        for name in fields:
            if name not in shape:
                message = f'"{self.id}" goes by a {shape["kind"]}, so it has no {name}.'
                raise ValueError(message)
        self._change(shape={**shape, **fields})

    @property
    def count(self) -> Size | None:
        """How many there are, with the original, as the file has it. None if it goes by
        a distance or by points."""
        return getattr(self.data.shape, "count", None)

    @count.setter
    def count(self, count: Size) -> None:
        if self.data.shape.kind in {"circle", "curve"}:
            self._set(count=count, distance=None)
        else:
            self._set(count=count)

    @property
    def distance(self) -> Size | None:
        """How far it is from one to the next."""
        return getattr(self.data.shape, "distance", None)

    @distance.setter
    def distance(self, distance: Size) -> None:
        if self.data.shape.kind in {"circle", "curve"}:
            self._set(distance=distance, count=None)
        else:
            self._set(distance=distance)

    @property
    def angle(self) -> Size | None:
        """How far around the last one is, or for a transform each one. With `both_ways`
        it is from end to end."""
        return getattr(self.data.shape, "angle", None)

    @angle.setter
    def angle(self, angle: Size | None) -> None:
        self._set(angle=angle)

    @property
    def by(self) -> tuple[Size, Size, Size] | None:
        """How far it is from one to the next along X, Y and Z."""
        return getattr(self.data.shape, "by", None)

    @by.setter
    def by(self, by: tuple[Size, Size, Size]) -> None:
        if self.data.shape.kind == "line":
            self._set(by=by, axis=None, distance=None, reverse=False)
        else:
            self._set(by=by)

    @property
    def reverse(self) -> bool:
        """Whether it goes the opposite way. With `both_ways` it makes no difference."""
        return getattr(self.data.shape, "reverse", False)

    @reverse.setter
    def reverse(self, reverse: bool) -> None:
        self._set(reverse=_yes(reverse))

    @property
    def to_last(self) -> bool:
        """Whether a line's distance is how far the last one is from the original, or
        with `both_ways` how long the whole row is."""
        return getattr(self.data.shape, "to_last", False)

    @to_last.setter
    def to_last(self, to_last: bool) -> None:
        self._set(to_last=_yes(to_last))

    @property
    def both_ways(self) -> bool:
        """Whether the original is the middle one, for a line, or a circle with an
        angle. The count then has to be odd."""
        return getattr(self.data.shape, "both_ways", False)

    @both_ways.setter
    def both_ways(self, both_ways: bool) -> None:
        self._set(both_ways=_yes(both_ways))

    @property
    def align(self) -> bool:
        """Whether copies turn the way a curve does."""
        return getattr(self.data.shape, "align", False)

    @align.setter
    def align(self, align: bool) -> None:
        self._set(align=_yes(align))

    def go_along(
        self, along: "Straight | Alongs", distance: Size | None = None
    ) -> None:
        """Send a line along another axis or edge, or a curve along another path, which
        are given as for `array_line` and `array_curve`. Without a `distance` it keeps
        the one that it has."""
        self._check_here()
        if self.data.shape.kind == "curve":
            path = _sweep_path(self._model, self._home, along, False)  # pyrefly: ignore
            assert isinstance(path, ft.AlongPath)
            fields: dict[str, object] = {"path": path.items}
            if distance is not None:
                fields |= {"distance": distance, "count": None}
            self._set(**fields)
            return
        if self.data.shape.kind != "line":
            raise ValueError(
                f'"{self.id}" goes by a {self.data.shape.kind}, not along.'
            )
        far = self.distance if distance is None else distance
        self._set(axis=_name(self._home, along), distance=far, by=None)  # pyrefly: ignore

    def go_around(self, around: "Straight") -> None:
        """Turn a circle or a transform around another axis, edge or round face."""
        if self.data.shape.kind == "line":
            raise ValueError(f'"{self.id}" goes along a line. Use go_along.')
        self._set(axis=_name(self._home, around))

    def start_at(self, first: str) -> None:
        """Say which point of the sketch the original is at."""
        self._set(first=first)

    @property
    def copies(self) -> list[int | str]:
        """The numbers of all copies that are there, or the ids of their points. The
        original is number 1, and isn't in here."""
        found = self._model.rebuild().arrays.get(self.id)
        if found is None:
            return []
        gone = {str(it) for it in self.data.skip or ()}
        every = [it.id for it in found.copies if it.id not in gone]
        return [int(it) if it.isdecimal() else it for it in every]

    @property
    def skipped(self) -> list[int | str]:
        """The copies that are left out."""
        return [*(self.data.skip or ())]

    def skip(self, *copies: int | str) -> None:
        """Leave out copies, by their numbers or the ids of their points. The others
        keep theirs."""
        self._change(skip=_skips({*self.skipped, *copies}))

    def bring_back(self, *copies: int | str) -> None:
        """Bring copies back that were left out. Without numbers, all of them."""
        left = {*self.skipped} - {*copies} if copies else set[int | str]()
        self._change(skip=_skips(left))

    def parts_of(self, copy: int | str) -> list[Part]:
        """The parts that are one copy, for an array of whole parts."""
        self._model.rebuild()
        return [
            self._model.parts[step.part]
            for step in self._home.steps
            if isinstance(step, ft.Insert)
            and step.array == self.id
            and step.number == copy
        ]

    def called(self, thing: "str | Face | Edge", copy: int | str) -> str:
        """What a face or edge on the original is called on a copy: `peg/top` is
        `row/3(peg/top)` on number 3. In an array of whole parts, use `Part.called` of
        the copy."""
        if self.data.part is None:
            message = "Each copy is a part here. Use Part.called of that part, such as "
            raise ValueError(f'{message}parts_of({copy})[0].called("...").')
        name = _name(self._home, thing)
        steps = {step.id: step for step in self._home.steps}
        inside = repeating.closure(steps, self.data)
        found = repeating.renamed(name, inside, self.id, str(copy))
        if found is None:
            message = f'"{name}" isn\'t on anything that "{self.id}" repeats, so there '
            raise ValueError(f"{message}are no copies of it.")
        if copy not in (there := self.copies):
            message = f'"{self.id}" has no copy {copy}. It has: '
            raise ValueError(f"{message}{', '.join(map(str, there)) or 'none'}.")
        order = format.all_steps(self._home, format.homes_of(self._model.file))
        return format.in_order(found, order)


class Mirror(Step[ft.Mirror]):
    """The other half of a part, or steps of it on the other side as well. See
    `Part.mirror`."""

    @property
    def across(self) -> str:
        """The name of what it is mirrored across. Set it to mirror across another face,
        plane or UCS."""
        return self.data.across

    @across.setter
    def across(self, across: "Flat") -> None:
        self._change(across=_name(self._home, across))

    @property
    def repeats(self) -> "list[AnyStep]":
        """The steps that it mirrors. Empty if it mirrors the whole part."""
        return [self._model.steps[id] for id in self.data.repeats or ()]

    def use(self, what: "AnyStep | str | Iterable[AnyStep | str] | None") -> None:
        """Mirror these steps instead, or with None the whole part."""
        self._change(
            repeats=None if what is None else _steps_to_mirror(self._model, what)
        )

    def _change(self, **fields: object) -> None:
        self._check_here()
        made = _make(ft.Mirror, **{**self.data.model_dump(warnings=False), **fields})
        _check_repeated(self._home, made)
        for name in fields:
            setattr(self.data, name, getattr(made, name))

    def called(self, thing: "str | Face | Edge") -> str:
        """What a face or edge on the original is called on the other side: `peg/top` is
        `mirror-1/2(peg/top)` there."""
        name = _name(self._home, thing)
        steps = {step.id: step for step in self._home.steps}
        inside = repeating.closure(steps, self.data)
        found = repeating.renamed(name, inside, self.id, repeating.MIRRORED)
        if found is None:
            message = f'"{name}" isn\'t on anything that "{self.id}" mirrors, so there '
            raise ValueError(f"{message}is no other one.")
        order = format.all_steps(self._home, format.homes_of(self._model.file))
        return format.in_order(found, order)


@dataclass(frozen=True)
class Area:
    """An area that the lines of a sketch close off."""

    around: list[str]
    """Its name: the shapes around its outside, in order. A minus sign means that the
    area is on the right of a line, or outside a circle."""
    size: float
    """In square mm, without what is cut out of it by outlines inside it."""
    problem: str | None = None
    """Why it can't be used, if it can't."""


type AreaName = Area | Sequence[str]


@dataclass(frozen=True)
class Rectangle:
    """The ids of what a rectangle added."""

    bottom_line: str
    right_line: str
    top_line: str
    left_line: str
    width_id: str
    height_id: str
    corners: list[str]
    """Its points, counter-clockwise from the lower left one. After an extrude, each is
    also the name of an upright edge, such as `plate/p1`."""


@dataclass(frozen=True)
class Circle:
    """The ids of what a circle added."""

    circle_id: str
    diameter_id: str
    center: str


@dataclass(frozen=True)
class Arc:
    """The ids of what an arc added."""

    arc_id: str
    start: str
    end: str
    center: str
    radius_id: str


@dataclass(frozen=True)
class Conic:
    """The ids of what a conic curve added."""

    conic_id: str
    start: str
    end: str
    corner: str
    """The point that it leaves both of its ends towards."""


@dataclass(frozen=True)
class Polygon:
    """The ids of what a polygon added."""

    lines: list[str]
    """Its sides, counter-clockwise from the bottom one."""
    center: str
    size_id: str
    """The dimension that holds `side` or `across`."""


@dataclass(frozen=True)
class Slot:
    """The ids of what a slot added."""

    right_line: str
    """The side on your right, going from start to end."""
    left_line: str
    start_arc: str
    end_arc: str
    width_id: str


type Way = tuple[float, float]
type PointType = Literal["corner", "automatic", "symmetric", "smooth", "free"]


@dataclass(frozen=True)
class PathPoint:
    """A point of a path that curves go through. A plain corner is just (x, y).

    A handle is how far the curve reaches out from the point: `ahead` is the one towards
    the next point, and `behind` the one towards the point before. The types are those
    in the app:

    - "automatic" works out both by itself, so it takes neither.
    - "symmetric" has them in line and equally long, so it only takes `ahead`.
    - "smooth" has them in line, each with its own length.
    - "free" lets each go its own way. Leave one out for none.
    """

    x: Size
    y: Size
    type: PointType = "symmetric"
    ahead: Way | None = None
    behind: Way | None = None

    def handles(self) -> tuple[Way | None, Way | None]:
        """The one behind and the one ahead, once they fit the type."""
        where = f"The {self.type} point at ({self.x}, {self.y})"
        ahead, behind = self.ahead, self.behind
        match self.type:
            case "corner" | "automatic":
                if ahead or behind:
                    raise ValueError(f"{where} can't have handles.")
            case "symmetric":
                if ahead is None or behind is not None:
                    message = f"{where} needs a handle ahead, and none behind."
                    raise ValueError(f"{message} That one follows.")
                behind = (-ahead[0], -ahead[1])
            case "smooth":
                if ahead is None or behind is None:
                    raise ValueError(f"{where} needs a handle ahead and one behind.")
                turn = ahead[0] * behind[1] - ahead[1] * behind[0]
                along = ahead[0] * behind[0] + ahead[1] * behind[1]
                if along >= 0 or abs(turn) > 1e-6 * -along:
                    message = f"The handles of {where[0].lower()}{where[1:]}"
                    raise ValueError(f"{message} have to point opposite ways.")
            case "free":
                pass
        return behind, ahead


@dataclass(frozen=True)
class DrawnPath:
    """The ids of what a path added, or went through, in order."""

    points: list[str]
    shapes: list[str]
    """Its lines and curves, from each point to the next."""


@dataclass(frozen=True)
class Trimmed:
    """The ids of what a trim left, added and took along."""

    shapes: list[str]
    """What is left of the shape: one, or two if the piece was in the middle."""
    ends: list[str]
    """The new end points."""
    constraints: list[str]
    """What holds those ends to what they were cut against. An end that was cut against
    a curve has none, as nothing can be held to a curve yet."""
    lost: list[str]
    """The constraints and dimensions that went too, as they aren't true any more."""
    moved: list[str]
    """The planes, axes, points and UCSs that moved along, with all that is on them. A
    plane that leans from this line counts from its start, so it goes to the new one.
    What goes by the middle of the line goes to the new middle. What used an end point
    that went with the piece has lost its place, and is in `model.problems`."""


@dataclass(frozen=True)
class Duplicated:
    """What `Document.duplicate_parts` made. Each copy goes by the id or the name of its
    original: `copies.parts["hammer"]`."""

    parts: Lookup[Part]
    steps: "Lookup[AnyStep]"
    joints: Lookup[Joint]
    relationships: "Lookup[Relationship]"
    rigid_groups: "Lookup[RigidGroup]"
    """Those that the copies have to themselves. Copies that were put in the original
    group are in the `parts` of that."""
    left_out: dict[str, str]
    """The relationships that a copy couldn't have where it is, by id, each with why."""


@dataclass(frozen=True)
class Removed:
    """The ids of what went, and what that did to the rest."""

    steps: list[str]
    parts: list[str]
    joints: list[str]
    rigid_groups: list[str]
    """Those with fewer than two parts left. Others only lost the parts that went."""
    back: list[str]
    """Parts that a combine had used up, and that are parts of their own again."""
    freed: list[str]
    """Sketches, planes and so on that were in a part that went. Other parts use them,
    so they stayed, and aren't in a part any more."""
    moved: list[str]
    """Sketches, planes, axes, points and UCSs that are somewhere else now."""
    reshaped: list[str]
    """Other parts that have another shape now, such as one with an extrude that goes
    up to a face that moved."""
    broken: list[Problem]
    """What is wrong now and wasn't before. It is in `model.problems` too."""


@dataclass(frozen=True)
class Updated:
    """What a newer version of an imported file did. All of these are ids."""

    parts: list[str]
    """Those that came from the old file, and now have the shape in the new one."""
    added: list[str]
    """New parts, for solids that the old file didn't have."""
    lost: list[str]
    """Parts whose solid isn't in the new file. Set `Import.solid`, or remove them."""
    moved: list[str]
    """Sketches, planes, axes, points and UCSs that are somewhere else now."""
    reshaped: list[str]
    """Other parts that have another shape now."""
    broken: list[Problem]
    """What is wrong now and wasn't before, such as a sketch on a face that is gone. It
    is in `model.problems` too."""


@dataclass(frozen=True)
class Edited:
    """What a change to the lines of a sketch left, and what it did to the rest."""

    shapes: list[str]
    """The ids of what the line, arc or curve is now. Empty after `remove_items`."""
    point: str | None
    """The id of the point that `split` added, or that `join` or `separate` left."""
    lost: list[str]
    """The constraints and dimensions that went too, as they aren't true any more."""
    moved: list[str]
    """Sketches, planes, axes, points and UCSs that are somewhere else now, such as a
    plane at the middle of a line that is shorter now."""
    reshaped: list[str]
    """Other parts that have another shape now, such as one with an extrude that goes
    up to a face that moved."""
    broken: list[Problem]
    """What is wrong now and wasn't before, such as a plane on a line that is gone. It
    is in `model.problems` too."""


@dataclass(frozen=True)
class ImportedDrawing:
    """What came in from a DXF or SVG file."""

    name: str
    """What the drawing is called in its sketch."""
    shapes: list[str]
    """The ids of its lines, arcs, circles, curves and conics."""
    size: tuple[float, float]
    """How wide and high it is, in mm."""
    left_out: list[str]
    """What a sketch can't hold, and what else there is to know. Each also gave a
    warning."""


type Drawn = str | Rectangle | Circle | Arc | Conic | Polygon | Slot | DrawnPath
"""What can be moved: an id, or what a method such as `rectangle` gave back."""


def _complex(place: "Place") -> dict[str, complex]:
    return {id: complex(*at) for id, at in place.points.items()}


def _ids_in(drawn: Drawn) -> list[str]:
    match drawn:
        case str():
            return [drawn]
        case Rectangle():
            return [
                drawn.bottom_line,
                drawn.right_line,
                drawn.top_line,
                drawn.left_line,
            ]
        case Circle():
            return [drawn.circle_id]
        case Arc():
            return [drawn.arc_id]
        case Conic():
            return [drawn.conic_id]
        case Polygon():
            return [*drawn.lines, drawn.center]
        case Slot():
            return [
                drawn.right_line,
                drawn.left_line,
                drawn.start_arc,
                drawn.end_arc,
            ]
        case DrawnPath():
            return [*drawn.shapes, *drawn.points]


def _each(things: Drawn | Iterable[Drawn]) -> tuple[list[Drawn], bool]:
    """These as a list, and whether it was just one."""
    match things:
        case str() | Rectangle() | Circle() | Arc() | Conic():
            return [things], True
        case Polygon() | Slot() | DrawnPath():
            return [things], True
        case _:
            return list(things), False


def _all_ids(things: Drawn | Iterable[Drawn]) -> list[str]:
    return list(dict.fromkeys(id for it in _each(things)[0] for id in _ids_in(it)))


def _with_ids[T: Drawn](drawn: T, ids: Mapping[str, str]) -> T:
    """The same, about its copy. What wasn't copied is left empty."""
    if isinstance(drawn, str):
        return cast("T", ids[drawn])
    fields = {
        name: ids.get(value, "")
        if isinstance(value, str)
        else [ids.get(id, "") for id in value]
        for name, value in vars(drawn).items()
    }
    return replace(drawn, **fields)


def _check_width(width: float) -> None:
    if not width > 0:
        raise ValueError(f"width has to be more than 0, not {width}.")


def _made_picture(**fields: Any) -> ft.Picture:
    size, at = fields["size"], fields["at"]
    if not all(map(math.isfinite, (*size, *at, fields["turn"]))):
        raise ValueError("A picture needs ordinary numbers, and not inf or nan.")
    if min(size) <= 0:
        raise ValueError("The picture would get too small to see.")
    return _make(ft.Picture, **fields)


def _check_rho(rho: Size, model: Model) -> None:
    is_text = isinstance(rho, str)
    value = Formulas(model.file.variables).number(rho) if is_text else float(rho)
    if not 0.01 <= value <= 0.99:
        raise ValueError(f"rho has to be from 0.01 to 0.99, not {rho}.")


def _many_ids[**P, R](draw: Callable[P, R]) -> Callable[P, R]:
    """For a method of `Sketch` that adds many things. Looking through the whole file
    for each new id would make scripts for big models slow."""

    @wraps(draw)
    def drawing(*args: P.args, **kwargs: P.kwargs) -> R:
        sketch = args[0]
        assert isinstance(sketch, Sketch)
        sketch._check_here()
        sketch._keep_sides()
        sketch._ids = format.item_ids(sketch._model.file, sketch.data)
        try:
            return draw(*args, **kwargs)
        finally:
            sketch._ids = None

    return drawing


class Sketch(Step[ft.Sketch]):
    """One sketch of a model."""

    _ids: Callable[[str], str] | None = None
    """Hands out ids while something is being drawn."""

    @property
    def on(self) -> str:
        return self.data.on

    def line_name(self, shape: str) -> str:
        """The name of one of its lines, arcs, circles or curves, by its id or name, to
        build a plane, axis, point or UCS on, or to tie a later sketch to."""
        return f"{self.id}/{self.shape(shape).id}"

    def point_name(self, point: str) -> str:
        """The name of one of its points, by its id, to build a plane, axis, point or
        UCS on, or to tie a later sketch to."""
        points = [each.id for each in self.data.points]
        if point not in points:
            message = f'Sketch "{self.id}" has no point "{point}".'
            raise NotFound(f"{message} {instead(point, points)}")
        return f"{self.id}/{point}"

    def side_lines(self, face: "Faced") -> list[str]:
        """The names of the lines where a cylinder or cone curves out of sight, as seen
        straight onto this sketch, such as `head/o1[side x]` and `head/o1[side -x]`.
        There is no edge there, but constraints, dimensions and `project` take them like
        one, and they follow the part.

        The word after `side` is which way from the axis it is, by the axes of the
        document. Empty if the sketch looks along the axis, or if that side was cut
        away. It goes by how the part is where this sketch is made, without what comes
        after it."""
        from everydaycad.shapes import NameLost, find_face
        from everydaycad.sides import side_names

        self._check_here()
        name = format.with_ids(self._home, _name(self._home, face))
        built = self._built_until_here()
        if self.id not in built.places:
            raise ValueError("The plane of this sketch has a problem. Fix that first.")
        try:
            found = find_face(name, built.parts.values())
        except NameLost as error:
            raise NotFound(str(error)) from error
        return side_names(built.places[self.id].plane, found, name)

    def quarters(self, edge: "Edged") -> list[str]:
        """The names of the four parts of a circle or ellipse that is tilted, as seen
        from this sketch, for `project`: `sketch.project(sketch.quarters(edge))`. It is
        an ellipse then, and each part is a conic. They meet where the ellipse is widest
        and narrowest, and go on smoothly there. A circle of an earlier sketch goes by
        its `line_name`.

        In a name such as `peg/o1 & peg/top[quarter x and z]`, the words say which way
        from the middle that part is, by the axes of the document. Raises `SketchError`
        for anything that isn't a tilted circle or ellipse."""
        from everydaycad.places import all_of
        from everydaycad.quarters import TILTED, quarter_names
        from everydaycad.relations import SketchError

        self._check_here()
        name = format.with_ids(self._home, _one_edge(self._home, edge))
        plane, found = self._edge_until_here(name)
        if all_of(plane, found) != TILTED:
            message = f"Seen from this sketch, {name} isn't a tilted circle or ellipse"
            raise SketchError(f"{message}. Pass it to project as it is.")
        return quarter_names(plane, found, name)

    def _edge_until_here(self, name: str) -> tuple["ExactPlane", "ExactEdge"]:
        """The plane of this sketch, and an edge or a line of an earlier sketch as it is
        where this one is made."""
        from everydaycad.rebuild import edge_drawn
        from everydaycad.relations import SketchError
        from everydaycad.shapes import NameLost, find_edge

        built = self._built_until_here()
        if self.id not in built.places:
            raise ValueError("The plane of this sketch has a problem. Fix that first.")
        plane = built.places[self.id].plane
        id, _, item = name.partition("/")
        steps = [step.id for step in self._home.steps]
        source = next((it for it in self._home.steps if it.id == id), None)
        if not isinstance(source, ft.Sketch):
            try:
                return plane, find_edge(name, built.parts.values())[0]
            except NameLost as error:
                raise NotFound(str(error)) from error
        if steps.index(id) >= steps.index(self.id):
            message = f'"{name}" is made after this sketch.'
            raise SketchError(f"{message} Project one that was made before it.")
        if all(shape.id != item for shape in source.shapes):
            shapes = [shape.id for shape in source.shapes]
            message = f'Sketch "{id}" has no shape "{item}".'
            raise NotFound(f"{message} {instead(item, shapes)}")
        if id not in built.sketches:
            raise SketchError(f'Sketch "{id}" has a problem. Fix that first.')
        return plane, edge_drawn(built.sketches[id], item)

    def _built_until_here(self) -> "Rebuild":
        """Every part as it is where this sketch is made. A copy is that of a finished
        part, also if that part is finished further down the list."""
        from everydaycad.memory import Memory
        from everydaycad.rebuild import Rebuild, rebuild

        model = self._model
        model.rebuild()  # Arrays get their copies.
        try:
            file, found = format.parse(format.to_text(model.file))
        except FormatError as error:
            return Rebuild(problems=list(error.problems))
        model._memory = model._memory or Memory()
        return rebuild(
            file,
            memory=model._memory,
            found=found,
            imports=model._import_files,
            only=(self._home.id, self.id),
        )

    def put_on(self, on: Flat) -> None:
        """Move the sketch to another plane or face, such as `plate.top`. If its face is
        lost, the problem's `choices` are the names there are to pick from."""
        self._check_here()
        on = _name(self._home, on)
        self.data.on = _make(ft.Sketch, **{**self.data.model_dump(), "on": on}).on

    # A picture to draw over

    @property
    def picture(self) -> ft.Picture | None:
        """The picture behind the sketch: its `file`, the place of its middle `at`, its
        `size`, `turn` and `fade`."""
        return self.data.picture

    @property
    def picture_is_missing(self) -> bool:
        """Whether the sketch has a picture that isn't in the folder called `pictures`.
        Everything else still works. Use `trace` to pick it again."""
        picture = self.data.picture
        if picture is None or picture.file in self._model._pictures:
            return False
        return self._model._find_picture(picture.file) is None

    def trace(
        self,
        picture: str | Path,
        width: float | None = None,
        *,
        at: tuple[float, float] | None = None,
        turn: float | None = None,
        fade: float | None = None,
    ) -> ft.Picture:
        """Put a picture behind the sketch, to draw over. A sketch has one at most.

        `width` is how wide the picture is, in mm, and its height follows. `at` is where
        its middle goes, `turn` is in degrees counter-clockwise, and `fade` is from 0,
        for a picture that nothing shows through, to 1. Another picture takes the place
        of the one that was there, and what you leave out stays as it was.

        `save` copies it into a folder called `pictures` beside the file. It can be a
        PNG, JPEG or WebP file.
        """
        self._check_here()
        path = Path(picture)
        name, seen = pictures.name_for(path.name, data := pictures.load(path))
        was = self.data.picture
        if width is None:
            if was is None:
                raise ValueError("Say how wide the picture is, in mm.")
            width = was.size[0]
        _check_width(width)
        height = round(width * seen.height / seen.width, 6)
        made = _made_picture(
            file=name,
            at=at if at is not None else (was.at if was else (0, 0)),
            size=(width, height),
            turn=turn if turn is not None else was.turn if was else 0,
            fade=fade if fade is not None else was.fade if was else 0.5,
        )
        self._model._pictures[name] = data
        self.data.picture = made
        return made

    def place_picture(
        self,
        *,
        width: float | None = None,
        at: tuple[float, float] | None = None,
        turn: float | None = None,
        fade: float | None = None,
    ) -> ft.Picture:
        """Change the place, size or fade of the picture, as in `trace`. What you leave
        out stays as it was."""
        was = self._picture()
        w, h = was.size
        if width is not None:
            _check_width(width)
        size = was.size if width is None else (width, round(h * width / w, 6))
        self.data.picture = _made_picture(
            file=was.file,
            at=was.at if at is None else at,
            size=size,
            turn=was.turn if turn is None else turn,
            fade=was.fade if fade is None else fade,
        )
        return self.data.picture

    def scale_picture(
        self, a: tuple[float, float], b: tuple[float, float], distance: float
    ) -> ft.Picture:
        """Give the picture its real size. `a` and `b` are two places on it, as it lies
        in the sketch now, that are really `distance` mm apart. `a` stays where it is.
        """
        was = self._picture()
        now = math.dist(a, b)
        if now < 1e-6 or not distance > 0:
            message = "Two different places are needed, and a distance above 0."
            raise ValueError(message)
        by = distance / now
        x, y = (
            round(fixed + (old - fixed) * by, 6)
            for fixed, old in zip(a, was.at, strict=True)
        )
        w, h = (round(size * by, 6) for size in was.size)
        fields = {**was.model_dump(), "at": (x, y), "size": (w, h)}
        self.data.picture = _made_picture(**fields)
        return self.data.picture

    def remove_picture(self) -> None:
        """Take the picture away from the sketch. The file in `pictures` stays, as older
        versions may need it."""
        self._picture()
        self.data.picture = None

    def _picture(self) -> ft.Picture:
        self._check_here()
        if self.data.picture is None:
            message = f'Sketch "{self.id}" has no picture. Add one with trace.'
            raise ValueError(message)
        return self.data.picture

    # Drawings from other programs

    @_many_ids
    def import_file(
        self,
        path: str | Path,
        *,
        unit: Literal["mm", "cm", "m", "in", "ft", "px", "pt"] | None = None,
        width: float | None = None,
        height: float | None = None,
        at: tuple[float, float] | None = None,
    ) -> ImportedDrawing:
        """Bring in the lines of a DXF or SVG file, up to 20 MB and 3000 shapes.

        They become ordinary lines, arcs, circles, curves and conics, and ends that meet
        are joined. All of them are one piece, that moves together and keeps its shape:
        drag, turn, dimension or constrain any of it. `let_go` makes them loose.

        It has the size that the file says. If the file doesn't say, or is wrong, give
        the `unit` of its numbers, or how wide or high the drawing really is, in mm.
        `scale_drawing` does it from any length you know. `at` is where the middle goes.
        Without it, a DXF drawing stays where the file has it, unless that is far away,
        and the middle of an SVG goes to 0, 0.

        What can't come in, such as text and hatches, is in `left_out`, and gives a
        warning. A file that can't be used raises `ValueError` and changes nothing.
        """
        from everydaycad.linework import UNITS, add_lines, read_file

        path = Path(path)
        lines = read_file(path)
        wide, high = lines.size
        given = [it for it in (unit, width, height) if it is not None]
        if len(given) > 1:
            raise ValueError("Give only one of unit, width and height.")
        if width is not None or height is not None:
            size = width if width is not None else height
            real = wide if width is not None else high
            assert size is not None
            _check_width(size)
            if real < 1e-9 * max(wide, high):
                raise ValueError("It has no size that way. Give the other one.")
            scale = size / real
        elif unit is None and lines.unit is None:
            message = f"{path.name} doesn't say how big it is, only that it is"
            message = f"{message} {wide:g} by {high:g} of something. Say what, such as"
            raise ValueError(f'{message} unit="{lines.likely}", or give its width.')
        else:
            scale = UNITS[unit or lines.likely]
        x, y = lines.middle
        if at is not None:
            shift = at[0] - x * scale, at[1] - y * scale
        elif lines.keeps_place:
            shift = 0.0, 0.0
        else:
            shift = -x * scale, -y * scale
        name, shapes = add_lines(self.data, lines, scale, shift, self._new_id)
        for text in lines.warnings:
            warnings.warn(f"{path.name}: {text}", skip_file_prefixes=(HERE,))
        size = round(wide * scale, 6), round(high * scale, 6)
        return ImportedDrawing(name, shapes, size, lines.warnings)

    @property
    def drawings(self) -> Lookup[list[str]]:
        """The drawings that are held as one piece, each with the ids of its shapes."""
        found: dict[str, list[str]] = {}
        for shape in self.data.shapes:
            if shape.drawing is not None:
                found.setdefault(shape.drawing, []).append(shape.id)
        return Lookup("drawing", found, {})

    def let_go(self, drawing: str) -> None:
        """Make all shapes of a drawing loose, so that each can be changed and moved by
        itself."""
        self._check_here()
        self._keep_sides()
        shapes = self.drawings[drawing]
        for shape in self.data.shapes:
            if shape.id in shapes:
                shape.drawing = None

    def scale_drawing(
        self,
        drawing: str,
        a: tuple[float, float],
        b: tuple[float, float],
        distance: float,
    ) -> None:
        """Give a drawing its real size. `a` and `b` are two places on it, as it lies in
        the sketch now, that are really `distance` mm apart. `a` stays where it is.

        If a constraint or dimension holds the size it has now, this raises a
        `SketchError` and changes nothing."""
        from everydaycad.linework import scale_shapes
        from everydaycad.relations import SketchError

        self._check_here()
        self._keep_sides()
        shapes = self.drawings[drawing]
        now = math.dist(a, b)
        if now < 1e-6 or not distance > 0:
            message = "Two different places are needed, and a distance above 0."
            raise ValueError(message)
        before = self.data.model_copy(deep=True)
        scale_shapes(self.data, shapes, distance / now, a)
        if self.data.constraints or self.data.dimensions:
            try:
                self._motion()
            except SketchError:
                self.data.points[:] = before.points
                self.data.shapes[:] = before.shapes
                raise

    @property
    def dimensions(self) -> Lookup[Size]:
        values = {dimension.id: dimension.value for dimension in self.data.dimensions}
        return Lookup(
            "dimension",
            values,
            {},
            "Use dimension to add one, and set_dimension to change it.",
        )

    @property
    def places(self) -> dict[str, tuple[float, float]]:
        """Where each point is now, by its id, with every size and variable as it is.

        `data.points` only has where they were when the sketch was last drawn or moved.
        """
        at = self._motion().start.points
        return {
            it.id: (_tidy(at[it.id][0]), _tidy(at[it.id][1])) for it in self.data.points
        }

    def shape(self, id: str) -> ft.Shape:
        """The line, arc, circle or curve with this id, or the only one of this name."""
        shapes = {shape.id: shape for shape in self.data.shapes}
        if id in shapes:
            return shapes[id]
        named = [shape for shape in shapes.values() if shape.name == id]
        if len(named) == 1:
            return named[0]
        if named:
            ids = ", ".join(shape.id for shape in named)
            message = f'Sketch "{self.id}" has more than one "{id}". Use an id: {ids}.'
            raise NotFound(message)
        message = f'Sketch "{self.id}" has no line, arc, circle, curve or conic "{id}".'
        known = [*shapes, *(it.name for it in shapes.values() if it.name)]
        raise NotFound(f"{message} {instead(id, known)}")

    def rename_shape(self, id: str, name: str | None) -> None:
        """Name a line or circle, and the side it makes. None takes the name away. The
        id stays, so nothing else changes."""
        self._check_here()
        self._keep_sides()
        shape = self.shape(id)
        if name is not None and (wrong := format.shape_name_problem(name)):
            raise ValueError(wrong)
        shape.name = name

    # Its areas. These raise BuildError if the sketch can't be solved.

    @property
    def areas(self) -> list[Area]:
        """Every area that its lines close off, for `areas` in `Part.extrude`. None of
        them overlap: what is inside another outline is an area of its own."""
        found = self._find_areas().areas
        return [Area([*it.around], _tidy(it.size), it.problem) for it in found]

    def area_at(self, at: tuple[Size, Size]) -> Area:
        """The area that this place is in. It is only used to find the area. The step
        that takes it goes by the shapes around it."""
        return self.areas[self._find_areas().at(self._spot(at))]

    def _find_areas(self) -> "SketchAreas":
        self._check_here()
        built = self._model.rebuild()
        if result := built.sketches.get(self.id):
            return result.areas
        problems = [p for p in built.problems if _blocks(p, self._home.id, {self.id})]
        raise BuildError(problems or built.problems)

    def _solved_whole(self) -> "SketchResult":
        """Its lines where solving put them, if nothing at all is wrong with it."""
        self._check_here()
        built = self._model.rebuild()
        here = ["documents", self._home.id, "steps", self.id]
        problems = [p for p in built.problems if p.where.split("/")[:4] == here]
        result = built.sketches.get(self.id)
        if problems or not result:
            raise BuildError(problems or built.problems)
        return result

    def _name_areas(self, areas: Iterable[AreaName]) -> list[ft.Area]:
        named: list[ft.Area] = []
        for area in areas:
            if isinstance(area, str):
                message = "Name an area by the list of shapes around it"
                raise TypeError(f'{message}: areas=[["l1", "l2", "o1"]].')
            around: list[str] = []
            for name in area.around if isinstance(area, Area) else area:
                shape = self.shape(name.removeprefix("-")).id
                around.append(f"-{shape}" if name.startswith("-") else shape)
            named.append(_make(ft.Area, around=around))
        if not named:
            raise ValueError("The list of areas is empty.")
        return named

    def trim(self, shape: str, at: tuple[Size, Size]) -> Trimmed:
        """Delete a piece of a line, arc, circle or curve, between the nearest places
        where something crosses or touches it.

        `at` says which piece: the one nearest to there. The new ends stay on what they
        were cut against, and nothing else in the sketch moves. Raises `SketchError` if
        nothing crosses the shape, or if it can't be done without moving the rest or
        quietly changing what a solid is built on. Then nothing changes.
        """
        from everydaycad.relations import SketchError
        from everydaycad.trim import NewIds, as_areas, trim

        self._check_here()
        self._keep_sides()
        old = self.shape(shape)

        letters = {"line": "l", "arc": "a", "circle": "a", "curve": "s", "conic": "k"}
        letter = letters[old.kind]
        new_id = format.item_ids(self._model.file, self.data)
        ids = NewIds(
            (new_id("p"), new_id("p"), new_id("p"), new_id("p")),
            new_id(letter),
            (new_id("c"), new_id("c"), new_id("c"), new_id("c")),
        )
        steps = {
            id: made
            for step in self._home.steps
            for id, made in _made_from(step, self.id)
            if made.areas
        }
        picks = {
            id: [area.around for area in step.areas or []] for id, step in steps.items()
        }
        line, home = f"{self.id}/{old.id}", self._home.steps
        leaning = {step.id for step in home if format.leans_on(step, line)}
        halfway = {step.id for step in home if format.goes_by_middle(step, line)}
        found = trim(
            self.data,
            self._model.file.variables,
            self._outside(),
            old.id,
            self._spot(at),
            ids,
            picks,
            keep_start=bool(leaning),
        )
        if not found:
            message = f"Nothing crosses {old.id}, so it is all one piece."
            raise SketchError(message)
        new = found.sketch
        left = {rule.id for rule in (*new.constraints, *new.dimensions)}
        rules = (*self.data.constraints, *self.data.dimensions)
        lost = [rule.id for rule in rules if rule.id not in left]
        self.data.points = new.points
        self.data.shapes = new.shapes
        self.data.constraints = new.constraints
        self.data.dimensions = new.dimensions
        for id, names in found.picks.items():
            steps[id].areas = as_areas(names)
        left_of_it = self.shape(old.id)
        has_start = getattr(left_of_it, "start", None) == getattr(old, "start", None)
        moving = halfway if has_start else halfway | leaning
        moved = [step.id for step in home if step.id in moving]
        return Trimmed(found.shapes, [*found.ends], found.constraints, lost, moved)

    def split(self, shape: str, at: tuple[Size, Size]) -> Edited:
        """Add a point to a line, arc or curve, where it is nearest to `at`, which makes
        two of it. The first half keeps the id. An extrude that takes areas beside it
        goes on taking them. Raises `SketchError` if a constraint needs it in one piece.
        Then nothing changes."""
        place = self._motion().start
        id, spot = self.shape(shape).id, self._spot(at)
        new, point, second = reshape.split(
            self._as_shown(place),
            place.points,
            id,
            spot,
            self._new_id_in,
            place.rhos.get(id, 0),
        )
        from everydaycad.areas import find_areas
        from everydaycad.flat import read_shapes
        from everydaycad.meeting import how_long
        from everydaycad.relations import Place, SketchError

        now = Place(
            {it.id: it.at for it in new.points} | {**place.points},
            {**place.radii, second: place.radii.get(id, 0)},
            place.rhos,
        )
        try:
            areas = find_areas(self.data, place), find_areas(new, now)
        except SketchError:
            areas = None  # The build says what is wrong.
        with suppress(SketchError):  # The build says what is wrong.
            flat = read_shapes(new, now, guides=True)
            long = how_long(flat[id]), how_long(flat[second])
            for step in self._home.steps:
                if isinstance(step, ft.Loft):
                    part = long[0] / sum(long)
                    _follow_split(step, self.id, (id, second), point, part)
        return self._edit(
            new,
            place,
            [id, second],
            point,
            lambda around: reshape.around_split(around, id, second, areas),
            split=(id, second),
        )

    def close_gap(self, point: str) -> Edited:
        """Take out a point between two lines or curves, and make one of them. Two lines
        become a straight one, and a curve keeps its shape as well as one curve can. The
        first of the two keeps its id. An extrude that takes areas beside it goes on
        taking them. Raises `SketchError` if it can't be done. Then nothing changes."""
        _ = self.point_name(point)  # says so if it isn't there
        place = self._motion().start
        new, kept, gone, same_way = reshape.close_gap(
            self._as_shown(place), place.points, point
        )
        return self._edit(
            new,
            place,
            [kept],
            None,
            lambda around: reshape.around_joined(around, kept, gone, same_way=same_way),
            joined=(kept, gone),
        )

    def join(self, a: str, b: str) -> Edited:
        """Make one point of two ends of lines, arcs, curves or conics, as a corner of a
        `path` or `rectangle` is. They come together the way `coincident` does it, but
        there is no constraint. All that used either point goes on with the one that
        stays, which is `point` of what this gives back. The other id is gone.

        `a` stays, unless later steps only go by `b`, as in the edge `plate/p2`. If they
        go by both, all of them follow. What says the same twice then goes, and is in
        `lost`. Raises `SketchError` if the two can't come together. Then nothing
        changes."""
        from everydaycad.joining import join

        for id in (a, b):
            _ = self.point_name(id)  # says so if it isn't there
        self._check_here()
        self._motion()  # If it can't be solved as it is, this says so.
        kept, gone = a, b
        file, home = self._model.file, self._home
        if renaming.uses_point(file, home, self.id, b) and not renaming.uses_point(
            file, home, self.id, a
        ):
            kept, gone = b, a
        self._keep_sides()
        done = join(self.data, file.variables, self._outside(), kept, gone)
        shapes = [shape.id for shape, _ in bending.ends_at(done.sketch, kept)]
        return self._edit(done.sketch, done.place, shapes, kept, merged=(gone, kept))

    def separate(self, point: str) -> Edited:
        """Give every shape that shares a point an end of its own, in the same spot, so
        that each can be moved away. The one that comes first in the sketch keeps the
        point, with its constraints and dimensions, and the names that later steps
        have for it. The `shapes` of what this gives back are the others, which have
        new points. A `regular` shape isn't held regular any more."""
        from everydaycad.joining import separate

        _ = self.point_name(point)
        self._check_here()
        self._keep_sides()
        new_id = format.item_ids(self._model.file, self.data)
        done = separate(
            self.data,
            self._model.file.variables,
            self._outside(),
            point,
            lambda: new_id("p"),
        )
        shapes = [*dict.fromkeys(done.ends.values())]
        return self._edit(done.sketch, done.place, shapes, point)

    def bend(self, line: str) -> Edited:
        """Make a curve of a line. It is still straight, with handles to pull on, unless
        a point at its end is smooth. Its corners become "free" points."""
        return self._bend(line, bending.bend)

    def straighten(self, curve: str) -> Edited:
        """Make a straight line of a curve."""
        return self._bend(curve, bending.straighten)

    def _bend(
        self,
        shape: str,
        change: Callable[[ft.Sketch, bending.Places, str], ft.Sketch],
    ) -> Edited:
        id, place = self.shape(shape).id, self._motion().start
        self._check_own(id)
        new = change(self._as_shown(place), _complex(place), id)
        return self._edit(new, place, [id], None)

    def set_point_type(self, point: str, type: PointType) -> Edited:
        """Change how the curves on both sides of a point meet: "corner", "automatic",
        "symmetric", "smooth" or "free", as in `PathPoint`. Lines beside it become
        curves if it needs that, and curves become lines if nothing bends them any
        more."""
        _ = self.point_name(point)
        if type not in {"corner", "automatic", "symmetric", "smooth", "free"}:
            raise ValueError(f'There is no point type "{type}".')
        place = self._motion().start
        lead = [shape.id for shape, _ in bending.ends_at(self.data, point)]
        for id in lead:
            self._check_own(id)
        new = bending.set_type(self._as_shown(place), _complex(place), point, type)
        new = keep_mirrored(new, _complex(place), lead)
        place = self._bring_along(new, place)
        shapes = [shape.id for shape, _ in bending.ends_at(new, point)]
        return self._edit(new, place, shapes, None)

    def set_handle(
        self, curve: str, end: Literal["start", "end"], to: tuple[Size, Size]
    ) -> Edited:
        """Pull at the handle at one end of a curve. `to` is how far it reaches out
        from the point there. The handle across that point follows if the two are in
        line, and an "automatic" point becomes a "smooth" one.

        A formula is only worked out once here, so the handle doesn't follow when a
        variable changes. The points of a `conic` do."""
        if end not in {"start", "end"}:
            raise ValueError(f'end has to be "start" or "end", not "{end}".')
        id, place = self.shape(curve).id, self._motion().start
        self._check_own(id)
        way = complex(*self._spot(to))
        new = bending.set_handle(self._as_shown(place), _complex(place), id, end, way)
        new = keep_mirrored(new, _complex(place), leading(new, id, end))
        return self._edit(new, self._bring_along(new, place), [id], None)

    def _bring_along(self, new: ft.Sketch, place: "Place") -> "Place":
        """Where everything goes once curves have the shapes that they have in `new`.
        They stay where they are, and what is tied to them comes along. If that can't
        be, it is all left to where the sketch is solved."""
        from everydaycad.motion import checked, written_down
        from everydaycad.relations import SketchError, inside
        from everydaycad.solver import follow

        here, variables = inside(place), self._model.file.variables
        before = written_down(self._as_shown(place), here)
        try:
            ready = checked(written_down(new, here), variables, self._outside())
            return follow(ready, Formulas(variables), before)
        except SketchError:
            return place

    def _check_own(self, id: str) -> None:
        from everydaycad.projecting import edge_of, original_of
        from everydaycad.relations import SketchError

        if first := original_of(self.data, id):
            edge = edge_of(self.data, first)
            if first == id:
                message = f"{id} is projected from {edge}, so it has the shape of that."
            else:
                message = f"{id} mirrors {first}, which is projected from {edge}."
            raise SketchError(f"{message} Take out that constraint first.")

    def set_rho(self, conic: str, rho: Size) -> Edited:
        """Make a conic curve go further towards its corner, or less far. `rho` is from
        0.01 to 0.99, or a formula, as in `conic`."""
        from everydaycad.relations import SketchError, drawn

        shape = self.shape(conic)
        if not isinstance(shape, ft.Conic):
            raise ValueError(f"{shape.id} isn't a conic curve, so it has no rho.")
        self._check_own(shape.id)
        _check_rho(rho, self._model)
        self._keep_sides()
        new = bending.with_shape(
            self.data,
            shape.model_copy(
                update={"rho": rho if isinstance(rho, str) else float(rho)}
            ),
        )
        try:
            place = self._motion().start
        except SketchError:  # This may be what puts it right.
            new = keep_mirrored(new, _complex(drawn(self.data)), [shape.id])
            return self._edit(new, None, [shape.id], None)
        new = keep_mirrored(new, _complex(place), [shape.id])
        return self._edit(new, self._bring_along(new, place), [shape.id], None)

    def set_construction(self, *shapes: str, construction: bool = True) -> Edited:
        """Make these lines, arcs, circles and curves only guide others, or not any more
        with `construction=False`. Such a one never becomes part of a solid."""
        _yes(construction)
        ids = [self.shape(shape).id for shape in shapes]
        self._keep_sides()
        new = self.data.model_copy(deep=True)
        for shape in new.shapes:
            if shape.id in ids:
                shape.construction = construction
        return self._edit(new, None, ids, None)

    def remove_items(self, *ids: str) -> Edited:
        """Take out points, lines, arcs, circles, curves, constraints and dimensions,
        and what can't be there without them: the lines at a point, points that nothing
        uses any more, and constraints and dimensions. The rest stays where it is."""
        from everydaycad.flat import lined_up

        lists = self.data.points, self.data.constraints, self.data.dimensions
        there = {it.id for each in lists for it in each}
        gone = [id if id in there else self.shape(id).id for id in ids]
        built = self._model.rebuild().sketches.get(self.id)
        place = built.solved if built else None
        now = self.data
        if built:
            now = keep_mirrored(
                lined_up(self._as_projected(built.flat.source), built.solved),
                _complex(built.solved),
            )
        return self._edit(reshape.remove(now, gone), place, [], None)

    def _as_shown(self, place: "Place") -> ft.Sketch:
        """With the handles that curves have there, which can be other ones than were
        written: those that are mirrored, or in line with something that moved."""
        from everydaycad.flat import lined_up

        return keep_mirrored(lined_up(self.data, place), _complex(place))

    def _edit(
        self,
        new: ft.Sketch,
        place: "Place | None",
        shapes: list[str],
        point: str | None,
        follow: Callable[[Sequence[str]], list[str]] = list,
        *,
        split: tuple[str, str] | None = None,
        joined: tuple[str, str] | None = None,
        merged: tuple[str, str] | None = None,
    ) -> Edited:
        """Take over the points and lines of `new`. `place` is where everything was.
        `split` are the halves of what was one, and `joined` the one that is left and
        the one that went into it. Sweeps go on along those. `merged` are a point that
        went into another one, and that one."""
        self._check_here()
        before = self._model._with_problems()
        left = {rule.id for rule in (*new.constraints, *new.dimensions)}
        rules = (*self.data.constraints, *self.data.dimensions)
        lost = [rule.id for rule in rules if rule.id not in left]
        self.data.points = new.points
        self.data.shapes = new.shapes
        self.data.constraints = new.constraints
        self.data.dimensions = new.dimensions
        if place:
            self._put(place)
        if merged:
            renaming.follow_point(self._model.file, self._home, self.id, *merged)
        made: set[str] = set()
        for step in self._home.steps:
            for _, it in _made_from(step, self.id):
                if step.part:
                    made.add(step.part)
                for area in it.areas or []:
                    area.around = follow(area.around)
            if isinstance(step, ft.Sweep) and isinstance(step.path, ft.AlongPath):
                self._follow_path(step.path.items, split, joined)
            if isinstance(step, ft.Array) and isinstance(step.shape, ft.CurveArray):
                self._follow_path(step.shape.path, split, joined)
        effects = self._model._effects(before, self._home, made, self.id)
        return Edited(
            shapes, point, lost, effects.moved, effects.reshaped, effects.broken
        )

    def _follow_path(
        self,
        items: list[ft.PathItem],
        split: tuple[str, str] | None,
        joined: tuple[str, str] | None,
    ) -> None:
        there = {item.on: index for index, item in enumerate(items)}
        if split:
            first, second = (f"{self.id}/{id}" for id in split)
            if first in there:
                taken = format.width_ids(self._model.file, self._home)
                id = next(id for n in count(1) if (id := f"s{n}") not in taken)
                item = _make(ft.PathItem, id=id, on=second)
                items.insert(there[first] + 1, item)
        if joined:
            kept, gone = (f"{self.id}/{id}" for id in joined)
            if gone in there and kept in there:
                del items[there[gone]]
            elif gone in there:
                items[there[gone]].on = kept

    def set_dimension(self, id: str, value: Size, side: str | None = None) -> None:
        """Change a dimension.

        A distance to a line outside the sketch, such as an edge, stays on its side of
        that, and so does a horizontal or vertical one to a point there, such as a
        corner. `side` puts it on the other one: which way to go from there, by the axes
        of the document, such as "-x", or "x and z"."""
        dimension = self._dimension_called(id)
        self._check_size(dimension.kind, id, value)
        if side is not None:
            names = format.goes_outside(dimension)
            outside = self._outside() if names else {}
            # One that is lost could be a line again.
            is_straight = dimension.kind in {"horizontal", "vertical"}
            is_other = any(
                it in outside and outside[it].is_line == is_straight for it in names
            )
            if dimension.kind not in SIDED or not names or is_other:
                message = f"{id} isn't a distance to a line outside the sketch, or a "
                message += "horizontal or vertical one to a point there, so it "
                raise ValueError(f"{message}has no side.")
        fields = {**dimension.model_dump(warnings=False), "value": value}
        fields |= {"side": side} if side is not None else {}
        _make(ft.Dimension, **fields)  # refuses what can't be in a file
        self._keep_sides()
        dimension.value = value
        dimension.side = side or dimension.side
        if dimension.kind in {"horizontal", "vertical"}:
            self._keep_sides()  # It had none if it was 0 until now.
        self._roll(id)

    def _roll(self, id: str) -> None:
        """Let what touches something round outside go all around that, once this has
        another size. If that can't be, `problems` says why."""
        from everydaycad.motion import try_new
        from everydaycad.relations import SketchError
        from everydaycad.whichside import let_go

        if let_go(self.data) is None:
            return
        variables = self._model.file.variables
        with suppress(SketchError):
            self._put(try_new(self.data, [id], variables, self._outside()).start)

    def set_label(self, id: str, at: tuple[Size, Size] | None) -> None:
        """Put the label of a dimension somewhere else in the drawing, or let the app
        find a place with None. `at` is from the middle of what it measures."""
        dimension = self._dimension_called(id)
        self._keep_sides()
        spot = None if at is None else self._spot(at)
        dimension.label = spot and (_tidy(spot[0]), _tidy(spot[1]))

    def _check_size(self, kind: str, what: str, value: Size) -> None:
        if kind == "angle":
            if not 0 < Formulas(self._model.file.variables).angle(value) < 360:
                raise ValueError(f"{what} has to be between 0 and 360 degrees.")
        elif kind in {"horizontal", "vertical"}:
            if self._length(value) < 0:
                raise ValueError(f"{what} can't be less than 0.")
        else:
            _above_zero(self._model, what, value)

    def dimension(
        self,
        *items: str,
        value: Size | None = None,
        kind: "Kind | None" = None,
        beside: bool = False,
        label: tuple[float, float] | None = None,
    ) -> str:
        """Set the size of a line, circle or arc, or what is between two things: points,
        lines, circles or arcs by their centers, "origin", "x-axis", "y-axis",
        edges and faces of earlier parts by their names, and what is in earlier sketches
        by `line_name` and `point_name`. Gives back its id, for `set_dimension`.

        It works out the kind: the length of a line, the diameter of a circle, the
        radius of an arc, the angle between two lines, or the distance if those are
        parallel. Give a `kind` for another one. A "diameter" from something to a line
        is twice the distance. Without a `value`, it holds the size that it is now.

        The angle is the one inside a corner, or else the smaller one. `beside` gives
        the other. `label` is where to draw it, from the middle of what it measures.

        Like a constraint, it is refused with a SketchError if it clashes with others or
        says nothing new. Then nothing changes.
        """
        from everydaycad.motion import look_at
        from everydaycad.outside import with_outside
        from everydaycad.relations import centers
        from everydaycad.sizes import size_of
        from everydaycad.whichside import sides_in

        self._check_here()
        names = [self._outside_by_id(item) for item in items]
        own = centers(self.data)
        if len(names) == 2:
            names = [own.get(name, name) for name in names]
        # Any kind that fits will do until it is known where things are.
        first = "diameter" if names[:1] and names[0] in own else "distance"
        rule = _make(
            ft.Dimension,
            id=self._new_id("d"),
            kind=first,
            items=names,
            value=1 if value is None else value,
            label=label,
        )

        def finish(outside: "Outside") -> None:
            """Once it is known where everything outside is."""
            others = [it for it in self.data.dimensions if it is not rule]
            sketch = self.data.model_copy(update={"dimensions": others})
            place = look_at(sketch, self._model.file.variables, outside).start
            # The centers of round things outside go by the thing itself.
            full = with_outside(sketch, outside)
            rounds = centers(full)
            to_points = {rounds[name]: name for name in names if name in rounds}
            asked = [rounds.get(it, it) for it in names] if len(names) == 2 else names
            size = size_of(full, place, asked, kind, beside)
            rule.kind = size.kind
            rule.items = [to_points.get(it, it) for it in size.items]
            rule.reverse = size.reverse
            rule.value = _tidy(size.value) if value is None else value
            self._check_size(rule.kind, "This", rule.value)
            said = sides_in(self.data, outside, place).get(rule.id)
            rule.side = said.side if said else None

        return self._hold(rule, self.data.dimensions, finish)

    def remove_dimension(self, id: str) -> None:
        """Take out a dimension. The shape stays the size it is now."""
        dimension = self._dimension_called(id)
        if result := self._model.rebuild().sketches.get(self.id):
            self._put(result.solved)
        self.data.dimensions.remove(dimension)

    # Constraints. Each one is refused with a SketchError if it clashes with others,
    # which `clashing` lists, or if they hold that already. Then nothing changes.
    # Otherwise the sketch is solved with it, and this gives back its id. Things go by
    # id, and "origin" is a point too. An edge of an earlier part goes by its name,
    # and so does something in an earlier sketch: see `line_name` and `point_name`.
    # "x-axis" and "y-axis" are lines through the origin that have no ends. They can be
    # used for coincident, tangent, parallel and perpendicular, and to mirror across.

    @property
    def constraints(self) -> Lookup[ft.Constraint]:
        rules = {rule.id: rule for rule in self.data.constraints}
        return Lookup("constraint", rules, {}, "Use a method such as tangent to add.")

    def coincident(self, a: str, b: str) -> str:
        """Hold two points together, a point on a line, circle or curve, or two lines in
        line. A point on a curve can slide along it, but not past its ends.
        For two circles or arcs, their centers. For an edge that goes through the
        sketch, the place where it does. Two ends stay two points. To make one of them,
        use `join`."""
        rounds = {
            shape.id: shape.center
            for shape in self.data.shapes
            if isinstance(shape, ft.Circle | ft.Arc)
        }
        if a in rounds and b in rounds:
            a, b = rounds[a], rounds[b]
        return self._tie_on_purpose("coincident", a, b)

    def midpoint(self, point: str, line: str) -> str:
        """Hold a point in the middle of a line."""
        return self._tie_on_purpose("midpoint", point, line)

    def horizontal(self, *items: str) -> str:
        """Keep a line, or two points, level."""
        return self._level_on_purpose("horizontal", items)

    def vertical(self, *items: str) -> str:
        """Keep a line upright, or two points one above the other."""
        return self._level_on_purpose("vertical", items)

    def tangent(self, a: str, b: str) -> str:
        """Let a circle or arc touch a line, or another circle or arc. A line, circle or
        arc can touch a curve or conic anywhere along its length.

        Where the two meet at a point, they go on smoothly from each other there. That
        is how a conic joins anything. The end of a curve does it with
        `set_point_type(point, "smooth")`, and then its handle follows."""
        from everydaycad.relations import SketchError

        if point := bending.joined_at(self.data, a, b):
            raise SketchError(
                f"{a} and {b} meet at {point}, where the handle of a curve can follow. "
                f'Use set_point_type("{point}", "smooth").'
            )
        return self._tie_on_purpose("tangent", a, b)

    def set_tangent(
        self,
        id: str,
        *,
        side: str | None = None,
        touches: Literal["outside", "inside", "around"] | None = None,
    ) -> None:
        """Put a tangent to something outside the sketch, such as an edge, on another
        side of that. It stays on its side when that moves or grows.

        `side` is which way to go from there, by the axes of the document, such as "-x",
        or "x and z". Between two circles or arcs, `touches` says whether the one in the
        sketch touches the other from the "outside", lies "inside", or goes "around"."""
        from everydaycad.relations import centers

        self._check_here()
        rule = self.constraints[id]  # says what there is, if this isn't
        if rule.kind != "tangent" or not format.goes_outside(rule):
            raise ValueError(f"{id} isn't a tangent to something outside the sketch.")
        assert isinstance(rule, ft.PairConstraint)
        if touches:
            outside, own = self._outside(), centers(self.data)
            fine = [
                it in own or (it in outside and outside[it].radius is not None)
                for it in rule.items
            ]
            if not all(fine):
                raise ValueError(f"{id} isn't between two circles or arcs.")
        fields = {**rule.model_dump(warnings=False)}
        fields |= {"side": side} if side is not None else {}
        fields |= {"touches": touches} if touches is not None else {}
        _make(ft.PairConstraint, **fields)  # refuses what can't be in a file
        self._keep_sides()
        rule.side, rule.touches = side or rule.side, touches or rule.touches
        rule.toward = None if side else rule.toward

    def equal(self, a: str, b: str) -> str:
        """Keep two lines equally long, or two circles or arcs the same size."""
        return self._tie_on_purpose("equal", a, b)

    def parallel(self, a: str, b: str) -> str:
        return self._tie_on_purpose("parallel", a, b)

    def perpendicular(self, a: str, b: str) -> str:
        return self._tie_on_purpose("perpendicular", a, b)

    def symmetric(self, a: str, b: str, about: str) -> str:
        """Mirror two points, lines, circles, arcs, curves or conics across a line, or
        an axis. The second of two curves gets the shape of the first, and after that
        each follows the other. `mirror` draws the second one for you."""
        items = self._outside_by_id(a), self._outside_by_id(b)
        about = self._outside_by_id(about)
        id = self._new_id("c")
        return self._constrain(
            _make(
                ft.SymmetryConstraint, id=id, kind="symmetric", items=items, about=about
            )
        )

    def regular(self, lines: Sequence[str], center: str | None = None) -> str:
        """Keep a closed shape regular: all of its sides and corners equal. The lines go
        in order around it. `center` is a point to keep in its middle."""
        id = self._new_id("c")
        return self._constrain(
            _make(
                ft.PolygonConstraint,
                id=id,
                kind="polygon",
                items=list(lines),
                center=center,
            )
        )

    def remove_constraint(self, id: str) -> None:
        """Take out a constraint. Everything stays where it is now."""
        self._check_here()
        rule = self.constraints[id]  # says what there is, if this isn't
        if result := self._model.rebuild().sketches.get(self.id):
            self.data.shapes = self._as_projected(result.flat.source).shapes
            self._put(result.solved)
        self.data.constraints.remove(rule)

    def _as_projected(self, built: ft.Sketch) -> ft.Sketch:
        """With the handles and rho that what is projected got from its edge. Those that
        are written down can be older, and count once nothing holds them any more."""
        from everydaycad.projecting import edge_of

        shapes = {shape.id: shape for shape in built.shapes}
        kept = [
            shapes[it.id].model_copy(deep=True)
            if it.id in shapes and edge_of(self.data, it.id)
            else it
            for it in self.data.shapes
        ]
        return self.data.model_copy(update={"shapes": kept})

    def _tie_on_purpose(
        self,
        kind: Literal[
            "coincident", "midpoint", "tangent", "equal", "parallel", "perpendicular"
        ],
        a: str,
        b: str,
    ) -> str:
        items = self._outside_by_id(a), self._outside_by_id(b)
        id = self._new_id("c")
        rule = _make(ft.PairConstraint, id=id, kind=kind, items=items)

        def finish(outside: "Outside") -> None:
            """It goes to the side where it is now, wherever that was drawn."""
            from everydaycad.motion import look_at
            from everydaycad.whichside import sides_in

            others = [it for it in self.data.constraints if it is not rule]
            sketch = self.data.model_copy(update={"constraints": others})
            place = look_at(sketch, self._model.file.variables, outside).start
            if said := sides_in(self.data, outside, place).get(id):
                rule.side, rule.touches = said.side, said.touches
                rule.toward = said.toward

        if kind == "tangent" and format.goes_outside(rule):
            return self._hold(rule, self.data.constraints, finish)
        return self._constrain(rule)

    def _level_on_purpose(
        self, kind: Literal["horizontal", "vertical"], items: Sequence[str]
    ) -> str:
        items = [self._outside_by_id(item) for item in items]
        id = self._new_id("c")
        return self._constrain(_make(ft.LevelConstraint, id=id, kind=kind, items=items))

    def _outside_by_id(self, item: str) -> str:
        return format.with_ids(self._home, item) if "/" in item else item

    def _constrain(self, rule: ft.Constraint) -> str:
        return self._hold(rule, self.data.constraints)

    def _hold[Rule: (ft.Constraint, ft.Dimension)](
        self,
        rule: Rule,
        rules: list[Rule],
        finish: "Callable[[Outside], None]" = lambda _: None,
    ) -> str:
        """Add a constraint or dimension, unless it is refused."""
        from everydaycad.motion import says_nothing_new, try_new
        from everydaycad.outside import why_not_endless
        from everydaycad.relations import SketchError

        self._check_here()
        self._motion()  # If it can't be solved as it is, this says so.
        rules.append(rule)
        try:
            outside = self._outside()
            is_lost = format.goes_outside(rule) - outside.keys()
            if is_lost or why_not_endless(rule, outside):
                kind = "dimensions" if rules is self.data.dimensions else "constraints"
                where = f"steps/{self.id}/{kind}/{rule.id}"
                found = [p.message for p in self._model.problems if where in p.where]
                raise SketchError(
                    " ".join(dict.fromkeys(found)) or "That can't be found."
                )
            finish(outside)
            try:
                place = try_new(
                    self.data, [rule.id], self._model.file.variables, outside
                ).start
            except SketchError as error:
                every = (*self.data.constraints, *self.data.dimensions)
                others = [
                    it for it in every if it.id in error.clashing and it is not rule
                ]
                if not others:
                    raise
                names = ", ".join(f"{it.id} ({it.kind})" for it in others)
                message = f"This would clash with {names}. Nothing was changed."
                raise SketchError(message, [it.id for it in others]) from error
            variables = self._model.file.variables
            if says_nothing_new(self.data, [rule.id], variables, outside):
                raise SketchError("The sketch holds that already. Nothing was changed.")
        except BaseException:
            rules.pop()
            raise
        self._put(place)
        return rule.id

    # What is loose. These raise SketchError if the sketch can't be solved. Its
    # `clashing` lists the constraints and dimensions that can't all be true.

    @property
    def loose(self) -> list[str]:
        """The points and shapes that can still move or change size."""
        return self._motion().loose

    @property
    def freedoms(self) -> list[list[str]]:
        """Each way that is left to move, as the points and circles that move with it.
        Empty when nothing can move, also if `loose` has something that only seems to: a
        point between two arms that are pulled straight."""
        return self._motion().list_freedoms()

    def sway(self, freedom: int) -> "Sway":
        """Play one of `freedoms`, by its place in that list. Changes nothing."""
        return self._motion().sway(freedom)

    def held_by(self, item: str) -> list[str]:
        """The constraints and dimensions that together keep a point, line, circle or
        arc from moving at all. Empty if it can move."""
        return self._motion().grab(item).held_by

    def drag(
        self,
        item: str,
        to: tuple[float, float],
        at: tuple[float, float] | None = None,
    ) -> tuple[float, float]:
        """Pull a point, line, circle or arc, and leave it as near to `to` as it can go.

        It follows the one freedom that best fits the pull, and every constraint holds.
        `at` is where to take hold of a line, circle or arc. Gives back where that place
        ended up.
        """
        self._check_here()
        drag = self._motion().grab(item, at)
        for _ in range(MOST_PULLS):
            before = drag.at
            drag.pull(to)
            if math.dist(before, drag.at) < 1e-4:
                break
        self._put(drag.place)
        return _tidy(drag.at[0]), _tidy(drag.at[1])

    # Moving in one piece. `things` are ids of points and shapes, or what a method such
    # as `rectangle` gave back, or a list of those. They keep their shape, and what
    # hangs on them comes along. If something holds them, these raise a SketchError,
    # which lists it in `clashing`, and change nothing.

    def move(self, things: Drawn | Iterable[Drawn], by: tuple[Size, Size]) -> None:
        """Move them by exactly this much along x and y."""
        x, y = self._spot(by)
        self._go(_all_ids(things), 0, (x, y), None)

    def turn(
        self,
        things: Drawn | Iterable[Drawn],
        angle: Size,
        about: tuple[Size, Size] | None = None,
    ) -> None:
        """Turn them by exactly this many degrees, counter-clockwise.

        That is about their middle, or if they are tied down somewhere, about there.
        `about` is another place to turn about. Level and upright lines can't turn. See
        `let_turn`.
        """
        degrees = Formulas(self._model.file.variables).angle(angle)
        center = self._spot(about) if about is not None else None
        self._go(_all_ids(things), degrees, None, center)

    def let_turn(self, things: Drawn | Iterable[Drawn]) -> list[str]:
        """Change what keeps them from turning, so that they can, and keep their shape.

        What is level or upright becomes parallel or square to one of their own lines.
        A tie to something else goes only if they can't turn with it. Gives back the ids
        of the constraints and dimensions that are gone.
        """
        from everydaycad.relations import SketchError
        from everydaycad.turning import let_turn

        self._check_here()
        items = _all_ids(things)
        motion = self._motion()
        if motion.body(items).can_turn:
            return []
        variables = self._model.file.variables
        fix = let_turn(self.data, variables, self._outside(), items=items)
        if fix is None:
            raise SketchError("Nothing that could be changed would let this turn.")
        self._put(motion.start)
        rules = [it for it in self.data.constraints if it.id not in fix.remove]
        # The new ones get their ids while the old ones are still there.
        for tie in fix.add:
            rule = ft.PairConstraint(
                id=self._new_id("c"), kind=tie.kind, items=tie.items
            )
            self.data.constraints.append(rule)
            rules.append(rule)
        self.data.constraints[:] = rules
        changed = {it.id: it for it in fix.change}
        for size in self.data.dimensions:
            if it := changed.get(size.id):
                size.kind, size.items = it.kind, it.items
                size.reverse = it.reverse
                if size.label:
                    x, y = size.label
                    size.label = round(x + it.label[0], 6), round(y + it.label[1], 6)
        self.data.dimensions[:] = [
            it for it in self.data.dimensions if it.id not in fix.remove
        ]
        return fix.remove

    @overload
    def copy[T: Drawn](
        self, things: T, by: tuple[Size, Size] = (0, 0), *, to: "Sketch | None" = None
    ) -> T: ...
    @overload
    def copy[T: Drawn](
        self,
        things: Iterable[T],
        by: tuple[Size, Size] = (0, 0),
        *,
        to: "Sketch | None" = None,
    ) -> list[T]: ...
    def copy(
        self,
        things: Drawn | Iterable[Drawn],
        by: tuple[Size, Size] = (0, 0),
        *,
        to: "Sketch | None" = None,
    ) -> Drawn | list[Drawn]:
        """Add a copy of them, this much further along x and y. Gives back the same as
        `things`, with the new ids.

        The constraints and dimensions inside them come along. Ties to anything else
        don't, not even to the origin, so the copy can move. It can go `to` another
        sketch of the same model, where it has the same x and y.
        """
        from everydaycad.copying import add_copy

        self._check_here()
        target = to or self
        target._check_here()
        if target._model is not self._model:
            raise ValueError("That sketch is in another model, not in this one.")
        x, y = self._spot(by)
        these, is_one = _each(things)
        motion = self._motion()
        items = _all_ids(these)
        motion.body(items)  # This says so if one of them isn't there.
        self._put(motion.start)
        ids = add_copy(self.data, items, (x, y), target._new_id, target.data)
        copies = [_with_ids(thing, ids) for thing in these]
        return copies[0] if is_one else copies

    @overload
    def mirror[T: Drawn](self, things: T, about: str) -> T: ...
    @overload
    def mirror[T: Drawn](self, things: Iterable[T], about: str) -> list[T]: ...
    def mirror(
        self, things: Drawn | Iterable[Drawn], about: str
    ) -> Drawn | list[Drawn]:
        """Add the mirror image of them across a line, an axis, a straight edge of an
        earlier part or a line of an earlier sketch, and keep it that way. Gives back
        the same as `things`, with the ids of the image.

        Points on the line are in both, so half of an outline gets closed. What is its
        own mirror image stays as it is. The symmetry constraints that hold the image
        can be taken out again, and then it is a shape by itself.
        """
        from everydaycad.mirroring import add_mirrored
        from everydaycad.relations import SketchError

        self._check_here()
        these, is_one = _each(things)
        if not these:
            raise SketchError("There is nothing to mirror.")
        # A name works too, as in `shape`.
        points = {point.id for point in self.data.points}
        items = [id if id in points else self.shape(id).id for id in _all_ids(these)]
        if "/" in about:
            about = self._outside_by_id(about)
        elif about not in format.SKETCH_AXES:
            try:
                about = self.shape(about).id
            except NotFound as error:
                axes = 'Or use "x-axis" or "y-axis".'
                raise NotFound(f"{error} {axes}") from None
            if not isinstance(self.shape(about), ft.Line):
                raise SketchError(f"{about} isn't a line, so nothing mirrors in it.")
        before = self.data.model_copy(deep=True)
        try:
            outside = self._outside_with(about) if "/" in about else {}
            self._put(self._motion().start)
            places = {
                f"{name}|{n}": complex(*at)
                for name, it in outside.items()
                for n, at in enumerate(it.points)
            }
            places |= {point.id: complex(*point.at) for point in self.data.points}
            new_id = format.item_ids(self._model.file, self.data)
            ids = add_mirrored(self.data, places, items, about, new_id)
            self._put(self._motion().start)
        except BaseException:
            for name in ("points", "shapes", "constraints"):
                setattr(self.data, name, getattr(before, name))
            raise
        images = [_with_ids(thing, ids) for thing in these]
        return images[0] if is_one else images

    @overload
    def project(self, edges: "Edged") -> str: ...
    @overload
    def project(self, edges: "Iterable[Edged]") -> list[str]: ...
    def project(self, edges: "Edged | Iterable[Edged]") -> str | list[str]:
        """Add edges of earlier parts as shapes of this sketch, lines of earlier
        sketches by their `line_name`, or sides of round faces by their `side_lines`.
        They are as seen straight from above it, and follow the part or the other sketch
        when it changes. Gives back their ids.

        A straight one becomes a line, and so does a side and a round one that stands
        straight up. A round one that lies flat becomes a circle or an arc, and one
        along a curve of a sketch a curve. One along a conic of a sketch, or that looks
        like less than half of an ellipse from there, becomes a conic. Raises
        `SketchError` for anything else, and then nothing changes. A whole circle or
        ellipse that is tilted comes in as four conics, with `quarters`. A `projected`
        constraint holds each of them. If that is taken out, it is a shape by itself.
        """
        from everydaycad.measure import Edge
        from everydaycad.projecting import add_projected
        from everydaycad.relations import SketchError
        from everydaycad.told import is_same_side, read_quarter

        def is_same_edge(a: str, b: str) -> bool:
            return _faces_of(a) == _faces_of(b) or is_same_side(a, b)

        self._check_here()
        self._keep_sides()
        names = _edges(self._home, edges, with_sides=True)
        there = [
            rule.items[1] for rule in self.data.constraints if rule.kind == "projected"
        ]
        steps = [step.id for step in self._home.steps]
        for name in names:
            if "/" not in name:
                such = "plate/l1 & plate/top"
                message = f'"{name}" isn\'t an edge. An edge goes by the two faces'
                message = f'{message} beside it, such as "{such}", and a line of an '
                raise SketchError(f"{message}earlier sketch by its line_name.")
            for step in dict.fromkeys(it.split("/")[0] for it in name.split(" & ")):
                if step not in steps:
                    hint = instead(step, steps)
                    message = f'"{name}" can\'t be found. There is no step "{step}".'
                    raise SketchError(f"{message} {hint}")
                if steps.index(step) > steps.index(self.id):
                    message = f'"{name}" is made after this sketch.'
                    raise SketchError(f"{message} Project one that was made before it.")
            if any(is_same_edge(name, each) for each in there):
                raise SketchError(f"{name} is in this sketch already.")
            there.append(name)
        seen = self._all_of(names)
        # A quarter can go by other words since the circle turned a bit.
        parts = {
            (part.faces, tuple(seen[each].points))
            for each in there
            if each not in names and each in seen and (part := read_quarter(each))
        }
        for name in names:
            if part := read_quarter(name):
                if (place := (part.faces, tuple(seen[name].points))) in parts:
                    raise SketchError(f"{name} is in this sketch already.")
                parts.add(place)
        new_id = format.item_ids(self._model.file, self.data)
        ids = [add_projected(self.data, it, seen[it], new_id).id for it in names]
        return ids[0] if isinstance(edges, str | Edge) else ids

    def project_face(self, face: "Faced") -> list[str]:
        """Add all edges around a face of an earlier part as shapes of this sketch, also
        those of its holes. Each follows its own edge, as with `project`, and a tilted
        circle comes in as its four `quarters`. Gives back their ids.

        It goes by how the face is where this sketch is made, without what comes after
        it. An edge that is added to the face later doesn't come along by itself. Those
        that are in this sketch already stay as they are. If one of the others can't be
        in it, `SketchError` says which ones and why, and then nothing changes."""
        from everydaycad.places import all_of
        from everydaycad.quarters import TILTED, quarter_names, quarters, which_quarters
        from everydaycad.relations import SketchError
        from everydaycad.shapes import NameLost, find, find_edge, find_shapes
        from everydaycad.told import read_quarter

        self._check_here()
        name = format.with_ids(self._home, _name(self._home, face))
        built = self._built_until_here()
        if self.id not in built.places:
            raise ValueError("The plane of this sketch has a problem. Fix that first.")
        plane = built.places[self.id].plane
        solids = [find_shapes(it) for it in built.parts.values()]
        every = [(shapes, at) for shapes in solids for at in range(len(shapes.faces))]
        try:
            found = find("face", name, [shapes.faces[at] for shapes, at in every])
        except NameLost as error:
            raise NotFound(str(error)) from error
        shapes, at = every[found]
        around = [edge for edge in shapes.edges if at in edge.faces]
        if not around:
            raise SketchError(f"There are no edges around {name}.")
        # The same edge can go by a longer or a shorter name since it was projected.
        there: dict[int, list[str]] = {}
        for rule in self.data.constraints:
            if rule.kind == "projected":
                part = read_quarter(rule.items[1])
                called, toward = (
                    (part.edge, part.toward) if part else (rule.items[1], "")
                )
                with suppress(NameLost):
                    at = find("edge", called, around)
                    there.setdefault(at, []).append(toward)
        names = list[str]()
        for at, edge in enumerate(around):
            if all_of(plane, edge.shape) != TILTED:
                names += [] if "" in there.get(at, []) else [edge.name]
                continue
            exact = find_edge(edge.name, built.parts.values())[0]
            parts = quarters(plane, exact)
            known = which_quarters(parts, [it for it in there.get(at, []) if it])
            four = quarter_names(plane, exact, edge.name)
            names += [it for number, it in enumerate(four) if number not in known]
        if not names:
            message = f"All edges around {name} are in this sketch already."
            raise SketchError(message)
        return self.project(names)

    def _all_of(self, edges: Sequence[str]) -> "Outside":
        """These edges as the sketch sees them, and those that are projected already
        for as far as they are still there. A rebuild only looks for what is
        mentioned, so this mentions them for a moment."""
        from everydaycad.relations import SketchError

        new_id = format.item_ids(self._model.file, self.data)
        rules = {
            name: ft.PairConstraint.model_construct(
                id=new_id("c"),
                kind="coincident",
                items=("origin", f"{name}{format.WHOLE}"),
            )
            for name in edges
        }
        own = self.data.constraints
        self.data.constraints = [*own, *rules.values()]
        try:
            outside = self._outside()
            problems = self._model.problems
        finally:
            self.data.constraints = own
        lost: dict[str, str] = {}
        for name, rule in rules.items():
            if f"{name}{format.WHOLE}" in outside:
                continue
            where = f"steps/{self.id}/constraints/{rule.id}"
            wrong = dict.fromkeys(p.message for p in problems if where in p.where)
            lost[name] = " ".join(wrong) or f'"{name}" can\'t be found.'
        if len(rules) == 1 and lost:
            raise SketchError(next(iter(lost.values())))
        if lost:
            each = "".join(f"\n- {name}: {why}" for name, why in lost.items())
            message = f"This sketch can't have {len(lost)} of these {len(rules)} edges,"
            raise SketchError(f"{message} so none were added.{each}")
        return {
            name.removesuffix(format.WHOLE): seen
            for name, seen in outside.items()
            if name.endswith(format.WHOLE)
        }

    def _go(
        self,
        items: list[str],
        degrees: float,
        by: tuple[float, float] | None,
        about: tuple[float, float] | None,
    ) -> None:
        from everydaycad.copying import turn_along
        from everydaycad.flat import line_up_handles
        from everydaycad.relations import SketchError

        self._check_here()
        angle = math.radians(degrees)
        motion = self._motion()
        body = motion.body(items, about)
        if not body.go(angle, by):
            held = body.held_by(angle, by)
            rules = (*self.data.constraints, *self.data.dimensions)
            names = ", ".join(f"{it.id} ({it.kind})" for it in rules if it.id in held)
            why = (
                f"It is held by {names}."
                if names
                else "Something it hangs together with is in the way."
            )
            what = "move" if by else "turn"
            message = f"This can't {what} that far. {why} Nothing was changed."
            raise SketchError(message, held)
        shown = self._as_shown(motion.start)
        self.data.points, self.data.shapes = shown.points, shown.shapes
        self._put(body.place, follow=False)
        if angle:
            turn_along(self.data, items, angle)
        line_up_handles(self.data, body.place)
        alike = keep_mirrored(self.data, _complex(body.place), items)
        self.data.points, self.data.shapes = alike.points, alike.shapes

    def _motion(self) -> "Motion":
        from everydaycad.motion import look_at

        return look_at(self.data, self._model.file.variables, self._outside())

    def _outside(self) -> "Outside":
        """Where the edges are that it is tied to. Finding those takes a rebuild."""
        rules = (*self.data.constraints, *self.data.dimensions)
        if not any(map(format.goes_outside, rules)):
            return {}
        place = self._model.rebuild().places.get(self.id)
        return place.outside if place else {}

    def _outside_with(self, line: str) -> "Outside":
        """The same, with an edge or face that nothing in the sketch is tied to yet."""
        from everydaycad.relations import SketchError

        # A rebuild only looks for what is mentioned.
        rule = ft.PairConstraint(
            id=self._new_id("c"),
            kind="coincident",
            items=("origin", line),
        )
        self.data.constraints.append(rule)
        try:
            outside = self._outside()
            where = f"steps/{self.id}/constraints/{rule.id}"
            wrong = [p.message for p in self._model.problems if where in p.where]
        finally:
            self.data.constraints.remove(rule)
        if line not in outside:
            raise SketchError(" ".join(wrong) or "That can't be found.")
        if len(outside[line].points) != 2:
            raise SketchError(f"{line} isn't straight, so nothing mirrors in it.")
        return outside

    def _put(self, place: "Place", *, follow: bool = True) -> None:
        """Write down where everything is. What didn't move stays as it was written.
        Curves that mirror others go along if they `follow`."""
        self._say_sides((*self.data.dimensions, *self.data.constraints), place)
        for point in self.data.points:
            x, y = place.points.get(point.id, point.at)  # one that is new is right
            if math.dist(point.at, (x, y)) > 1e-6:
                point.at = (_tidy(x), _tidy(y))
        for shape in self.data.shapes:
            if isinstance(shape, ft.Circle):
                radius = place.radii[shape.id]
                if abs(shape.radius - radius) > 1e-6:
                    shape.radius = _tidy(radius)
        if follow:
            alike = keep_mirrored(self.data, _complex(place))
            self.data.points, self.data.shapes = alike.points, alike.shapes

    def _say_sides(
        self, rules: Iterable[ft.Constraint | ft.Dimension], place: "Place"
    ) -> None:
        """Let these say which side of something outside they are on, when everything is
        at these places."""
        from everydaycad.whichside import has_side, sides_in

        rules = [it for it in rules if has_side(it) and format.goes_outside(it)]
        if rules:
            sides = sides_in(self.data, self._outside(), place)
            for rule in rules:
                said = sides.get(rule.id)
                if not said:
                    continue
                if isinstance(rule, ft.Dimension | ft.PairConstraint):
                    rule.side = said.side or rule.side
                if isinstance(rule, ft.PairConstraint):
                    rule.toward = said.toward if said.side else rule.toward
                    rule.touches = said.touches or rule.touches

    def _keep_sides(self) -> None:
        """Before the sketch changes, let each dimension and tangent that doesn't say
        its side yet say where it is now. An older file has those."""
        rules: list[ft.Constraint | ft.Dimension] = [
            it
            for it in self.data.dimensions
            if it.side is None
            and it.value != 0
            and it.kind in SIDED
            and format.goes_outside(it)
        ]
        rules += [
            it
            for it in self.data.constraints
            if it.kind == "tangent" and it.side is None and format.goes_outside(it)
        ]
        if rules and (result := self._model.rebuild().sketches.get(self.id)):
            self._say_sides(rules, result.solved)

    def _dimension_called(self, id: str) -> ft.Dimension:
        self._check_here()
        _ = self.dimensions[id]  # says what there is, if this isn't
        return next(d for d in self.data.dimensions if d.id == id)

    @_many_ids
    def rectangle(
        self, width: Size, height: Size, at: tuple[Size, Size] = (0, 0)
    ) -> Rectangle:
        """Add a rectangle, with its lower left corner at `at`.

        On a face, 0, 0 is the document's origin moved straight onto that face.
        """
        self._check_here()
        x, y = (self._length(value) for value in at)
        w = _above_zero(self._model, "The width", width)
        h = _above_zero(self._model, "The height", height)
        points = [self._point(x + w * right, y + h * up) for right, up in CORNERS]
        lines = [self._line(points[i], points[(i + 1) % 4]) for i in range(4)]
        for i, line in enumerate(lines):
            self._level("vertical" if i % 2 else "horizontal", [line])
        width_id = self._dimension("distance", [lines[0]], width)
        height_id = self._dimension("distance", [lines[1]], height)
        self._place(points[0], at)
        return Rectangle(*lines, width_id=width_id, height_id=height_id, corners=points)

    @_many_ids
    def circle(self, diameter: Size, at: tuple[Size, Size] = (0, 0)) -> Circle:
        """Add a circle, with its center at `at`. See `rectangle` for where 0, 0 is."""
        self._check_here()
        x, y = (self._length(value) for value in at)
        radius = _above_zero(self._model, "The diameter", diameter) / 2
        center = self._point(x, y)
        id = self._new_id("o")
        shape = ft.Circle(id=id, kind="circle", center=center, radius=radius)
        self.data.shapes.append(shape)
        diameter_id = self._dimension("diameter", [id], diameter)
        self._place(center, at)
        return Circle(id, diameter_id, center)

    def _same_circle(self, other: str, at: tuple[Size, Size]) -> None:
        """Add a circle that stays as big as another one."""
        [radius] = [
            shape.radius
            for shape in self.data.shapes
            if isinstance(shape, ft.Circle) and shape.id == other
        ]
        center = self._point(*self._spot(at))
        id = self._new_id("o")
        shape = ft.Circle(id=id, kind="circle", center=center, radius=radius)
        self.data.shapes.append(shape)
        self._tie("equal", other, id)
        self._place(center, at)

    def point(self, at: tuple[Size, Size]) -> str:
        """Add a point to build on, and give back its id."""
        self._check_here()
        x, y = self._spot(at)
        id = self._point(x, y)
        self._place(id, at)
        return id

    @_many_ids
    def arc(
        self,
        start: tuple[Size, Size] | str,
        end: tuple[Size, Size] | str,
        radius: Size,
        *,
        long: bool = False,
    ) -> Arc:
        """Add an arc from `start` to `end`, going counter-clockwise.

        Swap the two to bend it the other way. `long` goes the long way round, which is
        more than half a circle. For exactly half, the radius is half the distance
        between the ends. The id of a corner that is already there does for an end too.
        """
        a, b = self._spots(start, end)
        r = _above_zero(self._model, "The radius", radius)
        across = math.dist(a, b)
        if across == 0:
            raise ValueError("An arc can't end where it starts.")
        if r < across / 2 - 1e-6:
            message = f"The ends are {across:g} mm apart, so the radius has to be at"
            raise ValueError(f"{message} least {across / 2:g} mm.")
        self._settle(start, end)
        # The center is on the left of the way from start to end, or for a long arc on
        # the right.
        off = math.sqrt(max(0, r**2 - (across / 2) ** 2)) / across
        off = -off if long else off
        dx, dy = b[0] - a[0], b[1] - a[1]
        first, last = self._joined(start, a), self._joined(end, b)
        center = self._point((a[0] + b[0]) / 2 - dy * off, (a[1] + b[1]) / 2 + dx * off)
        id = self._arc(center, first, last)
        radius_id = self._dimension("radius", [id], radius)
        for point, at in ((first, start), (last, end)):
            if not isinstance(at, str):
                self._place(point, at)
        return Arc(id, first, last, center, radius_id)

    @_many_ids
    def conic(
        self,
        start: tuple[Size, Size] | str,
        end: tuple[Size, Size] | str,
        corner: tuple[Size, Size] | str,
        rho: Size = 0.5,
    ) -> Conic:
        """Add part of an ellipse, parabola or hyperbola from `start` to `end`.

        It leaves both of them towards `corner`, so it goes on smoothly from a line that
        points there. `rho` is how far it goes towards the corner, from 0.01 to 0.99,
        measured from halfway between the ends: less than 0.5 is an ellipse, 0.5 a
        parabola and more a hyperbola. It can be a formula with variables. The id of a
        corner that is already there does for any of the three points too.
        """
        given = (start, end, corner)
        places = self._spots(*given)
        (ax, ay), (bx, by), (cx, cy) = places
        long = math.dist(*places[:2])
        if long < 1e-5:
            raise ValueError("A conic can't end where it starts.")
        if abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) < 1e-9 * long**2:
            message = "The corner is in line with both ends, so there is no curve."
            raise ValueError(f"{message} Move it to one side.")
        _check_rho(rho, self._model)
        self._settle(*given)
        ids = [self._joined(*pair) for pair in zip(given, places, strict=True)]
        id = self._new_id("k")
        ends = dict(zip(("start", "end", "corner"), ids, strict=True))
        conic = _make(ft.Conic, id=id, kind="conic", **ends, rho=rho)
        self.data.shapes.append(conic)
        for point, at in zip(ids, given, strict=True):
            if not isinstance(at, str):
                self._place(point, at)
        return Conic(id, *ids)

    @_many_ids
    def polygon(
        self,
        sides: int,
        *,
        side: Size | None = None,
        across: Size | None = None,
        at: tuple[Size, Size] = (0, 0),
    ) -> Polygon:
        """Add a shape with equal sides, with its center at `at` and its bottom level.

        Give either `side`, how long each one is, or `across`, the distance between
        opposite sides. Only an even number of sides has those.
        """
        if isinstance(sides, bool) or not isinstance(sides, int) or sides < 3:
            raise ValueError("A polygon needs a whole number of sides, at least 3.")
        if side is not None and across is None:
            size, half = side, math.sin(math.pi / sides)
        elif across is not None and side is None:
            if sides % 2:
                message = f"With {sides} sides, none are opposite each other."
                raise ValueError(f"{message} Use `side` for the size.")
            size, half = across, math.cos(math.pi / sides)
        else:
            raise ValueError("Give a polygon either `side` or `across`.")
        x, y = self._spot(at)
        radius = _above_zero(self._model, "The size", size) / 2 / half
        center = self._point(x, y)
        first = -math.pi / 2 - math.pi / sides
        turns = [first + math.tau * i / sides for i in range(sides)]
        corners = [
            self._point(x + radius * math.cos(turn), y + radius * math.sin(turn))
            for turn in turns
        ]
        lines = [self._line(a, b) for a, b in pairwise([*corners, corners[0]])]
        self._keep_regular(lines, center)
        ends = [lines[0]] if across is None else [lines[0], lines[sides // 2]]
        size_id = self._dimension("distance", ends, size)
        self._level("horizontal", [lines[0]])
        self._place(center, at)
        return Polygon(lines, center, size_id)

    @_many_ids
    def slot(
        self, start: tuple[Size, Size], end: tuple[Size, Size], width: Size
    ) -> Slot:
        """Add a slot, from the center of one round end to the center of the other."""
        a, b = self._spot(start), self._spot(end)
        radius = _above_zero(self._model, "The width", width) / 2
        long = math.dist(a, b)
        if long == 0:
            raise ValueError("A slot can't end where it starts. Use a circle for that.")
        x, y = radius * (a[1] - b[1]) / long, radius * (b[0] - a[0]) / long
        first, last = self._point(*a), self._point(*b)
        corners = [
            self._point(at[0] + way * x, at[1] + way * y)
            for at, way in ((a, -1), (b, -1), (b, 1), (a, 1))
        ]
        lines = (self._line(*corners[:2]), self._line(*corners[2:]))
        ends = (
            self._arc(last, corners[1], corners[2]),
            self._arc(first, corners[3], corners[0]),
        )
        self._keep_slot(lines, ends)
        width_id = self._dimension("diameter", [ends[0]], width)
        self._place(first, start)
        self._place(last, end)
        return Slot(*lines, start_arc=ends[1], end_arc=ends[0], width_id=width_id)

    # What keeps a shape that isn't just lines in shape, as in the app's `shapes.ts`

    def _keep_regular(self, lines: list[str], center: str) -> None:
        """It can still move, turn and change size."""
        rule = ft.PolygonConstraint(
            id=self._new_id("c"), kind="polygon", items=lines, center=center
        )
        self.data.constraints.append(rule)

    def _keep_slot(self, lines: tuple[str, str], ends: tuple[str, str]) -> None:
        """It can still move, turn, and change length and width."""
        for line in lines:
            for end in ends:
                self._tie("tangent", line, end)
        self._tie("equal", *ends)

    @_many_ids
    def path(
        self,
        points: Sequence[tuple[Size, Size] | PathPoint | str],
        *,
        closed: bool = False,
        construction: bool = False,
    ) -> DrawnPath:
        """Add lines and curves from point to point, like the pen in the app.

        Each point is (x, y) for a corner, a `PathPoint` for a curve through it, or the
        id of a corner that is already in the sketch. Between two points it is a line,
        unless one of them bends it. `closed` goes on to the first point again. A point
        that is placed by a formula is held there, by dimensions. The others are loose.
        """
        if len(points) < 2:
            raise ValueError("A path needs more points than that.")
        self._check_corners(points)
        given: list[PathPoint | str] = []
        for point in points:
            if isinstance(point, str | PathPoint):
                given.append(point)
            else:
                given.append(PathPoint(*point, type="corner"))
        nothing = (None, None)
        handles = [nothing if isinstance(p, str) else p.handles() for p in given]
        bends = [isinstance(p, PathPoint) and p.type == "automatic" for p in given]
        if (
            closed
            and len(points) == 2
            and not any(bends)
            and not any(map(any, handles))
        ):
            raise ValueError("Two corners have nothing to close. Add another point.")
        after = [*given[1:], given[0]] if closed else given[1:]
        for one, other in zip(given, after, strict=False):
            if isinstance(one, str) and one == other:
                hint = (
                    " closed=True goes back to the first point itself."
                    if closed
                    else ""
                )
                raise ValueError(f"The path goes from {one} to itself.{hint}")
        # Refuse bad numbers before anything is added.
        places = [
            None
            if isinstance(p, str)
            else _make(ft.Point, id="p1", at=self._spot((p.x, p.y)), type=p.type)
            for p in given
        ]
        for pair in handles:
            for handle in pair:
                if handle is not None:
                    _make(ft.Point, id="p1", at=handle)

        ids: list[str] = []
        shapes: list[str] = []

        def join(a: int, b: int) -> None:
            start, end = handles[a][1], handles[b][0]
            ends = {"start": ids[a], "end": ids[b], "construction": construction}
            if start or end or bends[a] or bends[b]:
                found = {"start_handle": start, "end_handle": end}
                curve = _make(
                    ft.Curve,
                    id=self._new_id("s"),
                    kind="curve",
                    **ends,
                    **{key: value for key, value in found.items() if value},
                )
                self.data.shapes.append(curve)
                shapes.append(curve.id)
            else:
                line = _make(ft.Line, id=self._new_id("l"), kind="line", **ends)
                self.data.shapes.append(line)
                shapes.append(line.id)

        for index, (point, place) in enumerate(zip(given, places, strict=True)):
            if place is None:
                assert isinstance(point, str)
                ids.append(point)
            else:
                place.id = self._new_id("p")
                self.data.points.append(place)
                ids.append(place.id)
            if index:
                join(index - 1, index)
        if closed:
            join(len(ids) - 1, 0)
        for id, point in zip(ids, given, strict=True):
            if isinstance(point, PathPoint) and str in {type(point.x), type(point.y)}:
                self._place(id, (point.x, point.y))
        return DrawnPath(ids, shapes)

    # The pieces those are made of

    def _spot(self, at: tuple[Size, Size]) -> tuple[float, float]:
        x, y = at
        return self._length(x), self._length(y)

    def _check_corners(self, points: Iterable[object]) -> None:
        """Those that are ids have to be corners that are there."""
        there = {point.id: point for point in self.data.points}
        for point in points:
            if isinstance(point, str):
                if point not in there:
                    raise ValueError(f'Sketch "{self.id}" has no point "{point}".')
                if there[point].type != "corner":
                    raise ValueError(f"{point} is {there[point].type}, not a corner.")

    def _spots(self, *points: tuple[Size, Size] | str) -> list[tuple[float, float]]:
        """Where points are, also those that are there already."""
        self._check_corners(points)
        places = self.places if any(isinstance(it, str) for it in points) else {}
        return [places[it] if isinstance(it, str) else self._spot(it) for it in points]

    def _settle(self, *points: tuple[Size, Size] | str) -> None:
        """Write down where everything is now if some of these are there already, as
        solving starts from what is written. From old places, an arc could bend the
        other way."""
        if any(isinstance(it, str) for it in points):
            self._put(self._motion().start)

    def _joined(self, given: tuple[Size, Size] | str, at: tuple[float, float]) -> str:
        """The point that is there already, or a new one."""
        return given if isinstance(given, str) else self._point(*at)

    def _arc(self, center: str, start: str, end: str) -> str:
        """It goes counter-clockwise from start to end."""
        id = self._new_id("a")
        arc = ft.Arc(id=id, kind="arc", center=center, start=start, end=end)
        self.data.shapes.append(arc)
        return id

    def _tie(self, kind: Literal["tangent", "equal"], a: str, b: str) -> None:
        rule = ft.PairConstraint(id=self._new_id("c"), kind=kind, items=(a, b))
        self.data.constraints.append(rule)

    def _length(self, size: Size) -> float:
        return Formulas(self._model.file.variables).length(size)

    def _new_id(self, prefix: str) -> str:
        if self._ids:
            return self._ids(prefix)
        self._keep_sides()
        return self._new_id_in(self.data, prefix)

    def _new_id_in(self, sketch: ft.Sketch, prefix: str) -> str:
        return format.new_item_id(self._model.file, sketch, prefix)

    def _point(self, x: float, y: float) -> str:
        # Without rounding error, as in the app.
        point = ft.Point(id=self._new_id("p"), at=(round(x, 6), round(y, 6)))
        self.data.points.append(point)
        return point.id

    def _line(self, start: str, end: str) -> str:
        line = ft.Line(id=self._new_id("l"), kind="line", start=start, end=end)
        self.data.shapes.append(line)
        return line.id

    def _level(self, kind: Literal["horizontal", "vertical"], items: list[str]) -> None:
        rule = ft.LevelConstraint(id=self._new_id("c"), kind=kind, items=items)
        self.data.constraints.append(rule)

    def _dimension(
        self,
        kind: Literal["horizontal", "vertical", "distance", "radius", "diameter"],
        items: list[str],
        value: Size,
    ) -> str:
        id = self._new_id("d")
        self.data.dimensions.append(
            ft.Dimension(id=id, kind=kind, items=items, value=value)
        )
        return id

    def _place(self, point: str, at: tuple[Size, Size]) -> None:
        """Tie a point to the origin, by constraints where a distance would be 0."""
        pair = ["origin", point]
        if at[0] == 0 and at[1] == 0:
            rule = ft.PairConstraint(
                id=self._new_id("c"), kind="coincident", items=(point, "origin")
            )
            self.data.constraints.append(rule)
            return
        for kind, across, value in (
            ("horizontal", "vertical", at[0]),
            ("vertical", "horizontal", at[1]),
        ):
            if value == 0:
                self._level(across, pair)
            else:
                self._dimension(kind, pair, self._positive(value))

    def _positive(self, value: Size) -> Size:
        """A dimension is never negative. Where the point is drawn gives its side."""
        if self._length(value) >= 0:
            return value
        if not isinstance(value, str):
            return -value
        single = re.fullmatch(r"\s*-\s*([^-+]+)", value)
        return single[1] if single else f"-({value})"


guard_all(__name__, made=(PathPoint, Width))
