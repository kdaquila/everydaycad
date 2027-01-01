import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { rowForTest } from "@/list/rowForTest";
import { App } from "@/App";
import { hideAreas } from "@/area/mode";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile, Extrude, Position, Sketch, Step } from "@/format";
import { shownParts } from "@/model/open";
import { usePreview } from "@/model/preview";
import { select, useSelection } from "@/model/selection";
import { meshForTest, solidForTest } from "@/model/solidForTest";
import type { AreaShape, Problem } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { ORIGIN_PLANES, toPixel } from "@/sketch/plane";
import { editSketch } from "@/sketch/mode";
import { sayWhatLost, whatLostBy } from "@/sketch/shown";
import { useSketch } from "@/sketch/state";
import { changeIds, changeVariable } from "@/state/edits";
import { changeSketch, currentDocument, openFile, setMaterial, sketchIn, undo } from "@/state/file";
import { lookOf } from "@/state/materials";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { HOME } from "@/view/orbit";
import { useView } from "@/view/view";

import { alongLine, arrowOf, draggedTo } from "./arrow";
import { choose, chooseShown, chooseSketch } from "./mode";
import { useAimed } from "./pickSketch";
import { type Draft, isExtruding, useExtrude } from "./state";

/* A plate, a sketch on its top, and one on a plane that isn't in a part. */

const sketch = (id: string, name: string, on: string, part?: string): Sketch => ({
  id,
  name,
  kind: "sketch",
  ...(part && { part }),
  on,
  points: [{ id: "p1", at: [0, 0] }],
  shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
  constraints: [],
  dimensions: [],
});
const plate: Extrude = {
  id: "plate",
  name: "Plate push",
  kind: "extrude",
  part: "plate",
  operation: "new",
  sketch: "outline",
  extent: { kind: "distance", distance: 3 },
};
const base: EcadFile = {
  version: 2,
  variables: [{ name: "height", value: 25 }],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [{ id: "plate", name: "Plate" }],
      steps: [
        sketch("outline", "Outline", "XY", "plate"),
        plate,
        sketch("boss", "Boss", "plate/top", "plate"),
        sketch("loose", "Loose", "XY"),
      ],
      joints: [],
    },
  ],
};
const withStep = (step: Extrude): EcadFile => ({
  ...base,
  documents: base.documents.map((each) => ({ ...each, steps: [...each.steps, step] })),
});
const cut: Extrude = {
  id: "cut",
  name: "Slot",
  kind: "extrude",
  part: "plate",
  operation: "cut",
  sketch: "boss",
  extent: { kind: "face", face: "plate/bottom" },
  reverse: true,
};

const area: AreaShape = {
  around: ["o1"],
  size: 78.539816,
  // Roughly, and not up to 5, as when a line ends on the circle.
  outlines: [
    [
      [-4.9, -4.9],
      [4.9, -4.9],
      [4.9, 4.9],
      [-4.9, 4.9],
    ],
  ],
  is_in_whole: true,
};
const solidsWith = (problems: Problem[] = []): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts: [],
  sketches: ["outline", "boss", "loose"].map((id) => ({
    id,
    plane: { at: [id === "loose" ? 40 : 0, 0, id === "boss" ? 3 : 0], x: [1, 0, 0], y: [0, 1, 0] },
    outline: [],
    points: {},
    radii: {},
    outside: {},
    areas: [area],
  })),
  problems,
});

/** What the engine was asked to look at, and what it answers. */
let looked: EcadFile[];
let answer: Solids | string | null;

const panel = () => screen.queryByRole("form", { name: "Extrude" });
const panelOf = () => document.querySelector("form")!;
const draft = () => useExtrude.getState().draft!;
const steps = () => openFile()!.documents[0]!.steps;
const last = () => steps().at(-1);
const notice = () => useWindow.getState().notice;
const press = (key: string) => fireEvent.keyDown(document.body, { key });
const run = (id: Parameters<typeof commandOf>[0]) => act(() => runCommand(commandOf(id)));
const box = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name: new RegExp(`^${name}`) });
const type = (name: string, value: string) => fireEvent.input(box(name), { target: { value } });
const pick = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
/** What the panel says that the engine found. */
const said = () => panelOf().querySelector("output")!.textContent;
const settle = () => act(() => new Promise((done) => setTimeout(done, 0)));
const pickStep = (name: string) => act(() => select({ kind: "step", part: "plate", name }));
const face = (name: string) => act(() => chooseShown({ kind: "face", part: "plate", name }));
const view = () => screen.getByRole("region", { name: "3D view" });

function open(file = base, problems: Problem[] = []) {
  act(() => {
    openForTest(file);
    useServer.setState({
      solids: solidsWith(problems),
      showPreview: (asked) => {
        looked.push(asked);
        return Promise.resolve(answer);
      },
    });
  });
}
function start(id = "boss") {
  pickStep(id);
  run("extrude");
}

