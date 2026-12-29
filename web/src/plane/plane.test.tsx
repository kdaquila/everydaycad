import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile, LeanPlace, PlaneStep, Sketch, Step } from "@/format";
import { select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import type { PlaneShape, Problem } from "@/server/messages";
import { useServer } from "@/server/store";
import { cancelSketch, editSketch, finishSketch, startOnPlane } from "@/sketch/mode";
import { ORIGIN_PLANES, toPixel } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { changeIds, newFile } from "@/state/edits";
import {
  addMarker,
  addVariable,
  changeSketch,
  changeVariable,
  currentDocument,
  openFile,
  removeStep,
  undo,
  useFile,
} from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, startVariable, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { axes, HOME } from "@/view/orbit";
import { heading, useView } from "@/view/view";

import { editPlaced, isLost } from "./mode";
import { usePlane } from "./state";

const user = userEvent.setup({ delay: null });
const [WIDTH, HEIGHT] = [800, 600];

const row: Sketch = {
  id: "row",
  name: "Row",
  kind: "sketch",
  part: "plate",
  on: "XY",
  points: [
    { id: "p1", at: [0, -30] },
    { id: "p2", at: [40, -30] },
  ],
  shapes: [{ id: "l1", kind: "line", start: "p1", end: "p2" }],
  constraints: [],
  dimensions: [],
};
/** One that leans, as most of these do. */
type Leaning = PlaneStep & { place: LeanPlace };
const pinPlane: Leaning = {
  id: "pin-plane",
  name: "Pin plane",
  kind: "plane",
  part: "plate",
  place: { kind: "lean", on: "XY", toward_x: 5 },
};
const [c, s] = [Math.cos(Math.PI / 36), Math.sin(Math.PI / 36)];
const built: PlaneShape = {
  id: "pin-plane",
  plane: { at: [0, 0, 0], x: [c, 0, -s], y: [0, 1, 0] },
};

/** What made the cube, so that its faces are measured from a step that is there. */
const cube: Step = {
  id: "plate",
  name: "Plate",
  kind: "extrude",
  part: "plate",
  sketch: "outline",
  operation: "add",
  extent: { kind: "distance", distance: 10 },
};

/** A cube with a flat top, in a file with these steps, as the engine built them. */
function open(steps: Step[] = [], planes: PlaneShape[] = [], problems: Problem[] = []) {
  const { documents, ...rest } = newFile("Document 1");
  const file: EcadFile = {
    ...rest,
    documents: [{ ...documents[0]!, parts: [{ id: "plate", name: "Plate" }], steps }],
  };
  const solid = solidForTest();
  solid.faces[0]!.plane = { at: [0, 0, 10], x: [1, 0, 0], y: [0, 1, 0] };
  act(() => {
    openForTest(file);
    useServer.setState({
      solids: {
        name: "test.ecad.json",
        revision: "",
        parts: [solid],
        sketches: [],
        planes,
        problems,
      },
    });
  });
}

beforeEach(() => {
  Element.prototype.setPointerCapture = () => {};
  useSketch.setState(useSketch.getInitialState(), true);
  usePlane.setState(usePlane.getInitialState(), true);
  useSelection.setState({ selected: [], hovered: null });
  useWindow.setState(startingWindow(1366));
  useView.setState({ pose: HOME, orthographic: false, facing: false, aspect: WIDTH / HEIGHT });
  open();
  render(<App />);
  vi.spyOn(view(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, WIDTH, HEIGHT));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const view = () => screen.getByRole("region", { name: "3D view" });
const steps = () => currentDocument()?.steps ?? [];
const plane = () => steps().find((step): step is Leaning => step.kind === "plane");
/** What it is measured from, unless that is gone. */
const base = () => {
  const pick = usePlane.getState().draft?.picks[0];
  return pick && !isLost(pick) ? pick : undefined;
};
const start = () => act(() => runCommand(commandOf("plane")));
const press = (key: string) => act(() => void fireEvent.keyDown(document.body, { key }));
const said = () => useWindow.getState().notice;
const field = (name: string) => screen.getByRole("textbox", { name: new RegExp(`^${name}`) });
async function type(name: string, text: string) {
  await user.clear(field(name));
  await user.type(field(name), text);
}

/** Clicks on a place in space, given on the ground, some way above it. */
function click(x: number, y: number, z = 0) {
  const ground = ORIGIN_PLANES.XY!;
  const at = { ...ground, at: ground.at.clone().setZ(z) };
  const pixel = toPixel(at, [x, y], lensOf(view()));
  const mouse = { clientX: pixel.x, clientY: pixel.y, button: 0 };
  fireEvent.pointerDown(view(), { ...mouse, buttons: 1 });
  fireEvent.pointerUp(view(), mouse);
  fireEvent.click(view(), mouse);
}

test("a plane that leans two ways is saved once, and can be undone", async () => {
  start();
  await user.click(screen.getByRole("button", { name: "XY plane" }));
  await type("Lean to x", "20");
  await type("Lean to y", "tilt / 2");
  await type("At x", "70");
  expect(useFile.getState().past).toHaveLength(0);
  await user.keyboard("{Enter}");

  expect(plane()).toEqual({
    id: "plane-1",
    name: "Plane 1",
    kind: "plane",
    place: { kind: "lean", on: "XY", at: [70, 0], toward_x: 20, toward_y: "tilt / 2" },
  });
  expect(useFile.getState().past).toHaveLength(1);
  expect(useSelection.getState().selected).toEqual([{ kind: "step", part: "", name: "plane-1" }]);
  expect(usePlane.getState().draft).toBeUndefined();

  act(() => void undo());
  expect(steps()).toEqual([]);
});

test("a click in the view measures from a face, an edge or a line", async () => {
  open([row, cube]);
  start();

  click(3, 0, 10);
  expect(base()).toMatchObject({
    on: "plate/l1 & plate/top",
    face: "plate/top",
  });

  // The planes of the origin are only in front of the faces until something is picked.
  click(5, 5, 10);
  expect(base()).toEqual({ as: "flat", on: "plate/top", part: "plate" });

  click(20, -30);
  expect(base()).toEqual({ as: "line", on: "row/l1", part: "plate" });
  expect(screen.getByText("Line of Row")).toBeTruthy();
  await type("Lean to x", "5");
  await user.click(screen.getByRole("button", { name: "OK" }));

  expect(plane()).toMatchObject({ part: "plate", place: { on: "row/l1", toward_x: 5 } });
});

test("what is selected is where it starts from", () => {
  open([row, cube]);
  act(() => select({ kind: "face", part: "plate", name: "plate/top" }));
  start();
  expect(base()?.on).toBe("plate/top");
});

test("a problem is shown under its field, and nothing is saved with it", async () => {
  start();
  press("Enter");
  expect(said()).toMatch(/^Pick what to measure from/);
  await user.click(screen.getByRole("button", { name: "XZ plane" }));
  await type("Lean to x", "90");
  await type("Lean to y", "10");
  expect(screen.getByText(/To lean both ways/, { selector: "p" })).toBeTruthy();
  await user.keyboard("{Enter}");
  expect(steps()).toEqual([]);
  await type("Lean to y", "0");
  expect(screen.queryByText(/To lean both ways/, { selector: "p" })).toBeNull();
});

test("Esc closes an empty plane and keeps one that was started", async () => {
  start();
  press("Escape");
  expect([usePlane.getState().draft, steps()]).toEqual([undefined, []]);

  start();
  await user.click(screen.getByRole("button", { name: "YZ plane" }));
  press("Escape");
  expect(plane()?.place.on).toBe("YZ");
});

test("a double click opens a plane, and cancel leaves it alone", async () => {
  open([pinPlane], [built]);
  const before = openFile();
  await user.dblClick(screen.getByRole("button", { name: /^Pin plane/ }));
  expect(screen.getByRole("form", { name: "Pin plane" })).toBeTruthy();
  await type("Lean to x", "7");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(openFile()).toBe(before);

  await user.dblClick(screen.getByRole("button", { name: /^Pin plane/ }));
  await type("Lean to x", "7");
  await user.keyboard("{Enter}");
  expect(plane()).toEqual({ ...pinPlane, place: { ...pinPlane.place, toward_x: 7 } });
});

test("a plane can't be measured from what comes after it", () => {
  open([pinPlane, { ...row, on: "pin-plane/plane" }], [built]);
  act(() => select({ kind: "step", part: "plate", name: "pin-plane" }));
  act(() => runCommand(commandOf("editPlane")));
  act(() => usePlane.setState({ aimed: undefined }));
  click(20, -30);
  expect(base()?.on).toBe("XY");
});

test("a lost line can be picked again", async () => {
  const lost: Leaning = { ...pinPlane, place: { ...pinPlane.place, on: "row/l9" } };
  const where = "documents/document-1/steps/pin-plane/place/on";
  open([row, lost], [], [{ where, message: "There is no line l9 in Row." }]);

  await user.click(screen.getByRole("button", { name: /^Pick again/ }));
  expect(base()).toBeUndefined();
  click(20, -30);
  press("Enter");
  expect(plane()?.place).toEqual({ kind: "lean", on: "row/l1", toward_x: 5 });
});

test("a sketch starts on a plane that leans, with its x to the right", async () => {
  open([pinPlane], [built]);
  act(() => runCommand(commandOf("sketch")));
  const panel = within(screen.getByRole("form", { name: "New sketch" }));
  await user.click(panel.getByRole("button", { name: "Pin plane" }));

  const sketch = steps().at(-1);
  expect(sketch).toMatchObject({ kind: "sketch", on: "pin-plane/plane", part: "plate" });
  expect(axes(heading().pose).right.x).toBeCloseTo(c);
  expect(axes(heading().pose).right.y).toBeCloseTo(0);
  expect(axes(heading().pose).back.z).toBeCloseTo(c);
  expect(screen.getAllByText("Pin plane").length).toBeGreaterThan(1);

  act(finishSketch);
  expect(heading().pose.roll).toBeUndefined();
});

test("only one tool at a time asks for the mouse", () => {
  start();
  act(() => runCommand(commandOf("sketch")));
  expect(said()).toBe("Finish the plane first.");
  press("Escape");

  act(() => runCommand(commandOf("sketch")));
  start();
  expect(useSketch.getState().isPicking).toBe(false);
  press("Escape");

  act(startVariable);
  act(() => useWindow.setState({ draft: { name: "a", value: "", description: "" } }));
  start();
  expect(said()).toBe("Finish the new variable first.");
});

test("another file closes the panel", () => {
  start();
  act(() => useServer.setState({ name: "other.ecad.json", file: newFile("Other") }));
  expect(usePlane.getState().draft).toBeUndefined();
});

/** Another program saves the file with this plane changed. */
const outside = (step: Leaning) =>
  act(() => {
    const file = openFile()!;
    const [document] = file.documents;
    const next = document!.steps.map((each) => (each.id === step.id ? step : each));
    useServer.setState({ file: { ...file, documents: [{ ...document!, steps: next }] } });
  });
const edit = async () => user.dblClick(screen.getByRole("button", { name: /^Pin plane/ }));

test("what something else changes meanwhile is kept, beside what was typed", async () => {
  open([pinPlane], [built]);
  await edit();
  outside({ ...pinPlane, place: { ...pinPlane.place, toward_y: 12, at: [9, 9] } });
  await type("Lean to x", "7");
  press("Escape");
  expect(plane()?.place).toEqual({ kind: "lean", on: "XY", at: [9, 9], toward_x: 7, toward_y: 12 });

  await edit();
  act(() => void undo());
  press("Escape");
  expect(plane()?.place.toward_x).toBe(5);
  expect(useFile.getState().future).toHaveLength(1);
});

test("a formula follows a variable that gets another name", async () => {
  open([pinPlane], [built]);
  act(() => addVariable({ name: "tilt", value: 5 }));
  await edit();
  await type("Lean to x", "tilt / 2");
  act(() => changeVariable(openFile()!.variables[0]!, { name: "angle" }));
  press("Escape");
  expect(plane()?.place.toward_x).toBe("angle / 2");
});

test("Esc closes the panel while there is nothing to measure from", () => {
  open([pinPlane], [built]);
  act(() => editPlaced("pin-plane", ["on"]));
  press("Escape");
  expect(usePlane.getState().draft).toBeUndefined();
  expect(plane()).toEqual(pinPlane);
});

test("a base or document that goes away isn't saved", () => {
  open([row]);
  start();
  click(20, -30);
  act(() => removeStep("row"));
  expect(base()).toBeUndefined();

  act(() => useServer.setState({ file: newFile("Other") }));
  expect(usePlane.getState().draft).toBeUndefined();
});

test("cancelling a new sketch keeps it if a plane leans from its line", () => {
  open();
  act(() => startOnPlane("XY"));
  const id = steps()[0]!.id;
  act(() => void addMarker({ kind: "plane", place: { kind: "lean", on: `${id}/l1` } }, "Plane"));
  act(cancelSketch);
  expect(steps()).toHaveLength(2);
  expect(said()).toMatch(/^Kept Sketch 1/);
});

test("an open panel goes on with its own plane and line when they get other ids", async () => {
  open([row, { ...pinPlane, place: { ...pinPlane.place, on: "row/l1" } }]);
  await edit();
  await type("Lean to x", "8");
  const file = openFile()!;
  const home = ["documents", file.documents[0]!.id];
  const newIds = [
    { where: home, id: "mine" },
    { where: [...home, "steps", "pin-plane"], id: "pin-plane-2" },
    { where: [...home, "steps", "row"], id: "row-2" },
    { where: [...home, "steps", "row", "shapes", "l1"], id: "l4" },
  ];
  act(() => useServer.setState({ file: changeIds(file, newIds), newIds }));
  // What the other side added under those ids comes in after that.
  const [mine] = openFile()!.documents;
  const both = [row, pinPlane, ...mine!.steps];
  act(() => useServer.setState({ file: { ...file, documents: [{ ...mine!, steps: both }] } }));
  press("Escape");
  const planes = currentDocument()!.steps.filter((step) => step.kind === "plane");
  expect(planes[0]).toEqual(pinPlane);
  expect(planes[1]).toMatchObject({ id: "pin-plane-2", place: { on: "row-2/l4", toward_x: 8 } });
});

test("cancelling a sketch on a plane only takes back what was drawn", () => {
  const drawing: Sketch = { ...row, id: "pin", name: "Pin", on: "pin-plane/plane" };
  open([pinPlane, drawing], [built]);
  const { solids } = useServer.getState();
  const shape = { id: "pin", plane: built.plane, outline: [], points: {}, radii: {}, outside: {} };
  act(() => useServer.setState({ solids: { ...solids!, sketches: [shape] } }));
  act(() => editSketch("pin"));
  expect(useSketch.getState().open).toBeDefined();
  act(() => changeSketch("pin", (sketch) => ({ ...sketch, shapes: [] })));
  outside({ ...pinPlane, place: { ...pinPlane.place, toward_y: 12 } });
  act(cancelSketch);
  expect(currentDocument()!.steps[1]).toEqual(drawing);
  expect(plane()?.place).toMatchObject({ toward_x: 5, toward_y: 12 });
});

/** Another program saves the whole file like this. */
const outsideFile = (file: EcadFile) => act(() => useServer.setState({ file }));

test("a formula only follows variables that were really renamed", async () => {
  const typed = async (variables: EcadFile["variables"], formula: string, x: string | number) => {
    cleanup();
    render(<App />);
    open([{ ...pinPlane, place: { ...pinPlane.place, toward_x: x } }], [built]);
    outsideFile({ ...openFile()!, variables });
    await edit();
    await type("Lean to y", formula);
  };
  await typed([{ name: "gap", value: 2 }], "gap / 2", 5);
  outsideFile({ ...openFile()!, variables: [{ name: "bolt", value: 99 }] });
  expect(usePlane.getState().draft?.towardY).toBe("gap / 2");

  const names = [
    { name: "a", value: 2 },
    { name: "b", value: 3 },
  ];
  await typed(names, "b - a", "a + b");
  const file = openFile()!;
  const renamed: EcadFile = JSON.parse(
    JSON.stringify(file)
      .replace('"a + b"', '"tilt + turn"')
      .replace('"name":"a"', '"name":"tilt"')
      .replace('"name":"b"', '"name":"turn"'),
  );
  outsideFile(renamed);
  press("Escape");
  expect(plane()?.place).toMatchObject({ toward_x: "tilt + turn", toward_y: "turn - tilt" });
});

test("a base that comes back is taken up again, with what was typed", async () => {
  open([row, { ...pinPlane, place: { ...pinPlane.place, on: "row/l1" } }]);
  await edit();
  await type("Lean to x", "30");
  const before = openFile()!;
  act(() => changeSketch("row", (sketch) => ({ ...sketch, shapes: [] })));
  press("Escape");
  expect(usePlane.getState().draft).toMatchObject({ towardX: "30" });
  expect(base()).toBeUndefined();
  expect(said()).toBe("Pick again what is gone.");

  outsideFile(before);
  press("Escape");
  expect(plane()?.place).toMatchObject({ on: "row/l1", toward_x: 30 });
});

test("while picking again, what something else picked is taken over", () => {
  open([row, { ...pinPlane, place: { ...pinPlane.place, on: "row/l9" } }]);
  act(() => editPlaced("pin-plane", ["on"]));
  outside({ ...pinPlane, place: { ...pinPlane.place, on: "row/l1" } });
  expect(base()?.on).toBe("row/l1");
});

test("Esc changes nothing if nothing was changed", async () => {
  const place = { ...pinPlane.place, at: [0, 0] as [number, number], toward_x: " 5 + 1 " };
  open([{ ...pinPlane, place }], [built]);
  await edit();
  press("Escape");
  expect(usePlane.getState().draft).toBeUndefined();
  expect(plane()?.place).toEqual(place);
  expect(useFile.getState().past).toHaveLength(0);
});

test("cancelling a sketch says which plane it took the line from", () => {
  open([row]);
  act(() => editSketch("row"));
  const extra = { id: "l2", kind: "line", start: "p2", end: "p1" } as const;
  act(() => changeSketch("row", (it) => ({ ...it, shapes: [...it.shapes, extra] })));
  act(() => void addMarker({ kind: "plane", place: { kind: "lean", on: "row/l2" } }, "Plane"));
  act(cancelSketch);
  expect(said()).toMatch(/Plane 1 needs something else to be measured from now\.$/);
});
