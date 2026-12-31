import { act, cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test } from "vite-plus/test";

import type { EcadFile, Sketch } from "@/format";
import { commands, runCommand } from "@/commands/commands";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { useServer } from "@/server/store";
import { useSolving } from "@/sketch/solving";
import { undo } from "@/state/file";
import { useWindow } from "@/state/window";

import { selectItems, useEditing } from "./editing";
import { choose, click, drag, openInPage, panel, user } from "./mouseForTest";
import { line, sketchForTest } from "./sketchForTest";

beforeAll(useEngine);
afterAll(stopEngine);
afterEach(cleanup);

/** An outline whose last end is held on the first, with both of them on the origin. */
const tied = sketchForTest(
  { p1: [0, 0], p2: [40, 0], p3: [40, 30], p4: [0, 0] },
  [line("l1", "p1", "p2"), line("l2", "p2", "p3"), line("l3", "p3", "p4")],
  {
    constraints: [
      { id: "c1", kind: "coincident", items: ["p1", "origin"] },
      { id: "c2", kind: "coincident", items: ["p4", "origin"] },
      { id: "c3", kind: "horizontal", items: ["l1"] },
    ],
  },
);

const coincident = async () => {
  act(() => runCommand(commands.find(({ id }) => id === "coincident")!));
  await act(settled);
};
const message = () => useWindow.getState().notice;
const steps = () => useServer.getState().file!.documents[0]!.steps;
/** It comes first, before what is made from it. */
function sketchNow() {
  const [sketch] = steps();
  if (sketch?.kind !== "sketch") throw new Error("The sketch is gone.");
  return sketch;
}
const ends = () =>
  sketchNow().shapes.map((shape) => ("start" in shape ? [shape.start, shape.end] : []));

/** Adds a fillet on edges of what is made from the sketch. */
function putFillet(...edges: [string, ...string[]]) {
  const file = useServer.getState().file!;
  const [document] = file.documents;
  const next: EcadFile = {
    ...file,
    documents: [
      {
        ...document!,
        parts: [{ id: "plate", name: "Plate" }],
        steps: [
          { ...sketchNow() },
          {
            id: "extrude-1",
            name: "Extrude 1",
            kind: "extrude",
            part: "plate",
            operation: "new",
            sketch: "sketch-1",
            extent: { kind: "distance", distance: 5 },
          },
          {
            id: "soft",
            name: "Soft",
            kind: "fillet",
            part: "plate",
            groups: [{ radius: 2, edges }],
          },
        ],
      },
    ],
  };
  act(() => useServer.setState({ file: next }));
}
const rounded = () => {
  const soft = steps().find(({ id }) => id === "soft");
  return soft?.kind === "fillet" ? soft.groups.map(({ edges }) => edges) : [];
};

test("both ends on the same corner become one, held there once, as one step to undo", async () => {
  await openInPage(tied);
  act(() => selectItems(["p1", "p4"]));
  await coincident();
  expect(ends()).toEqual([
    ["p1", "p2"],
    ["p2", "p3"],
    ["p3", "p1"],
  ]);
  expect(sketchNow().constraints.map(({ id }) => id)).toEqual(["c1", "c3"]);
  expect(useEditing.getState().selected).toEqual(["p1"]);
  expect(useSolving.getState()).toMatchObject({ holding: [], problem: undefined });
  expect(message()).toBe(
    "The two ends are one point now. That took 1 constraint with it, as the one point says the same. Ctrl+Z brings back two.",
  );
  act(() => void undo());
  expect(sketchNow()).toEqual(tied);
});

test("a fillet on the edge of either point goes on, whichever was picked first", async () => {
  await openInPage(tied);
  putFillet("extrude-1/p4");
  act(() => selectItems(["p1", "p4"]));
  await coincident();
  expect(ends()[2]).toEqual(["p3", "p4"]);
  expect(rounded()).toEqual([["extrude-1/p4"]]);
  cleanup();

  await openInPage(tied);
  putFillet("extrude-1/p4", "extrude-1/p1");
  act(() => selectItems(["p1", "p4"]));
  await coincident();
  expect(ends()[2]).toEqual(["p3", "p1"]);
  expect(rounded()).toEqual([["extrude-1/p1"]]);
  act(() => void undo());
  expect(rounded()).toEqual([["extrude-1/p4", "extrude-1/p1"]]);
  expect(sketchNow()).toEqual(tied);
});

test("two ends that can't meet stay as they are, and what holds them lights up", async () => {
  const held: Sketch = {
    ...tied,
    constraints: [{ id: "c1", kind: "coincident", items: ["p1", "origin"] }],
    points: tied.points.map((point) => (point.id === "p4" ? { ...point, at: [0, 20] } : point)),
    dimensions: [{ id: "d1", kind: "distance", items: ["p1", "p4"], value: 20 }],
  };
  await openInPage(held);
  await coincident();
  await click([0, 0]);
  await user.keyboard("{Escape}{Escape}");
  act(() => selectItems(["p1", "p4"]));
  await coincident();
  expect(sketchNow()).toEqual(held);
  expect(useSolving.getState().holding).toEqual(["d1"]);
  expect(message()).toMatch(/^That would clash with .+ Nothing was changed\.$/);
});

test("Separate gives each line its own end, and the first keeps what held the point", async () => {
  await openInPage({
    ...tied,
    points: tied.points.slice(0, 3),
    shapes: [line("l1", "p1", "p2"), line("l2", "p2", "p3"), line("l3", "p3", "p1")],
    constraints: tied.constraints.filter(({ id }) => id !== "c2"),
  });
  const before = sketchNow();
  act(() => selectItems(["p1"]));
  await choose(/^Separate/);
  await act(settled);
  expect(ends()).toEqual([
    ["p1", "p2"],
    ["p2", "p3"],
    ["p3", "p4"],
  ]);
  expect(sketchNow().points[3]).toEqual({ id: "p4", at: [0, 0] });
  expect(sketchNow().constraints).toEqual(before.constraints);
  expect(message()).toBe(
    "There are 2 ends here now, so each can be dragged away. Ctrl+Z makes them one again.",
  );
  expect(panel().queryByRole("button", { name: "Separate" })).toBeNull();
  act(() => void undo());
  expect(sketchNow()).toEqual(before);
});

test("a drawing that is one piece has to be let go of before Separate", async () => {
  const shapes = tied.shapes.map((shape) => ({ ...shape, drawing: "gasket" }));
  await openInPage({ ...tied, shapes });
  const before = sketchNow();
  act(() => selectItems(["p2"]));
  expect(panel().getByRole("button", { name: "Separate" }).ariaDisabled).toBe("true");
  await choose(/^Separate/);
  await act(settled);
  expect(sketchNow()).toBe(before);
});

test("after Separate, the end that nothing holds can be dragged away", async () => {
  await openInPage({
    ...tied,
    points: tied.points.slice(0, 3),
    shapes: [line("l1", "p1", "p2"), line("l2", "p2", "p3"), line("l3", "p3", "p1")],
    constraints: tied.constraints.filter(({ id }) => id !== "c2"),
  });
  act(() => selectItems(["p1"]));
  await choose(/^Separate/);
  await act(settled);
  await drag([0, 0], [-10, 5], [-15, 10]);
  const at = (id: string) => sketchNow().points.find((point) => point.id === id)?.at;
  expect(at("p1")).toEqual([0, 0]);
  expect(at("p4")).toEqual([-15, 10]);
});
