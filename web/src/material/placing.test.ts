import { expect, test } from "vite-plus/test";

import { WIDTH } from "@/pieces/ToolPanel";

import { placeIn } from "./placing";

const view = { left: 200, right: 1200, top: 50, bottom: 700 };
const cube = { left: 1060, right: 1192, top: 100, bottom: 232 };

test("the small panel is where the one of a sketch is, if that is free", () => {
  expect(placeIn(view, [cube], 140, { x: 760, y: 188 })).toEqual({ x: 760, y: 188 });
});

test("it never covers the view cube, nor leaves the view", () => {
  const beside = placeIn(view, [cube], 140, { x: 900, y: 188 });
  expect(beside).toEqual({ x: cube.left - 10 - WIDTH, y: 188 });
  const narrow = { ...view, left: 850 };
  expect(placeIn(narrow, [cube], 140, { x: 800, y: 188 })).toEqual({
    x: view.right - 10 - WIDTH,
    y: cube.bottom + 10,
  });
  expect(placeIn({ ...narrow, bottom: 300 }, [cube], 140, { x: 800, y: 188 })).toBeUndefined();
});

test("in a low view it is higher up, beside the view cube", () => {
  const low = { ...view, bottom: 320 };
  expect(placeIn(low, [cube], 140, { x: 760, y: 188 })).toEqual({
    x: cube.left - 10 - WIDTH,
    y: view.top + 10,
  });
});
