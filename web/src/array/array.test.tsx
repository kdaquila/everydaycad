import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { chooseEdge } from "@/blend/mode";
import { useBlend } from "@/blend/state";
import { commandOf, runCommand } from "@/commands/commands";
import { searchCommands } from "@/commands/search";
import type { Array1, EcadFile, Extrude, Sketch } from "@/format";
import { usePreview } from "@/model/preview";
import { select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import type { ArrayCopies, Problem, SyncedCopies } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { saving } from "./look";
import { chooseAxis, choosePoint, chooseWhat, editArray, toggleCopy } from "./mode";
import { copyOf } from "./pick";
import { isArraying, useArray } from "./state";

const drawn = (id: string, points: string[] = []): Sketch => ({
  id,
  name: id,
  kind: "sketch",
  on: "XY",
  points: ["p1", ...points].map((point, at) => ({ id: point, at: [at * 10, 0] })),
  shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
  constraints: [],
  dimensions: [],
});
const push = (id: string, part: string, operation: Extrude["operation"]): Extrude => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  kind: "extrude",
  part,
  operation,
  sketch: "outline",
  extent: { kind: "distance", distance: 10 },
});
const base: EcadFile = {
  version: 2,
  variables: [{ name: "gap", value: 12 }],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [
        { id: "plate", name: "Plate" },
        { id: "bolt", name: "Bolt" },
      ],
      steps: [
        drawn("outline"),
        drawn("spots", ["p2", "p3", "p4"]),
        push("plate", "plate", "new"),
        push("peg", "plate", "add"),
        push("hole", "plate", "cut"),
        {
          id: "soft",
          name: "Soft",
          kind: "fillet",
          part: "plate",
          groups: [{ edges: ["plate/l1 & plate/top"], radius: 1 }],
        },
        push("bolt", "bolt", "new"),
      ],
      joints: [],
    },
  ],
};
const row: Array1 = {
  id: "row",
  name: "Row",
  kind: "array",
  part: "plate",
  repeats: ["peg"],
  description: "By the rail",
  shape: { kind: "line", count: 4, axis: "X", distance: "gap" },
  skip: [3],
};
const withStep = (step: Array1): EcadFile => ({
  ...base,
  documents: base.documents.map((each) => ({ ...each, steps: [...each.steps, step] })),
});

let looked: EcadFile[];
let arrays: ArrayCopies[] | undefined;
let synced: SyncedCopies[] | undefined;
let problems: Problem[];

const solids = (): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts: [solidForTest("plate"), solidForTest("bolt")],
  sketches: [],
  problems,
  ...(arrays && { arrays }),
});

const panel = (name = "Array") => screen.queryByRole("form", { name });
const steps = () => currentDocument()!.steps;
const last = () => steps().at(-1);
const notice = () => useWindow.getState().notice;
const press = (key: string) => act(async () => void fireEvent.keyDown(document.body, { key }));
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => act(async () => void fireEvent.click(button(name)));
const type = (name: string, value: string) =>
  act(
    async () =>
      void fireEvent.change(screen.getByRole("textbox", { name: new RegExp(`^${name}`) }), {
        target: { value },
      }),
  );
const chooseIn = (name: string, value: string) =>
  act(
    async () =>
      void fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } }),
  );
const start = () => act(async () => runCommand(commandOf("array")));
const pickStep = (name: string) =>
  act(async () => chooseWhat({ kind: "step", part: "plate", name }));
const pickPart = (part: string) => act(async () => chooseWhat({ kind: "part", part, name: "" }));
const does = (what: () => void) => act(async () => what());

beforeEach(() => {
  [looked, arrays, synced, problems] = [[], undefined, undefined, []];
  useArray.setState(useArray.getInitialState(), true);
  useBlend.setState(useBlend.getInitialState(), true);
  usePreview.setState({ preview: undefined });
  useSelection.setState({ selected: [] });
  useWindow.setState(startingWindow(1366));
  openForTest(base);
  useServer.setState({
    connection: "connected",
    solids: solids(),
    showPreview: async (file) => {
      looked.push(file);
      const isThere = file.documents[0]!.parts.length > 2; // It asks only for what is missing.
      return { ...solids(), ...(synced && !isThere && { synced }) };
    },
  });
  render(<App />);
});
afterEach(cleanup);

