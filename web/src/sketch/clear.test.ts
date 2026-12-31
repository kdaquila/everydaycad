import { expect, test } from "vite-plus/test";

import { keepClear } from "./clear";

const view = { width: 1000, height: 600 };
const panel = { left: 600, right: 850, top: 150, bottom: 300 };
const size = { width: 200, height: 40 };

test("what isn't under the panel stays where it is", () => {
  expect(keepClear({ x: 100, y: 200 }, size, [panel], view)).toEqual({ x: 100, y: 200 });
  expect(keepClear({ x: 650, y: 200 }, size, [], view)).toEqual({ x: 650, y: 200 });
});

test("what is under it goes the shortest way out", () => {
  expect(keepClear({ x: 650, y: 280 }, size, [panel], view)).toEqual({ x: 650, y: 308 });
  expect(keepClear({ x: 420, y: 220 }, size, [panel], view)).toEqual({ x: 392, y: 220 });
});

test("it doesn't leave the view for that", () => {
  const high = { ...panel, top: 20 };
  expect(keepClear({ x: 650, y: 25 }, size, [high], view)).toEqual({ x: 392, y: 25 });
});

test("it stays off the panel of the selection as well, which is under the other", () => {
  const below = { ...panel, top: 304, bottom: 560 };
  expect(keepClear({ x: 650, y: 280 }, size, [panel, below], view)).toEqual({ x: 650, y: 102 });
});

test("without any room it stays", () => {
  const all = { left: 0, right: 1000, top: 0, bottom: 600 };
  expect(keepClear({ x: 650, y: 25 }, size, [all], view)).toEqual({ x: 650, y: 25 });
});

test("it stays off labels too, but the panel matters more", () => {
  const label = { left: 100, right: 180, top: 200, bottom: 224 };
  expect(keepClear({ x: 60, y: 210 }, size, [panel], view, [label])).toEqual({ x: 60, y: 232 });
  const everywhere = { left: 0, right: 1000, top: 0, bottom: 600 };
  expect(keepClear({ x: 650, y: 280 }, size, [panel], view, [everywhere])).toEqual({
    x: 650,
    y: 308,
  });
});
