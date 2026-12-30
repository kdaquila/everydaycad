import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import type { EcadFile, Extrude, Position, Sketch } from "@/format";
import { select, useSelection } from "@/model/selection";
import { meshForTest, solidForTest } from "@/model/solidForTest";
import type { Author, SketchShape } from "@/server/messages";
import { type Notice, type OpenClash, useServer } from "@/server/store";
import { changeSketch as withSketch, newFile } from "@/state/edits";
import {
  addVariable,
  canRedo,
  canUndo,
  changeSketch,
  changeVariable,
  currentDocument,
  openFile,
  redo,
  undo,
} from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { say, startingWindow, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { HOME } from "@/view/orbit";
import { useView } from "@/view/view";

import { editSketch, finishSketch, hasTurnedAway, startTool } from "./mode";
import { ORIGIN_PLANES, toPixel } from "./plane";
import { useSketch } from "./state";
import { type DrawingTool, drawingTools, type Spot } from "./tools";

const user = userEvent.setup({ delay: null });
const [WIDTH, HEIGHT] = [800, 600];
const top = { at: [0, 0, 10], x: [1, 0, 0], y: [0, 1, 0] } satisfies SketchShape["plane"];
const TOP = { kind: "face", part: "plate", name: "plate/top" } as const;

const drawing = (id: string, on = "XY"): Sketch => ({
  id,
  name: id,
  kind: "sketch",
  on,
  points: [
    { id: "a", at: [0, 0] },
    { id: "b", at: [10, 0] },
  ],
  shapes: [{ id: "l", kind: "line", start: "a", end: "b" }],
  constraints: [],
  dimensions: [],
});

/** A file with a cube whose top is flat, and the engine's answer for it. */
function openCube(steps: Sketch[] = [], sketches: SketchShape[] = []) {
  const { documents, ...rest } = newFile("Document 1");
  const file: EcadFile = {
    ...rest,
    documents: [{ ...documents[0]!, parts: [{ id: "plate", name: "Plate" }], steps }],
  };
  const solid = solidForTest();
  const faces = solid.faces.map((face) =>
    face.name === TOP.name ? { ...face, plane: top } : face,
  );
  openForTest(file);
  const parts = [{ ...solid, faces }];
  useServer.setState({
    solids: { name: "test.ecad.json", revision: "", parts, sketches, problems: [] },
  });
}

/** A tool that draws a line with two clicks. */
function toolForTest() {
  let from: Spot | undefined;
  const drags: Position[] = [];
  const tool: DrawingTool = {
    id: "pen",
    Hint: () => "Trial hint",
    Options: () => <p>Trial options</p>,
    press: (spot) => {
      const first = from;
      from = first ? undefined : spot;
      if (!first) return;
      changeSketch(useSketch.getState().open!.id, (sketch) => ({
        ...sketch,
        points: [
          { id: "a", at: first.at },
          { id: "b", at: spot.at },
        ],
        shapes: [{ id: "l", kind: "line", start: "a", end: "b" }],
      }));
    },
    drag: ({ at }) => void drags.push(at),
    stop: () => {
      const wasDrawing = from !== undefined;
      from = undefined;
      return wasDrawing;
    },
  };
  return { tool, drags };
}

beforeEach(() => {
  Element.prototype.setPointerCapture = () => {};
  useSketch.setState(useSketch.getInitialState(), true);
  useSelection.setState({ selected: [], hovered: null });
  useWindow.setState(startingWindow(1366));
  useView.setState({ pose: HOME, orthographic: false, facing: false, aspect: WIDTH / HEIGHT });
  openCube();
  render(<App />);
  vi.spyOn(view(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, WIDTH, HEIGHT));
});
afterEach(() => {
  cleanup();
  drawingTools.delete("pen");
  vi.restoreAllMocks();
});

const steps = () => currentDocument()?.steps ?? [];
const sketch = () => steps().find((step): step is Sketch => step.kind === "sketch");
const isOpen = () => useSketch.getState().open !== undefined;
const view = () => screen.getByRole("region", { name: "3D view" });
const notice = () => useWindow.getState().notice;
const footer = (text: string) => screen.queryByText(text, { selector: "output *, output" });

/** The mouse, over a place in the open sketch. */
const over = (at: Position) => {
  const plane = useSketch.getState().open?.place.plane ?? ORIGIN_PLANES.XY!;
  const { x, y } = toPixel(plane, at, lensOf(view()));
  return { clientX: x, clientY: y, x, y };
};
const nextFrame = () => act(() => new Promise((done) => requestAnimationFrame(() => done(null))));
const move = (at: Position) => {
  fireEvent.pointerMove(view(), { ...over(at), buttons: 0 });
  return nextFrame();
};
async function click(at: Position) {
  const mouse = over(at);
  fireEvent.pointerDown(view(), { ...mouse, button: 0, buttons: 1 });
  fireEvent.pointerUp(view(), { ...mouse, button: 0 });
  fireEvent.click(view(), mouse);
  await nextFrame();
}

test("S and Enter start a sketch on XY, and Enter leaves it", async () => {
  await user.keyboard("s");
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "XY plane" }));
  expect(steps()).toHaveLength(0);

  await user.keyboard("{Enter}");
  expect(sketch()).toMatchObject({ name: "Sketch 1", on: "XY", points: [], shapes: [] });
  expect(sketch()).not.toHaveProperty("part");
  expect(screen.getByRole("form", { name: "Sketch 1" })).toBeDefined();
  expect(useView.getState().pose.pitch).toBeCloseTo(Math.PI / 2);
  expect(useView.getState().facing).toBe(true);

  await user.keyboard("{Enter}");
  expect(isOpen()).toBe(false);
  expect(useView.getState().pose).toEqual(HOME);
  expect(useSelection.getState().selected).toMatchObject([{ kind: "step", name: "sketch-1" }]);
});