test("a selected feature is repeated in a row, shown first, and it is one step to undo", async () => {
  act(() => select({ kind: "face", part: "plate", name: "peg/top" }));
  await start();
  expect(panel()).not.toBeNull();
  expect(button("Leave out Peg")).toBeTruthy();
  await type("Count", "5");
  await vi.waitFor(() => expect(last()).toMatchObject({ shape: { count: 5 } }));
  await type("Distance", "gap * 2");
  expect(steps()).toHaveLength(8);
  expect(looked.at(-1)?.documents[0]?.steps.at(-1)).toMatchObject({ kind: "array" });

  await click("Close");
  expect(panel()).toBeNull();
  expect(last()).toEqual({
    id: "array-1",
    name: "Array 1",
    kind: "array",
    part: "plate",
    repeats: ["peg"],
    shape: { kind: "line", count: 5, axis: "X", distance: "gap * 2" },
  });
  act(() => void undo());
  expect(last()).toMatchObject({ shape: { count: 5, distance: 20 } });
  act(() => void undo());
  expect(last()).toMatchObject({ shape: { count: 3 } });
  act(() => void undo());
  expect(steps()).toHaveLength(7);
});

const shape = () => saving.want()?.file.documents[0]?.steps.at(-1);

test("every shape has its own sizes", async () => {
  await start();
  await pickStep("peg");
  await pickStep("hole");

  await click("X, Y and Z");
  await type("Y", "7");
  expect(shape()).toMatchObject({ shape: { kind: "line", count: 3, by: [20, 7, 0] } });

  await chooseIn("Shape", "circle");
  expect(shape()).toMatchObject({ shape: { kind: "circle", axis: "Z", count: 3 } });
  await does(() => chooseAxis("hole/o1"));
  await chooseIn("Spacing", "distance");
  await type("Angle", "180");
  expect(shape()).toMatchObject({
    shape: { kind: "circle", axis: "hole/o1", distance: 20, angle: 180 },
  });

  await chooseIn("Shape", "transform");
  expect(shape()).toMatchObject({
    shape: { kind: "transform", by: [20, 7, 0], axis: "hole/o1", angle: 30 },
  });
  await click("Don't turn them");
  expect(shape()).toMatchObject({ shape: { kind: "transform", count: 3, by: [20, 7, 0] } });

  await chooseIn("Shape", "curve");
  expect(panel()?.textContent).toContain("Pick what it goes along.");

  await chooseIn("Shape", "points");
  expect(panel()?.textContent).toContain("Click the point where the original is.");
  await does(() => choosePoint("spots", "p2"));
  await does(() => toggleCopy("p4"));
  await click("Close");
  expect(last()).toMatchObject({
    repeats: ["peg", "hole"],
    shape: { kind: "points", sketch: "spots", first: "p2" },
    skip: ["p4"],
  });
});

const shown = (name: string) => screen.queryByRole("checkbox", { name }) !== null;
const isPressed = (name: string) => button(name).getAttribute("aria-pressed") === "true";

