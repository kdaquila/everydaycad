import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { toggleArea } from "@/area/mode";
import { choose, chooseOperation, editExtrude, startExtrude, startRevolve } from "@/extrude/mode";
import { useExtrude } from "@/extrude/state";
import type { EcadFile, Sketch, Step } from "@/format";
import { useSelection } from "@/model/selection";
import { editSketch } from "@/sketch/mode";
import type { Problem } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { openFile, redo, renameStep, undo, useFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

/* What every tool has in common that saves as it goes, tried with Extrude. */

const outline: Sketch = {
  id: "outline",
  name: "Outline",
  kind: "sketch",
  on: "XY",
  points: [{ id: "p1", at: [0, 0] }],
  shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
  constraints: [],
  dimensions: [],
};
const plate: Step = {
  id: "plate",
  name: "Plate",
  kind: "extrude",
  part: "plate",
  operation: "new",
  sketch: "outline",
  extent: { kind: "distance", distance: 3 },
};
const file: EcadFile = {
  version: 2,
  variables: [],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [{ id: "plate", name: "Plate" }],
      steps: [outline, plate, { ...outline, id: "boss", name: "Boss" }],
      joints: [],
    },
  ],
};
const solidsWith = (problems: Problem[] = []): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts: [],
  problems,
  sketches: ["outline", "boss"].map((id) => ({
    id,
    plane: { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
    outline: [],
    points: {},
    radii: {},
    outside: {},
    areas: [{ around: ["o1"], size: 78, outlines: [], is_in_whole: true }],
  })),
});

let answer: Solids;
beforeEach(() => {
  vi.useFakeTimers();
  answer = solidsWith();
  useWindow.setState(startingWindow(1366));
  openForTest(file);
  useServer.setState({ solids: solidsWith(), showPreview: () => Promise.resolve(answer) });
  render(<App />);
});
afterEach(() => {
  act(() => useExtrude.setState({ draft: undefined }));
  cleanup();
  vi.useRealTimers();
});

const wait = (time: number) => act(() => vi.advanceTimersByTimeAsync(time));
const home = () => openFile()!.documents[0]!;
const last = () => home().steps.at(-1);
const draft = () => useExtrude.getState().draft;
const past = () => useFile.getState().past.length;
const distance = () => screen.getByRole<HTMLInputElement>("textbox", { name: /^Distance/ });
const type = (value: string) => fireEvent.input(distance(), { target: { value } });
const back = () => act(() => void undo());
const forth = () => act(() => redo());
async function start() {
  act(startExtrude);
  await wait(10);
}
async function edit() {
  act(() => editExtrude("plate"));
  await wait(10);
}
const own = () => home().steps[1];
const press = (key: string, element: Element = document.body) =>
  fireEvent.keyDown(element, { key });
const button = (name: string) => screen.queryByRole("button", { name });

test("a new step is only there after OK, as one step to undo", async () => {
  await start();
  act(() => chooseOperation("cut"));
  type("14");
  await wait(1000);
  expect(openFile()).toBe(file);
  fireEvent.click(button("OK")!);
  expect(last()).toMatchObject({ id: "extrude-1", operation: "cut", extent: { distance: 14 } });
  expect(draft()).toBeUndefined();
  expect(useSelection.getState().selected).toMatchObject([{ kind: "step", name: "extrude-1" }]);
  expect(past()).toBe(1);
  back();
  expect(openFile()).toBe(file);
});

test("Enter makes a new step too, also from a field", async () => {
  await start();
  press("Enter");
  expect(last()).toMatchObject({ id: "extrude-1", extent: { distance: 10 } });
  back();
  await start();
  type("12");
  fireEvent.submit(screen.getByRole("form"));
  expect(last()).toMatchObject({ id: "extrude-1", extent: { distance: 12 } });
});

const ways = {
  "the red X": () => fireEvent.click(button("Cancel")!),
  Esc: () => press("Escape"),
  "another tool": () => act(startRevolve),
  "editing something else": () => act(() => editExtrude("plate")),
  "a sketch": () => act(() => editSketch("boss")),
};
test.each(Object.entries(ways))("%s gives up a new step, without a word", async (_, leave) => {
  await start();
  type("14");
  await wait(1000);
  leave();
  await wait(1000);
  expect(openFile()).toBe(file);
  expect(past()).toBe(0);
  expect(useWindow.getState().notice).toBe("");
  expect(draft()?.distance).not.toBe("14");
});

test("OK is grey while a new step can't be made, and says why", async () => {
  answer = solidsWith([{ where: "documents/d/steps/extrude-1", message: "It misses." }]);
  await start();
  await wait(400);
  expect(button("OK")!.getAttribute("aria-disabled")).toBe("true");
  press("Enter");
  expect(openFile()).toBe(file);
  expect(useWindow.getState().notice).toBe("It misses.");
  expect(draft()).toBeDefined();
  answer = solidsWith();
  type("4");
  await wait(1000);
  expect(button("OK")!.getAttribute("aria-disabled")).not.toBe("true");
});

test("what is there already has no OK, and every change is one step to undo", async () => {
  await edit();
  expect(button("OK")).toBeNull();
  expect(button("Cancel")).toBeNull();
  expect(button("Close")).not.toBeNull();
  act(() => choose({ distance: "5" }));
  await wait(400);
  act(() => choose({ reverse: true }));
  await wait(400);
  expect(own()).toMatchObject({ reverse: true, extent: { distance: 5 } });
  expect(past()).toBe(2);
  back();
  expect(draft()).toMatchObject({ distance: "5", reverse: false }); // The panel goes along.
  forth();
  expect(draft()).toMatchObject({ reverse: true });
  back();
  back();
  expect(openFile()).toBe(file);
  expect(draft()).toMatchObject({ distance: "3" });
});

