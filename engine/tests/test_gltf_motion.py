"""The ready-made motion in an exported `.glb`, played by the rules of glTF alone and
compared with where the engine has the parts."""

import math
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from dormant import dormant
from test_gltf import Glb, hinge, plates

import everydaycad as ecad
from everydaycad.api import Joint, Part
from everydaycad.format import ImpossibleMotion

EXAMPLES = Path(__file__).parents[2] / "examples"
UP = (0, 0, 1)
Y_UP = np.array([[1, 0, 0, 0], [0, 0, 1, 0], [0, -1, 0, 0], [0, 0, 0, 1]], dtype=float)


def turned(turn: Any) -> np.ndarray:
    x, y, z, w = np.array(turn) / np.linalg.norm(turn)
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
            [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
            [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
        ]
    )


class Player:
    """Plays the only animation of a file."""

    def __init__(self, path: Path) -> None:
        self.glb = Glb(path)
        [self.motion] = self.glb.json["animations"]
        self.tracks = {
            (channel["target"]["node"], channel["target"]["path"]): sampler
            for channel in self.motion["channels"]
            for sampler in [self.motion["samplers"][channel["sampler"]]]
        }
        self.times = self.read(self.motion["samplers"][0]["input"], 1)[:, 0]

    def read(self, index: int, width: int) -> np.ndarray:
        return self.glb._list(index, np.float32, width).astype(float)

    def value(self, node: int, path: str, share: float, rest: list[float]) -> Any:
        sampler = self.tracks.get((node, path))
        if sampler is None:
            return np.array(rest)
        times = self.read(sampler["input"], 1)[:, 0]
        values = self.read(sampler["output"], len(rest))
        assert len(times) == len(values)
        time = share * times[-1]
        after = min(max(int(np.searchsorted(times, time)), 1), len(times) - 1)
        by = (time - times[after - 1]) / (times[after] - times[after - 1])
        a, b = values[after - 1], values[after]
        return a + (b - a) * by  # Blender blends turns like this too.

    def places(self, share: float | None = None) -> dict[str, np.ndarray]:
        """Where each node is in the scene. Without a share, as the file has it."""
        nodes = self.glb.nodes
        found: dict[str, np.ndarray] = {}

        def visit(index: int, holder: np.ndarray) -> None:
            node = nodes[index]
            at: Any = node["translation"]
            turn: Any = node.get("rotation", [0, 0, 0, 1])
            if share is not None:
                at = self.value(index, "translation", share, at)
                turn = self.value(index, "rotation", share, turn)
            own = np.eye(4)
            own[:3, :3], own[:3, 3] = turned(turn), at
            found[node["extras"]["part"]] = holder @ own
            for child in node.get("children", []):
                visit(child, holder @ own)

        for root in self.glb.json["scenes"][0]["nodes"]:
            visit(root, np.eye(4))
        return found


def in_scene(part: Part) -> np.ndarray:
    """Where the engine has a part, in meters with Y up."""
    placing = part._placing
    place = np.eye(4)
    place[:3, :3], place[:3, 3] = placing.matrix, np.array(placing.moved) / 1000
    return Y_UP @ place @ np.linalg.inv(Y_UP)


def check(
    path: Path,
    model: ecad.Model,
    drive: Callable[[float], object],
    shares: tuple[float, ...] = (0, 0.13, 0.25, 0.5, 0.71, 1),
) -> Player:
    """Drives the model itself, and compares every corner of every part."""
    player = Player(path)
    parts = {id: part for id, part in model.parts.items() if id in player.glb.parts}
    before = {
        id: np.linalg.inv(in_scene(part)) @ player.places()[id]
        for id, part in parts.items()
    }
    for share in shares:
        drive(share)
        found = player.places(share)
        for id, part in parts.items():
            corners = np.column_stack(
                [
                    player.glb.mesh(id)[0],
                    np.ones(1_000_000)[: len(player.glb.mesh(id)[0])],
                ]
            )
            off = corners @ (found[id] - in_scene(part) @ before[id]).T
            assert np.linalg.norm(off, axis=1).max() * 1000 < 0.02, (id, share)
    return player