test("Esc while picking adds nothing", async () => {
  await user.keyboard("s{Escape}");

  expect(useSketch.getState().isPicking).toBe(false);
  expect(canUndo()).toBe(false);
});

test("clicking a face starts on it, with its outline", async () => {
  // So near that the squares of the planes are smaller than the cube.
  const pose = { ...useView.getState().pose, distance: 20 };
  act(() => useView.setState({ pose: { ...pose, target: pose.target.clone().set(5, 5, 10) } }));
  await user.keyboard("s");

  const middle = { clientX: WIDTH / 2, clientY: HEIGHT / 2, x: WIDTH / 2, y: HEIGHT / 2 };
  fireEvent.pointerMove(view(), { ...middle, buttons: 0 });
  await nextFrame();
  expect(useSelection.getState().hovered).toMatchObject(TOP);
  fireEvent.click(view(), middle);

  expect(sketch()).toMatchObject({ on: "plate/top", part: "plate" });
  expect(useSketch.getState().open?.place.outline).toEqual([
    {
      points: [
        [0, 0],
        [10, 0],
      ],
    },
  ]);
  expect(screen.getByText("Top of Plate")).toBeDefined();
});

test("a face that is selected is used right away, but not a round one", async () => {
  act(() => select(TOP));
  await user.keyboard("s");
  expect(sketch()?.on).toBe("plate/top");
  await user.keyboard("{Escape}");

  // The sides of this cube have no plane, as if they were round.
  act(() => select({ ...TOP, name: "plate/l1" }));
  await user.keyboard("s");
  expect(useSketch.getState().isPicking).toBe(true);
  expect(sketch()).toBeUndefined();
});

test("Esc removes a new sketch that is still empty, and never one with something in it", async () => {
  await user.keyboard("s{Enter}{Escape}");
  expect(isOpen()).toBe(false);
  expect(sketch()).toBeUndefined();

  await user.keyboard("s{Enter}");
  act(() => changeSketch("sketch-1", ({ id, on }) => drawing(id, on)));
  await user.keyboard("{Escape}{Escape}");
  expect(isOpen()).toBe(true);
  expect(sketch()?.shapes).toHaveLength(1);
  expect(footer("Press Enter or ✓ to leave the sketch.")).not.toBeNull();
});

