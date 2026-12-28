import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile, Extrude, Position, Sketch } from "@/format";
import { isPickingAgain, startPickAgain } from "@/model/pickAgain";
import { select, useSelection } from "@/model/selection";
import type { AreaShape, Problem } from "@/server/messages";
import { useServer } from "@/server/store";
import { ORIGIN_PLANES, toPixel } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { changeIds } from "@/state/edits";
import { openFile, redo, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { HOME } from "@/view/orbit";
import { useView } from "@/view/view";

import { areaAt, keyOf } from "./areas";
import { chosenIn, hideAreas, showAreas } from "./mode";
import { isPickingAreas, useAreas } from "./state";

/* A 40 x 20 rectangle with a round hole in the left half, and a line across the middle. */

const line = (id: string, name?: string) => ({
  id,
  kind: "line" as const,
  start: "p1",
  end: "p2",
  ...(name && { name }),
});
const sketch: Sketch = {
  id: "outline",
  name: "Outline",
  kind: "sketch",
  part: "plate",
  on: "XY",
  points: [
    { id: "p1", at: [0, 0] },
    { id: "p2", at: [40, 0] },
  ],
  shapes: [line("l1"), line("l2"), line("l3"), line("l4"), line("l5", "rib")],
  constraints: [],
  dimensions: [],
};
const extrude: Extrude = {
  id: "plate",
  name: "Plate push",
  kind: "extrude",
  part: "plate",
  operation: "new",
  sketch: "outline",
  extent: { kind: "distance", distance: 3 },
};
const fileWith = (areas?: Extrude["areas"]): EcadFile => ({
  version: 1,
  variables: [],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [{ id: "plate", name: "Plate" }],
      steps: [sketch, { ...extrude, ...(areas && { areas }) }],
      joints: [],
    },
  ],
});

const box = (x: number, y: number, wide: number, high: number): Position[] => [
  [x, y],
  [x + wide, y],
  [x + wide, y + high],
  [x, y + high],
];
const hole = box(8, 8, 4, 4);
const left: AreaShape = {
  around: ["l1", "l5", "l3", "l4"],
  size: 384,
  outlines: [box(0, 0, 20, 20), hole],
  is_in_whole: false,
};
const right: AreaShape = {
  around: ["l1", "l2", "l3", "-l5"],
  size: 400,
  outlines: [box(20, 0, 20, 20)],
  is_in_whole: false,
};
const middle: AreaShape = { around: ["o1"], size: 16, outlines: [hole], is_in_whole: false };
const blocked: AreaShape = {
  around: ["o2"],
  size: 1,
  outlines: [box(60, 0, 20, 20)],
  is_in_whole: false,
  problem: "Another area has the same shapes around it.",
};
const lost: Problem = { where: "documents/d/steps/plate/areas", message: "No area has l9 around." };

