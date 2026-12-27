import { expect, test } from "vite-plus/test";

import { messageForTest, solidForTest } from "@/model/solidForTest";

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
