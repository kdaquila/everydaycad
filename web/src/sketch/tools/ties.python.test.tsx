import { act, cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";

import { commands, runCommand } from "@/commands/commands";
import type { Position, Sketch } from "@/format";
import { useServer } from "@/server/store";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { pickRuleAgain } from "@/sketch/pickRule";
import { useSketch } from "@/sketch/state";
import { itemName } from "@/sketch/rules";
import { holdsOthers, isShown } from "@/sketch/shown";
import { currentDocument, undo } from "@/state/file";
import { useWindow } from "@/state/window";

import { click, openInPage, sketchNow, user } from "./editing/mouseForTest";
import { line, sketchForTest } from "./editing/sketchForTest";

/* Tying the open sketch to the points and lines of another one, with the mouse. */

beforeAll(useEngine);
afterAll(stopEngine);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const mine = sketchForTest(
  { p1: [-40, 25], p2: [-10, 32], p3: [30, -30], p4: [-45, -30] },
  [line("l1", "p1", "p2"), { id: "o1", kind: "circle", center: "p3", radius: 5 }],
  { id: "mine", name: "Mine" },
);
/** A circle, a level line for construction, a curve and an arc. */
const other = sketchForTest(
  {
    p1: [10, 10],
    p2: [-40, -10],
    p3: [-20, -10],
    p4: [-40, 5],
    p5: [-20, 5],
    p6: [40, 25],
    p7: [48, 25],
    p8: [40, 33],
  },
  [
    { id: "o1", kind: "circle", center: "p1", radius: 8 },
    { ...line("l1", "p2", "p3"), construction: true },
    {
      id: "b1",
      kind: "curve",
      start: "p4",
      end: "p5",
      start_handle: [5, 6],
      end_handle: [-5, 6],
    },
    { id: "a1", kind: "arc", center: "p6", start: "p7", end: "p8" },
  ],
  { id: "other", name: "Other" },
);

/** Puts the other sketch in the file, before the open one or after it. */
function putIn(others: Sketch[], isBefore = true) {
  act(() => {
    const { file } = useServer.getState();
    const [document] = file!.documents;
    const steps = isBefore ? [...others, ...document!.steps] : [...document!.steps, ...others];
    useServer.setState({ file: { ...file!, documents: [{ ...document!, steps }] } });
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
  putIn([other]);
  await act(settled);
});

const ROUND: Position = [18, 10];
const LEVEL: Position = [-25, -10];
const CURVE: Position = [-30, 9.5];

test("every constraint and dimension takes what it can from another sketch", async () => {
  for (const [tool, places, expected] of [
    ["tangent", [[-25, 28.5], ROUND], ["tangent", "l1", "other/o1"]],
    ["equal", [[35, -30], ROUND], ["equal", "o1", "other/o1"]],
    ["parallel", [[-25, 28.5], LEVEL], ["parallel", "l1", "other/l1"]],
    ["perpendicular", [[-25, 28.5], LEVEL], ["perpendicular", "l1", "other/l1"]],
    [
      "coincident",
      [
        [-45, -30],
        [10, 10],
      ],
      ["coincident", "p4", "other/p1"],
    ],
    ["coincident", [[-45, -30], LEVEL], ["coincident", "p4", "other/l1"]],
    [
      "coincident",
      [
        [-45, -30],
        [-30, -10],
      ],
      ["midpoint", "p4", "other/l1"],
    ],
    [
      "level",
      [
        [-45, -30],
        [10, 10],
      ],
      ["horizontal", "p4", "other/p1"],
    ],
  ] satisfies [string, Position[], string[]][]) {
    await start(tool);
    for (const place of places) await click(place);
    expect([tool, said(), held()]).toEqual([tool, "", [expected]]);
    await user.keyboard("{Escape}");
    act(() => void undo());
    await act(settled);
    expect(held()).toEqual([]);
  }
  await start("dimension");
  for (const place of [[-45, -30], LEVEL, [-52, -20]] satisfies Position[]) await click(place);
  await user.keyboard("{Enter}");
  await act(settled);
  expect(sketchNow().dimensions).toMatchObject([
    { kind: "distance", items: ["p4", "other/l1"], value: 20 },
  ]);
});

test("the lines of the open sketch win over those in the same place", async () => {
  putIn([{ ...mine, id: "same", name: "Same" }]);
  await start("coincident");
  await click([-45, -30]);
  await click([-40, 25]);
  expect(held()).toEqual([["coincident", "p4", "p1"]]);
});

test("what can't be used says why", async () => {
  await start("tangent");
  await click(CURVE);
  expect(said()).toMatch(/can only be projected/);
  await start("level");
  await click(LEVEL);
  expect(said()).toMatch(/can turn that line/);
  await start("project");
  await click([10, 10]);
  expect(said()).toMatch(/Use Coincident for a point/);
  expect(sketchNow()).toEqual(mine);
});

test("a later sketch can't be used, and that is said", async () => {
  cleanup();
  vi.restoreAllMocks();
  await openInPage(mine);
  putIn([other], false);
  for (const [tool, place] of [
    ["tangent", ROUND],
    ["dimension", LEVEL],
    ["project", CURVE],
  ] satisfies [string, Position][]) {
    act(() => useWindow.setState({ notice: "" }));
    await start(tool);
    await click(place);
    expect([tool, said()]).toEqual([tool, expect.stringMatching(/made after this sketch/)]);
  }
  expect(currentDocument()!.steps[0]).toEqual(mine);
});

test("shapes of every kind are projected", async () => {
  await start("project");
  for (const place of [ROUND, LEVEL, CURVE, [45.66, 30.66]] satisfies Position[]) {
    await click(place);
    expect(said()).toBe("");
  }
  const { shapes, constraints } = sketchNow();
  const added = shapes.slice(mine.shapes.length);
  expect(added.map(({ kind }) => kind)).toEqual(["circle", "line", "curve", "arc"]);
  expect(constraints.map(({ items }) => items[1])).toEqual([
    "other/o1",
    "other/l1",
    "other/b1",
    "other/a1",
  ]);
  await click(ROUND);
  expect(said()).toBe("That is in the sketch already.");
});

test("a constraint that lost its line is tied to another one", async () => {
  cleanup();
  vi.restoreAllMocks();
  await openInPage({
    ...mine,
    constraints: [{ id: "c1", kind: "parallel", items: ["l1", "other/l9"] }],
  });
  putIn([other]);
  await act(settled);
  act(() => pickRuleAgain("c1"));
  await click(LEVEL);
  expect(held()).toEqual([["parallel", "l1", "other/l1"]]);
  expect(useSketch.getState().tool).toBeUndefined();
  expect(itemName(sketchNow(), "other/l1", currentDocument())).toBe("line of Other");
});

test("a sketch that this one is tied to is needed, and stays in the view once it is used", async () => {
  const tied: Sketch = {
    ...mine,
    constraints: [{ id: "c1", kind: "parallel", items: ["l1", "other/l1"] }],
  };
  const push = {
    id: "push",
    name: "Push",
    kind: "extrude",
    part: "plate",
    sketch: "other",
    operation: "add",
    extent: { kind: "distance", distance: 10 },
  } as const;
  const document = { ...currentDocument()!, steps: [other, tied, push] };
  expect(holdsOthers("other", document)).toBe(true);
  expect(holdsOthers("mine", document)).toBe(false);
  const none = {
    hidden: new Set<string>(),
    eyes: new Map(),
    switched: new Set<string>(),
    belonging: new Map(),
  };
  expect(isShown(other, document, [], undefined, none)).toBe(false);
  expect(isShown(other, document, [], undefined, none, "mine")).toBe(true);
  // One that was made into a part before gives edges of that.
  const before = { ...document, steps: [other, push, tied] };
  expect(isShown(other, before, [], undefined, none, "mine")).toBe(false);
});