test("✗ puts a sketch back the way it was, and undo brings the changes back", async () => {
  act(() => openCube([drawing("old")]));
  await user.dblClick(screen.getByText("old"));
  expect(isOpen()).toBe(true);
  act(() => changeSketch("old", (now) => ({ ...now, shapes: [] })));

  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(isOpen()).toBe(false);
  expect(sketch()).toEqual(drawing("old"));

  act(() => void undo());
  expect(sketch()?.shapes).toHaveLength(0);
  expect(canRedo()).toBe(true);
});

/** An agent changes the open sketch, as the server would tell it. */
function agentChanges(
  edit: (sketch: Sketch) => Sketch,
  by: Author[] = [{ kind: "script", name: "Claude" }],
) {
  act(() => {
    const before = openFile()!;
    const file = withSketch(before, sketch()!.id, edit);
    const news = { by, note: "", changes: [], before, after: file, earlier: 0 };
    useServer.setState({ file, notice: { ...news, kind: "news" } });
  });
}

test("✗ leaves what an agent changed in the sketch meanwhile", async () => {
  const apply = vi.spyOn(useServer.getState(), "apply").mockImplementation(() => {});
  act(() => openCube([drawing("old")]));
  await user.dblClick(screen.getByText("old"));
  const c = { id: "c", at: [5, 5] satisfies Position };
  agentChanges((now) => ({ ...now, points: [...now.points, c] }));
  act(() => changeSketch("old", (now) => ({ ...now, shapes: [] })));

  await user.click(screen.getByRole("button", { name: "Cancel" }));

  const before = drawing("old");
  expect(sketch()).toEqual({ ...before, points: [...before.points, c] });
  expect(apply).not.toHaveBeenCalled();
  expect(footer("Undid your changes to old, and nothing that Claude did.")).not.toBeNull();
});

test("✗ also takes back what was drawn before the agent's change, and only that", async () => {
  const apply = vi.spyOn(useServer.getState(), "apply").mockImplementation(() => {});
  act(() => openCube([drawing("old")]));
  await user.dblClick(screen.getByText("old"));
  act(() => changeSketch("old", (now) => ({ ...now, shapes: [] })));
  agentChanges((now) => ({ ...now, description: "Agent" }));

  await user.click(screen.getByRole("button", { name: "Cancel" }));

  // The server puts this together with the agent's change.
  expect(apply).toHaveBeenCalledOnce();
  const { before, after } = apply.mock.calls[0]![0];
  expect(before.documents[0]?.steps).toEqual([{ ...drawing("old"), shapes: [] }]);
  expect(after.documents[0]?.steps).toEqual([drawing("old")]);
  expect(sketch()?.description).toBe("Agent");
});

/** Your own drawing, an agent's change, and then ✗, which only the server can finish. */
async function cancelAfterAgent() {
  const apply = vi
    .spyOn(useServer.getState(), "apply")
    .mockImplementation(() => useServer.setState({ saved: false }));
  act(() => openCube([drawing("old")]));
  await user.dblClick(screen.getByText("old"));
  act(() => changeSketch("old", (now) => ({ ...now, shapes: [] })));
  agentChanges((now) => ({ ...now, description: "Agent" }));
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(apply).toHaveBeenCalledOnce();
  expect(footer("Undoing your changes to old…")).not.toBeNull();
}

/** Their version of this sketch is another one than yours. */
const clashWith = (by: OpenClash["by"], id = "old"): OpenClash => ({
  mine: [],
  theirs: [],
  file: openFile()!,
  base: withSketch(openFile()!, id, (now) => ({ ...now, description: "Theirs" })),
  by,
  isUndoable: false,
});

