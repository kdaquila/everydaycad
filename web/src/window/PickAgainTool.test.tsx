import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { onKeyDown } from "@/commands/shortcuts";
import type { EcadFile, Sketch } from "@/format";
import { chooseShown, isPickingAgain } from "@/model/pickAgain";
import { type Picked, select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import type { Thing } from "@/server/messages";
import { useServer } from "@/server/store";
import { finishSketch, startOnPlane, startSketch } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startVariable, useWindow } from "@/state/window";

import { PartsList } from "./PartsList";
import { PickAgainTool } from "./PickAgainTool";

const sketch: Sketch = {
  id: "peg-outline",
  name: "Peg outline",
  kind: "sketch",
  part: "plate",
  on: "plate/gone",
  points: [],
  shapes: [],
  constraints: [],
  dimensions: [],
};
const file: EcadFile = {
  version: 2,
  variables: [],
  documents: [
    { id: "d", name: "D", parts: [{ id: "plate", name: "Plate" }], steps: [sketch], joints: [] },
  ],
};
const face = (name: string): Thing => ({ kind: "face", part: "plate", name });
const top = face("plate/top");
const inside = face("plate/top[near slot/l1]"); // Later steps took it away.
const where = "documents/d/steps/peg-outline/on";
const message = 'There is no face "plate/gone" at this point.';

function build(choices: Thing[] | undefined, solid = solidForTest()) {
  const problems = choices ? [{ where, message, choices }] : [];
  useServer.setState({
    solids: { name: "test.ecad.json", revision: "r", parts: [solid], sketches: [], problems },
  });
}

const sketchNow = () => openFile()?.documents[0]?.steps[0];
const selected = () => useSelection.getState().selected;
const begin = () => fireEvent.click(screen.getByRole("button", { name: /^Pick again/ }));
const press = (key: string) => act(() => onKeyDown(new KeyboardEvent("keydown", { key })));
const click = (thing: Picked) => act(() => chooseShown(thing));

beforeEach(() => {
  openForTest(file);
  useWindow.setState({ draft: undefined, notice: "" });
  select(null);
  build([top, face("plate/bottom"), inside]);
  render(
    <>
      <PartsList />
      <PickAgainTool />
    </>,
  );
  begin();
});
afterEach(() => {
  press("Escape");
  cleanup();
});

test("a face picked from the list goes into the sketch, and can be undone", () => {
  expect(screen.getByRole("button", { name: "OK" }).ariaDisabled).toBe("true");
  fireEvent.click(screen.getByRole("radio", { name: /plate\/top$/ }));
  expect(selected()).toEqual([top]);
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
  expect(sketchNow()).toEqual({ ...sketch, on: "plate/top" });
  expect(isPickingAgain()).toBe(false);
  act(() => void undo());
  expect(sketchNow()).toEqual(sketch);
});

test("a face clicked in the view is picked, and Enter is OK", () => {
  click(face("plate/bottom"));
  expect(screen.getByRole("radio", { name: /plate\/bottom$/ })).toHaveProperty("checked", true);
  press("Enter");
  expect(sketchNow()).toMatchObject({ on: "plate/bottom" });
});

test("a face that isn't there yet at that step is refused, and nothing is guessed", () => {
  click(face("plate/l1"));
  expect(useWindow.getState().notice).toContain("Pick one from the list.");
  press("Enter");
  expect(useWindow.getState().notice).toBe("Pick a face.");
  expect(sketchNow()).toEqual(sketch);
});

test("a face that nothing tells apart from another is refused, and that is why", () => {
  click(face("plate/top (1 of 2)"));
  expect(useWindow.getState().notice).toContain("Nothing tells this face apart");
  expect(selected()).toEqual([]);
});

test("a face that is two of the choices joined is refused", () => {
  const halves = [face("plate/top[near plate/l1]"), face("plate/top[near plate/l2]")];
  act(() => build(halves));
  click(top);
  expect(useWindow.getState().notice).toContain("Pick one from the list.");
});

test("a face that later steps took away can still be picked from the list", () => {
  fireEvent.click(screen.getByRole("radio", { name: /near slot/ }));
  expect(selected()).toEqual([]);
  press("Enter");
  expect(sketchNow()).toMatchObject({ on: inside.name });
});

test("Esc keeps what was picked, and Cancel doesn't", () => {
  click(top);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(sketchNow()).toEqual(sketch);
  begin();
  press("Escape");
  expect(isPickingAgain()).toBe(false);
  expect(sketchNow()).toEqual(sketch);
  begin();
  click(top);
  press("Escape");
  expect(sketchNow()).toMatchObject({ on: "plate/top" });
});

test("a rebuild drops a choice that is gone, and closes the panel once nothing is lost", () => {
  click(top);
  act(() => build([face("plate/bottom")]));
  press("Enter");
  expect(sketchNow()).toEqual(sketch);
  expect(isPickingAgain()).toBe(true);
  act(() => build(undefined));
  expect(isPickingAgain()).toBe(false);
  expect(screen.queryByRole("button", { name: /^Pick again/ })).toBeNull();
});

test("only one tool is open at a time", () => {
  act(startVariable);
  expect(isPickingAgain()).toBe(false);
  act(() => useWindow.setState({ draft: { name: "wall", value: "", description: "" } }));
  begin();
  expect(isPickingAgain()).toBe(false);
  expect(useWindow.getState().notice).toBe("Finish the new variable first.");
  act(() => useWindow.setState({ draft: undefined }));
});

test("starting a sketch ends it, and an open sketch has to be finished first", () => {
  act(() => startSketch());
  expect(isPickingAgain()).toBe(false);
  begin();
  expect(isPickingAgain()).toBe(true);
  expect(useSketch.getState().isPicking).toBe(false);
  act(() => startSketch());
  act(() => startOnPlane("XY"));
  begin();
  expect(isPickingAgain()).toBe(false);
  expect(useWindow.getState().notice).toBe("Finish the sketch first.");
  expect(useSketch.getState().open).toBeDefined();
  act(finishSketch);
  begin();
  click(top);
  press("Enter");
  expect(sketchNow()).toMatchObject({ on: "plate/top" });
});
