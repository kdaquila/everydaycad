import { act, cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vite-plus/test";

import { rowForTest } from "@/list/rowForTest";
import type { Sketch } from "@/format";
import { useServer } from "@/server/store";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { closeSketch } from "@/sketch/mode";
import { selectItems, useEditing } from "@/sketch/tools/editing/editing";
import { openInPage, sketchNow, user } from "@/sketch/tools/editing/mouseForTest";
import { line, sketchForTest } from "@/sketch/tools/editing/sketchForTest";
import { changeSketch, currentDocument, undo } from "@/state/file";
import { useWindow } from "@/state/window";
import { changeSettings } from "@/units/settings";
import { useView } from "@/view/view";

import { forgetCopied } from "./clipboard";

beforeAll(useEngine);
afterAll(stopEngine);
afterEach(() => {
  cleanup();
  forgetCopied();
  vi.restoreAllMocks();
});

/** A triangle with a level side and a size, held on the origin. */
const triangle = sketchForTest(
  { p1: [0, 0], p2: [30, 0], p3: [15, 20] },
  [line("l1", "p1", "p2"), line("l2", "p2", "p3"), line("l3", "p3", "p1")],
  {
    constraints: [
      { id: "c1", kind: "horizontal", items: ["l1"] },
      { id: "c2", kind: "coincident", items: ["p1", "origin"] },
    ],
    dimensions: [{ id: "d1", kind: "distance", items: ["l1"], value: 30 }],
  },
);

const press = async (keys: string) => {
  await user.keyboard(keys);
  await act(settled);
};
const said = () => useWindow.getState().notice;
const all = () => act(() => selectItems(["l1", "l2", "l3"]));
const pointAt = (sketch: Sketch, id: string) => sketch.points.find((each) => each.id === id)?.at;

/** How far aside a copy lands, with a grid of this size. */
const asideWith = async (mm: number) => {
  changeSettings({ grids: { mm } });
  all();
  await press("{Control>}c{/Control}{Control>}v{/Control}");
  const [x] = pointAt(sketchNow(), "p4")!;
  act(() => void undo());
  await act(settled);
  forgetCopied();
  return x;
};

test("a copy lands a grid square aside, or nearer if those are very large", async () => {
  await openInPage(triangle);
  const { distance } = useView.getState().pose;
  expect(await asideWith(3)).toBe(3);
  expect(await asideWith(5000)).toBeLessThan(distance / 5);
  changeSettings({ grids: {} });
});

test("a copy lands aside, with what is inside it, and is undone in one go", async () => {
  await openInPage(triangle);
  all();
  await press("{Control>}c{/Control}");
  expect(said()).toMatch(/^Copied/);
  await press("{Control>}v{/Control}");

  const now = sketchNow();
  expect(now.shapes).toHaveLength(6);
  expect(now.constraints.slice(2)).toEqual([{ id: "c3", kind: "horizontal", items: ["l4"] }]);
  expect(now.dimensions[1]).toMatchObject({ kind: "distance", items: ["l4"], value: 30 });
  const [x, y] = pointAt(now, "p4")!;
  expect(x).toBeGreaterThan(0);
  expect(y).toBe(-x);
  expect(useEditing.getState().selected).toEqual(["l4", "l5", "l6"]);

  // The next one doesn't land on the last.
  await press("{Control>}v{/Control}");
  expect(pointAt(sketchNow(), "p7")).toEqual([2 * x, -2 * x]);
  undo();
  undo();
  expect(sketchNow()).toEqual(triangle);
});

test("in another sketch it lands at the same x and y, also once the original is gone", async () => {
  await openInPage(triangle);
  all();
  await press("{Control>}c{/Control}");
  await press("{Delete}");
  act(closeSketch);
  await act(settled);
  act(() => {
    const { file, change } = useServer.getState();
    const [document] = file!.documents;
    const other = { ...sketchForTest({}, []), id: "sketch-2", name: "Sketch 2" };
    change({ ...file!, documents: [{ ...document!, steps: [...document!.steps, other] }] });
  });
  await user.dblClick(rowForTest("steps", "Sketch 2"));
  await act(settled);
  await press("{Control>}v{/Control}");

  const steps = currentDocument()!.steps;
  expect(steps).toHaveLength(2);
  const now = sketchNow();
  expect(now.id).toBe("sketch-2");
  expect(now.points.map(({ at }) => at)).toEqual(triangle.points.map(({ at }) => at));
  expect(now.dimensions).toHaveLength(1);
  expect(now.constraints).toHaveLength(1);
});

test("it says why there is nothing to copy or paste", async () => {
  await openInPage(triangle);
  await press("{Control>}v{/Control}");
  expect(said()).toBe("Copy something in a sketch first.");
  await press("{Control>}c{/Control}");
  expect(said()).toBe("Select what to copy first.");
  act(() => selectItems(["p1"]));
  await press("{Control>}c{/Control}");
  expect(said()).toMatch(/^Only whole lines/);
});

test("a formula with a variable that is gone isn't pasted", async () => {
  await openInPage(triangle);
  const variable = { name: "wide", value: 30 };
  act(() => {
    const { file, change } = useServer.getState();
    change({ ...file!, variables: [variable] });
    changeSketch("sketch-1", (sketch) => ({
      ...sketch,
      dimensions: [{ ...sketch.dimensions[0]!, value: "wide" }],
    }));
  });
  all();
  await press("{Control>}c{/Control}");
  act(() => {
    const { file, change } = useServer.getState();
    change({ ...file!, variables: [] });
    changeSketch("sketch-1", () => triangle);
  });
  await press("{Control>}v{/Control}");
  expect(sketchNow()).toEqual(triangle);
  expect(said()).toMatch(/wide/);
});