test("what is typed waits for a pause, and is one step to undo", async () => {
  act(() => editExtrude("plate"));
  await wait(10);
  for (const typed of ["1", "12", "12.5"]) {
    type(typed);
    await wait(300);
  }
  expect(openFile()).toBe(file);
  await wait(400);
  expect(home().steps[1]).toMatchObject({ extent: { distance: 12.5 } });
  expect(past()).toBe(1);
  back();
  expect(distance().value).toBe("3");
});

test("switching to another tool in the middle of typing loses nothing", async () => {
  act(() => editExtrude("plate"));
  await wait(10);
  type("7");
  act(startExtrude);
  expect(home().steps[1]).toMatchObject({ extent: { distance: 7 } });
  expect(draft()?.id).toBeUndefined();
  expect(useWindow.getState().notice).toBe("");
});

test("Enter in a field saves, and the next one closes the panel", async () => {
  act(() => editExtrude("plate"));
  await wait(10);
  type("8");
  await wait(320);
  fireEvent.keyDown(distance(), { key: "Enter" });
  expect(home().steps[1]).toMatchObject({ extent: { distance: 8 } });
  expect(draft()).toBeDefined();
  fireEvent.keyDown(document.body, { key: "Enter" });
  expect(draft()).toBeUndefined();
  expect(useSelection.getState().selected).toMatchObject([{ kind: "step", name: "plate" }]);
});

test("what can't work is said, and the file keeps the last that did", async () => {
  await edit();
  answer = solidsWith([{ where: "documents/d/steps/plate", message: "It misses." }]);
  type("20");
  await wait(1000);
  expect(screen.getByRole("form").textContent).toContain("It misses.");
  expect(own()).toMatchObject({ extent: { distance: 3 } });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(own()).toMatchObject({ extent: { distance: 3 } });
  expect(useWindow.getState().notice).toBe("The last change wasn't kept. It misses.");
});

test("a number that is no size isn't kept either, which is said on closing", async () => {
  await edit();
  type("0");
  await wait(1000);
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(own()).toMatchObject({ extent: { distance: 3 } });
  expect(useWindow.getState().notice).toBe(
    "The last change wasn't kept. It has to be more than 0.",
  );
});

test("a drag is saved once the mouse lets go, as one step", async () => {
  await edit();
  fireEvent.pointerDown(document.body);
  for (const value of ["11", "12", "13"]) {
    act(() => choose({ distance: value }));
    await wait(400);
  }
  expect(own()).toMatchObject({ extent: { distance: 3 } });
  fireEvent.pointerUp(document.body);
  await wait(400);
  expect(own()).toMatchObject({ extent: { distance: 13 } });
  expect(past()).toBe(1);
});

test("a name that the step gets meanwhile stays", async () => {
  await edit();
  act(() => renameStep("plate", "Knob"));
  act(() => choose({ distance: "6" }));
  await wait(400);
  expect(own()).toMatchObject({ name: "Knob", extent: { distance: 6 } });
});

test("when an agent changes the step, the panel shows that and goes on from there", async () => {
  await edit();
  const steps = home().steps.with(1, {
    ...plate,
    extent: { kind: "distance", distance: 42 },
  });
  act(() => useServer.setState({ file: { ...file, documents: [{ ...home(), steps }] } }));
  expect(draft()).toMatchObject({ distance: "42" });
  act(() => choose({ reverse: true }));
  await wait(400);
  expect(own()).toMatchObject({ reverse: true, extent: { distance: 42 } });
});

test("Ctrl+Z in a field undoes a change of the file, and not only the text", async () => {
  await edit();
  type("14");
  await wait(1000);
  act(() => distance().focus());
  fireEvent.keyDown(distance(), { key: "z", ctrlKey: true });
  expect(own()).toMatchObject({ extent: { distance: 3 } });
  expect(distance().value).toBe("3");
  fireEvent.keyDown(distance(), { key: "y", ctrlKey: true });
  expect(distance().value).toBe("14");
  fireEvent.keyDown(distance(), { key: "z", ctrlKey: true });
  expect(openFile()).toBe(file);
});

test("an undo first takes back only what can't be saved", async () => {
  await edit();
  type("14");
  await wait(1000);
  type("abc +");
  await wait(1000);
  back();
  expect(distance().value).toBe("14");
  expect(own()).toMatchObject({ extent: { distance: 14 } });
  back();
  expect(own()).toMatchObject({ extent: { distance: 3 } });
});

test("areas that an agent picks after a change here stay", async () => {
  const other = { around: ["o9"], size: 5, outlines: [], is_in_whole: true };
  const solids = solidsWith();
  for (const shape of solids.sketches) shape.areas = [...shape.areas!, other];
  act(() => useServer.setState({ solids }));
  act(() => editExtrude("plate"));
  await wait(10);
  act(() => toggleArea(other));
  await wait(1000);
  expect(home().steps[1]).toMatchObject({ areas: [{ around: ["o1"] }] });
  const steps = home().steps.with(1, { ...plate, areas: [{ around: ["o9"] }] });
  const news = { ...openFile()!, documents: [{ ...home(), steps }] };
  act(() => useServer.setState({ file: news }));
  type("20");
  await wait(1000);
  expect(home().steps[1]).toMatchObject({
    areas: [{ around: ["o9"] }],
    extent: { distance: 20 },
  });
});