test("a line can go both ways from the original, with an odd count", async () => {
  await start();
  await pickStep("peg");
  expect(isPressed("One way")).toBe(true);
  await type("Count", "4");
  await click("Both ways");
  expect(shape()).toMatchObject({ shape: { count: 5, both_ways: true } });
  expect(shown("Go the opposite way")).toBe(false);
  await act(
    async () =>
      void fireEvent.click(screen.getByRole("checkbox", { name: "Measure from end to end" })),
  );
  await type("End to end", "60");
  expect(shape()).toMatchObject({ shape: { distance: 60, to_last: true, both_ways: true } });

  await type("Count", "6");
  expect(panel()?.textContent).toContain("Both ways needs an odd count, such as 3 or 5.");
  expect(shape()).not.toMatchObject({ shape: { count: 6 } });
  // A formula is for the engine to work out, so it stays as it is.
  await click("One way");
  await type("Count", "gap");
  await click("Both ways");
  expect(shape()).toMatchObject({ shape: { count: "gap", both_ways: true } });
  await type("Count", "3");
  await click("X, Y and Z");
  expect(shape()).toMatchObject({ shape: { by: [20, 0, 0], both_ways: true } });
  await click("Close");

  const { id } = last()!;
  await does(() => editArray(id));
  expect(isPressed("Both ways")).toBe(true);
  await click("One way");
  await click("Close");
  expect(last()).toMatchObject({ shape: { count: 3, to_last: true } });
  expect(last()).not.toHaveProperty("shape.both_ways");
});

test("a circle can only go both ways over an angle", async () => {
  await start();
  await pickStep("peg");
  await chooseIn("Shape", "circle");
  await does(() => chooseAxis("Z"));
  expect(screen.queryByRole("button", { name: "Both ways" })).toBeNull();
  await type("Angle", "90");
  await click("Both ways");
  expect(shape()).toMatchObject({ shape: { count: 3, angle: 90, both_ways: true } });
  await type("Count", "6");
  expect(shape()).not.toMatchObject({ shape: { count: 6 } });
  await type("Angle", "");
  expect(shape()).toMatchObject({ shape: { kind: "circle", count: 6 } });
  expect(shape()).not.toHaveProperty("shape.both_ways");
  await chooseIn("Shape", "transform");
  expect(screen.queryByRole("button", { name: "Both ways" })).toBeNull();
});

test("both ways doesn't come back by itself with an even count", async () => {
  await start();
  await pickStep("peg");
  await click("Both ways");
  await chooseIn("Shape", "circle");
  await does(() => chooseAxis("Z"));
  await type("Angle", "90");
  expect(isPressed("One way")).toBe(true);

  // An angle that is only typed again keeps it.
  await click("Both ways");
  await type("Angle", "");
  await type("Angle", "120");
  expect(isPressed("Both ways")).toBe(true);

  await type("Angle", "");
  await type("Count", "4");
  await type("Angle", "90");
  expect(isPressed("One way")).toBe(true);
  expect(shape()).toMatchObject({ shape: { count: 4, angle: 90 } });
  expect(shape()).not.toHaveProperty("shape.both_ways");
});

