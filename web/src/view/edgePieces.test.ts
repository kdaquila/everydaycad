// @vitest-environment node

import { expect, test } from "vite-plus/test";

import { solidForTest } from "@/model/solidForTest";

import { edgePieces } from "./edgePieces";

test("long edges are cut into short pieces that join up", () => {
  const solid = solidForTest();
  const pieces = edgePieces(solid, [solid.edges[0]!.line]); // from x = 0 to 10
  const xs = [...pieces].filter((_, index) => index % 3 === 0);
  expect([xs[0], xs.at(-1)]).toEqual([0, 10]);
  const [starts, ends] = [0, 1].map((side) => xs.filter((_, index) => index % 2 === side));
  expect(starts!.slice(1)).toEqual(ends!.slice(0, -1));
  expect(Math.max(...ends!.map((end, index) => end - starts![index]!))).toBeLessThan(0.2);
});