beforeEach(() => {
  looked = [];
  answer = solidsWith();
  useSketch.setState(useSketch.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  useView.setState({ pose: HOME, orthographic: false, facing: false, aspect: 800 / 600 });
  open();
  render(<App />);
  Element.prototype.setPointerCapture = () => {};
  vi.spyOn(view(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
});
afterEach(() => {
  act(() => {
    useExtrude.setState({ draft: undefined });
    hideAreas();
  });
  cleanup();
});

test("a sketch on a part adds to it, with a formula, as one step to undo", async () => {
  start();
  expect(draft()).toMatchObject({ sketch: "boss", operation: "add", part: "plate" });
  type("Distance", "height / 2");
  await settle();
  expect(looked.at(-1)?.documents[0]?.steps).toHaveLength(5);
  expect(steps()).toHaveLength(4); // What is typed waits for a pause.
  press("Enter");
  expect(panel()).toBeNull();
  expect(last()).toEqual({
    id: "extrude-1",
    name: "Extrude 1",
    kind: "extrude",
    part: "plate",
    operation: "add",
    sketch: "boss",
    extent: { kind: "distance", distance: "height / 2" },
  });
  expect(useSelection.getState().selected).toMatchObject([{ kind: "step", name: "extrude-1" }]);
  act(() => void undo());
  expect(openFile()).toEqual(base);
});

test("a loose sketch makes a part, and is offered for that part from then on", () => {
  start("loose");
  expect(draft().operation).toBe("new");
  press("Enter");
  expect(openFile()!.documents[0]!.parts).toEqual([
    { id: "plate", name: "Plate" },
    { id: "part-1", name: "Part 1", material: "plain" },
  ]);
  expect(last()).toMatchObject({ operation: "new", part: "part-1", sketch: "loose" });
  // It goes along with that part while no other one uses it, so the file needn't say so.
  expect(steps()[3]).toMatchObject({ id: "loose" });
  expect(steps()[3]).not.toHaveProperty("part");
  start("loose");
  expect(draft()).toMatchObject({ operation: "add", part: "part-1" });
});

test("a cut from a face goes into the part, and through everything only when it cuts", () => {
  start();
  expect(screen.queryByRole("option", { name: "Through all" })).toBeNull();
  fireEvent.click(button("Cut"));
  pick("Goes", "all");
  press("Enter");
  expect(last()).toMatchObject({
    name: "Extrude 1",
    operation: "cut",
    reverse: true,
    extent: { kind: "all" },
  });
});

test("steps count on together", () => {
  open(withStep({ ...cut, id: "extrude-1", name: "Extrude 1", operation: "add" }));
  start();
  fireEvent.click(button("Cut"));
  press("Enter");
  expect(last()).toMatchObject({ id: "extrude-2", name: "Extrude 2", operation: "cut" });
});

test.each(["Cut 1", "Extrude 1"])("%s keeps its name when it changes to Add", (name) => {
  open(withStep({ ...cut, name }));
  pickStep("cut");
  run("editExtrude");
  fireEvent.click(button("Add"));
  press("Enter");
  expect(last()).toMatchObject({ id: "cut", name, operation: "add" });
});

test("going back to Add drops what only a cut can do", () => {
  start();
  fireEvent.click(button("Cut"));
  pick("Goes", "all");
  fireEvent.click(button("Add"));
  expect(draft()).toMatchObject({ goes: "distance", reverse: false });
});

test("More has the other side, the opposite way and the lines", () => {
  start();
  expect(screen.queryByRole("textbox", { name: "Also back" })).toBeNull();
  fireEvent.click(button("More"));
  type("Also back", "2");
  fireEvent.click(screen.getByRole("checkbox", { name: "Go the opposite way" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Keep the lines where it joins" }));
  press("Enter");
  expect(last()).toMatchObject({
    reverse: true,
    keep_lines: true,
    extent: { distance: 10, back: 2 },
  });
});

const group = (name: string) => screen.getByRole("group", { name });
const inGroup = (name: string, field: string) =>
  within(group(name)).getByRole<HTMLInputElement>("textbox", { name: new RegExp(`^${field}`) });
/** A field of a width, by its number. */
const ofWidth = (number: number, name: string) => inGroup(`Width ${number}`, name);
const typeIn = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });

test("a counterbore: a cut through all, with one width by its diameter", async () => {
  start();
  expect(screen.queryByRole("button", { name: "Add a width" })).toBeNull(); // Only under More.
  fireEvent.click(button("Cut"));
  pick("Goes", "all");
  fireEvent.click(button("More"));
  fireEvent.click(button("Add a width"));
  expect(ofWidth(1, "Diameter").value).toBe("14"); // 4 more than the circle
  typeIn(ofWidth(1, "Diameter"), "height / 2");
  typeIn(ofWidth(1, "Depth"), "6");
  await settle();
  const widths = [{ id: "w1", depth: 6, diameter: "height / 2" }];
  expect(looked.at(-1)?.documents[0]?.steps.at(-1)).toMatchObject({ widths });
  press("Enter");
  expect(last()).toMatchObject({ extent: { kind: "all" }, widths });
  expect(last()).not.toHaveProperty("taper");
});

test("a countersink needs no depth, as its taper says when it is done", () => {
  start();
  fireEvent.click(button("Cut"));
  fireEvent.click(button("More"));
  fireEvent.click(button("Add a width"));
  typeIn(ofWidth(1, "Depth"), "");
  expect(panelOf().textContent).toContain("Type how deep it is, or give it a taper.");
  typeIn(ofWidth(1, "Taper"), "45");
  press("Enter");
  expect(last()).toMatchObject({ widths: [{ id: "w1", diameter: 14, taper: 45 }] });
});

test("other outlines are moved out, which the panel explains", () => {
  const boss = { ...sketch("boss", "Boss", "plate/top", "plate"), shapes: [] };
  const [document] = base.documents;
  const swap = (step: Step) => (step.id === "boss" ? boss : step);
  open({ ...base, documents: [{ ...document!, steps: document!.steps.map(swap) }] });
  start();
  fireEvent.click(button("More"));
  type("Taper", "3");
  fireEvent.click(button("Add a width"));
  expect(panelOf().textContent).toContain("Holes in it do the opposite.");
  typeIn(ofWidth(1, "Out by"), "-1");
  fireEvent.click(button("Add a width"));
  fireEvent.click(button("Remove width 1"));
  press("Enter");
  expect(last()).toMatchObject({ taper: 3, widths: [{ id: "w2", depth: 3, out: 2 }] });
});

test("a step with widths opens with them, and changes only what was changed", () => {
  const shaped: Extrude = {
    ...plate,
    taper: "height / 5",
    widths: [
      { id: "w4", depth: 1, out: 2, taper: -3 },
      { id: "w1", depth: 1 },
    ],
  };
  const [document] = base.documents;
  const swap = (step: Step) => (step.id === "plate" ? shaped : step);
  const file = { ...base, documents: [{ ...document!, steps: document!.steps.map(swap) }] };
  open(file);
  pickStep("plate");
  run("editExtrude");
  expect(ofWidth(1, "Taper").value).toBe("-3"); // More is open already.
  type("Distance", "4");
  const [variable] = file.variables;
  act(() => useServer.setState({ file: changeVariable(file, variable!, { name: "tall" }) }));
  press("Enter");
  expect(steps()[1]).toEqual({
    ...shaped,
    extent: { kind: "distance", distance: 4 },
    taper: "tall / 5",
  });

  open(file);
  pickStep("plate");
  run("editExtrude");
  type("Distance", "4");
  fireEvent.click(button("Remove width 1"));
  fireEvent.click(button("Remove width 1"));
  type("Taper", "0");
  press("Enter");
  expect(steps()[1]).toEqual({ ...plate, extent: { kind: "distance", distance: 4 } });
});

test("with widths, what goes on as drawn is the last of the pieces", () => {
  start();
  fireEvent.click(button("More"));
  type("Taper", "3");
  expect(screen.queryByRole("group", { name: "As drawn" })).toBeNull();
  fireEvent.click(button("Add a width"));
  fireEvent.click(button("Add a width"));
  const [first, second, add, rest] = [
    group("Width 1"),
    group("Width 2"),
    button("Add a width"),
    group("As drawn"),
  ];
  const all = [...panelOf().querySelectorAll("fieldset, button, input")];
  const order = [first, second, add, rest].map((each) => all.indexOf(each));
  expect(order).toEqual(order.toSorted((a, b) => a - b));
  const fields = within(panelOf()).getAllByRole("textbox", { name: /^Taper/ });
  expect(fields).toHaveLength(3); // None for the whole extrude.
  expect(inGroup("As drawn", "Taper").value).toBe("3");

  expect(rest.textContent).not.toContain("on the back too");
  type("Also back", "2");
  expect(rest.textContent).toContain("This taper is on the back too.");

  typeIn(inGroup("As drawn", "Taper"), "4");
  fireEvent.click(button("Remove width 1"));
  fireEvent.click(button("Remove width 1"));
  expect(box("Taper").value).toBe("4");
  press("Enter");
  expect(last()).toMatchObject({ taper: 4 });
});

test("an end size instead of a taper, one at a time", () => {
  start();
  fireEvent.click(button("More"));
  expect(button("Taper").getAttribute("aria-pressed")).toBe("true"); // As a new one starts.
  type("Taper", "3");
  fireEvent.click(button("End size"));
  expect(screen.queryByRole("textbox", { name: /^Taper/ })).toBeNull();
  expect(box("End size").value).toBe("90");
  expect(panelOf().textContent).toContain("holes in it get smaller or bigger along with it");
  type("End size", "0");
  expect(box("End size").getAttribute("aria-invalid")).toBe("true");
  type("End size", "height * 4");
  type("Also back", "2");
  expect(panelOf().textContent).toContain("Both ends have this size.");
  pick("Goes", "next");
  expect(panelOf().textContent).toContain("at the farthest place of its end");
  pick("Goes", "distance");
  press("Enter");
  expect(last()).toMatchObject({ end_size: "height * 4" });
  expect(last()).not.toHaveProperty("taper");
  expect(last()).not.toHaveProperty("about");

  open(openFile()!);
  pickStep("extrude-1");
  run("editExtrude");
  expect(box("End size").value).toBe("height * 4");
  fireEvent.click(button("Taper"));
  expect(screen.queryByRole("textbox", { name: /^End size/ })).toBeNull();
  expect(box("Taper").value).toBe("");
  type("Taper", "2");
  press("Enter");
  expect(last()).toMatchObject({ taper: 2 });
  expect(last()).not.toHaveProperty("end_size");
});

test("it scales about a point that is clicked, which goes along with the end size", () => {
  start();
  fireEvent.click(button("More"));
  fireEvent.click(button("End size"));
  const about = () => button(/^About/);
  expect(about().textContent).toBe("The middle");
  fireEvent.click(about());
  expect(draft().isPickingAbout).toBe(true);
  expect(about().textContent).toBe("Click a point");
  fireEvent.click(button("More"));
  expect(draft().isPickingAbout).toBe(false);
  fireEvent.click(button("More"));
  act(() => choose({ about: "boss/p1", isPickingAbout: false }));
  expect(about().textContent).toBe("Center in Boss");
  press("Enter");
  expect(last()).toMatchObject({ end_size: 90, about: "boss/p1" });

  open(openFile()!);
  pickStep("extrude-1");
  run("editExtrude");
  expect(about().textContent).toBe("Center in Boss");
  fireEvent.click(button("Back to the middle"));
  press("Enter");
  expect(last()).toMatchObject({ end_size: 90 });
  expect(last()).not.toHaveProperty("about");
});

test("what the engine finds wrong with the end size is said at its field", async () => {
  const where = "documents/d/steps/extrude-1/end_size";
  answer = solidsWith([{ where, message: "It closes up." }]);
  start();
  fireEvent.click(button("More"));
  fireEvent.click(button("End size"));
  await settle();
  expect(said()).toBe("");
  expect(box("End size").getAttribute("aria-invalid")).toBe("true");
  expect(panelOf().textContent).toContain("It closes up.");
});

const depth = () => group("As drawn").querySelector("label")!.textContent;

test("as drawn shows how deep the widths leave it", async () => {
  const { askSketch } = useServer.getState();
  useServer.setState({
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only this question is asked.
    askSketch: ((_: string, { formulas }: { formulas: string[] }) =>
      Promise.resolve({
        results: formulas.map((formula) => ({ value: formula === "height" ? 25 : undefined })),
      })) as unknown as ReturnType<typeof useServer.getState>["askSketch"],
  });
  start();
  fireEvent.click(button("Cut"));
  fireEvent.click(button("More"));
  fireEvent.click(button("Add a width"));
  expect(depth()).toBe("Depth7 mm"); // Of 10, with 3 for the width.
  fireEvent.click(button("Add a width"));
  expect(depth()).toBe("Depth4 mm");
  typeIn(ofWidth(1, "Depth"), "7");
  expect(depth()).toBe("DepthNothing left");
  // The second is 14 wide and the first 18, so 45 degrees take 2 mm to get there.
  typeIn(ofWidth(1, "Depth"), "");
  expect(depth()).toBe("DepthWhat is left");
  typeIn(ofWidth(1, "Diameter"), "18");
  typeIn(ofWidth(1, "Taper"), "45");
  expect(depth()).toBe("Depth5 mm");
  type("Distance", "height");
  await settle();
  expect(depth()).toBe("Depth20 mm");
  pick("Goes", "next");
  expect(depth()).toBe("DepthUp to the next face");
  pick("Goes", "all");
  expect(depth()).toBe("DepthThrough all");
  act(() => useServer.setState({ askSketch }));
});

test("what is wrong with a width is said at its field", async () => {
  const where = "documents/d/steps/extrude-1/widths/w1/diameter";
  answer = solidsWith([{ where, message: "It closes up." }]);
  start();
  fireEvent.click(button("More"));
  fireEvent.click(button("Add a width"));
  await settle();
  expect(said()).toBe("");
  expect(ofWidth(1, "Diameter").getAttribute("aria-invalid")).toBe("true");
  expect(panelOf().textContent).toContain("It closes up.");
  expect(steps()).toHaveLength(4);
  typeIn(inGroup("As drawn", "Taper"), "95");
  expect(panelOf().textContent).toContain("It can be 89 at most.");
});

test("up to a face that is clicked, which has to be there before the step", () => {
  start();
  pick("Goes", "face");
  expect(panelOf().textContent).toContain("Pick the face that it goes up to.");
  face("plate/bottom");
  expect(draft()).toMatchObject({ target: "plate/bottom", isPickingTarget: false });
  press("Enter");
  expect(last()).toMatchObject({ extent: { kind: "face", face: "plate/bottom" } });

  pickStep("plate");
  run("editExtrude");
  pick("Goes", "face");
  face("extrude-1/top");
  expect(notice()).toContain("made by this step or a later one");
  expect(draft().target).toBeUndefined();
});

test("a face that can't be told from another isn't taken", () => {
  start();
  pick("Goes", "face");
  face("plate/o1 (1 of 2)");
  expect(draft().target).toBeUndefined();
  expect(notice()).toContain("looks just like this");
});

test("a lost face can be picked again, from the list as well", async () => {
  const where = "documents/d/steps/cut/extent/face";
  const choices = [{ kind: "face", part: "plate", name: "plate/top" }] as const;
  open(withStep(cut), [{ where, message: "There's no plate/bottom.", choices: [...choices] }]);
  fireEvent.click(button(/^Pick again/));
  expect(draft()).toMatchObject({ id: "cut", lost: "plate/bottom", isPickingTarget: true });
  expect(
    screen.getByText(/Bottom of Plate push, which it went up to, isn't there any more/),
  ).toBeTruthy();
  await settle();
  // To pick from, the view shows the parts as they were before the step.
  expect(looked.at(-1)?.documents[0]?.steps.map(({ id }) => id)).not.toContain("cut");
  fireEvent.click(screen.getByRole("radio", { name: "Top of Plate push" }));
  press("Enter");
  expect(last()).toMatchObject({ id: "cut", extent: { kind: "face", face: "plate/top" } });
});

test("what the engine finds wrong is said, and not saved", async () => {
  answer = solidsWith([{ where: "documents/d/steps/extrude-1", message: "It misses the part." }]);
  start();
  await settle();
  expect(said()).toBe("It misses the part.");
  expect(steps()).toHaveLength(4);
  answer = solidsWith();
  type("Distance", "12");
  await settle();
  expect(said()).toBe("");
  press("Enter");
  expect(steps()).toHaveLength(5);
});

test("it warns about later steps that would stop working, but not about old problems", async () => {
  const old = { where: "documents/d/steps/loose/on", message: "Old." };
  open(withStep(cut), [old]);
  answer = solidsWith([old, { where: "documents/d/steps/cut", message: "It cuts nothing." }]);
  pickStep("plate");
  run("editExtrude");
  type("Distance", "1");
  await settle();
  expect(said()).toBe("Slot won't work after this. It cuts nothing.");
  press("Enter"); // Only a warning.
  expect(steps()[1]).toMatchObject({ extent: { distance: 1 } });
});

test("the preview stays until what was saved is built", async () => {
  start();
  await settle();
  const shown = usePreview.getState().preview;
  expect(shown?.step).toBe("extrude-1");
  press("Enter");
  expect(usePreview.getState().preview?.solids).toBe(shown?.solids);
  act(() => useServer.setState({ solids: solidsWith(), saved: true }));
  expect(usePreview.getState().preview).toBeUndefined();

  start();
  await settle();
  expect(usePreview.getState().preview).toBeDefined();
  fireEvent.click(button("Close")); // It is in the file by now, so this takes nothing back.
  expect(steps()).toHaveLength(6);
});

test("a step opens with everything that it has, and closing it changes nothing", () => {
  const full: Extrude = {
    ...cut,
    operation: "add",
    extent: { kind: "distance", distance: "height", back: 1 },
    keep_lines: true,
  };
  const file = withStep(full);
  open(file);
  fireEvent.doubleClick(rowForTest("steps", "Slot"));
  expect(screen.getByRole("form", { name: "Slot" })).toBeTruthy();
  expect(box("Distance").value).toBe("height");
  expect(box("Also back").value).toBe("1");
  press("Enter");
  expect(openFile()).toBe(file);
  expect(isExtruding()).toBe(false);
});

test("what makes a part has to stay that", () => {
  pickStep("plate");
  run("editExtrude");
  fireEvent.click(button("Cut"));
  expect(notice()).toBe("This is what makes Plate, so it has to stay a new part.");
  expect(draft().operation).toBe("new");
});

test("sizes that make nothing say so", () => {
  start();
  for (const [typed, problem] of [
    ["0", "It has to be more than 0."],
    ["-3", "It has to be more than 0."],
  ] as const) {
    type("Distance", typed);
    expect(panelOf().textContent).toContain(problem);
  }
  press("Escape");
  expect(steps()).toHaveLength(4);
});

test("Esc only closes the panel, before the engine has answered too", () => {
  start();
  type("Distance", "4");
  press("Escape");
  expect(last()).toMatchObject({ extent: { distance: 4 } });
});

test("a sketch is picked by clicking an area of it", () => {
  run("extrude");
  expect(draft().sketch).toBeUndefined();
  const at: Position = [2, 2];
  const plane = { ...ORIGIN_PLANES.XY!, at: new Vector3(40, 0, 0) };
  const { x, y } = toPixel(plane, at, lensOf(view()));
  fireEvent.click(view(), { clientX: x, clientY: y, detail: 1 });
  expect(draft()).toMatchObject({ sketch: "loose", operation: "new" });
});

test("changes from outside are taken over, except for what was changed here", () => {
  open(withStep({ ...cut, extent: { kind: "distance", distance: 2 } }));
  pickStep("cut");
  run("editExtrude");
  type("Distance", "height");
  const theirs = withStep({ ...cut, extent: { kind: "distance", distance: 7, back: 4 } });
  act(() => useServer.setState({ file: theirs }));
  expect(draft()).toMatchObject({ distance: "height", back: "4" });
  const [height] = theirs.variables;
  act(() => useServer.setState({ file: changeVariable(theirs, height!, { name: "tall" }) }));
  act(() => useServer.setState({ file: base }));
  expect(isExtruding()).toBe(false);
});

test("it goes on under new ids", () => {
  open(withStep(cut));
  pickStep("cut");
  run("editExtrude");
  const ids = [
    { where: ["documents", "d", "steps", "cut"], id: "cut-2" },
    { where: ["documents", "d", "steps", "plate"], id: "plate-2" },
  ];
  act(() => useServer.setState({ file: changeIds(openFile()!, ids), newIds: ids }));
  expect(draft()).toMatchObject({ id: "cut-2", target: "plate-2/bottom" });
});

test("the arrow is at the end of the solid, and only for a plain distance", () => {
  start();
  const arrow = arrowOf(draft(), 100)!;
  expect(arrow.start.toArray()).toEqual([0, 0, 13]);
  expect(arrow.tip.z).toBeGreaterThan(13);
  const other = (change: Partial<Draft>) => arrowOf({ ...draft(), ...change }, 100);
  expect(other({ reverse: true })?.start.z).toBe(-7);
  expect(other({ distance: "height" })).toBeUndefined();
  expect(other({ goes: "next" })).toBeUndefined();
});

test("how far a drag goes, and what it is rounded to", () => {
  const [from, up] = [new Vector3(0, 0, 0), new Vector3(0, 0, 1)];
  const ray = { from: new Vector3(10, 0, 4), way: new Vector3(-1, 0, 0) };
  expect(alongLine(from, up, ray)).toBeCloseTo(4);
  expect(alongLine(from, up, { ...ray, way: up })).toBeUndefined();
  expect(draggedTo(4.4, true)).toBe(4);
  expect(draggedTo(4.4567, false)).toBe(4.46);
});

test("dragging the arrow changes the distance, without turning the view or saving", () => {
  start();
  const pixel = (z: number) => {
    const { camera, width, height } = lensOf(view());
    const spot = new Vector3(0, 0, z).project(camera);
    return { clientX: ((spot.x + 1) / 2) * width, clientY: ((1 - spot.y) / 2) * height };
  };
  const { pose } = useView.getState();
  const { start: end } = arrowOf(draft(), pose.distance)!;
  fireEvent.pointerDown(view(), { ...pixel(end.z + 1), button: 0, buttons: 1 });
  fireEvent.pointerMove(view(), { ...pixel(end.z + 9), buttons: 1 });
  expect(box("Distance").value).toBe("18");
  fireEvent.pointerMove(view(), { ...pixel(end.z - 24), buttons: 1 });
  expect(draft()).toMatchObject({ distance: "15", reverse: true });
  fireEvent.pointerUp(view(), { ...pixel(end.z - 24), button: 0 });
  expect(useView.getState().pose).toEqual(pose);
  expect(steps()).toHaveLength(4);
});

/* While a sketch is open, an agent can make something from what was just drawn in it. */
const push = (change: Partial<Extrude>): Extrude => ({
  ...cut,
  id: "push",
  name: "Push",
  operation: "add",
  extent: { kind: "distance", distance: 2 },
  ...change,
});
/** What is said to be lost without the last line of a sketch. */
function withoutLast(id: string) {
  const was = sketchIn(currentDocument(), id)!;
  return whatLostBy({ ...was, shapes: was.shapes.slice(0, -1) }, was, currentDocument());
}

test.each([
  ["an area of it", [push({ areas: [{ around: ["o1", "-o2"] }] })], "Push needs"],
  [
    "a face made by it",
    [push({}), { ...cut, extent: { kind: "face", face: "push/o2" } }],
    "Slot needs",
  ],
  [
    "both",
    [
      push({ areas: [{ around: ["o2"] }] }),
      { ...cut, sketch: "loose", extent: { kind: "face", face: "push/o2 (1 of 2)" } },
    ],
    "Push and Slot need",
  ],
  [
    "neither",
    [push({ areas: [{ around: ["o1"] }] }), { ...cut, extent: { kind: "face", face: "push/o21" } }],
    "",
  ],
] as [string, Extrude[], string][])(
  "taking a line out of a sketch says which steps used it: %s",
  (_what, made, expected) => {
    act(() => editSketch("boss"));
    const drawn = { id: "o2", kind: "circle", center: "p1", radius: 2 } as const;
    act(() => changeSketch("boss", (it) => ({ ...it, shapes: [...it.shapes, drawn] })));
    act(() => {
      const file = openFile()!;
      const [home, ...rest] = file.documents;
      const next = { ...home!, steps: [...home!.steps, ...made] };
      useServer.setState({ file: { ...file, documents: [next, ...rest] } });
    });
    const wanted = expected && `${expected} something that this took away. Pick it again.`;
    expect(withoutLast("boss")).toBe(wanted);
  },
);

test("taking a line out of a sketch says so when it leaves nothing to extrude", () => {
  const [home] = base.documents;
  const without = home!.steps.map((step) => (step.id === "loose" ? { ...step, shapes: [] } : step));
  open({ ...base, documents: [{ ...home!, steps: without }] });
  act(() => editSketch("loose"));
  const drawn = { id: "o2", kind: "circle", center: "p1", radius: 2 } as const;
  act(() => changeSketch("loose", (it) => ({ ...it, shapes: [drawn] })));
  act(() => {
    const file = openFile()!;
    const [now] = file.documents;
    const next = { ...now!, steps: [...now!.steps, push({ sketch: "loose" })] };
    useServer.setState({ file: { ...file, documents: [next] } });
  });
  expect(withoutLast("loose")).toContain("Push has nothing left to push in Loose.");
});

test("it goes towards the face, whatever is chosen before or after it", () => {
  // The part goes from 0 to 10, and the sketch is at 3.
  act(() => useServer.setState({ solids: { ...solidsWith(), parts: [solidForTest()] } }));
  start();
  pick("Goes", "face");
  face("plate/bottom");
  expect(draft().reverse).toBe(true);
  fireEvent.click(button("Cut"));
  fireEvent.click(button("Add"));
  expect(draft().reverse).toBe(true);
  pick("Sketch", "loose");
  pick("Sketch", "boss");
  expect(draft().reverse).toBe(true);
  face("plate/top");
  expect(draft().reverse).toBe(false);
  fireEvent.click(button("Cut"));
  expect(draft().reverse).toBe(false);
});

test("a null answer is asked for again", async () => {
  answer = null;
  start();
  await settle();
  expect(looked).toHaveLength(1);
  answer = solidsWith();
  await act(() => new Promise((done) => setTimeout(done, 400)));
  expect(looked).toHaveLength(2);
  expect(usePreview.getState().preview).toBeDefined();
});

const pixelOf = (at: Vector3) => {
  const { camera, width, height } = lensOf(view());
  const spot = at.clone().project(camera);
  return { clientX: ((spot.x + 1) / 2) * width, clientY: ((1 - spot.y) / 2) * height };
};
const frame = () => act(() => new Promise((done) => requestAnimationFrame(() => done(null))));

test("the arrow says what it does only while the mouse is on it, and a click leaves it alone", async () => {
  start();
  type("Distance", "12.5");
  const { tip, start: end } = arrowOf(draft(), useView.getState().pose.distance)!;
  const middle = pixelOf(end.clone().lerp(tip, 0.5));
  fireEvent.pointerMove(view(), { ...middle, buttons: 0 });
  await frame();
  expect(useWindow.getState().hovered).toBe("Drag to change the distance");
  fireEvent.pointerDown(view(), { ...middle, button: 0, buttons: 1 });
  fireEvent.pointerMove(view(), { ...middle, buttons: 1 });
  fireEvent.pointerUp(view(), { ...middle, button: 0 });
  expect(box("Distance").value).toBe("12.5");
  fireEvent.pointerLeave(view());
  await frame();
  expect(useWindow.getState().hovered).toBe("");
});

test("nothing stays lit when it is left while picking a sketch", async () => {
  run("extrude");
  fireEvent.pointerMove(view(), { ...pixelOf(new Vector3(42, 2, 0)), buttons: 0 });
  await frame();
  expect(useAimed.getState().aimed?.sketch).toBe("loose");
  press("Escape");
  expect(useAimed.getState().aimed).toBeUndefined();
});

test("a sketch that goes away and comes back can be used again", () => {
  const file = withStep({ ...cut, extent: { kind: "distance", distance: 2 } });
  open(file);
  pickStep("cut");
  run("editExtrude");
  const [home] = file.documents;
  const without = { ...home!, steps: home!.steps.filter(({ id }) => id !== "boss") };
  act(() => useServer.setState({ file: { ...file, documents: [without] } }));
  expect(panelOf().textContent).toContain(
    "Its sketch is gone. Bring that back, or delete this step.",
  );
  act(() => useServer.setState({ file }));
  press("Enter");
  expect(isExtruding()).toBe(false);
});

test("a face that is there but can't be reached stays picked", () => {
  const where = "documents/d/steps/cut/extent/face";
  const choices = [{ kind: "face", part: "plate", name: "plate/bottom" }] as const;
  open(withStep(cut), [{ where, message: "This never gets to that face.", choices: [...choices] }]);
  fireEvent.click(button(/^Pick again/));
  expect(draft()).toMatchObject({ target: "plate/bottom", isPickingTarget: false });
});

test("a lost face that comes back is used again", () => {
  const where = "documents/d/steps/cut/extent/face";
  open(withStep(cut), [{ where, message: "There's no plate/bottom." }]);
  fireEvent.click(button(/^Pick again/));
  expect(draft().target).toBeUndefined();
  act(() => useServer.setState({ solids: solidsWith() }));
  expect(draft()).toMatchObject({
    target: "plate/bottom",
    lost: undefined,
    isPickingTarget: false,
  });
});

test("a clicked area is the only one taken, unless there is only one", () => {
  const other = { ...area, around: ["o9"] };
  const solids = solidsWith();
  for (const shape of solids.sketches) shape.areas = [area, other] as typeof shape.areas;
  act(() => useServer.setState({ solids }));
  run("extrude");
  act(() => chooseSketch("loose", area));
  press("Enter");
  expect(last()).toMatchObject({ areas: [{ around: ["o1"] }] });
});

test("a sketch picked from the list counts as done, so Esc keeps it", () => {
  run("extrude");
  pick("Sketch", "boss");
  press("Escape");
  expect(steps()).toHaveLength(5);
});

test("when there is nothing left to cut, it doesn't go through all of it", () => {
  start("loose");
  fireEvent.click(button("Cut"));
  pick("Goes", "all");
  const [home] = base.documents;
  const without = { ...home!, steps: home!.steps.filter(({ id }) => id !== "plate") };
  act(() => useServer.setState({ file: { ...base, documents: [without] } }));
  expect(draft()).toMatchObject({ operation: "new", goes: "distance" });
});

test("it also names what was made from a point, or from what is gone", () => {
  const home: Sketch = { ...sketch("row", "Row", "XY"), points: [], shapes: [] };
  const now = {
    ...base.documents[0]!,
    steps: [home, push({ sketch: "row" }), sketch("next", "Next", "push/top")],
  };
  expect(sayWhatLost(sketch("row", "Row", "XY"), now)).toBe(
    "Push has nothing left to push in Row. Next needs something that this took away. Pick it again.",
  );
  const kept: Sketch = { ...sketch("row", "Row", "XY") };
  const was = { ...kept, points: [...kept.points, { id: "p2", at: [1, 1] as Position }] };
  const tied = sketch("next", "Next", "XY");
  for (const gone of ["push/p2", "row/p2"]) {
    tied.constraints = [{ id: "c1", kind: "coincident", items: ["p1", gone] }];
    expect(sayWhatLost(was, { ...now, steps: [kept, push({ sketch: "row" }), tied] })).toBe(
      "Next needs something that this took away. Pick it again.",
    );
  }
});

test("from a coordinate system, a cut goes the way it faces, as from a plane", () => {
  const [d] = base.documents;
  const moved = d!.steps.map((step) => (step.id === "boss" ? { ...step, on: "frame/ucs" } : step));
  const ucs: Step = {
    id: "frame",
    name: "Frame",
    kind: "ucs",
    place: { at: { kind: "point", on: "origin" } },
  };
  open({
    ...base,
    documents: [{ ...d!, steps: [...moved.slice(0, 2), ucs, ...moved.slice(2)] }],
  });
  start();
  fireEvent.click(button("Cut"));
  expect(draft().reverse).toBe(false);
});

test("a material picked while a preview is shown is there at once", async () => {
  answer = { ...solidsWith(), parts: [solidForTest("plate")] };
  open(withStep(cut));
  pickStep("cut");
  run("editExtrude");
  act(() => useExtrude.setState({ draft: { ...draft(), isPickingTarget: true } }));
  await settle();
  expect(usePreview.getState().preview).toBeDefined();
  answer = null; // The next one isn't there yet.
  act(() => setMaterial(["plate"], "brass"));
  expect(shownParts().map(({ look }) => look)).toEqual([lookOf(openFile(), "brass")]);
  expect(isExtruding()).toBe(true);
});

const looks = () => shownParts().map(({ solid, ...look }) => ({ id: solid.id, ...look }));

test("a new part has the look that it keeps after it is saved", async () => {
  const solids = { ...solidsWith(), parts: [solidForTest("plate"), solidForTest("part-1")] };
  answer = solids;
  start("loose");
  await settle();
  const before = looks();
  expect(before).toHaveLength(2);
  fireEvent.click(button("Close"));
  act(() => useServer.setState({ solids }));
  expect(looks()).toEqual(before);
});

test("clicking a mesh says why it is no axis and nothing to go up to", async () => {
  const kept = { kind: "mesh", file: "s-0a1b2c3d.stl", unit: "mm" } as const;
  const [home] = base.documents;
  open({
    ...base,
    documents: [
      {
        ...home!,
        parts: [...home!.parts, { id: "scan", name: "Scan" }],
        steps: [...home!.steps, { ...kept, id: "scan", name: "Scan", part: "scan" }],
      },
    ],
  });
  const solids = { ...solidsWith(), parts: [meshForTest()] };
  answer = solids;
  act(() => useServer.setState({ solids }));
  const target = HOME.target.clone().set(5, 5, 5);
  act(() => useView.setState({ pose: { ...HOME, target, distance: 60 } }));
  const middle = { clientX: 400, clientY: 300, x: 400, y: 300 };

  for (const [command, reason] of [
    ["revolve", "no edges to turn around"],
    ["extrude", "no faces to go up to"],
  ] as const) {
    pickStep("boss");
    run(command);
    act(() => useExtrude.setState({ draft: { ...draft(), isPickingTarget: true } }));
    await settle();
    fireEvent.click(view(), middle);
    expect(notice()).toMatch(/^"Scan" is a mesh\. /);
    expect(notice()).toContain(reason);
    act(() => useExtrude.setState({ draft: undefined }));
  }
});
