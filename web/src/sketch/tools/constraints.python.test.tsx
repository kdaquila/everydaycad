import { act, cleanup, screen, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vite-plus/test";

import type { Sketch } from "@/format";
import { runCommand, commands } from "@/commands/commands";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { startRattle, stepRattle, useRattle } from "@/sketch/rattle";
import { useServer } from "@/server/store";
import { useSolving } from "@/sketch/solving";
import { useSketch } from "@/sketch/state";
import { canUndo, undo } from "@/state/file";
import { useWindow } from "@/state/window";

import { selectItems, useEditing } from "./editing/editing";
import { choose, click, openInPage, rightClick, sketchNow, user } from "./editing/mouseForTest";
import { line, sketchForTest } from "./editing/sketchForTest";

beforeAll(useEngine);
afterAll(stopEngine);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Two lines that aren't joined, a circle and an arc. */
const loose = sketchForTest(
  {
    p1: [-40, 5],
    p2: [-10, 8],
    p3: [10, 10],
    p4: [35, 25],
    p5: [-30, -25],
    p6: [25, -25],
  },
  [
    line("l1", "p1", "p2"),
    line("l2", "p3", "p4"),
    { id: "o1", kind: "circle", center: "p5", radius: 8 },
    { id: "o2", kind: "circle", center: "p6", radius: 12 },
  ],
);

const start = async (id: string) => {
  const command = commands.find((each) => each.id === id);
  if (!command) throw new Error(`There is no ${id}.`);
  act(() => runCommand(command));
  await act(settled);
};
const rules = () =>
  sketchNow().constraints.map(({ id, ...rule }) => {
    expect(id).toMatch(/^c\d+$/);
    return rule;
  });
const at = (id: string) => sketchNow().points.find((point) => point.id === id)!.at;
const far = (a: string, b: string) => Math.hypot(at(a)[0] - at(b)[0], at(a)[1] - at(b)[1]);
const message = () => useWindow.getState().notice;
const icons = () => within(screen.getByRole("group", { name: "Constraints" }));

test("Coincident is decided by what is clicked", async () => {
  await openInPage(loose);
  await start("coincident");
  await click([-10, 8]);
  await click([10, 10]);
  // Two ends become one point, and that takes no constraint.
  expect(rules()).toEqual([]);
  expect(sketchNow().points.map(({ id }) => id)).toEqual(["p1", "p2", "p4", "p5", "p6"]);
  expect(sketchNow().shapes[1]).toMatchObject({ start: "p2", end: "p4" });
  expect(message()).toBe("The two ends are one point now. Ctrl+Z brings back two.");
  undo();
  await act(settled);

  await click([-30, -17]); // the edges of both circles
  await click([25, -13]);
  expect(rules()).toEqual([{ kind: "coincident", items: ["p5", "p6"] }]);
  undo();
  await act(settled);

  await click([-30, -25]);
  await click([22.5, 17.5]); // the middle of l2
  expect(rules()).toEqual([{ kind: "midpoint", items: ["p5", "l2"] }]);
  undo();
  await act(settled);

  await click([-30, -25]);
  await click([0, 0]);
  expect(rules()).toEqual([{ kind: "coincident", items: ["p5", "origin"] }]);
  expect(useSketch.getState().tool).toBe("coincident");
});

test("each of the others can be added with the mouse, as one step to undo", async () => {
  await openInPage(loose);
  for (const [id, places, rule] of [
    ["level", [[-25, 6.5]], { kind: "horizontal", items: ["l1"] }],
    [
      "tangent",
      [
        [-30, -17],
        [-25, 6.5],
      ],
      { kind: "tangent", items: ["o1", "l1"] },
    ],
    [
      "equal",
      [
        [-25, 6.5],
        [16, 13.6],
      ],
      { kind: "equal", items: ["l1", "l2"] },
    ],
    [
      "parallel",
      [
        [-25, 6.5],
        [16, 13.6],
      ],
      { kind: "parallel", items: ["l1", "l2"] },
    ],
    [
      "perpendicular",
      [
        [-25, 6.5],
        [16, 13.6],
      ],
      { kind: "perpendicular", items: ["l1", "l2"] },
    ],
    [
      "symmetric",
      [
        [-30, -25],
        [25, -25],
        [16, 13.6],
      ],
      { kind: "symmetric", items: ["p5", "p6"], about: "l2" },
    ],
  ] as const) {
    await start(id);
    for (const [x, y] of places) await click([x, y]);
    expect(rules()).toEqual([rule]);
    undo();
    await act(settled);
    expect(sketchNow()).toEqual(loose);
    expect(canUndo()).toBe(false);
  }
});

test("Polygon makes a drawn shape regular", async () => {
  await openInPage(
    sketchForTest({ p1: [10, 10], p2: [40, 12], p3: [22, 35] }, [
      line("l1", "p1", "p2"),
      line("l2", "p3", "p2"),
      line("l3", "p3", "p1"),
    ]),
  );
  await start("regular");
  await click([25, 11]);
  expect(rules()).toEqual([{ kind: "polygon", items: ["l1", "l2", "l3"] }]);
  expect(far("p1", "p2")).toBeCloseTo(far("p2", "p3"), 4);
  expect(far("p1", "p2")).toBeCloseTo(far("p3", "p1"), 4);
});

test("what is selected is used right away", async () => {
  await openInPage(loose);
  // A box takes the ends of a line too.
  act(() => selectItems(["p1", "p2", "p3", "p4", "l1", "l2"]));
  await start("equal");
  expect(rules()).toEqual([{ kind: "equal", items: ["l1", "l2"] }]);
  expect(useSketch.getState().tool).toBeUndefined();
});

/** A line that is level and tied to the origin. */
const level: Sketch = {
  ...sketchForTest({ p1: [0, 0], p2: [30, 0], p3: [0, 20], p4: [30, 30] }, [
    line("l1", "p1", "p2"),
    line("l2", "p3", "p4"),
  ]),
  constraints: [
    { id: "c1", kind: "horizontal", items: ["l1"] },
    { id: "c2", kind: "vertical", items: ["l2"] },
  ],
  points: [
    { id: "p1", at: [0, 0] },
    { id: "p2", at: [30, 0] },
    { id: "p3", at: [40, 10] },
    { id: "p4", at: [40, 30] },
  ],
};

test("a clash names the others and changes nothing, and so does a repeat", async () => {
  await openInPage(level);
  act(() => selectItems(["l1", "l2"]));
  await start("parallel");
  expect(message()).toContain("That would clash with Horizontal and Vertical.");
  expect(useSolving.getState().holding.toSorted()).toEqual(["c1", "c2"]);
  await start("perpendicular");
  expect(message()).toContain("holds that already");
  expect(sketchNow()).toEqual(level);
  expect(canUndo()).toBe(false);
});

test("an icon can be clicked, selected and deleted, and everything stays in place", async () => {
  await openInPage(level);
  const icon = icons().getByRole("button", { name: "Vertical, line" });
  await user.click(icon);
  expect(useEditing.getState().selected).toEqual(["c2"]);
  await user.keyboard("{Delete}");
  expect(rules()).toEqual([{ kind: "horizontal", items: ["l1"] }]);
  expect(sketchNow().points).toEqual(level.points);
  expect(message()).toBe("Deleted the vertical constraint. Ctrl+Z brings it back.");
  undo();
  expect(sketchNow()).toEqual(level);

  await act(settled);
  const again = icons().getByRole("button", { name: "Vertical, line" });
  await user.pointer({ keys: "[MouseRight]", target: again });
  await choose(/^Delete/);
  expect(rules()).toHaveLength(1);
});

test("Esc takes back what was picked before it stops the tool", async () => {
  await openInPage(loose);
  await start("parallel");
  await click([-25, 6.5]);
  expect(useEditing.getState().selected).toEqual(["l1"]);
  await user.keyboard("{Escape}");
  expect(useEditing.getState().selected).toEqual([]);
  expect(useSketch.getState().tool).toBe("parallel");
  await user.keyboard("{Escape}");
  expect(useSketch.getState().tool).toBeUndefined();
});

test("says how much is loose, and Rattle shows it without saving anything", async () => {
  await openInPage(level);
  expect(screen.getByText("6 ways to move")).toBeDefined();
  expect(useSolving.getState().loose.has("l1")).toBe(true);

  await act(async () => {
    await startRattle();
    await settled();
  });
  expect(useRattle.getState().freedoms).toHaveLength(6);
  expect(screen.getByText("Way 1 of 6")).toBeDefined();
  await act(async () => {
    stepRattle(-1);
    await settled();
  });
  expect(screen.getByText("Way 6 of 6")).toBeDefined();
  expect(useRattle.getState().shown).toBeDefined();
  await user.keyboard("{Escape}");
  expect(useRattle.getState().shown).toBeUndefined();
  expect(sketchNow()).toEqual(level);
  expect(canUndo()).toBe(false);
  await rightClick([20, 0]);
});

const play = () =>
  act(async () => {
    await startRattle();
    await settled();
  });

test("Rattle moves the center of a half circle, and says what only looks loose", async () => {
  const ends = sketchForTest(
    { p1: [10, 0], p2: [-10, 0], p3: [0, 0] },
    [{ id: "a1", kind: "arc", center: "p3", start: "p1", end: "p2" }],
    {
      constraints: [
        { id: "c1", kind: "horizontal", items: ["origin", "p1"] },
        { id: "c2", kind: "horizontal", items: ["origin", "p2"] },
      ],
      dimensions: [
        { id: "d1", kind: "horizontal", items: ["origin", "p1"], value: 10 },
        { id: "d2", kind: "horizontal", items: ["origin", "p2"], value: 10 },
      ],
    },
  );
  await openInPage(ends);
  await play();
  expect(useRattle.getState().freedoms).toEqual([["p3", "a1"]]);
  expect(useRattle.getState().moves).toContain("a1");
  await user.keyboard("{Escape}");
  cleanup();

  const lever = sketchForTest(
    { p1: [10, 0], p2: [-10, 0], p3: [0, 0] },
    [line("l1", "p1", "p3"), line("l2", "p3", "p2")],
    {
      constraints: ends.constraints,
      dimensions: [
        ...ends.dimensions,
        { id: "d3", kind: "distance", items: ["l1"], value: 10 },
        { id: "d4", kind: "distance", items: ["l2"], value: 10 },
      ],
    },
  );
  await openInPage(lever);
  await play();
  expect(useRattle.getState().freedoms).toBeUndefined();
  expect(useWindow.getState().notice).toMatch(/^Nothing can really move/);
});

test("the origin wins over a line that runs across it", async () => {
  await openInPage(
    sketchForTest({ p1: [-30, 0], p2: [10, 0], p3: [-20, 25] }, [line("l1", "p1", "p2")]),
  );
  await start("coincident");
  await click([-20, 25]);
  await click([0, 0]);
  expect(rules()).toEqual([{ kind: "coincident", items: ["p3", "origin"] }]);
});

test("what a constraint clashed with goes dark with the next thing you do", async () => {
  await openInPage(
    sketchForTest(
      { p1: [-30, 0], p2: [10, 0], p3: [20, 5], p4: [20, 25] },
      [line("l1", "p1", "p2"), line("l2", "p3", "p4")],
      {
        constraints: [
          { id: "c1", kind: "horizontal", items: ["l1"] },
          { id: "c2", kind: "vertical", items: ["l2"] },
        ],
      },
    ),
  );
  await start("parallel");
  await click([-10, 0]);
  await click([20, 15]);
  expect(useSolving.getState().holding.toSorted()).toEqual(["c1", "c2"]);
  await user.keyboard("{Escape}");
  expect(useSolving.getState().holding).toEqual([]);
});

test("one that can't be is refused without ids that nobody has seen", async () => {
  await openInPage(loose);
  await start("coincident");
  await click([-40, 5]);
  await click([-10, 8]);
  expect(rules()).toEqual([]);
  expect(message()).toBe(
    "These are the two ends of one line, so they can't be one point. Nothing was changed.",
  );
});

test("a constraint isn't added when ids changed while it was tried", async () => {
  await openInPage(loose);
  await start("equal");
  const { askSketch } = useServer.getState();
  const spy: typeof askSketch = async (...args) => {
    const reply = await askSketch(...args);
    if (args[0] === "look") useServer.setState({ newIds: [] });
    return reply;
  };
  useServer.setState({ askSketch: spy });
  await click([-25, 6.5]);
  await click([22.5, 17.5]);
  expect(rules()).toEqual([]);
  expect(message()).toBe("The sketch was changed meanwhile. Try that again.");
  useServer.setState({ askSketch });
});
