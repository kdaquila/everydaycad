import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { searchCommands } from "@/commands/search";
import type { EcadFile, Fillet, Step } from "@/format";
import { usePreview } from "@/model/preview";
import { select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import type { Problem } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { changeIds, changeVariable, withNewIds } from "@/state/edits";
import { openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { chooseEdge, editBlend } from "./mode";
import { isBlending, useBlend } from "./state";

const TOP = "plate/l1 & plate/top";
const BOTTOM = "plate/l1 & plate/bottom";

const base: EcadFile = {
  version: 1,
  variables: [{ name: "soft", value: 1 }],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [
        { id: "plate", name: "Plate" },
        { id: "lid", name: "Lid" },
      ],
      steps: [
        {
          id: "outline",
          name: "Outline",
          kind: "sketch",
          on: "XY",
          points: [{ id: "p1", at: [0, 0] }],
          shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
          constraints: [],
          dimensions: [],
        },
        {
          id: "plate",
          name: "Slab",
          kind: "extrude",
          part: "plate",
          operation: "new",
          sketch: "outline",
          extent: { kind: "distance", distance: 10 },
        },
      ],
      joints: [],
    },
  ],
};
const rim: Fillet = {
  id: "rim",
  name: "Rim",
  kind: "fillet",
  part: "plate",
  note: "Soft to hold",
  groups: [
    { edges: [TOP], radius: 1 },
    { edges: [BOTTOM], radius: "soft / 2" },
  ],
};
const spot = (id: string, name: string, on: string): Step => ({
  id,
  name,
  kind: "point",
  place: { kind: "center", on },
});
const withStep = (...steps: Step[]): EcadFile => ({
  ...base,
  documents: base.documents.map((each) => ({ ...each, steps: [...each.steps, ...steps] })),
});
const solidsWith = (problems: Problem[] = []): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts: [solidForTest("plate"), solidForTest("lid")],
  sketches: [],
  problems,
});

let looked: EcadFile[];
let answer: Solids | string | null;

const panel = (name = "Fillet / Chamfer") => screen.queryByRole("form", { name });
const draft = () => useBlend.getState().draft!;
const steps = () => openFile()!.documents[0]!.steps;
const last = () => steps().at(-1);
const notice = () => useWindow.getState().notice;
const press = (key: string) => fireEvent.keyDown(document.body, { key });
const run = (id: Parameters<typeof commandOf>[0]) => act(() => runCommand(commandOf(id)));
const boxes = (name: string) =>
  screen.getAllByRole<HTMLInputElement>("textbox", { name: new RegExp(`^${name}`) });
const type = (name: string, value: string, at = 0) =>
  fireEvent.change(boxes(name)[at]!, { target: { value } });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const settle = () => act(() => new Promise((done) => setTimeout(done, 0)));
const edge = (name: string, part = "plate") => act(() => chooseEdge({ kind: "edge", part, name }));

function open(file: EcadFile, problems: Problem[] = []) {
  act(() => {
    openForTest(file);
    useServer.setState({ solids: solidsWith(problems) });
  });
}

const change = (file: EcadFile) => act(() => useServer.setState({ file }));