test("✗ says that it undid your changes once that is so", async () => {
  await cancelAfterAgent();
  act(() => useServer.setState({ saved: true }));
  expect(footer("Undid your changes to old, and nothing that Claude did.")).not.toBeNull();
});

test("✗ says so when some of it clashed", async () => {
  await cancelAfterAgent();
  const clash = clashWith([{ kind: "script", name: "Claude" }]);
  act(() => useServer.setState({ clashes: [clash], saved: true }));
  expect(
    footer(
      "Undid your changes to old, except where Claude changed the same thing. Choose above which to keep.",
    ),
  ).not.toBeNull();
});

test("✗ doesn't count a clash about something else", async () => {
  await cancelAfterAgent();
  const clash = { ...clashWith([{ kind: "script", name: "Claude" }]), base: openFile()! };
  act(() => useServer.setState({ clashes: [clash], saved: true }));
  expect(footer("Undid your changes to old, and nothing that Claude did.")).not.toBeNull();
});

test("✗ still says how it went when saving works after a while", async () => {
  await cancelAfterAgent();
  const failed: Notice = { kind: "failed", doing: "save", name: "test", problems: [] };
  act(() => useServer.setState({ notice: { ...failed, isRetried: true } }));
  expect(footer("Couldn't undo all of your changes to old.")).not.toBeNull();
  act(() => useServer.setState({ notice: null }));
  act(() => useServer.setState({ saved: true }));
  expect(footer("Undid your changes to old, and nothing that Claude did.")).not.toBeNull();
});

test("✗ doesn't say that it worked after it was refused for good", async () => {
  await cancelAfterAgent();
  const failed: Notice = { kind: "failed", doing: "save", name: "test", problems: [] };
  act(() => useServer.setState({ notice: failed }));
  act(() => useServer.setState({ notice: null }));
  act(() => useServer.setState({ saved: true }));
  expect(footer("Couldn't undo all of your changes to old.")).not.toBeNull();
});

test("✗ in a new sketch with nothing in it has nothing to say later", async () => {
  vi.spyOn(useServer.getState(), "apply").mockImplementation(() => {});
  act(() => useServer.setState({ saved: false }));
  await user.keyboard("s{Enter}");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(sketch()).toBeUndefined();
  act(() => say("Something else."));
  act(() => useServer.setState({ clashes: [clashWith([])], saved: true }));
  expect(footer("Something else.")).not.toBeNull();
});

test("✗ says so when it couldn't be saved, and doesn't talk over what came later", async () => {
  const failed: Notice = { kind: "failed", doing: "save", name: "test", problems: [] };
  await cancelAfterAgent();
  act(() => useServer.setState({ notice: failed }));
  expect(footer("Couldn't undo all of your changes to old.")).not.toBeNull();

  act(() => say("Something else."));
  act(() => useServer.setState({ saved: true }));
  expect(footer("Something else.")).not.toBeNull();
});

test("✗ corrects what it said when an agent saved at that same moment", async () => {
  act(() => openCube([drawing("old")]));
  await user.dblClick(screen.getByText("old"));
  act(() => changeSketch("old", (now) => ({ ...now, shapes: [] })));
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(footer("Undid the changes to old. Ctrl+Z brings them back.")).not.toBeNull();
  act(() => useServer.setState({ clashes: [clashWith([])], saved: true }));
  expect(
    footer(
      "Undid your changes to old, except where another program changed the same thing. Choose above which to keep.",
    ),
  ).not.toBeNull();
});

test("✗ keeps what someone did that nobody knows the name of", async () => {
  await user.keyboard("s{Enter}");
  agentChanges((now) => ({ ...drawing(now.id), name: now.name }), []);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(sketch()?.points).toHaveLength(2);
  expect(footer("Kept Sketch 1, because another program changed it too.")).not.toBeNull();
});

test("✗ doesn't bring back what an agent did and the person undid", async () => {
  act(() => openCube([drawing("old")]));
  await user.dblClick(screen.getByText("old"));
  agentChanges((now) => ({ ...now, description: "Agent" }));
  act(() => void undo());
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(sketch()).toEqual(drawing("old"));

  await user.dblClick(screen.getByText("old"));
  agentChanges((now) => ({ ...now, description: "Agent" }));
  act(() => void undo());
  act(redo);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(sketch()?.description).toBe("Agent");
});

