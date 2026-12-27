import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { useSketch } from "@/sketch/state";
import { canUndo } from "@/state/file";

import {
  choose,
  click,
  doubleClick,
  drag,
  move,
  openInPage,
  rightClick,
  sketchNow,
  user,
} from "./editing/mouseForTest";
import { line, sketchForTest } from "./editing/sketchForTest";

beforeEach(async () => {
  await openInPage(sketchForTest({}, []));
  await user.keyboard("p");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const places = () => sketchNow().points.map(({ at }) => at);
const shapes = () => sketchNow().shapes;
const undoOnce = () => user.keyboard("{Control>}z{/Control}");
const redoOnce = () => user.keyboard("{Control>}y{/Control}");

test("clicking makes corners, and dragging makes curves", async () => {
  await click([10, 10]);
  expect(places()).toEqual([[10, 10]]);
  await click([40, 10]);
  await drag([40, 30], [40, 40]);
  await click([10, 30]);

  expect(sketchNow().points).toEqual([
    { id: "p1", at: [10, 10] },
    { id: "p2", at: [40, 10] },
    { id: "p3", at: [40, 30], type: "symmetric" },
    { id: "p4", at: [10, 30] },
  ]);
  expect(shapes()).toEqual([
    line("l1", "p1", "p2"),
    { id: "s1", kind: "curve", start: "p2", end: "p3", end_handle: [0, -10] },
    { id: "s2", kind: "curve", start: "p3", end: "p4", start_handle: [0, 10] },
  ]);
});

test("Ctrl+Z takes back one point at a time while drawing, and drawing goes on from there", async () => {
  await click([10, 10]);
  await click([40, 10]);
  await click([40, 30]);
  await undoOnce();
  expect(places()).toHaveLength(2);
  expect(shapes()).toHaveLength(1);
  await undoOnce();
  expect(places()).toEqual([[10, 10]]);
  await redoOnce();

  await click([20, 40]);
  expect(shapes()).toHaveLength(2);
  expect(shapes()[1]).toMatchObject({ start: "p2" });
  for (let left = 0; left < 3; left++) await undoOnce();
  expect(places()).toEqual([]);
  expect(canUndo()).toBe(false);
});

test("a curve goes on from where undo and redo left it", async () => {
  await click([10, 10]);
  await drag([40, 10], [40, 20]);
  await click([10, 40]);
  await undoOnce();
  await click([20, 40]);
  expect(shapes()[1]).toMatchObject({ start: "p2", start_handle: [0, 10] });
});

test("clicking the first point closes the shape and stops", async () => {
  await click([10, 10]);
  await click([40, 10]);
  await click([40, 40]);
  await move([10, 10]);
  expect(screen.getByText("Click to close the shape")).toBeDefined();
  await click([10, 10]);

  expect(places()).toHaveLength(3);
  expect(shapes().at(-1)).toEqual(line("l3", "p3", "p1"));
  await move([20, 30]);
  expect(screen.queryByText(/to stop$/)).toBeNull();
  await click([0, 40]);
  expect(shapes()).toHaveLength(3);
});

test("the grid spot under a point counts as that point", async () => {
  await click([10, 10]);
  await click([40, 10]);
  await click([40, 40]);
  // Too far away to snap to the point, but this is where the grid leads.
  await click([12.4, 12.4]);
  expect(places()).toHaveLength(3);
  expect(shapes().at(-1)).toEqual(line("l3", "p3", "p1"));
});

test.each(["{Enter}", "{Escape}"])("%s stops drawing and keeps everything", async (key) => {
  await click([10, 10]);
  await click([40, 10]);
  await move([40, 30]);
  expect(screen.getByText("Enter, Esc or double-click to stop")).toBeDefined();
  await user.keyboard(key);

  expect(shapes()).toHaveLength(1);
  expect(useSketch.getState()).toMatchObject({ tool: "pen" });
  await click([40, 40]);
  expect(shapes()).toHaveLength(1);
  expect(places()).toHaveLength(3);
});

test("a double click adds its point once, and stops", async () => {
  await click([10, 10]);
  await doubleClick([40, 10]);
  expect(places()).toEqual([
    [10, 10],
    [40, 10],
  ]);
  await click([40, 40]);
  expect(shapes()).toHaveLength(1);
});

test("clicking the last point again ends the curve there in a corner", async () => {
  await click([10, 10]);
  await drag([40, 10], [40, 20]);
  await click([40, 10]);
  await click([10, 40]);
  expect(shapes()).toEqual([
    { id: "s1", kind: "curve", start: "p1", end: "p2", end_handle: [0, -10] },
    line("l1", "p2", "p3"),
  ]);
});

test("Delete takes out the last point", async () => {
  await click([10, 10]);
  await click([40, 10]);
  await user.keyboard("{Delete}");
  expect(places()).toEqual([[10, 10]]);
  await click([10, 40]);
  expect(shapes()).toHaveLength(1);
});

test("drawing goes on from a point that is there already", async () => {
  await click([10, 10]);
  await click([40, 10]);
  await user.keyboard("{Escape}{Escape}");
  expect(useSketch.getState().tool).toBeUndefined();

  await rightClick([40, 10]);
  await choose(/^Draw from here/);
  expect(useSketch.getState().tool).toBe("pen");
  await click([40, 40]);
  expect(shapes()).toEqual([line("l1", "p1", "p2"), line("l2", "p2", "p3")]);
});
