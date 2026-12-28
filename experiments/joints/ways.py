"""Three ways to do a drag, with the same few functions, so the same tests fit them all."""

import mujoco
import numpy as np
from scipy.optimize import least_squares

from checks import rotation
from solver import SIZE, Array, Assembly, Drag, Pose, matrices

FLAT = np.eye(3)[:2]  # looking straight at the xy plane


class Own:
    name = "our own"

    def __init__(self, assembly: Assembly, part: int, spot: Array) -> None:
        self.drag = Drag(assembly, assembly.start(), part, spot, FLAT)

    def pull(self, mouse: Array) -> None:
        self.drag.pull(mouse)

    def where(self) -> Array:
        return self.drag.where()

    def places(self) -> tuple[Array, list[Array]]:
        pose = self.drag.pose
        return pose.at, [rotation(q) for q in pose.turn]


# With 1e4 the joints hold better, but it is four times slower and lags behind the mouse.
JOINTS = 1e2


class General:
    """SciPy's least squares: the joints weigh a lot, the mouse some, moving a little. Its
    other method, "lm", was slower still."""

    name = "SciPy"

    def __init__(self, assembly: Assembly, part: int, spot: Array) -> None:
        self.assembly, self.pose, self.part = assembly, assembly.start(), part
        self.local = spot - assembly.centers[part]

    def where(self, pose: Pose | None = None) -> Array:
        pose = pose or self.pose
        return pose.at[self.part] + matrices(pose.turn)[self.part] @ self.local

    def pull(self, mouse: Array) -> None:
        start, count = self.pose, 6 * (len(self.assembly.parts) - 1)

        def off(x: Array) -> Array:
            pose = self.assembly.moved(start, x)
            joints = self.assembly.equations(pose, jacobian=False)[0]
            return np.concatenate(
                [JOINTS * joints, self.where(pose)[:2] - mouse, 1e-3 * x]
            )

        def slopes(x: Array) -> Array:
            # Near x = 0, which holds for the small steps of a drag.
            pose = self.assembly.moved(start, x)
            joints = self.assembly.equations(pose)[1]
            arm = self.where(pose) - pose.at[self.part]
            pull = np.zeros((2, count))
            first = 6 * (self.part - 1)
            pull[:, first : first + 2] = np.eye(2)
            pull[:, first + 5] = np.array([-arm[1], arm[0]]) / SIZE
            return np.concatenate([JOINTS * joints, pull, 1e-3 * np.eye(count)])

        found = least_squares(
            off, np.zeros(count), slopes, ftol=1e-14, xtol=1e-12, max_nfev=30
        )
        self.pose = self.assembly.moved(start, found.x)

    def places(self) -> tuple[Array, list[Array]]:
        return self.pose.at, [rotation(q) for q in self.pose.turn]


UNIT = 100.0  # mm in one of MuJoCo's units, as it is made for sizes near 1