def test_a_loop_goes_all_the_way_round(tmp_path: Path):
    model = ecad.open(EXAMPLES / "four-bar.ecad.json")
    main = model.joints["main-pin"]
    before = {id: part._placing for id, part in model.parts.items()}
    path = model.export(tmp_path / "bar.glb", motion=ecad.Motion(main, seconds=3))
    assert {id: part._placing for id, part in model.parts.items()} == before

    player = check(path, model, lambda share: main.drive(angle=360 * share))
    assert player.motion["name"] == "Main pin"
    assert player.motion["extras"] == {
        "joint": "main-pin",
        "moves": "turn",
        "from": 0,
        "to": 360,
    }
    assert player.times[0] == 0
    assert player.times[-1] == 3
    moving = {player.glb.nodes[node]["extras"]["part"] for node, _ in player.tracks}
    assert moving == {"crank", "rod", "rocker"}
    # What hangs on a hinge only turns.
    assert {path for _, path in player.tracks} == {"rotation"}


def test_the_joint_that_closes_a_loop_is_named(tmp_path: Path):
    model = ecad.open(EXAMPLES / "four-bar.ecad.json")
    glb = Glb(model.export(tmp_path / "bar.glb"))
    assert "animations" not in glb.json
    found = {
        id: node["extras"]["loops"]
        for id, node in glb.parts.items()
        if "loops" in node["extras"]
    }
    [(on, [loop])] = found.items()
    other = loop["other"]
    assert {on, other} == set(model.joints[loop["id"]].data.parts)
    assert loop["kind"] == "revolute"
    # It is at the same spot, seen from either of its parts.
    places = Player.places(_still(glb))
    spots = [
        places[id] @ [*loop[key], 1] for id, key in ((on, "at"), (other, "other_at"))
    ]
    assert np.allclose(spots[0], spots[1], atol=1e-7)
    assert np.allclose(np.abs(places[on][:3, :3] @ loop["axis"]), (0, 1, 0), atol=1e-6)


def _still(glb: Glb) -> Player:
    player = Player.__new__(Player)
    player.glb = glb
    return player


def test_the_limits_are_the_range(tmp_path: Path):
    model = ecad.open(EXAMPLES / "two-plates.ecad.json")
    pin = model.joints["pin"]
    pin.drive(angle=20)
    motion = ecad.Motion(pin, name="Swing")
    player = check(
        model.export(tmp_path / "a.glb", motion=motion),
        model,
        lambda share: pin.drive(angle=-90 + 180 * share),
    )
    assert player.motion["name"] == "Swing"
    model.set_variable("far", 45)
    motion = ecad.Motion(pin, angle=("far", None))
    path = model.export(tmp_path / "b.glb", motion=motion)
    check(path, model, lambda share: pin.drive(angle=45 + 45 * share))


def gears(ratio: str) -> tuple[ecad.Model, Joint]:
    model, [a, b, c] = plates("A", "B", "C")
    hinge(model, a, b, (20, 0, 0))
    big = model.add_revolute("Big", a, c, at=(40, 0, 0), direction=UP)
    small = model.joints["Pin"]
    model.add_motion_link("Gears", small, big, ratio, reverse=True)
    return model, small


@pytest.mark.parametrize("ratio", ["20 / 40", dormant("5")])
def test_gears_make_several_turns(tmp_path: Path, ratio: str):
    model, small = gears(ratio)
    motion = ecad.Motion(small, angle=(-90, 720), seconds=8)
    path = model.export(tmp_path / "gears.glb", motion=motion)
    player = check(path, model, lambda share: small.drive(angle=-90 + 810 * share))
    # No turn looks like a shorter one the other way.
    for (_, kind), sampler in player.tracks.items():
        assert kind == "rotation"
        turns = player.read(sampler["output"], 4)
        assert ((turns[1:] * turns[:-1]).sum(axis=1) > 0.99).all()


def test_a_wheel_that_is_too_fast_to_see(tmp_path: Path):
    model, small = gears("50")
    with pytest.raises(ImpossibleMotion, match=r"Give it 6\.7 seconds or more"):
        model.export(tmp_path / "a.glb", motion=ecad.Motion(small, seconds=0.5))


def test_scissors_open_the_way_the_model_has_them(tmp_path: Path):
    """At 0 they lie flat, and could go on from there in two ways."""
    model = ecad.open(EXAMPLES / "scissors.ecad.json")
    cross = model.joints["right-cross"]
    assert cross.angle == pytest.approx(90)
    motion = ecad.Motion(cross, angle=(0, 180))
    player = Player(model.export(tmp_path / "scissors.glb", motion=motion))
    rest, halfway = player.places(), player.places(0.5)
    for id, place in rest.items():
        assert halfway[id] == pytest.approx(place, abs=1e-5), id
    assert not np.allclose(player.places(0)["upper-right"], rest["upper-right"])


