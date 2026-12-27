import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";

import type { Sketch } from "@/format";
import type { SketchShape } from "@/server/messages";
import { useBuilt } from "@/sketch/built";
import { useSketch } from "@/sketch/state";
import { canUndo, openFile, undo } from "@/state/file";

import { useEditing } from "./editing/editing";
import {
  choose,
  click,
  doubleClick,
  drag,
  hold,
  move,
  openInPage,
  rightClick,
  sketchNow,
  user,
} from "./editing/mouseForTest";
import { line, sketchForTest } from "./editing/sketchForTest";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const box = sketchForTest({ p1: [10, 10], p2: [40, 10], p3: [40, 30], p4: [10, 30] }, [
  line("l1", "p1", "p2"),
  line("l2", "p2", "p3"),
  line("l3", "p3", "p4"),
  line("l4", "p4", "p1"),
]);
const placeOf = (id: string) => sketchNow().points.find((point) => point.id === id)?.at;
const shapeOf = (id: string) => sketchNow().shapes.find((shape) => shape.id === id);
const selected = () => useEditing.getState().selected;

test("dragging a point is one step to undo, saved only when it is let go", async () => {
  await openInPage(box);
  let saves = 0;
  const { useServer } = await import("@/server/store");
  const stop = useServer.subscribe((now, before) => {
    if (now.file !== before.file) saves++;
  });
  await drag([40, 30], [45, 35], [50, 35], [50, 40]);
  stop();

  expect(placeOf("p3")).toEqual([50, 40]);
  expect(saves).toBe(1);
  undo();
  expect(sketchNow()).toEqual(box);
  expect(canUndo()).toBe(false);
});

