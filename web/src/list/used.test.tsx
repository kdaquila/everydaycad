import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { useDeleting } from "@/deleting/state";
import type { Combine, EcadDocument, EcadFile, Step } from "@/format";
import { select, useSelection } from "@/model/selection";
import { useServer } from "@/server/store";
import { openForTest } from "@/state/openForTest";
import { PartsList } from "@/window/PartsList";

import { nextProblem, onListKey } from "./actions";
import { rowsOf, stepKey } from "./rows";
import { useList } from "./state";

const sketch = (id: string, part?: string): Step => ({
  id: id.toLowerCase(),
  name: id,
  kind: "sketch",
  ...(part && { part }),
  on: "XY",
  points: [],
  shapes: [],
  constraints: [],
  dimensions: [],
});
const extrude = (id: string, part: string, from: string): Step => ({
  id: id.toLowerCase(),
  name: id,
  kind: "extrude",
  part,
  operation: "new",
  sketch: from.toLowerCase(),
  extent: { kind: "distance", distance: 10 },
});
const combine = (id: string, part: string, [first, ...rest]: string[], more = {}): Combine => ({
  id: id.toLowerCase(),
  name: id,
  kind: "combine",
  part,
  operation: "join",
  others: [{ part: first! }, ...rest.map((other) => ({ part: other }))],
  ...more,
});
const home: EcadDocument = {
  id: "d",
  name: "D",
  parts: ["Base", "Peg", "Pin", "Lid"].map((name) => ({ id: name.toLowerCase(), name })),
  steps: [
    sketch("Outline", "base"),
    extrude("Slab", "base", "Outline"),
    // In no part, and only the peg uses it.
    sketch("Ring"),
    extrude("Rod", "peg", "Ring"),
    extrude("Needle", "pin", "Gone"),
    combine("Inner", "peg", ["pin"]),
    combine("Outer", "base", ["peg"]),
    extrude("Rib", "base", "Outline"),
    extrude("Plate", "lid", "Gone"),
  ],
  joints: [],
};
const fileWith = (steps = home.steps): EcadFile => ({
  version: 2,
  variables: [],
  documents: [{ ...home, steps }],
});
const swap = (step: Step) => home.steps.map((each) => (each.id === step.id ? step : each));

/** The names from the top, each with a dot for every row around it. */
function outline(steps = home.steps) {
  const rows = rowsOf({ ...home, steps }).filter(({ key }) => /^(?:part|step|group) /.test(key));
  const depths = new Map<string, number>();
  const names = new Map(steps.map(({ id, name }) => [stepKey(id), name]));
  return rows.map(({ key, parent }) => {
    const depth = parent === undefined ? 0 : (depths.get(parent) ?? 0) + 1;
    depths.set(key, depth);
    return ".".repeat(depth) + (names.get(key) ?? key.split(" ").at(-1)!);
  });
}

beforeEach(() => {
  useDeleting.setState(useDeleting.getInitialState(), true);
  useList.setState(useList.getInitialState(), true);
  openForTest(fileWith());
  useServer.setState({
    solids: { name: "test.ecad.json", revision: "1", parts: [], sketches: [], problems: [] },
  });
  select(null);
  render(<PartsList />);
});
afterEach(cleanup);

const fold = (...keys: string[]) => act(() => useList.setState({ folded: new Set(keys) }));
const folded = () => [...useList.getState().folded];
const at = () => useSelection.getState().selected.map(({ name, part }) => name || part);
const press = (key: string) => act(() => void onListKey(key, true));
const row = (name: string) => screen.queryByRole("button", { name });

test("what a combine used up is inside it, with its sketches and its own combines", () => {
  expect(outline()).toEqual([
    "base",
    ".Outline",
    ".Slab",
    ".Outer",
    "..peg",
    "...Ring",
    "...Rod",
    "...Inner",
    "....pin",
    ".....Needle",
    ".Rib",
    "lid",
    ".Plate",
  ]);
  const pin = screen.getByRole("region", { name: "Pin, used by Inner" });
  expect(pin.parentElement).toBe(screen.getByRole("region", { name: "Peg, used by Outer" }));
  expect(pin.parentElement!.parentElement).toBe(screen.getByRole("region", { name: "Base" }));
});

