import { Box3, OrthographicCamera, PerspectiveCamera, Vector3 } from "three";
import { expect, test } from "vite-plus/test";

import {
  axes,
  between,
  fit,
  gridStep,
  HOME,
  isSquare,
  lookFrom,
  opposite,
  pan,
  rollTo,
  turn,
  zoom,
} from "./orbit";
import { place, type ViewCamera } from "./Camera";

const ASPECT = 1.5;

/** Where a point lands on screen, from -1 to 1. */
function project(point: Vector3, pose = HOME, camera: ViewCamera = new PerspectiveCamera()) {
  place(camera, pose, ASPECT);
  return point.clone().project(camera);
}

test("the target is in the middle of the view", () => {
  const middle = project(HOME.target);

  expect(middle.x).toBeCloseTo(0);
  expect(middle.y).toBeCloseTo(0);
});

test.each([
  ["perspective", new PerspectiveCamera()],
  ["orthographic", new OrthographicCamera()],
])("zooming keeps what is under the pointer still in %s", (_, camera) => {
  const pointer = { right: 0.6, up: -0.3 };
  const under = pan(HOME, pointer.right, pointer.up).target;

  const before = project(under, HOME, camera);
  const after = project(under, zoom(HOME, 0.5, pointer), camera);

  expect(before.x).toBeCloseTo(pointer.right / ASPECT);
  expect(before.y).toBeCloseTo(pointer.up);
  expect(after.x).toBeCloseTo(before.x);
  expect(after.y).toBeCloseTo(before.y);
});

test("zooming at the limit doesn't slide the view", () => {
  const closest = zoom(HOME, 0);

  expect(zoom(closest, 0.5, { right: 1, up: 1 })).toEqual(closest);
});

test("Z points up, and the top view has X to the right and Y up", () => {
  const front = axes(lookFrom(HOME, 0, -1, 0));
  const top = axes(lookFrom(HOME, 0, 0, 1));

  expect(front.right.distanceTo(new Vector3(1, 0, 0))).toBeCloseTo(0);
  expect(front.up.distanceTo(new Vector3(0, 0, 1))).toBeCloseTo(0);
  expect(top.right.distanceTo(new Vector3(1, 0, 0))).toBeCloseTo(0);
  expect(top.up.distanceTo(new Vector3(0, 1, 0))).toBeCloseTo(0);
});

test("only the six sides are square", () => {
  expect(isSquare(lookFrom(HOME, 0, 0, -1))).toBe(true);
  expect(isSquare(lookFrom(HOME, -1, 0, 0))).toBe(true);
  expect(isSquare(lookFrom(HOME, 1, 1, 0))).toBe(false);
  expect(isSquare(HOME)).toBe(false);
});

test("the opposite of front is back, and of top is bottom", () => {
  const back = opposite(lookFrom(HOME, 0, -1, 0));
  const bottom = opposite(lookFrom(HOME, 0, 0, 1));

  expect(axes(back).back.distanceTo(new Vector3(0, 1, 0))).toBeCloseTo(0);
  expect(axes(bottom).back.distanceTo(new Vector3(0, 0, -1))).toBeCloseTo(0);
});

test("turning stops at straight up and straight down", () => {
  expect(turn(HOME, 0, 10).pitch).toBe(Math.PI / 2);
  expect(turn(HOME, 0, -10).pitch).toBe(-Math.PI / 2);
});

test("moving between poses turns the short way around", () => {
  const from = { ...HOME, yaw: 3 };
  const to = { ...HOME, yaw: -3 };

  expect(between(from, to, 0.5).yaw).toBeCloseTo(Math.PI);
});

test.each([0.5, 2])("zoom to fit shows the whole box when the view's shape is %s", (aspect) => {
  const box = new Box3(new Vector3(100, 0, 0), new Vector3(180, 30, 20));
  const camera = new PerspectiveCamera();
  place(camera, fit(HOME, box, aspect), aspect);

  for (const x of [100, 180])
    for (const y of [0, 30])
      for (const z of [0, 20]) {
        const corner = new Vector3(x, y, z).project(camera);
        expect(Math.max(Math.abs(corner.x), Math.abs(corner.y))).toBeLessThan(1);
      }
});

test("grid squares are powers of ten that grow with the distance", () => {
  expect([20, 270, 3000].map(gridStep)).toEqual([1, 10, 100]);
});

test("a rolled view has a direction to the right, and turning levels it again", () => {
  const way = new Vector3(Math.cos(0.1), 0, -Math.sin(0.1));
  const facing = lookFrom(HOME, Math.sin(0.1), 0, Math.cos(0.1));
  const rolled = rollTo(facing, way);

  expect(axes(rolled).right.distanceTo(way)).toBeCloseTo(0);
  expect(axes(rolled).back.distanceTo(axes(facing).back)).toBeCloseTo(0);
  expect(isSquare(rolled)).toBe(false);
  // Already level, so there is nothing to roll.
  expect(rollTo(HOME, axes(HOME).right).roll).toBeUndefined();

  const turned = turn(rolled, 0, 0);
  expect(turned.roll).toBeUndefined();
  // It stays about where it was, instead of spinning a quarter turn.
  expect(axes(turned).right.dot(way)).toBeGreaterThan(0.99);
  expect(axes(turned).back.dot(axes(facing).back)).toBeGreaterThan(0.99);
  expect(axes(between(HOME, rolled, 1)).right.distanceTo(way)).toBeCloseTo(0);
});

test.each([
  ["a front seen upside down", [0, -1, 0], [-1, 0, 0]],
  ["a slope seen upside down", [0, -Math.sin(1), Math.cos(1)], [-1, 0, 0]],
  ["a front on its side", [0, -1, 0], [0, 0, 1]],
] as const)("leveling %s still faces it", (_, [a, b, c], x) => {
  const rolled = rollTo(lookFrom(HOME, a, b, c), new Vector3(...x));
  expect(axes(turn(rolled, 0, 0)).back.dot(new Vector3(a, b, c))).toBeCloseTo(1);
});
