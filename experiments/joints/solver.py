"""A small joint solver on the positions and turns of parts, for the trial of issue 42.

Every part has six unknowns: where its center is, and how it is turned. A joint is a few
equations between two parts. A drag moves along what the joints leave free, by as little
as possible, and then puts the parts exactly together again.
"""

from dataclasses import dataclass, field, replace

import numpy as np

type Array = np.ndarray

TOGETHER = 1e-10  # mm, how well joints are met after every step
SIZE = 50.0  # mm. A turn counts as the movement this far from the center of the part
RANK = 1e-7  # singular values below this part of the largest count as 0
FOLD = 1e-4  # the same, for being so close to a fold that the way on can't be trusted
TURN = 0.2  # radians, how far a part turns at most in one step of a drag
STEPS = 10  # steps in one pull, at most. What is left is done by the next pull

X, Y, Z = np.eye(3)
BACK = np.array([1.0, -1, -1, -1])

# What each joint holds: directions of the first part's frame along which the origins
# stay together, and pairs of directions (first part, second part) that stay square.
AXIS = ((X, Z), (Y, Z))
ALL_TURNS = (*AXIS, (X, Y))
HOLDS = {
    "rigid": ((X, Y, Z), ALL_TURNS),
    "revolute": ((X, Y, Z), AXIS),
    "slider": ((X, Y), ALL_TURNS),
    "cylindrical": ((X, Y), AXIS),
    "pin-slot": ((Y, Z), AXIS),  # turns about z, slides along x
    "planar": ((Z,), AXIS),
    "ball": ((X, Y, Z), ()),
}


def quaternion(turn: Array) -> Array:
    angle = np.linalg.norm(turn, axis=-1, keepdims=True)
    # sin(a/2)/a, also right at 0
    return np.concatenate(
        [np.cos(angle / 2), turn * np.sinc(angle / (2 * np.pi)) / 2], axis=-1
    )


def multiply(p: Array, q: Array) -> Array:
    a, u = p[..., :1], p[..., 1:]
    b, v = q[..., :1], q[..., 1:]
    dot = (u * v).sum(-1, keepdims=True)
    return np.concatenate([a * b - dot, a * v + b * u + np.cross(u, v)], axis=-1)


def matrices(q: Array) -> Array:
    w, x, y, z = q.T
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
            [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
            [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
        ]
    ).transpose(2, 0, 1)


def cross(a: Array, b: Array) -> Array:
    """np.cross is slow on small arrays."""
    a0, a1, a2 = a[..., 0], a[..., 1], a[..., 2]
    b0, b1, b2 = b[..., 0], b[..., 1], b[..., 2]
    return np.stack([a1 * b2 - a2 * b1, a2 * b0 - a0 * b2, a0 * b1 - a1 * b0], axis=-1)


@dataclass(frozen=True)
class Joint:
    """`at_a` and `at_b` are where it sits on each part, from the part's center, and the
    columns of `frame_a` and `frame_b` its x, y and z there."""

    id: str
    kind: str
    a: int
    b: int
    at_a: Array
    at_b: Array
    frame_a: Array
    frame_b: Array
    holds: bool = True


@dataclass(frozen=True)
class Link:
    """A Motion Link: value of `second` = `ratio` * value of `first` + `offset`.
    Values are in radians for a turn and mm for a slide."""

    id: str
    first: str
    second: str
    ratio: float
    offset: float = 0.0


@dataclass(frozen=True)
class Pose:
    at: Array  # n x 3
    turn: Array  # n x 4, quaternions
    turns: Array  # last value of each joint's turn, which keeps count of full turns
    # Worked out from those: each joint's x, y, z and arm, as seen from either part.
    on_a: Array  # joints x 3 x 4
    on_b: Array


@dataclass
class Report:
    freedoms: int
    loose_parts: list[str]
    loose_joints: list[str]
    repeated: list[str]
    clashing: list[str]
    gap: float