beforeEach(() => {
  useBlend.setState(useBlend.getInitialState(), true);
  usePreview.setState({ preview: undefined });
  useWindow.setState(startingWindow(1366));
  looked = [];
  answer = solidsWith();
  openForTest(base);
  useServer.setState({
    solids: solidsWith(),
    showPreview: (file) => {
      looked.push(file);
      return Promise.resolve(answer);
    },
  });
  render(<App />);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("F rounds the edges that are clicked, and shows it before it is saved", async () => {
  press("f");
  expect(panel()).not.toBeNull();
  expect(button("OK")).toHaveProperty("ariaDisabled", "true");
  expect(button("Click edges in the model")).toHaveProperty("ariaPressed", "true");
  expect(looked).toHaveLength(0);

  edge(TOP);
  type("Radius", "soft * 3");
  await settle();
  expect(openFile()).toBe(base);
  expect(usePreview.getState().preview?.step).toBe("fillet-1");
  expect(screen.getByText("Top of Slab")).not.toBeNull();

  fireEvent.click(button("OK"));
  expect(last()).toEqual({
    id: "fillet-1",
    name: "Fillet 1",
    kind: "fillet",
    part: "plate",
    groups: [{ edges: [TOP], radius: "soft * 3" }],
  });
  expect(isBlending()).toBe(false);
  expect(useSelection.getState().selected).toEqual([
    { kind: "step", part: "plate", name: "fillet-1" },
  ]);
  act(() => void undo());
  expect(openFile()).toEqual(base);
});

test("one tool does both, and is found by either name", () => {
  for (const typed of ["fillet", "chamfer"])
    expect(searchCommands(typed)[0]).toMatchObject({ id: "fillet", name: "Fillet / Chamfer" });
});

test("a chamfer starts with the edges that are selected", async () => {
  act(() => select({ kind: "edge", part: "plate", name: TOP }));
  run("fillet");
  fireEvent.click(button("Chamfer"));
  type("Distance", "1.5");
  press("Enter");
  expect(last()).toMatchObject({
    kind: "chamfer",
    name: "Chamfer 1",
    groups: [{ edges: [TOP], distance: 1.5 }],
  });
});

test("switching keeps the edges and their sizes, and the next one is a fillet again", () => {
  press("f");
  edge(TOP);
  type("Radius", "soft * 3");
  fireEvent.click(button("+ Another size"));
  edge(BOTTOM);
  fireEvent.click(button("Chamfer"));
  expect(button("Chamfer")).toHaveProperty("ariaPressed", "true");
  expect(boxes("Distance").map(({ value }) => value)).toEqual(["soft * 3", "soft * 3"]);
  press("Enter");
  expect(last()).toEqual({
    id: "chamfer-1",
    name: "Chamfer 1",
    kind: "chamfer",
    part: "plate",
    groups: [
      { edges: [TOP], distance: "soft * 3" },
      { edges: [BOTTOM], distance: "soft * 3" },
    ],
  });
  press("f");
  expect(button("Fillet")).toHaveProperty("ariaPressed", "true");
});

test("an old one can be switched, and keeps its id, note and own name", async () => {
  open(withStep(rim));
  act(() => editBlend("rim"));
  expect(button("Fillet")).toHaveProperty("ariaPressed", "true");
  fireEvent.click(button("Chamfer"));
  await settle();
  await settle();
  expect(usePreview.getState().preview?.step).toBe("rim");
  press("Escape");
  const { groups: _, ...others } = rim;
  expect(last()).toEqual({
    ...others,
    kind: "chamfer",
    groups: [
      { edges: [TOP], distance: 1 },
      { edges: [BOTTOM], distance: "soft / 2" },
    ],
  });
  act(() => editBlend("rim"));
  expect(button("Chamfer")).toHaveProperty("ariaPressed", "true");
  act(() => void undo());
  expect(button("Fillet")).toHaveProperty("ariaPressed", "true");
  expect(last()).toEqual(rim);
});

test("one that still has the name of its tool gets the other one", () => {
  open(withStep({ ...rim, name: "Fillet 3" }));
  act(() => editBlend("rim"));
  fireEvent.click(button("Chamfer"));
  press("Enter");
  expect(last()).toMatchObject({ id: "rim", name: "Chamfer 1", kind: "chamfer" });
});

test("switching stays when something else changes the step meanwhile", () => {
  open(withStep(rim));
  act(() => editBlend("rim"));
  fireEvent.click(button("Chamfer"));
  change(withStep({ ...rim, groups: [{ edges: [BOTTOM], radius: 3 }] }));
  expect(draft()).toMatchObject({ kind: "chamfer", groups: [{ edges: [BOTTOM], size: "3" }] });
});

test("switching says what sits on a face of it and can move", () => {
  const on = "rim/side(plate/l1+plate/top)";
  open(withStep(rim, spot("a", "Middle", on), spot("b", "Rest", "plate/top")));
  act(() => editBlend("rim"));
  expect(panel("Rim")?.textContent).not.toContain("can end up");
  fireEvent.click(button("Chamfer"));
  expect(panel("Rim")?.textContent).toContain("Middle sits on a face that this makes");
  expect(panel("Rim")?.textContent).not.toContain("Rest sits");
});

test("clicking an edge again leaves it out, also by an older name", () => {
  run("fillet");
  edge(TOP);
  edge("plate/top & plate/l1");
  expect(draft().groups).toEqual([{ edges: [], size: "2" }]);
  edge(BOTTOM);
  fireEvent.click(button(`Remove ${BOTTOM}`));
  expect(draft().groups).toEqual([{ edges: [], size: "2" }]);
});

test("several sizes, each with its own edges", () => {
  run("fillet");
  edge(TOP);
  fireEvent.click(button("+ Another size"));
  expect(boxes("Radius")).toHaveLength(2);
  edge(BOTTOM);
  type("Radius", "3", 1);
  expect(draft().groups).toEqual([
    { edges: [TOP], size: "2" },
    { edges: [BOTTOM], size: "3" },
  ]);
  edge(TOP); // Goes over to the size that is being picked for.
  press("Enter");
  expect(last()).toMatchObject({ groups: [{ edges: [BOTTOM, TOP], radius: 3 }] });
});

test("only edges of one part, that a name can tell apart", () => {
  run("fillet");
  act(() => chooseEdge({ kind: "face", part: "plate", name: "plate/top" }));
  expect(notice()).toBe("Click an edge to round it.");
  edge("plate/l1 & plate/top (1 of 2)");
  expect(notice()).toContain("looks just like this");
  edge(TOP);
  edge("lid/l1 & lid/top", "lid");
  expect(notice()).toBe("That is an edge of another part. This fillet is for Plate.");
  expect(draft().groups[0]!.edges).toEqual([TOP]);
});

test("Esc drops one without edges, and keeps one with edges", () => {
  run("fillet");
  press("Escape");
  expect(isBlending()).toBe(false);
  run("fillet");
  edge(TOP);
  press("Escape");
  expect(last()?.kind).toBe("fillet");
  run("fillet");
  edge(BOTTOM);
  fireEvent.click(button("Cancel"));
  expect(steps()).toHaveLength(3);
});

test("a size that can't be is said at its field", async () => {
  const where = "documents/d/steps/fillet-1/groups/item 1/radius";
  const message = `"${TOP}" can't be rounded by 90 mm. It works up to about 9.9 mm.`;
  run("fillet");
  type("Radius", "0");
  expect(screen.getByText("It has to be more than 0.")).not.toBeNull();
  answer = solidsWith([{ where, message }]);
  type("Radius", "90");
  edge(TOP);
  await settle();
  const field = boxes("Radius")[0]!;
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(field.getAttribute("aria-describedby")!)?.textContent).toBe(
    message,
  );
  press("Enter");
  expect(isBlending()).toBe(true);
  expect(notice()).toBe(message);
  expect(openFile()).toBe(base);
});

test("a problem goes to the right size when an empty one is before it", async () => {
  answer = solidsWith([
    { where: "documents/d/steps/fillet-1/groups/item 1/edges/item 1", message: "Smooth already" },
  ]);
  run("fillet");
  edge(TOP);
  fireEvent.click(button("+ Another size"));
  edge(BOTTOM);
  fireEvent.click(button(`Remove ${TOP}`));
  await settle();
  const [, second] = screen.getAllByRole("group", { name: /^Size/ });
  expect(second?.textContent).toContain("Smooth already");
});

test("changing one picks from what was there before it", async () => {
  open(withStep(rim));
  act(() => editBlend("rim"));
  await settle();
  await settle();
  expect(panel("Rim")).not.toBeNull();
  // First the solids from before, and then what the panel says.
  expect(looked[0]!.documents[0]!.steps.map(({ id }) => id)).toEqual(["outline", "plate"]);
  expect(usePreview.getState().preview?.step).toBe("rim");
  edge(BOTTOM);
  type("Radius", "4");
  press("Enter");
  expect(last()).toEqual({ ...rim, groups: [{ edges: [TOP, BOTTOM], radius: 4 }] });
});

test("nothing changes when nothing was changed", async () => {
  open(withStep(rim));
  const before = openFile();
  act(() => editBlend("rim"));
  await settle();
  press("Escape");
  expect(openFile()).toBe(before);
  act(() => editBlend("rim"));
  fireEvent.click(button("OK"));
  expect(openFile()).toEqual(before);
});

test("a lost edge is flagged, and can be picked again from the list or the view", async () => {
  const lost: Fillet = { ...rim, groups: [{ edges: [TOP, "plate/p9"], radius: 1 }] };
  const problems: Problem[] = [
    {
      where: "documents/d/steps/rim/groups/item 1/edges/item 2",
      message: 'There is no edge "plate/p9" at this point.',
      choices: [{ kind: "edge", part: "plate", name: BOTTOM }],
    },
  ];
  answer = solidsWith(problems);
  open(withStep(lost), problems);
  act(() => editBlend("rim"));
  expect(draft().replacing).toEqual({ group: 0, edge: 1 });
  await settle();
  await settle();
  expect(panel("Rim")?.textContent).toContain('There is no edge "plate/p9" at this point.');
  answer = solidsWith();
  const list = screen.getByRole("group", { name: "Edges to pick from" });
  fireEvent.click(list.querySelector("button")!);
  await settle();
  expect(draft().groups[0]!.edges).toEqual([TOP, BOTTOM]);
  press("Enter");
  expect(last()).toMatchObject({ groups: [{ edges: [TOP, BOTTOM], radius: 1 }] });
});

test("it follows a renamed variable, new ids and changes by others", () => {
  open(withStep(rim));
  act(() => editBlend("rim"));
  change(changeVariable(openFile()!, openFile()!.variables[0]!, { name: "round_by" }));
  expect(draft().groups[1]!.size).toBe("round_by / 2");

  const ids = [{ where: ["documents", "d", "steps", "plate"], id: "slab" }];
  act(() => useServer.setState({ file: changeIds(openFile()!, ids), newIds: ids }));
  expect(draft().groups[0]!.edges).toEqual(["slab/l1 & slab/top"]);

  // What a corner or a side is named after goes from old to new, as the engine does it.
  const shape = { where: ["documents", "d", "steps", "outline", "shapes", "l4"], id: "l10" };
  const name = "rim/corner(plate/l3+plate/l4+plate/top) & rim/side(plate/l4+plate/top)";
  const file = withStep(rim);
  expect(withNewIds({ on: name }, file.documents[0]!, [shape])).toEqual({
    on: "rim/corner(plate/l10+plate/l3+plate/top) & rim/side(plate/l10+plate/top)",
  });
  const onWidth = { on: "rim/side(plate/l4+plate/ledge(w1))" };
  expect(withNewIds(onWidth, file.documents[0]!, [shape])).toEqual({
    on: "rim/side(plate/l10+plate/ledge(w1))",
  });
  const turned = { on: "rim/side(plate/ledge(w1)+plate/l4)" };
  const last9 = { ...shape, id: "o9" };
  expect(withNewIds(turned, file.documents[0]!, [last9]).on).toBe(
    "rim/side(plate/ledge(w1)+plate/o9)",
  );

  const [document] = openFile()!.documents;
  const theirs = document!.steps.map((step) =>
    step.kind === "fillet" ? { ...step, groups: [rim.groups[0]] satisfies Fillet["groups"] } : step,
  );
  change({ ...openFile()!, documents: [{ ...document!, steps: theirs }] });
  expect(draft().groups).toEqual([{ edges: [TOP], size: "1" }]);
  change({ ...openFile()!, documents: [{ ...document!, steps: theirs.slice(0, 2) }] });
  expect(isBlending()).toBe(false);
});