test("a part that is kept, or isn't used any more, is one of its own", () => {
  const whole = ["peg", ".Ring", ".Rod", ".Inner", "..pin", "...Needle"];
  const base = ["base", ".Outline", ".Slab", ".Outer"];
  const rest = [".Rib", ...whole, "lid", ".Plate"];
  expect(outline(swap(combine("Outer", "base", ["peg"], { keep: true })))).toEqual([
    ...base,
    ...rest,
  ]);
  expect(outline(swap(combine("Outer", "base", ["lid"])))).toEqual([
    ...base,
    "..lid",
    "...Plate",
    ".Rib",
    ...whole,
  ]);
  expect(outline(home.steps.filter(({ id }) => id !== "outer"))).toEqual([
    ...base.slice(0, -1),
    ...rest,
  ]);
});

test("a combine lists all parts that it uses in its order, also in a group", () => {
  const both = swap(combine("Outer", "base", ["lid", "peg"], { group: "End" }));
  expect(outline(both).slice(3, 8)).toEqual([".End", "..Outer", "...lid", "....Plate", "...peg"]);
});

test("parts that use each other, in a file by hand, are all still in the list", () => {
  const around = [...home.steps, combine("Back", "pin", ["base"])];
  const parts = outline(around).filter((name) => /^\.*(?:base|peg|pin|lid)$/.test(name));
  expect(parts).toEqual(["base", "peg", "pin", "lid"]);
});

test("the arrow keys follow the order, and go out from the part to its combine", () => {
  fireEvent.click(row("Outer")!);
  press("ArrowDown");
  expect(at()).toEqual(["peg"]);
  press("ArrowLeft");
  expect(folded()).toEqual(["origin", "part peg"]);
  press("ArrowDown");
  expect(at()).toEqual(["rib"]);
  press("ArrowUp");
  press("ArrowLeft");
  expect(at()).toEqual(["outer"]);
});

test("a folded row stands out for what is deep inside it, and counts its problems", () => {
  const problems = [{ where: "documents/d/steps/needle", message: "No size." }];
  act(() => useServer.setState({ solids: { ...useServer.getState().solids!, problems } }));
  fold("part base");
  expect(screen.getByRole("button", { name: "Base" }).textContent).toBe("Base!");
  act(() => nextProblem());
  expect(folded()).toEqual([]);
  expect(useSelection.getState().selected[0]?.name).toBe("needle");
});

/** Gives these steps a problem, and no others. */
const show = (...ids: string[]) => {
  const problems = ids.map((id) => ({ where: `documents/d/steps/${id}`, message: "No size." }));
  act(() => useServer.setState({ solids: { ...useServer.getState().solids!, problems } }));
};

test("a new problem unfolds what hides it, once", () => {
  fold("part base", "part pin", "part lid");
  show("needle", "plate");
  // The lid isn't used by anything, so its row only has a mark, as always.
  expect(folded()).toEqual(["part lid"]);
  fold("part pin");
  show("needle");
  expect(folded()).toEqual(["part pin"]);
});

test("picking in the view and deleting unfold what hides it, and clicks in the list don't", () => {
  fold("part base", "part pin", "part lid");
  act(() => select({ kind: "face", part: "base", name: "needle/top" }));
  expect(folded()).toEqual(["part lid"]);
  // Any other part only stands out, as always.
  act(() => select({ kind: "face", part: "lid", name: "plate/top" }));
  expect(folded()).toEqual(["part lid"]);

  // Folding it again while that is selected lasts.
  act(() => select({ kind: "face", part: "base", name: "needle/top" }));
  fireEvent.click(screen.getByRole("button", { name: "Fold Pin" }));
  expect(row("Needle")).toBeNull();

  act(() => useDeleting.setState({ doomed: new Set(["needle"]) }));
  expect(row("Needle")).not.toBeNull();
});

test("a combine folds away what it used up, by its button and with the keys", () => {
  fireEvent.click(screen.getByRole("button", { name: "Fold Outer" }));
  expect(folded()).toEqual(["origin", "step outer"]);
  expect(["Peg", "Rod", "Needle"].map(row)).toEqual([null, null, null]);
  expect(row("Rib")).not.toBeNull();
  fireEvent.click(row("Outer")!);
  press("ArrowDown");
  expect(at()).toEqual(["rib"]);
  press("ArrowUp");
  press("ArrowRight");
  expect(row("Needle")).not.toBeNull();
  press("ArrowLeft");
  expect(row("Peg")).toBeNull();
});

test("the keyboard stays on a combine while it folds and unfolds", () => {
  fireEvent.click(row("Outer")!);
  row("Outer")!.focus();
  press("ArrowLeft");
  expect(document.activeElement).toBe(row("Outer"));
  press("ArrowRight");
  expect(document.activeElement).toBe(row("Outer"));
});

