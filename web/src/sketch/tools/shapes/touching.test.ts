// @vitest-environment node

import { expect, test } from "vite-plus/test";

import type { Position } from "@/format";

import { type Touchable, touchingThree, touchingTwo } from "./touching";

const round = (x: number, y: number, radius = 5): Touchable => ({ center: [x, y], radius });
const THREE: [Touchable, Touchable, Touchable] = [round(0, 0), round(20, 0), round(10, 15)];

test("a circle between three others or around them, by which side was clicked", () => {
  const between = touchingThree(THREE, [[3.54, 3.54], [16.46, 3.54], [10, 10]]); // prettier-ignore
  expect(between?.center[1]).toBeCloseTo(4.167, 2);
  expect(between?.radius).toBeCloseTo(5.833, 2);
  const around = touchingThree(THREE, [[-3.54, -3.54], [23.54, -3.54], [10, 20]]); // prettier-ignore
  expect(around?.center[1]).toBeCloseTo(4.167, 2);
  expect(around?.radius).toBeCloseTo(15.833, 2);
});

test("a circle between two others or around them, by which side was clicked", () => {
  const two: [Touchable, Touchable] = [round(-10, 0), round(10, 0)];
  expect(touchingTwo(two, [0, 0], [[-5, 0], [5, 0]])?.radius).toBeCloseTo(5); // prettier-ignore
  expect(touchingTwo(two, [0, 0], [[-15, 0], [15, 0]])?.radius).toBeCloseTo(15); // prettier-ignore
});

test("a circle never lies right on the round end of a slot", () => {
  const sides: [Touchable, Touchable] = [
    { a: [0, 5], b: [20, 5] },
    { a: [0, -5], b: [20, -5] },
  ];
  const made = touchingThree([...sides, round(20, 0)], [[14, 5], [14, -5], [25, 0]]); // prettier-ignore
  expect(made?.center[0]).toBeCloseTo(10);
  expect(made?.radius).toBeCloseTo(5);
});

test("whatever circle was meant, clicks near where it touches find it", () => {
  let seed = 7;
  const next = (from: number, to: number) => {
    seed = (seed * 16807) % 2147483647;
    return from + ((to - from) * seed) / 2147483647;
  };
  let missed = 0;
  for (let count = 0; count < 300; count++) {
    const meant = { center: [next(-9, 9), next(-9, 9)] as Position, radius: next(10, 20) };
    const start = next(0, 6);
    const touched = (turn: number): [Touchable, Position] => {
      const angle = start + turn + next(-0.5, 0.5);
      const way: Position = [Math.cos(angle), Math.sin(angle)];
      const radius = next(2, 8);
      const far = meant.radius + (next(0, 1) < 0.5 ? radius : -radius);
      const center: Position = [meant.center[0] + way[0] * far, meant.center[1] + way[1] * far];
      const side = far > meant.radius ? angle + Math.PI : angle;
      const click = side + next(-0.1, 0.1);
      const at: Position = [
        center[0] + Math.cos(click) * radius,
        center[1] + Math.sin(click) * radius,
      ];
      return [{ center, radius }, at];
    };
    const [a, b, c] = [touched(0), touched(2), touched(4)];
    const found = touchingThree([a[0], b[0], c[0]], [a[1], b[1], c[1]]);
    if (!found || Math.abs(found.radius - meant.radius) > 1e-4) missed++;
  }
  expect(missed).toBe(0);
});
