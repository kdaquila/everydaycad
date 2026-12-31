import { act, cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";

import { commands, runCommand } from "@/commands/commands";
import type { Position, Step } from "@/format";
import { useHiding } from "@/hiding/state";
import { solidForTest } from "@/model/solidForTest";
import { useServer } from "@/server/store";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { itemName } from "@/sketch/rules";
import { currentDocument, undo } from "@/state/file";
import { useWindow } from "@/state/window";

import { click, openInPage, sketchNow, user } from "./editing/mouseForTest";
import { line, sketchForTest } from "./editing/sketchForTest";

/* Tying the open sketch to corners of parts, and to own planes, axes, points and coordinate systems. */

beforeAll(useEngine);
afterAll(stopEngine);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useHiding.setState(useHiding.getInitialState(), true);
});

const mine = sketchForTest(
  { p1: [-40, 35], p2: [-10, 38], p3: [30, -30], p4: [-45, -30] },
  [line("l1", "p1", "p2"), { id: "o1", kind: "circle", center: "p3", radius: 5 }],
  { id: "mine", name: "Mine" },
);
const outline = sketchForTest({ p1: [0, 0] }, [], { id: "outline", name: "Outline", on: "XZ" });
const block: Step = {
  id: "plate",
  name: "Plate",
  kind: "extrude",
  part: "plate",
  sketch: "outline",
  operation: "add",
  extent: { kind: "distance", distance: 10 },
};
const plane = (id: string, name: string): Step => ({
  id,
  name,
  kind: "plane",
  place: { kind: "lean", on: "YZ" },
});
const steps: Step[] = [
  outline,
  block,
  plane("wall", "Wall"),
  plane("lean", "Lean"),
  plane("shelf", "Shelf"),
  { id: "beam", name: "Beam", kind: "axis", place: { kind: "along", on: "X" } },
  { id: "post", name: "Post", kind: "axis", place: { kind: "along", on: "Z" } },
  { id: "tip", name: "Tip", kind: "point", place: { kind: "point", on: "origin" } },
  { id: "frame", name: "Frame", kind: "ucs", place: { at: { kind: "point", on: "origin" } } },
];
const half = Math.SQRT1_2;

function putIn(before = steps, after: Step[] = []) {
  act(() => {
    const { file, solids } = useServer.getState();
    const [document] = file!.documents;
    useServer.setState({
      file: {
        ...file!,
        documents: [
          {
            ...document!,
            parts: [{ id: "plate", name: "Plate" }],
            steps: [...before, ...document!.steps, ...after],
          },
        ],
      },
      solids: {
        ...solids!,
        parts: [solidForTest()],
        planes: [
          { id: "wall", plane: { at: [-25, 0, 3], x: [0, 1, 0], y: [0, 0, 1] } },
          { id: "lean", plane: { at: [40, 25, 0], x: [0, 1, 0], y: [half, 0, half] } },
          { id: "shelf", plane: { at: [-45, 0, 9], x: [1, 0, 0], y: [0, 1, 0] } },
        ],
        axes: [
          { id: "beam", at: [30, -20, 5], way: [1, 0, 0] },
          { id: "post", at: [-10, -30, 0], way: [0, 0, 1] },
        ],
        points: [{ id: "tip", at: [20, 30, 0] }],
        ucs: [{ id: "frame", plane: { at: [0, 30, 0], x: [1, 0, 0], y: [0, 1, 0] } }],
      },
    });
  });
}
const start = async (id: string) => {
  act(() => runCommand(commands.find((each) => each.id === id)!));
  await act(settled);
};
const said = () => useWindow.getState().notice;
const held = () => sketchNow().constraints.map(({ kind, items }) => [kind, ...items]);

beforeEach(async () => {
  await openInPage(mine);
  putIn();
  await act(settled);
});

const FREE: Position = [-45, -30];
const LINE: Position = [-25, 36.5];
const WALL: Position = [-25, 3];
const TIP: Position = [20, 30];
/** Not in the middle of what is drawn of it. */
const BEAM: Position = [34, -20];

