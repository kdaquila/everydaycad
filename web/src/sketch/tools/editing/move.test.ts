import { expect, test } from "vite-plus/test";

import type { Position, Sketch } from "@/format";

import { type Hold, startDrag } from "./move";
import { line, sketchForTest } from "./sketchForTest";

/** Where a drag leaves the sketch, or nothing if it doesn't move. */
function dragged(sketch: Sketch, hold: Hold, from: Position, to: Position) {
  let moved: Sketch | undefined;
  startDrag(sketch, hold, from, (next) => {
    moved = next;
  }).pull(to);
  return moved;
}
const items = (...ids: string[]): Hold => ({ kind: "items", ids });
const placesIn = (sketch: Sketch | undefined) =>
  sketch && Object.fromEntries(sketch.points.map(({ id, at }) => [id, at]));

const box = sketchForTest({ p1: [0, 0], p2: [20, 0], p3: [20, 10], p4: [0, 10] }, [
  line("l1", "p1", "p2"),
  line("l2", "p2", "p3"),
  line("l3", "p3", "p4"),
  line("l4", "p4", "p1"),
]);
const quarter = sketchForTest({ c: [0, 0], a: [10, 0], b: [0, 10] }, [
  { id: "a1", kind: "arc", center: "c", start: "a", end: "b" },
]);

const radii = (sketch: Sketch | undefined) => {
  const { c, a, b } = placesIn(sketch)!;
  return [a, b].map((at) => Math.hypot(at![0] - c![0], at![1] - c![1]));
};

test("a point moves alone, and a line with both its ends", () => {
  expect(placesIn(dragged(box, items("p3"), [20, 10], [25, 15]))).toMatchObject({
    p2: [20, 0],
    p3: [25, 15],
  });
  expect(placesIn(dragged(box, items("l3"), [10, 10], [12, 15]))).toEqual({
    p1: [0, 0],
    p2: [20, 0],
    p3: [22, 15],
    p4: [2, 15],
  });
});

test("a circle grows from its rim, and moves with its center", () => {
  const circle = sketchForTest({ c: [5, 5] }, [
    { id: "o1", kind: "circle", center: "c", radius: 3 },
  ]);
  expect(dragged(circle, { kind: "rim", id: "o1" }, [8, 5], [12, 5])?.shapes[0]).toMatchObject({
    radius: 7,
  });
  expect(placesIn(dragged(circle, items("c"), [5, 5], [6, 9]))).toEqual({ c: [6, 9] });
});

test("an arc keeps its ends when its rim is dragged, and stays round when an end is", () => {
  const rounder = dragged(quarter, { kind: "rim", id: "a1" }, [7, 7], [10, 10]);
  expect(placesIn(rounder)).toEqual({ a: [10, 0], b: [0, 10], c: [5, 5] });
  // It can't turn over.
  expect(dragged(quarter, { kind: "rim", id: "a1" }, [7, 7], [0, 0])).toBeUndefined();

  const pulled = dragged(quarter, items("a"), [10, 0], [20, 3]);
  expect(placesIn(pulled)).toMatchObject({ a: [20, 3], b: [0, 10] });
  const [one, other] = radii(pulled);
  expect(one).toBeCloseTo(other!, 4);

  expect(placesIn(dragged(quarter, items("c"), [0, 0], [1, 2]))).toEqual({
    a: [11, 2],
    b: [1, 12],
    c: [1, 2],
  });
});

test("two arcs with one center both stay round", () => {
  const twin: Sketch = {
    ...quarter,
    points: [...quarter.points, { id: "d", at: [-10, 0] }],
    shapes: [...quarter.shapes, { id: "a2", kind: "arc", center: "c", start: "b", end: "d" }],
  };
  const pulled = dragged(twin, items("a"), [10, 0], [14, 0]);
  expect(placesIn(pulled)).toEqual({ c: [0, 0], a: [14, 0], b: [0, 14], d: [-14, 0] });
});

