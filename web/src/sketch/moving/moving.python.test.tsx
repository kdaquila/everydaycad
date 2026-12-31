import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vite-plus/test";

import type { Position, Sketch } from "@/format";
import { useServer } from "@/server/store";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { ORIGIN_PLANES, toPixel } from "@/sketch/plane";
import { closeSketch } from "@/sketch/mode";
import { useSolving } from "@/sketch/solving";
import { selectItems, useEditing } from "@/sketch/tools/editing/editing";
import {
  click,
  drag,
  hold,
  move,
  openInPage,
  sketchNow,
  user,
} from "@/sketch/tools/editing/mouseForTest";
import { line, sketchForTest } from "@/sketch/tools/editing/sketchForTest";
import { canUndo, redo, undo } from "@/state/file";
import { useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { useView } from "@/view/view";

import { letGoOfTurn, turnTo, useMoving } from "./state";

beforeAll(useEngine);
afterAll(stopEngine);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const sides = [
  line("l1", "p1", "p2"),
  line("l2", "p2", "p3"),
  line("l3", "p3", "p4"),
  line("l4", "p4", "p1"),
];
const corners: Record<string, Position> = {
  p1: [10, 10],
  p2: [40, 10],
  p3: [40, 30],
  p4: [10, 30],
};
const free = sketchForTest(corners, sides);
/** As the rectangle tool draws it, with its width. */
const level = sketchForTest(corners, sides, {
  constraints: [
    { id: "c1", kind: "horizontal", items: ["l1"] },
    { id: "c2", kind: "vertical", items: ["l2"] },
    { id: "c3", kind: "horizontal", items: ["l3"] },
    { id: "c4", kind: "vertical", items: ["l4"] },
  ],
  dimensions: [{ id: "d1", kind: "distance", items: ["l1"], value: 30 }],
});
const pinned: Sketch = {
  ...level,
  constraints: [...level.constraints, { id: "c5", kind: "coincident", items: ["p1", "origin"] }],
  points: Object.entries(corners).map(([id, [x, y]]) => ({ id, at: [x - 10, y - 10] })),
  dimensions: [...level.dimensions, { id: "d2", kind: "distance", items: ["l2"], value: 20 }],
};
const CENTER: Position = [22, 17];

const placesNow = () => sketchNow().points.map(({ at }) => at);
const selected = () => useEditing.getState().selected;
const notice = () => useWindow.getState().notice;
const shifted = (by: Position) => Object.values(corners).map(([x, y]) => [x + by[0], y + by[1]]);
const box = (name: RegExp) => screen.getByRole("textbox", { name });

/** Without a click, as nothing has a place in this page and a splitter would take it. */
async function typeIn(field: HTMLElement, text: string) {
  act(() => field.focus());
  await user.keyboard(text);
}

/** Drags the round handle by an angle around the middle of the box. */
async function turnBy(degrees: number, end: "up" | "cancel" | "none" = "up") {
  const view = screen.getByRole("region", { name: "3D view" });
  const handle = screen.getByRole("button", { name: "Turn" });
  handle.setPointerCapture = () => {};
  const at = (angle: number) => {
    const turn = ((angle + 90) * Math.PI) / 180;
    const spot: Position = [25 + 30 * Math.cos(turn), 20 + 30 * Math.sin(turn)];
    const { x, y } = toPixel(ORIGIN_PLANES.XY!, spot, lensOf(view));
    return { clientX: x, clientY: y, button: 0, pointerId: 1 };
  };
  fireEvent.pointerDown(handle, at(0));
  for (const part of [0.25, 0.5, 0.75, 1]) {
    fireEvent.pointerMove(handle, at(degrees * part));
    await act(settled);
  }
  if (end === "up") fireEvent.pointerUp(handle, at(degrees));
  await act(settled);
}
const turned = ([x, y]: Position, degrees: number): Position => {
  const angle = (degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return [25 + cos * (x - 25) - sin * (y - 20), 20 + sin * (x - 25) + cos * (y - 20)];
};
/** How far the corners are from where a turn by this much puts them. */
const offFrom = (degrees: number) =>
  Math.max(
    ...placesNow().map(([x, y], index) => {
      const [right, up] = turned(Object.values(corners)[index]!, degrees);
      return Math.hypot(x - right, y - up);
    }),
  );

test("the middle drags all of a shape, in one step to undo", async () => {
  await openInPage(level);
  await drag(CENTER, [27, 17], [32, 12]);
  expect(placesNow()).toEqual(shifted([10, -5]));
  expect(selected()).toEqual(["l1", "l2", "l3", "l4"]);
  act(() => void undo());
  expect(placesNow()).toEqual(shifted([0, 0]));
  expect(canUndo()).toBe(false);
});

test("a click on the middle selects the shape, and lines win over it", async () => {
  await openInPage(level);
  await click(CENTER);
  expect(selected()).toEqual(["l1", "l2", "l3", "l4"]);
  await click([20, 10]);
  expect(selected()).toEqual(["l1"]);
  await click(CENTER, { shiftKey: true });
  expect(selected()).toHaveLength(4);
  await click([80, 80]);
  expect(selected()).toEqual([]);
  expect(canUndo()).toBe(false);
});

test("a hole is dragged by itself, and the shape around it leaves it behind", async () => {
  const withHole: Sketch = {
    ...level,
    points: [...level.points, { id: "p5", at: [20, 20] }],
    shapes: [...level.shapes, { id: "o1", kind: "circle", center: "p5", radius: 4 }],
  };
  await openInPage(withHole);
  await move([21.5, 18.5]);
  expect(useMoving.getState().aimed).toEqual(["o1"]);
  await drag([35, 25], [40, 25]);
  expect(placesNow()).toEqual([...shifted([5, 0]), [20, 20]]);
});

test("a middle keeps to the grid, whatever the mouse comes across", async () => {
  await openInPage({
    ...level,
    points: [...level.points, { id: "p5", at: [71.3, 21.7] }],
    shapes: [...level.shapes, { id: "o1", kind: "circle", center: "p5", radius: 4.1 }],
  });
  await drag([22, 17], [50, 17], [71, 21.5]);
  const [x, y] = placesNow()[0]!;
  expect([x % 5, y % 5]).toEqual([0, 0]);
  expect(x).toBeGreaterThan(50);
});

test("what holds a middle that can't move lights up", async () => {
  await openInPage(pinned);
  await hold([12, 7], [20, 7], () => {
    expect(notice()).toMatch(/^This can't move\. It is held by/);
    expect(useSolving.getState().holding).toContain("c5");
  });
  expect(canUndo()).toBe(false);
});

test("typing moves it by exactly that much", async () => {
  await openInPage(level);
  await click(CENTER);
  await typeIn(box(/Move along X/), "2.5 * 2");
  await typeIn(box(/Move along Y/), "-1.25{Enter}");
  await act(settled);
  expect(placesNow()).toEqual(shifted([5, -1.25]));
  expect(box(/Move along X/)).toHaveProperty("value", "");
  await user.keyboard("{Control>}z{/Control}");
  expect(placesNow()).toEqual(shifted([0, 0]));
  act(() => redo());
  await typeIn(box(/Move along X/), "nonsense{Enter}");
  await act(settled);
  expect(notice()).toMatch(/nonsense/);
  expect(placesNow()).toEqual(shifted([5, -1.25]));
});

test("typing says what holds it", async () => {
  await openInPage(pinned);
  await click([12, 7]);
  await typeIn(box(/Move along X/), "5{Enter}");
  await act(settled);
  expect(notice()).toBe("This can't move that far. It is held by Coincident.");
  expect(useSolving.getState().holding).toEqual(["c5"]);
  expect(canUndo()).toBe(false);
});

test("the round handle turns it, and stops every 15 degrees", async () => {
  await openInPage(free);
  await click(CENTER);
  await turnBy(43);
  expect(offFrom(45)).toBeLessThan(1e-4);
  act(() => void undo());
  expect(offFrom(0)).toBeLessThan(1e-4);
  expect(canUndo()).toBe(false);
});

test("it turns by exactly what is typed", async () => {
  await openInPage(free);
  await click(CENTER);
  await typeIn(box(/Turn/), "-12.5{Enter}");
  await act(settled);
  expect(offFrom(-12.5)).toBeLessThan(1e-4);
});

test("Esc puts back what is being turned", async () => {
  await openInPage(free);
  await click(CENTER);
  await turnBy(60, "none");
  expect(useEditing.getState().moving).toBeDefined();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(useEditing.getState().moving).toBeUndefined();
  expect(selected()).toHaveLength(4);
  expect(offFrom(0)).toBeLessThan(1e-4);
  expect(canUndo()).toBe(false);
});

test("after Esc, only a new press turns it again", async () => {
  await openInPage(free);
  await click(CENTER);
  await turnBy(60, "none");
  fireEvent.keyDown(document.body, { key: "Escape" });
  const handle = screen.getByRole("button", { name: "Turn" });
  fireEvent.pointerMove(handle, { clientX: 500, clientY: 400, pointerId: 1 });
  await act(settled);
  fireEvent.pointerUp(handle, { clientX: 500, clientY: 400, button: 0, pointerId: 1 });
  await act(settled);
  expect(offFrom(0)).toBe(0);
  expect(canUndo()).toBe(false);
  await turnBy(60);
  expect(offFrom(60)).toBeLessThan(1e-4);
});

test("a turn is kept when the sketch is finished right after letting go", async () => {
  await openInPage(free);
  await click(CENTER);
  await turnBy(60, "none");
  act(() => {
    // The last answer isn't there yet.
    turnTo(61);
    void letGoOfTurn();
    closeSketch();
  });
  await act(settled);
  expect(offFrom(61)).toBeLessThan(1e-4);
  act(() => void undo());
  expect(canUndo()).toBe(false);
});

/** Changes the variable that a width goes by, as from somewhere else in the app. */
async function setWide(value: number) {
  const file = useServer.getState().file!;
  act(() => useServer.setState({ file: { ...file, variables: [{ name: "wide", value }] } }));
  await act(settled);
}

test("the handle goes by a variable that was changed after the shape was selected", async () => {
  const sized: Sketch = {
    ...free,
    constraints: [
      { id: "c1", kind: "perpendicular", items: ["l1", "l2"] },
      { id: "c2", kind: "parallel", items: ["l1", "l3"] },
      { id: "c3", kind: "parallel", items: ["l2", "l4"] },
    ],
    dimensions: [{ id: "d1", kind: "distance", items: ["l1"], value: "wide" }],
  };
  await openInPage(sized);
  await setWide(30);
  await click(CENTER);
  await setWide(50);
  const shown = useMoving.getState().held!.answer;
  expect(shown.can_turn).toBe(true);
  await turnBy(30, "none");
  const { points } = useEditing.getState().moving!;
  const [a, b] = [points[0]!.at, points[1]!.at];
  expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeCloseTo(50, 4);
});

test("a change by someone else ends the turn", async () => {
  await openInPage(free);
  await click(CENTER);
  await turnBy(60, "none");
  act(() => {
    const file = structuredClone(useServer.getState().file!);
    const sketch = file.documents[0]!.steps[0]!;
    if (sketch.kind === "sketch") sketch.points[0]!.at = [0, 0];
    useServer.setState({ file });
  });
  await act(settled);
  expect(useEditing.getState().moving).toBeUndefined();
  expect(notice()).toMatch(/what you turned went back/);
  expect(placesNow()[0]).toEqual([0, 0]);
});

test("a blocked handle says why, and can let it turn", async () => {
  await openInPage(level);
  await click(CENTER);
  await user.click(screen.getByRole("button", { name: "Turn" }));
  expect(screen.getByText(/2 × Horizontal and 2 × Vertical/)).toBeDefined();
  expect(useSolving.getState().holding).toEqual(["c1", "c2", "c3", "c4"]);
  await user.click(screen.getByRole("button", { name: "Let it turn" }));
  await act(settled);
  expect(sketchNow().constraints.map(({ kind }) => kind)).toEqual([
    "perpendicular",
    "parallel",
    "perpendicular",
  ]);
  await turnBy(30);
  expect(offFrom(30)).toBeLessThan(1e-4);
  act(() => void undo());
  act(() => void undo());
  expect(sketchNow().constraints).toEqual(level.constraints);
});

test("Alt-drag leaves a copy, with what holds it together", async () => {
  await openInPage(pinned);
  const alt = { altKey: true };
  await click([12, 7]);
  await dragWith(alt, [12, 7], [52, 7]);
  const now = sketchNow();
  expect(now.points).toHaveLength(8);
  expect(now.points.slice(4).map(({ at }) => at)).toEqual([
    [40, 0],
    [70, 0],
    [70, 20],
    [40, 20],
  ]);
  expect(now.shapes.slice(4).map(({ id }) => id)).toEqual(["l5", "l6", "l7", "l8"]);
  // All but the tie to the origin.
  expect(now.constraints.slice(5)).toHaveLength(4);
  expect(now.dimensions.slice(2).map(({ items }) => items)).toEqual([["l5"], ["l6"]]);
  expect(selected()).toEqual(["l5", "l6", "l7", "l8"]);
  act(() => void undo());
  expect(sketchNow().points).toHaveLength(4);
  expect(canUndo()).toBe(false);
});

test("a line in a box can be copied by itself, but not a corner", async () => {
  await openInPage(level);
  // What isn't selected stays, and the view turns.
  const { yaw } = useView.getState().pose;
  await dragWith({ altKey: true }, [25, 10], [40, 10]);
  expect(sketchNow().shapes).toHaveLength(4);
  expect(useView.getState().pose.yaw).not.toBe(yaw);

  await click([25, 10]);
  await dragWith({ altKey: true }, [25, 10], [25, 0]);
  expect(sketchNow().shapes).toHaveLength(5);
  expect(sketchNow().constraints.at(-1)).toEqual({ id: "c5", kind: "horizontal", items: ["l5"] });
  await click([40, 30]);
  await dragWith({ altKey: true }, [40, 30], [60, 30]);
  expect(sketchNow().shapes).toHaveLength(5);
  expect(notice()).toMatch(/Only whole lines/);
});

async function dragWith(keys: { altKey: boolean }, from: Position, to: Position) {
  const view = screen.getByRole("region", { name: "3D view" });
  const over = (at: Position) => {
    const { x, y } = toPixel(ORIGIN_PLANES.XY!, at, lensOf(view));
    return { clientX: x, clientY: y, x, y, ...keys };
  };
  await move(from);
  fireEvent.pointerDown(view, { ...over(from), button: 0, buttons: 1 });
  fireEvent.pointerMove(view, { ...over(to), buttons: 1 });
  await act(() => new Promise((done) => requestAnimationFrame(() => done(null))));
  await act(settled);
  fireEvent.pointerUp(view, { ...over(to), button: 0 });
  await act(settled);
}

test("the handle works again after the connection was lost", async () => {
  await openInPage(free);
  await click(CENTER);
  const before = useMoving.getState().held;
  act(() => useServer.setState({ connection: "lost" }));
  expect(useMoving.getState().held).toBeUndefined();
  act(() => useServer.setState({ connection: "connected" }));
  await act(settled);
  expect(useMoving.getState().held).toEqual(before);
});

test("a shape at an angle to an axis keeps its corners when it is let turn", async () => {
  await openInPage({
    ...sketchForTest({ p1: [5, 5], p2: [45, 5], p3: [55, 30], p4: [15, 30] }, [
      line("l1", "p2", "p1"),
      line("l2", "p2", "p3"),
      line("l3", "p3", "p4"),
      line("l4", "p4", "p1"),
    ]),
    constraints: [
      { id: "c1", kind: "parallel", items: ["l1", "x-axis"] },
      { id: "c2", kind: "parallel", items: ["l1", "l3"] },
      { id: "c3", kind: "parallel", items: ["l2", "l4"] },
    ],
    dimensions: [
      { id: "d1", kind: "angle", items: ["x-axis", "l2"], value: 68.199, label: [12, 6] },
    ],
  });
  await act(async () => {
    selectItems(["l1", "l2", "l3", "l4"]);
    await settled();
  });
  await user.click(screen.getByRole("button", { name: "Turn" }));
  // The parallel to the axis isn't lost: the shape's own lines say it now.
  expect(screen.queryByText(/takes away/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Let it turn" }));
  await act(settled);
  const { constraints, dimensions } = sketchNow();
  expect(constraints.map(({ id }) => id)).toEqual(["c2", "c3"]);
  expect(dimensions).toMatchObject([
    { id: "d1", kind: "angle", items: ["l1", "l2"], value: 68.199, reverse: true },
  ]);
  expect(useSolving.getState().problem).toBeFalsy();
});

test("Apply moves by what was typed, once, and is grey until then", async () => {
  await openInPage(level);
  await click(CENTER);
  const apply = screen.getByRole("button", { name: "Apply" });
  expect(apply.ariaDisabled).toBe("true");
  const field = box(/Move along X/);
  await typeIn(field, "5");
  expect(apply.ariaDisabled).toBe("false");
  expect(placesNow()).toEqual(shifted([0, 0]));
  // Pressing it leaves the field as it is.
  expect(fireEvent.mouseDown(apply)).toBe(false);
  fireEvent.click(apply);
  fireEvent.click(apply);
  await act(settled);
  expect(placesNow()).toEqual(shifted([5, 0]));
  expect(field).toHaveProperty("value", "");
  expect(document.activeElement).not.toBe(field);
  await user.keyboard("{Control>}z{/Control}");
  expect(placesNow()).toEqual(shifted([0, 0]));
  expect(canUndo()).toBe(false);
});