test("constraints take corners, planes, axes, points and coordinate systems", async () => {
  for (const [tool, places, expected] of [
    ["coincident", [FREE, [10, 0]], ["coincident", "p4", "plate/l1 & plate/l2 & plate/top"]],
    ["coincident", [FREE, WALL], ["coincident", "p4", "wall/plane"]],
    ["coincident", [FREE, BEAM], ["coincident", "p4", "beam/axis"]],
    ["coincident", [FREE, [-10, -30]], ["coincident", "p4", "post/axis"]],
    ["coincident", [FREE, TIP], ["coincident", "p4", "tip/point"]],
    ["coincident", [FREE, [0, 30]], ["coincident", "p4", "frame/ucs"]],
    ["level", [FREE, TIP], ["horizontal", "p4", "tip/point"]],
    ["parallel", [LINE, BEAM], ["parallel", "l1", "beam/axis"]],
    ["perpendicular", [LINE, WALL], ["perpendicular", "l1", "wall/plane"]],
    ["tangent", [[35, -30], BEAM], ["tangent", "o1", "beam/axis"]],
    ["symmetric", [FREE, [-40, 35], BEAM], ["symmetric", "p4", "p1"]],
  ] satisfies [string, Position[], string[]][]) {
    await start(tool);
    for (const place of places) await click(place);
    expect([tool, said(), held()]).toEqual([tool, "", [expected]]);
    await user.keyboard("{Escape}");
    act(() => void undo());
    await act(settled);
  }
});

test("dimensions go to them, and those along x or y say their side", async () => {
  for (const [places, expected] of [
    [
      [FREE, WALL, [-35, -40]],
      { kind: "distance", items: ["p4", "wall/plane"], value: 20, side: "-x" },
    ],
    [
      [FREE, TIP, [-10, -45]],
      { kind: "horizontal", items: ["p4", "tip/point"], value: 65, side: "-x" },
    ],
    [
      [FREE, TIP, [-55, 0]],
      { kind: "vertical", items: ["p4", "tip/point"], value: 60, side: "-y" },
    ],
  ] satisfies [Position[], object][]) {
    await start("dimension");
    for (const place of places) await click(place);
    await user.keyboard("{Enter}");
    await act(settled);
    expect(sketchNow().dimensions).toMatchObject([expected]);
    act(() => void undo());
    await act(settled);
  }
});

test("what can't be used says why", async () => {
  for (const [tool, places, why] of [
    ["coincident", [[-45, 3]], /lies the same way as this sketch/],
    ["coincident", [[40, 28]], /leans, as seen from this sketch/],
    ["coincident", [[3, 30]], /only use the point in the middle of a coordinate system/],
    ["equal", [LINE, BEAM], /An axis goes on forever, so nothing can be as long/],
    ["equal", [LINE, WALL], /A plane goes on forever/],
    ["symmetric", [WALL], /only be the line to mirror across/],
    ["level", [WALL], /can turn that line/],
    ["parallel", [LINE, [-10, -30]], /only a point here/],
    ["symmetric", [FREE, [-40, 35], [-10, -30]], /only a point here/],
  ] satisfies [string, Position[], RegExp][]) {
    act(() => useWindow.setState({ notice: "" }));
    await start(tool);
    for (const place of places) await click(place);
    expect([tool, places, said()]).toEqual([tool, places, expect.stringMatching(why)]);
    await user.keyboard("{Escape}");
  }
  expect(sketchNow()).toEqual(mine);
});

test("a corner where only two faces meet says what to use instead", async () => {
  act(() => {
    const { solids } = useServer.getState();
    const [solid] = solids!.parts;
    const corners = solid!.corners.map((each) => ({ ...each, name: "plate/l1 & plate/bottom" }));
    useServer.setState({ solids: { ...solids!, parts: [{ ...solid!, corners, edges: [] }] } });
  });
  await start("level");
  await click(FREE);
  await click([10, 0]);
  expect(said()).toMatch(/Put a point of your own there with Point/);
});

test("one that is made later can't be used, and a hidden one isn't there", async () => {
  cleanup();
  vi.restoreAllMocks();
  await openInPage(mine);
  putIn([], steps);
  await start("coincident");
  await click(TIP);
  expect(said()).toMatch(/made after this sketch/);
  act(() => {
    useWindow.setState({ notice: "" });
    const key = `${currentDocument()!.id}/tip`;
    useHiding.setState({ eyes: new Map([[key, "hidden"]]) });
  });
  await click(TIP);
  expect(said()).toBe("");
});

test("the list has words for them", () => {
  expect(itemName(mine, "wall/plane", currentDocument())).toBe("plane Wall");
  expect(itemName(mine, "frame/ucs", currentDocument())).toBe("coordinate system Frame");
  expect(itemName(mine, "plate/l1 & plate/l2 & plate/top", currentDocument())).toBe(
    "corner of Plate",
  );
});