@dataclass
class Assembly:
    """Part 0 is the ground."""

    parts: list[str]
    centers: Array
    joints: list[Joint]
    links: list[Link] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.prepare()

    def prepare(self) -> None:
        along, square = [], []
        self.owner_of_row: list[str] = []
        owners = []
        for number, joint in enumerate(self.joints):
            slides, turns = HOLDS[joint.kind] if joint.holds else ((), ())
            for u in slides:
                along.append((number, u))
                self.owner_of_row.append(joint.id)
            for u, v in turns:
                square.append((number, u, v))
                owners.append(joint.id)
        self.owner_of_row += owners + [link.id for link in self.links]
        js = self.joints
        self.a = np.array([j.a for j in js])
        self.b = np.array([j.b for j in js])
        self.sit_a = np.array([np.column_stack([j.frame_a, j.at_a]) for j in js])
        self.sit_b = np.array([np.column_stack([j.frame_b, j.at_b]) for j in js])
        self.i1 = np.array([i for i, _ in along], dtype=int)
        self.u1 = np.array([u.argmax() for _, u in along], dtype=int)
        self.i2 = np.array([i for i, *_ in square], dtype=int)
        self.u2 = np.array([u.argmax() for _, u, _ in square], dtype=int)
        self.v2 = np.array([v.argmax() for *_, v in square], dtype=int)
        self.a1, self.b1 = self.a[self.i1], self.b[self.i1]
        self.a2, self.b2 = self.a[self.i2], self.b[self.i2]
        self.number = {j.id: i for i, j in enumerate(js)}
        # What a pin-slot, slider or cylindrical joint is said to be "at" is its slide.
        self.slides = {
            i: 0 if j.kind == "pin-slot" else 2
            for i, j in enumerate(js)
            if j.kind in ("pin-slot", "slider", "cylindrical")
        }

    def start(self) -> Pose:
        """Every part where it was drawn."""
        n = len(self.parts)
        return self.pose(
            self.centers, np.tile([1.0, 0, 0, 0], (n, 1)), np.zeros(len(self.joints))
        )

    def pose(self, at: Array, turn: Array, last: Array) -> Pose:
        rot = matrices(turn)
        on_a, on_b = rot[self.a] @ self.sit_a, rot[self.b] @ self.sit_b
        xs = on_b[:, :, 0]
        now = np.arctan2((on_a[:, :, 1] * xs).sum(1), (on_a[:, :, 0] * xs).sum(1))
        turns = now + 2 * np.pi * np.rint((last - now) / (2 * np.pi))
        return Pose(at, turn, turns, on_a, on_b)

    # Values of joints

    def value(self, pose: Pose, id: str) -> float:
        i = self.number[id]
        if i not in self.slides:
            return float(pose.turns[i])
        return self._value_row(pose, i)[0]

    def _value_row(self, pose: Pose, i: int) -> tuple[float, Array]:
        """The value of a joint, and how it changes with every unknown."""
        a, b = self.a[i], self.b[i]
        row = np.zeros((len(self.parts), 6))
        if i not in self.slides:
            z = pose.on_a[i, :, 2]
            row[a, 3:] = -z
            row[b, 3:] = z
            return float(pose.turns[i]), row.ravel()
        u, ra, rb = (
            pose.on_a[i, :, self.slides[i]],
            pose.on_a[i, :, 3],
            pose.on_b[i, :, 3],
        )
        apart = pose.at[b] + rb - pose.at[a] - ra
        row[a, :3] = -u
        row[a, 3:] = cross(u, apart) - cross(ra, u)
        row[b, :3] = u
        row[b, 3:] = cross(rb, u)
        return float(u @ apart), row.ravel()

    # Equations

    def equations(
        self, pose: Pose, held: dict[str, float] | None = None, jacobian: bool = True
    ) -> tuple[Array, Array]:
        """How far off every equation is, in mm, and how that changes when parts move.
        `held` are joints that are held at a value, as the joint's slider does."""
        n = len(self.parts)
        a1, b1, a2, b2 = self.a1, self.b1, self.a2, self.b2
        u1 = pose.on_a[self.i1, :, self.u1]
        ra, rb = pose.on_a[self.i1, :, 3], pose.on_b[self.i1, :, 3]
        apart = pose.at[b1] + rb - pose.at[a1] - ra
        u2 = pose.on_a[self.i2, :, self.u2]
        v2 = pose.on_b[self.i2, :, self.v2]
        m1, m2 = len(a1), len(a2)
        extra = len(self.links) + len(held or ())
        off = np.empty(m1 + m2 + extra)
        off[:m1] = (u1 * apart).sum(1)
        off[m1 : m1 + m2] = SIZE * (u2 * v2).sum(1)
        rows = np.zeros((m1 + m2 + extra, 6 * n))
        if jacobian:
            by_part = rows[: m1 + m2].reshape(m1 + m2, n, 6)
            r1, r2 = np.arange(m1), np.arange(m1, m1 + m2)
            by_part[r1, a1, :3] = -u1
            by_part[r1, a1, 3:] = cross(u1, apart) - cross(ra, u1)
            by_part[r1, b1, :3] = u1
            by_part[r1, b1, 3:] = cross(rb, u1)
            across = SIZE * cross(u2, v2)
            by_part[r2, a2, 3:] = across
            by_part[r2, b2, 3:] = -across
        at = m1 + m2
        for link in self.links:
            x, dx = self._value_row(pose, self.number[link.first])
            y, dy = self._value_row(pose, self.number[link.second])
            scale = 1.0 if self.number[link.second] in self.slides else SIZE
            off[at] = scale * (y - link.ratio * x - link.offset)
            rows[at] = scale * (dy - link.ratio * dx)
            at += 1
        for id, wanted in (held or {}).items():
            value, dv = self._value_row(pose, self.number[id])
            scale = 1.0 if self.number[id] in self.slides else SIZE
            off[at] = scale * (value - wanted)
            rows[at] = scale * dv
            at += 1
        # The ground doesn't move. Turns are counted in mm too, so lengths compare.
        rows = rows[:, 6:]
        rows.reshape(-1, n - 1, 6)[:, :, 3:] /= SIZE
        return off, rows

    def moved(self, pose: Pose, step: Array) -> Pose:
        step = step.reshape(-1, 6)
        at = pose.at.copy()
        at[1:] += step[:, :3]
        turn = pose.turn.copy()
        turn[1:] = multiply(quaternion(step[:, 3:] / SIZE), turn[1:])
        turn /= np.linalg.norm(turn, axis=1, keepdims=True)
        return self.pose(at, turn, pose.turns)

    def gap(self, pose: Pose) -> float:
        return float(np.abs(self.equations(pose, jacobian=False)[0]).max(initial=0))

    # Solving

    def settle(
        self,
        pose: Pose,
        held: dict[str, float] | None = None,
        tries: int = 40,
        good: float = TOGETHER,
    ) -> tuple[Pose, float]:
        """Put parts together with the least movement. Gives the largest gap left."""
        off, rows = self.equations(pose, held, jacobian=False)
        size = np.abs(off).max(initial=0)
        best, stuck, solver = size, 0, None
        for _ in range(tries):
            if size <= good or stuck == 6:
                break
            if solver is None:
                off, rows = self.equations(pose, held)
                solver = inverse(rows)
            step = -solver @ off
            most = np.abs(step.reshape(-1, 6)[:, 3:]).max() / SIZE
            if most > 0.5:
                step *= 0.5 / most
            pose = self.moved(pose, step)
            off, _ = self.equations(pose, held, jacobian=False)
            before, size = size, np.abs(off).max(initial=0)
            if size > 0.01 * before:  # it isn't getting there quickly, so look again
                solver = None
            stuck = 0 if size < 0.95 * best else stuck + 1
            best = min(best, size)
        return pose, float(size)

    def drive(self, pose: Pose, id: str, value: float) -> Pose | None:
        """Bring a joint to a value, as its slider does. None if it can't get there."""
        most = 5.0 if self.number[id] in self.slides else 0.1
        last = None
        while abs(left := value - self.value(pose, id)) > 0:
            step = float(np.clip(left, -most, most))
            wanted = value if step == left else self.value(pose, id) + step
            guess = pose
            if last is not None:  # carry on the way it was going
                guess = self.moved(pose, last[0] * step / last[1])
            found, size = self.settle(guess, {id: wanted}, 15)
            if size > TOGETHER:
                if most < 1e-4:
                    return None
                most /= 2
                continue
            last = (self.between(pose, found), step)
            pose = found
            if wanted == value:
                break
        return pose

    def between(self, old: Pose, new: Pose) -> Array:
        """The step from one pose to a close one."""
        turned = multiply(new.turn, old.turn * BACK)
        turned = np.where(turned[:, :1] < 0, -turned, turned)
        step = np.concatenate([new.at - old.at, 2 * SIZE * turned[:, 1:]], axis=1)
        return step[1:].ravel()

    # Saying what is wrong

    def diagnose(self, pose: Pose) -> Report:
        pose, size = self.settle(pose)
        if size > 1e-6:
            return Report(0, [], [], [], self._clashing(pose), size)
        spots = [pose, *self._nearby(pose)]
        # Some positions, such as a straight arm, seem to have more freedom than there is.
        # What has moved a bit shows the real number.
        ranks, frees = zip(*(self._free(p) for p in spots), strict=True)
        best = int(np.argmax(ranks))
        there, free = spots[best], frees[best]
        # At a dead point some parts stand still, so a part that moves anywhere counts.
        free_at = [
            (p, f)
            for p, r, f in zip(spots, ranks, frees, strict=True)
            if r == max(ranks)
        ]
        if len(spots) == 1:  # nothing got anywhere, so what seems free is not
            free = free[:, :0]
            free_at = []
        _, rows = self.equations(there)
        names = np.array(self.owner_of_row)
        rank = ranks[best]
        repeated = [
            id
            for id in dict.fromkeys(self.owner_of_row)
            if rank_of(rows[names != id]) == rank
        ]
        moves = np.zeros(len(self.parts) - 1)
        turns = np.zeros(len(self.joints))
        for where, f in free_at:
            by_part = np.abs(by_parts(f)).max(axis=(1, 2), initial=0)
            moves = np.maximum(moves, by_part)
            for i in range(len(self.joints)):
                change = self._value_row(where, i)[1][6:] @ scaled(f)
                turns[i] = max(turns[i], np.abs(change).max(initial=0))
        parts = [p for p, m in zip(self.parts[1:], moves, strict=True) if m > 1e-6]
        loose = [j.id for j, t in zip(self.joints, turns, strict=True) if t > 1e-6]
        return Report(free.shape[1], parts, loose, repeated, [], size)

    def _free(self, pose: Pose) -> tuple[int, Array]:
        _, rows = self.equations(pose)
        return split(rows)[:2]

    def _nearby(self, pose: Pose) -> list[Pose]:
        free = split(self.equations(pose)[1], FOLD)[1]
        chance = np.random.default_rng(1)
        found = []
        for _ in range(4 if free.shape[1] else 0):
            step = free @ chance.normal(size=free.shape[1])
            step *= 0.05 * SIZE / np.abs(step).max()
            for sign in (1, -1):
                there, size = self.settle(self.moved(pose, sign * step))
                far = np.linalg.norm(self.between(pose, there))
                if size <= 1e-9 and far > 0.2 * np.linalg.norm(step):
                    found.append(there)
        return found

    def _clashing(self, pose: Pose) -> list[str]:
        """The fewest joints that can't all be met: without any one of them, the rest
        can. Later ones are kept for last, so the newest is named if it is to blame."""
        needed = [*self.joints, *self.links]
        for one in list(needed):
            fewer = [j for j in needed if j is not one]
            if not self._only(fewer)._can_meet(pose):
                needed = fewer
        return [j.id for j in needed]

    def _only(self, keep: list[Joint | Link]) -> "Assembly":
        joints = [replace(j, holds=any(j is k for k in keep)) for j in self.joints]
        links = [link for link in self.links if any(link is k for k in keep)]
        return Assembly(self.parts, self.centers, joints, links)

    def _can_meet(self, pose: Pose) -> bool:
        chance = np.random.default_rng(2)
        for _ in range(4):
            if self.settle(pose)[1] <= 1e-6:
                return True
            pose = self.moved(
                pose, chance.normal(0, 0.1 * SIZE, 6 * (len(self.parts) - 1))
            )
        return False


