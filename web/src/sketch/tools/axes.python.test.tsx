import { act, cleanup, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vite-plus/test";

import { commands, runCommand } from "@/commands/commands";
import type { Position, Sketch } from "@/format";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { pickRuleAgain } from "@/sketch/pickRule";
import { useSketch } from "@/sketch/state";
import { canUndo, undo } from "@/state/file";
import { useWindow } from "@/state/window";
import { ToolsPanel } from "@/window/ToolsPanel";

import { useEditing } from "./editing/editing";
import { click, drag, move, openInPage, sketchNow, user } from "./editing/mouseForTest";
import { line, sketchForTest } from "./editing/sketchForTest";

/* Constraints and dimensions on the axes of a sketch, with the mouse. */

beforeAll(useEngine);
afterAll(stopEngine);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Two slanted lines and two circles, all clear of the axes. */
const loose = sketchForTest(
  {
    p1: [10, 8],
    p2: [40, 16],
    p3: [-35, 8],
    p4: [-12, 12],
    p5: [-30, -25],
    p6: [22, -22],
  },
  [
    line("l1", "p1", "p2"),
    line("l2", "p3", "p4"),
    { id: "o1", kind: "circle", center: "p5", radius: 8 },
    { id: "o2", kind: "circle", center: "p6", radius: 8 },
  ],
);
const ON_X: Position = [48, 0];
const ON_Y: Position = [0, 32];

/** A four-sided shape whose bottom line starts at the origin. */
const leaning: Sketch = {
  ...sketchForTest({ p1: [0, 0], p2: [40, 10], p3: [34, 34], p4: [-6, 30] }, [
    line("l1", "p1", "p2"),
    line("l2", "p2", "p3"),
    line("l3", "p3", "p4"),
    line("l4", "p4", "p1"),
  ]),
  constraints: [{ id: "c1", kind: "coincident", items: ["p1", "origin"] }],
};

const start = async (id: string) => {
  act(() => runCommand(commands.find((each) => each.id === id)!));
  await act(settled);
};
const at = (id: string) => sketchNow().points.find((point) => point.id === id)!.at;
const rules = () => sketchNow().constraints.map(({ id, ...rule }) => id && rule);
const sizes = () =>
  sketchNow().dimensions.map(({ kind, items, value }) => ({ kind, items, value }));
const message = () => useWindow.getState().notice;
const box = () => screen.getByRole<HTMLInputElement>("textbox", { name: /^Size/ });
const slant = (a: string, b: string) =>
  (Math.atan2(at(b)[1] - at(a)[1], at(b)[0] - at(a)[0]) * 180) / Math.PI;
async function type(text: string) {
  await user.clear(box());
  await user.keyboard(`${text}{Enter}`);
  await act(settled);
}
async function takeBack() {
  act(() => void undo());
  await act(settled);
}

test("each constraint can be to an axis, as one step to undo", async () => {
  await openInPage(loose);
  for (const [tool, places, rule] of [
    ["coincident", [[10, 8], ON_X], { kind: "coincident", items: ["p1", "x-axis"] }],
    ["parallel", [[25, 12], ON_X], { kind: "parallel", items: ["l1", "x-axis"] }],
    ["perpendicular", [ON_X, [25, 12]], { kind: "perpendicular", items: ["x-axis", "l1"] }],
    ["tangent", [[22, -14], ON_Y], { kind: "tangent", items: ["o2", "y-axis"] }],
    [
      "symmetric",
      [[-30, -25], [22, -22], ON_Y],
      { kind: "symmetric", items: ["p5", "p6"], about: "y-axis" },
    ],
  ] as const) {
    await start(tool);
    for (const [x, y] of places) await click([x, y]);
    expect(rules()).toEqual([rule]);
    expect(sketchNow().points).not.toEqual(loose.points);
    await takeBack();
    expect(sketchNow()).toEqual(loose);
    expect(canUndo()).toBe(false);
  }
});

test("what makes no sense with an axis is refused in words", async () => {
  await openInPage(loose);
  for (const [tool, places, words] of [
    ["coincident", [ON_X, ON_Y], /Nothing can move either of these/],
    ["parallel", [ON_X, ON_Y], /Nothing can move either of these/],
    ["equal", [ON_X], /goes on forever, so nothing can be as long/],
    ["level", [ON_X], /can't turn/],
    ["regular", [ON_Y], /can't be the side of a shape/],
    ["symmetric", [ON_Y], /line to mirror across/],
    ["dimension", [ON_X, ON_Y], /Nothing can move either of these/],
  ] as const) {
    await start(tool);
    for (const [x, y] of places) await click([x, y]);
    expect(JSON.stringify(message())).toMatch(words);
    expect(sketchNow()).toEqual(loose);
    await user.keyboard("{Escape}{Escape}{Escape}");
    act(() => useWindow.setState({ notice: undefined }));
  }
});

async function picked(place: Position) {
  await move(place);
  return useEditing.getState().hovered;
}

test("points and lines win over an axis, and the origin over both", async () => {
  await openInPage(
    sketchForTest({ p1: [-20, -1], p2: [20, 1], p3: [40, 0] }, [line("l1", "p1", "p2")]),
  );
  await start("dimension");
  expect(await picked([60, 0])).toBe("x-axis");
  expect(await picked([0, -30])).toBe("y-axis");
  expect(await picked([40, 0])).toBe("p3");
  expect(await picked([14, 0.4])).toBe("l1");
  expect(await picked([0, 0])).toBe("origin");
});

test("the angle of a line to an axis goes by the label's side, and turns the line", async () => {
  await openInPage(leaning);
  // Before there is a size, the end of the line can go anywhere.
  await drag([40, 10], [45, 15], [35, 20]);
  expect(at("p2")).toEqual([35, 20]);
  await takeBack();

  await user.keyboard("{Escape}"); // The corner is still selected.
  await start("dimension");
  const degrees = (Math.atan2(10, 40) * 180) / Math.PI;
  await click([20, 5]);
  await click([55, 0]);
  await click([-20, 12]);
  expect(Number(box().value)).toBeCloseTo(180 - degrees, 2);
  await user.keyboard("{Escape}{Escape}");
  await start("dimension");
  await click([20, 5]);
  await click([55, 0]);
  await click([30, 3]);
  expect(Number(box().value)).toBeCloseTo(degrees, 2);
  await type("30");
  expect(sizes()).toEqual([
    { kind: "angle", items: expect.arrayContaining(["l1", "x-axis"]), value: 30 },
  ]);
  expect(slant("p1", "p2")).toBeCloseTo(30, 5);
  expect(at("p1")).toEqual([0, 0]);

  // Now it can only get longer or shorter.
  await user.keyboard("{Escape}{Escape}");
  const [x, y] = at("p2");
  await drag([x, y], [x + 5, y - 5], [x + 12, y - 4]);
  expect(slant("p1", "p2")).toBeCloseTo(30, 4);
  expect(at("p2")[0]).toBeGreaterThan(x);
});

test("a point and a parallel line can be some distance from an axis", async () => {
  await openInPage({
    ...loose,
    constraints: [{ id: "c1", kind: "parallel", items: ["l2", "x-axis"] }],
  });
  await start("dimension");
  await click([22, -22]);
  await click(ON_Y);
  await click([11, -36]);
  await type("15");
  expect(at("p6")[0]).toBeCloseTo(15, 6);
  await click(ON_X);
  await click([-24, at("p3")[1]]);
  await click([-45, 5]);
  await type("12");
  expect(at("p3")[1]).toBeCloseTo(12, 6);
  expect(at("p4")[1]).toBeCloseTo(12, 6);
  expect(sizes()).toEqual([
    { kind: "distance", items: ["p6", "y-axis"], value: 15 },
    { kind: "distance", items: ["l2", "x-axis"], value: 12 },
  ]);
});

test("a size that lost its line can go to an axis", async () => {
  await openInPage({
    ...loose,
    dimensions: [{ id: "d1", kind: "distance", items: ["p5", "plate/l9 & plate/top"], value: 25 }],
  });
  act(() => pickRuleAgain("d1"));
  await click(ON_X);
  expect(sizes()).toEqual([{ kind: "distance", items: ["p5", "x-axis"], value: 25 }]);
  expect(useSketch.getState().tool).toBeUndefined();
});

test("Dimension is the first of the constraints in the tools", () => {
  render(<ToolsPanel />);
  const names = screen.getAllByRole("button").map((each) => each.textContent);
  const first = names.findIndex((name) => name?.includes("Dimension"));
  expect(names[first + 1]).toMatch(/Coincident/);
  expect(names.filter((name) => name?.includes("Dimension"))).toHaveLength(1);
});
