import { act, cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";

import { commands, runCommand } from "@/commands/commands";
import type { Position, Sketch } from "@/format";
import type { SketchPlane } from "@/server/messages";
import { useServer } from "@/server/store";
import { tryRules } from "@/sketch/adding";
import { useBuilt } from "@/sketch/built";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { pickRuleAgain } from "@/sketch/pickRule";
import { useSketch } from "@/sketch/state";
import { itemName } from "@/sketch/rules";
import { holdsOthers, isShown } from "@/sketch/shown";
import { sidesIn, withOldSides, withSides } from "@/sketch/whichSide";
import { currentDocument, undo } from "@/state/file";
import { useWindow } from "@/state/window";

import { selectItems } from "./editing/editing";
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
    leftOut: new Set<string>(),
  };
  expect(isShown(other, document, [], undefined, none)).toBe(false);
  expect(isShown(other, document, [], undefined, none, "mine")).toBe(true);
  // One that was made into a part before gives edges of that.
  const before = { ...document, steps: [other, push, tied] };
  expect(isShown(other, before, [], undefined, none, "mine")).toBe(false);
});

/** Gives the other sketch another place for some of its points. */
function moveOther(places: Record<string, Position>) {
  act(() => {
    const { file } = useServer.getState();
    const [document] = file!.documents;
    const steps = document!.steps.map((step) =>
      step.id === "other" && step.kind === "sketch"
        ? {
            ...step,
            points: step.points.map((point) => ({ ...point, at: places[point.id] ?? point.at })),
          }
        : step,
    );
    useServer.setState({ file: { ...file!, documents: [{ ...document!, steps }] } });
  });
}
const pointAt = (id: string) => sketchNow().points.find((point) => point.id === id)!.at;

/** Measures from the loose point to the line, and changes that to 5. */
async function measure() {
  await start("dimension");
  for (const place of [[-45, -30], LEVEL, [-52, -20]] satisfies Position[]) await click(place);
  await user.keyboard("{Enter}");
  await act(settled);
  await changeValue(5);
}
async function changeValue(value: number) {
  await act(async () => {
    await tryRules((sketch) => withValue(sketch, value));
  });
}
const withValue = (sketch: Sketch, value: number): Sketch => ({
  ...sketch,
  dimensions: sketch.dimensions.map((each) => ({ ...each, value })),
});

test("a distance to a line outside says its side, and stays there", async () => {
  await measure();
  expect(sketchNow().dimensions[0]).toMatchObject({ value: 5, side: "-y" });
  expect(pointAt("p4")[1]).toBeCloseTo(-15, 4);
  // The line goes past it.
  moveOther({ p2: [-40, -22], p3: [-20, -22] });
  await changeValue(6);
  expect(sketchNow().dimensions[0]).toMatchObject({ value: 6, side: "-y" });
  expect(pointAt("p4")[1]).toBeCloseTo(-28, 4);
});

/** Lets the page know where all of it is, as the engine says once the file is built. */
function asBuilt(sketch: Sketch) {
  const points = Object.fromEntries(sketch.points.map(({ id, at }) => [id, at]));
  const plane = { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] } satisfies SketchPlane;
  const shape = { id: sketch.id, plane, outline: [], points, radii: {}, outside: {} };
  act(() => useBuilt.setState({ sketches: new Map([[sketch.id, shape]]) }));
}

const rename = (now: Sketch) => ({ ...now, description: "Changed" });

test("an older file gets the sides once its sketch is changed", async () => {
  await measure();
  const bare = { ...sketchNow() };
  bare.dimensions = bare.dimensions.map((each) => ({ ...each, side: undefined }));
  // It isn't known where things are before it is built, so nothing is guessed.
  expect(withOldSides(bare, rename(bare)).dimensions).toEqual(bare.dimensions);
  asBuilt(bare);
  expect(withOldSides(bare, rename(bare)).dimensions[0]).toMatchObject({ side: "-y" });
  // What it is tied to by then is another thing.
  const retied: Sketch = {
    ...bare,
    dimensions: bare.dimensions.map((each) => ({ ...each, items: ["p4", "other/p1"] })),
  };
  expect(withOldSides(bare, retied)).toBe(retied);
});