def test_the_seconds_it_asks_for_are_enough(tmp_path: Path):
    """What this crank pushes is a little too fast at first, and faster later on."""
    model = ecad.open(EXAMPLES / "four-bar.ecad.json")
    crank = model.joints["main-pin"]
    motion = ecad.Motion(crank, angle=(180, 900), seconds=0.267)
    with pytest.raises(ImpossibleMotion, match=r"Give it 0\.4 seconds or more"):
        model.export(tmp_path / "a.glb", motion=motion)


def test_a_huge_angle_is_refused_at_once(tmp_path: Path):
    model, small = gears("1")
    with pytest.raises(ImpossibleMotion, match="seconds or more"):
        model.export(tmp_path / "a.glb", motion=ecad.Motion(small, angle=(0, 1e12)))


def test_turns_that_were_made_already_count(tmp_path: Path):
    model, small = gears("1 / 3")
    small.drive(angle=400)
    motion = ecad.Motion(small, angle=(360, 720))
    path = model.export(tmp_path / "on.glb", motion=motion)
    player = check(path, model, lambda share: small.drive(angle=360 + 360 * share))
    assert player.motion["extras"]["from"] == 360


def test_a_slide_with_a_group_and_a_loop(tmp_path: Path):
    """A crank that pushes a slider, which has something glued on, driven from there."""
    model, [base, crank, rod, piston, cap] = plates("A", "B", "C", "D", "E")
    model.add_revolute("P", base, crank, at=(20, 0, 0), direction=UP)
    model.add_revolute("Q", crank, rod, at=(30, 10, 0), direction=UP)
    model.add_revolute("R", rod, piston, at=(60, 0, 0), direction=UP)
    spot = model.add_point("Spot", (60, 0, 0))
    along = model.add_ucs("Along", at=spot, z="X")
    slide = model.add_slider("S", base, piston, along)
    model.add_rigid_group("Glued", [piston, cap])
    motion = ecad.Motion(slide, distance=(-10, 1))
    path = model.export(tmp_path / "slide.glb", motion=motion)
    player = check(path, model, lambda share: slide.drive(distance=-10 + 11 * share))
    moving = {player.glb.nodes[node]["extras"]["part"] for node, _ in player.tracks}
    assert moving >= {crank.id, rod.id}
    assert len(moving & {piston.id, cap.id}) == 1  # The other one hangs on it.
    assert player.motion["extras"]["moves"] == "slide"

    with pytest.raises(ImpossibleMotion, match="doesn't stop at both ends"):
        model.export(path, motion=ecad.Motion(slide))
    with pytest.raises(ecad.Stuck, match="stops at about"):
        model.export(path, motion=ecad.Motion(slide, distance=(0, 50)))


def test_only_some_of_the_parts(tmp_path: Path):
    """What moves them doesn't have to be there."""
    model = ecad.open(EXAMPLES / "four-bar.ecad.json")
    main = model.joints["main-pin"]
    some = [model.parts["rod"], model.parts["rocker"]]
    path = model.export(tmp_path / "some.glb", some, motion=ecad.Motion(main))
    check(path, model, lambda share: main.drive(angle=360 * share))
    with pytest.raises(ImpossibleMotion, match="None of these parts move"):
        model.export(path, [model.parts["base"]], motion=ecad.Motion(main))


def test_a_motion_that_makes_no_sense(tmp_path: Path):
    model = ecad.open(EXAMPLES / "two-plates.ecad.json")
    pin = model.joints["pin"]
    path = tmp_path / "a.glb"

    def refused(motion: ecad.Motion, why: str) -> None:
        with pytest.raises(ValueError, match=why):
            model.export(path, motion=motion)
        assert not path.exists()

    refused(ecad.Motion(pin, angle=(0, 100)), "can't go to 100°, as its limits go")
    refused(ecad.Motion(pin, angle=(30, 30)), "nothing would move")
    refused(ecad.Motion(pin, distance=(0, 5)), "has no distance")
    refused(ecad.Motion(pin, seconds=math.nan), "above 0")
    other = ecad.open(EXAMPLES / "two-plates.ecad.json").joints["pin"]
    refused(ecad.Motion(other), "isn't in this model")
    with pytest.raises(ValueError, match=r"Only a \.glb"):
        model.export(tmp_path / "a.step", motion=ecad.Motion(pin))


@pytest.mark.dormant
def test_a_big_mechanism(tmp_path: Path):
    model = ecad.open(EXAMPLES / "walker.ecad.json")
    main = model.joints["main-pin"]
    path = model.export(tmp_path / "walker.glb", motion=ecad.Motion(main))
    check(path, model, lambda share: main.drive(angle=360 * share))
