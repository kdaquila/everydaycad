import { act, cleanup, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vite-plus/test";

import type { EcadFile, Extrude, Sketch } from "@/format";
import type { SketchPlane } from "@/server/messages";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { stopEngine, useEngine, settled } from "@/sketch/engineForTest";
import { changeIds } from "@/state/edits";
import { canUndo, currentDocument, openFile, undo } from "@/state/file";
import { useWindow } from "@/state/window";

import { useEditing } from "./editing/editing";
import {
  choose,
  click,
  doubleClick,
  drag,
  openInPage,
  rightClick,
  sketchNow,
  user,
} from "./editing/mouseForTest";
import { usePiece } from "./editing/piece";
import { line, sketchForTest } from "./editing/sketchForTest";

beforeAll(useEngine);
afterAll(stopEngine);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** A level line with an upright one through it at 20 and at 40. */
const crossed = sketchForTest(
  { p1: [0, 0], p2: [60, 0], p3: [20, -20], p4: [20, 20], p5: [40, -20], p6: [40, 20] },
  [line("l1", "p1", "p2"), line("l2", "p3", "p4"), line("l3", "p5", "p6")],
  {
    constraints: [{ id: "c1", kind: "horizontal", items: ["l1"] }],
    dimensions: [{ id: "d1", kind: "distance", items: ["l1"], value: 60 }],
  },
);
const shapeOf = (id: string) => sketchNow().shapes.find((shape) => shape.id === id);
const pieceNow = () => usePiece.getState().piece;
const selected = () => useEditing.getState().selected;
const said = () => useWindow.getState().notice;

test("the first click takes the whole line, and the second one a piece", async () => {
  await openInPage(crossed);
  await click([50, 0]);
  expect(selected()).toEqual(["l1"]);
  expect(pieceNow()).toBeUndefined();
  expect(screen.getByText(/Click it again for just the piece/)).toBeTruthy();

  await click([50, 0]);
  expect(selected()).toEqual(["l1"]);
  expect(pieceNow()?.cut?.piece).toEqual([
    [40, 0],
    [60, 0],
  ]);
  // Its length goes along, and so does the end.
  expect(useEditing.getState().doomed).toEqual(["p2", "d1"]);
  expect(canUndo()).toBe(false);

  await user.keyboard("{Delete}");
  expect(said()).toBe("Deleted a piece of the line, with 1 dimension. Ctrl+Z brings it back.");
  const { points, constraints, dimensions } = sketchNow();
  expect(shapeOf("l1")).toMatchObject({ start: "p1", end: "p7" });
  expect(points.at(-1)).toEqual({ id: "p7", at: [40, 0] });
  expect(constraints.at(-1)).toEqual({ id: "c2", kind: "coincident", items: ["p7", "l3"] });
  expect(constraints[0]).toEqual(crossed.constraints[0]);
  expect(dimensions).toEqual([]);
  // Another Delete doesn't take what is left.
  expect(selected()).toEqual([]);
  expect(useEditing.getState().doomed).toEqual([]);
  undo();
  expect(sketchNow()).toEqual(crossed);
  expect(canUndo()).toBe(false);
});

test("Delete right after the clicks waits for the engine, and takes only the piece", async () => {
  await openInPage(crossed);
  await click([30, 0]);
  const { askSketch } = useServer.getState();
  const waiting: (() => void)[] = [];
  const held = new Promise<void>((done) => waiting.push(done));
  useServer.setState({
    askSketch: async (kind, question) => {
      if (kind === "trim") await held;
      return askSketch(kind, question);
    },
  });
  await click([30, 0]);
  await user.keyboard("{Delete}");
  expect(sketchNow()).toEqual(crossed);
  for (const answer of waiting) answer();
  await act(settled);
  useServer.setState({ askSketch });
  expect(sketchNow().shapes.map(({ id }) => id)).toEqual(["l1", "l4", "l2", "l3"]);
  // The far ends are as far apart as they were.
  expect(sketchNow().dimensions[0]?.items).toEqual(["p1", "p2"]);
});

test("a distance and a tangent of an older file say their side, also after a piece is gone", async () => {
  const other = sketchForTest({ p1: [-10, -30], p2: [70, -30] }, [line("l1", "p1", "p2")], {
    id: "other",
    name: "Other",
  });
  const old: Sketch = {
    ...crossed,
    points: [...crossed.points, { id: "p7", at: [50, -26] }],
    shapes: [...crossed.shapes, { id: "o1", kind: "circle", center: "p7", radius: 4 }],
    constraints: [...crossed.constraints, { id: "c2", kind: "tangent", items: ["o1", "other/l1"] }],
    dimensions: [{ id: "d1", kind: "distance", items: ["p3", "other/l1"], value: 10 }],
  };
  await openInPage(old);
  act(() => {
    const { file } = useServer.getState();
    const [document] = file!.documents;
    const steps = [other, ...document!.steps];
    useServer.setState({ file: { ...file!, documents: [{ ...document!, steps }] } });
    const points = Object.fromEntries(old.points.map(({ id, at }) => [id, at]));
    const plane = { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] } satisfies SketchPlane;
    const shape = { id: old.id, plane, outline: [], points, radii: { o1: 4 }, outside: {} };
    useBuilt.setState({ sketches: new Map([[old.id, shape]]) });
  });
  await act(settled);
  await click([50, 0]);
  await click([50, 0]);
  await user.keyboard("{Delete}");
  expect(said()).toContain("Deleted a piece of the line");
  expect(sketchNow().dimensions).toMatchObject([{ id: "d1", side: "y" }]);
  expect(sketchNow().constraints.find(({ id }) => id === "c2")).toMatchObject({ side: "y" });
});

