import { act, cleanup, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vite-plus/test";

import { commands, runCommand } from "@/commands/commands";
import { finishExtrude } from "@/extrude/mode";
import { useExtrude } from "@/extrude/state";
import type { Position, Sketch } from "@/format";
import { tryRules } from "@/sketch/adding";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { cancelSketch } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { useEditing } from "@/sketch/tools/editing/editing";
import { click, drag, openInPage, sketchNow, user } from "@/sketch/tools/editing/mouseForTest";
import { usePiece } from "@/sketch/tools/editing/piece";
import { line, sketchForTest } from "@/sketch/tools/editing/sketchForTest";
import { canUndo, openFile } from "@/state/file";
import { useWindow } from "@/state/window";

import { letGoOfTurn, startTurning, turnTo, useMoving } from "./state";

/* Dimensions together with trimming, moving, turning and copying. */

beforeAll(useEngine);
afterAll(stopEngine);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const corners: Record<string, Position> = {
  p1: [10, 10],
  p2: [50, 10],
  p3: [50, 30],
  p4: [10, 30],
  p5: [40, 0],
  p6: [40, 20],
};
const sides = [
  line("l1", "p1", "p2"),
  line("l2", "p2", "p3"),
  line("l3", "p3", "p4"),
  line("l4", "p4", "p1"),
];
const sized = sketchForTest(corners, [...sides, line("l5", "p5", "p6")], {
  dimensions: [
    { id: "d1", kind: "distance", items: ["l1"], value: 40, label: [0, -6] },
    { id: "d2", kind: "distance", items: ["l1", "l3"], value: 20, label: [-30, 0] },
  ],
});
/** Held in its place by sizes to the origin. */
const placed: Sketch = {
  ...sized,
  shapes: sides,
  points: sized.points.slice(0, 4),
  dimensions: [
    ...sized.dimensions,
    { id: "d3", kind: "horizontal", items: ["origin", "p1"], value: 10 },
    { id: "d4", kind: "horizontal", items: ["origin", "p2"], value: 50 },
  ],
};
const label = (text: string) => screen.getByRole("button", { name: `Dimension ${text}` });
const run = (id: string) => act(() => runCommand(commands.find((command) => command.id === id)!));
const undo = () => run("undo");
const ids = (sketch: Sketch) => sketch.dimensions.map(({ id }) => id);

/** Keeps the engine from answering this kind of question until the test says so. */
function holdBack(slow: string) {
  const { askSketch } = useServer.getState();
  const waiting: (() => void)[] = [];
  const held = new Promise<void>((done) => waiting.push(done));
  useServer.setState({
    askSketch: async (kind, question) => {
      if (kind === slow) await held;
      return askSketch(kind, question);
    },
  });
  return async () => {
    for (const answer of waiting) answer();
    await act(settled);
    useServer.setState({ askSketch });
  };
}

test("a length that goes with a piece lights up before Delete, and the others stay", async () => {
  await openInPage(sized);
  await click([46, 10]);
  await click([46, 10]);
  expect(usePiece.getState().piece?.cut).toBeDefined();
  expect(label("40").className).toContain("bg-hold-wrong");
  expect(label("20").className).not.toContain("bg-hold-wrong");
  await user.keyboard("{Delete}");
  expect(ids(sketchNow())).toEqual(["d2"]);
  undo();
  expect(sketchNow()).toEqual(sized);
});

test("undo waits for a piece that is still being deleted, and takes that back", async () => {
  await openInPage(sized);
  await drag([40, 0], [40, -5]);
  const before = sketchNow();
  await click([46, 10]);
  const answer = holdBack("trim");
  await click([46, 10]);
  await user.keyboard("{Delete}");
  undo();
  expect(sketchNow()).toEqual(before);
  await answer();
  expect(sketchNow()).toEqual(before);
  expect(canUndo()).toBe(true); // The drag is still there.
});

test("✓ waits for a piece that is still being deleted", async () => {
  await openInPage(sized);
  await click([46, 10]);
  const answer = holdBack("trim");
  await click([46, 10]);
  await user.keyboard("{Delete}{Enter}");
  expect(useSketch.getState().open).toBeDefined();
  await answer();
  expect(useSketch.getState().open).toBeUndefined();
  const { file } = useServer.getState();
  const [step] =
    file?.documents.flatMap(({ steps }) => steps.filter((it) => it.kind === "sketch")) ?? [];
  expect(step && ids(step)).toEqual(["d2"]);
});

test("an extrude can't start while ✓ still waits, and undo right after OK takes only that back", async () => {
  await openInPage(sized);
  await click([46, 10]);
  const answer = holdBack("trim");
  await click([46, 10]);
  await user.keyboard("{Delete}{Enter}");
  run("extrude");
  expect(useExtrude.getState().draft).toBeUndefined();
  expect(useWindow.getState().notice).toBe("Finish the sketch first.");
  await answer();
  expect(useSketch.getState().open).toBeUndefined();
  const trimmed = openFile();

  run("extrude");
  expect(useExtrude.getState().draft?.sketch).toBe(sized.id);
  // The engine has to say what the areas are now, and nobody has to wait to type.
  act(() => finishExtrude());
  expect(useWindow.getState().notice).toMatch(/^Still building/);
  expect(useExtrude.getState().draft).toBeDefined();
  const solids: Solids = {
    name: "test.ecad.json",
    revision: "2",
    parts: [],
    problems: [],
    sketches: [
      {
        id: sized.id,
        plane: { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
        outline: [],
        points: {},
        radii: {},
        outside: {},
        areas: [{ around: ["l1", "l2", "l3", "l4"], size: 800, outlines: [], is_in_whole: true }],
      },
    ],
  };
  act(() => useServer.setState({ saved: true, isBuilding: false, solids }));
  act(() => finishExtrude());
  expect(openFile()?.documents[0]?.steps.at(-1)?.kind).toBe("extrude");
  undo();
  expect(openFile()).toEqual(trimmed);
});

test("undo waits for a move that was typed", async () => {
  await openInPage(sized);
  await click([25, 20]);
  const answer = holdBack("shift");
  act(() => screen.getByRole("textbox", { name: /Move along X/ }).focus());
  await user.keyboard("5{Enter}");
  undo();
  await answer();
  expect(sketchNow()).toEqual(sized);
  expect(canUndo()).toBe(false);
});

test("turning takes the labels of its sizes along", async () => {
  await openInPage(sized);
  await click([25, 20]);
  act(() => screen.getByRole("textbox", { name: /Turn, in degrees/ }).focus());
  await user.keyboard("90{Enter}");
  await act(settled);
  expect(sketchNow().dimensions.map((each) => each.label)).toEqual([
    [6, 0],
    [0, -30],
  ]);
});

test("a size that blocks a turn lights up, and Let it turn takes only that away", async () => {
  await openInPage(placed);
  await click([25, 20]);
  await user.click(screen.getByRole("button", { name: "Turn" }));
  expect(label("50").className).toContain("bg-hold-selected");
  await user.click(screen.getByRole("button", { name: "Let it turn" }));
  await act(settled);
  const left = ids(sketchNow());
  expect(left).toHaveLength(3);
  expect(left.slice(0, 2)).toEqual(["d1", "d2"]);
  expect(screen.getByRole("button", { name: "Turn" }).ariaDisabled).not.toBe("true");
});

const typeInX = async (text: string) => {
  act(() => screen.getByRole("textbox", { name: /Move along X/ }).focus());
  await user.keyboard(text);
};
const place = (id: string) => sketchNow().points.find((point) => point.id === id)?.at;
const said = () => useWindow.getState().notice;

test("undo waits for a drag that nothing has been heard of yet, and takes only that back", async () => {
  await openInPage(sized);
  await drag([40, 0], [40, -5]);
  const before = sketchNow();
  const answer = holdBack("pull");
  await drag([25, 20], [25, 30]);
  undo();
  await answer();
  expect(sketchNow()).toEqual(before);
  expect(canUndo()).toBe(true);
});

test("✓ and another tool don't lose a drag that nothing has been heard of yet", async () => {
  for (const key of ["{Enter}", "r"]) {
    // oxlint-disable-next-line no-await-in-loop -- One after the other.
    await openInPage(sized);
    const answer = holdBack("pull");
    await drag([25, 20], [25, 30]);
    await user.keyboard(key);
    await answer();
    const { file } = useServer.getState();
    const [step] = file!.documents.flatMap(({ steps }) => steps);
    expect(step?.kind === "sketch" && step.points[0]?.at).toEqual([10, 20]);
    cleanup();
  }
});

test("Delete right after a drag deletes from where it was let go", async () => {
  await openInPage(sized);
  const answer = holdBack("pull");
  await drag([25, 20], [25, 30]);
  await user.keyboard("{Delete}");
  await answer();
  expect(sketchNow().shapes.map(({ id }) => id)).toEqual(["l5"]);
  undo();
  expect(place("p1")).toEqual([10, 20]);
});

test("undo waits for a turn that nothing has been heard of yet", async () => {
  await openInPage({ ...sized, dimensions: [] });
  await click([25, 20]);
  const before = sketchNow();
  const answer = holdBack("turn");
  act(() => {
    startTurning(useMoving.getState().held!);
    turnTo(30);
    void letGoOfTurn();
  });
  // What is selected next mustn't end up being turned.
  await click([40, 1]);
  undo();
  await answer();
  expect(sketchNow()).toEqual(before);
  expect(canUndo()).toBe(false);
});

test("a piece is deleted whatever is clicked or pressed after Delete", async () => {
  await openInPage(sized);
  const answer = holdBack("trim");
  await click([46, 10]);
  await click([46, 10]);
  await user.keyboard("{Delete}{Escape}");
  await click([30, 30]);
  await answer();
  expect(ids(sketchNow())).toEqual(["d2"]);
  expect(sketchNow().shapes).toHaveLength(5);
  expect(useEditing.getState().selected).toEqual(["l3"]);
});

test("the middle of a circle is all of it, also when a piece of it was picked", async () => {
  await openInPage(
    sketchForTest({ p1: [20, 20], p2: [0, 25], p3: [45, 25] }, [
      { id: "o1", kind: "circle", center: "p1", radius: 12 },
      line("l1", "p2", "p3"),
    ]),
  );
  await click([20, 8]);
  await click([20, 8]);
  expect(usePiece.getState().piece?.cut).toBeDefined();
  await click([20, 16]);
  expect(usePiece.getState().piece).toBeUndefined();
  await user.keyboard("{Delete}");
  expect(sketchNow().shapes.map(({ id }) => id)).toEqual(["l1"]);
});

test("moving a line lets go of the piece, and keeps the line selected", async () => {
  await openInPage(sized);
  await click([46, 10]);
  await click([46, 10]);
  await typeInX("5{Enter}");
  await act(settled);
  expect(place("p1")).toEqual([15, 10]);
  expect(usePiece.getState().piece).toBeUndefined();
  expect(useEditing.getState().selected).toEqual(["l1"]);
});

test("✗ during a typed move only says what ✗ did", async () => {
  await openInPage(sized);
  await drag([40, 0], [40, -5]);
  await click([25, 20]);
  const answer = holdBack("shift");
  await typeInX("5{Enter}");
  act(() => cancelSketch());
  await answer();
  expect(said()).not.toMatch(/changed meanwhile/);
});

test("a typed move that waited isn't done once ids mean something else", async () => {
  await openInPage(sized);
  await click([25, 20]);
  const answer = holdBack("look");
  // A size that is still being tried.
  void tryRules((sketch) => ({
    ...sketch,
    dimensions: [...sketch.dimensions, { id: "d9", kind: "distance", items: ["l2"], value: 20 }],
  }));
  await typeInX("5{Enter}");
  act(() => useServer.setState({ newIds: [] }));
  await answer();
  expect(place("p1")).toEqual([10, 10]);
  expect(said()).toMatch(/changed meanwhile/);
});

test("icons of constraints and labels of dimensions look the same, whatever happens to them", async () => {
  await openInPage({
    ...sized,
    constraints: [{ id: "c1", kind: "horizontal", items: ["l1"] }],
  });
  const both = [label("40"), screen.getByRole("button", { name: "Horizontal, line" })];
  const looks = () =>
    both.map(({ className }) => className.split(" ").filter((name) => name.includes("-hold")));
  expect(looks()).toEqual([
    ["bg-hold", "border-hold-edge"],
    ["bg-hold", "border-hold-edge"],
  ]);
  // Merging the classes can drop one of its own.
  expect(label("40").className).toContain("text-small");
  act(() => useEditing.setState({ selected: ["d1", "c1"] }));
  expect(looks()).toEqual([["bg-hold-selected"], ["bg-hold-selected"]]);
  act(() => useEditing.setState({ selected: [], doomed: ["d1", "c1"] }));
  expect(looks()).toEqual([["bg-hold-wrong"], ["bg-hold-wrong"]]);
  act(() => useEditing.setState({ doomed: [] }));
  for (const each of both) {
    await user.hover(each);
    expect(each.className).toContain("bg-hold-hovered");
    await user.unhover(each);
  }
});