test("a combine that has nothing inside can't be folded", () => {
  act(() => openForTest(fileWith(swap(combine("Outer", "base", ["peg"], { keep: true })))));
  expect(screen.queryByRole("button", { name: "Fold Outer" })).toBeNull();
  // The other one still holds the pin.
  expect(screen.getByRole("button", { name: "Fold Inner" })).not.toBeNull();
});

/** Whether the row stands out for something that isn't itself. */
const isLit = (name: string) =>
  row(name)!
    .closest(String.raw`.group\/row`)!
    .classList.contains("bg-raised");

test("a folded combine counts the problems inside, and stands out for what is selected there", () => {
  show("needle", "rod");
  expect(row("Outer")!.textContent).toBe("Outer");
  fold("step outer");
  expect(row("Outer")!.textContent).toBe("Outer2");
  const { solids } = useServer.getState();
  const problems = [...solids!.problems, { where: "parts/pin", message: "It can't be drawn." }];
  act(() => useServer.setState({ solids: { ...solids!, problems } }));
  // A new one unfolds it, so that it can be seen.
  expect(row("Pin")).toBeNull();
  expect(screen.getByRole("button", { name: /^Pin/ })).not.toBeNull();
  fold("step outer");
  expect(row("Outer")!.textContent).toBe("Outer3");

  expect(isLit("Outer")).toBe(false);
  act(() => select({ kind: "part", part: "pin", name: "" }));
  fold("step outer");
  expect(isLit("Outer")).toBe(true);
  fold();
  expect(isLit("Outer")).toBe(false);
});

test("a folded combine unfolds for a pick in the view, a new problem and a delete", () => {
  fold("step outer");
  act(() => select({ kind: "face", part: "base", name: "needle/top" }));
  expect(folded()).toEqual([]);
  fold("step outer", "step inner");
  show("needle");
  expect(folded()).toEqual([]);
  fold("step outer", "step inner");
  act(() => useDeleting.setState({ doomed: new Set(["needle"]) }));
  expect(folded()).toEqual([]);
});

const startOf = (inside: Element | null) =>
  inside!.closest<HTMLElement>("[style]")!.style.paddingLeft;
/** How much room a row leaves for the button that folds, in pixels. */
const roomOf = (name: string) => Number(/(\d+)px \+/.exec(startOf(row(name)))![1]);
const rooms = (...names: string[]) => names.map(roomOf);

test("if one row of a list can fold, all rows of that list leave room for the button", () => {
  expect(rooms("Outline", "Slab", "Outer", "Rib")).toEqual([14, 14, 14, 14]);
  expect(rooms("Ring", "Rod", "Inner")).toEqual([14, 14, 14]);
  // Nothing in these can fold.
  expect(rooms("Needle", "Plate")).toEqual([0, 0]);

  const steps = home.steps
    .filter(({ id }) => id !== "inner" && id !== "outer")
    .map((step) => (step.id === "rib" ? { ...step, group: "End" } : step));
  const shelf: Step = {
    id: "shelf",
    name: "Shelf",
    kind: "plane",
    place: { kind: "lean", on: "XY" },
  };
  act(() => openForTest(fileWith([...steps, shelf])));
  expect(rooms("Outline", "Slab", "End", "Rib")).toEqual([14, 14, 14, 0]);
  expect(rooms("Ring", "Rod")).toEqual([0, 0]);
  // Beside Origin.
  expect(rooms("Origin", "Shelf")).toEqual([14, 14]);
});

test("the field to rename and No steps yet start where the icon of the row does", () => {
  for (const name of ["Slab", "Needle", "Outer"]) {
    const was = startOf(row(name));
    act(() => useList.setState({ renaming: `step ${name.toLowerCase()}` }));
    expect(startOf(screen.getByLabelText(`New name for ${name}`))).toBe(was);
    act(() => useList.setState({ renaming: undefined }));
  }
  act(() => openForTest(fileWith(home.steps.filter(({ id }) => id !== "plate"))));
  const lid = within(screen.getByRole("region", { name: "Lid" }));
  expect(roomOf("Lid")).toBe(14);
  expect(startOf(lid.getByText("No steps yet"))).toContain("52px +");
});

test("a click on a folded group in a used part selects its steps and leaves it folded", () => {
  const steps = home.steps.map((step) => (step.id === "needle" ? { ...step, group: "Tip" } : step));
  act(() => openForTest(fileWith(steps)));
  fold("group pin Tip");
  fireEvent.click(row("Tip")!);
  expect(useSelection.getState().selected).toHaveLength(1);
  fireEvent.click(row("Lid")!, { shiftKey: true });
  expect(useSelection.getState().selected).toHaveLength(2);
  expect(folded()).toEqual(["group pin Tip"]);
});
