import { act, cleanup, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vite-plus/test";

import type { Position, Sketch } from "@/format";
import { commands, runCommand } from "@/commands/commands";
import { solvedIn } from "@/sketch/built";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { lengthOf, minus, plus } from "@/sketch/handles";
import { linesOf } from "@/sketch/lines";
import { openFile, undo } from "@/state/file";
import { useServer } from "@/server/store";
import { useWindow } from "@/state/window";

import { selectItems, useEditing } from "./editing/editing";
import { changeType } from "./editing/changes";
import { click, drag, openInPage, sketchNow, user } from "./editing/mouseForTest";
import { line, sketchForTest } from "./editing/sketchForTest";

beforeAll(useEngine);
afterAll(stopEngine);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** A conic, a curve that goes on from it, a line and circle beside those, and a point. */
const bent = sketchForTest(
  {
    p1: [-40, 0],
    p2: [0, 0],
    p3: [-20, 40],
    p4: [40, 0],
    p5: [-45, 32],
    p6: [5, 28],
    p7: [20, 30],
    p8: [-32, -20],
  },
  [
    { id: "k1", kind: "conic", start: "p1", end: "p2", corner: "p3", rho: 0.5 },
    {
      id: "s1",
      kind: "curve",
      start: "p2",
      end: "p4",
      start_handle: [12, 14],
      end_handle: [-12, 14],
    },
    line("l1", "p5", "p6"),
    { id: "o1", kind: "circle", center: "p7", radius: 8 },
    line("l2", "p1", "p8"),
  ],
);

const start = async (id: string) => {
  const command = commands.find((each) => each.id === id);
  if (!command) throw new Error(`There is no ${id}.`);
  act(() => runCommand(command));
  await act(settled);
};
const rules = () =>
  sketchNow().constraints.map(({ id, ...rule }) => {
    expect(id).toMatch(/^c\d+$/);
    return rule;
  });
const place = (id: string) => solvedIn(sketchNow()).points.get(id)!;
const along = (id: string, sketch: Sketch = sketchNow()) =>
  linesOf(sketch).find((each) => each.id === id)!.points;
/** How far this is from a curve, which is drawn as short lines. */
const off = (at: Position, id: string, sketch?: Sketch) => {
  const points = along(id, sketch);
  return Math.min(
    ...points.slice(1).map((b, index) => {
      const a = points[index]!;
      const [way, to] = [minus(b, a), minus(at, a)];
      const t = (way[0] * to[0] + way[1] * to[1]) / (way[0] ** 2 + way[1] ** 2 || 1);
      const on = Math.min(Math.max(t, 0), 1);
      return lengthOf(minus(to, [way[0] * on, way[1] * on]));
    }),
  );
};
const message = () => useWindow.getState().notice;

test("a point, a line and a circle can be held to curves with the mouse", async () => {
  await openInPage(bent);
  await start("coincident");
  await click([-20, 20]);
  await click([-32, -20]);
  expect(rules()).toEqual([{ kind: "coincident", items: ["p8", "k1"] }]);
  expect(off(place("p8"), "k1")).toBeLessThan(0.02);
  expect(place("p1")).toEqual([-40, 0]);
  undo();
  await act(settled);

  await start("tangent");
  await click([-40, 31.6]);
  await click([-20, 20]);
  expect(rules()).toEqual([{ kind: "tangent", items: ["l1", "k1"] }]);
  const [a, b] = [place("p5"), place("p6")];
  const above = along("k1").map(
    ([x, y]) => ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / lengthOf(minus(b, a)),
  );
  expect(Math.max(...above)).toBeCloseTo(0, 1);
  undo();
  await act(settled);

  await click([28, 30]);
  await click([20, 10.5]);
  expect(rules()).toEqual([{ kind: "tangent", items: ["o1", "s1"] }]);
  expect(off(place("p7"), "s1")).toBeCloseTo(solvedIn(sketchNow()).radii.get("o1")!, 1);
});

test("where a curve meets something, Tangent makes the point smooth", async () => {
  await openInPage(bent);
  act(() => selectItems(["k1", "s1"]));
  await start("tangent");
  expect(rules()).toEqual([]);
  expect(sketchNow().points.find(({ id }) => id === "p2")?.type).toBe("smooth");
  expect(message()).toContain("smooth now");
  await start("tangent");
  expect(message()).toContain("already");
});

test("a conic goes on smoothly from a line, and stays that way", async () => {
  await openInPage(bent);
  act(() => selectItems(["l2", "k1"]));
  await start("tangent");
  expect(rules()).toEqual([{ kind: "tangent", items: ["l2", "k1"] }]);
  act(() => selectItems([]));
  await drag([-32, -20], [-45, -20]);
  const [out, back] = [minus(place("p3"), place("p1")), minus(place("p8"), place("p1"))];
  expect((out[0] * back[1] - out[1] * back[0]) / lengthOf(out) / lengthOf(back)).toBeCloseTo(0, 5);
});

test("what is tied to a curve comes along while its dot or handle is dragged", async () => {
  await openInPage({
    ...bent,
    constraints: [
      { id: "c1", kind: "coincident", items: ["p8", "k1"] },
      { id: "c2", kind: "tangent", items: ["o1", "s1"] },
    ],
  });
  act(() => selectItems(["k1"]));
  const before = place("p8");
  const corners = ["p1", "p2", "p3"];
  const still = corners.map(place);
  const steps: number[] = [];
  let last = before;
  const stop = useEditing.subscribe(({ moving }) => {
    if (!moving) return;
    const now = solvedIn(moving).points.get("p8")!;
    steps.push(lengthOf(minus(now, last)));
    last = now;
    expect(off(now, "k1", moving)).toBeLessThan(0.02);
  });
  await drag([-20, 20], [-20, 24], [-20, 28], [-20, 32]);
  stop();
  expect(steps.length).toBeGreaterThan(0);
  expect(off([-20, 32], "k1")).toBeLessThan(0.1);
  expect(place("p8")).not.toEqual(before);
  expect(lengthOf(minus(place("p8"), last))).toBeLessThan(1e-4);
  for (const [index, id] of corners.entries())
    expect(lengthOf(minus(place(id), still[index]!))).toBeLessThan(1e-4);

  act(() => selectItems(["s1"]));
  const end = place("p4");
  await drag(plus(end, [-12, 14]), plus(end, [-12, 20]));
  const pulled = sketchNow().shapes.find(({ id }) => id === "s1");
  expect(pulled?.kind === "curve" && pulled.end_handle![1]).toBeGreaterThan(16);
  expect(lengthOf(minus(place("p4"), end))).toBeLessThan(1e-4);
  expect(off(place("p7"), "s1")).toBeCloseTo(solvedIn(sketchNow()).radii.get("o1")!, 1);
});

const giveVariable = (value: number) =>
  act(() =>
    useServer.setState({
      file: { ...openFile()!, variables: [{ name: "fullness", value }] },
    }),
  );

test("rho can be a variable, and the drawing follows that", async () => {
  await openInPage(bent);
  giveVariable(0.8);
  await act(settled);
  act(() => selectItems(["k1"]));
  const field = screen.getByLabelText(/How far the curve goes/);
  act(() => field.focus());
  await user.keyboard("fullness{Enter}");
  await act(settled);
  expect(sketchNow().shapes.find(({ id }) => id === "k1")).toMatchObject({ rho: "fullness" });
  expect(off([-20, 32], "k1")).toBeLessThan(0.02);
  expect(screen.getByText(/Its rho is 0.8, so it's a hyperbola/)).toBeDefined();

  giveVariable(0.3);
  await act(settled);
  expect(off([-20, 12], "k1")).toBeLessThan(0.02);

  await drag([-20, 12], [-20, 25]);
  expect(message()).toContain("The rho of this curve is fullness.");
  expect(sketchNow().shapes.find(({ id }) => id === "k1")).toMatchObject({ rho: "fullness" });
});

test("a rho that is typed along with a move brings along what is tied to the curve", async () => {
  await openInPage({ ...bent, constraints: [{ id: "c1", kind: "tangent", items: ["l1", "k1"] }] });
  await act(settled);
  act(() => selectItems(["k1"]));
  act(() => screen.getByLabelText(/How far the curve goes/).focus());
  await user.keyboard("0.7");
  act(() => screen.getByLabelText("Move along X, in mm").focus());
  await user.keyboard("5{Enter}");
  await act(settled);
  const conic = sketchNow().shapes.find(({ id }) => id === "k1");
  expect(conic).toMatchObject({ rho: 0.7 });
  // As it is written, so before anything is solved again.
  const at = new Map(sketchNow().points.map((point) => [point.id, point.at]));
  const [a, b] = [at.get("p5")!, at.get("p6")!];
  const way = minus(b, a);
  const sides = linesOf(sketchNow(), { points: at, radii: new Map() })
    .find(({ id }) => id === "k1")!
    .points.map((spot) => {
      const [x, y] = minus(spot, a);
      return (way[0] * y - way[1] * x) / lengthOf(way);
    });
  expect(Math.max(...sides)).toBeCloseTo(0, 1);
  expect(at.get("p1")![0]).toBeCloseTo(-35, 0);
});

test("a curve stays where it is when a point of it gets another type", async () => {
  await openInPage({
    ...bent,
    constraints: [{ id: "c1", kind: "coincident", items: ["p7", "s1"] }],
  });
  await act(settled);
  const before = solvedIn(sketchNow()).points;
  await act(() => changeType("p4", "corner"));
  await act(settled);
  const after = solvedIn(sketchNow()).points;
  for (const id of ["p2", "p4"])
    expect(lengthOf(minus(after.get(id)!, before.get(id)!))).toBeLessThan(0.01);
  expect(lengthOf(minus(after.get("p7")!, before.get("p7")!))).toBeGreaterThan(0.5);
  expect(off(after.get("p7")!, "s1")).toBeLessThan(0.02);
});
