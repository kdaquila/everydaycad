import { act, cleanup, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vite-plus/test";

import { commandOf, whyNotRun } from "@/commands/commands";
import { waitFor } from "@/sketch/adding";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { finishSketch, startTool } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { canUndo, undo } from "@/state/file";

import { selectItems, useEditing } from "./editing/editing";
import { click, openInPage, sketchNow, user } from "./editing/mouseForTest";
import { usePiece } from "./editing/piece";
import { line, sketchForTest } from "./editing/sketchForTest";

beforeAll(useEngine);
afterAll(stopEngine);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const empty = sketchForTest({}, []);
const corner = sketchForTest({ p1: [10, 0], p2: [40, 0], p3: [40, 30] }, [
  line("l1", "p1", "p2"),
  line("l2", "p2", "p3"),
]);
/** Which shapes are construction lines, in the order they were drawn. */
const guides = () => sketchNow().shapes.map(({ construction }) => construction === true);
const select = (...ids: string[]) => act(() => selectItems(ids));
const pressQ = async () => {
  await user.keyboard("q");
  await act(settled);
};
const isOn = () => useSketch.getState().isConstruction;

test("Q turns all that is selected into construction lines and back, as one step", async () => {
  await openInPage({
    ...corner,
    shapes: [{ ...corner.shapes[0]!, construction: true }, corner.shapes[1]!],
  });
  select("l1", "l2", "p1");
  await pressQ();
  expect(guides()).toEqual([true, true]);
  expect(useEditing.getState().selected).toEqual(["l1", "l2", "p1"]);
  await pressQ();
  expect(guides()).toEqual([false, false]);
  expect(isOn()).toBe(false);
  act(() => void undo());
  act(() => void undo());
  expect(guides()).toEqual([true, false]);
  expect(canUndo()).toBe(false);
});

test("with only points selected it is grey and says why", async () => {
  await openInPage(corner);
  select("p1");
  expect(whyNotRun(commandOf("construction"))).toMatch(/^Only lines and curves/);
  await pressQ();
  expect(guides()).toEqual([false, false]);
  expect(isOn()).toBe(false);

  select();
  await pressQ();
  select("p1");
  expect(whyNotRun(commandOf("construction"))).toMatch(/To stop drawing new ones that way/);
});

test("Q is about the whole line, also when a piece of it is picked", async () => {
  const crossed = sketchForTest({ p1: [-30, 0], p2: [30, 0], p3: [0, -20], p4: [0, 20] }, [
    line("l1", "p1", "p2"),
    line("l2", "p3", "p4"),
  ]);
  await openInPage(crossed);
  await click([15, 0]);
  await click([15, 0]);
  expect(usePiece.getState().piece).toBeDefined();
  await pressQ();
  expect(guides()).toEqual([true, false]);
  expect(usePiece.getState().piece).toBeUndefined();
  expect(useEditing.getState().selected).toEqual(["l1"]);
});

test("the pen goes on with construction lines from the next piece on, and the hint says so", async () => {
  await openInPage(empty);
  await user.keyboard("p");
  await click([10, 0]);
  await click([40, 0]);
  await pressQ();
  expect(screen.getByText(/New lines are construction lines\./)).toBeTruthy();
  await click([40, 30]);
  await pressQ();
  await click([10, 30]);
  expect(guides()).toEqual([false, true, false]);
  expect(sketchNow().shapes).toHaveLength(3);
});

/** Draws from the first point to the second with the pen. */
const draw = async () => {
  await user.keyboard("p");
  await click([10, 0]);
  await click([40, 0]);
  await user.keyboard("{Escape}{Escape}");
};

test("the pen draws over a construction line, but no construction line over another line", async () => {
  await openInPage(corner);
  select("l1");
  await pressQ();
  await draw();
  expect(guides()).toEqual([true, false, false]);
  await pressQ();
  expect(isOn()).toBe(true);
  await draw();
  expect(sketchNow().shapes).toHaveLength(3);
});

test("Q goes by what was selected when it was pressed", async () => {
  await openInPage(corner);
  select("l1");
  const done: (() => void)[] = [];
  waitFor(new Promise<void>((resolve) => done.push(resolve)));
  await user.keyboard("q");
  select("l2");
  done[0]?.();
  await act(settled);
  await vi.waitFor(() => expect(guides()).toEqual([true, false]));
});

test.each([
  [
    "rectangle",
    4,
    [
      [10, 0],
      [40, 30],
    ],
  ],
  [
    "circle",
    1,
    [
      [10, 0],
      [20, 0],
    ],
  ],
  [
    "arc",
    1,
    [
      [10, 0],
      [40, 0],
      [25, 10],
    ],
  ],
  [
    "conic",
    1,
    [
      [10, 0],
      [40, 0],
      [25, 30],
      [25, 10],
    ],
  ],
  [
    "polygon",
    6,
    [
      [10, 0],
      [30, 0],
    ],
  ],
  [
    "slot",
    4,
    [
      [10, 0],
      [40, 0],
      [40, 10],
    ],
  ],
] as const)("%s is drawn with construction lines", async (tool, count, places) => {
  await openInPage(corner);
  act(() => startTool(tool));
  await click([...places[0]]);
  await pressQ();
  for (const at of places.slice(1)) await click([at[0], at[1]]);
  // What was there stays as it is.
  expect(guides()).toEqual([false, false, ...Array.from({ length: count }, () => true)]);
});

/** Mirrors the first line across the y axis. */
const mirror = async () => {
  select();
  act(() => startTool("mirror"));
  await click([25, 0]);
  await user.keyboard("{Enter}");
  await click([0, -25]);
  await act(settled);
};

test("a mirror image is made of construction lines, and isn't made on top of what is there", async () => {
  await openInPage(corner);
  await pressQ();
  await mirror();
  expect(guides()).toEqual([false, false, true]);
  await mirror();
  expect(sketchNow().shapes).toHaveLength(3);
});

test("it goes off when the sketch closes", async () => {
  await openInPage(corner);
  await pressQ();
  expect(commandOf("construction").isOn?.()).toBe(true);
  act(finishSketch);
  expect(useSketch.getState().open).toBeUndefined();
  expect(isOn()).toBe(false);
});