test("a drag never breaks a constraint or dimension", () => {
  const level: Sketch = {
    ...box,
    constraints: [
      { id: "c1", kind: "horizontal", items: ["l1"] },
      { id: "c2", kind: "horizontal", items: ["l3"] },
      { id: "c3", kind: "vertical", items: ["l2"] },
      { id: "c4", kind: "vertical", items: ["l4"] },
    ],
  };
  // The one direction that is left.
  expect(placesIn(dragged(level, items("l3"), [10, 10], [13, 18]))).toMatchObject({
    p3: [20, 18],
    p4: [0, 18],
  });
  expect(dragged(level, items("p3"), [20, 10], [25, 15])).toBeUndefined();

  const sized: Sketch = {
    ...level,
    dimensions: [{ id: "d1", kind: "distance", items: ["l2"], value: 10 }],
  };
  expect(dragged(sized, items("l3"), [10, 10], [10, 18])).toBeUndefined();
  // All of it together is fine, unless it is tied to something that stays.
  const all = items("l1", "l3");
  expect(placesIn(dragged(sized, all, [0, 0], [5, 5]))).toMatchObject({ p1: [5, 5], p3: [25, 15] });
  const tied: Sketch = {
    ...sized,
    constraints: [...sized.constraints, { id: "c5", kind: "coincident", items: ["p1", "origin"] }],
  };
  expect(dragged(tied, all, [0, 0], [5, 5])).toBeUndefined();
});

test("an automatic point can't bend a curve that is held", () => {
  const shapes: Sketch["shapes"] = [
    { id: "s1", kind: "curve", start: "p1", end: "p2" },
    { id: "s2", kind: "curve", start: "p2", end: "p3" },
    line("l1", "p0", "p1"),
  ];
  const wave = sketchForTest({ p0: [-10, 0], p1: [0, 0], p2: [20, 0], p3: [40, 0] }, shapes);
  const points = wave.points.map((point) =>
    point.id === "p2" ? { ...point, type: "automatic" as const } : point,
  );
  const held: Sketch = {
    ...wave,
    points,
    constraints: [{ id: "c1", kind: "tangent", items: ["l1", "s1"] }],
  };
  expect(dragged(held, items("p3"), [40, 0], [40, 30])).toBeUndefined();
  expect(dragged({ ...held, constraints: [] }, items("p3"), [40, 0], [40, 30])).toBeDefined();
});

test("a distance to something outside the sketch is never guessed", () => {
  const sized = sketchForTest({ a: [3, 10], b: [9, 9] }, [line("l1", "a", "b")], {
    dimensions: [{ id: "d1", kind: "distance", items: ["a", "plate/p2"], value: 5 }],
  });
  expect(dragged(sized, items("a"), [3, 10], [-3, 10])).toBeUndefined();
});

test("a circle whose size is held can move, but not grow", () => {
  const circle = sketchForTest(
    { c: [5, 5] },
    [{ id: "o1", kind: "circle", center: "c", radius: 3 }],
    { dimensions: [{ id: "d1", kind: "radius", items: ["o1"], value: 3 }] },
  );
  expect(dragged(circle, { kind: "rim", id: "o1" }, [8, 5], [12, 5])).toBeUndefined();
  expect(placesIn(dragged(circle, items("c"), [5, 5], [6, 9]))).toEqual({ c: [6, 9] });
});

test("a smooth curve stays in line with a straight line that turns", () => {
  const joined: Sketch = {
    ...sketchForTest({ a: [0, 0], b: [10, 0], c: [20, 10] }, [
      line("l1", "a", "b"),
      { id: "s1", kind: "curve", start: "b", end: "c", start_handle: [5, 0] },
    ]),
    points: [
      { id: "a", at: [0, 0] },
      { id: "b", at: [10, 0], type: "smooth" },
      { id: "c", at: [20, 10] },
    ],
  };
  const turned = dragged(joined, items("a"), [0, 0], [10, -10]);
  expect(turned?.shapes[1]).toMatchObject({ start_handle: [0, 5] });
});