test("leaving out what is the default doesn't count as a change by someone else", async () => {
  await user.keyboard("s{Enter}");
  const line = { id: "l", kind: "line", start: "a", end: "b", construction: false } as const;
  act(() => changeSketch("sketch-1", (now) => ({ ...now, shapes: [line] })));
  agentChanges((now) => ({ ...now, shapes: [{ id: "l", kind: "line", start: "a", end: "b" }] }));

  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(sketch()).toBeUndefined();
});

test("✗ keeps a new sketch that an agent drew in", async () => {
  await user.keyboard("s{Enter}");
  agentChanges((now) => ({ ...drawing(now.id), name: now.name }));

  await user.click(screen.getByRole("button", { name: "Cancel" }));

  expect(isOpen()).toBe(false);
  expect(sketch()?.points).toHaveLength(2);
  expect(footer("Kept Sketch 1, because Claude changed it too.")).not.toBeNull();
});

test("✗ keeps a new sketch that another step uses by now", async () => {
  await user.keyboard("s{Enter}");
  act(() => {
    const file = openFile()!;
    const [first] = file.documents;
    const extrude: Extrude = {
      id: "e",
      name: "E",
      kind: "extrude",
      part: "plate",
      sketch: "sketch-1",
      operation: "new",
      extent: { kind: "distance", distance: 5 },
    };
    useServer.setState({
      file: { ...file, documents: [{ ...first!, steps: [...first!.steps, extrude] }] },
    });
  });

  await user.click(screen.getByRole("button", { name: "Cancel" }));

  expect(isOpen()).toBe(false);
  expect(steps().map(({ id }) => id)).toEqual(["sketch-1", "e"]);
});

test("undoing the start of a sketch closes it", async () => {
  await user.keyboard("s{Enter}");
  await user.keyboard("{Control>}z{/Control}");

  expect(sketch()).toBeUndefined();
  expect(isOpen()).toBe(false);
  expect(useView.getState().pose).toEqual(HOME);
});

test("Back to sketch shows after turning away, but not after sliding or zooming", async () => {
  await user.keyboard("s{Enter}");
  const straight = useView.getState().pose;
  await user.keyboard("+");
  expect(useView.getState().pose.distance).toBeLessThan(straight.distance);
  expect(screen.queryByRole("button", { name: "Back to sketch" })).toBeNull();

  await user.keyboard("4");
  expect(hasTurnedAway()).toBe(true);
  await user.click(screen.getByRole("button", { name: "Back to sketch" }));
  expect(useView.getState().pose).toEqual(straight);

  await user.keyboard("4n");
  expect(useView.getState().pose).toEqual(straight);
});

test("points are where the engine put them, until they are moved", async () => {
  const built = {
    id: "old",
    plane: top,
    outline: [],
    points: { a: [1, 2], b: [9, 0] },
    radii: {},
    outside: {},
  } satisfies SketchShape;
  act(() => openCube([drawing("old", "plate/top")], [built]));
  await user.dblClick(screen.getByText("old"));

  await move([1.02, 2.02]);
  expect(useSketch.getState().mark).toMatchObject({ at: [1, 2], name: "Point" });

  act(() =>
    changeSketch("old", (now) => ({
      ...now,
      points: now.points.map((point) => (point.id === "a" ? { ...point, at: [4, 7] } : point)),
    })),
  );
  await move([4.02, 7.02]);
  expect(useSketch.getState().mark).toMatchObject({ at: [4, 7], name: "Point" });
});

