import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Vector3 } from "three";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { finishDeleting, startDeleting } from "@/deleting/mode";
import { useArrow } from "@/extrude/arrow";
import type { EcadFile, Step } from "@/format";
import { usePickAgain } from "@/model/pickAgain";
import { select, useSelection } from "@/model/selection";
import { useServer } from "@/server/store";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { editSketch, finishSketch } from "@/sketch/mode";
import { ORIGIN_PLANES } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { pickUnder } from "@/sketch/tools/constraints/picking";
import { addVariable, changeVariable, newDocument, openDocument, openFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { HOME, lookFrom } from "@/view/orbit";
import { useView } from "@/view/view";

import { sectionArrow } from "./arrow";
import { chooseThing } from "./mode";
import { cutNow, visibleSolids } from "./shown";
import { boxForTest } from "./solidsForTest";
import { useSection } from "./state";

const user = userEvent.setup({ delay: null });
const [WIDTH, HEIGHT] = [800, 600];

const steps: Step[] = [
  { id: "early", name: "Early", kind: "plane", place: { kind: "lean", on: "XY" } },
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
  { id: "far", name: "Far", kind: "plane", place: { kind: "lean", on: "XY", offset: 15 } },
];
const file: EcadFile = {
  version: 1,
  variables: [],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [
        { id: "box", name: "Box" },
        { id: "lid", name: "Lid" },
      ],
      steps,
      joints: [],
    },
  ],
};
/** A hollow box with a lid on it. */
const box = (top: number) =>
  boxForTest(
    "box",
    [0, 0, 0],
    [20, 20, top],
    [
      [2, 2, 2],
      [18, 18, top - 2],
    ],
  );