test("an old distance says its side before its point becomes another one", async () => {
  const old: Sketch = {
    ...sketchForTest(
      { p1: [-40, 25], p2: [-10, 32], p3: [-40, -15], p4: [-60, -30] },
      [line("l1", "p1", "p2"), line("l2", "p3", "p4")],
      { id: "mine", name: "Mine" },
    ),
    dimensions: [{ id: "d1", kind: "distance", items: ["p3", "other/l1"], value: 5 }],
  };
  cleanup();
  await openInPage(old);
  putIn([other]);
  await act(settled);
  asBuilt(old);
  act(() => selectItems(["p1", "p3"]));
  await start("coincident");
  expect(sketchNow().dimensions).toMatchObject([{ items: ["p1", "other/l1"], side: "-y" }]);
});

type Dimension = Sketch["dimensions"][number];

const sized = (items: Dimension["items"], kind: Dimension["kind"] = "distance"): Dimension => ({
  id: `d${items.join()}${kind}`,
  kind,
  items,
  value: 1,
});

test("sides go by the axes of the document", async () => {
  const dimensions = [
    sized(["p4", "other/l1"]),
    sized(["other/p1", "p1"], "horizontal"),
    sized(["other/p1", "p1"], "vertical"),
    sized(["other/p1", "p1"]),
    sized(["l1", "other/p1"]),
    sized(["p4", "origin"]),
    sized(["p4", "p1"]),
  ];
  // Not a plain one to a point, as that can go anywhere around it.
  const none = Array.from({ length: 4 }, () => undefined);
  const sidesOn = (on: string) => {
    const sketch: Sketch = { ...mine, on, dimensions };
    const places = new Map(sketch.points.map(({ id, at }) => [id, at]));
    const sides = sidesIn(sketch, { points: places, radii: new Map() });
    return dimensions.map(({ id }) => sides.get(id)?.side);
  };
  expect(sidesOn("XY")).toEqual(["-y", "-x", "y", ...none]);
  expect(sidesOn("XZ")).toEqual(["-z", "-x", "z", ...none]);
});

/** A ball of 8 mm, which sits against the level line, or against the circle. */
const ballAt = (at: Position): Sketch => ({
  ...sketchForTest({ p1: at }, [{ id: "o1", kind: "circle", center: "p1", radius: 4 }], {
    id: "mine",
    name: "Mine",
  }),
  dimensions: [{ id: "d1", kind: "diameter", items: ["o1"], value: 8 }],
});

test("a tangent to a line outside stays on its side of that", async () => {
  cleanup();
  await openInPage(ballAt([-30, -15]));
  putIn([other]);
  await act(settled);
  await start("tangent");
  await click([-26, -15]);
  await click(LEVEL);
  expect(sketchNow().constraints).toMatchObject([
    { kind: "tangent", items: ["o1", "other/l1"], side: "-y" },
  ]);
  expect(pointAt("p1")[1]).toBeCloseTo(-14, 4);
  // The line goes past it.
  moveOther({ p2: [-40, -22], p3: [-20, -22] });
  await changeValue(6);
  expect(pointAt("p1")[1]).toBeCloseTo(-25, 4);
  expect(sketchNow().constraints[0]).toMatchObject({ side: "-y" });
});

test("a tangent to a circle outside stays on its side of that, and outside or inside", async () => {
  cleanup();
  await openInPage(ballAt([23, 10]));
  putIn([other]);
  await act(settled);
  await start("tangent");
  await click([27, 10]);
  await click([2, 10]);
  const beside = { items: ["o1", "other/o1"], side: "x", touches: "outside" };
  expect(sketchNow().constraints).toMatchObject([beside]);
  moveOther({ p1: [30, 10] });
  await changeValue(6);
  expect(pointAt("p1")[0]).toBeCloseTo(41, 4);
  expect(sketchNow().constraints).toMatchObject([beside]);
});