test("Ctrl and the Snapping button turn snapping off", async () => {
  await user.keyboard("s{Enter}");

  await move([0.3, 0.4]);
  expect(useSketch.getState().mark?.name).toBe("Origin");

  fireEvent.keyDown(window, { key: "Control", ctrlKey: true });
  await nextFrame();
  expect(useSketch.getState().mark?.name).toBeUndefined();
  fireEvent.keyUp(window, { key: "Control" });
  await nextFrame();
  expect(useSketch.getState().mark?.name).toBe("Origin");

  await user.click(screen.getByRole("button", { name: "Snapping" }));
  await nextFrame();
  expect(useSketch.getState().mark?.name).toBeUndefined();
});

test("the keys of drawing tools need an open sketch, new or not", async () => {
  drawingTools.set("pen", toolForTest().tool);
  for (const key of ["p", "r", "c"]) {
    await user.keyboard(key);
    expect(useWindow.getState().notice).toBe("Open a sketch first.");
    expect(useSketch.getState().isPicking).toBe(false);
    expect(useSketch.getState().tool).toBeUndefined();
  }
  expect(steps()).toEqual([]);

  // Asking for a plane isn't an open sketch yet, and the tool isn't kept for later.
  await user.keyboard("sp");
  expect(useWindow.getState().notice).toBe("Open a sketch first.");
  await user.keyboard("{Enter}");
  expect(isOpen()).toBe(true);
  expect(useSketch.getState().tool).toBeUndefined();
  await user.keyboard("r");
  expect(useSketch.getState().tool).toBe("rectangle");
  act(finishSketch);

  await user.keyboard("c");
  expect(isOpen()).toBe(false);
  act(() => editSketch(sketch()?.id));
  await user.keyboard("c");
  expect(useSketch.getState().tool).toBe("circle");
});

test("a drawing tool gets the mouse, and Esc and Enter stop it before they leave", async () => {
  const { tool, drags } = toolForTest();
  drawingTools.set(tool.id, tool);

  await user.keyboard("s{Enter}p");
  expect(useSketch.getState().tool).toBe("pen");
  expect(screen.getByText("Trial hint")).toBeDefined();
  expect(screen.getByText("Trial options")).toBeDefined();

  await click([0, 0]);
  await user.keyboard("{Enter}");
  expect(isOpen()).toBe(true);
  expect(sketch()?.shapes).toHaveLength(0);

  await click([0, 0]);
  await click([20, 10]);
  expect(sketch()?.points.map(({ at }) => at)).toEqual([
    [0, 0],
    [20, 10],
  ]);

  // Dragging with a tool draws, and doesn't turn the view.
  const { pose } = useView.getState();
  fireEvent.pointerDown(view(), { ...over([0, 0]), button: 0, buttons: 1 });
  fireEvent.pointerMove(view(), { ...over([20, 20]), buttons: 1 });
  await nextFrame();
  expect(drags.at(-1)).toEqual([20, 20]);
  expect(useView.getState().pose).toEqual(pose);
  fireEvent.pointerUp(view(), { ...over([20, 20]), button: 0 });

  await user.keyboard("{Escape}");
  expect(useSketch.getState().tool).toBe("pen");
  await user.keyboard("{Escape}");
  expect(useSketch.getState().tool).toBeUndefined();
  expect(isOpen()).toBe(true);
  expect(sketch()?.shapes).toHaveLength(1);
});

test("opening another file with a sketch of the same id leaves the first one alone", async () => {
  await user.keyboard("s{Enter}");
  expect(sketch()?.id).toBe("sketch-1");
  const file = openFile()!;
  const documents = [{ ...file.documents[0]!, steps: [drawing("sketch-1")] }];

  act(() => useServer.setState({ name: "other.ecad.json", file: { ...file, documents } }));

  expect(isOpen()).toBe(false);
  expect(sketch()).toEqual(drawing("sketch-1"));
});

