import { expect, test } from "vite-plus/test";

import { fitPanels } from "./fitPanels";

const tools = { size: 200, least: 150 };
const model = { size: 500, least: 180 };
const view = { least: 200, comfortable: 360 };

test("panels get the sizes they had if there is room", () => {
  expect(fitPanels([tools, model], 1366, view)).toEqual([200, 500]);
  expect(fitPanels([tools, model], 900, view)).toEqual([200, 500]);
});

test("in a smaller window they give up some, and the view stays comfortable", () => {
  const [left = 0, right = 0] = fitPanels([tools, model], 800, view);

  expect(800 - left - right).toBeCloseTo(360);
  expect(left).toBeGreaterThan(150);
  expect(right).toBeGreaterThan(180);
});

test("none gets less than its least, however small the window is", () => {
  expect(fitPanels([tools, model], 100, view)).toEqual([150, 180]);
  expect(fitPanels([{ size: 36, least: 36 }], 10, view)).toEqual([36]);
});
