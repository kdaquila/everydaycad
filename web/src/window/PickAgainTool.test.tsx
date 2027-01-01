import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { onKeyDown } from "@/commands/shortcuts";
import type { EcadFile, Sketch } from "@/format";
import { chooseShown, isPickingAgain } from "@/model/pickAgain";
import { type Picked, select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import type { Thing } from "@/server/messages";
import { useServer } from "@/server/store";
import { startOnPlane, startSketch } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { useWindow } from "@/state/window";
import { StepsPanel } from "@/steps/StepsPanel";
import { closeVariable, startVariable } from "@/variables/newVariable";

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
  useWindow.setState({ notice: "" });
  select(null);
  build([top, face("plate/bottom"), inside]);
  render(
    <>
      <StepsPanel />
      <PickAgainTool />
    </>,
  );
  begin();
});
afterEach(() => {
  press("Escape");
  cleanup();
});

/** Two of them have the same words, so these go by their place. */
const choice = (at: number) => screen.getAllByRole("radio")[at]!;

test("a choice lights up in the view, as others can have the same words", () => {
  const words = screen.getAllByRole("radio").map((each) => each.closest("label")?.textContent);
  expect(words).toEqual(["Top of Plate", "Bottom of Plate", "Top of Plate"]);
  fireEvent.focus(choice(1));
  expect(useSelection.getState().hovered).toEqual(face("plate/bottom"));
  fireEvent.blur(choice(1));
  expect(useSelection.getState().hovered).toBeNull();
});

test("a face picked from the list goes into the sketch, and can be undone", () => {
  fireEvent.click(choice(0));
  expect(sketchNow()).toEqual({ ...sketch, on: "plate/top" });
  expect(isPickingAgain()).toBe(false);
  act(() => void undo());
  expect(sketchNow()).toEqual(sketch);
});

test("a face clicked in the view is taken at once", () => {
  click(face("plate/bottom"));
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
  fireEvent.click(choice(2));
  expect(selected()).toEqual([]);
  expect(sketchNow()).toMatchObject({ on: inside.name });
});

test("closing it without a face changes nothing", () => {
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(isPickingAgain()).toBe(false);
  begin();
  press("Escape");
  expect(isPickingAgain()).toBe(false);
  expect(sketchNow()).toEqual(sketch);
});

test("a rebuild that finds the face closes the panel", () => {
  act(() => build([face("plate/bottom")]));
  expect(isPickingAgain()).toBe(true);
  act(() => build(undefined));
  expect(isPickingAgain()).toBe(false);
  expect(screen.queryByRole("button", { name: /^Pick again/ })).toBeNull();
});

test("only one tool is open at a time", () => {
  act(startVariable);
  expect(isPickingAgain()).toBe(false);
  begin();
  expect(isPickingAgain()).toBe(true);
  act(closeVariable);
});

test("it takes the place of a sketch, and a sketch takes its place", () => {
  act(() => startSketch());
  expect(isPickingAgain()).toBe(false);
  begin();
  expect(useSketch.getState().isPicking).toBe(false);
  act(() => startSketch());
  act(() => startOnPlane("XY"));
  begin();
  expect(isPickingAgain()).toBe(true);
  expect(useSketch.getState().open).toBeUndefined();
  click(top);
  expect(sketchNow()).toMatchObject({ on: "plate/top" });
});
