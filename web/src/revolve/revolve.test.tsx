import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { hideAreas } from "@/area/mode";
import { commandOf, runCommand } from "@/commands/commands";
import { arrowOf } from "@/extrude/arrow";
import { isExtruding, useExtrude } from "@/extrude/state";
import type { EcadFile, Position, Revolve, Sketch, Step } from "@/format";
import { describe } from "@/model/names";
import { select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import { pixelOf } from "@/plane/pickBase";
import type { AreaShape, Problem } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { switchAxes } from "@/hiding/mode";
import { takeListed } from "@/list/taking";
import { originThing } from "@/model/origin";
import { useServer } from "@/server/store";
import { holdsOthers, sayWhatLost } from "@/sketch/shown";
import { useSketch } from "@/sketch/state";
import { changeIds, changeVariable } from "@/state/edits";
import { openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { HOME } from "@/view/orbit";
import { useView } from "@/view/view";

import { useAimedAxis } from "./pickAxis";

/* A square beside the z axis, with a center line, and a plate with an axis beside that. */

const corners: Position[] = [
  [10, 0],
  [20, 0],
  [20, 10],
  [10, 10],
];
const square = (id: string, name: string, hasCenterLine: boolean, part?: string): Sketch => ({
  id,
  name,
  kind: "sketch",
  ...(part && { part }),
  on: "XZ",
  points: [
    ...corners.map((at, index) => ({ id: `p${index + 1}`, at })),
    ...(hasCenterLine
      ? [
          { id: "p5", at: [-5, 5] as Position },
          { id: "p6", at: [-5, 30] as Position },
        ]
      : []),
  ],
  shapes: [
    ...[1, 2, 3, 4].map((n) => ({
      id: `l${n}`,
      kind: "line" as const,
      start: `p${n}`,
      end: `p${(n % 4) + 1}`,
    })),
    ...(hasCenterLine
      ? [{ id: "l5", kind: "line" as const, start: "p5", end: "p6", construction: true }]
      : []),
  ],
  constraints: [],
  dimensions: [],
});
const plate: Step = {
  id: "plate",
  name: "Plate push",
  kind: "extrude",
  part: "plate",
  operation: "new",
  sketch: "outline",
  extent: { kind: "distance", distance: 3 },
};
const axis: Step = {
  id: "pin",
  name: "Pin",
  kind: "axis",
  place: { kind: "along", on: "Z" },
};
const base: EcadFile = {
  version: 2,
  variables: [{ name: "swing", value: 45 }],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [{ id: "plate", name: "Plate" }],
      steps: [
        square("outline", "Outline", false, "plate"),
        plate,
        square("lined", "Lined", true),
        square("bare", "Bare", false, "plate"),
        axis,
      ],
      joints: [],
    },
  ],
};
const groove: Revolve = {
  id: "groove",
  name: "Groove",
  kind: "revolve",
  part: "plate",
  operation: "cut",
  sketch: "bare",
  axis: "bare/l4",
  extent: { kind: "angle", angle: 90 },
  reverse: true,
};
const withSteps = (...steps: Step[]): EcadFile => ({
  ...base,
  documents: base.documents.map((each) => ({ ...each, steps: [...each.steps, ...steps] })),
});
const area: AreaShape = {
  around: ["l1", "l2", "l3", "l4"],
  size: 100,
  outlines: [corners],
  is_in_whole: true,
};
const solidsWith = (problems: Problem[] = []): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts: [solidForTest("plate")],
  sketches: ["outline", "lined", "bare"].map((id) => ({
    id,
    plane: { at: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1] },
    outline: [],
    points: {},
    radii: {},
    outside: {},
    areas: [area],
  })),
  axes: [{ id: "pin", at: [30, 0, 0], way: [0, 0, 1] }],
  problems,
});

let looked: EcadFile[];
let answer: Solids | string | null;

const draft = () => useExtrude.getState().draft!;
const steps = () => openFile()!.documents[0]!.steps;
const last = () => steps().at(-1);
const notice = () => useWindow.getState().notice;
const press = (key: string) => fireEvent.keyDown(document.body, { key });
const run = (id: Parameters<typeof commandOf>[0]) => act(() => runCommand(commandOf(id)));
const pick = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } });
const type = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: new RegExp(`^${name}`) }), {
    target: { value },
  });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const settle = () => act(() => new Promise((done) => setTimeout(done, 0)));