def by_parts(free: Array) -> Array:
    return free.reshape(len(free) // 6, 6, free.shape[1])


def scaled(free: Array) -> Array:
    """From steps that count turns in mm to steps in radians."""
    out = free.copy()
    by_parts(out)[:, 3:] /= SIZE
    return out


def split(rows: Array, least: float = RANK) -> tuple[int, Array, Array]:
    """The rank, what is free, and the singular values."""
    _, s, vt = np.linalg.svd(rows, full_matrices=True)
    rank = int((s > least * s[0]).sum()) if len(s) else 0
    return rank, vt[rank:].T, s


def rank_of(rows: Array) -> int:
    s = np.linalg.svd(rows, compute_uv=False)
    return int((s > RANK * s[0]).sum()) if len(s) else 0


def inverse(rows: Array) -> Array:
    """Gives the smallest step that meets the equations as well as possible."""
    u, s, vt = np.linalg.svd(rows, full_matrices=False)
    keep = s > RANK * s[0]
    return (vt[keep].T / s[keep]) @ u[:, keep].T


class Drag:
    """Pulls a spot on a part towards the mouse. `view` has the directions of the screen
    as rows, so depth doesn't count."""

    def __init__(
        self, assembly: Assembly, pose: Pose, part: int, spot: Array, view: Array
    ) -> None:
        self.assembly, self.pose, self.part, self.view = assembly, pose, part, view
        rot = matrices(pose.turn)[part]
        self.local = rot.T @ (np.asarray(spot) - pose.at[part])
        here = split(assembly.equations(pose)[1], FOLD)[1]
        near = [(p, assembly._free(p)[1]) for p in assembly._nearby(pose)]
        self.freedoms = min(free.shape[1] for free in [here, *(f for _, f in near)])
        self.last: Array | None = None  # what was free one step ago
        if here.shape[1] > self.freedoms and near:
            # It starts in a fold, and nothing says which way it came. So it takes the way
            # that moves the least for what the mouse holds.
            def effort(there: Pose) -> float:
                held = np.linalg.norm(self.where(there) - self.where(pose))
                return float(
                    np.linalg.norm(assembly.between(pose, there)) / max(held, 1e-9)
                )

            ways = [n for n in near if n[1].shape[1] == self.freedoms]
            self.last = min(ways, key=lambda n: effort(n[0]))[1]
        self.damping = 1e-6
        self.steps = 0

    def where(self, pose: Pose | None = None) -> Array:
        pose = pose or self.pose
        return pose.at[self.part] + matrices(pose.turn)[self.part] @ self.local

    def pull(self, mouse: Array) -> Pose:
        """`mouse` is in the directions of the screen."""
        done = 0
        while done < STEPS:
            _, rows = self.assembly.equations(self.pose)
            _, free, _ = split(rows, FOLD)
            if free.shape[1] > self.freedoms and self.last is not None:
                # In a fold, two ways to go meet. Carry on in the one we came by.
                free = np.linalg.qr(free @ (free.T @ self.last))[0]
            arm = self.where() - self.pose.at[self.part]
            pull = np.zeros((3, rows.shape[1]))
            first = 6 * (self.part - 1)
            pull[:, first : first + 3] = np.eye(3)
            pull[:, first + 3 : first + 6] = (
                np.array(
                    [[0, arm[2], -arm[1]], [-arm[2], 0, arm[0]], [arm[1], -arm[0], 0]]
                )
                / SIZE
            )
            ways = self.view @ pull @ free
            left = mouse - self.view @ self.where()
            size = np.linalg.norm(ways)
            if size < 1e-9 or not left.any():
                break
            moved = False
            while done < STEPS and self.damping < 1e6:
                done += 1
                f = free.shape[1]
                z = np.linalg.solve(
                    ways.T @ ways + self.damping * size**2 * np.eye(f), ways.T @ left
                )
                step = free @ z
                most = np.abs(step.reshape(-1, 6)[:, 3:]).max() / SIZE
                if most > TURN:
                    step *= TURN / most
                length = np.linalg.norm(step)
                if length < 1e-3:
                    self.damping = max(self.damping / 10, 1e-6)
                    self.steps += done
                    return self.pose
                guess = self.assembly.moved(self.pose, step)
                there, gap = self.assembly.settle(guess, tries=8)
                bent = np.linalg.norm(self.assembly.between(guess, there))
                closer = np.linalg.norm(
                    mouse - self.view @ self.where(there)
                ) < np.linalg.norm(left)
                if gap <= TOGETHER and bent < 0.3 * length and closer:
                    self.pose, self.last, moved = there, free, True
                    self.damping = max(self.damping / 10, 1e-6)
                    break
                self.damping = max(self.damping * 10, 1e-2)
            if not moved:
                self.damping = 1e-2
                break
        self.steps += done
        return self.pose
