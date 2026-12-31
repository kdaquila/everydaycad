import { act, cleanup, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vite-plus/test";

import type { Sketch } from "@/format";
import type { SketchShape } from "@/server/messages";
import { useBuilt } from "@/sketch/built";
import { stopEngine, useEngine } from "@/sketch/engineForTest";
import { useSketch } from "@/sketch/state";
import { useSolving } from "@/sketch/solving";
import { type Notice, useServer } from "@/server/store";
import { canUndo, currentDocument, openFile, undo } from "@/state/file";
import { useWindow } from "@/state/window";
import { useBox } from "@/view/box";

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
import { fileWith, line, sketchForTest } from "./editing/sketchForTest";

beforeAll(useEngine);
afterAll(stopEngine);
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
/** A line from the origin that can't go anywhere. */
const held = sketchForTest({ p1: [0, 0], p2: [30, 0] }, [line("l1", "p1", "p2")], {
  constraints: [
    { id: "c1", kind: "coincident", items: ["p1", "origin"] },
    { id: "c2", kind: "horizontal", items: ["l1"] },
  ],
  dimensions: [{ id: "d1", kind: "distance", items: ["l1"], value: 30 }],
});
const placeOf = (id: string) => sketchNow().points.find((point) => point.id === id)?.at;
const shapeOf = (id: string) => sketchNow().shapes.find((shape) => shape.id === id);
const selected = () => useEditing.getState().selected;

test("dragging a point is one step to undo, saved only when it is let go", async () => {
  await openInPage(box);
  let saves = 0;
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
    outside: {},
  };
  for (const way of ["{Delete}", "{Shift>}{Delete}{/Shift}"]) {
    await openInPage(equal);
    act(() =>
      useBuilt.setState({
        looked: undefined,
        file: openFile(),
        sketches: new Map([[equal.id, built]]),
      }),
    );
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

  await click([80, 80]);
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

test("what can't move says what holds it, lights that up, and leaves nothing to undo", async () => {
  await openInPage(held);
  await hold([30, 0], [40, 10], () => {
    expect(useSolving.getState().holding.toSorted()).toEqual(["c1", "c2", "d1"]);
    expect(screen.getByText(/^This can't move\. It is held by .*Coincident/)).toBeDefined();
  });
  expect(placeOf("p2")).toEqual([30, 0]);
  expect(canUndo()).toBe(false);
});

test("a rectangle keeps its corners square while a side is dragged", async () => {
  await openInPage({
    ...box,
    constraints: [
      { id: "c1", kind: "horizontal", items: ["l1"] },
      { id: "c2", kind: "horizontal", items: ["l3"] },
      { id: "c3", kind: "vertical", items: ["l2"] },
      { id: "c4", kind: "vertical", items: ["l4"] },
    ],
  });
  await drag([40, 20], [45, 20], [50, 20]);
  expect(["p1", "p2", "p3", "p4"].map(placeOf)).toEqual([
    [10, 10],
    [50, 10],
    [50, 30],
    [10, 30],
  ]);
  undo();
  expect(canUndo()).toBe(false);
});

test("when someone else changes the sketch during a drag, theirs stays and you hear of it", async () => {
  await openInPage(box);
  const theirs = {
    ...box,
    points: box.points.map((it) =>
      it.id === "p1" ? { ...it, at: [0, 0] as [number, number] } : it,
    ),
  };
  const news: Notice = {
    kind: "news",
    by: [{ kind: "script", name: "widen.py" }],
    changes: ["Moved p1."],
    note: "",
    before: fileWith(box),
    after: fileWith(theirs),
    earlier: 0,
  };
  await hold([40, 30], [50, 40], async () => {
    await act(async () => {
      useServer.setState({
        file: fileWith(theirs),
        notice: news,
      });
    });
    expect(useEditing.getState().moving).toBeUndefined();
    expect(useWindow.getState().notice).toMatch(
      /widen\.py.* changed this sketch during your drag/i,
    );
  });
  expect(sketchNow().points).toEqual(theirs.points);
});

test("a change to something else doesn't end a drag", async () => {
  await openInPage(box);
  await hold([40, 30], [50, 40], () => {
    act(() => {
      const file = fileWith(structuredClone(box));
      const extra = { ...file.documents[0]!, id: "other", name: "Other" };
      useServer.setState({ file: { ...file, documents: [...file.documents, extra] } });
    });
  });
  expect(currentDocument()?.id).not.toBe("other");
  expect(placeOf("p3")).toEqual([50, 40]);
});

test("circles and arcs can be moved and resized", async () => {
  await openInPage(
    sketchForTest({ p1: [30, 20], p2: [-20, 0], p3: [-10, 0], p4: [-30, 0] }, [
      { id: "o1", kind: "circle", center: "p1", radius: 10 },
      { id: "a1", kind: "arc", center: "p2", start: "p3", end: "p4" },
    ]),
  );
  await drag([30, 30], [30, 40]);
  expect(shapeOf("o1")).toMatchObject({ radius: 20 });
  await drag([30, 20], [40, 20]);
  expect(placeOf("p1")).toEqual([40, 20]);

  await drag([-10, 0], [0, 0]);
  expect([placeOf("p3"), placeOf("p2"), placeOf("p4")]).toEqual([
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
  await user.click(await screen.findByText("Construction"));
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

test("a box takes what is inside, and from right to left also what it touches", async () => {
  await openInPage(box);
  await hold([-5, 5], [30, 40], () => {
    expect(useBox.getState().items).toEqual(new Set(["p1", "p4", "l4"]));
    expect(selected()).toEqual([]);
  });
  expect(selected()).toEqual(["p1", "p4", "l4"]);
  expect(useBox.getState().box).toBeUndefined();

  await drag([30, 40], [-5, 5]);
  expect(selected()).toEqual(["p1", "p4", "l1", "l3", "l4"]);

  await user.keyboard("{Delete}");
  expect(sketchNow().shapes.map(({ id }) => id)).toEqual(["l2"]);
});

test("Esc gives up a box, and only that", async () => {
  await openInPage(box);
  await click([10, 20]);
  await hold([-5, 5], [50, 40], () => user.keyboard("{Escape}"));
  expect(selected()).toEqual(["l4"]);
  expect(useSketch.getState().open).toBeDefined();
});

test("a drawing tool keeps the left button, and nothing gets a box", async () => {
  await openInPage(box);
  await user.keyboard("p");
  await hold([-20, 0], [50, 40], () => expect(useBox.getState().box).toBeUndefined());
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
