import { expect, test } from "vite-plus/test";

import { WIDTH } from "@/pieces/ToolPanel";

import { placeIn } from "./placing";

const view = { left: 200, right: 1200, top: 50, bottom: 700 };
const cube = { left: 1060, right: 1192, top: 100, bottom: 232 };

test("the small panel is where the one of a sketch is, if that is free", () => {
  expect(placeIn(view, [cube], 140, { x: 760, y: 188 })).toEqual({ x: 760, y: 188 });
});

test("it never covers the view cube, nor leaves the view", () => {
  const beside = placeIn(view, [cube], 140, { x: 850, y: 120 });
  expect(beside).toEqual({ x: cube.left - 10 - WIDTH, y: 120 });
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

test("news at the top moves it down, and out of a view that is too low for both", () => {
  const news = { left: 500, right: 900, top: 58, bottom: 88 };
  const low = { ...view, bottom: 320 };
  const start = { x: 760, y: 188 };
  expect(placeIn(low, [cube, news], 140, start)).toEqual({
    x: cube.left - 10 - WIDTH,
    y: news.bottom + 10,
  });
  expect(placeIn({ ...low, bottom: 240, left: 480 }, [cube, news], 140, start)).toBeUndefined();
});
