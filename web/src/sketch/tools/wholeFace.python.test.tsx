import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";

import { commands, runCommand } from "@/commands/commands";
import type { Position, Step } from "@/format";
import { solidForTest } from "@/model/solidForTest";
import type { Edge, Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { useBefore } from "@/sketch/partBefore";
import { outsideOf } from "@/sketch/outside";
import { undo } from "@/state/file";
import { useWindow } from "@/state/window";

import { click, move, openInPage, sketchNow, user } from "./editing/mouseForTest";
import { sketchForTest } from "./editing/sketchForTest";

/* Projecting all edges around a face in one click. */

beforeAll(useEngine);
afterAll(stopEngine);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const mine = sketchForTest({ p1: [-40, 35] }, [], { id: "mine", name: "Mine" });
const outline = sketchForTest({ p1: [0, 0] }, [], { id: "outline", name: "Outline" });
const block: Step = {
  id: "plate",
  name: "Plate",
  kind: "extrude",
  part: "plate",
  sketch: "outline",
  operation: "add",
  extent: { kind: "distance", distance: 10 },
};
const pocket: Step = { ...block, id: "pocket", name: "Pocket", operation: "cut" };

type Shown = ReturnType<typeof useServer.getState>["showAfter"];
type Place = [number, number, number];
const [A, B, C, D]: Place[] = [
  [0, 0, 10],
  [10, 0, 10],
  [10, 10, 10],
  [0, 10, 10],
];

/** The top of a cube with these edges. */
function solidWith(lines: [string, Place, Place][]): Solid {
  const solid = solidForTest();
  const edges = lines.map(([side, from, to]): Edge => ({
    ...solid.edges[0]!,
    name: `${side} & plate/top`,
    line: new Float32Array([...from, ...to]),
  }));
  return { ...solid, edges, corners: [] };
}
const AROUND: [string, Place, Place][] = [
  ["plate/l1", A!, B!],
  ["plate/l2", B!, C!],
  ["plate/l3", C!, D!],
  ["plate/l4", D!, A!],
];

function putIn(solid: Solid, after: Step[] = []) {
  act(() => {
    const { file, solids } = useServer.getState();
    const [document] = file!.documents;
    const steps = [outline, block, ...document!.steps, ...after];
    const parts = [{ id: "plate", name: "Plate" }];
    useServer.setState({
      file: { ...file!, documents: [{ ...document!, parts, steps }] },
      solids: { ...solids!, parts: [solid] },
    });
  });
}

const MIDDLE: Position = [5, 5];
const said = () => useWindow.getState().notice;
const mineNow = () => {
  const { file } = useServer.getState();
  const step = file!.documents[0]!.steps.find(({ id }) => id === "mine");
  if (step?.kind !== "sketch") throw new Error("The sketch is gone.");
  return step;
};
const edgesIn = () => mineNow().constraints.map(({ kind, items }) => [kind, items[1]]);
const all = AROUND.map(([side]) => ["projected", `${side} & plate/top`]);

async function startWhole() {
  act(() => useWindow.setState({ notice: "" }));
  act(() => runCommand(commands.find(({ id }) => id === "project")!));
  await act(settled);
  fireEvent.click(screen.getByRole("button", { name: "Whole face" }));
}

beforeEach(async () => {
  useBefore.setState(useBefore.getInitialState(), true);
  await openInPage(mine);
});

test("a click on a face brings in all of its edges, as one step to undo", async () => {
  putIn(solidWith(AROUND));
  await startWhole();
  await click(MIDDLE);
  expect(said()).toBe("");
  expect(edgesIn()).toEqual(all);
  expect(sketchNow().shapes.map(({ kind }) => kind)).toEqual(["line", "line", "line", "line"]);
  await click(MIDDLE);
  expect(said()).toMatch(/in the sketch already/);
  expect(edgesIn()).toEqual(all);
  act(() => void undo());
  await act(settled);
  expect(sketchNow()).toEqual(mine);
  // The other choice is still there, and then a face is nothing to click.
  fireEvent.click(screen.getByRole("button", { name: "One edge" }));
  await click(MIDDLE);
  expect(edgesIn()).toEqual([]);
  await user.keyboard("{Escape}");
});

test("if the sketch can't have one of them, none come in, and it says why", async () => {
  putIn(solidWith([...AROUND.slice(0, 3), ["plate/l4", D!, [0, 10, 0]]]));
  await startWhole();
  await click(MIDDLE);
  expect(said()).toMatch(/can't have 1 of the 4 edges of that face, so none came in/);
  expect(said()).toMatch(/stands straight up/);
  // The name of the face doesn't cover it, also when the mouse shakes a little.
  await move([5.2, 5]);
  expect(screen.getByText(/so none came in/)).toBeDefined();
  await move([-30, -30]);
  expect(said()).toBe("");
  expect(sketchNow()).toEqual(mine);
});

test("only what isn't in the sketch yet is added", async () => {
  putIn(solidWith(AROUND));
  act(() => runCommand(commands.find(({ id }) => id === "project")!));
  await act(settled);
  fireEvent.click(screen.getByRole("button", { name: "One edge" }));
  await click([5, 0]);
  expect(edgesIn()).toEqual([all[0]]);
  fireEvent.click(screen.getByRole("button", { name: "Whole face" }));
  await click(MIDDLE);
  expect(edgesIn()).toEqual(all);
});

test("a face that was changed later is taken as it was where the sketch is made", async () => {
  const now = solidWith([...AROUND.slice(0, 3), ["pocket/l1", [2, 2, 10], [4, 2, 10]]]);
  putIn(now, [pocket]);
  const showAfter = vi.fn<Shown>(async () => ({
    ...useServer.getState().solids!,
    parts: [solidWith(AROUND)],
  }));
  useServer.setState({ showAfter });
  await startWhole();
  await move(MIDDLE);
  await click(MIDDLE);
  expect(showAfter).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ step: "plate" }));
  expect(said()).toBe("");
  expect(edgesIn()).toEqual(all);
  // The edge that the later step took away still holds its line, also after the next rebuild.
  const lost = `${all[3]![1]}|whole`;
  expect(Object.keys(outsideOf(mineNow()))).toContain(lost);
  act(() => useServer.setState(({ solids }) => ({ solids: { ...solids! } })));
  await act(settled);
  expect(showAfter).toHaveBeenCalledTimes(2);
  expect(Object.keys(outsideOf(mineNow()))).toContain(lost);
});