test("Esc goes back to the whole line, and then to nothing", async () => {
  await openInPage(crossed);
  await click([30, 0]);
  await click([30, 0]);
  expect(pieceNow()?.cut).toBeDefined();
  await user.keyboard("{Escape}");
  expect(pieceNow()).toBeUndefined();
  expect(selected()).toEqual(["l1"]);
  expect(useEditing.getState().doomed).toEqual([]);
  await user.keyboard("{Escape}");
  expect(selected()).toEqual([]);
});

test("a second click elsewhere on the line takes the piece there", async () => {
  await openInPage(crossed);
  await click([30, 0]);
  await click([30, 0]);
  await click([10, 0]);
  expect(pieceNow()?.cut?.piece[1]).toEqual([20, 0]);
  await click([20, 10]);
  expect(pieceNow()).toBeUndefined();
  expect(selected()).toEqual(["l2"]);
});

test("only a line that is all that's selected gives a piece", async () => {
  await openInPage(crossed);
  await click([30, 0]);
  await click([20, 10], { shiftKey: true });
  await click([30, 0]);
  expect(pieceNow()).toBeUndefined();
  expect(selected()).toEqual(["l1"]);
  // Points have no pieces.
  await click([60, 0]);
  await click([60, 0]);
  expect(pieceNow()).toBeUndefined();
  expect(selected()).toEqual(["p2"]);
});

test("a double click still takes the whole shape, and Delete in the panel only the piece", async () => {
  await openInPage(crossed);
  await doubleClick([30, 0]);
  await act(settled);
  expect(pieceNow()).toBeUndefined();
  expect(selected()).toEqual(["l1"]);
  await click([30, 0]);
  expect(pieceNow()?.cut).toBeDefined();
  // It is selected already, so a right click changes nothing.
  await rightClick([30, 0]);
  expect(pieceNow()?.cut).toBeDefined();
  await choose(/^Delete this piece/);
  expect(sketchNow().shapes).toHaveLength(4);
  await click([10, 0]);
  await choose(/^Delete$/);
  expect(shapeOf("l1")).toBeUndefined();
});

test("a line that nothing crosses is all one piece", async () => {
  const alone = sketchForTest({ p1: [0, 0], p2: [60, 0] }, [line("l1", "p1", "p2")]);
  await openInPage(alone);
  await click([30, 0]);
  await click([30, 0]);
  expect(said()).toBe("Nothing crosses this line, so it's all one piece.");
  expect(selected()).toEqual(["l1"]);
  await user.keyboard("{Delete}");
  expect(sketchNow().shapes).toEqual([]);
});

test("the piece is asked for again when the sketch changes", async () => {
  await openInPage(crossed);
  await click([50, 0]);
  await click([50, 0]);
  await change((sketch) => {
    for (const point of sketch.points) if (["p5", "p6"].includes(point.id)) point.at[0] = 45;
  });
  expect(pieceNow()?.cut?.piece[0]).toEqual([45, 0]);
  await user.keyboard("{Delete}");
  expect(sketchNow().points.at(-1)?.at).toEqual([45, 0]);
});

/** What the extrude takes. */
const areas = () =>
  currentDocument()!.steps.flatMap((step) => (step.kind === "extrude" ? [step.areas] : []))[0];

/** Someone else changes the sketch. */
async function change(edit: (sketch: Sketch) => void) {
  const file: EcadFile = structuredClone(openFile()!);
  const sketch = file.documents[0]!.steps.find((step) => step.kind === "sketch")!;
  edit(sketch);
  act(() => useServer.setState({ file }));
  await act(settled);
}

test("a piece that nothing cuts out any more never leaves the whole line to delete", async () => {
  await openInPage(crossed);
  await click([50, 0]);
  await click([50, 0]);
  expect(pieceNow()?.cut).toBeDefined();
  await change((sketch) => {
    sketch.shapes = sketch.shapes.filter(({ id }) => id === "l1");
  });
  expect(pieceNow()).toBeUndefined();
  expect(selected()).toEqual([]);
  await user.keyboard("{Delete}");
  expect(shapeOf("l1")).toBeDefined();
});

test("the piece stays picked when its line gets another id", async () => {
  await openInPage(crossed);
  await click([50, 0]);
  await click([50, 0]);
  const [document] = openFile()!.documents;
  const where = ["documents", document!.id, "steps", crossed.id, "shapes", "l1"];
  const newIds = [{ where, id: "l9" }];
  act(() => useServer.setState({ file: changeIds(openFile()!, newIds), newIds }));
  await act(settled);
  expect(selected()).toEqual(["l9"]);
  expect(pieceNow()?.id).toBe("l9");
  await user.keyboard("{Delete}");
  expect(shapeOf("l9")).toMatchObject({ start: "p1", end: "p7" });
});

