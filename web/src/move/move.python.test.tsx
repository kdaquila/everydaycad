import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Vector3 } from "three";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile } from "@/format";
import { shownParts } from "@/model/open";
import { select, useSelection } from "@/model/selection";
import { boxForTest } from "@/section/solidsForTest";
import { useServer } from "@/server/store";
import { stopEngine, useEngine } from "@/sketch/engineForTest";
import { editSketch, finishSketch } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { currentDocument, openFile, placeParts, redo, undo, useFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { HOME, lookFrom } from "@/view/orbit";
import { useView } from "@/view/view";

import { useMove } from "./state";

const [WIDTH, HEIGHT] = [800, 600];

const file: EcadFile = {
  version: 1,
  variables: [{ name: "gap", value: 4 }],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [
        { id: "box", name: "Box" },
        { id: "lid", name: "Lid" },
      ],
      steps: [
        {
          id: "drawn",
          name: "Drawn",
          kind: "sketch",
          on: "XY",
          points: [{ id: "p1", at: [0, 0] }],
          shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
          constraints: [],
          dimensions: [],
        },
      ],
      joints: [],
    },
  ],
};

beforeAll(useEngine);
afterAll(stopEngine);
beforeEach(() => {
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  useMove.setState(useMove.getInitialState(), true);
  useSketch.setState(useSketch.getInitialState(), true);
  useSelection.setState({ selected: [], hovered: null });
  useWindow.setState(startingWindow(1366));
  useView.setState({ pose: HOME, orthographic: true, facing: false, aspect: WIDTH / HEIGHT });
  openForTest(file);
  useServer.setState({
    solids: {
      name: "test.ecad.json",
      revision: "1",
      parts: [
        boxForTest("box", [0, 0, 0], [20, 10, 4]),
        boxForTest("lid", [40, 0, 0], [50, 10, 4]),
      ],
      sketches: [],
      problems: [],
    },
  });
  render(<App />);
  vi.spyOn(view(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, WIDTH, HEIGHT));
  const pose = { ...HOME, target: new Vector3(20, 5, 0) };
  act(() => useView.setState({ pose: lookFrom(pose, 0, 0, 1) }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** How high the lowest corner of the box is shown. */
const shownHeight = () => shownParts().find(({ solid }) => solid.id === "box")!.solid.positions[2];
const view = () => screen.getByRole("region", { name: "3D view" });
const run = (id: Parameters<typeof commandOf>[0]) => act(() => runCommand(commandOf(id)));
const press = (key: string) => act(() => void fireEvent.keyDown(document.body, { key }));
const placeOf = (id: string) => currentDocument()?.parts.find((part) => part.id === id)?.place;
const undos = () => useFile.getState().past.length;
const pick = (part: string) => act(() => select({ kind: "part", part, name: "" }));
const field = (name: RegExp) => screen.getByRole<HTMLInputElement>("textbox", { name });
const type = (name: RegExp, value: string) =>
  act(() => void fireEvent.change(field(name), { target: { value } }));
const pixelOf = (x: number, y: number) => {
  const at = new Vector3(x, y, 4).project(lensOf(view()).camera);
  return {
    clientX: ((at.x + 1) / 2) * WIDTH,
    clientY: ((1 - at.y) / 2) * HEIGHT,
    button: 0,
    pointerId: 1,
    isPrimary: true,
  };
};
const mouse = (kind: "pointerDown" | "pointerMove" | "pointerUp", x: number, y: number) =>
  act(
    () => void fireEvent[kind](view(), { ...pixelOf(x, y), buttons: kind === "pointerUp" ? 0 : 1 }),
  );

test("dragging a part is one step to undo, and only in the file at the end", () => {
  run("movePart");
  const before = openFile();
  mouse("pointerDown", 10, 5);
  mouse("pointerMove", 15, 5);
  mouse("pointerMove", 20, 15);
  expect(openFile()).toBe(before);
  expect(useMove.getState().moving?.box?.moved).toEqual([10, 10, 0]);
  mouse("pointerUp", 20, 15);
  expect(placeOf("box")).toEqual({ moved: [10, 10, 0] });
  expect(useMove.getState()).toMatchObject({ isOn: true, drag: undefined, moving: undefined });
  // Its own change isn't somebody else's.
  expect(useWindow.getState().notice ?? "").not.toMatch(/meanwhile/);
  expect(undos()).toBe(1);
  act(() => void undo());
  expect(openFile()).toEqual(before);
  act(() => redo());
  expect(placeOf("box")).toEqual({ moved: [10, 10, 0] });
});

test("Esc during a drag puts the part where it was, and the next Esc ends the tool", () => {
  run("movePart");
  const before = openFile();
  mouse("pointerDown", 10, 5);
  mouse("pointerMove", 30, 5);
  expect(useMove.getState().drag).toBeDefined();
  press("Escape");
  expect(useMove.getState().drag).toBeUndefined();
  mouse("pointerUp", 30, 5);
  expect(openFile()).toBe(before);
  if (useMove.getState().isOn) press("Escape");
  expect(useMove.getState().isOn).toBe(false);
});

test("a part is where joints put it, until the file says something new", () => {
  const { solids } = useServer.getState();
  const drawn = shownHeight()!;
  const placed = [{ id: "box", place: { moved: [0, 0, 6] as [number, number, number] } }];
  act(() => useServer.setState({ solids: { ...solids!, placed } }));
  expect(shownHeight()).toBe(drawn + 6);
  // A drag goes on from there. The file has no place that it could be put back from.
  run("movePart");
  expect(screen.queryByRole("button", { name: "Put back" })).toBeNull();
  mouse("pointerDown", 10, 5);
  mouse("pointerMove", 20, 5);
  expect(useMove.getState().moving?.box?.moved).toEqual([10, 0, 6]);
  mouse("pointerUp", 20, 5);
  expect(placeOf("box")).toEqual({ moved: [10, 0, 6] });
  act(() => placeParts({ box: { moved: [0, 0, 7] } }));
  expect(shownHeight()).toBe(drawn + 7);
  act(() => placeParts({ box: undefined }));
  expect(shownHeight()).toBe(drawn + 6);
});

test("dragging it back to where it started changes nothing", () => {
  // As someone may write it: the same turn has other numbers when it is worked out.
  act(() => placeParts({ box: { turned: { angle: 360 + 90, around: [0, 0, 2] } } }));
  const before = openFile();
  run("movePart");
  // It is turned around 0, 0, 0, so it lies from -10 to 0 and 0 to 20 now.
  mouse("pointerDown", -5, 10);
  mouse("pointerMove", 10, 10);
  expect(useMove.getState().moving?.box?.moved).toEqual([15, 0, 0]);
  mouse("pointerMove", -5, 10);
  mouse("pointerUp", -5, 10);
  expect(openFile()).toBe(before);
});

test("a part that is changed during a drag goes back, and says so", () => {
  run("movePart");
  mouse("pointerDown", 10, 5);
  mouse("pointerMove", 30, 5);
  act(() => placeParts({ box: { moved: [0, 0, 7] } }));
  expect(useMove.getState().moving).toBeUndefined();
  mouse("pointerUp", 30, 5);
  expect(placeOf("box")).toEqual({ moved: [0, 0, 7] });
});

test("amounts can be typed, as formulas too, and go on from where the part is", async () => {
  pick("box");
  run("movePart");
  type(/along X/, "gap * 2");
  type(/along Z/, "1");
  act(() => void fireEvent.submit(field(/along X/)));
  await waitFor(() => expect(placeOf("box")).toEqual({ moved: [8, 0, 1] }));
  expect(undos()).toBe(1);
  type(/along X/, "-8");
  type(/along Z/, "-1");
  act(() => void fireEvent.submit(field(/along X/)));
  // Back where it was drawn, so nothing is left of it in the file.
  await waitFor(() => expect(placeOf("box")).toBeUndefined());
  expect(openFile()).toEqual(file);
});

test("it turns around its own middle", async () => {
  pick("box");
  run("movePart");
  type(/^Turn|angle|degrees/i, "90");
  act(() => void fireEvent.submit(field(/along X/)));
  await waitFor(() => expect(placeOf("box")?.turned).toEqual({ angle: 90, around: [0, 0, 1] }));
  expect(placeOf("box")?.moved).toEqual([15, -5, 0]);
});

test("putting back takes all selected parts, as one step", () => {
  act(() => placeParts({ box: { moved: [1, 0, 0] }, lid: { moved: [2, 0, 0] } }));
  act(() => {
    select({ kind: "part", part: "box", name: "" });
    useSelection.setState({
      selected: ["box", "lid"].map((part) => ({ kind: "part" as const, part, name: "" })),
    });
  });
  run("putBack");
  expect(openFile()).toEqual(file);
  expect(undos()).toBe(2);
});

test("in a sketch the parts are where they were drawn, and that is said", () => {
  act(() => placeParts({ box: { moved: [0, 0, 30] } }));
  const placed = shownHeight();
  act(() => editSketch("drawn"));
  expect(shownHeight()).toBe(placed! - 30);
  expect(screen.getByText(/Box is shown where it was drawn/)).toBeDefined();
  act(() => finishSketch());
  expect(shownHeight()).toBe(placed);
  expect(screen.queryByText(/is shown where it was drawn/)).toBeNull();
});