const solidsWith = (top = 20, name = "test.ecad.json") => ({
  name,
  revision: String(top),
  parts: [box(top), boxForTest("lid", [0, 0, top], [20, 20, top + 4])],
  sketches: [
    {
      id: "drawn",
      plane: { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
      outline: [],
      points: {},
      radii: {},
      outside: {},
      areas: [],
    } satisfies NonNullable<ReturnType<typeof useServer.getState>["solids"]>["sketches"][number],
  ],
  planes: [
    {
      id: "far",
      plane: {
        at: [200, 0, 15] satisfies [number, number, number],
        x: [1, 0, 0] satisfies [number, number, number],
        y: [0, 1, 0] satisfies [number, number, number],
      },
    },
  ],
  problems: [],
});

beforeAll(useEngine);
afterAll(stopEngine);
beforeEach(() => {
  Element.prototype.setPointerCapture = () => {};
  useSection.setState(useSection.getInitialState(), true);
  useSketch.setState(useSketch.getInitialState(), true);
  useSelection.setState({ selected: [], hovered: null });
  useWindow.setState(startingWindow(1366));
  useView.setState({ pose: HOME, orthographic: true, facing: false, aspect: WIDTH / HEIGHT });
  openForTest(file);
  useServer.setState({ solids: solidsWith() });
  render(<App />);
  vi.spyOn(view(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, WIDTH, HEIGHT));
  act(() => useView.setState({ pose: { ...HOME, target: new Vector3(10, 10, 10) } }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const view = () => screen.getByRole("region", { name: "3D view" });
const run = (id: Parameters<typeof commandOf>[0]) => act(() => runCommand(commandOf(id)));
const press = (key: string) => act(() => void fireEvent.keyDown(document.body, { key }));
const section = () => useSection.getState().section;
const row = (name: string) => screen.getByRole("button", { name });
const said = () => useWindow.getState().notice;
const lookFromAbove = () =>
  act(() => useView.setState({ pose: lookFrom(useView.getState().pose, 0, 0, 1) }));
const pixelOf = (at: Vector3) => {
  const { x, y } = at.clone().project(lensOf(view()).camera);
  return { clientX: ((x + 1) / 2) * WIDTH, clientY: ((1 - y) / 2) * HEIGHT };
};
const click = (x: number, y: number, z: number) =>
  act(() => void fireEvent.click(view(), pixelOf(new Vector3(x, y, z))));
const distance = () => screen.getByRole<HTMLInputElement>("textbox", { name: /^Distance/ });
/** How far the parts that are left reach along an axis. */
const reach = (axis: number) => {
  const values = visibleSolids().flatMap(({ positions, triangles }) =>
    [...triangles].map((corner) => positions[corner * 3 + axis]!),
  );
  return [Math.min(...values), Math.max(...values)];
};

test("it cuts through the middle right away, away from you, and never touches the file", () => {
  const before = openFile();
  run("section");
  expect(section()?.on).toBe("XZ");
  expect(distance().value).toBe("-10");
  // You look from the front, so that half goes.
  expect(reach(1)).toEqual([10, 20]);
  act(() => screen.getByRole("checkbox", { name: "Show the other side" }).click());
  expect(reach(1)).toEqual([0, 10]);
  press("Enter");
  expect(screen.queryByRole("form", { name: "Section view" })).toBeNull();
  expect(reach(1)).toEqual([0, 10]);
  run("section");
  expect(reach(1)).toEqual([0, 20]);
  expect(openFile()).toBe(before);
  // It comes back where it was, without asking again.
  run("section");
  expect(reach(1)).toEqual([0, 10]);
  expect(useSection.getState().isOpen).toBe(false);
});

test("a flat face or a plane can be clicked, and a distance typed", async () => {
  lookFromAbove();
  run("section");
  expect(section()?.on).toBe("XY");
  click(15, 15, 2);
  expect(section()).toMatchObject({ on: "box/h4", length: 0 });
  await user.clear(distance());
  await user.type(distance(), "5");
  expect(reach(2)).toEqual([0, 7]);
  act(() => row("Far").click());
  expect(section()).toMatchObject({ on: "far/plane", length: 0 });
  expect(reach(2)).toEqual([0, 15]);
});

test("cancel brings back what there was", () => {
  run("section");
  act(() => screen.getByRole("button", { name: "Cancel" }).click());
  expect(useSection.getState()).toMatchObject({ isOn: false, section: undefined });
  run("section");
  press("Escape");
  run("editSection");
  act(() => screen.getByRole("button", { name: "XY plane" }).click());
  act(() => screen.getByRole("button", { name: "Cancel" }).click());
  expect(useSection.getState()).toMatchObject({ isOn: true, isOpen: false });
  expect(section()?.on).toBe("XZ");
});

test("what is cut away can't be selected, but what shows behind it can", () => {
  lookFromAbove();
  click(10, 10, 24);
  expect(useSelection.getState().selected).toEqual([{ kind: "face", part: "lid", name: "lid/s5" }]);
  act(() => select(null));
  run("section");
  press("Enter");
  click(10, 10, 2);
  expect(useSelection.getState().selected).toEqual([{ kind: "face", part: "box", name: "box/h4" }]);
  // What was cut through is no face, so that is the part.
  click(1, 10, 12);
  expect(useSelection.getState().selected).toEqual([{ kind: "part", part: "box", name: "" }]);
});

test("dragging the arrow moves the cut", () => {
  run("section");
  const arrow = sectionArrow(useView.getState().pose.distance)!;
  const from = pixelOf(arrow.start.clone().lerp(arrow.tip, 0.5));
  const to = pixelOf(
    arrow.start
      .clone()
      .lerp(arrow.tip, 0.5)
      .add(new Vector3(0, 6, 0)),
  );
  const mouse = (type: string, at: typeof from, buttons: number) =>
    act(() => void fireEvent(view(), new MouseEvent(type, { ...at, buttons, bubbles: true })));
  mouse("pointermove", from, 0);
  mouse("pointerdown", from, 1);
  mouse("pointermove", to, 1);
  mouse("pointerup", to, 0);
  expect(distance().value).toBe("-16");
  expect(reach(1)).toEqual([16, 20]);
});

test("a formula works, and follows its variables", async () => {
  act(() => addVariable({ name: "deep", value: 4 }));
  run("section");
  await user.clear(distance());
  await user.type(distance(), "-deep");
  await act(settled);
  expect(reach(1)).toEqual([4, 20]);
  expect(sectionArrow(100)).toBeUndefined();
  await act(async () => {
    const now = openFile()!;
    useServer.setState({ file: { ...now, variables: [{ name: "deep", value: 7 }] } });
    await settled();
  });
  expect(reach(1)).toEqual([7, 20]);
  // One that can't be used leaves the cut where it was, and says why.
  await user.type(distance(), "er");
  await act(settled);
  expect(reach(1)).toEqual([7, 20]);
  press("Escape");
  expect(said()).toMatch(/deeper/);
  expect(useSection.getState().isOpen).toBe(true);
});

test("it follows the face, and stays where it was if that goes away", () => {
  lookFromAbove();
  act(() => select({ kind: "face", part: "box", name: "box/s5" }));
  run("section");
  expect(reach(2)).toEqual([0, 20]);
  act(() => useServer.setState({ solids: solidsWith(30) }));
  expect(reach(2)).toEqual([0, 30]);
  act(() =>
    useServer.setState({
      solids: { ...solidsWith(40), parts: [boxForTest("lid", [0, 0, 0], [20, 20, 40])] },
    }),
  );
  expect(section()?.isGone).toBe(true);
  expect(screen.getByText("That is gone. The cut stays where it was.")).toBeTruthy();
  expect(reach(2)).toEqual([0, 30]);
  act(() => useServer.setState({ solids: solidsWith(20) }));
  expect(section()?.isGone).toBe(false);
});

test("a sketch keeps the view cut open, and the cut can be switched meanwhile", () => {
  run("section");
  act(() => editSketch("drawn"));
  expect(said()).toBe("Finish the section first.");
  press("Enter");
  act(() => editSketch("drawn"));
  expect(useSketch.getState().open).toBeDefined();
  expect(cutNow()).toBeDefined();
  run("editSection");
  expect(said()).toBe("Finish the sketch first.");
  run("section");
  expect(cutNow()).toBeUndefined();
  run("section");
  expect(cutNow()).toBeDefined();
  act(() => finishSketch());
  expect(cutNow()).toBeDefined();
});

test("another document or file starts whole", () => {
  run("section");
  press("Enter");
  act(newDocument);
  expect(useSection.getState()).toMatchObject({ isOn: false, section: undefined });
  run("section");
  expect(said()).toBe("There's no part to cut open yet.");
});

test("a rebuild keeps what was set, also with the plane selected in the list", () => {
  const far = { kind: "step", part: "", name: "far" } as const;
  act(() => select(far));
  run("section");
  expect(section()?.on).toBe("far/plane");
  act(() => screen.getByRole("button", { name: "XZ plane" }).click());
  fireEvent.change(distance(), { target: { value: "-3" } });
  act(() => useServer.setState({ solids: solidsWith() }));
  expect(section()).toMatchObject({ on: "XZ", length: -3 });
  act(() => row("Far").click());
  expect(section()?.on).toBe("far/plane");
});

test("cancel goes back to a formula with the variables of now", async () => {
  act(() => addVariable({ name: "deep", value: 4 }));
  run("section");
  fireEvent.change(distance(), { target: { value: "-deep" } });
  await act(settled);
  press("Enter");
  run("editSection");
  act(() => screen.getByRole("button", { name: "XY plane" }).click());
  await act(async () => {
    changeVariable({ name: "deep", value: 4 }, { name: "depth" });
    changeVariable({ name: "depth", value: 4 }, { value: 9 });
    await settled();
  });
  act(() => screen.getByRole("button", { name: "Cancel" }).click());
  await act(settled);
  expect(section()).toMatchObject({ distance: "-depth", length: -9, problem: undefined });
});

test("a formula that turns out wrong after Enter is said", async () => {
  run("section");
  fireEvent.change(distance(), { target: { value: "nonsense" } });
  press("Enter");
  await act(settled);
  expect(said()).toMatch(/stays where it was.*nonsense/);
  expect(reach(1)).toEqual([10, 20]);
});

test("a formula is asked again once the engine is back", async () => {
  act(() => addVariable({ name: "deep", value: 4 }));
  run("section");
  const { askSketch } = useServer.getState();
  act(() =>
    useServer.setState({ connection: "lost", askSketch: () => Promise.resolve("No connection.") }),
  );
  fireEvent.change(distance(), { target: { value: "-deep" } });
  await act(settled);
  expect(section()?.problem).toBe("No connection.");
  await act(async () => {
    useServer.setState({ connection: "connected", askSketch });
    await settled();
  });
  expect(section()).toMatchObject({ length: -4, problem: undefined });
});

test("seen from its end the arrow can't be dragged, so the mouse is for the faces", () => {
  lookFromAbove();
  run("section");
  const { start } = sectionArrow(useView.getState().pose.distance)!;
  act(() => void fireEvent(view(), new MouseEvent("pointermove", { ...pixelOf(start) })));
  expect(useArrow.getState().isAimed).toBe(false);
});

test("a face that nothing tells apart can't be used", () => {
  run("section");
  act(() => chooseThing({ kind: "face", part: "box", name: "box/s5 (1 of 2)" }));
  expect(said()).toContain("looks just like this one");
  expect(section()?.on).toBe("XZ");
});

test("a sketch can't be tied to an edge that is cut away", () => {
  const solids = solidsWith();
  const lid = boxForTest("lid", [0, 0, 20], [20, 20, 24]);
  const line = new Float32Array([0, 5, 24, 20, 5, 24]); // Not on an axis.
  lid.edges = [
    {
      name: "early/s1 & early/s5",
      names: [],
      faces: [2, 5],
      beside: [],
      points: 2,
      line,
      length: 20,
      closed: false,
    },
  ];
  act(() => useServer.setState({ solids: { ...solids, parts: [solids.parts[0]!, lid] } }));
  lookFromAbove();
  act(() => editSketch("drawn"));
  act(() => useView.setState({ pose: lookFrom(useView.getState().pose, 0, 0, 1) }));
  const sketch = openFile()!.documents[0]!.steps.find((step) => step.kind === "sketch")!;
  const under = () => {
    const at = pixelOf(new Vector3(10, 5, 24));
    const event = new MouseEvent("pointermove", at);
    const place: [number, number] = [10, 5];
    const spot = { at: place, exact: place, grid: place, pixel: 0.01, event };
    return pickUnder(sketch, spot, ["line"]);
  };
  expect(under()?.id).toBe("early/s1 & early/s5");
  act(() => {
    useSection.setState({
      isOn: true,
      section: {
        documentId: "d",
        on: "XY",
        base: ORIGIN_PLANES.XY!,
        isGone: false,
        distance: "10",
        length: 10,
        isFlipped: false,
      },
    });
  });
  expect(under()).toBeUndefined();
});

test("deleting the plane it is on leaves the cut where it is, and undo brings the plane back", () => {
  act(() => select({ kind: "step", part: "", name: "far" }));
  run("section");
  press("Enter");
  expect(reach(2)).toEqual([0, 15]);
  act(() => startDeleting([{ kind: "step", part: "", name: "far" }]));
  act(() => finishDeleting());
  act(() => useServer.setState({ solids: { ...solidsWith(), planes: [] } }));
  expect(section()?.isGone).toBe(true);
  expect(reach(2)).toEqual([0, 15]);
  run("undo");
  act(() => useServer.setState({ solids: solidsWith() }));
  expect(section()?.isGone).toBe(false);
});

test("a face that is half picked again isn't lost to a section", () => {
  act(() =>
    usePickAgain.setState({ where: "x", chosen: { kind: "face", part: "box", name: "box/s5" } }),
  );
  run("section");
  expect(section()).toBeUndefined();
  expect(said()).toBe("Finish picking the face first.");
  act(() => usePickAgain.setState(usePickAgain.getInitialState(), true));
});

test("the arrow keys and the menu of the list leave the cut where it is", () => {
  run("section");
  const { on } = section()!;
  act(() => select({ kind: "step", part: "", name: "far" }));
  fireEvent.contextMenu(row("Far"));
  expect(section()?.on).toBe(on);
  expect(useSelection.getState().selected).toMatchObject([{ name: "far" }]);
});

test("Enter on a row of the list only closes the panel", () => {
  run("section");
  act(() => row("Far").focus());
  // The browser clicks the button that has the focus, unless this was prevented.
  expect(fireEvent.keyDown(row("Far"), { key: "Enter" })).toBe(false);
  expect(useSection.getState().isOpen).toBe(false);
});

test("nothing stays cut when someone else deletes the document", () => {
  act(newDocument);
  const [first, second] = openFile()!.documents;
  act(() => openDocument(first!.id));
  run("section");
  press("Enter");
  act(() => useServer.setState({ file: { ...openFile()!, documents: [second!] } }));
  expect(useSection.getState()).toMatchObject({ isOn: false, section: undefined });
});
