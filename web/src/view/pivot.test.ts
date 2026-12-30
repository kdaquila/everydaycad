import { OrthographicCamera, PerspectiveCamera, Vector3 } from "three";
import { beforeEach, expect, test } from "vite-plus/test";

import { place } from "./Camera";
import { axes, HOME, lookFrom, type Pose, rollTo, settled, zoom } from "./orbit";
import { letGo, slideView, turnView, usePivot } from "./pivot";
import { heading, isOrthographic, switchProjection, useView } from "./view";

const ASPECT = 1.5;
const view = useView.getState;
/** Close to the edge of the view, and well in front of its middle. */
const NEAR = new Vector3(60, -40, 30);

/** Where a place is in the picture right now, from -1 to 1. */
function onScreen(at: Vector3, pose = view().pose) {
  const camera = isOrthographic(view()) ? new OrthographicCamera() : new PerspectiveCamera();
  place(camera, pose, ASPECT);
  const { x, y } = at.clone().project(camera);
  return new Vector3(x, y, 0);
}
const start = (pose: Pose, orthographic = false, facing = false) =>
  useView.setState({ pose, orthographic, facing, aspect: ASPECT });

beforeEach(() => {
  letGo();
  start(HOME);
});

test.each([
  ["perspective", HOME, false, false],
  ["orthographic", HOME, true, false],
  ["a side that brings perspective back", lookFrom(HOME, 0, -1, 0), false, true],
  ["a view that is rolled", rollTo(HOME, new Vector3(1, 1, 1)), false, false],
])("turning keeps the place under the mouse still, from %s", (_, pose, orthographic, facing) => {
  start(pose, orthographic, facing);
  const before = onScreen(NEAR);

  // The last ones go past straight down.
  for (const [yaw, pitch] of [
    [0.02, 0.01],
    [0.9, -0.3],
    [-0.2, 1],
    [0.1, 1],
  ] as const) {
    turnView(yaw, pitch, () => NEAR);
    expect(onScreen(NEAR).distanceTo(before)).toBeLessThan(1e-6);
  }

  expect(view().pose.pitch).toBe(Math.PI / 2);
  expect(view().pose.distance).toBe(HOME.distance);
});

test("what is around that place keeps its size when perspective comes back", () => {
  start(lookFrom(HOME, 0, -1, 0), false, true);
  const beside = NEAR.clone().add(new Vector3(5, 0, 0));
  const size = onScreen(beside).distanceTo(onScreen(NEAR));

  turnView(1e-5, 0, () => NEAR);

  expect(isOrthographic(view())).toBe(false);
  expect(onScreen(beside).distanceTo(onScreen(NEAR))).toBeCloseTo(size, 4);
});

test("a drag looks for the place once, and the next one does again", () => {
  let looks = 0;
  const find = () => {
    looks++;
    return NEAR;
  };
  turnView(0.1, 0, find);
  turnView(0.1, 0, find);
  expect([looks, usePivot.getState().at]).toEqual([1, NEAR]);

  letGo();
  expect(usePivot.getState().at).toBeUndefined();
  turnView(0.1, 0, find);
  expect(looks).toBe(2);
});

test("with nothing under the mouse it turns around the middle", () => {
  turnView(0.5, 0.2, () => undefined);

  expect(usePivot.getState().at).toEqual(HOME.target);
  expect(view().pose.target.distanceTo(HOME.target)).toBeCloseTo(0);
});

test("after a turn, zooming goes towards that place, and nothing jumps", () => {
  turnView(0.9, -0.3, () => NEAR);
  const { pose } = view();
  const there = onScreen(NEAR);
  const other = new Vector3(-20, 10, 5);

  expect(onScreen(other, settled(pose, false)).distanceTo(onScreen(other))).toBeLessThan(1e-6);
  const pointer = { right: there.x * ASPECT, up: there.y };
  const closer = zoom(settled(pose, false), 0.01, pointer);
  expect(onScreen(NEAR, closer).distanceTo(there)).toBeLessThan(1e-4);
});

test("after many turns the middle is still as far away as what it last turned around", () => {
  // A ball at the origin, taken hold of at the front each time.
  let front = HOME.target;
  for (let i = 0; i < 12; i++) {
    front = axes(view().pose).back.multiplyScalar(30);
    turnView(0.6, 0, () => front);
    letGo();
  }
  const { target, ...pose } = settled(view().pose, false);
  expect(
    target
      .clone()
      .sub(front)
      .dot(axes({ target, ...pose }).back),
  ).toBeCloseTo(0);
  expect(heading().pose.target).toEqual(target);
});

test("switching to parallel lines keeps the size of what it turned around", () => {
  turnView(0.9, -0.3, () => NEAR);
  const { up } = axes(view().pose);
  const beside = NEAR.clone().addScaledVector(up, 5);
  const size = onScreen(beside).distanceTo(onScreen(NEAR));

  switchProjection();

  expect(onScreen(beside).distanceTo(onScreen(NEAR))).toBeCloseTo(size, 6);
});

test("in orthographic the grid stays where it is when a drag starts, and the middle still follows", () => {
  start(HOME, true);
  turnView(1e-6, 0, () => NEAR);
  expect(view().pose.target.distanceTo(HOME.target)).toBeLessThan(1e-3);

  const there = onScreen(NEAR);
  const { pose } = heading();
  expect(pose.distance).toBe(HOME.distance);
  expect(NEAR.clone().sub(pose.target).dot(axes(pose).back)).toBeCloseTo(0);
  expect(onScreen(NEAR, pose).distanceTo(there)).toBeLessThan(1e-6);
});

test("sliding after a turn moves that place as far as the mouse", () => {
  turnView(0.9, -0.3, () => NEAR);
  letGo();
  const before = onScreen(NEAR);
  slideView(-0.2, 0.1);
  const moved = onScreen(NEAR).sub(before);
  expect(moved.x).toBeCloseTo(0.2 / ASPECT, 6);
  expect(moved.y).toBeCloseTo(-0.1, 6);
});