test("what can't be repeated is said, and a fillet has to come after", async () => {
  await start();
  await pickStep("soft");
  expect(notice()).toMatch(/fillet can't be repeated. Add it after the array/);
  await pickStep("plate");
  expect(notice()).toMatch(/makes the part itself/);
  expect(steps()).toHaveLength(7);
  await pickStep("peg");
  await pickStep("bolt");
  expect(notice()).toMatch(/another part|makes the part itself/);
  expect(useArray.getState().draft?.repeats).toEqual(["peg"]);
  await type("Count", "2.5");
  await press("Enter");
  expect(isArraying()).toBe(true);
});

test("copies are skipped and brought back, and an array can be changed", async () => {
  openForTest(withStep(row));
  await does(() => editArray("row"));
  expect(panel("Row")).not.toBeNull();
  await does(() => toggleCopy(2));
  expect(useArray.getState().draft?.skip).toEqual([2, 3]);
  await click("Bring copy 3 back");
  await type("Count", "6");
  await press("Enter");
  expect(last()).toEqual({
    ...row,
    shape: { kind: "line", count: 6, axis: "X", distance: "gap" },
    skip: [2],
  });

  await does(() => editArray("row"));
  await press("Escape");
  expect(isArraying()).toBe(false);
  expect(last()).toMatchObject({ skip: [2] });
});

test("undo takes back the making of it, and closes the panel", async () => {
  await start();
  await pickStep("peg");
  expect(steps()).toHaveLength(8);
  act(() => void undo());
  expect(isArraying()).toBe(false);
  expect(steps()).toEqual(base.documents[0]!.steps);
});

test("copies of whole parts are parts of their own, in the same step to undo", async () => {
  const copy = {
    id: "bolt-2",
    name: "Bolt 2",
    original: "bolt",
    array: "array-1",
    number: 2,
    after_part: "bolt",
    after_step: "array-1",
  };
  synced = [{ document: "d", removed: [], added: [copy] }];
  await start();
  await act(
    async () => void fireEvent.click(within(panel()!).getByRole("button", { name: "Parts" })),
  );
  await pickPart("bolt");
  await type("Count", "2");
  await vi.waitFor(() => {
    const [now] = usePreview.getState().preview?.file.documents ?? [];
    expect(now?.parts).toHaveLength(3);
    expect(now?.steps.find(({ id }) => id === "array-1")).toMatchObject({ shape: { count: 2 } });
  });
  await click("Close");
  expect(steps().slice(-2)).toMatchObject([
    { id: "array-1", kind: "array", parts: ["bolt"] },
    { id: "bolt-2", kind: "insert", part: "bolt-2", original: "bolt", array: "array-1", number: 2 },
  ]);
  expect(steps().at(-2)).not.toHaveProperty("part");
  expect(currentDocument()!.parts.map(({ id }) => id)).toEqual(["plate", "bolt", "bolt-2"]);
  act(() => void undo());
  act(() => void undo());
  expect(currentDocument()).toEqual(base.documents[0]);
});

test("a problem of the array is said in its panel, and it is not made", async () => {
  problems = [
    { where: "documents/d/steps/array-1/shape/count", message: "Too many copies.", choices: [] },
  ];
  await start();
  await pickStep("peg");
  expect((await screen.findAllByText("Too many copies.")).length).toBeGreaterThan(0);
  expect(steps()).toHaveLength(7);
});

const at = (id: string) => ({
  id,
  place: { moved: [Number(id) * 10, 0, 0] as [number, number, number] },
});

test("a fillet on the original says how many edges of copies it goes on", async () => {
  arrays = [{ id: "row", middle: [0, 0, 0], copies: ["2", "3", "4"].map(at) }];
  openForTest(withStep(row));
  const names = [
    "peg/l1 & peg/top",
    ...["2", "3", "4"].map((it) => `row/${it}(peg/l1) & row/${it}(peg/top)`),
  ];
  const plate = solidForTest("plate");
  const edges = names.map((name) => ({ ...plate.edges[0]!, name }));
  await does(() => useServer.setState({ solids: { ...solids(), parts: [{ ...plate, edges }] } }));
  await does(() => runCommand(commandOf("fillet")));
  await does(() => chooseEdge({ kind: "edge", part: "plate", name: names[0]! }));
  // The third is skipped.
  expect(await screen.findByText(/Also goes on 2 edges of copies/)).toBeTruthy();
  await does(() => chooseEdge({ kind: "edge", part: "plate", name: names[0]! }));
  await does(() => chooseEdge({ kind: "edge", part: "plate", name: names[1]! }));
  expect(screen.queryByText(/Also goes on/)).toBeNull();
});

const face = (name: string) => ({ kind: "face" as const, part: "plate", name });
const onRow = (name: string) => copyOf(face(name), "row", base.documents[0]);

test("a face says which copy it is on, also inside another name", () => {
  expect(onRow("row/3(peg/top)")).toBe(3);
  expect(onRow("soft/side(row/p2(peg/o1)+row/p2(peg/top))")).toBe("p2");
  expect(onRow("grid/2(row/4(peg/top))")).toBe(4);
  expect(onRow("arrow/3(peg/top)")).toBeUndefined();
  expect(onRow("peg/top")).toBeUndefined();
});

test("it is found by the words that people have for it", () => {
  for (const words of ["array", "pattern", "repeat", "circular"])
    expect(searchCommands(words).map(({ id }) => id)).toContain("array");
});
