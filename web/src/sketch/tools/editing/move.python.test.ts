// @vitest-environment node

// Drags things in a sketch with the real engine, but without the page or a server.
import { afterAll, beforeAll, expect, test } from "vite-plus/test";

import type { Position, Sketch } from "@/format";
import { stopEngine, useEngine } from "@/sketch/engineForTest";
import { itemIds } from "@/state/edits";

import { Draft } from "../shapes/draft";
import { addPolygon, addSlot } from "../shapes/shapes";
import { type Hold, type Refusal, startDrag, withAllPlaces } from "./move";
import { fileWith, line, placesOf, sketchForTest } from "./sketchForTest";

beforeAll(useEngine);
afterAll(stopEngine);

/** Where a drag leaves the sketch, and why it wouldn't move, if so. */
async function pulled(sketch: Sketch, hold: Hold, from: Position, ...places: Position[]) {
  let now: Sketch | undefined;
  let refused: Refusal | undefined;
  const drag = startDrag(
    sketch,
    hold,
    from,
    (next, moves) => {
      now = withAllPlaces(next, moves);
    },
    (why) => {
      refused = why;
    },
  );
  for (const at of places) {
    drag.pull({ at, exact: at });
    await drag.finish();
  }
  return { now, refused };
}
const item = (id: string, ...others: string[]): Hold => ({ kind: "item", id, others });
const placesIn = (sketch: Sketch | undefined) => Object.fromEntries(placesOf(sketch!));
const near = ([x, y]: Position): unknown => [expect.closeTo(x, 3), expect.closeTo(y, 3)];

const box = sketchForTest({ p1: [0, 0], p2: [20, 0], p3: [20, 10], p4: [0, 10] }, [
  line("l1", "p1", "p2"),
  line("l2", "p2", "p3"),
  line("l3", "p3", "p4"),
  line("l4", "p4", "p1"),
]);
const level: Sketch = {
  ...box,
  constraints: [
    { id: "c1", kind: "horizontal", items: ["l1"] },
    { id: "c2", kind: "horizontal", items: ["l3"] },
    { id: "c3", kind: "vertical", items: ["l2"] },
    { id: "c4", kind: "vertical", items: ["l4"] },
  ],
};
const held: Sketch = {
  ...level,
  constraints: [
    ...level.constraints,
    { id: "c5", kind: "coincident", items: ["p1", "origin"] },
    { id: "c6", kind: "equal", items: ["l1", "l2"] },
  ],
  points: level.points.map((point) => (point.id === "p3" ? { ...point, at: [20, 20] } : point)),
  dimensions: [{ id: "d1", kind: "distance", items: ["l2"], value: 20 }],
};

test("with nothing that holds it, a point moves alone, and a line with both its ends", async () => {
  const point = await pulled(box, item("p3"), [20, 10], [25, 15]);
  expect(placesIn(point.now)).toEqual({ p1: [0, 0], p2: [20, 0], p3: near([25, 15]), p4: [0, 10] });
  const side = await pulled(box, item("l3"), [10, 10], [12, 15]);
  expect(placesIn(side.now)).toEqual({
    p1: [0, 0],
    p2: [20, 0],
    p3: near([22, 15]),
    p4: near([2, 15]),
  });
});

test("a corner of a rectangle takes a side along, the way it was first pulled", async () => {
  const { now } = await pulled(level, item("p3"), [20, 10], [22, 10.5], [30, 25]);
  const { p1, p2, p3, p4 } = placesIn(now);
  expect(p3).toEqual(near([30, 10]));
  expect(p2).toEqual(near([30, 0]));
  expect(p4).toEqual(near([0, 10]));
  expect(p1).toEqual(near([0, 0]));
});

test("what can't move says what holds it, and dimensions count", async () => {
  const { now, refused } = await pulled(held, item("p3"), [20, 20], [30, 30]);
  expect(now).toBeUndefined();
  if (refused?.kind !== "held") throw new Error("It should be held.");
  expect(refused.by).toContain("d1");
  expect(refused.by).toContain("c5");
});

test("everything that is selected goes along in one piece", async () => {
  const all = item("l1", "l3");
  const { now } = await pulled(level, all, [10, 0], [15, 5]);
  expect(placesIn(now)).toEqual({
    p1: near([5, 5]),
    p2: near([25, 5]),
    p3: near([25, 15]),
    p4: near([5, 15]),
  });
});