test("says which planes move along", async () => {
  await openInPage(crossed);
  const file = structuredClone(openFile()!);
  file.documents[0]!.steps.unshift({
    id: "lean",
    name: "Lean",
    kind: "plane",
    place: { kind: "lean", on: `${crossed.id}/l1` },
  });
  act(() => useServer.setState({ file }));
  await act(settled);
  await click([10, 0]);
  await click([10, 0]);
  expect(screen.getByText(/and moves Lean, which is measured/)).toBeTruthy();
  await click([50, 0]);
  expect(screen.queryByText(/and moves Lean/)).toBeNull();
  await click([10, 0]);
  await user.keyboard("{Delete}");
  expect(said()).toContain("Lean moved along.");
});

test("says that what goes by the middle of the line moves along, whichever end goes", async () => {
  await openInPage(crossed);
  const file = structuredClone(openFile()!);
  const middle = { kind: "middle", on: `${crossed.id}/l1` } as const;
  file.documents[0]!.steps.unshift(
    { id: "half", name: "Half", kind: "point", place: middle },
    { id: "frame", name: "Frame", kind: "ucs", place: { at: middle } },
    { id: "along", name: "Along", kind: "axis", place: { kind: "along", on: middle.on } },
  );
  act(() => useServer.setState({ file }));
  await act(settled);
  for (const x of [10, 50]) {
    await click([x, 0]);
    await click([x, 0]);
    expect(screen.getByText(/and moves Half, Frame, which/)).toBeTruthy();
    await user.keyboard("{Escape}{Escape}");
  }
});

test("says what used an end point that goes with the piece", async () => {
  await openInPage(crossed);
  const file = openFile()!;
  const tip = { kind: "point", on: `${crossed.id}/p2` } as const;
  const steps: EcadFile["documents"][number]["steps"] = [
    ...file.documents[0]!.steps,
    { id: "tip", name: "Tip", kind: "point", place: tip },
  ];
  const documents = [{ ...file.documents[0]!, steps }];
  act(() => useServer.setState({ file: { ...file, documents } }));
  const lost = "Tip needs something else to be measured from now.";
  // The start stays, and so does the point.
  await click([10, 0]);
  await click([10, 0]);
  expect(pieceNow()?.cut).toBeDefined();
  expect(screen.queryByText(/Tip needs/)).toBeNull();
  await click([50, 0]);
  expect(screen.getByText(new RegExp(`this piece\\. Then ${lost} Esc`))).toBeTruthy();
  await user.keyboard("{Delete}");
  expect(said()).toContain(`Ctrl+Z brings it back. ${lost}`);
});

test("dragging a selected line still moves it", async () => {
  const free = { ...crossed, constraints: [], dimensions: [] };
  await openInPage(free);
  await click([30, 0]);
  await drag([30, 0], [30, 5], [30, 10]);
  expect(pieceNow()).toBeUndefined();
  expect(sketchNow().points[0]?.at[1]).toBeCloseTo(10, 0);
});

test("an extrude keeps the area it had, in the same step to undo", async () => {
  // Two upright lines across a box, with the areas at both ends taken.
  const box = sketchForTest(
    {
      p1: [0, 0],
      p2: [60, 0],
      p3: [60, 40],
      p4: [0, 40],
      p5: [20, -10],
      p6: [20, 50],
      p7: [40, -10],
      p8: [40, 50],
    },
    [
      line("l1", "p1", "p2"),
      line("l2", "p2", "p3"),
      line("l3", "p3", "p4"),
      line("l4", "p4", "p1"),
      line("l5", "p5", "p6"),
      line("l6", "p7", "p8"),
    ],
  );
  await openInPage(box);
  const extrude: Extrude = {
    id: "plate",
    name: "Plate",
    kind: "extrude",
    part: "part-1",
    operation: "new",
    sketch: box.id,
    areas: [{ around: ["l1", "l5", "l3", "l4"] }, { around: ["l1", "l2", "l3", "-l6"] }],
    extent: { kind: "distance", distance: 5 },
  };
  const file = structuredClone(openFile()!);
  file.documents[0]!.steps.push(extrude);
  // `sketchNow` looks at the last step.
  file.documents[0]!.steps.reverse();
  act(() => useServer.setState({ file }));
  await act(settled);

  await click([30, 0]);
  await click([30, 0]);
  await user.keyboard("{Delete}");
  expect(
    sketchNow()
      .shapes.map(({ id }) => id)
      .slice(0, 2),
  ).toEqual(["l1", "l7"]);
  expect(areas()?.map(({ around }) => around.toSorted())).toEqual([
    ["l1", "l3", "l4", "l5"],
    ["-l6", "l2", "l3", "l7"],
  ]);
  undo();
  expect(areas()).toEqual(extrude.areas);
  expect(sketchNow()).toEqual(box);
});
