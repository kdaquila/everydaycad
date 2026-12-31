// @vitest-environment node

import { expect, test } from "vite-plus/test";

import type { Position, Sketch } from "@/format";

import { snap, targetsOf } from "./snap";
import { ORIGIN_PLANES } from "./plane";

/** A sketch with a line from 20, 20 to 40, 30 and a circle, on a 60 x 40 mm face. */
const sketch: Sketch = {
  id: "s",
  name: "S",
  kind: "sketch",
  on: "plate/top",
  points: [
    { id: "a", at: [20, 20] },
    { id: "b", at: [40, 30] },
    { id: "c", at: [52, 8] },
  ],
  shapes: [
    { id: "l", kind: "line", start: "a", end: "b" },
    { id: "o", kind: "circle", center: "c", radius: 5 },
  ],
  constraints: [],
  dimensions: [],
};
const corners: Position[] = [
  [0, 0],
  [60, 0],
  [60, 40],
  [0, 40],
];
const outline = corners.map((corner, index) => ({ points: [corner, corners[(index + 1) % 4]!] }));
const targets = targetsOf(sketch, { plane: ORIGIN_PLANES.XY!, outline });

/** Ten pixels for each millimeter. */
const land = (at: Position, { isOn = true, shows = true, on = targets, usual = 10 } = {}) =>
  snap(at, on, {
    isOn,
    step: { size: 10, usual, shows },
    toPixel: ([x, y]) => ({ x: x * 10, y: y * 10 }),
  });

test("a point lands on the points of the sketch, and says which", () => {
  expect(land([20.8, 20.6])).toEqual({ at: [20, 20], name: "Point", id: "a" });
});

test("a point lands on the origin, corners, middles and centers", () => {
  expect(land([0.5, 0.5])).toEqual({ at: [0, 0], name: "Origin" });
  expect(land([59.4, 39.5])).toEqual({ at: [60, 40], name: "Corner" });
  expect(land([30.5, 39.2])).toEqual({ at: [30, 40], name: "Middle" });
  expect(land([30.3, 25.2])).toEqual({ at: [30, 25], name: "Middle" });
  expect(land([52.5, 8.5])).toMatchObject({ at: [52, 8], id: "c" });
});

test("on an edge it keeps to the grid, and on a round line to the radius", () => {
  expect(land([13.9, 39.3])).toEqual({ at: [15, 40], name: "On edge" });

  const { at, name } = land([56.2, 11.4]);
  expect(name).toBe("On line");
  expect(Math.hypot(at[0] - 52, at[1] - 8)).toBeCloseTo(5, 5);
});

test("when the grid pushes it to the end of a line, it is the point there", () => {
  const level = {
    ...sketch,
    points: [
      { id: "a", at: [0, 0] as Position },
      { id: "b", at: [10.4, 0] as Position },
    ],
    shapes: sketch.shapes.slice(0, 1),
  };
  const on = targetsOf(level, { plane: ORIGIN_PLANES.XY!, outline: [] });
  expect(land([8.9, 0.1], { on })).toEqual({ at: [10, 0], name: "On line" });
  const short = level.points.with(1, { id: "b", at: [9.4, 0] });
  const onShort = targetsOf({ ...level, points: short }, { plane: ORIGIN_PLANES.XY!, outline: [] });
  expect(land([8, 0.1], { on: onShort })).toEqual({ at: [9.4, 0], name: "Point", id: "b" });
});

test("elsewhere it lands on half squares, or nearly anywhere without a grid or snapping", () => {
  expect(land([11.2, 13.4])).toEqual({ at: [10, 15] });
  expect(land([11.2, 13.4], { shows: false })).toEqual({ at: [11.2, 13.4] });
  expect(land([20.8, 20.6], { isOn: false })).toEqual({ at: [20.8, 20.6] });
  // Free goes by the zoom, however large the squares are that someone chose.
  expect(land([20.83, 20.61], { isOn: false, usual: 1 })).toEqual({ at: [20.83, 20.61] });
});

test("what is being drawn isn't something to land on", () => {
  const others = targetsOf(sketch, { plane: ORIGIN_PLANES.XY!, outline }, ["a", "l"]);
  expect(land([20.8, 20.6], { on: others })).toEqual({ at: [20, 20] });
});

test("when the grid pushes it onto a point from further away, it is that point", () => {
  expect(land([22, 18.5])).toEqual({ at: [20, 20], name: "Point", id: "a" });
  expect(land([22, 18.5], { isOn: false }).id).toBeUndefined();
});