class Physics:
    """MuJoCo: parts with a mass in thick syrup, pulled by a spring. It keeps the parts in
    a tree, and closes loops with soft constraints.

    `uv run measure.py settings` shows why it has these numbers."""

    name = "MuJoCo"

    def __init__(
        self,
        assembly: Assembly,
        part: int,
        spot: Array,
        step: float = 0.0005,
        spring: float = 5000,
        syrup: float = 5,
    ) -> None:
        self.assembly, self.part = assembly, part
        self.spring, self.syrup = spring, syrup
        self.model = mujoco.MjModel.from_xml_string(self._xml(step))
        self.data = mujoco.MjData(self.model)
        mujoco.mj_forward(self.model, self.data)
        self.local = (spot - assembly.centers[part]) / UNIT
        self.repeat = round(1 / 60 / step)

    def _xml(self, step: float) -> str:
        s = self.assembly
        linked = {id for link in s.links for id in (link.first, link.second)}
        order = sorted(
            s.joints, key=lambda j: (j.id not in linked, j.kind == "revolute")
        )
        group = list(range(len(s.parts)))
        inside, loops = [], []
        for j in order:
            if group[j.a] == group[j.b]:
                loops.append(j)
                continue
            inside.append(j)
            old, new = group[j.b], group[j.a]
            group = [new if g == old else g for g in group]

        def text(v: Array) -> str:
            return " ".join(f"{x:.17g}" for x in v)

        def body(part: int, above: int) -> str:
            inner = ""
            for j in inside:
                if j in done or part not in (j.a, j.b):
                    continue
                done.append(j)
                child = j.b if j.a == part else j.a
                at = (j.at_b if child == j.b else j.at_a) / UNIT
                sign = 1 if child == j.b else -1
                turn = (
                    f'<joint name="{j.id}" type="hinge" pos="{text(at)}" '
                    f'axis="{text(sign * j.frame_a[:, 2])}"/>'
                )
                axis = {"pin-slot": 0, "slider": 2}.get(j.kind)
                if axis is not None:
                    slide = f'<joint type="slide" axis="{text(j.frame_a[:, axis])}"/>'
                    turn = "" if j.kind == "slider" else turn
                    # The slot belongs to the first part.
                    turn = slide + turn if child == j.b else turn + slide
                inner += (
                    f'<body name="{s.parts[child]}" '
                    f'pos="{text((s.centers[child] - s.centers[part]) / UNIT)}">{turn}'
                    f'<inertial pos="0 0 0" mass="1" diaginertia=".25 .25 .25"/>'
                    f"{body(child, part)}</body>"
                )
            return inner

        done: list = []
        tree = body(0, -1)
        hold = 'solref="0.002 1" solimp="0.9999 0.9999 0.001"'
        close = ""
        for j in loops:
            assert j.kind == "revolute"
            for z in (-20, 20):  # two balls make a hinge
                spot = (j.at_a + z * j.frame_a[:, 2]) / UNIT
                one, two = (j.a, j.b) if j.a else (j.b, j.a)
                if not j.a:
                    spot = (j.at_b + z * j.frame_b[:, 2]) / UNIT
                other = s.parts[two] if two else "world"
                close += (
                    f'<connect body1="{s.parts[one]}" body2="{other}" '
                    f'anchor="{text(spot)}" {hold}/>'
                )
        for link in s.links:
            close += (
                f'<joint joint1="{link.second}" joint2="{link.first}" '
                f'polycoef="0 {link.ratio} 0 0 0" {hold}/>'
            )
        return (
            f'<mujoco><compiler angle="radian"/><option timestep="{step}" gravity="0 0 0" '
            f'integrator="implicitfast" iterations="100" tolerance="1e-14"/>'
            f'<default><joint damping="{self.syrup}"/></default>'
            f"<worldbody>{tree}</worldbody><equality>{close}</equality></mujoco>"
        )

    def _body(self) -> int:
        return self.model.body(self.assembly.parts[self.part]).id

    def where(self) -> Array:
        b = self._body()
        return UNIT * (self.data.xpos[b] + self.data.xmat[b].reshape(3, 3) @ self.local)

    def pull(self, mouse: Array) -> None:
        d, b = self.data, self._body()
        for _ in range(self.repeat):
            spot = d.xpos[b] + d.xmat[b].reshape(3, 3) @ self.local
            force = np.zeros(3)
            force[:2] = self.spring * (mouse / UNIT - spot[:2])
            d.qfrc_applied[:] = 0
            mujoco.mj_applyFT(
                self.model, d, force, np.zeros(3), spot, b, d.qfrc_applied
            )
            mujoco.mj_step(self.model, d)
        mujoco.mj_kinematics(self.model, d)

    def places(self) -> tuple[Array, list[Array]]:
        ids = [
            self.model.body(p if i else 0).id for i, p in enumerate(self.assembly.parts)
        ]
        at = self.data.xpos[ids] * UNIT
        return at, [self.data.xmat[i].reshape(3, 3).copy() for i in ids]
