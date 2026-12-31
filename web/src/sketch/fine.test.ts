// @vitest-environment node

import { expect, test } from "vite-plus/test";

import type { Position } from "@/format";

import { type Eye, eyeWithin, finely, finer, finerAlong, nearestOn } from "./fine";
import { around, edgeLine } from "./lines";

/** Straight above a place, seeing what 1 px is there. */
const above = ([x, y]: Position, height: number): Eye => ({
  key: `${x} ${y} ${height}`,
  at: [x, y, height],
  least: height,
  detail: 1e-4,
});
/** How far the straight pieces near a place are from a circle around 0, 0. */
const offNear = (points: Position[], radius: number, [x, y]: Position, reach: number) =>
  Math.max(
    ...points.slice(1).map(([bx, by], index) => {
      const [ax, ay] = points[index]!;
      const [mx, my] = [(ax + bx) / 2, (ay + by) / 2];
      return Math.hypot(mx - x, my - y) < reach ? radius - Math.hypot(mx, my) : 0;
    }),
  );

test("something round gets more places where it is seen from close by, and only there", () => {
  const circle = around([0, 0], 20, 0, 2 * Math.PI);
  expect(finer(circle, above([0, 0], 300))).toBe(circle);
  expect(finer(circle, undefined)).toBe(circle);

  const close = finer(circle, above([20, 0], 2));
  expect(offNear(circle, 20, [20, 0], 2)).toBeGreaterThan(0.02);
  expect(offNear(close, 20, [20, 0], 2)).toBeLessThan(2.5e-4);
  expect(close.length).toBeLessThan(500);
  // What was there stays, so that everything keeps its ends.
  expect(circle.every((point) => close.includes(point))).toBe(true);
  // A flat arc has few pieces to begin with.
  const flat = around([0, 0], 1000, 0, 0.02);
  expect(flat.length).toBe(3);
  expect(offNear(finer(flat, above([1000, 10], 30)), 1000, [1000, 10], 50)).toBeLessThan(5e-3);
});

test("without perspective, what lies deeper gets as many places", () => {
  const circle = around([0, 0], 20, 0, 2 * Math.PI);
  const from: Eye = { ...above([20, 0], 2), at: [20, 0, 0], way: [0, 1, 0] };
  const [slanted] = [finer(circle, { ...from, key: "slanted" })];
  expect(offNear(slanted, 20, [19, 6], 2)).toBeLessThan(8e-4);
});

test("lines stay the same list while none of them needs more", () => {
  const lines = [
    { points: around([0, 0], 5, 0, 1) },
    {
      points: [
        [0, 0],
        [9, 9],
      ] as Position[],
    },
  ];
  expect(finely(lines, above([0, 0], 500))).toBe(lines);
  const close = finely(lines, above([5, 0], 2));
  expect(close[0]!.points.length).toBeGreaterThan(lines[0]!.points.length);
  expect(close[1]).toBe(lines[1]);
  expect(finely(lines, above([5, 0], 2))).toBe(close);
});

test("the nearest place is on the arc itself", () => {
  const arc = around([0, 0], 100, 0, Math.PI / 2);
  const turn = 0.07;
  const { off, at, along } = nearestOn(arc, [101 * Math.cos(turn), 101 * Math.sin(turn)]);
  expect(off).toBeCloseTo(1, 6);
  expect(Math.hypot(...at)).toBeCloseTo(100, 9);
  expect(along).toBeCloseTo(turn / (Math.PI / 2), 6);
  expect(nearestOn(arc, [100, -3])).toEqual({ off: 3, at: [100, 0], along: 0 });
});

test("an outline of the engine gets as smooth as the lines that it goes along", () => {
  const circle = { points: around([0, 0], 20, 0, 2 * Math.PI) };
  const chord = {
    points: [
      [0, -20],
      [0, 20],
    ] as Position[],
  };
  // The right half, which goes past where the circle starts.
  const half = around([0, 0], 20, -Math.PI / 2, Math.PI / 2);
  const eye = above([20, 0], 2);
  const fine = finerAlong(half, [circle, chord], eye);
  expect(offNear(fine, 20, [20, 0], 2)).toBeLessThan(2.5e-4);
  expect(fine.every(([x]) => x > -1e-9)).toBe(true);
  expect(finerAlong(half, [circle, chord], above([0, 0], 500))).toBe(half);
});

test("what has its own size is as smooth", () => {
  const eye = above([50, 0], 2);
  const within = eyeWithin(eye, [30, 0], 2);
  const circle = around([0, 0], 10, 0, 2 * Math.PI);
  expect(within.at).toEqual([10, 0, 1]);
  expect(offNear(finer(circle, within), 10, [10, 0], 1) * 2).toBeLessThan(2.5e-4);
});

test("a round edge of a face gets its real shape back, whichever way it goes", () => {
  const edge = [0, -0.7, -1.4].map((angle): Position => [
    3 + 50 * Math.cos(angle),
    50 * Math.sin(angle),
  ]);
  const line = edgeLine({ points: edge, center: [3, 0] });
  expect(line[0]![0]).toBeCloseTo(53);
  expect(line.at(-1)![0]).toBeCloseTo(edge[2]![0]);
  expect(line.at(-1)![1]).toBeCloseTo(edge[2]![1]);
  expect(line.length).toBeGreaterThan(10);
  expect(edgeLine({ points: edge })).toBe(edge);
});
