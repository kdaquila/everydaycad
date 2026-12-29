import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { solidForTest } from "@/model/solidForTest";
import type { EcadFile, Extrude, Part, Position } from "@/format";
import { shownParts } from "@/model/open";
import { usePreview } from "@/model/preview";
import { useLastClick } from "@/model/lastClick";
import { select, useSelection } from "@/model/selection";
import { isMoving } from "@/move/state";
import type { Problem } from "@/server/messages";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { changeVariable } from "@/state/edits";
import { openFile, placeParts, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { say, startingWindow, useWindow } from "@/state/window";
import { HOME } from "@/view/orbit";
import { lensOf } from "@/view/lens";
import { useView } from "@/view/view";

import { isDrilling, useHole } from "./state";

const [WIDTH, HEIGHT] = [800, 600];

const base: EcadFile = {
  version: 1,
  variables: [{ name: "bolt", value: 3 }],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [{ id: "plate", name: "Plate" }],
      steps: [
        {
          id: "outline",
          name: "Sketch 1",
          kind: "sketch",
          on: "XY",
          points: [{ id: "p1", at: [5, 5] }],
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
          extent: { kind: "distance", distance: "bolt + 7" },
        },
      ],
      joints: [],
    },
  ],
};

/** The cube, with a flat top and front, and a round edge on the top. */
function cube(): Solid {
  const solid = solidForTest("plate");
  const [top, ...others] = solid.faces;
  const [rim, ...edges] = solid.edges;
  return {
    ...solid,
    faces: [
      {
        ...top!,
        plane: { at: [0, 0, 10], x: [1, 0, 0], y: [0, 1, 0] },
        center: [5, 5, 10],
      },
      ...others,
    ],
    edges: [{ ...rim!, center: [2, 8, 10], radius: 1 }, ...edges],
  };
}
const solidsWith = (problems: Problem[] = []): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts: [cube()],
  sketches: [],
  problems,
});

let looked: EcadFile[];
let answer: Solids | string | null;

const view = () => screen.getByRole("region", { name: "3D view" });
const steps = () => openFile()!.documents[0]!.steps;
const made = () => steps().slice(2);
const cut = () => made().find((step): step is Extrude => step.kind === "extrude")!;
const draft = () => useHole.getState().draft!;
const notice = () => useWindow.getState().notice;
const press = (key: string) => fireEvent.keyDown(document.body, { key });
const start = () => act(() => runCommand(commandOf("hole")));
/** Without the copy for screen readers at OK. */
const shown = (text: string) => screen.queryAllByText(text, { ignore: "[hidden]" });
const box = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name: new RegExp(`^${name}`) });
const type = (name: string, value: string) => fireEvent.change(box(name), { target: { value } });
const pick = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } });
const button = (name: string) => screen.getByRole("button", { name });
const isMovedNow = () => shownParts()[0]!.place !== undefined;
const settle = () => act(() => new Promise((done) => setTimeout(done, 0)));
const nextFrame = () => act(() => new Promise((done) => requestAnimationFrame(done)));

/** Where a place on the top of the cube is in the window. */
function onTop([x, y]: Position, z = 10) {
  const place = new Vector3(x, y, z).project(lensOf(view()).camera);
  return { clientX: ((place.x + 1) / 2) * WIDTH, clientY: ((1 - place.y) / 2) * HEIGHT };
}
function click(at: Position, more: { ctrlKey?: boolean } = {}) {
  const mouse = { ...onTop(at), ...more };
  fireEvent.pointerDown(view(), { ...mouse, button: 0, buttons: 1 });
  fireEvent.pointerUp(view(), mouse);
  fireEvent.click(view(), { ...mouse, detail: 1 });
}

