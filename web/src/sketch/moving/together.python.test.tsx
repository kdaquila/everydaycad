import { act, cleanup, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vite-plus/test";

import { commands, runCommand } from "@/commands/commands";
import type { Position, Sketch } from "@/format";
import { useServer } from "@/server/store";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { useSketch } from "@/sketch/state";
import { click, drag, openInPage, sketchNow, user } from "@/sketch/tools/editing/mouseForTest";
import { usePiece } from "@/sketch/tools/editing/piece";
import { line, sketchForTest } from "@/sketch/tools/editing/sketchForTest";
import { canUndo } from "@/state/file";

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
const undo = () => act(() => runCommand(commands.find(({ id }) => id === "undo")!));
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
  expect(label("40").className).toContain("bg-size-wrong");
  expect(label("20").className).not.toContain("bg-size-wrong");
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
  expect(label("50").className).toContain("bg-size-selected");
  await user.click(screen.getByRole("button", { name: "Let it turn" }));
  await act(settled);
  const left = ids(sketchNow());
  expect(left).toHaveLength(3);
  expect(left.slice(0, 2)).toEqual(["d1", "d2"]);
  expect(screen.getByRole("button", { name: "Turn" }).ariaDisabled).not.toBe("true");
});
