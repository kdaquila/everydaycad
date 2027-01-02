import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { searchCommands } from "@/commands/search";
import type { EcadFile, Extrude, Position, Sketch } from "@/format";
import { useHiding } from "@/hiding/state";
import { takeListed } from "@/list/taking";
import { usePreview } from "@/model/preview";
import { useLastClick } from "@/model/lastClick";
import { select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import { visibleSolids } from "@/section/shown";
import type { Problem } from "@/server/messages";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { changeVariable } from "@/state/edits";
import { useWorth } from "@/model/worth";
import { openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { chooseEdge } from "@/sweep/pickPath";
import { lensOf } from "@/view/lens";
import { axes, HOME } from "@/view/orbit";
import { useView } from "@/view/view";

import { quickArrows } from "./arrows";
import { linesAround, planesBefore } from "./choices";
import { chooseBase, closeQuick, choosePath, putAt } from "./mode";
import { startOfPath } from "./pipe";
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
  version: 2,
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

/** Two lines and a curve that goes on from them, with a loose line and an arc that starts at a slant. */
const route: Sketch = {
  ...outline,
  id: "route",
  name: "Route",
  on: "XZ",
  points: Object.entries({
    p1: [-30, 0],
    p2: [-30, 20],
    p3: [-10, 20],
    p4: [0, 30],
    p5: [-10, 30],
    p6: [30, 0],
    p7: [30, 20],
    p8: [10, 10],
    p9: [0, 0],
    p10: [10, 10],
    p11: [40, 0],
    p12: [60, 0],
    p13: [60, 20],
  }).map(([id, [x = 0, y = 0]]) => ({ id, at: [x, y] })),
  shapes: [
    { id: "l1", kind: "line", start: "p1", end: "p2" },
    { id: "l2", kind: "line", start: "p2", end: "p3" },
    { id: "a1", kind: "arc", center: "p5", start: "p3", end: "p4" },
    { id: "l3", kind: "line", start: "p6", end: "p7" },
    { id: "a2", kind: "arc", center: "p9", start: "p8", end: "p5" },
    { id: "o1", kind: "circle", center: "p10", radius: 5 },
    { id: "s1", kind: "curve", start: "p11", end: "p12", start_handle: [5, 5] },
    { id: "s2", kind: "curve", start: "p13", end: "p13" },
  ],
};
const withRoute: EcadFile = {
  ...base,
  documents: base.documents.map((each) => ({ ...each, steps: [...each.steps, route] })),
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
const start = (id: `quick${"Box" | "Cylinder" | "Sphere" | "Pipe" | "Coil"}`) =>
  act(() => runCommand(commandOf(id)));
const box = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name: new RegExp(`^${name}`) });
const type = (name: string, value: string) => fireEvent.change(box(name), { target: { value } });
const button = (name: string) => screen.getByRole("button", { name });
const said = (text: string) => screen.queryByText(text, { selector: "p.text-error-text" });
/** What a pipe along these starts by, or why it can't. */
function from(...items: string[]) {
  const begin = startOfPath(items.map((item) => ({ on: `route/${item}` })));
  return typeof begin === "string" ? begin : begin.by;
}
const seen = () => visibleSolids().map(({ id }) => id);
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
/** Chooses what is there, and puts it at the same place. */
function putDown(at: Position, z = 0) {
  click(at, z);
  click(at, z);
}
const move = async ([x, y]: Position, z = 0) => {
  fireEvent.pointerMove(view(), pixelOf(new Vector3(x, y, z)));
  await act(() => new Promise((done) => requestAnimationFrame(done)));
};
/** What the message at the bottom of the view says. */
const bottom = () => document.querySelector("output")?.textContent;
const top = { on: "plate/top", home: "plate" };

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
  useLastClick.setState(useLastClick.getInitialState(), true);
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

test("a box on a plane is a sketch and an extrude of a new part, and each change is one step to undo", async () => {
  act(() => open(empty, []));
  start("quickBox");
  act(() => useQuick.setState({ draft: { ...draft(), spot: { on: "XY", at: [8, 0] } } }));
  type("Width", "wall * 4");
  type("Depth", "12");
  await settle();
  expect(usePreview.getState().preview?.step).toBe("extrude-1");
  press("Enter");

  expect(openFile()!.documents[0]!.parts).toEqual([
    { id: "part-1", name: "Part 1", material: "plain" },
  ]);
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
  while (steps().length) act(() => void undo());
  expect(openFile()).toEqual(empty);
});

test("a cylinder goes on the plane that is clicked, and a click beside it moves it", () => {
  act(() => open(empty, []));
  start("quickCylinder");
  putDown([6, -6]);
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

test.each(["quickBox", "quickCylinder", "quickSphere", "quickCoil"] as const)(
  "%s takes one click for the plane and another one for the place",
  async (tool) => {
    act(() => open(empty, []));
    start(tool);
    expect(screen.getAllByText("Click a plane or a flat face.", { selector: "p" })).toHaveLength(1);
    await move([6, -6]);
    expect(useQuick.getState().aimed).toEqual({ on: "XY", home: undefined, at: undefined });
    click([6, -6]);
    expect(draft()).toMatchObject({ base: { on: "XY" } });
    expect(draft().spot).toBeUndefined();
    expect(screen.getByText("Click where it goes.", { selector: "p" })).toBeTruthy();
    expect(bottom()).toBe("Click where it goes.");
    expect(screen.getByText("XY plane")).toBeTruthy();
    expect(quickArrows(100)).toEqual([]);
    await settle();
    expect([steps(), usePreview.getState().preview]).toEqual([[], undefined]);
    // Far past the square of the plane.
    await move([-15, -15]);
    expect(useQuick.getState().aimed).toMatchObject({ on: "XY", at: [-15, -15] });
    click([-15, -15]);
    expect(draft()).toMatchObject({ base: undefined, spot: { on: "XY", at: [-15, -15] } });
    expect(quickArrows(100)).not.toEqual([]);
    await settle();
    expect(steps()).not.toEqual([]);
  },
);

test("until it has a place, a part in front of the plane or face doesn't matter", async () => {
  start("quickBox");
  act(() => chooseBase({ on: "XY" }));
  // The top of the plate is under the mouse there.
  await move([7, 7], 10);
  expect(useQuick.getState().aimed).toMatchObject({ on: "XY" });
  click([7, 7], 10);
  expect(draft().spot).toMatchObject({ on: "XY" });
  act(closeQuick);

  const above = { ...cube(), id: "lid", positions: cube().positions.map((at) => at + 12) };
  act(() => open(base, [cube(), above]));
  start("quickBox");
  act(() => chooseBase(top));
  click([7, 7], 10);
  expect(draft().spot).toMatchObject(top);
});

test("a face ends, and a click beside it says so", () => {
  start("quickBox");
  act(() => chooseBase(top));
  click([40, 40], 10);
  expect(draft()).toMatchObject({ base: top });
  expect(draft().spot).toBeUndefined();
  expect(useWindow.getState().notice).toMatch(/^That isn't on the face\./);
});

test("the second click of a double click doesn't put it anywhere", () => {
  start("quickBox");
  click([6, -6]);
  fireEvent.click(view(), { ...pixelOf(new Vector3(6, -6, 0)), detail: 2 });
  fireEvent.doubleClick(view(), pixelOf(new Vector3(6, -6, 0)));
  expect(draft()).toMatchObject({ base: { on: "XY" } });
  expect(draft().spot).toBeUndefined();
});

test("Esc goes back from the place to the plane, and then closes with nothing made", () => {
  start("quickBox");
  type("Width", "55");
  click([6, -6]);
  press("Escape");
  expect(draft()).toMatchObject({ base: undefined, width: "55" });
  expect(draft().spot).toBeUndefined();
  expect(bottom()).toBe("Click a plane or a flat face.");
  press("Escape");
  expect(isQuick()).toBe(false);
  start("quickBox");
  click([6, -6]);
  fireEvent.click(button("Close"));
  expect(isQuick()).toBe(false);
  expect(openFile()).toBe(base);
});

test("another plane or face can be chosen, and until it has a place there, it stays where it was", async () => {
  start("quickBox");
  click([6, -6]);
  fireEvent.click(button("Choose something else"));
  expect(draft()).toMatchObject({ base: undefined });
  expect(draft().spot).toBeUndefined();
  act(() => putAt({ on: "XY", at: [6, -6] }));
  await settle();
  const made = steps();
  expect(made).toHaveLength(4);
  fireEvent.click(button("Choose something else"));
  expect(quickArrows(100)).toEqual([]);
  act(() => chooseBase(top));
  await settle();
  expect(steps()).toEqual(made);
  expect(draft()).toMatchObject({ operation: "new", spot: { on: "XY" } });
  act(() => putAt({ ...top, at: [5, 5] }));
  await waitFor(() => expect(drawn()).toMatchObject({ on: "plate/top" }));
  expect(pushed()).toMatchObject({ operation: "add", part: "plate" });
});

test("going back from a face, it is a new part again", () => {
  start("quickBox");
  act(() => chooseBase(top));
  expect(draft().operation).toBe("add");
  press("Escape");
  expect(draft().operation).toBe("new");
});

test("a cut still goes into the next face after going back to choose it", () => {
  start("quickBox");
  act(() => chooseBase(top));
  fireEvent.click(button("Cut"));
  expect(draft().reverse).toBe(true);
  press("Escape");
  act(() => chooseBase(top));
  expect(draft()).toMatchObject({ operation: "cut", reverse: true });
});

test("a plane that a coil made for itself isn't one to put it on", async () => {
  act(() => open(empty, []));
  start("quickCoil");
  act(() => putAt({ on: "XY", at: [8, 0] }));
  await settle();
  expect(steps()[0]).toMatchObject({ id: "plane-1", kind: "plane" });
  const planes: Solids["planes"] = [
    { id: "plane-1", plane: { at: [8, 0, 0], x: [1, 0, 0], y: [0, 0, 1] } },
  ];
  act(() =>
    useServer.setState({
      solids: { ...solidsWith([], []), planes },
    }),
  );
  expect(planesBefore()).toEqual([]);
  fireEvent.click(button("Choose something else"));
  act(() => void takeListed({ kind: "step", part: "part-1", name: "plane-1" }));
  expect(draft().base).toBeUndefined();
  expect(useWindow.getState().notice).toMatch(/^That was made by this step/);
});

test("a chosen face shows by its lines, and stays there with all bodies switched off", () => {
  start("quickBox");
  act(() => useView.setState({ pose: { ...useView.getState().pose, distance: 20 } }));
  act(() => chooseBase(top));
  expect(linesAround(top)).not.toEqual([]);
  expect(linesAround({ on: "XY" })).toEqual([]);
  act(() => useHiding.setState({ off: new Set(["bodies"]) }));
  click([7, 7], 10);
  act(() => useHiding.setState(useHiding.getInitialState(), true));
  expect(draft().spot).toMatchObject(top);
});

test("what is selected when it opens counts as the first click", () => {
  act(() => select({ kind: "origin", part: "", name: "XZ" }));
  start("quickBox");
  expect(draft()).toMatchObject({ base: { on: "XZ" }, operation: "new" });
  expect(draft().spot).toBeUndefined();
  act(closeQuick);
  act(() => select({ kind: "face", part: "plate", name: "plate/top" }));
  start("quickBox");
  expect(draft()).toMatchObject({ base: top, operation: "add", part: "plate" });
  expect(draft().spot).toBeUndefined();
});

test("a plane that is clicked in the list is only chosen", () => {
  start("quickBox");
  act(() => void takeListed({ kind: "origin", part: "", name: "YZ" }));
  expect(draft()).toMatchObject({ base: { on: "YZ" } });
  // Also when one was chosen already.
  act(() => void takeListed({ kind: "origin", part: "", name: "XZ" }));
  expect(draft()).toMatchObject({ base: { on: "XZ" } });
  expect(useSelection.getState().selected).toEqual([]);
  expect(draft().spot).toBeUndefined();
});

test("on a face it adds to that part, and a cut goes into it", () => {
  start("quickBox");
  // Nothing is drawn over the top there.
  act(() => useView.setState({ pose: { ...useView.getState().pose, distance: 20 } }));
  putDown([7, 7], 10);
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
  putDown([7, 7], 10);
  expect(draft().spot).toMatchObject({ on: "plate/top", home: "plate" });
});

test("a new part on a face leaves the other part as it is", () => {
  start("quickBox");
  act(() => useView.setState({ pose: { ...useView.getState().pose, distance: 20 } }));
  fireEvent.click(button("New part"));
  putDown([7, 7], 10);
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
  putDown([6, -6]);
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

test("Esc without a place makes nothing, and with one it is there already", () => {
  start("quickBox");
  press("Escape");
  expect(isQuick()).toBe(false);
  expect(openFile()).toBe(base);
  start("quickBox");
  type("Width", "55");
  press("Escape");
  expect(isQuick()).toBe(false);
  expect(openFile()).toBe(base);
  start("quickCylinder");
  click([6, -6]);
  click([20, 0]);
  act(() => useQuick.setState({ draft: { ...draft(), spot: { on: "XY", at: [30, 0] } } }));
  press("Escape");
  expect(steps()).toHaveLength(4);
});

test("what is wrong is said at the size that it is about", async () => {
  start("quickBox");
  act(() => useQuick.setState({ draft: { ...draft(), spot: { on: "XY", at: [1, 2] } } }));
  type("Depth", "0");
  expect(
    screen.getByText("It has to be more than 0.", { selector: "p.text-error-text" }),
  ).toBeDefined();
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
  putDown([7, 7], 10);
  act(() => useServer.setState({ solids: solidsWith([], []) }));
  expect(
    screen.getAllByText("That is gone. Click another plane or face.", { ignore: "[hidden]" }),
  ).not.toEqual([]);
  act(() => useServer.setState({ file: { ...base, documents: [] } }));
  expect(isQuick()).toBe(false);
});

test("a sphere on a face is half a circle around where it was clicked, and a revolve", () => {
  start("quickSphere");
  act(() => useView.setState({ pose: { ...useView.getState().pose, distance: 20 } }));
  putDown([7, 7], 10);
  // It is the same either way round.
  expect(screen.queryByRole("checkbox")).toBeNull();
  drag("diameter", -7);
  expect(draft()).toMatchObject({ diameter: "6", operation: "add", part: "plate" });
  press("Enter");
  const sketch = drawn();
  expect(sketch).toMatchObject({ on: "plate/top", part: "plate" });
  expect(sketch.dimensions.map(({ kind, value }) => [kind, value])).toEqual([
    ["diameter", 6],
    ["horizontal", 7],
    ["vertical", 7],
  ]);
  expect(steps().at(-1)).toMatchObject({
    name: "Revolve 1",
    kind: "revolve",
    part: "plate",
    operation: "add",
    sketch: sketch.id,
    axis: `${sketch.id}/l1`,
    extent: { kind: "full" },
  });
});

test("a coil stands on what was clicked, on a plane of its own", () => {
  act(() => open(empty, []));
  start("quickCoil");
  act(() => putAt({ on: "XY", at: [8, 0] }));
  drag("turns", 5);
  expect(draft()).toMatchObject({ turns: "6", reverse: false });
  drag("turns", -40);
  expect(draft()).toMatchObject({ turns: "2", reverse: true });
  type("Pitch", "wall * 2");
  press("Enter");
  const [plane, sketch, sweep] = steps();
  expect(plane).toEqual({
    id: "plane-1",
    name: "Plane 1",
    kind: "plane",
    part: "part-1",
    place: { kind: "lean", on: "XY", at: [8, 0], toward_y: -90 },
  });
  expect(sketch).toMatchObject({ kind: "sketch", on: "plane-1/plane", part: "part-1" });
  expect(sweep).toMatchObject({
    kind: "sweep",
    part: "part-1",
    operation: "new",
    path: { kind: "helix", axis: "sketch-1/l1", pitch: "wall * 2", turns: 2, reverse: true },
  });
  act(() => void undo());
  expect(openFile()).toEqual(empty);
});

test("sizes of a coil or a pipe that can't be are explained at their field", () => {
  start("quickCoil");
  type("Wire", "5");
  expect(
    said("The turns would run into each other. It has to be more than the wire, which is 5."),
  ).not.toBeNull();
  // Less than one turn can't run into itself.
  type("Turns", "0.5");
  expect(box("Pitch").getAttribute("aria-invalid")).toBe("false");
  type("Wire", "20");
  expect(said("It has to be thinner than the diameter of the coil, which is 20.")).not.toBeNull();
  type("Turns", "201");
  expect(said("It can be 200 at most.")).not.toBeNull();
  act(closeQuick);
  act(() => open(withRoute, [cube()]));
  start("quickPipe");
  type("Wall", "3");
  expect(
    said("It has to be less than half the diameter, which is 3. For a solid rod, make it 0."),
  ).not.toBeNull();
  type("Wall", "-1");
  expect(said("It can't be less than 0.")).not.toBeNull();
  for (const none of ["0", ""]) {
    type("Wall", none);
    expect(box("Wall").getAttribute("aria-invalid")).toBe("false");
  }
  // A rod has nowhere to keep a formula.
  const { variables } = openFile()!;
  act(() => useWorth.setState({ variables, values: new Map([["wall * 0", 0]]) }));
  type("Wall", "wall * 0");
  expect(said("This formula comes to 0. For a solid rod, type 0 instead.")).not.toBeNull();
});

test("a pipe goes along the lines that are clicked, from a plane that follows them", () => {
  act(() => open(withRoute, [cube()]));
  start("quickPipe");
  const mouse = pixelOf(new Vector3(-30, 0, 10));
  fireEvent.click(view(), { ...mouse, detail: 1 });
  expect(draft().path.map(({ on }) => on)).toEqual(["route/l1", "route/l2", "route/a1"]);
  expect(draft().operation).toBe("new");
  drag("diameter", 2);
  expect(draft().diameter).toBe("10");
  press("Enter");
  const [plane, sketch, sweep] = steps().slice(-3);
  expect(plane).toMatchObject({
    part: "part-1",
    place: { kind: "square", on: "route/l1", through: { kind: "point", on: "route/p1" } },
  });
  expect(sketch).toMatchObject({
    on: "plane-1/plane",
    dimensions: [
      { kind: "diameter", value: 10 },
      { kind: "horizontal", value: 1 },
    ],
  });
  expect(sweep).toMatchObject({
    kind: "sweep",
    name: "Sweep 1",
    operation: "new",
    path: { kind: "along", corners: "round", items: [{ id: "s1" }, { id: "s2" }, { id: "s3" }] },
  });
  act(() => void undo());
  act(() => void undo());
  expect(openFile()).toEqual(withRoute);
});

test("a hidden part stays hidden while a pipe makes a new part, also once that is saved", async () => {
  act(() => open(withRoute, [cube()]));
  useHiding.setState({ hidden: new Set(["plate"]) });
  start("quickPipe");
  expect(seen()).toEqual([]);
  const pipe = { ...solidForTest("part-1"), id: "part-1" };
  answer = solidsWith([], [cube(), pipe]);
  fireEvent.click(view(), { ...pixelOf(new Vector3(-30, 0, 10)), detail: 1 });
  expect(draft()).toMatchObject({ operation: "new", part: "plate" });
  await settle();
  expect(seen()).toEqual(["part-1"]);
  fireEvent.click(button("Add"));
  expect(seen()).toContain("plate");
  fireEvent.click(button("New part"));
  await waitFor(() => expect(openFile()!.documents[0]!.parts).toHaveLength(2));
  expect(seen()).toEqual(["part-1"]);
  // Also if the file still has what it added before.
  fireEvent.click(button("Add"));
  await waitFor(() => expect(openFile()!.documents[0]!.parts).toHaveLength(1));
  expect(seen()).toContain("plate");
  fireEvent.click(button("New part"));
  expect(openFile()!.documents[0]!.parts).toHaveLength(1);
  expect(seen()).not.toContain("plate");
  await waitFor(() => expect(openFile()!.documents[0]!.parts).toHaveLength(2));
  // With all bodies off, what is being made still shows.
  useHiding.setState({ hidden: new Set(), off: new Set(["bodies"]) });
  expect(seen()).toEqual(["part-1"]);
  press("Enter");
  expect(isQuick()).toBe(false);
  expect(seen()).toEqual([]);
});

test("a pipe along an edge is added to its part", () => {
  start("quickPipe");
  act(() => chooseEdge({ kind: "edge", part: "plate", name: "plate/l1 & plate/top" }));
  expect(draft()).toMatchObject({ operation: "add", part: "plate" });
  type("Wall", "0");
  press("Enter");
  expect(steps().slice(-3)).toMatchObject([
    {
      part: "plate",
      place: {
        kind: "square",
        on: "plate/l1 & plate/top",
        through: { kind: "corner", on: "plate/l1 & plate/l2 & plate/top" },
      },
    },
    { shapes: [{ kind: "circle" }], dimensions: [{ kind: "diameter" }] },
    { kind: "sweep", operation: "add", part: "plate" },
  ]);
});

test("a pipe starts where a plane can be square to its path, or says why it can't", () => {
  act(() => open(withRoute, [cube()]));
  // The first loose end of a line, also when a curve was picked first.
  expect(from("a1", "l2")).toMatchObject({ place: { kind: "square", on: "route/l2" } });
  expect(from("a1")).toEqual({
    guide: { on: "route/a1", side: "start", from: [-10, 20], to: [-10, 30] },
  });
  expect(from("o1")).toEqual({ guide: { on: "route/o1", from: [15, 10], to: [10, 10] } });
  expect(from("s1")).toMatchObject({ guide: { from: [40, 0], to: [45, 5] } });
  // It doesn't say which way it leaves either end.
  expect(from("s2")).toMatch(/^The pipe can't start at a curve like this one/);
  expect(from("l1", "l3")).toMatch(/don't join up/);
  expect(from("l1", "o1")).toMatch(/closed by itself/);
  expect(from("l1", "gone")).toMatch(/is gone/);
});

test("what the engine says about a pipe or its plane is in the words of the panel", async () => {
  act(() => open(withRoute, [cube()]));
  start("quickPipe");
  const at = "documents/d/steps";
  answer = solidsWith([
    {
      where: `${at}/sweep-1/path/items/s1`,
      message: "Make the bend wider, or the outline smaller.",
    },
  ]);
  act(() => choosePath({ path: [{ id: "s1", on: "route/a1" }] }));
  await settle();
  expect(said("Make the bend wider, or the pipe smaller.")).not.toBeNull();
  answer = solidsWith([
    { where: `${at}/plane-1/place/on`, message: "That face is gone." },
    { where: `${at}/sketch-2/on`, message: "Plane 1 has a problem." },
  ]);
  type("Diameter", "7");
  await waitFor(() => expect(said("That face is gone.")).not.toBeNull());
});

test("a pipe loses what is undone from its path", () => {
  act(() => open(withRoute, [cube()]));
  start("quickPipe");
  act(() => choosePath({ path: [{ id: "s1", on: "route/l1" }] }));
  act(() => useServer.setState({ file: base }));
  expect(draft().path).toEqual([]);
});

test("searching finds each by name, and their cards say what they are short for", () => {
  for (const [id, name, shape] of [
    ["quickBox", "Quick box", "rectangle.*Extrude"],
    ["quickCylinder", "Quick cylinder", "circle.*Extrude"],
    ["quickSphere", "Quick sphere", "circle.*Revolve"],
    ["quickPipe", "Quick pipe", "ring.*Sweep"],
    ["quickCoil", "Quick coil", "wire.*Sweep"],
  ] as const) {
    expect(commandOf(id).help).toMatch(new RegExp(`shortcut for sketching .*${shape}`));
    expect(searchCommands(name.toLowerCase())[0]?.id).toBe(id);
  }
});