test("an older tangent gets its side once the sketch is changed", () => {
  const old: Sketch = {
    ...ballAt([22, 10]),
    constraints: [{ id: "c1", kind: "tangent", items: ["o1", "other/o1"] }],
  };
  asBuilt(old);
  expect(withOldSides(old, rename(old)).constraints).toEqual([
    { id: "c1", kind: "tangent", items: ["o1", "other/o1"], side: "x", touches: "outside" },
  ]);
});

/** The ball against the circle, this far around it. */
const ballAround = (angle: number): Sketch => ({
  ...ballAt([10 + 12 * Math.cos(angle), 10 + 12 * Math.sin(angle)]),
  constraints: [{ id: "c1", kind: "tangent", items: ["o1", "other/o1"] }],
});

const placesOf = (sketch: Sketch) => ({
  points: new Map(sketch.points.map(({ id, at }) => [id, at])),
  radii: new Map([["o1", 4]]),
});

test("around a circle, the exact way is there too, unless the words are that", () => {
  const tilted = ballAround(0.2);
  // `test_tangent_sides.py` has the same numbers.
  const written = withSides(tilted, placesOf(tilted));
  const exact = { side: "x", toward: [0.9801, 0.1987, 0], touches: "outside" };
  expect(written.constraints).toMatchObject([exact]);
  // An old one doesn't stay behind.
  const level = ballAround(0);
  const moved = withSides({ ...level, constraints: written.constraints }, placesOf(level));
  expect(moved.constraints).toEqual([
    { id: "c1", kind: "tangent", items: ["o1", "other/o1"], side: "x", touches: "outside" },
  ]);
});

test("the page says the side of whatever touches something outside", () => {
  const shapes: Sketch["shapes"] = [
    { id: "o1", kind: "circle", center: "p1", radius: 2 },
    { id: "o2", kind: "circle", center: "p2", radius: 20 },
    line("l1", "p3", "p4"),
    line("l2", "p4", "p3"),
    { id: "k1", kind: "conic", start: "p5", end: "p6", corner: "p7", rho: 0.5 },
    {
      id: "b1",
      kind: "curve",
      start: "p8",
      end: "p9",
      start_handle: [10, 30],
      end_handle: [-10, -30],
    },
    { id: "a1", kind: "arc", center: "p2", start: "p10", end: "p11" },
  ];
  // The circle outside is at 10, 10 and has a radius of 8, and the line is at a height of -10.
  const places = {
    p1: [16, 10],
    p2: [-2, 10],
    p3: [18, -20],
    p4: [18, 40],
    p5: [38, -10],
    p6: [38, 30],
    p7: [-2, 10],
    p8: [-45, -18.66],
    p9: [-15, -18.66],
    p10: [18, 10],
    p11: [-2, 30],
  } satisfies Record<string, Position>;
  const ties: [string, string][] = [
    ["o1", "o1"],
    ["o2", "o1"],
    ["l1", "o1"],
    ["l2", "o1"],
    ["k1", "o1"],
    ["b1", "l1"],
    ["a1", "o1"],
    ["o1", "l1"],
    ["o1", "o2"],
  ];
  const sketch: Sketch = {
    ...sketchForTest(places, shapes, { id: "mine", name: "Mine" }),
    constraints: ties.map(([own, there], index) => ({
      id: `c${index}`,
      kind: "tangent",
      items: [own, `other/${there}`],
    })),
  };
  const points = new Map(sketch.points.map(({ id, at }) => [id, at]));
  const radii = new Map([
    ["o1", 2],
    ["o2", 20],
  ]);
  const sides = sidesIn(sketch, { points, radii });
  expect(ties.map((_, index) => sides.get(`c${index}`))).toEqual([
    { side: "x", touches: "inside" },
    { side: "-x", touches: "around" },
    { side: "x" },
    { side: "x" },
    { side: "x" },
    { side: "-y" },
    { side: "-x", touches: "around" },
    { side: "y" },
    undefined,
  ]);
});