test("what a lost constraint held in place stays where it is shown", async () => {
  const equal: Sketch = {
    ...box,
    constraints: [{ id: "c1", kind: "equal", items: ["l1", "l3"] }],
  };
  // As if the engine had moved p3 up from where it was drawn.
  const built: SketchShape = {
    id: equal.id,
    plane: { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
    outline: [],
    points: { ...Object.fromEntries(equal.points.map(({ id, at }) => [id, at])), p3: [40, 35] },
    radii: {},
  };
  for (const way of ["{Delete}", "{Shift>}{Delete}{/Shift}"]) {
    await openInPage(equal);
    act(() => useBuilt.setState({ file: openFile(), sketches: new Map([[equal.id, built]]) }));
    await click([10, 10]);
    await user.keyboard(way);
    expect(sketchNow().constraints).toEqual([]);
    expect(placeOf("p3")).toEqual([40, 35]);
    undo();
    expect(sketchNow()).toEqual(equal);
    cleanup();
  }
});

test("Esc during a drag puts it back", async () => {
  await openInPage(box);
  await hold([40, 30], [50, 40], () => user.keyboard("{Escape}"));
  expect(placeOf("p3")).toEqual([40, 30]);
  expect(canUndo()).toBe(false);
});

test("a click only selects, and dragging back to the start changes nothing", async () => {
  await openInPage(box);
  await click([40, 30]);
  expect(selected()).toEqual(["p3"]);
  expect(await screen.findByRole("button", { name: "Point type" })).toBeDefined();
  await drag([40, 30], [50, 40], [40, 30]);
  expect(canUndo()).toBe(false);

  await click([25, 20]);
  expect(selected()).toEqual([]);
});

test("Shift adds to what is selected, and it moves together", async () => {
  await openInPage(box);
  await click([40, 30]);
  await click([10, 30], { shiftKey: true });
  expect(selected()).toEqual(["p3", "p4"]);
  await drag([40, 30], [40, 40]);
  expect([placeOf("p3"), placeOf("p4")]).toEqual([
    [40, 40],
    [10, 40],
  ]);

  await doubleClick([25, 10]);
  expect(selected().toSorted()).toEqual(["l1", "l2", "l3", "l4"]);
  await user.keyboard("{Escape}");
  expect(selected()).toEqual([]);
  expect(useSketch.getState().open).toBeDefined();
});

test("what a constraint holds stays put, says why, and leaves nothing to undo", async () => {
  await openInPage({
    ...box,
    constraints: [{ id: "c1", kind: "vertical", items: ["l2"] }],
    dimensions: [{ id: "d1", kind: "distance", items: ["l2"], value: 20 }],
  });
  await drag([40, 30], [40, 40]);
  expect(placeOf("p3")).toEqual([40, 30]);
  expect(canUndo()).toBe(false);
  expect(screen.getByText(/holds this, so it can't move that way/)).toBeDefined();
});

test("circles and arcs can be moved and resized", async () => {
  await openInPage(
    sketchForTest({ c: [30, 20], m: [-20, 0], a: [-10, 0], b: [-30, 0] }, [
      { id: "o1", kind: "circle", center: "c", radius: 10 },
      { id: "a1", kind: "arc", center: "m", start: "a", end: "b" },
    ]),
  );
  await drag([30, 30], [30, 40]);
  expect(shapeOf("o1")).toMatchObject({ radius: 20 });
  await drag([30, 20], [40, 20]);
  expect(placeOf("c")).toEqual([40, 20]);

  await drag([-10, 0], [0, 0]);
  expect([placeOf("a"), placeOf("m"), placeOf("b")]).toEqual([
    [0, 0],
    [-15, 0],
    [-30, 0],
  ]);
});

test("the list beside a point changes its type, and its handles can be dragged", async () => {
  await openInPage(box);
  await click([40, 30]);
  (await screen.findByRole("button", { name: "Point type" })).focus();
  await user.keyboard("{Enter}");
  await choose(/^Symmetric/);
  expect(shapeOf("l2")?.kind).toBe("curve");
  const shape = shapeOf("l3");
  if (shape?.kind !== "curve" || !shape.start_handle) throw new Error("There is no handle.");

  const [x, y] = shape.start_handle;
  await drag([40 + x, 30 + y], [30, 40]);
  expect(shapeOf("l3")).toMatchObject({ start_handle: [-10, 10] });
  expect(shapeOf("l2")).toMatchObject({ end_handle: [10, -10] });
});

test("the menu of a line adds a point, bends it, and makes it a guide", async () => {
  await openInPage(box);
  await rightClick([25, 10]);
  await choose(/^Add a point/);
  expect(sketchNow().shapes).toHaveLength(5);
  expect(selected()).toHaveLength(1);

  await rightClick([25, 30]);
  await choose(/^Make it a curve/);
  expect(shapeOf("l3")?.kind).toBe("curve");

  await rightClick([10, 20]);
  await user.click(await screen.findByText("Construction line"));
  expect(shapeOf("l4")).toMatchObject({ construction: true });
});

test("Delete leaves a gap, and Shift+Delete closes it", async () => {
  await openInPage(box);
  await click([40, 30]);
  await user.keyboard("{Delete}");
  expect(sketchNow().shapes.map(({ id }) => id)).toEqual(["l1", "l4"]);
  undo();

  await click([40, 30]);
  await user.keyboard("{Shift>}{Delete}{/Shift}");
  expect(sketchNow().shapes).toHaveLength(3);
  expect(sketchNow().points).toHaveLength(3);
});

test("pointing at Delete in the menu shows what else would go", async () => {
  await openInPage({
    ...box,
    dimensions: [{ id: "d1", kind: "distance", items: ["l2"], value: 20 }],
  });
  await rightClick([40, 20]);
  await user.hover(await screen.findByRole("menuitem", { name: /^Delete/ }));
  expect(useEditing.getState().doomed).toEqual(["l2", "d1"]);
  await user.keyboard("{Escape}");
  expect(useEditing.getState().doomed).toEqual([]);
  expect(sketchNow().shapes).toHaveLength(4);
});

test("selecting doesn't keep the page busy", async () => {
  await openInPage(box);
  await click([40, 30]);
  await move([40, 30]);
  let count = 0;
  const stop = useEditing.subscribe(() => {
    count++;
  });
  await move([40, 30]);
  await move([40, 30]);
  stop();
  expect(count).toBe(0);
});
