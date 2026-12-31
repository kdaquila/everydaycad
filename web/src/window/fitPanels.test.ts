// @vitest-environment node

import { expect, test } from "vite-plus/test";

import { fitPanels } from "./fitPanels";

const tools = { isOpen: true, size: 200, least: 150 };
const model = { isOpen: true, size: 500, least: 180 };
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

test("they fold when even their least is too much, and what was just opened folds last", () => {
  expect(fitPanels([tools, model], 535, view)).toEqual([150, 180]);
  expect(fitPanels([tools, model], 500, view)).toEqual([36, 180]);
  expect(fitPanels([{ ...tools, isFavorite: true }, model], 500, view)).toEqual([200, 36]);
  expect(fitPanels([tools, model], 100, view)).toEqual([36, 36]);
});
