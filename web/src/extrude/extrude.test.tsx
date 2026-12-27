import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { hideAreas } from "@/area/mode";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile, Extrude, Position, Sketch } from "@/format";
import { usePreview } from "@/model/preview";
import { select, useSelection } from "@/model/selection";
import type { AreaShape, Problem } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { ORIGIN_PLANES, toPixel } from "@/sketch/plane";
import { cancelSketch, editSketch } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { changeIds, changeVariable } from "@/state/edits";
import { changeSketch, openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { HOME } from "@/view/orbit";
import { useView } from "@/view/view";

import { alongLine, arrowOf, draggedTo } from "./arrow";
import { chooseShown } from "./mode";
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
  version: 1,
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
  size: 100,
  outlines: [
    [
      [-5, -5],
      [5, -5],
      [5, 5],
      [-5, 5],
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
const type = (name: string, value: string) => fireEvent.change(box(name), { target: { value } });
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
  expect(steps()).toHaveLength(4); // It is only shown so far.
  expect(looked.at(-1)?.documents[0]?.steps).toHaveLength(5);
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

test("a loose sketch makes a part, and goes along with it", () => {
  start("loose");
  expect(draft().operation).toBe("new");
  press("Enter");
  expect(openFile()!.documents[0]!.parts).toEqual([
    { id: "plate", name: "Plate" },
    { id: "part-1", name: "Part 1" },
  ]);
  expect(last()).toMatchObject({ operation: "new", part: "part-1", sketch: "loose" });
  expect(steps()[3]).toMatchObject({ id: "loose", part: "part-1" });
});

test("a cut from a face goes into the part, and through everything only when it cuts", () => {
  start();
  expect(screen.queryByRole("option", { name: "Through everything" })).toBeNull();
  fireEvent.click(button("Cut"));
  pick("Goes", "all");
  press("Enter");
  expect(last()).toMatchObject({
    name: "Cut 1",
    operation: "cut",
    reverse: true,
    extent: { kind: "all" },
  });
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

test("up to a face that is clicked, which has to be there before the step", () => {
  start();
  pick("Goes", "face");
  press("Enter");
  expect(notice()).toBe("Pick the face that it goes up to.");
  face("plate/bottom");
  expect(draft()).toMatchObject({ face: "plate/bottom", isPickingFace: false });
  press("Enter");
  expect(last()).toMatchObject({ extent: { kind: "face", face: "plate/bottom" } });

  pickStep("plate");
  run("editExtrude");
  pick("Goes", "face");
  face("extrude-1/top");
  expect(notice()).toContain("made by this step or a later one");
  expect(draft().face).toBeUndefined();
});

test("a face that can't be told from another isn't taken", () => {
  start();
  pick("Goes", "face");
  face("plate/o1 (1 of 2)");
  expect(draft().face).toBeUndefined();
  expect(notice()).toContain("looks just like this");
});

test("a lost face can be picked again, from the list as well", async () => {
  const where = "documents/d/steps/cut/extent/face";
  const choices = [{ kind: "face", part: "plate", name: "plate/top" }] as const;
  open(withStep(cut), [{ where, message: "There's no plate/bottom.", choices: [...choices] }]);
  fireEvent.click(button(/^Pick again/));
  expect(draft()).toMatchObject({ id: "cut", lost: "plate/bottom", isPickingFace: true });
  expect(screen.getByText(/It went up to plate\/bottom, which isn't there any more/)).toBeTruthy();
  await settle();
  // To pick from, the view shows the parts as they were before the step.
  expect(looked.at(-1)?.documents[0]?.steps.map(({ id }) => id)).not.toContain("cut");
  fireEvent.click(screen.getByRole("radio", { name: /plate\/top/ }));
  press("Enter");
  expect(last()).toMatchObject({ id: "cut", extent: { kind: "face", face: "plate/top" } });
});

test("what the engine finds wrong is said, and stops OK", async () => {
  answer = solidsWith([{ where: "documents/d/steps/extrude-1", message: "It misses the part." }]);
  start();
  await settle();
  expect(said()).toBe("It misses the part.");
  press("Enter");
  expect(notice()).toBe("It misses the part.");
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

test("the preview stays until what was saved is built, and Cancel takes it away", async () => {
  start();
  await settle();
  const shown = usePreview.getState().preview;
  expect(shown?.step).toBe("extrude-1");
  press("Enter");
  expect(usePreview.getState().preview?.solids).toBe(shown?.solids);
  act(() => useServer.setState({ solids: solidsWith() }));
  expect(usePreview.getState().preview).toBeUndefined();

  start();
  await settle();
  expect(looked).toHaveLength(1); // The areas may still change.
  act(() => useServer.setState({ saved: true }));
  await settle();
  expect(usePreview.getState().preview).toBeDefined();
  fireEvent.click(button("Cancel"));
  expect(usePreview.getState().preview).toBeUndefined();
  expect(steps()).toHaveLength(5);
});

test("a step opens with everything that it has, and OK alone changes nothing", () => {
  const full: Extrude = {
    ...cut,
    operation: "add",
    extent: { kind: "distance", distance: "height", back: 1 },
    keep_lines: true,
  };
  const file = withStep(full);
  open(file);
  fireEvent.doubleClick(button("Slot"));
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
    press("Enter");
    expect(notice()).toBe(problem);
  }
  expect(steps()).toHaveLength(4);
});

test("Esc drops what wasn't touched, and keeps what was", () => {
  start();
  press("Escape");
  expect(steps()).toHaveLength(4);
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
  expect(draft()).toMatchObject({ id: "cut-2", face: "plate-2/bottom" });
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
  "cancelling a sketch says which steps used what it takes away: %s",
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
    act(cancelSketch);
    const wanted = expected && ` ${expected} something that this took away. Pick it again.`;
    expect(notice()).toBe(`Undid the changes to Boss. Ctrl+Z brings them back.${wanted}`);
  },
);

test("cancelling a sketch says so when it leaves nothing to extrude", () => {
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
  act(cancelSketch);
  expect(notice()).toContain("Push has nothing left to push in Loose.");
});
