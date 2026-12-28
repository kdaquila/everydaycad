import { act, cleanup, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vite-plus/test";

import { commandOf, runCommand } from "@/commands/commands";
import type { Position } from "@/format";
import { solvedIn } from "@/sketch/built";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { linesOf } from "@/sketch/lines";
import { useSketch } from "@/sketch/state";
import { canUndo, undo } from "@/state/file";
import { useWindow } from "@/state/window";

import { selectItems, useEditing } from "./editing/editing";
import { click, doubleClick, drag, openInPage, sketchNow, user } from "./editing/mouseForTest";
import { line, sketchForTest } from "./editing/sketchForTest";

beforeAll(useEngine);
afterAll(stopEngine);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Half of an outline, open along the y axis. */
const half = sketchForTest({ p1: [0, 0], p2: [30, 0], p3: [20, 35], p4: [0, 35] }, [
  line("l1", "p1", "p2"),
  line("l2", "p2", "p3"),
  line("l3", "p3", "p4"),
]);
/** A curve beside the y axis, with a handle at each end. */
const curved = sketchForTest({ p1: [10, 0], p2: [40, 20] }, [
  { id: "s1", kind: "curve", start: "p1", end: "p2", start_handle: [15, -5], end_handle: [0, -10] },
]);

const start = () => act(() => runCommand(commandOf("mirror")));
const select = (...ids: string[]) => act(() => selectItems(ids));
const selected = () => useEditing.getState().selected;
const said = () => useWindow.getState().notice;
const at = (id: string) => solvedIn(sketchNow()).points.get(id)!;
const kinds = () => sketchNow().constraints.map(({ kind }) => kind);
const near = ([x, y]: Position) => [expect.closeTo(x, 4), expect.closeTo(y, 4)];
const outline = (id: string) => linesOf(sketchNow()).find((each) => each.id === id)!.points;
const flipped = (points: Position[]) => points.map(([x, y]) => near([-x, y]));

test("what is selected is mirrored with one click, and closes at the line", async () => {
  await openInPage(half);
  select("l1", "l2", "l3");
  start();
  expect(screen.getByText(/Now click the line to mirror across/)).toBeTruthy();
  await click([0, -25]);

  expect(sketchNow().shapes).toHaveLength(6);
  expect(kinds()).toEqual(["coincident", "symmetric", "symmetric", "coincident"]);
  expect(at("p5")).toEqual(near([-30, 0]));
  expect(selected()).toEqual(["l4", "l5", "l6"]);
  expect(useSketch.getState().tool).toBeUndefined();

  // It goes on following the other side.
  await click([60, 60]);
  await drag([30, 0], [40, 5], [45, 10]);
  expect(at("p2")).toEqual(near([45, 10]));
  expect(at("p5")).toEqual(near([-45, 10]));
  undo();
  undo();
  expect(sketchNow()).toEqual(half);
  expect(canUndo()).toBe(false);
});

test("without a selection it asks what to mirror first", async () => {
  await openInPage(half);
  start();
  expect(screen.getByText(/Click what to mirror/)).toBeTruthy();
  await click([15, 0]);
  expect(selected()).toEqual(["l1"]);
  await click([15, 0]);
  expect(selected()).toEqual([]);
  await doubleClick([25, 17.5]);
  expect(selected().toSorted()).toEqual(["l1", "l2", "l3"]);

  await user.keyboard("{Enter}");
  await click([25, 17.5]);
  // A line that is mirrored itself can be the one to mirror across.
  expect(sketchNow().shapes).toHaveLength(5);
  undo();
  expect(sketchNow()).toEqual(half);
});

test("Esc starts over, and then puts the tool away", async () => {
  await openInPage(half);
  select("l1");
  start();
  await user.keyboard("{Escape}");
  expect(selected()).toEqual([]);
  expect(useSketch.getState().tool).toBe("mirror");
  await user.keyboard("{Escape}");
  expect(useSketch.getState().tool).toBeUndefined();
  expect(canUndo()).toBe(false);
});

test("what is its own mirror image says so", async () => {
  await openInPage(half);
  select("l1");
  start();
  await click([-40, 0]);
  expect(said()).toBe("This is its own mirror image across that line.");
  expect(sketchNow()).toEqual(half);
  // The next click can be another line.
  await click([0, -25]);
  expect(sketchNow().shapes).toHaveLength(4);
});

test("a curve goes on looking like the other side", async () => {
  await openInPage(curved);
  select("s1");
  start();
  await click([0, -25]);
  expect(kinds()).toEqual(["symmetric"]);
  expect(outline("s2")).toEqual(flipped(outline("s1")));

  // By an end, and by a handle of the image.
  await click([60, 60]);
  await drag([40, 20], [45, 30]);
  expect(at("p4")).toEqual(near([-45, 30]));
  expect(outline("s2")).toEqual(flipped(outline("s1")));
  select("s2");
  await drag([-25, -5], [-30, -20]);
  expect(sketchNow().shapes[0]).toMatchObject({ start_handle: near([20, -20]) });
  expect(outline("s2")).toEqual(flipped(outline("s1")));
  await act(settled);
  expect(screen.getByLabelText(/Symmetry, curve to curve across y axis/)).toBeTruthy();
});
