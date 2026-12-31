import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { toggleArea } from "@/area/mode";
import { choose, chooseOperation, editExtrude, startExtrude } from "@/extrude/mode";
import { useExtrude } from "@/extrude/state";
import type { EcadFile, Sketch, Step } from "@/format";
import { solidForTest } from "@/model/solidForTest";
import { usePreview } from "@/model/preview";
import { useSelection } from "@/model/selection";
import type { Problem } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { openFile, redo, renameStep, setMaterial, undo, useFile } from "@/state/file";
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

test("a new step is there as soon as it can be, and every change is one step to undo", async () => {
  await start();
  expect(last()).toMatchObject({ id: "extrude-1", extent: { distance: 10 } });
  act(() => chooseOperation("cut"));
  await wait(400);
  expect(last()).toMatchObject({ id: "extrude-1", operation: "cut", part: "plate" });
  act(() => chooseOperation("new"));
  await wait(400);
  expect(home().parts).toHaveLength(2);
  expect(past()).toBe(3);

  back();
  expect(last()).toMatchObject({ operation: "cut" });
  expect(home().parts).toHaveLength(1);
  expect(draft()).toMatchObject({ operation: "cut" }); // The panel goes along.
  forth();
  expect(draft()).toMatchObject({ operation: "new" });
  expect(home().parts).toHaveLength(2);
  back();
  back();
  expect(draft()).toBeDefined();
  back(); // This takes back the step itself.
  expect(openFile()).toBe(file);
  expect(draft()).toBeUndefined();
  forth();
  expect(last()).toMatchObject({ id: "extrude-1", extent: { distance: 10 } });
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
  await start();
  answer = solidsWith([{ where: "documents/d/steps/extrude-1", message: "It misses." }]);
  type("20");
  await wait(1000);
  expect(screen.getByRole("form").textContent).toContain("It misses.");
  expect(last()).toMatchObject({ extent: { distance: 10 } });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(last()).toMatchObject({ extent: { distance: 10 } });
  expect(useWindow.getState().notice).toBe("The last change wasn't kept. It misses.");
});

test("a number that is no size isn't kept either, which is said on closing", async () => {
  await start();
  type("0");
  await wait(1000);
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(last()).toMatchObject({ extent: { distance: 10 } });
  expect(useWindow.getState().notice).toBe(
    "The last change wasn't kept. It has to be more than 0.",
  );
});

test("a drag is saved once the mouse lets go, as one step", async () => {
  await start();
  fireEvent.pointerDown(document.body);
  for (const value of ["11", "12", "13"]) {
    act(() => choose({ distance: value }));
    await wait(400);
  }
  expect(last()).toMatchObject({ extent: { distance: 10 } });
  fireEvent.pointerUp(document.body);
  await wait(400);
  expect(last()).toMatchObject({ extent: { distance: 13 } });
  expect(past()).toBe(2);
});

test("a name and a material that the new things got meanwhile stay", async () => {
  await start();
  act(() => chooseOperation("new"));
  await wait(400);
  const part = home().parts[1]!.id;
  act(() => renameStep("extrude-1", "Knob"));
  act(() => setMaterial([part], "brass"));
  act(() => choose({ distance: "6" }));
  await wait(400);
  expect(last()).toMatchObject({ id: "extrude-1", name: "Knob", extent: { distance: 6 } });
  expect(home().parts[1]).toMatchObject({ id: part, material: "brass" });
});

test("when an agent changes the new step, the panel shows that and goes on from there", async () => {
  await start();
  const now = openFile()!;
  const changed = {
    ...now,
    documents: now.documents.map((each) => ({
      ...each,
      steps: each.steps.map((step) =>
        step.id === "extrude-1" && step.kind === "extrude"
          ? { ...step, extent: { kind: "distance", distance: 42 } as const }
          : step,
      ),
    })),
  };
  act(() => useServer.setState({ file: changed }));
  expect(draft()).toMatchObject({ id: "extrude-1", distance: "42" });
  act(() => choose({ reverse: true }));
  await wait(400);
  expect(last()).toMatchObject({ reverse: true, extent: { distance: 42 } });
});

test("Ctrl+Z in a field undoes a change of the file, and not only the text", async () => {
  await start();
  type("14");
  await wait(1000);
  act(() => distance().focus());
  fireEvent.keyDown(distance(), { key: "z", ctrlKey: true });
  expect(last()).toMatchObject({ extent: { distance: 10 } });
  expect(distance().value).toBe("10");
  fireEvent.keyDown(distance(), { key: "y", ctrlKey: true });
  expect(distance().value).toBe("14");
  fireEvent.keyDown(distance(), { key: "z", ctrlKey: true });
  fireEvent.keyDown(distance(), { key: "z", ctrlKey: true });
  expect(openFile()).toBe(file);
  expect(draft()).toBeUndefined();
});

test("an undo first takes back only what can't be saved", async () => {
  await start();
  type("14");
  await wait(1000);
  type("0");
  await wait(1000);
  back();
  expect(distance().value).toBe("14");
  expect(last()).toMatchObject({ extent: { distance: 14 } });
  back();
  expect(last()).toMatchObject({ extent: { distance: 10 } });
});

test("an undo that only takes back text keeps what an agent changed", async () => {
  act(() => editExtrude("plate"));
  await wait(10);
  type("0");
  await wait(1000);
  const steps = home().steps.with(1, { ...plate, operation: "new", reverse: true });
  const news = { ...openFile()!, documents: [{ ...home(), steps }] };
  act(() => useServer.setState({ file: news }));
  back();
  expect(openFile()).toBe(news);
  expect(distance().value).toBe("3");
  expect(draft()).toMatchObject({ sketch: "outline", reverse: true });
  expect(screen.queryByText("Pick a sketch.")).toBeNull();
  type("7");
  await wait(1000);
  expect(home().steps[1]).toMatchObject({ reverse: true, extent: { distance: 7 } });
});

test("something that can't work doesn't grey out the other tools", async () => {
  act(() => useServer.setState({ solids: { ...solidsWith(), parts: [solidForTest("plate")] } }));
  act(() => editExtrude("plate"));
  await wait(10);
  expect(usePreview.getState().preview?.solids.parts).toEqual([]);
  const move = screen.getByRole("button", { name: "Move part" });
  expect(move.getAttribute("aria-disabled")).not.toBe("true");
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
