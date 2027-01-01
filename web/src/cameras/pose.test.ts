// @vitest-environment node

import { OrthographicCamera, PerspectiveCamera, Vector3 } from "three";
import { expect, test } from "vite-plus/test";

import type { CameraView } from "@/state/edits";
import { place } from "@/view/Camera";
import { axes, HOME, lookFrom, turn } from "@/view/orbit";

import { cameraAt, movedBack, nearestShape, poseOf, shapeAround } from "./pose";

type Spot = [number, number, number];
const middle: Spot = [8, 8, 10];
const points: Spot[] = [
  [10, 5, 3],
  [-4, 8, 12],
];

function seen(view: CameraView) {
  const camera = view.lens === "orthographic" ? new OrthographicCamera() : new PerspectiveCamera();
  place(camera, poseOf(view), 16 / 9);
  return points.map((point) => {
    const { x, y } = new Vector3(...point).project(camera);
    return [x, y];
  });
}

test.each([
  [1.5, [3, 2]],
  [1.51, [16, 9]],
  [0.3, [9, 16]],
  [1.941, [1.95, 1]],
  [14, [10, 1]],
])("a picture with the shape %f is in one of %j", (ratio, shape) => {
  expect(shapeAround(ratio)).toEqual(shape);
});

test.each([true, false])("moved back, it still has all that was in it (flat: %s)", (isFlat) => {
  const pose = { ...HOME, distance: 100, wide: 1.4 };
  const { right, up, back } = axes(pose);
  const moved = movedBack({ ...pose, wide: undefined }, 1.4, isFlat, 160);
  const [before, after] = [pose, moved].map((each) => {
    const camera = isFlat ? new OrthographicCamera() : new PerspectiveCamera();
    place(camera, each, 1.5);
    return camera;
  });
  // The corners of what shows, near and as far away as it goes.
  for (const depth of [20, 100, 160]) {
    const half = Math.tan((16 * Math.PI) / 180) * 1.4 * (isFlat ? 100 : depth);
    const corner = pose.target
      .clone()
      .addScaledVector(back, 100 - depth)
      .addScaledVector(right, half * 1.5)
      .addScaledVector(up, half);
    expect(corner.clone().project(before!).x).toBeCloseTo(1);
    expect(corner.clone().project(after!).x).toBeLessThan(1 + 1e-6);
    expect(corner.clone().project(after!).y).toBeLessThan(1 + 1e-6);
  }
});

test("rounding doesn't turn a camera that looks straight down", () => {
  const view: CameraView = { at: [0.1 + 0.2, 0, 100], look_at: [0.3, 0, 0], shape: [4, 3] };
  expect(axes(poseOf(view)).right.x).toBeCloseTo(1);
});

// Where `picture.draw` puts these two points, from -1 to 1.
test.each<[string, Spot, number, CameraView["lens"], number[][]]>([
  [
    "from a corner",
    [90, -120, 70],
    0,
    undefined,
    [
      [0.00079, -0.16799],
      [-0.11749, 0.08758],
    ],
  ],
  [
    "turned",
    [90, -120, 70],
    25,
    undefined,
    [
      [-0.03922, -0.15285],
      [-0.08566, 0.16764],
    ],
  ],
  [
    "straight down",
    [8, 8, 200],
    0,
    undefined,
    [
      [0.01992, -0.05311],
      [-0.12521, 0],
    ],
  ],
  [
    "down and turned",
    [8, 8, 200],
    -60,
    "orthographic",
    [
      [0.03715, 0.00426],
      [-0.06195, -0.19075],
    ],
  ],
  [
    "straight up",
    [8, 8, -150],
    30,
    undefined,
    [
      [0.04144, 0.03643],
      [-0.12584, 0.12916],
    ],
  ],
  [
    "without perspective",
    [-50, 30, 10],
    0,
    "orthographic",
    [
      [0.06627, -0.39354],
      [0.13458, 0.11244],
    ],
  ],
])("the 3D view shows the same as a picture in Python: %s", (_, at, angle, lens, expected) => {
  const view = { at, look_at: middle, turn: angle, lens, shape: [16, 9] } satisfies CameraView;
  for (const [index, spot] of seen(view).entries())
    for (const axis of [0, 1]) expect(spot[axis]).toBeCloseTo(expected[index]![axis]!, 4);
});

test.each([
  ["the start", HOME],
  ["the top", lookFrom(HOME, 0, 0, 1)],
  // Turning up as far as it goes keeps what was to the right.
  ["straight down, turned", turn(HOME, 0.4, 9)],
  ["straight up, turned", turn(HOME, 2, -9)],
  ["a leaning plane", { ...HOME, roll: 0.7 }],
])("a camera sees what the view showed: %s", (_, pose) => {
  const view = cameraAt(pose, false, [4, 3]);
  const back = poseOf(view);
  const [was, now] = [axes(pose), axes(back)];

  expect(back.distance).toBeCloseTo(pose.distance, 3);
  expect(back.target.distanceTo(pose.target)).toBeLessThan(0.001);
  for (const way of ["right", "up", "back"] as const)
    expect(now[way].distanceTo(was[way])).toBeLessThan(0.001);
});

test("a camera is short in the file, without what is usual", () => {
  expect(cameraAt(lookFrom(HOME, 0, -1, 0), false, [4, 3])).toEqual({
    at: [8, -262, 10],
    look_at: middle,
    shape: [4, 3],
  });
  expect(cameraAt(HOME, true, [1, 1]).lens).toBe("orthographic");
});

test("a new camera gets the usual shape that is most like the view", () => {
  expect(nearestShape(1.7)).toEqual([16, 9]);
  expect(nearestShape(1.05)).toEqual([1, 1]);
  expect(nearestShape(0.3)).toEqual([9, 16]);
});