test("✗ goes back to formulas with the new name of a variable", async () => {
  const sized: Sketch = {
    ...drawing("old"),
    dimensions: [{ id: "d", kind: "distance", items: ["l"], value: "w" }],
  };
  act(() => {
    openCube([sized]);
    addVariable({ name: "w", value: 3 });
  });
  await user.dblClick(screen.getByRole("button", { name: "old" }));
  act(() => changeVariable(openFile()!.variables[0]!, { name: "width" }));
  act(() => changeSketch("old", (now) => ({ ...now, dimensions: [] })));

  await user.click(screen.getByRole("button", { name: "Cancel" }));

  expect(sketch()?.dimensions).toMatchObject([{ id: "d", value: "width" }]);
});

test("an open sketch doesn't keep the page busy", async () => {
  await user.keyboard("s{Enter}");
  await nextFrame();
  let count = 0;
  const stop = useSketch.subscribe(() => {
    count++;
  });
  for (let frame = 0; frame < 5; frame++) await nextFrame();
  stop();
  expect(count).toBe(0);
});

test("Enter in a field of a tool stays in the sketch, and the shortcuts go on working", async () => {
  drawingTools.set("pen", { id: "pen", Options: () => <input aria-label="Sides" /> });
  await user.keyboard("s{Enter}p");
  expect(document.activeElement).not.toBe(screen.getByLabelText("Sides"));

  await user.type(screen.getByLabelText("Sides"), "6{Enter}");
  expect(isOpen()).toBe(true);
  expect(document.activeElement).toBe(document.body);
  await user.click(screen.getByRole("button", { name: "OK" }));
  expect(isOpen()).toBe(false);
});

test("a tool hears about the end of a press, a new tool and Delete", async () => {
  const heard: string[] = [];
  const note = (what: string) => () => void heard.push(what);
  drawingTools.set("pen", {
    id: "pen",
    press: note("press"),
    release: note("release"),
    stop: () => heard.push("stop") > 0,
    leave: note("leave"),
    remove: (closeGap) => void heard.push(closeGap ? "dissolve" : "delete"),
  });
  await user.keyboard("s{Enter}p");
  heard.length = 0;

  fireEvent.pointerDown(view(), { ...over([5, 5]), button: 0, buttons: 1 });
  // The button was let go outside the view.
  await move([9, 9]);
  expect(heard).toEqual(["press", "release"]);

  heard.length = 0;
  await user.keyboard("{Delete}{Shift>}{Delete}{/Shift}p");
  expect(heard).toEqual(["delete", "dissolve", "stop", "leave"]);
});

test("a double click on a plane doesn't press anything in the sketch", async () => {
  const press = vi.spyOn(drawingTools.get("select")!, "press");
  await user.keyboard("s");
  const ray = toPixel(ORIGIN_PLANES.XY!, [10, -10], lensOf(view()));
  const mouse = { clientX: ray.x, clientY: ray.y };
  fireEvent.click(view(), mouse);
  expect(sketch()?.on).toBe("XY");

  fireEvent.pointerDown(view(), { ...mouse, button: 0, buttons: 1 });

  expect(press).not.toHaveBeenCalled();
});

test("clicking a mesh says why it has nothing for a sketch", async () => {
  const cube = openFile()!;
  const document = cube.documents[0]!;
  const kept = { kind: "mesh", part: "scan", file: "s-0a1b2c3d.stl", unit: "mm" } as const;
  openForTest({
    ...cube,
    documents: [
      {
        ...document,
        parts: [{ id: "scan", name: "Scan" }],
        steps: [{ ...kept, id: "scan", name: "Scan" }, drawing("s")],
      },
    ],
  });
  const solids = { name: "test.ecad.json", revision: "", sketches: [], problems: [] };
  useServer.setState({ solids: { ...solids, parts: [meshForTest()] } });
  act(() => editSketch("s"));

  for (const tool of ["project", "dimension", "parallel"]) {
    act(() => useWindow.setState({ notice: "" }));
    act(() => startTool(tool));
    await click([5, 7]);
    expect(notice()).toMatch(/^"Scan" is a mesh\. It has no edges to bring into a sketch/);
  }
  act(() => useWindow.setState({ notice: "" }));
  await click([40, 40]);
  expect(notice()).not.toContain("is a mesh");
});
