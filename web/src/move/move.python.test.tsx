import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Vector3 } from "three";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile, PartPlace } from "@/format";
import { shownParts } from "@/model/open";
import { select, useSelection } from "@/model/selection";
import { boxForTest } from "@/section/solidsForTest";
import { useServer } from "@/server/store";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { editSketch, finishSketch } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { placeParts as placeIn } from "@/state/edits";
import { currentDocument, openFile, placeParts, redo, undo, useFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { HOME, lookFrom } from "@/view/orbit";
import { useView } from "@/view/view";

import { useJoints } from "./joined";
import { placingOf, pointIn } from "./placing";
import { useMove } from "./state";

const [WIDTH, HEIGHT] = [800, 600];

const file: EcadFile = {
  version: 2,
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

test("Apply does the same as Enter, once, and is grey until something is typed", async () => {
  pick("box");
  run("movePart");
  const apply = screen.getByRole("button", { name: "Apply" });
  expect(apply.ariaDisabled).toBe("true");
  type(/along X/, "5");
  expect(apply.ariaDisabled).toBe("false");
  expect(placeOf("box")).toBeUndefined();
  act(() => {
    fireEvent.click(apply);
    fireEvent.click(apply);
  });
  await waitFor(() => expect(field(/along X/).value).toBe(""));
  expect(placeOf("box")).toEqual({ moved: [5, 0, 0] });
  expect(undos()).toBe(1);
  expect(apply.ariaDisabled).toBe("true");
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

/** An arm of two bars in a row, on a base that stays, with a hinge at 20, 5 and at 50, 5. */
const seat = (x: number) => ({
  at: [x, 5, 0] as [number, number, number],
  x: [1, 0, 0] as [number, number, number],
  y: [0, 1, 0] as [number, number, number],
});
const hinge = (id: string, x: number, ...parts: [string, string]) => ({
  id,
  name: id,
  kind: "revolute" as const,
  parts,
  at: [x, 5, 0] as [number, number, number],
  direction: [0, 0, 1] as [number, number, number],
});
function openArm() {
  const parts = ["base", "upper", "lower"].map((id) => ({ id, name: id }));
  const joints = [hinge("shoulder", 20, "base", "upper"), hinge("elbow", 50, "upper", "lower")];
  act(() => {
    openForTest({
      version: 2,
      variables: [],
      documents: [{ id: "d", name: "D", parts, steps: [], joints }],
    });
    useServer.setState({
      solids: {
        name: "test.ecad.json",
        revision: "1",
        parts: [
          boxForTest("base", [0, 0, 0], [20, 10, 4]),
          boxForTest("upper", [20, 0, 0], [50, 10, 4]),
          boxForTest("lower", [50, 0, 0], [70, 10, 4]),
        ],
        joints: [
          { id: "shoulder", on: [seat(20), seat(20)] },
          { id: "elbow", on: [seat(50), seat(50)] },
        ],
        sketches: [],
        problems: [],
      },
    });
    useView.setState({ pose: lookFrom({ ...HOME, target: new Vector3(20, 5, 0) }, 0, 0, 1) });
  });
}
/** Where a spot on a part as it was drawn is now. */
const spotOn = (id: string, ...at: [number, number, number]) =>
  pointIn(placingOf(shownParts().find(({ solid }) => solid.id === id)?.place), new Vector3(...at));
const distance = (id: string, from: [number, number], x: number, y: number) =>
  Math.hypot(spotOn(id, ...from, 4).x - x, spotOn(id, ...from, 4).y - y);
const submit = () => act(() => void fireEvent.submit(field(/along X/)));

test("a part with joints follows the mouse, and what hangs on it is one step to undo", async () => {
  openArm();
  run("movePart");
  await waitFor(() => expect(useJoints.getState().freedoms).toBe(2));
  expect(screen.getByText(/Drag a part with blue edges. The joints leave 2 ways/)).toBeDefined();
  const before = openFile();
  mouse("pointerDown", 65, 5);
  mouse("pointerMove", 60, 15);
  mouse("pointerMove", 45, 25);
  await waitFor(() => expect(distance("lower", [65, 5], 45, 25)).toBeLessThan(0.01));
  // The bars still hang together, and the base stays.
  expect(spotOn("upper", 50, 5, 0).distanceTo(spotOn("lower", 50, 5, 0))).toBeLessThan(0.01);
  expect(spotOn("upper", 20, 5, 0).distanceTo(new Vector3(20, 5, 0))).toBeLessThan(0.01);
  expect(openFile()).toBe(before);
  mouse("pointerUp", 45, 25);
  await waitFor(() => expect(placeOf("lower")).toBeDefined());
  expect(placeOf("upper")).toBeDefined();
  expect(placeOf("base")).toBeUndefined();
  expect(distance("lower", [65, 5], 45, 25)).toBeLessThan(0.01);
  expect(undos()).toBe(1);
  act(() => void undo());
  expect(openFile()).toEqual(before);
});

test("letting go right away still goes all the way, and Esc puts all parts back", async () => {
  openArm();
  run("movePart");
  mouse("pointerDown", 65, 5);
  mouse("pointerMove", 40, 25);
  mouse("pointerUp", 40, 25);
  await waitFor(() => expect(placeOf("lower")).toBeDefined());
  expect(distance("lower", [65, 5], 40, 25)).toBeLessThan(0.01);
  const before = openFile();
  mouse("pointerDown", 40, 25);
  mouse("pointerMove", 50, -10);
  await waitFor(() => expect(distance("lower", [65, 5], 50, -10)).toBeLessThan(0.01));
  press("Escape");
  mouse("pointerUp", 50, -10);
  await settled();
  expect(distance("lower", [65, 5], 40, 25)).toBeLessThan(0.01);
  expect(openFile()).toBe(before);
});

test("Ctrl+Z right after letting go takes back that drag, and no other", async () => {
  openArm();
  run("movePart");
  mouse("pointerDown", 65, 5);
  mouse("pointerMove", 45, 25);
  mouse("pointerUp", 45, 25);
  await waitFor(() => expect(undos()).toBe(1));
  const first = openFile();
  mouse("pointerDown", 45, 25);
  mouse("pointerMove", 40, 20);
  await waitFor(() => expect(distance("lower", [65, 5], 40, 20)).toBeLessThan(0.01));
  mouse("pointerMove", 35, 15);
  mouse("pointerUp", 35, 15);
  expect(undos()).toBe(1); // It isn't there yet.
  run("undo");
  await settled();
  expect(openFile()).toEqual(first);
  expect(undos()).toBe(1);
  act(() => redo());
  expect(distance("lower", [65, 5], 40, 20)).toBeLessThan(10);
  expect(openFile()).not.toEqual(first);
});

test("a drag goes on after the connection was gone for a moment", async () => {
  openArm();
  const before = useServer.getState().connection;
  act(() => useServer.setState({ connection: "connected" }));
  run("movePart");
  mouse("pointerDown", 65, 5);
  mouse("pointerMove", 45, 25);
  await waitFor(() => expect(distance("lower", [65, 5], 45, 25)).toBeLessThan(0.01));
  act(() => useServer.setState({ connection: "lost" }));
  const { askJoints } = useServer.getState();
  const spy = vi.fn<typeof askJoints>(askJoints);
  act(() => useServer.setState({ askJoints: spy, connection: "connected" }));
  // The engine can still be at work on the last pull, and then this comes after it.
  await waitFor(() => expect(spy).toHaveBeenCalledWith("hold_part", expect.anything()));
  mouse("pointerMove", 40, 20);
  await waitFor(() => expect(distance("lower", [65, 5], 40, 20)).toBeLessThan(0.01));
  press("Escape");
  act(() => useServer.setState({ askJoints, connection: before }));
});

const fromOutside = (edit: (file: EcadFile) => EcadFile) =>
  act(() => useServer.setState({ file: edit(openFile()!) }));

test("a change by someone else during a drag loses neither", async () => {
  openArm();
  const { apply: real } = useServer.getState();
  const apply = vi.fn<typeof real>();
  act(() => useServer.setState({ apply }));
  run("movePart");
  mouse("pointerDown", 65, 5);
  mouse("pointerMove", 45, 25);
  await waitFor(() => expect(useMove.getState().moving?.lower).toBeDefined());
  fromOutside((now) => ({ ...now, variables: [{ name: "gap", value: 7 }] }));
  mouse("pointerMove", 40, 27);
  mouse("pointerUp", 40, 27);
  await waitFor(() => expect(placeOf("lower")).toBeDefined());
  expect(distance("lower", [65, 5], 40, 27)).toBeLessThan(0.01);
  expect(openFile()?.variables).toHaveLength(1);
  expect(apply).not.toHaveBeenCalled();
  // If it is the place of one of these parts, the server compares both sides.
  mouse("pointerDown", 40, 27);
  mouse("pointerMove", 45, 20);
  await waitFor(() => expect(distance("lower", [65, 5], 45, 20)).toBeLessThan(0.01));
  fromOutside((now) => placeIn(now, { lower: { moved: [1, 2, 3] } }));
  expect(useMove.getState().drag).toBeDefined();
  mouse("pointerUp", 45, 20);
  await waitFor(() => expect(apply).toHaveBeenCalledOnce());
  expect(placeOf("lower")).toEqual({ moved: [1, 2, 3] });
  useServer.setState({ apply: real });
});

test("typed amounts go through the joints, or nothing moves and it says so", async () => {
  openArm();
  pick("upper");
  run("movePart");
  type(/degrees/, "90");
  submit();
  await waitFor(() => expect(placeOf("upper")?.turned?.angle).toBeCloseTo(90));
  expect(spotOn("upper", 50, 5, 0).distanceTo(new Vector3(20, 35, 0))).toBeLessThan(0.01);
  expect(spotOn("lower", 50, 5, 0).distanceTo(new Vector3(20, 35, 0))).toBeLessThan(0.01);
  const before = openFile();
  await waitFor(() => expect(field(/degrees/).value).toBe(""));
  type(/along Z/, "5");
  submit();
  await screen.findByText(/The joints don't let upper go/);
  expect(openFile()).toBe(before);
});

test("a grounded part takes along what hangs on it", async () => {
  openArm();
  pick("base");
  run("movePart");
  await screen.findByText("Grounded. What hangs on it comes along.");
  mouse("pointerDown", 10, 5);
  mouse("pointerMove", 10, 25);
  mouse("pointerUp", 10, 25);
  await waitFor(() => expect(placeOf("base")).toEqual({ moved: [0, 20, 0] }));
  expect(placeOf("lower")).toEqual({ moved: [0, 20, 0] });
});

test("a part with joints is put back from the menus too, or it says why not", async () => {
  openArm();
  // A quarter turn around the shoulder.
  const turned = { moved: [25, -15, 0], turned: { angle: 90, around: [0, 0, 1] } } as PartPlace;
  act(() => placeParts({ upper: turned, lower: turned }));
  pick("upper");
  run("putBack");
  await screen.findByText("upper is back where the steps drew it.");
  expect(useMove.getState().isOn).toBe(false);
  expect(placeOf("upper")).toBeUndefined();
  expect(spotOn("lower", 50, 5, 0).distanceTo(new Vector3(50, 5, 0))).toBeLessThan(0.01);
  // What it hangs on is somewhere else, so it can't go back alone.
  const up: PartPlace = { moved: [0, 0, 10] };
  act(() => placeParts({ base: up, upper: up, lower: up }));
  const before = openFile();
  run("putBack");
  await screen.findByText(/The joints hold upper somewhere else/);
  expect(openFile()).toBe(before);
});

test("putting back stops if the file changes in between", async () => {
  openArm();
  const turned = { moved: [25, -15, 0], turned: { angle: 90, around: [0, 0, 1] } } as PartPlace;
  act(() => placeParts({ upper: turned, lower: turned }));
  pick("upper");
  run("putBack");
  act(() => placeParts({ lower: { ...turned, moved: [25, -15, 1] } }));
  await screen.findByText(/The part was changed meanwhile/);
  expect(placeOf("upper")).toEqual(turned);
});