const pickStep = (name: string) => act(() => select({ kind: "step", part: "plate", name }));
const view = () => screen.getByRole("region", { name: "3D view" });
/** Clicks in the view, right where this place is. */
function clickAt(...place: [number, number, number]) {
  const { x, y } = pixelOf(new Vector3(...place), lensOf(view()));
  fireEvent.click(view(), { clientX: x, clientY: y });
}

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
const change = (file: EcadFile) => act(() => useServer.setState({ file }));
function start(id: string) {
  pickStep(id);
  run("revolve");
}

beforeEach(() => {
  looked = [];
  answer = solidsWith();
  useSketch.setState(useSketch.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  useView.setState({ pose: HOME, orthographic: false, facing: false, aspect: 800 / 600 });
  open();
  render(<App />);
  vi.spyOn(view(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
});
afterEach(() => {
  act(() => {
    useExtrude.setState({ draft: undefined });
    hideAreas();
  });
  cleanup();
});

test("a center line is the axis right away, and a full turn makes a part", async () => {
  start("lined");
  expect(draft()).toMatchObject({ target: "lined/l5", operation: "new", isPickingTarget: false });
  expect(screen.getByRole("form", { name: "Revolve" })).toBeTruthy();
  await settle();
  expect(looked.at(-1)?.documents[0]?.steps.at(-1)).toMatchObject({ kind: "revolve" });
  expect(steps()).toHaveLength(6);
  press("Enter");
  expect(last()).toEqual({
    id: "revolve-1",
    name: "Revolve 1",
    kind: "revolve",
    part: "part-1",
    operation: "new",
    sketch: "lined",
    axis: "lined/l5",
    extent: { kind: "full" },
  });
  expect(useSelection.getState().selected).toMatchObject([{ kind: "step", name: "revolve-1" }]);
  act(() => void undo());
  expect(openFile()).toEqual(base);
});

test("without one it asks for an axis, and Enter says so", () => {
  start("bare");
  expect(draft()).toMatchObject({ target: undefined, operation: "add", isPickingTarget: true });
  expect(screen.getByText("Click a line, an edge or an axis to turn around.")).toBeTruthy();
  press("Enter");
  expect(notice()).toBe("Pick a line, an edge or an axis to turn around.");
  expect(isExtruding()).toBe(true);
});

test("a line of the sketch, also when something was made from that before", () => {
  open(withSteps(groove));
  start("bare");
  clickAt(10, 0, 5);
  expect(draft()).toMatchObject({ target: "bare/l4", isPickingTarget: false });
  expect(button(/^Around/).textContent).toBe("Line of Bare");
});

test("an axis that a step made, the axes of the origin and an edge", () => {
  start("bare");
  clickAt(30, 0, 10);
  expect(draft().target).toBe("pin/axis");
  fireEvent.click(button(/^Around/));
  clickAt(0, 0, 40);
  expect(draft().target).toBe("Z");
  fireEvent.click(button(/^Around/));
  act(switchAxes); // They would be in the way.
  clickAt(5, 0, 0); // The lower edge of the plate, which is on the x axis.
  expect(draft().target).toBe("plate/l1 & plate/bottom");
});

test("an axis can be picked in the list, also a hidden one, if it is in the plane of the sketch", () => {
  start("bare");
  act(switchAxes);
  act(() => void takeListed(originThing("Y")));
  expect(notice()).toBe("That doesn't lie in the plane of the sketch. Pick a line that does.");
  act(() => void takeListed({ kind: "step", part: "", name: "pin" }));
  expect(draft().target).toBe("pin/axis");
  // It asks for nothing now, so the click is for the list itself.
  expect(takeListed(originThing("Z"))).toBe(false);
  fireEvent.click(button(/^Around/));
  act(() => void takeListed(originThing("Z")));
  expect(draft().target).toBe("Z");
});

test("the axes of the origin are buttons too, but only those in the plane of the sketch", () => {
  start("bare");
  expect(screen.queryByRole("button", { name: "Y axis" })).toBeNull();
  fireEvent.focus(button("X axis"));
  expect(useAimedAxis.getState().aimed?.on).toBe("X");
  fireEvent.click(button("Z axis"));
  expect(draft().target).toBe("Z");
  expect(useAimedAxis.getState().aimed).toBeUndefined();
  expect(screen.queryByRole("button", { name: "X axis" })).toBeNull();
});

test("what isn't in the plane of the sketch is refused, with why", () => {
  start("bare");
  act(switchAxes); // They would be in the way.
  const solids = solidsWith();
  solids.axes = [{ id: "pin", at: [30, 8, 0], way: [0, 0, 1] }];
  act(() => useServer.setState({ solids }));
  clickAt(30, 8, 10);
  expect(draft().target).toBeUndefined();
  clickAt(5, 0, 10); // The upper edge, and this one is in it.
  expect(draft().target).toBe("plate/l1 & plate/top");
});

test("how far it turns, with a formula, and both ways", () => {
  start("lined");
  expect(screen.queryByRole("textbox", { name: /^Angle/ })).toBeNull();
  pick("Turns", "angle");
  type("Angle", "swing * 2");
  fireEvent.click(screen.getByRole("checkbox", { name: "Turn the opposite way" }));
  press("Enter");
  expect(last()).toMatchObject({ extent: { kind: "angle", angle: "swing * 2" }, reverse: true });

  act(() => useServer.setState({ solids: solidsWith(), saved: true, isBuilding: false }));
  pickStep("revolve-1");
  run("editRevolve");
  expect(draft()).toMatchObject({ kind: "revolve", turns: "angle", angle: "swing * 2" });
  pick("Turns", "both");
  // Half each way is the same from either side.
  expect(screen.queryByRole("checkbox", { name: "Turn the opposite way" })).toBeNull();
  press("Enter");
  expect(last()).toMatchObject({ extent: { angle: "swing * 2", both_ways: true } });
});

test.each([
  ["0", "It has to be more than 0."],
  ["361", "It can be 360 at most."],
])("an angle of %s isn't taken", (angle, message) => {
  start("lined");
  pick("Turns", "angle");
  type("Angle", angle);
  press("Enter");
  expect(notice()).toBe(message);
  expect(steps()).toHaveLength(5);
});

test("a cut keeps its way from a plane or a face, and is still called a revolve", () => {
  start("bare");
  fireEvent.click(button("Z axis"));
  fireEvent.click(button("Cut"));
  expect(draft().reverse).toBe(false);
  press("Enter");
  expect(last()).toMatchObject({
    name: "Revolve 1",
    kind: "revolve",
    operation: "cut",
    part: "plate",
  });
});

test("another sketch brings its own center line, but keeps an axis of elsewhere", () => {
  start("lined");
  pick("Sketch", "bare");
  expect(draft()).toMatchObject({ target: undefined, isPickingTarget: true });
  fireEvent.click(button("Z axis"));
  pick("Sketch", "lined");
  expect(draft()).toMatchObject({ target: "Z", isPickingTarget: false });
});

test("an axis that isn't in the plane of another sketch gives way to its center line", () => {
  open(withSteps({ ...square("flat", "Flat", true), on: "XY" }));
  const solids = solidsWith();
  const flat: Solids["sketches"][number] = {
    ...solids.sketches[0]!,
    id: "flat",
    plane: { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
  };
  act(() => useServer.setState({ solids: { ...solids, sketches: [...solids.sketches, flat] } }));
  start("bare");
  fireEvent.click(button("Z axis"));
  pick("Sketch", "flat");
  expect(draft()).toMatchObject({ target: "flat/l5", isPickingTarget: false });
});

test("a sketch is needed if a revolve elsewhere turns around one of its lines", () => {
  const document = withSteps({ ...groove, axis: "lined/l5" }).documents[0];
  expect(holdsOthers("lined", document)).toBe(true);
  expect(holdsOthers("outline", document)).toBe(false);
});

test("a lost axis can be picked again, from the list as well", async () => {
  const where = "documents/d/steps/groove/axis";
  const lost: Revolve = { ...groove, axis: "plate/l1 & plate/l9" };
  const choices = [{ kind: "edge", part: "plate", name: "plate/l1 & plate/top" }] as const;
  open(withSteps(lost), [{ where, message: "There's no such edge.", choices: [...choices] }]);
  fireEvent.click(button(/^Pick again/));
  expect(draft()).toMatchObject({
    id: "groove",
    target: undefined,
    lost: "plate/l1 & plate/l9",
    isPickingTarget: true,
  });
  expect(screen.getByText(/Edge of Plate push, which it turned around, isn't there/)).toBeTruthy();
  await settle();
  expect(looked.at(-1)?.documents[0]?.steps.map(({ id }) => id)).not.toContain("groove");
  fireEvent.click(screen.getByRole("radio", { name: "Top of Plate push" }));
  press("Enter");
  expect(last()).toMatchObject({ id: "groove", axis: "plate/l1 & plate/top", reverse: true });
});

test("an axis that is there but doesn't work stays picked, with what is wrong", async () => {
  const where = "documents/d/steps/groove/axis";
  const message = "It doesn't lie in the plane of the sketch.";
  const problems: Problem[] = [{ where, message, choices: [] }];
  open(withSteps({ ...groove, axis: "Y" }), problems);
  answer = solidsWith(problems);
  fireEvent.click(button(/^Pick again/));
  expect(draft()).toMatchObject({ target: "Y", isPickingTarget: false });
  await settle();
  expect(document.querySelector("form output")!.textContent).toBe(message);
});

test("something made by the step itself, or later, can't be its axis", () => {
  const later: Step = { ...axis, id: "late", name: "Late" };
  open(withSteps(groove, later));
  const solids = solidsWith();
  solids.axes = [{ id: "late", at: [30, 0, 0], way: [0, 0, 1] }];
  act(() => useServer.setState({ solids }));
  pickStep("groove");
  run("editRevolve");
  fireEvent.click(button(/^Around/));
  clickAt(30, 0, 10);
  expect(notice()).toContain("made by this step or a later one");
  expect(draft().target).toBe("bare/l4");
});

test("it follows new ids, new names of variables and another axis from elsewhere", () => {
  open(withSteps({ ...groove, extent: { kind: "angle", angle: "swing" } }));
  pickStep("groove");
  run("editRevolve");
  change(changeVariable(openFile()!, openFile()!.variables[0]!, { name: "sweep", value: 45 }));
  expect(draft().angle).toBe("sweep");
  const newIds = [
    { where: ["documents", "d", "steps", "bare"], id: "bare-2" },
    { where: ["documents", "d", "steps", "bare", "shapes", "l4"], id: "l8" },
  ];
  act(() => useServer.setState({ file: changeIds(openFile()!, newIds), newIds }));
  expect(draft()).toMatchObject({ sketch: "bare-2", target: "bare-2/l8" });
  const file = openFile()!;
  const [home] = file.documents;
  const moved = home!.steps.map((step) => (step.id === "groove" ? { ...step, axis: "X" } : step));
  change({ ...file, documents: [{ ...home!, steps: moved }] });
  expect(draft().target).toBe("X");
});

test("there is no arrow to drag, and the ends and sides have names", () => {
  start("lined");
  expect(arrowOf(draft(), 100)).toBeUndefined();
  const home = withSteps({ ...groove, operation: "add" }).documents[0];
  const nameOf = (name: string) => describe({ kind: "face", part: "plate", name }, home);
  expect(["start", "end", "l1"].map((side) => nameOf(`groove/${side}`))).toEqual([
    "Start of Groove",
    "End of Groove",
    "Side of Groove",
  ]);
});

test("an axis that is taken out of its sketch is said", () => {
  const home = withSteps(groove).documents[0]!;
  const was = square("bare", "Bare", false);
  const now = { ...was, shapes: was.shapes.filter(({ id }) => id !== "l4") };
  const kept = home.steps.map((step) => (step.id === "bare" ? now : step));
  expect(sayWhatLost(was, { ...home, steps: kept })).toBe(
    "Groove needs something that this took away. Pick it again.",
  );
});

test("the commands open the kind that they are for", () => {
  open(withSteps(groove));
  pickStep("groove");
  run("editExtrude");
  expect(notice()).toBe("Select an extrude in the list first.");
  pickStep("plate");
  run("editRevolve");
  expect(notice()).toBe("Select a revolve in the list first.");
  start("bare");
  expect(button(/^Extrude/).getAttribute("aria-pressed")).not.toBe("true");
  expect(button("More in Solid").getAttribute("aria-description")).toBe("Revolve is in use");
  run("plane");
  expect(draft()).toBeUndefined();
});