function build(areas: AreaShape[] | undefined, problems: Problem[] = []) {
  useServer.setState({
    solids: {
      name: "test.ecad.json",
      revision: crypto.randomUUID(),
      parts: [],
      sketches: [
        {
          id: "outline",
          plane: { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
          outline: [],
          points: {},
          radii: {},
          outside: {},
          ...(areas && { areas }),
        },
      ],
      problems,
    },
  });
}

const stepNow = () => openFile()?.documents[0]?.steps.find((step) => step.kind === "extrude");
const areasNow = () => stepNow()?.areas?.map(({ around }) => around);
const picked = () => chosenIn(useAreas.getState().picking!);
const notice = () => useWindow.getState().notice;
const view = () => screen.getByRole("region", { name: "3D view" });
const over = (at: Position) => {
  const { x, y } = toPixel(ORIGIN_PLANES.XY!, at, lensOf(view()));
  return { clientX: x, clientY: y };
};
const click = (at: Position) => fireEvent.click(view(), { ...over(at), detail: 1 });
const nextFrame = () => act(() => new Promise((done) => requestAnimationFrame(() => done(null))));
async function move(at: Position) {
  fireEvent.pointerMove(view(), { ...over(at), buttons: 0 });
  await nextFrame();
}
const press = (key: string) => fireEvent.keyDown(document.body, { key });
const checkbox = (name: RegExp) => screen.getByRole("checkbox", { name });
const isOn = (name: RegExp) => checkbox(name).matches(":checked");

function open(file = fileWith(), areas = [left, right, middle, blocked]) {
  act(() => {
    openForTest(file);
    build(areas);
  });
}
function begin() {
  act(() => {
    select({ kind: "step", part: "plate", name: "plate" });
    runCommand(commandOf("editExtrude"));
  });
}

const rebuild = () => build([left, right, middle, blocked]);
const whole = (area: AreaShape) => ({ ...area, is_in_whole: true });

beforeEach(() => {
  useSketch.setState(useSketch.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  useView.setState({ pose: HOME, orthographic: false, facing: false, aspect: 800 / 600 });
  open();
  render(<App />);
  vi.spyOn(view(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
});
afterEach(() => {
  act(hideAreas);
  cleanup();
});

test("areas are the same wherever their names start, but not in another order", () => {
  expect(keyOf(["l1", "l2", "l3"])).toBe(keyOf(["l3", "l1", "l2"]));
  expect(keyOf(["l1", "l2", "l2", "l1"])).toBe(keyOf(["l2", "l1"]));
  expect(keyOf(["l1", "l2", "l3"])).not.toBe(keyOf(["l3", "l2", "l1"]));
  expect(keyOf(["l1"])).not.toBe(keyOf(["-l1"]));
  expect(keyOf([])).toBe("");
});

test("a place in a hole isn't in the area around it", () => {
  expect(areaAt([left, right], [2, 2])).toBe(left);
  expect(areaAt([left, right], [10, 10])).toBeUndefined();
  expect(areaAt([left, right, middle], [10, 10])).toBe(middle);
  expect(areaAt([left, right], [50, 10])).toBeUndefined();
});

test("clicking areas picks them, and OK is one step to undo", () => {
  begin();
  expect(screen.getByRole("button", { name: "OK" }).ariaDisabled).toBe("true");
  click([2, 2]);
  click([10, 10]);
  click([30, 10]);
  click([10, 10]); // Again, so it is left out.
  expect(isOn(/384/)).toBe(true);
  expect(isOn(/^16/)).toBe(false);
  expect(stepNow()?.areas).toBeUndefined(); // Nothing is saved before OK.
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
  expect(areasNow()).toEqual([left.around, right.around]);
  expect(isPickingAreas()).toBe(false);
  expect(useSelection.getState().selected).toMatchObject([{ kind: "step", name: "plate" }]);
  act(() => void undo());
  expect(stepNow()?.areas).toBeUndefined();
  act(redo);
  expect(areasNow()).toHaveLength(2);
});

test("the list picks them too, with the names that lines were given", () => {
  begin();
  fireEvent.click(checkbox(/400 mm².*l1, l2, l3, rib/));
  press("Enter");
  expect(areasNow()).toEqual([right.around]);
});

test("the mouse lights an area up, and says which one it is", async () => {
  begin();
  await move([30, 10]);
  expect(useAreas.getState().aimed).toBe(right);
  expect(screen.getByText("400 mm² inside l1, l2, l3, rib")).toBeTruthy();
  await move([200, 10]);
  expect(useAreas.getState().aimed).toBeUndefined();
  await move([70, 10]);
  expect(useWindow.getState().hovered).toBe(blocked.problem);
});

test("an area that can't be told apart says so, and isn't picked", () => {
  begin();
  click([70, 10]);
  expect(notice()).toBe(blocked.problem);
  expect(picked()).toEqual([]);
});

test("without named areas it starts with the whole sketch, and leaves that alone", () => {
  open(fileWith(), [{ ...left, is_in_whole: true }, middle]);
  begin();
  expect(isOn(/384/)).toBe(true);
  expect(isOn(/^16/)).toBe(false);
  press("Enter");
  expect(stepNow()?.areas).toBeUndefined();
  begin();
  click([10, 10]);
  press("Enter");
  expect(areasNow()).toEqual([left.around, middle.around]);
});

test("Pick again shows what is still there, and that one is gone", () => {
  open(fileWith([{ around: ["l5", "l3", "l4", "l1"] }, { around: ["l9"] }]));
  act(() => build([left, right, middle], [lost]));
  fireEvent.click(screen.getByRole("button", { name: /^Pick again/ }));
  expect(isOn(/384/)).toBe(true);
  expect(screen.getByText(/An area that was picked is not there any more/)).toBeTruthy();
  press("Escape"); // Nothing was picked, so this changes nothing.
  expect(isPickingAreas()).toBe(false);
  expect(areasNow()).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: /^Pick again/ }));
  click([30, 10]);
  press("Escape"); // Now it keeps what was picked.
  expect(areasNow()).toEqual([left.around, right.around]);
});

test("there is nothing to pick again in a sketch without areas", () => {
  act(() => build([], [lost]));
  expect(screen.queryByRole("button", { name: /^Pick again/ })).toBeNull();
  begin();
  press("Enter");
  expect(isPickingAreas()).toBe(true);
  expect(notice()).toBe("Outline has no closed areas.");
});

test("Cancel changes nothing, and OK needs an area", () => {
  begin();
  press("Enter");
  expect(notice()).toBe("Pick an area.");
  click([2, 2]);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(stepNow()?.areas).toBeUndefined();
  expect(isPickingAreas()).toBe(false);
});

test("a rebuild that takes an area away doesn't save it, and one that brings it back does", () => {
  begin();
  click([2, 2]);
  click([30, 10]);
  act(() => build([left, middle]));
  expect(screen.getByText(/not there any more/)).toBeTruthy();
  act(() => build([left, right, middle]));
  expect(screen.queryByText(/not there any more/)).toBeNull();
  act(() => build([left, middle]));
  press("Enter");
  expect(areasNow()).toEqual([left.around]);
});

test("a change from outside is taken over, unless something was picked here", () => {
  begin();
  act(() => useServer.setState({ file: fileWith([{ around: ["l1", "l2", "l3", "-l5"] }]) }));
  act(rebuild);
  expect(isOn(/400/)).toBe(true);
  click([2, 2]);
  act(() => useServer.setState({ file: fileWith([{ around: ["o1"] }]) }));
  act(rebuild);
  expect(isOn(/^16/)).toBe(false);
  expect(isOn(/384/)).toBe(true);
});

test("it goes on under the new ids, when something else took the old ones", () => {
  open(fileWith([{ around: ["l1", "l2", "l3", "-l5"] }]));
  begin();
  const ids = [
    { where: ["documents", "d", "steps", "outline"], id: "outline-2" },
    { where: ["documents", "d", "steps", "plate"], id: "plate-2" },
    { where: ["documents", "d", "steps", "outline", "shapes", "l5"], id: "l9" },
  ];
  act(() => useServer.setState({ file: changeIds(openFile()!, ids), newIds: ids }));
  expect(useAreas.getState().picking).toMatchObject({
    sketch: "outline-2",
    chosen: [["l1", "l2", "l3", "-l9"]],
  });
});

test("it ends when the step goes away", () => {
  begin();
  const [first] = fileWith().documents;
  const without = { ...fileWith(), documents: [{ ...first!, steps: [sketch] }] };
  act(() => useServer.setState({ file: without }));
  expect(isPickingAreas()).toBe(false);
});

const EXTRUDING = "Finish the extrude first.";
const NO_SKETCH = "Open a sketch first.";
test.each([
  ["sketch", EXTRUDING],
  ["plane", EXTRUDING],
  ["pen", NO_SKETCH],
  ["rectangle", NO_SKETCH],
  ["circle", NO_SKETCH],
  ["newVariable", EXTRUDING],
  ["extrude", EXTRUDING],
] as const)("%s has to wait, so nothing that was picked is lost", (id, reason) => {
  begin();
  click([2, 2]);
  act(() => select({ kind: "step", part: "plate", name: "plate" }));
  act(() => runCommand(commandOf(id)));
  expect(notice()).toBe(reason);
  expect(picked()).toEqual([left.around]);
});

test("it ends picking a face, as only one of them can have the mouse", () => {
  act(() => startPickAgain("documents/d/steps/outline/on"));
  expect(isPickingAgain()).toBe(true);
  begin();
  expect(isPickingAgain()).toBe(false);
  expect(isPickingAreas()).toBe(true);
});

test("while a change is still being built, it waits and calls nothing gone", () => {
  open(fileWith([{ around: ["l1", "l5", "l3", "l4"] }]));
  begin();
  const changed = fileWith([{ around: ["l1", "l5", "l3", "l4"] }, { around: ["o9"] }]);
  act(() => useServer.setState({ file: changed, isBuilding: true }));
  expect(screen.queryByText(/not there any more/)).toBeNull();
  click([30, 10]);
  press("Enter");
  expect(notice()).toContain("Still building");
  expect(areasNow()).toHaveLength(2);
  expect(isPickingAreas()).toBe(true);
  const added: AreaShape = { ...middle, around: ["o9"] };
  act(() => {
    build([left, right, added]);
    useServer.setState({ isBuilding: false });
  });
  expect(picked()).toEqual([left.around, added.around]);
  press("Enter");
  expect(openFile()).toBe(changed);
});

test("the whole sketch stays the whole sketch when it gets other areas", () => {
  open(fileWith(), [whole(left)]);
  begin();
  act(() => build([whole(left), whole(right)]));
  expect(isOn(/400/)).toBe(true);
  act(() => build([whole(right), middle]));
  expect(screen.queryByText(/not there any more/)).toBeNull();
  press("Enter");
  expect(stepNow()?.areas).toBeUndefined();
});

test("an area that the file lists twice isn't gone, and picking the same again changes nothing", () => {
  const twice = fileWith([
    { around: ["l1", "l5", "l3", "l4"] },
    { around: ["l3", "l4", "l1", "l5"] },
  ]);
  open(twice);
  begin();
  expect(screen.queryByText(/not there any more/)).toBeNull();
  click([30, 10]);
  click([30, 10]);
  press("Enter");
  expect(openFile()).toBe(twice);
});

test("why there is nothing to pick from", () => {
  act(() => build(undefined));
  begin();
  press("Enter");
  expect(notice()).toBe("Outline has a problem. Fix that first.");
  act(() => useServer.setState({ file: fileWith([{ around: ["o1"] }]), isBuilding: true }));
  press("Enter");
  expect(notice()).toContain("Still building");
});

test("the list keeps an area lit when the mouse leaves the view for it, and after a rebuild", async () => {
  begin();
  await move([30, 10]);
  const row = checkbox(/384/).closest("label")!;
  fireEvent.pointerEnter(row);
  fireEvent.pointerLeave(view());
  await nextFrame();
  expect(useAreas.getState().aimed).toBe(left);
  const next = { ...left };
  act(() => build([right, next]));
  expect(useAreas.getState().aimed).toBe(next);
  act(() => build([right]));
  expect(useAreas.getState().aimed).toBeUndefined();
  expect(useWindow.getState().hovered).toBe("");
});

test("another panel can use it for a sketch that nothing is made from yet", () => {
  act(() => showAreas("outline"));
  expect(screen.queryByRole("form", { name: "Extrude" })).toBeNull();
  click([30, 10]);
  expect(picked()).toEqual([right.around]);
  act(hideAreas);
  expect(useAreas.getState()).toEqual({});
});
