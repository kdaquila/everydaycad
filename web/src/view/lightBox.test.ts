import { Color, Vector3 } from "three";
import { expect, test } from "vite-plus/test";

import { lightForWhite, WHITE_POINT, filmic, lightBox } from "./lightBox";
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
  const { r } = filmic(new Color(light, light, light)).convertLinearToSRGB();
  expect(Math.abs(r - shown)).toBeLessThan(0.004);
});

test("the brighter one makes the ground just white, and no color shifts", () => {
  const white = WHITE_POINT.whiteLightBox;
  const light = lightForWhite(white);
  expect(filmic(new Color(light, light, light), white).r).toBeCloseTo(1);
  expect(filmic(new Color(light, light, light).multiplyScalar(0.9), white).r).toBeLessThan(1);

  const brass = new Color(0.4, 0.25, 0.04);
  const [plain, brighter] = [filmic(brass), filmic(brass, white)];
  for (const part of ["r", "g", "b"] as const)
    expect(brighter[part] / plain[part]).toBeCloseTo(white);
});
