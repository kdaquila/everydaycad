import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { searchCommands } from "@/commands/search";
import type { EcadFile, Extrude, Position, Sketch } from "@/format";
import { usePreview } from "@/model/preview";
import { select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import { useNotes } from "@/notes/state";
import type { Problem } from "@/server/messages";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { changeVariable } from "@/state/edits";
import { openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { axes, HOME } from "@/view/orbit";
import { useView } from "@/view/view";

import { quickArrows } from "./arrows";
import { cancelQuick, putAt } from "./mode";
import { isQuick, useQuick } from "./state";

const [WIDTH, HEIGHT] = [800, 600];

const outline: Sketch = {
  id: "outline",
  name: "Sketch 1",
  kind: "sketch",
  on: "XY",
  points: [{ id: "p1", at: [5, 5] }],
  shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
  constraints: [],
  dimensions: [],
};
const base: EcadFile = {
  version: 1,
  variables: [{ name: "wall", value: 3 }],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [{ id: "plate", name: "Plate" }],
      steps: [
        outline,
        {
          id: "plate",
          name: "Slab",
          kind: "extrude",
          part: "plate",
          operation: "new",
          sketch: "outline",
          extent: { kind: "distance", distance: "wall + 7" },
        },
      ],
      joints: [],
    },
  ],
};
const empty: EcadFile = {
  ...base,
  documents: [{ id: "d", name: "D", parts: [], steps: [], joints: [] }],
};

/** The cube, with a flat top. */
function cube(): Solid {
  const solid = solidForTest("plate");
  const [top, ...others] = solid.faces;
  const plane = { at: [0, 0, 10], x: [1, 0, 0], y: [0, 1, 0] } satisfies Solid["faces"][0]["plane"];
  return { ...solid, faces: [{ ...top!, plane, center: [5, 5, 10] }, ...others] };
}
const solidsWith = (problems: Problem[] = [], parts = [cube()]): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts,
  sketches: [],
  problems,
});

let answer: Solids | string | null;

const view = () => screen.getByRole("region", { name: "3D view" });
const steps = () => openFile()!.documents[0]!.steps;
const drawn = () => steps().findLast((step): step is Sketch => step.kind === "sketch")!;
const pushed = () => steps().findLast((step): step is Extrude => step.kind === "extrude")!;
const draft = () => useQuick.getState().draft!;
const press = (key: string) => fireEvent.keyDown(document.body, { key });
const start = (id: "quickBox" | "quickCylinder") => act(() => runCommand(commandOf(id)));
const box = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name: new RegExp(`^${name}`) });
const type = (name: string, value: string) => fireEvent.change(box(name), { target: { value } });
const button = (name: string) => screen.getByRole("button", { name });
const settle = () => act(() => new Promise((done) => setTimeout(done, 0)));

/** Where a place is in the window. */
function pixelOf(at: Vector3) {
  const place = at.clone().project(lensOf(view()).camera);
  return { clientX: ((place.x + 1) / 2) * WIDTH, clientY: ((1 - place.y) / 2) * HEIGHT };
}
function click([x, y]: Position, z = 0) {
  const mouse = pixelOf(new Vector3(x, y, z));
  fireEvent.pointerDown(view(), { ...mouse, button: 0, buttons: 1 });
  fireEvent.pointerUp(view(), mouse);
  fireEvent.click(view(), { ...mouse, detail: 1 });
}
/** Drags one of the arrows this far along itself. */
function drag(name: string, by: number) {
  const {
    start: end,
    tip,
    out,
  } = quickArrows(useView.getState().pose.distance).find((arrow) => arrow.name === name)!;
  const grip = end.clone().add(tip).divideScalar(2);
  fireEvent.pointerDown(view(), { ...pixelOf(grip), button: 0, buttons: 1 });
  const there = pixelOf(grip.clone().addScaledVector(out, by));
  fireEvent.pointerMove(view(), { ...there, buttons: 1 });
  fireEvent.pointerUp(view(), there);
  fireEvent.click(view(), { ...there, detail: 1 });
}

function open(file: EcadFile, parts: Solid[]) {
  answer = solidsWith([], parts);
  openForTest(file);
  useServer.setState({
    solids: solidsWith([], parts),
    showPreview: () => Promise.resolve(answer),
  });
}