test("a circle grows from its rim, and moves with its center", async () => {
  const circle = sketchForTest({ p1: [5, 5] }, [
    { id: "o1", kind: "circle", center: "p1", radius: 3 },
  ]);
  const grown = await pulled(circle, item("o1"), [8, 5], [12, 5]);
  expect(grown.now?.shapes[0]).toMatchObject({ radius: expect.closeTo(7, 3) });
  const moved = await pulled(circle, item("p1"), [5, 5], [6, 9]);
  expect(placesIn(moved.now)).toEqual({ p1: near([6, 9]) });
});

test("a slot stays a slot, however it is pulled", async () => {
  const empty = sketchForTest({}, []);
  const draft = new Draft(empty, itemIds(fileWith(empty), empty));
  addSlot(draft, [{ at: [0, 0] }, { at: [40, 0] }, { at: [0, 10] }]);
  const slot = draft.sketch;
  const [center, other] = slot.shapes.flatMap((shape) =>
    shape.kind === "arc" ? [shape.center] : [],
  );
  const from = placesOf(slot).get(center!)!;
  const { now } = await pulled(slot, item(center!), from, [from[0] + 5, from[1] + 8]);
  const places = placesOf(now!);
  const far = (a: string, b: string) => {
    const [[ax, ay], [bx, by]] = [places.get(a)!, places.get(b)!];
    return Math.hypot(ax - bx, ay - by);
  };
  expect(places.get(center!)).toEqual(near([from[0] + 5, from[1] + 8]));
  const sizes = now!.shapes.flatMap((shape) =>
    shape.kind === "arc" ? [far(shape.center, shape.start), far(shape.center, shape.end)] : [],
  );
  for (const size of sizes) expect(size).toBeCloseTo(sizes[0]!, 3);
  expect(other).toBeDefined();
});

test("a polygon turns and grows by a corner, and stays regular", async () => {
  const empty = sketchForTest({}, []);
  const draft = new Draft(empty, itemIds(fileWith(empty), empty));
  addPolygon(draft, [{ at: [50, 50] }, { at: [70, 50] }], 6);
  const hexagon = draft.sketch;
  const corner = placesOf(hexagon).get("p2")!;
  const { now } = await pulled(hexagon, item("p2"), corner, [corner[0] + 8, corner[1] + 3]);
  const places = placesOf(now!);
  const [cx, cy] = places.get("p1")!;
  const reach = ["p2", "p3", "p4", "p5", "p6", "p7"].map((id) => {
    const [x, y] = places.get(id)!;
    return Math.hypot(x - cx, y - cy);
  });
  for (const each of reach) expect(each).toBeCloseTo(reach[0]!, 3);
  expect(places.get("p2")).toEqual(near([corner[0] + 8, corner[1] + 3]));
});

test("a smooth curve stays in line with a straight line that turns", async () => {
  const joined: Sketch = {
    ...sketchForTest({ p1: [0, 0], p2: [10, 0], p3: [20, 10] }, [
      line("l1", "p1", "p2"),
      { id: "s1", kind: "curve", start: "p2", end: "p3", start_handle: [5, 0] },
    ]),
    points: [
      { id: "p1", at: [0, 0] },
      { id: "p2", at: [10, 0], type: "smooth" },
      { id: "p3", at: [20, 10] },
    ],
  };
  const { now } = await pulled(joined, item("p1"), [0, 0], [10, -10]);
  expect(now?.shapes[1]).toMatchObject({ start_handle: near([0, 5]) });
});

test("a handle never leaves the page", () => {
  const curve = sketchForTest({ a: [0, 0], b: [20, 0] }, [
    { id: "s1", kind: "curve", start: "a", end: "b", start_handle: [5, 0] },
  ]);
  let now: Sketch | undefined;
  startDrag(
    curve,
    { kind: "handle", curve: "s1", side: "start" },
    [5, 0],
    (next) => {
      now = next;
    },
    () => {},
  ).pull({ at: [5, 5], exact: [5, 5] });
  expect(now?.shapes[0]).toMatchObject({ start_handle: [5, 5] });
});
