import { expect, test } from "vite-plus/test";

import { fits } from "./fits";
import { solidForTest } from "./solidForTest";

test("what tells a split edge apart has to be true for one of its pieces", () => {
  const { faces, edges } = solidForTest();
  const [TOP, BOTTOM, L1, L2] = [0, 1, 2, 3];
  const edge = { ...edges[0]!, faces: [TOP, L1], beside: [BOTTOM, L2] };
  const split = { ...edge, pieces: [[BOTTOM], [L2]] };
  const name = "plate/l1 & plate/top";
  for (const near of ["", "[near plate/bottom]", "[near plate/l2]"]) {
    expect(fits(name + near, split, faces)).toBe(true);
  }
  // This is another edge, which touches both.
  const both = `${name}[near plate/bottom, plate/l2]`;
  expect(fits(both, edge, faces)).toBe(true);
  expect(fits(both, split, faces)).toBe(false);
});
