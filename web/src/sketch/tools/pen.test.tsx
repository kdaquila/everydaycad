import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { EcadDocument, Position, Sketch } from "@/format";
import { useServer } from "@/server/store";
import { linesOf } from "@/sketch/lines";
import { useSketch } from "@/sketch/state";
import { changeIds } from "@/state/edits";
import { canUndo, changeSketch, currentDocument } from "@/state/file";

type Step = EcadDocument["steps"][number];

import {
  choose,
  click,
  doubleClick,
  drag,
  hold,
  move,
  openInPage,
  rightClick,
  sketchNow,
  user,
} from "./editing/mouseForTest";
import { line, sketchForTest } from "./editing/sketchForTest";

beforeEach(async () => {
  await openInPage(sketchForTest({}, []));
  await user.keyboard("p");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const places = () => sketchNow().points.map(({ at }) => at);
const shapes = () => sketchNow().shapes;
const rounded = ([x, y]: Position) => [x.toFixed(3), y.toFixed(3)];
/** How the first two lines look. */
const drawn = () =>
  linesOf(sketchNow())
    .slice(0, 2)
    .map(({ points }) => points.map(rounded));
const undoOnce = () => user.keyboard("{Control>}z{/Control}");
const redoOnce = () => user.keyboard("{Control>}y{/Control}");

test("clicking makes corners, and dragging makes curves", async () => {
  await click([10, 10]);
  expect(places()).toEqual([[10, 10]]);
  await click([40, 10]);
  await drag([40, 30], [40, 40]);
  await click([10, 30]);

  expect(sketchNow().points).toEqual([
    { id: "p1", at: [10, 10] },
    { id: "p2", at: [40, 10] },
    { id: "p3", at: [40, 30], type: "symmetric" },
    { id: "p4", at: [10, 30] },
  ]);
  expect(shapes()).toEqual([
    line("l1", "p1", "p2"),
    { id: "s1", kind: "curve", start: "p2", end: "p3", end_handle: [0, -10] },
    { id: "s2", kind: "curve", start: "p3", end: "p4", start_handle: [0, 10] },
  ]);
});

test("Ctrl+Z takes back one point at a time while drawing, and drawing goes on from there", async () => {
  await click([10, 10]);
  await click([40, 10]);
  await click([40, 30]);
  await undoOnce();
  expect(places()).toHaveLength(2);
  expect(shapes()).toHaveLength(1);
  await undoOnce();
  expect(places()).toEqual([[10, 10]]);
  await redoOnce();

  await click([20, 40]);
  expect(shapes()).toHaveLength(2);
  expect(shapes()[1]).toMatchObject({ start: "p2" });
  for (let left = 0; left < 3; left++) await undoOnce();
  expect(places()).toEqual([]);
  expect(canUndo()).toBe(false);
});

/** An agent's save comes in while the pen is in use. Yours get these new ids first. */
function agentDraws(theirs: Partial<Sketch>, ids: Record<string, string> = {}) {
  const { file } = useServer.getState();
  const { id: document } = currentDocument()!;
  const newIds = Object.entries(ids).map(([old, id]) => ({
    where: [
      "documents",
      document,
      "steps",
      sketchNow().id,
      old.startsWith("p") ? "points" : "shapes",
      old,
    ],
    id,
  }));
  act(() => {
    if (newIds.length) useServer.setState({ file: changeIds(file!, newIds), newIds });
    const mine = sketchNow();
    const both = {
      ...mine,
      points: [...mine.points, ...(theirs.points ?? [])],
      shapes: [...mine.shapes, ...(theirs.shapes ?? [])],
    };
    const now = useServer.getState().file!;
    const change = (step: Step) => (step.id === both.id ? both : step);
    const documents = now.documents.map((each) => ({ ...each, steps: each.steps.map(change) }));
    useServer.setState({ file: { ...now, documents } });
  });
}

test("drawing goes on from your own point when an agent draws in between", async () => {
  await click([10, 10]);
  await click([40, 10]);
  agentDraws({ points: [{ id: "p7", at: [80, 80] }] });
  await click([40, 30]);
  expect(shapes().at(-1)).toMatchObject({ start: "p2" });

  // Now the agent's point has the id that yours had.
  const mine = sketchNow().points.at(-1)!.id;
  agentDraws({ points: [{ id: mine, at: [90, 90] }] }, { [mine]: "p20" });
  await click([10, 40]);
  expect(shapes().at(-1)).toMatchObject({ start: "p20" });

  // One click at a time, and what the agent drew only goes in a step of its own.
  await undoOnce();
  expect(places()).toContainEqual([90, 90]);
  expect(places()).toContainEqual([40, 30]);
  expect(places()).not.toContainEqual([10, 40]);
});

test("an agent's save while the button is down doesn't stop the click", async () => {
  await click([10, 10]);
  await hold([40, 10], [40, 20], () =>
    agentDraws({ points: [{ id: "p1", at: [90, 90] }] }, { p1: "p5" }),
  );
  expect(shapes()).toHaveLength(1);
  expect(shapes()[0]).toMatchObject({ kind: "curve", start: "p5" });
  expect(places()).toContainEqual([90, 90]);
});

test("a handle that waits for its curve follows its point's new id", async () => {
  await drag([10, 10], [10, 20]);
  agentDraws({ points: [{ id: "p1", at: [90, 90] }] }, { p1: "p5" });
  await click([40, 10]);
  expect(shapes()[0]).toMatchObject({ kind: "curve", start: "p5", start_handle: [0, 10] });
});

test("a curve goes on from where undo and redo left it", async () => {
  await click([10, 10]);
  await drag([40, 10], [40, 20]);
  await click([10, 40]);
  await undoOnce();
  await click([20, 40]);
  expect(shapes()[1]).toMatchObject({ start: "p2", start_handle: [0, 10] });
});

test("clicking the first point closes the shape and stops", async () => {
  await click([10, 10]);
  await click([40, 10]);
  await click([40, 40]);
  await move([10, 10]);
  expect(screen.getByText("Click to close the shape")).toBeDefined();
  await click([10, 10]);

  expect(places()).toHaveLength(3);
  expect(shapes().at(-1)).toEqual(line("l3", "p3", "p1"));
  await move([20, 30]);
  expect(screen.queryByText(/to stop$/)).toBeNull();
  await click([0, 40]);
  expect(shapes()).toHaveLength(3);
});

test("the grid spot under a point counts as that point", async () => {
  await click([10, 10]);
  await click([40, 10]);
  await click([40, 40]);
  // Too far away to snap to the point, but this is where the grid leads.
  await click([12.4, 12.4]);
  expect(places()).toHaveLength(3);
  expect(shapes().at(-1)).toEqual(line("l3", "p3", "p1"));
});

test.each(["{Enter}", "{Escape}"])("%s stops drawing and keeps everything", async (key) => {
  await click([10, 10]);
  await click([40, 10]);
  await move([40, 30]);
  expect(screen.getByText("Enter, Esc or double-click to stop")).toBeDefined();
  await user.keyboard(key);

  expect(shapes()).toHaveLength(1);
  expect(useSketch.getState()).toMatchObject({ tool: "pen" });
  await click([40, 40]);
  expect(shapes()).toHaveLength(1);
  expect(places()).toHaveLength(3);
});

test("a double click adds its point once, and stops", async () => {
  await click([10, 10]);
  await doubleClick([40, 10]);
  expect(places()).toEqual([
    [10, 10],
    [40, 10],
  ]);
  await click([40, 40]);
  expect(shapes()).toHaveLength(1);
});

test("clicking the last point again ends the curve there in a corner", async () => {
  await click([10, 10]);
  await drag([40, 10], [40, 20]);
  await click([40, 10]);
  await click([10, 40]);
  expect(shapes()).toEqual([
    { id: "s1", kind: "curve", start: "p1", end: "p2", end_handle: [0, -10] },
    line("l1", "p2", "p3"),
  ]);
});

test("undoing while the button is down never leaves a line without its point", async () => {
  await click([10, 10]);
  await click([40, 10]);
  await click([40, 40]);
  await hold([40, 40], [40, 40], undoOnce);
  const there = new Set(sketchNow().points.map(({ id }) => id));
  const ends = shapes().flatMap((shape) =>
    shape.kind === "circle" ? [] : [shape.start, shape.end],
  );
  expect(ends.filter((id) => !there.has(id))).toEqual([]);
});

test("Delete leaves what was there before the pen", async () => {
  await click([10, 10]);
  await click([40, 10]);
  await click([40, 40]);
  await click([10, 10]);
  await click([70, 40]);
  await click([40, 40]);
  expect(shapes()).toHaveLength(4);
  await user.keyboard("{Delete}");
  expect(shapes().map(({ id }) => id)).toEqual(["l1", "l2", "l3"]);
  await user.keyboard("{Delete}");
  expect(places()).toHaveLength(3);
});

test("joining an automatic point leaves its curves as they are", async () => {
  await click([10, 10]);
  await click([40, 40]);
  await click([70, 10]);
  await user.keyboard("{Escape}");
  await rightClick([40, 40]);
  expect(useSketch.getState().tool).toBeUndefined();
  await choose(/^Automatic/);
  await user.keyboard("p");
  const before = drawn();
  await click([40, 80]);
  await doubleClick([40, 40]);
  expect(drawn()).toEqual(before);
  expect(shapes()).toHaveLength(3);
});

test("a handle from an earlier line doesn't come back", async () => {
  await click([10, 10]);
  await click([40, 10]);
  // A second drag on the last point starts a new curve there.
  await drag([40, 10], [40, 20]);
  await click([70, 10]);
  await user.keyboard("{Escape}");
  expect(shapes()[1]).toMatchObject({ kind: "curve", start_handle: [0, 10] });

  await rightClick([40, 10]);
  await choose(/^Draw from here/);
  await click([40, 40]);
  expect(shapes()[2]?.kind).toBe("line");
});

test("Delete takes out the last point", async () => {
  await click([10, 10]);
  await click([40, 10]);
  await user.keyboard("{Delete}");
  expect(places()).toEqual([[10, 10]]);
  await click([10, 40]);
  expect(shapes()).toHaveLength(1);
});

test("drawing goes on from a point that is there already", async () => {
  await click([10, 10]);
  await click([40, 10]);
  await user.keyboard("{Escape}{Escape}");
  expect(useSketch.getState().tool).toBeUndefined();

  await rightClick([40, 10]);
  await choose(/^Draw from here/);
  expect(useSketch.getState().tool).toBe("pen");
  await click([40, 40]);
  expect(shapes()).toEqual([line("l1", "p1", "p2"), line("l2", "p2", "p3")]);
});

/** A circle, a triangle that is a polygon around its center, and a point by itself. */
const drawnBefore = () =>
  sketchForTest(
    { c: [-30, 0], a: [10, 10], b: [50, 10], t: [30, 44.64], m: [30, 21.55], q: [0, 50] },
    [
      { id: "round", kind: "circle", center: "c", radius: 5 },
      line("ab", "a", "b"),
      line("bt", "b", "t"),
      line("ta", "t", "a"),
    ],
    {
      constraints: [{ id: "poly", kind: "polygon", items: ["ab", "bt", "ta"], center: "m" }],
    },
  );

async function openDrawn() {
  cleanup();
  vi.restoreAllMocks();
  await openInPage(drawnBefore());
  await user.keyboard("p");
}

/** The corners and centers are all kept by one rule, so one of them is awake. */
const staysAfterDelete = async (_: string, at: Position) => {
  await openDrawn();
  const before = sketchNow();
  await click(at);
  await user.keyboard("{Delete}");
  expect(sketchNow()).toEqual(before);
  expect(screen.getByText(/^Went back one point/)).toBeDefined();

  await click([80, 60]);
  await click(at);
  expect(shapes()).toHaveLength(5);
  await user.keyboard("{Delete}");
  expect(shapes()).toEqual(before.shapes);
  expect(places()).toHaveLength(7);
  await user.keyboard("{Delete}");
  expect(sketchNow()).toEqual(before);
};
const polygonCenter: [string, Position] = ["the center of a polygon", [30, 21.55]];
test.each([polygonCenter])("Delete keeps %s, also when the pen went there", staysAfterDelete);
test.each<[string, Position]>([
  ["the center of a circle", [-30, 0]],
  ["the corner of a polygon", [50, 10]],
  ["a point by itself", [0, 50]],
])("Delete keeps %s, also when the pen went there", { tags: "dormant" }, staysAfterDelete);

test("Delete keeps a side that the pen only went along", async () => {
  await openDrawn();
  const before = sketchNow();
  await click([10, 10]);
  await click([50, 10]);
  expect(sketchNow()).toEqual(before);
  await user.keyboard("{Delete}");
  expect(sketchNow()).toEqual(before);
  // It goes on from the point before.
  await click([10, -20]);
  expect(shapes().at(-1)).toMatchObject({ start: "a" });
});

test("Delete takes back one click, also when the pen went back over its own line", async () => {
  await click([10, 10]);
  await click([40, 10]);
  await click([10, 10]);
  await user.keyboard("{Delete}");
  expect(shapes()).toHaveLength(1);
  await user.keyboard("{Delete}");
  expect(shapes()).toEqual([]);
  expect(places()).toEqual([[10, 10]]);
});

test("Delete takes back the pen's own line after it got a new id", async () => {
  await click([10, 10]);
  await click([40, 10]);
  agentDraws(
    { points: [{ id: "p2", at: [90, 90] }], shapes: [line("l1", "p1", "p2")] },
    { p2: "p5", l1: "l5" },
  );
  await user.keyboard("{Delete}");
  expect(shapes()).toEqual([line("l1", "p1", "p2")]);
  expect(places()).toEqual([
    [10, 10],
    [90, 90],
  ]);
});

/** A curve to a point in the middle, and with `isJoined` another one on from there. */
const curvesAt = (type: "automatic" | "symmetric" | "smooth", isJoined: boolean) => {
  const drawing = sketchForTest({ a: [-40, 0], m: [0, 0], b: [0, 40] }, [
    { id: "x", kind: "curve", start: "a", end: "m", end_handle: [-10, 0] },
    ...(isJoined ? [{ id: "y", kind: "curve", start: "m", end: "b" } as const] : []),
  ]);
  const points = drawing.points.map((point) => (point.id === "m" ? { ...point, type } : point));
  return { ...drawing, points };
};

const putsBack = async (
  type: "automatic" | "symmetric" | "smooth",
  isJoined: boolean,
  isPulled: boolean,
) => {
  cleanup();
  await openInPage(curvesAt(type, isJoined));
  const before = sketchNow();
  await user.keyboard("p");
  await click([60, -30]);
  const between = sketchNow();
  if (isPulled) await drag([0, 0], [0, 20], [0, 25]);
  else await click([0, 0]);
  // It did reshape something, or this would test nothing.
  expect([
    sketchNow().points.slice(0, 3),
    sketchNow().shapes.slice(0, before.shapes.length),
  ]).not.toEqual([before.points, before.shapes]);

  await user.keyboard("{Delete}");
  expect(sketchNow()).toEqual(between);
  await user.keyboard("{Delete}");
  expect(sketchNow()).toEqual(before);
};
test.each([
  ["automatic", true, false],
  ["symmetric", false, true],
] as const)("Delete puts back what the pen reshaped at a point that was %s", putsBack);
test.each([
  ["automatic", false, true],
  ["smooth", false, true],
] as const)(
  "Delete puts back what the pen pulled at a point that was %s",
  { tags: "dormant" },
  putsBack,
);

test("Delete also puts back a point that the pen started from and dragged", async () => {
  cleanup();
  await openInPage(curvesAt("automatic", true));
  const before = sketchNow();
  await user.keyboard("p");
  await click([0, 0]);
  await drag([0, 0], [0, 20], [0, 25]);
  expect(sketchNow()).not.toEqual(before);
  await user.keyboard("{Delete}");
  expect(sketchNow()).toEqual(before);
});

test("what Delete puts back can be undone in one step", async () => {
  cleanup();
  await openInPage(curvesAt("symmetric", false));
  await user.keyboard("p");
  await click([60, -30]);
  await drag([0, 0], [0, 20], [0, 25]);
  const drawnTo = sketchNow();
  await user.keyboard("{Delete}");
  await undoOnce();
  expect(sketchNow()).toEqual(drawnTo);
});

test("Delete leaves a curve that was changed again after the pen", async () => {
  cleanup();
  await openInPage(curvesAt("symmetric", false));
  await user.keyboard("p");
  await click([60, -30]);
  await drag([0, 0], [0, 20], [0, 25]);
  const theirs = {
    id: "x",
    kind: "curve",
    start: "a",
    end: "m",
    end_handle: [-3, -4] satisfies Position,
  } as const;
  act(() =>
    changeSketch(sketchNow().id, (now) => ({
      ...now,
      shapes: now.shapes.map((each) => (each.id === "x" ? theirs : each)),
    })),
  );
  await user.keyboard("{Delete}");
  expect(shapes()).toEqual([theirs]);
});
