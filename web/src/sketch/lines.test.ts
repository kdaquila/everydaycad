// @vitest-environment node

import { expect, test } from "vite-plus/test";

import type { Sketch } from "@/format";

import { linesOf } from "./lines";

const drawn = (shape: Sketch["shapes"][number]) =>
  linesOf({
    id: "s",
    name: "S",
    kind: "sketch",
    on: "XY",
    points: [
      { id: "middle", at: [0, 0] },
      { id: "right", at: [10, 0] },
      { id: "top", at: [0, 10] },
    ],
    shapes: [shape],
    constraints: [],
    dimensions: [],
  })[0]!;
const rounded = (points: [number, number][]) =>
  points.map(([x, y]) => [Math.round(x * 100) / 100 + 0, Math.round(y * 100) / 100 + 0]);

test("an arc goes counter-clockwise from its start to its end", () => {
  const arc = { id: "a", kind: "arc", center: "middle" } as const;

  const short = rounded(drawn({ ...arc, start: "right", end: "top" }).points);
  expect([short[0], short[8], short.at(-1)]).toEqual([
    [10, 0],
    [7.07, 7.07],
    [0, 10],
  ]);
  const long = rounded(drawn({ ...arc, start: "top", end: "right" }).points);
  expect([long[0], long[24], long.at(-1)]).toEqual([
    [0, 10],
    [-7.07, -7.07],
    [10, 0],
  ]);
});

test("a circle is closed, and a curve bends towards its handles", () => {
  const circle = rounded(drawn({ id: "c", kind: "circle", center: "middle", radius: 3 }).points);
  expect(circle[0]).toEqual([3, 0]);
  expect(circle.at(-1)).toEqual([3, 0]);

  const curve = drawn({
    id: "k",
    kind: "curve",
    start: "right",
    end: "top",
    start_handle: [0, 4],
    end_handle: [4, 0],
  });
  expect(rounded(curve.points)[32]).toEqual([6.5, 6.5]);
});

test("a shape whose points are gone isn't drawn", () => {
  const line = { id: "l", kind: "line", start: "right", end: "gone" } as const;
  expect(drawn(line)).toBeUndefined();
});
