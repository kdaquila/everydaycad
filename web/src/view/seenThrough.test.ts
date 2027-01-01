import { expect, test } from "vite-plus/test";

import { coverOf } from "./seenThrough";
import { isSeeThrough, switchTransparency, useView } from "./view";

test("faces fade evenly from solid to gone", () => {
  expect(coverOf(0)).toEqual({ all: 1, nearest: 0 });
  expect(coverOf(1)).toEqual({ all: 0, nearest: 0 });
  // Nearly solid, the nearest face hides nearly all behind it, whatever order they are drawn in.
  expect(coverOf(0.01).nearest).toBeGreaterThan(0.95);
  for (let share = 0.01; share < 1; share += 0.01) {
    const { all, nearest } = coverOf(share);
    expect((1 - all) ** 2 * (1 - nearest)).toBeCloseTo(share ** 2);
  }
});

test("Alt+Z goes between solid and the last transparency, and you pick through the parts", () => {
  useView.setState(useView.getInitialState(), true);
  expect(isSeeThrough()).toBe(false);
  switchTransparency();
  expect(useView.getState().transparency).toBe(0.58);
  expect(isSeeThrough()).toBe(true);
  useView.setState({ transparency: 0.2 });
  switchTransparency();
  expect(useView.getState().transparency).toBe(0);
  switchTransparency();
  expect(useView.getState().transparency).toBe(0.2);
});
