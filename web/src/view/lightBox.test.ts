import { Color, Vector3 } from "three";
import { expect, test } from "vite-plus/test";

import { FILMIC, filmic, lightBox, lightForWhite, shadowFrom } from "./lightBox";
import { axes } from "./orbit";

const poseOf = (yaw: number, pitch: number) =>
  axes({ target: new Vector3(), yaw, pitch, distance: 100 });

test.each([
  [0, 0.6],
  [2, 0.1],
  [-1, 1.4],
])("the box is dark only behind the camera, from %f and %f", (yaw, pitch) => {
  const camera = poseOf(yaw, pitch);
  const { wall } = lightBox(camera);
  expect(wall(camera.back)).toBe(0);
  for (const way of [camera.right, camera.up])
    for (const side of [1, -1]) expect(wall(way.clone().multiplyScalar(side))).toBeGreaterThan(0.3);
  expect(wall(camera.back.clone().negate())).toBeGreaterThan(0.3);
});

test("turning the light moves the lamps, and the opening stays", () => {
  const camera = poseOf(0.5, 0.6);
  const [before, after] = [lightBox(camera), lightBox(camera, 90)];
  const [lamp] = before.strips;
  const way = lamp!.middle.clone().normalize();
  expect(before.from(way)).toBe(lamp!.glow);
  expect(after.from(way)).toBeLessThan(lamp!.glow / 2);
  expect(after.from(way.applyAxisAngle(new Vector3(0, 0, 1), Math.PI / 2))).toBe(lamp!.glow);
  expect(after.wall(camera.back)).toBe(0);
});

test.each([
  // Doublings from middle gray, and what Blender shows for it.
  [-4.62, 0.0814],
  [-1.66, 0.2926],
  [0.31, 0.542],
  [3.27, 0.8771],
])("Filmic shows %f doublings as Blender does", (stops, shown) => {
  const light = (0.18 * 2 ** stops) / 2; // The light box is made twice as bright.
  const { r } = filmic(new Color(light, light, light), 1).convertLinearToSRGB();
  expect(Math.abs(r - shown)).toBeLessThan(0.004);
});

test("a white sheet comes out just white, and no color shifts", () => {
  const light = lightForWhite();
  expect(filmic(new Color(light, light, light)).r).toBeCloseTo(1);
  expect(filmic(new Color(light, light, light).multiplyScalar(0.9)).r).toBeLessThan(1);

  const brass = new Color(0.4, 0.25, 0.04);
  const [plain, brighter] = [filmic(brass, 1), filmic(brass)];
  for (const part of ["r", "g", "b"] as const)
    expect(brighter[part] / plain[part]).toBeCloseTo(FILMIC.brighter);
});

/** The same numbers are in `test_looks.py`. */
test("pictures from Python have the same light", () => {
  const back = new Vector3(0.7001, 0.3825, 0.6029).normalize();
  const right = new Vector3(-back.y, back.x, 0).normalize();
  const { from } = lightBox({ right, up: back.clone().cross(right), back });
  const ways = [
    [0, 0, 1],
    [1, 0, 0],
    [0, 1, 0],
    [-1, 0, 0],
    [0, -1, 0],
    [0, 0, -1],
  ];
  const there = [0.9119, 0, 0.5871, 0.5885, 0.9615, 0.8795];
  ways.forEach((way, at) => expect(from(new Vector3().fromArray(way))).toBeCloseTo(there[at]!, 3));
  const shown = [0.02, 0.18, 0.5, 1].map(
    (light) => filmic(new Color(light, light, light)).convertLinearToSRGB().r,
  );
  [0.2756, 0.7135, 0.9069, 1].forEach((each, at) => expect(shown[at]).toBeCloseTo(each, 3));
});

test("the lamps stay where they are when the camera rolls", () => {
  const pose = { target: new Vector3(), distance: 9, yaw: 0.5, pitch: 0 };
  const lamps = (roll?: number) =>
    lightBox(axes({ ...pose, roll })).strips.map(({ middle }) => middle);
  for (const roll of [Math.PI / 2, 3])
    lamps(roll).forEach((middle, at) => expect(middle.distanceTo(lamps()[at]!)).toBeCloseTo(0));
});

test("the lamps don't jump when the view gets to straight above or below", () => {
  for (const side of [1, -1]) {
    const lamps = (pitch: number) =>
      lightBox(axes({ target: new Vector3(), distance: 9, yaw: 0.5, pitch: side * pitch })).strips;
    lamps(Math.PI / 2).forEach(({ middle }, at) =>
      expect(middle.distanceTo(lamps(1.57)[at]!.middle)).toBeLessThan(0.01),
    );
  }
});

test("the shadow of the 3D view falls to the left from every side, away from the strongest lamp", () => {
  for (const yaw of [0, 1, 3, 5]) {
    const around = axes({ target: new Vector3(), distance: 9, yaw, pitch: 0.5 });
    const from = shadowFrom(around, 0);
    expect(from.dot(around.right)).toBeGreaterThan(0.2);
    expect(shadowFrom(around, 180).dot(around.right)).toBeLessThan(-0.2);
    expect(from.z).toBeGreaterThan(0.9);
  }
});
