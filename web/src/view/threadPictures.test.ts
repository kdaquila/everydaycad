// @vitest-environment node

import { expect, test } from "vite-plus/test";

import { smaller } from "./threadPictures";

test("a thread turns plain before its turns are too small for the screen", () => {
  // Half of each turn is black and half is white.
  const row = new Uint8ClampedArray(64 * 4).map((_, at) => (at < 128 ? 0 : 255));
  const levels = smaller(row);
  expect(levels.map((level) => level.length / 4)).toEqual([64, 32, 16, 8, 4, 2, 1]);
  const [full, half, ...plain] = levels.map((level) => new Set(level));
  expect([full, half]).toEqual([new Set([0, 255]), new Set([0, 255])]);
  for (const level of plain) expect(level).toEqual(new Set([128]));
});
