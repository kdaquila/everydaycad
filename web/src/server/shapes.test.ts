import { expect, test } from "vite-plus/test";

import { messageForTest, solidForTest } from "@/model/solidForTest";

import type { SketchPlane } from "./messages";
import { readShapes } from "./shapes";

test("the binary message gives every face its triangles and every edge its points", () => {
  const solid = solidForTest();
  const problems = [{ where: "parts/arm", message: "No." }];
  const read = readShapes(messageForTest(solid, problems));
  expect(read).toEqual({
    name: "a.ecad.json",
    revision: "r1",
    sketches: [],
    problems,
    parts: [solid],
  });
});

test("the planes that steps made come along", () => {
  const plane = { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] } satisfies SketchPlane;
  const read = readShapes(messageForTest(solidForTest(), [], [{ id: "tilt", plane }]));
  expect(read.planes).toEqual([{ id: "tilt", plane }]);
});