beforeEach(() => {
  Element.prototype.setPointerCapture = () => {};
  useQuick.setState(useQuick.getInitialState(), true);
  useNotes.setState(useNotes.getInitialState(), true);
  useSketch.setState(useSketch.getInitialState(), true);
  usePreview.setState({ preview: undefined });
  useWindow.setState(startingWindow(1366));
  useView.setState({
    pose: { ...HOME, target: new Vector3(0, 0, 0), distance: 100 },
    aspect: WIDTH / HEIGHT,
  });
  open(base, [cube()]);
  select(null);
  render(<App />);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.tagName === "SECTION" ? new DOMRect(0, 0, WIDTH, HEIGHT) : new DOMRect();
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("a box on a plane is a sketch and an extrude of a new part, and one undo takes both", async () => {
  act(() => open(empty, []));
  start("quickBox");
  expect(button("OK")).toHaveProperty("ariaDisabled", "true");
  act(() => useQuick.setState({ draft: { ...draft(), spot: { on: "XY", at: [8, 0] } } }));
  type("Width", "wall * 4");
  type("Depth", "12");
  await settle();
  expect(openFile()).toBe(useServer.getState().file);
  expect(usePreview.getState().preview?.step).toBe("extrude-1");
  press("Enter");

  expect(openFile()!.documents[0]!.parts).toEqual([{ id: "part-1", name: "Part 1" }]);
  expect(steps()).toEqual([
    expect.objectContaining({ id: "sketch-1", name: "Sketch 1", part: "part-1", on: "XY" }),
    {
      id: "extrude-1",
      name: "Extrude 1",
      kind: "extrude",
      part: "part-1",
      operation: "new",
      sketch: "sketch-1",
      extent: { kind: "distance", distance: 10 },
    },
  ]);
  expect(drawn().shapes).toHaveLength(5);
  expect(drawn().constraints).toMatchObject([
    { kind: "horizontal", items: ["l1"] },
    { kind: "vertical", items: ["l2"] },
    { kind: "horizontal", items: ["l3"] },
    { kind: "vertical", items: ["l4"] },
    { kind: "midpoint", items: ["p5", "l5"] },
    { kind: "horizontal", items: ["origin", "p5"] },
  ]);
  expect(drawn().dimensions).toEqual([
    { id: "d1", kind: "distance", items: ["l1"], value: "wall * 4" },
    { id: "d2", kind: "distance", items: ["l2"], value: 12 },
    { id: "d3", kind: "horizontal", items: ["origin", "p5"], value: 8 },
  ]);
  expect(isQuick()).toBe(false);
  expect(useSelection.getState().selected).toEqual([
    { kind: "step", part: "part-1", name: "extrude-1" },
  ]);
  expect(JSON.stringify(openFile()).toLowerCase()).not.toMatch(/quick|box/);
  act(() => void undo());
  expect(openFile()).toEqual(empty);
});

test("a cylinder goes on the plane that is clicked, and a click beside it moves it", () => {
  act(() => open(empty, []));
  start("quickCylinder");
  click([6, -6]);
  expect(draft().spot).toMatchObject({ on: "XY" });
  // The squares are gone by now, and the plane goes on for ever.
  click([-15, -15]);
  expect(draft().spot).toEqual({ on: "XY", home: undefined, at: [-15, -15] });
  press("Enter");
  expect(drawn().shapes).toEqual([{ id: "o1", kind: "circle", center: "p1", radius: 10 }]);
  expect(drawn().dimensions.map(({ kind, value }) => [kind, value])).toEqual([
    ["diameter", 20],
    ["horizontal", 15],
    ["vertical", 15],
  ]);
});

test("on a face it adds to that part, and a cut goes into it", () => {
  start("quickBox");
  // Nothing is drawn over the top there.
  act(() => useView.setState({ pose: { ...useView.getState().pose, distance: 20 } }));
  click([7, 7], 10);
  expect(draft()).toMatchObject({
    spot: { on: "plate/top", home: "plate", at: [7, 7] },
    operation: "add",
    part: "plate",
    reverse: false,
  });
  fireEvent.click(button("Cut"));
  expect(draft().reverse).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Go the opposite way" }));
  expect(draft().reverse).toBe(false);
  fireEvent.click(screen.getByRole("checkbox", { name: "Go the opposite way" }));
  press("Enter");
  expect(drawn()).toMatchObject({ on: "plate/top", part: "plate" });
  expect(pushed()).toMatchObject({ operation: "cut", part: "plate", reverse: true });
  expect(openFile()!.documents[0]!.parts).toHaveLength(1);
});

test("it stays turned round when it goes somewhere else", () => {
  start("quickBox");
  fireEvent.click(screen.getByRole("checkbox", { name: "Go the opposite way" }));
  act(() => putAt({ on: "XY", at: [6, -6] }));
  expect(draft()).toMatchObject({ spot: { on: "XY" }, reverse: true });
  act(() => putAt({ on: "plate/top", home: "plate", at: [5, 5] }));
  expect(draft()).toMatchObject({ operation: "add", reverse: true });
  fireEvent.click(screen.getByRole("checkbox", { name: "Go the opposite way" }));
  fireEvent.click(button("Cut"));
  expect(draft().reverse).toBe(true);
  act(() => putAt({ on: "XY", at: [5, 5] }));
  expect(draft().reverse).toBe(false);
});

test("a face can be clicked however far away it is", () => {
  start("quickBox");
  // Close to a place that is far in front of the face.
  const target = new Vector3(7, 7, 10).addScaledVector(axes(HOME).back, 40);
  const pose = { ...HOME, target, distance: 2 };
  act(() => useView.setState({ pose }));
  click([7, 7], 10);
  expect(draft().spot).toMatchObject({ on: "plate/top", home: "plate" });
});

test("a new part on a face leaves the other part as it is", () => {
  start("quickBox");
  act(() => useView.setState({ pose: { ...useView.getState().pose, distance: 20 } }));
  fireEvent.click(button("New part"));
  click([7, 7], 10);
  press("Enter");
  expect(pushed()).toMatchObject({ operation: "new", part: "part-1", sketch: drawn().id });
});

test("there is nothing to add to or cut without a part", () => {
  act(() => open(empty, []));
  start("quickBox");
  fireEvent.click(button("Cut"));
  expect(draft().operation).toBe("new");
  expect(useWindow.getState().notice).toBe("There's no part yet to cut.");
});

test("each size has an arrow, unless it is a formula", () => {
  act(() => open(empty, []));
  start("quickBox");
  click([6, -6]);
  const { spot } = draft();
  drag("width", 3);
  expect(draft()).toMatchObject({ width: "26", depth: "20", height: "10" });
  drag("depth", -4);
  expect(draft()).toMatchObject({ width: "26", depth: "12", height: "10" });
  drag("height", 5);
  expect(draft()).toMatchObject({ height: "15", reverse: false });
  drag("height", -22);
  expect(draft()).toMatchObject({ height: "7", reverse: true });
  // Letting go of an arrow is no click beside it.
  expect(draft().spot).toEqual(spot);
  type("Width", "wall");
  expect(quickArrows(100).map(({ name }) => name)).toEqual(["depth", "height"]);
});

test("Esc without a place puts it away, and with one keeps it", () => {
  start("quickBox");
  press("Escape");
  expect(isQuick()).toBe(false);
  expect(openFile()).toBe(base);
  start("quickBox");
  type("Width", "55");
  press("Escape");
  expect(draft().width).toBe("55");
  expect(useWindow.getState().notice).toBe("Click a plane or a flat face.");
  act(cancelQuick);
  start("quickCylinder");
  click([20, 0]);
  click([0, 20]);
  act(() => useQuick.setState({ draft: { ...draft(), spot: { on: "XY", at: [30, 0] } } }));
  press("Escape");
  expect(steps()).toHaveLength(4);
});

test("what is wrong is said at the size that it is about", async () => {
  start("quickBox");
  act(() => useQuick.setState({ draft: { ...draft(), spot: { on: "XY", at: [1, 2] } } }));
  type("Depth", "0");
  expect(screen.getByText("It has to be more than 0.", { ignore: "[hidden]" })).toBeDefined();
  const at = "documents/d/steps";
  answer = solidsWith([{ where: `${at}/sketch-2/dimensions/d2/value`, message: "No such name." }]);
  type("Depth", "nut");
  await settle();
  expect(box("Depth").getAttribute("aria-invalid")).toBe("true");
  press("Enter");
  expect(isQuick()).toBe(true);
  expect(useWindow.getState().notice).toBe("No such name.");
  // A formula that can't be worked out is said about the sketch, which nobody has seen yet.
  answer = solidsWith([
    { where: `${at}/sketch-2`, message: "d1: The formula stops too early." },
    { where: `${at}/extrude-1/sketch`, message: 'Sketch "sketch-2" has a problem.' },
  ]);
  type("Depth", "20");
  type("Width", "wall *");
  // The engine isn't asked twice in a row.
  await waitFor(() => expect(box("Width").getAttribute("aria-invalid")).toBe("true"));
  expect(box("Depth").getAttribute("aria-invalid")).not.toBe("true");
  press("Enter");
  expect(useWindow.getState().notice).toBe("The formula stops too early.");
});

test("a variable that gets another name does so here too", () => {
  start("quickBox");
  type("Height", "wall + 1");
  act(() => {
    const file = changeVariable(openFile()!, openFile()!.variables[0]!, { name: "rim", value: 3 });
    useServer.setState({ file });
  });
  expect(box("Height").value).toBe("rim + 1");
});

test("it closes with its document, and says so when its face is gone", () => {
  start("quickBox");
  act(() => useView.setState({ pose: { ...useView.getState().pose, distance: 20 } }));
  click([7, 7], 10);
  act(() => useServer.setState({ solids: solidsWith([], []) }));
  expect(
    screen.getByText("That is gone. Click another plane or face.", { ignore: "[hidden]" }),
  ).toBeDefined();
  act(() => useServer.setState({ file: { ...base, documents: [] } }));
  expect(isQuick()).toBe(false);
});

test("searching finds both by name, and their cards say what they are short for", () => {
  for (const [id, name, shape] of [
    ["quickBox", "Quick box", "rectangle"],
    ["quickCylinder", "Quick cylinder", "circle"],
  ] as const) {
    expect(commandOf(id).help).toMatch(new RegExp(`shortcut for sketching a ${shape}.*Extrude`));
    expect(searchCommands(name.toLowerCase())[0]?.id).toBe(id);
    expect(button(name)).toBeDefined();
  }
});
