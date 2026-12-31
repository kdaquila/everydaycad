import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import type { Position, Sketch } from "@/format";
import { useServer } from "@/server/store";
import { changeIds, changeSketch as withSketch } from "@/state/edits";
import { changeSketch, currentDocument, openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { HOME } from "@/view/orbit";
import { useView } from "@/view/view";

import { linesOf } from "../lines";
import { ORIGIN_PLANES, toPixel } from "../plane";
import { useSketch } from "../state";
import { startTool } from "../mode";
import { drawingTools } from "../tools";
import { previewOf } from "./shapes/byClicks";
import { addRectangle } from "./shapes/shapes";

const user = userEvent.setup({ delay: null });
const [WIDTH, HEIGHT] = [800, 600];
const view = () => screen.getByRole("region", { name: "3D view" });

beforeEach(async () => {
  Element.prototype.setPointerCapture = () => {};
  useSketch.setState(useSketch.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  useView.setState({ pose: HOME, orthographic: false, facing: false, aspect: WIDTH / HEIGHT });
  openForTest();
  render(<App />);
  vi.spyOn(view(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, WIDTH, HEIGHT));
  await user.keyboard("s{Enter}");
});
afterEach(() => {
  for (const tool of drawingTools.values()) tool.leave?.();
  cleanup();
  vi.restoreAllMocks();
});

const over = (at: Position) => {
  const { x, y } = toPixel(ORIGIN_PLANES.XY!, at, lensOf(view()));
  return { clientX: x, clientY: y, x, y };
};
const nextFrame = () => act(() => new Promise((done) => requestAnimationFrame(() => done(null))));
const down = (at: Position) =>
  fireEvent.pointerDown(view(), { ...over(at), button: 0, buttons: 1 });
const up = (at: Position) => fireEvent.pointerUp(view(), { ...over(at), button: 0 });
async function move(at: Position, buttons = 0) {
  fireEvent.pointerMove(view(), { ...over(at), buttons });
  await nextFrame();
}
async function click(...places: Position[]) {
  for (const at of places) {
    await move(at);
    down(at);
    up(at);
    fireEvent.click(view(), over(at));
    await nextFrame();
  }
}
const pick = (tool: string) => act(() => startTool(tool));

function sketch(): Sketch {
  const step = currentDocument()?.steps[0];
  if (step?.kind !== "sketch") throw new Error("There is no sketch.");
  return step;
}
const places = () => sketch().points.map(({ at }) => at);
const kinds = () => sketch().shapes.map(({ kind }) => kind);
const guides = () => sketch().shapes.map(({ construction }) => construction === true);
const ties = () => sketch().constraints.map(({ kind, items }) => [kind, ...items].join(" "));
const isShown = (text: string) => screen.queryByText(text) !== null;

test("R draws a rectangle from any two opposite corners, and one undo takes it away", async () => {
  await user.keyboard("r");
  expect(isShown("Click the first corner.")).toBe(true);
  await click([20, 10]);
  expect(isShown("Click the opposite corner.")).toBe(true);
  expect(sketch().points).toHaveLength(0);
  await click([-10, -5]);

  expect(places()).toEqual([
    [-10, -5],
    [20, -5],
    [20, 10],
    [-10, 10],
  ]);
  expect(kinds()).toEqual(["line", "line", "line", "line"]);
  expect(ties()).toEqual(["horizontal l1", "vertical l2", "horizontal l3", "vertical l4"]);
  expect(sketch().dimensions).toEqual([]);

  await act(undo);
  expect(sketch().points).toHaveLength(0);
  expect(useSketch.getState().tool).toBe("rectangle");
});

test("dragging from corner to corner draws the same", async () => {
  await user.keyboard("r");
  down([0, 0]);
  await move([20, 10], 1);
  up([20, 10]);

  expect(places()).toHaveLength(4);
  expect(sketch().points[2]?.at).toEqual([20, 10]);
});

test("a corner that lands on a point of the sketch uses it, and undoing that point is fine", async () => {
  pick("point");
  await click([20, 10], [20, 10]);
  expect(places()).toEqual([[20, 10]]);
  expect(isShown("There's already a point here.")).toBe(true);

  await user.keyboard("r");
  await click([20.1, 10.1], [40, 30]);
  expect(sketch().points).toHaveLength(4);
  expect(sketch().shapes[0]).toMatchObject({ start: "p1", end: "p2" });

  await act(undo);
  await click([20.1, 10.1]);
  await act(undo);
  expect(sketch().points).toHaveLength(0);
  await click([40, 30]);
  expect(places()).toContainEqual([20, 10]);
  expect(sketch().points).toHaveLength(4);
});

test("the preview is right when a click is on a point of the sketch, whatever its id", () => {
  const hints: [string, string] = ["", ""];
  const { points, lines } = previewOf({ id: "rectangle", hints, add: addRectangle }, [
    { at: [10, 10], id: "p3" },
    { at: [15, -10] },
  ]);
  expect(points).toEqual([
    [10, -10],
    [15, -10],
    [15, 10],
    [10, 10],
  ]);
  expect(lines).toEqual([
    [
      [10, -10],
      [15, -10],
      [15, 10],
      [10, 10],
      [10, -10],
    ],
  ]);
});

test("a double click without snapping is one point", async () => {
  act(() => useSketch.setState({ isSnapping: false }));
  pick("point");
  await click([21.5, 10], [21.5, 10]);
  expect(sketch().points).toHaveLength(1);
});

test("a point that moves while a shape is drawn from it takes the shape along", async () => {
  pick("point");
  await click([20, 10]);
  pick("circle");
  await click([20, 10]);
  const [point] = sketch().points;
  act(() =>
    changeSketch(useSketch.getState().open!.id, (now) => ({
      ...now,
      points: [{ ...point!, at: [50, 10] }],
    })),
  );
  await click([30, 10]);
  expect(sketch().shapes).toEqual([{ id: "o1", kind: "circle", center: "p1", radius: 20 }]);
});

test("a rectangle with no height isn't drawn, and says why", async () => {
  await user.keyboard("r");
  await click([0, 0], [20, 0]);
  expect(sketch().shapes).toHaveLength(0);
  expect(screen.queryByText(/neither level with the first one/)).not.toBeNull();
  await click([20, 10]);
  expect(sketch().shapes).toHaveLength(4);
});

test("Esc and a double click give up what is half drawn, and Esc then puts the tool away", async () => {
  await user.keyboard("c");
  await click([0, 0]);
  await user.keyboard("{Escape}");
  expect(isShown("Click the center.")).toBe(true);
  expect(useSketch.getState().tool).toBe("circle");

  await click([5, 5], [5, 5]);
  expect(isShown("Click to set the radius.")).toBe(true);
  fireEvent.doubleClick(view(), over([5, 5]));
  expect(isShown("Click the center.")).toBe(true);

  // Esc with the button still down.
  down([0, 0]);
  await user.keyboard("{Escape}");
  await move([20, 0], 1);
  up([20, 0]);
  expect(sketch().shapes).toHaveLength(0);

  await user.keyboard("{Escape}");
  expect(useSketch.getState().tool).toBeUndefined();
});

test("C draws a circle from its center", async () => {
  await user.keyboard("c");
  await click([10, 10], [20, 10]);
  expect(sketch().shapes).toEqual([{ id: "o1", kind: "circle", center: "p1", radius: 10 }]);
  expect(sketch().constraints).toEqual([]);
});

test.each([
  { through: [10, 10], ends: ["p2", "p1"] },
  { through: [10, -10], ends: ["p1", "p2"] },
] as { through: Position; ends: [string, string] }[])(
  "an arc goes through $through",
  async ({ through, ends }) => {
    pick("arc");
    await click([0, 0], [20, 0], through);
    const [start, end] = ends;
    expect(sketch().shapes).toEqual([{ id: "a1", kind: "arc", center: "p3", start, end }]);
    expect(places()[2]).toEqual([10, 0]);
    const [line] = linesOf(sketch());
    expect(line?.points.some(([x, y]) => Math.hypot(x - 10, y - through[1]) < 1e-6)).toBe(true);
  },
);

test("an arc that doesn't bend isn't drawn", async () => {
  pick("arc");
  await click([0, 0], [20, 0], [10, 0]);
  expect(sketch().shapes).toHaveLength(0);
  expect(screen.queryByText(/so that the arc bends/)).not.toBeNull();
});

test("a polygon has the number of sides in the panel, and stays regular", async () => {
  pick("polygon");
  const field = screen.getByLabelText("Sides");
  await user.clear(field);
  await user.type(field, "2");
  expect(isShown("Type a whole number from 3 to 100.")).toBe(true);
  await user.clear(field);
  await user.type(field, "5{Enter}");
  expect(useSketch.getState().open).toBeDefined();

  await click([0, 0], [10, 0]);

  expect(sketch().points).toHaveLength(6);
  expect(sketch().shapes.map(({ kind }) => kind)).toEqual(Array(5).fill("line"));
  expect(sketch().constraints).toEqual([
    { id: "c1", kind: "polygon", items: ["l1", "l2", "l3", "l4", "l5"], center: "p1" },
  ]);
});

test("a slot goes from center to center, as wide as the third click says", async () => {
  pick("slot");
  await click([0, 0], [30, 0], [15, 5]);
  expect(places()).toEqual([
    [0, 0],
    [30, 0],
    [0, -5],
    [30, -5],
    [30, 5],
    [0, 5],
  ]);
  expect(kinds()).toEqual(["line", "line", "arc", "arc"]);
  // Both ends bulge outwards.
  const xs = linesOf(sketch()).flatMap(({ points }) => points.map(([x]) => x));
  expect(Math.min(...xs)).toBeCloseTo(-5);
  expect(Math.max(...xs)).toBeCloseTo(35);
  expect(ties()).toEqual([
    "tangent l1 a1",
    "tangent l1 a2",
    "tangent l2 a1",
    "tangent l2 a2",
    "equal a1 a2",
  ]);
});

test("a half drawn shape stays on your own point when an agent's point gets its id", async () => {
  pick("point");
  await click([20, 10]);
  await user.keyboard("r");
  await click([20, 10]);
  const { id: document } = currentDocument()!;
  const newIds = [
    { where: ["documents", document, "steps", sketch().id, "points", "p1"], id: "p9" },
  ];
  act(() => {
    useServer.setState({ file: changeIds(openFile()!, newIds), newIds });
    const points = [...sketch().points, { id: "p1", at: [-40, -30] satisfies Position }];
    const file = withSketch(openFile()!, sketch().id, (now) => ({ ...now, points }));
    useServer.setState({ file });
  });
  await click([40, 30]);

  expect(sketch().points).toHaveLength(5);
  expect(sketch().shapes[0]).toMatchObject({ start: "p9" });
  expect(linesOf(sketch()).flatMap(({ points }) => points)).not.toContainEqual([-40, -30]);
});

const rho = () => sketch().shapes.map((shape) => shape.kind === "conic" && shape.rho);

const OFF_LINE = "Click further away from the line between the ends, so that the curve bends.";

test("a conic curve goes from end to end towards its corner, through the last click", async () => {
  pick("conic");
  await click([0, 0], [20, 0]);
  // In line with both ends there is no curve, and the click can be done over.
  await click([30, 0]);
  expect(isShown(OFF_LINE)).toBe(true);
  await click([10, 20], [10, 14]);
  expect(kinds()).toEqual(["conic"]);
  expect(places()).toEqual([
    [0, 0],
    [20, 0],
    [10, 20],
  ]);
  expect(sketch().shapes[0]).toMatchObject({ start: "p1", end: "p2", corner: "p3", rho: 0.7 });
  act(() => void undo());
  expect(kinds()).toEqual([]);
});

test("a conic snaps to a parabola and to part of a circle", async () => {
  pick("conic");
  await click([0, 0], [20, 0], [10, 10], [10, 4.2]);
  const [shape] = sketch().shapes;
  if (shape?.kind !== "conic") throw new Error("There is no conic.");
  expect(shape.rho).toBeCloseTo(Math.SQRT2 - 1, 8);
  const [line] = linesOf(sketch());
  for (const [x, y] of line!.points) expect(Math.hypot(x - 10, y + 10)).toBeCloseTo(200 ** 0.5, 5);
});

test("a selected conic can be dragged by its top, and its rho typed", async () => {
  pick("conic");
  await click([0, 0], [20, 0], [10, 20], [10, 10]);
  expect(rho()).toEqual([0.5]);
  pick("select");
  await click([4.32, 5.76]);
  await move([10, 10]);
  down([10, 10]);
  await move([10, 13], 1);
  await move([10, 16], 1);
  up([10, 16]);
  expect(rho()).toEqual([0.8]);
  expect(places()).toEqual([
    [0, 0],
    [20, 0],
    [10, 20],
  ]);

  const field = screen.getByLabelText(/How far the curve goes/);
  act(() => field.focus());
  await user.keyboard("2{Enter}");
  expect(isShown("Rho has to be a number from 0.01 to 0.99. 0.5 is a parabola.")).toBe(true);
  await user.keyboard("{Backspace}0.3{Enter}");
  expect(rho()).toEqual([0.3]);
  // It leaves the field, so that Ctrl+Z takes back the change.
  expect(document.activeElement).not.toBe(field);
  act(() => void undo());
  expect(rho()).toEqual([0.8]);
});

const lines = (...ends: [Position, Position][]) =>
  act(() =>
    changeSketch(useSketch.getState().open!.id, (now) => ({
      ...now,
      points: ends.flatMap(([a, b], index) => [
        { id: `p${2 * index + 1}`, at: a },
        { id: `p${2 * index + 2}`, at: b },
      ]),
      shapes: ends.map((_, index) => ({
        id: `l${index + 1}`,
        kind: "line",
        start: `p${2 * index + 1}`,
        end: `p${2 * index + 2}`,
      })),
    })),
  );

test("a circle that touches lines takes them by clicks on them, and nothing else", async () => {
  lines([[-30, 0], [30, 0]], [[-30, -5], [-30, 30]]); // prettier-ignore
  pick("touchTwoCircle");
  await click([10, 20]);
  expect(isShown("Click a line, arc or circle of this sketch.")).toBe(true);
  await click([10, 0], [-10, 0]);
  expect(isShown("That one is picked already.")).toBe(true);
  await click([-30, 20], [-20, 10]);
  expect(ties()).toEqual(["tangent l1 o1", "tangent l2 o1"]);
  expect(sketch().shapes[2]).toMatchObject({ radius: 10 });
  expect(places()[4]).toEqual([-20, 10]);
});

test("a line that is gone after it was picked is said, and the tool starts again", async () => {
  lines([[-30, 0], [30, 0]]); // prettier-ignore
  pick("touchTwoCircle");
  await click([10, 0]);
  await act(undo);
  await click([20, 10]);
  expect(isShown("What you picked is gone. Start again.")).toBe(true);
  lines([[-30, 0], [30, 0]], [[-30, -5], [-30, 30]]); // prettier-ignore
  await click([10, 0], [-30, 20], [-20, 10]);
  expect(ties()).toEqual(["tangent l1 o1", "tangent l2 o1"]);
});

test("a circle in the middle between two lines gets only the tangent that it needs", async () => {
  const looked = { kind: "looked", reply_to: 1, loose: [], clashing: [], adds_nothing: true };
  type Ask = ReturnType<typeof useServer.getState>["askSketch"];
  const askSketch = vi
    .spyOn(useServer.getState(), "askSketch")
    .mockImplementation(() => Promise.resolve(looked));
  lines([[-30, 0], [30, 0]], [[-30, 20], [30, 20]], [[0, 10], [20, 10]]); // prettier-ignore
  pick("touchTwoCircle");
  await click([10, 0], [10, 20], [0, 10]);
  expect(askSketch.mock.lastCall).toMatchObject(["look", { new: ["c2"] }]);
  expect(ties()).toEqual(["tangent l1 o1"]);
  expect(kinds().at(-1)).toBe("circle");
});

test("a tangent arc goes on from an end, and says so elsewhere", async () => {
  lines([[-30, 0], [0, 0]]); // prettier-ignore
  pick("tangentArc");
  await click([-10, 20]);
  expect(isShown("Click the end of a line or arc.")).toBe(true);
  await click([0, 0], [20, 20]);
  expect(sketch().shapes[1]).toMatchObject({ kind: "arc", start: "p2", end: "p3", center: "p4" });
  expect(places().slice(2)).toEqual([
    [20, 20],
    [0, 20],
  ]);
  expect(ties()).toEqual(["tangent l1 a1"]);
});

test("a center arc goes the way that the mouse went, also the long way around", async () => {
  pick("centerArc");
  await click([0, 0], [20, 0]);
  for (const at of [[0, 20], [-20, 0]] satisfies Position[]) await move(at); // prettier-ignore
  await click([0, -20]);
  // Counter-clockwise from the first end, for three quarters.
  expect(sketch().shapes[0]).toMatchObject({ kind: "arc", start: "p2", end: "p3" });
  await click([0, 0], [20, 0], [0, -20]);
  expect(sketch().shapes[1]).toMatchObject({ kind: "arc", start: "p3", end: "p2" });
});

test("while Construction is on, the guides and the shape are all construction lines", async () => {
  pick("centerRectangle");
  await click([0, 0], [20, 10]);
  expect(guides()).toEqual([false, false, false, false, true, true]);
  await act(undo);
  act(() => useSketch.setState({ isConstruction: true }));
  await click([0, 0], [20, 10]);
  expect(new Set(guides())).toEqual(new Set([true]));
});
