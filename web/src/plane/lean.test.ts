// @vitest-environment node

import { Vector3 } from "three";
import { expect, test } from "vite-plus/test";

import { solidForTest } from "@/model/solidForTest";
import { ORIGIN_PLANES, toSpace } from "@/sketch/plane";

import { edgePlane, leaning, leanProblem, linePlane } from "./lean";

const XY = ORIGIN_PLANES.XY!;
const round = (point: Vector3 | undefined) =>
  point?.toArray().map((value) => Math.round(value * 1e5) / 1e5 + 0);

test("a tuning pin that leans 5 degrees has its tip where the engine puts it", () => {
  const plane = leaning(XY, [40, 20], 5, 0);

  // 60 mm along it is 60 sin 5 = 5.229344 to the side, and 60 cos 5 = 59.771682 up.
  expect(round(plane.at.clone().addScaledVector(plane.out, 60))).toEqual([45.22934, 20, 59.77168]);
  expect(round(plane.x)).toEqual([0.99619, 0, -0.08716]);
  expect(round(plane.y)).toEqual([0, 1, 0]);
});

test("a plane that leans two ways faces along the tangents of both", () => {
  // tan 20 = 0.363970 and tan 10 = 0.176327, and (0.363970, 0.176327, 1) is 1.078686 long.
  const plane = leaning(XY, [0, 0], 20, 10);

  expect(round(plane.out)).toEqual([0.33742, 0.16346, 0.92705]);
  expect(plane.x.dot(plane.out)).toBeCloseTo(0);
  expect(plane.x.y).toBeCloseTo(0);
  expect(round(plane.x.clone().cross(plane.y))).toEqual(round(plane.out));
});

test("one lean can go past a right angle, and two can't", () => {
  expect(round(leaning(XY, [0, 0], 90, 0).out)).toEqual([1, 0, 0]);
  expect(round(leaning(XY, [0, 0], 0, 180).out)).toEqual([0, 0, -1]);
  expect(leanProblem(180, 0)).toBeUndefined();
  expect(leanProblem(-181, 0)).toMatch(/-180 to 180/);
  expect(leanProblem(90, 1)).toMatch(/both ways/);
});

test("a line has its 0, 0 at its start, and y to its left", () => {
  const plane = linePlane(ORIGIN_PLANES.XZ!, [10, 0], [10, 5]);

  expect(round(plane?.at)).toEqual([10, 0, 0]);
  expect(round(plane?.x)).toEqual([0, 0, 1]);
  expect(round(plane?.y)).toEqual([-1, 0, 0]);
  expect(linePlane(XY, [1, 1], [1, 1])).toBeUndefined();
});

test.each([
  ["along", [0, 0, 10, 10, 0, 10]],
  ["against", [10, 0, 10, 0, 0, 10]],
])("an edge drawn %s its face still has that face on the left", (_, line) => {
  const solid = solidForTest();
  solid.faces[0]!.plane = { at: [0, 0, 10], x: [1, 0, 0], y: [0, 1, 0] };
  solid.edges[0]!.line = new Float32Array(line);
  const plane = edgePlane(solid, 0, 0)!;

  expect(round(plane.at)).toEqual([0, 0, 10]);
  expect(round(plane.x)).toEqual([1, 0, 0]);
  expect(round(toSpace(plane, [2, 3]))).toEqual([2, 3, 10]);
});

test("a round edge has no direction to lean from", () => {
  const solid = solidForTest();
  solid.faces[0]!.plane = { at: [0, 0, 10], x: [1, 0, 0], y: [0, 1, 0] };
  solid.edges[0]!.line = new Float32Array([0, 0, 10, 5, 1, 10, 10, 0, 10]);
  expect(edgePlane(solid, 0, 0)).toBeUndefined();
});