beforeEach(() => {
  useHole.setState(useHole.getInitialState(), true);
  useLastClick.setState(useLastClick.getInitialState(), true);
  useSketch.setState(useSketch.getInitialState(), true);
  usePreview.setState({ preview: undefined });
  useWindow.setState(startingWindow(1366));
  // From above, 25 mm away, so that the squares are 1 mm.
  useView.setState({
    pose: { ...HOME, target: new Vector3(5, 5, 10), distance: 25, pitch: Math.PI / 2 },
    aspect: WIDTH / HEIGHT,
  });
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

test("clicked spots become one sketch and one extrude, and nothing says hole", async () => {
  start();
  pick("Screw", "M3");
  expect(button("OK")).toHaveProperty("ariaDisabled", "true");
  click([3, 3]);
  click([7.1, 6.9]);
  await settle();
  expect(openFile()).toBe(base);
  expect(usePreview.getState().preview?.step).toBe("extrude-1");

  press("Enter");
  expect(made()).toEqual([
    {
      id: "sketch-2",
      name: "Sketch 2",
      kind: "sketch",
      part: "plate",
      on: "plate/top",
      points: [
        { id: "p1", at: [3, 3] },
        { id: "p2", at: [7, 7] },
      ],
      shapes: [
        { id: "o1", kind: "circle", center: "p1", radius: 1.7 },
        { id: "o2", kind: "circle", center: "p2", radius: 1.7 },
      ],
      constraints: [{ id: "c1", kind: "equal", items: ["o1", "o2"] }],
      dimensions: [{ id: "d1", kind: "diameter", items: ["o1"], value: 3.4 }],
    },
    {
      id: "extrude-1",
      name: "Extrude 1",
      kind: "extrude",
      part: "plate",
      operation: "cut",
      sketch: "sketch-2",
      extent: { kind: "all" },
      reverse: true,
    },
  ]);
  expect(JSON.stringify(openFile()).toLowerCase()).not.toContain("hole");
  expect(isDrilling()).toBe(false);
  expect(useSelection.getState().selected).toEqual([
    { kind: "step", part: "plate", name: "extrude-1" },
  ]);
  act(() => void undo());
  expect(openFile()).toEqual(base);
});

test("a counterbore and a countersink are widths of the cut", () => {
  start();
  click([5, 5]);
  fireEvent.click(button("Counterbore"));
  expect([box("Head width").value, box("Head depth").value]).toEqual(["11", "6.4"]);
  pick("Screw", "M3");
  pick("Fit", "loose");
  expect(box("Diameter").value).toBe("3.6");
  fireEvent.click(button("Countersink"));
  expect([box("Head width").value, box("Angle").value]).toEqual(["6.94", "90"]);
  type("Angle", "82");
  pick("Goes", "distance");
  type("Distance", "bolt * 2");
  press("Enter");
  expect(cut()).toMatchObject({
    extent: { kind: "distance", distance: "bolt * 2" },
    widths: [{ id: "w1", diameter: 6.94, taper: 41 }],
  });
  expect(cut().widths?.[0]).not.toHaveProperty("depth");

  start();
  click([5, 5]);
  fireEvent.click(button("Counterbore"));
  type("Head depth", "bolt");
  press("Enter");
  expect(steps().at(-1)).toMatchObject({ widths: [{ id: "w2", diameter: 11, depth: "bolt" }] });
});

test("a size that is typed is no longer for a screw", () => {
  start();
  type("Diameter", "7.5");
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Screw" }).value).toBe("");
  expect(screen.queryByRole("combobox", { name: "Fit" })).toBeNull();
  fireEvent.click(button("Counterbore"));
  expect([box("Head width").value, box("Head depth").value]).toEqual(["15", "7.5"]);
  type("Head width", "7");
  expect(screen.getByText("It has to be wider than the hole.")).not.toBeNull();
  type("Head width", "9");
  pick("Goes", "distance");
  type("Distance", "7");
  expect(shown("It can't be deeper than the hole.")).toHaveLength(1);
  type("Distance", "8");
  expect(shown("It can't be deeper than the hole.")).toHaveLength(0);
  fireEvent.click(button("Countersink"));
  expect(box("Head width").value).toBe("9");
});

test("the head goes along with a formula", () => {
  start();
  type("Diameter", "bolt");
  fireEvent.click(button("Counterbore"));
  expect([box("Head width").value, box("Head depth").value]).toEqual(["bolt * 2", "bolt"]);
  click([5, 5]);
  press("Enter");
  expect(cut().widths).toEqual([{ id: "w1", diameter: "bolt * 2", depth: "bolt" }]);
});

test("a screw without a published counterbore isn't offered for one", () => {
  start();
  pick("Screw", "M2");
  expect(box("Diameter").value).toBe("2.4");
  fireEvent.click(button("Counterbore"));
  const names = [...screen.getByRole<HTMLSelectElement>("combobox", { name: "Screw" }).options];
  expect(names.map(({ value }) => value)).toEqual(["", "M3", "M4", "M5", "M6", "M8", "M10", "M12"]);
  expect([draft().screw, box("Diameter").value, box("Head width").value]).toEqual([
    "",
    "2.4",
    "4.8",
  ]);
});

test("a spot lands on round edges and the middle of the face, and Ctrl leaves it free", () => {
  start();
  pick("Screw", "M2");
  click([2.12, 8.1]);
  expect(draft().spots).toEqual([[2, 8]]);
  click([5.1, 4.95]);
  expect(draft().spots).toHaveLength(2);
  expect(draft().spots[1]).toEqual([5, 5]);
  click([8.13, 1.88], { ctrlKey: true });
  expect(draft().spots[2]).toEqual([expect.closeTo(8.13, 1), expect.closeTo(1.88, 1)]);
  expect(draft().spots[2]).not.toEqual([8, 2]);
});

test("clicking a hole takes it out, and so does its button", () => {
  start();
  pick("Screw", "M2");
  click([2, 2]);
  click([8, 8]);
  click([2.5, 2.5]);
  expect(draft().spots).toEqual([[8, 8]]);
  fireEvent.click(button("Remove spot 1"));
  expect(draft().spots).toEqual([]);
  press("Escape");
  expect(isDrilling()).toBe(false);
  expect(openFile()).toBe(base);
});

test("it starts where a face was just clicked", () => {
  click([3.1, 3.1]);
  expect(useSelection.getState().selected).toMatchObject([{ name: "plate/top" }]);
  start();
  expect(draft()).toMatchObject({ on: "plate/top", part: "plate", spots: [[3, 3]] });
  press("Escape");
  expect(made()).toHaveLength(2);
});

test("the mouse shows where the next hole would go", async () => {
  start();
  fireEvent.pointerMove(view(), { ...onTop([3, 3]), buttons: 0 });
  await nextFrame();
  expect(useHole.getState().aimed).toEqual({ on: "plate/top", part: "plate", at: [3, 3] });
  fireEvent.pointerLeave(view());
  expect(useHole.getState().aimed).toBeUndefined();
});

test("what is wrong is said at the field that it is about", async () => {
  const at = "documents/d/steps";
  start();
  click([5, 5]);
  fireEvent.click(button("Counterbore"));
  answer = solidsWith([{ where: `${at}/extrude-1/widths/w1/depth`, message: "Too deep." }]);
  type("Head depth", "50");
  await settle();
  expect(box("Head depth").getAttribute("aria-invalid")).toBe("true");
  expect(shown("Too deep.")).toHaveLength(1);
  press("Enter");
  expect(notice()).toBe("Too deep.");
  expect(isDrilling()).toBe(true);

  answer = solidsWith([
    { where: `${at}/sketch-2/dimensions/d1/value`, message: "No such name." },
    { where: `${at}/extrude-1/sketch`, message: "Its sketch has a problem." },
  ]);
  type("Diameter", "nut");
  // The second question only goes out a moment after the first.
  await waitFor(() => expect(shown("No such name.")).toHaveLength(1));
  expect(box("Diameter").getAttribute("aria-invalid")).toBe("true");
  expect(screen.queryByText(/won't work after this/)).toBeNull();
});

test("a variable that gets another name does so here too", () => {
  start();
  type("Diameter", "bolt + 1");
  act(() => {
    const file = changeVariable(openFile()!, openFile()!.variables[0]!, { name: "pin", value: 3 });
    useServer.setState({ file });
  });
  expect(box("Diameter").value).toBe("pin + 1");
});

test("it closes with its document", () => {
  start();
  click([5, 5]);
  act(() => useServer.setState({ file: { ...base, documents: [] } }));
  expect(isDrilling()).toBe(false);
});

const worked: Record<string, number> = { bolt: 3, "bolt * 2": 6, "bolt - 3": 0 };

/** Lets the engine work out formulas with `bolt`, which is 3. */
function workOut() {
  useServer.setState({
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only this question is asked.
    askSketch: ((_: string, { formulas }: { formulas: string[] }) =>
      Promise.resolve({
        results: formulas.map((formula) => ({ value: worked[formula] })),
      })) as unknown as ReturnType<typeof useServer.getState>["askSketch"],
  });
}

test("sizes are compared by what their formulas come to", async () => {
  workOut();
  start();
  click([5, 5]);
  fireEvent.click(button("Counterbore"));
  type("Head width", "bolt * 2");
  await settle();
  expect(shown("It has to be wider than the hole.")).toHaveLength(1);
  press("Enter");
  expect(isDrilling()).toBe(true);
  act(() => say(""));
  type("Diameter", "bolt");
  await settle();
  expect(shown("It has to be wider than the hole.")).toHaveLength(0);
  type("Diameter", "bolt - 3");
  await settle();
  expect(shown("It has to be more than 0.")).toHaveLength(1);
});

test("holes that touch say so, and can be made smaller", () => {
  start();
  type("Diameter", "4");
  click([2, 5]);
  click([6, 5]);
  expect(shown("Two holes touch. Take one out, or make them smaller.")).toHaveLength(1);
  press("Enter");
  expect(isDrilling()).toBe(true);
  act(() => say(""));
  type("Diameter", "3.9");
  expect(shown("Two holes touch. Take one out, or make them smaller.")).toHaveLength(0);
  press("Enter");
  expect(made()).toHaveLength(2);
});

test("a face that was clicked near a round edge starts at its center", () => {
  click([2.12, 8.1], { ctrlKey: false });
  start();
  expect(draft().spots).toEqual([[2, 8]]);
});

test("a click that lands on a hole takes it out, also from just outside it", () => {
  start();
  type("Diameter", "0.1");
  click([5, 5]);
  // More than 8 pixels away, but the middle of the face reaches 13.
  const { clientX, clientY } = onTop([5, 5]);
  const mouse = { clientX: clientX + 10, clientY };
  fireEvent.click(view(), { ...mouse, detail: 1 });
  expect(draft().spots).toEqual([]);
});

test("a head width that was typed for a countersink stays for a counterbore", () => {
  start();
  type("Diameter", "6");
  fireEvent.click(button("Countersink"));
  type("Head width", "15");
  fireEvent.click(button("Counterbore"));
  expect([box("Head width").value, box("Head depth").value]).toEqual(["15", "6"]);
});

test("when the face is gone, a click on another one starts again", () => {
  start();
  click([5, 5]);
  const solid = cube();
  const faces = solid.faces.map((face, at) => (at ? face : { ...face, name: "plate/other" }));
  act(() => useServer.setState({ solids: { ...solidsWith(), parts: [{ ...solid, faces }] } }));
  expect(shown("That face is gone. Click another one to start again.")).toHaveLength(1);
  click([3, 3]);
  expect(draft()).toMatchObject({ on: "plate/other", spots: [[3, 3]] });
});

test("a hole in a moved part goes where it was clicked, on the part as it was drawn", () => {
  const place = { moved: [3, 0, 0] } satisfies Part["place"];
  act(() => placeParts({ plate: place }));
  // It is shown 3 mm to the right, so this is at 4, 6 of the part itself.
  click([7, 6]);
  expect(isMovedNow()).toBe(true);
  start();
  expect(isMovedNow()).toBe(false);
  expect(screen.getByText(/Plate is shown where it was drawn/)).toBeDefined();
  expect(draft().spots).toEqual([[4, 6]]);
  // From here on it is clicked where it was drawn.
  click([7, 3]);
  expect(draft().spots).toEqual([
    [4, 6],
    [7, 3],
  ]);
  type("Diameter", "1");
  press("Escape");
  expect(isDrilling()).toBe(false);
  expect(cut().part).toBe("plate");
  expect(openFile()!.documents[0]!.parts[0]!.place).toEqual(place);
  expect(isMovedNow()).toBe(true);
  act(() => void undo());
  expect(made()).toEqual([]);
  expect(openFile()!.documents[0]!.parts[0]!.place).toEqual(place);
});

test("moving parts waits for the hole, and a hole puts moving away", () => {
  act(() => runCommand(commandOf("movePart")));
  expect(isMoving()).toBe(true);
  start();
  expect([isMoving(), isDrilling()]).toEqual([false, true]);
  act(() => runCommand(commandOf("movePart")));
  expect([isMoving(), isDrilling()]).toEqual([false, true]);
  press("Escape");
  act(() => runCommand(commandOf("movePart")));
  expect([isMoving(), isDrilling()]).toEqual([true, false]);
  press("Escape");
  expect(isMoving()).toBe(false);
});
