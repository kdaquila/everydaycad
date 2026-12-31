// @vitest-environment node

import { expect, test } from "vite-plus/test";

import type { Curve, Position, Sketch } from "@/format";
import { linesOf } from "@/sketch/lines";

import {
  bendOrStraighten,
  changePoint,
  dissolve,
  remove,
  rulesLost,
  setHandle,
  setType,
  split,
  switchConstruction,
  whyNotBend,
  whyNotSplit,
  whyNotType,
} from "./reshape";
import { fileWith, line, placesOf, sketchForTest } from "./sketchForTest";

const curve = (id: string, start: string, end: string, handles: Partial<Curve> = {}): Curve => ({
  id,
  kind: "curve",
  start,
  end,
  ...handles,
});
const shapeIn = (sketch: Sketch, id: string) => sketch.shapes.find((shape) => shape.id === id);
function curveIn(sketch: Sketch, id: string) {
  const shape = shapeIn(sketch, id);
  if (shape?.kind !== "curve") throw new Error(`${id} is no curve`);
  return shape;
}
function dissolved(...args: Parameters<typeof dissolve>) {
  const left = dissolve(...args);
  if (typeof left === "string") throw new Error(left);
  return left;
}
const typeIn = (sketch: Sketch, id: string) => sketch.points.find((point) => point.id === id)?.type;

/** Two lines with a corner at p2. */
const corner = sketchForTest({ p1: [0, 0], p2: [30, 0], p3: [30, 30] }, [
  line("l1", "p1", "p2"),
  line("l2", "p2", "p3"),
]);
const at = placesOf(corner);

/** One curve, with handles that aren't the same length. */
const bow = sketchForTest({ p1: [0, 0], p2: [40, 0] }, [
  curve("s1", "p1", "p2", { start_handle: [0, 20], end_handle: [-10, 10] }),
]);

/** Points along everything that is drawn, evenly enough to compare two sketches. */
const drawn = (sketch: Sketch) => linesOf(sketch).flatMap(({ points }) => points);
const farthestApart = (some: Position[], others: Position[]) =>
  Math.max(...some.map(([x, y]) => Math.min(...others.map(([a, b]) => Math.hypot(x - a, y - b)))));

test("an automatic point bends the lines beside it, and a corner straightens them again", () => {
  const smooth = setType(corner, at, "p2", "automatic");
  expect(smooth.shapes).toEqual([curve("l1", "p1", "p2"), curve("l2", "p2", "p3")]);
  expect(typeIn(smooth, "p2")).toBe("automatic");
  // Evenly between the two sides, so at 45 degrees here.
  const [first] = linesOf(smooth);
  const [before, end] = [first!.points.at(-2)!, first!.points.at(-1)!];
  expect((end[1] - before[1]) / (end[0] - before[0])).toBeCloseTo(1, 0);

  expect(setType(smooth, at, "p2", "corner")).toEqual(corner);
});

test("symmetric handles are equally long, smooth ones are in line, and free ones do as they like", () => {
  const symmetric = setType(corner, at, "p2", "symmetric");
  const { end_handle: back } = curveIn(symmetric, "l1");
  const { start_handle: on } = curveIn(symmetric, "l2");
  expect([back![0] + on![0], back![1] + on![1]]).toEqual([0, 0]);

  const pulled = setHandle(symmetric, at, "l2", "start", [3, 4]);
  expect(shapeIn(pulled, "l1")).toMatchObject({ end_handle: [-3, -4] });

  const smooth = setHandle(setType(pulled, at, "p2", "smooth"), at, "l2", "start", [0, 9]);
  expect(shapeIn(smooth, "l1")).toMatchObject({ end_handle: [0, -5] });

  const free = setHandle(setType(smooth, at, "p2", "free"), at, "l2", "start", [7, 0]);
  expect(shapeIn(free, "l1")).toMatchObject({ end_handle: [0, -5] });
  expect(shapeIn(free, "l2")).toMatchObject({ start_handle: [7, 0] });
});

test("pulling at a handle that was worked out keeps it in line", () => {
  const automatic = setType(corner, at, "p2", "automatic");
  const pulled = setHandle(automatic, at, "l2", "start", [0, 6]);
  expect(typeIn(pulled, "p2")).toBe("smooth");
  expect(shapeIn(pulled, "l1")).toMatchObject({ end_handle: [0, -10] });
});

test("a line that is held stays straight, and the curve beside it goes on from it", () => {
  const held: Sketch = {
    ...corner,
    constraints: [{ id: "c1", kind: "horizontal", items: ["l1"] }],
  };
  expect(whyNotBend(held, "l1")).toContain("holds its shape");
  expect(bendOrStraighten(held, at, "l1")).toBe(held);

  const smooth = setType(held, at, "p2", "smooth");
  expect(shapeIn(smooth, "l1")?.kind).toBe("line");
  expect(shapeIn(smooth, "l2")).toMatchObject({ kind: "curve", start_handle: [10, 0] });
  // Only its length can change.
  const pulled = setHandle(smooth, at, "l2", "start", [4, 9]);
  expect(shapeIn(pulled, "l2")).toMatchObject({ start_handle: [4, 0] });

  const both: Sketch = {
    ...held,
    dimensions: [{ id: "d1", kind: "distance", items: ["l2"], value: 30 }],
  };
  expect(whyNotType(both, "p2", "smooth")).toContain("keeps the lines here straight");
  expect(setType(both, at, "p2", "smooth")).toBe(both);
});

test("a line can be bent and straightened", () => {
  const bent = bendOrStraighten(corner, at, "l1");
  expect(shapeIn(bent, "l1")).toEqual(
    curve("l1", "p1", "p2", { start_handle: [10, 0], end_handle: [-10, 0] }),
  );
  expect(shapeIn(bendOrStraighten(bent, at, "l1"), "l1")).toEqual(line("l1", "p1", "p2"));
});

test("adding a point to a curve doesn't change it, and dissolving that gives it back", () => {
  const halves = split(fileWith(bow), bow, placesOf(bow), "s1", 0.3)!;
  expect(halves.sketch.shapes.map(({ id }) => id)).toEqual(["s1", "s2"]);
  expect(typeIn(halves.sketch, halves.point)).toBe("smooth");
  expect(farthestApart(drawn(halves.sketch), drawn(bow))).toBeLessThan(0.6);

  const joined = dissolved(halves.sketch, placesOf(halves.sketch), halves.point);
  const { start_handle: out, end_handle: back } = curveIn(joined, "s1");
  expect(joined.shapes).toHaveLength(1);
  expect([...out!, ...back!].map((value) => Math.round(value * 1e4) / 1e4 + 0)).toEqual([
    0, 20, -10, 10,
  ]);
});

test("adding a point to a line keeps what is said about its ends", () => {
  const sized: Sketch = {
    ...corner,
    constraints: [{ id: "c1", kind: "horizontal", items: ["l1"] }],
    dimensions: [{ id: "d1", kind: "distance", items: ["l1"], value: 30 }],
  };
  const { sketch, point } = split(fileWith(sized), sized, at, "l1", 0.5)!;
  expect(sketch.points.at(-1)).toEqual({ id: point, at: [15, 0] });
  expect(sketch.shapes).toEqual([
    line("l1", "p1", "p4"),
    line("l3", "p4", "p2"),
    line("l2", "p2", "p3"),
  ]);
  expect(sketch.constraints[0]?.items).toEqual(["p1", "p2"]);
  expect(sketch.dimensions[0]?.items).toEqual(["p1", "p2"]);

  const equal: Sketch = {
    ...corner,
    constraints: [{ id: "c1", kind: "equal", items: ["l1", "l2"] }],
  };
  expect(whyNotSplit(equal, "l1")).toContain("in one piece");
  expect(split(fileWith(equal), equal, at, "l1", 0.5)).toBeUndefined();
});

test("a kind of constraint from a newer version is never made false", () => {
  // The format has no such kind yet.
  const newer: Sketch = JSON.parse(
    JSON.stringify({
      ...corner,
      constraints: [{ id: "c1", kind: "not-yet-made", items: ["l1", "l2"] }],
    }),
  );
  expect(whyNotSplit(newer, "l1")).toContain("in one piece");
  expect(whyNotBend(newer, "l1")).toContain("holds its shape");
  expect(rulesLost(newer, remove(newer, ["l1"])).constraints).toEqual(["c1"]);
  expect(rulesLost(newer, dissolved(newer, at, "p2")).constraints).toEqual(["c1"]);
});

/** A line, and a curve that goes on from it in line. */
const tangent: Sketch = {
  ...sketchForTest({ p1: [0, 0], p2: [30, 0], p3: [60, 30] }, [
    line("l1", "p1", "p2"),
    curve("s1", "p2", "p3", { start_handle: [10, 0] }),
  ]),
  constraints: [{ id: "c1", kind: "tangent", items: ["l1", "s1"] }],
};

test("where a constraint keeps a curve tangent, it stays smooth", () => {
  const places = placesOf(tangent);
  expect(whyNotSplit(tangent, "s1")).toContain("in one piece");
  expect(whyNotSplit(tangent, "l1")).toBeUndefined();
  expect(whyNotType(tangent, "p2", "corner")).toContain("tangent here");
  expect(setType(tangent, places, "p2", "corner")).toBe(tangent);
});

test("a curve that is projected keeps the types of its points", () => {
  const projected: Sketch = {
    ...tangent,
    constraints: [{ id: "c1", kind: "projected", items: ["s1", "e1.top & e1.side"] }],
  };
  expect(whyNotType(projected, "p2", "smooth")).toContain("is projected");
  expect(setType(projected, placesOf(projected), "p2", "smooth")).toBe(projected);
});

test("bending a line goes on smoothly from its other end", () => {
  const joined = sketchForTest({ p1: [0, 30], p2: [0, 0], p3: [30, 0], p4: [60, 30] }, [
    line("l1", "p1", "p2"),
    line("l2", "p2", "p3"),
    curve("s1", "p3", "p4", { start_handle: [10, 0] }),
  ]);
  const places = placesOf(joined);
  const next = setType(changePoint(joined, "p3", { type: "smooth" }), places, "p2", "automatic");
  expect(shapeIn(next, "l2")).toMatchObject({ kind: "curve", end_handle: [-10, 0] });
});

test("a handle beside a straight line never gets lost", () => {
  const smooth = changePoint(tangent, "p2", { type: "smooth" });
  const pulled = setHandle(smooth, placesOf(smooth), "s1", "start", [-20, 0]);
  expect(curveIn(pulled, "s1").start_handle![0]).toBeGreaterThan(0);
});

test("a construction line never swallows a real one", () => {
  const mixed = switchConstruction(corner, ["l1"]);
  expect(dissolve(mixed, at, "p2")).toContain("construction line");
});

test("adding a point to an arc makes two arcs around the same center", () => {
  const round = sketchForTest({ c: [0, 0], a: [10, 0], b: [0, 10] }, [
    { id: "a1", kind: "arc", center: "c", start: "a", end: "b" },
  ]);
  const { sketch, point } = split(fileWith(round), round, placesOf(round), "a1", 0.5)!;
  expect(sketch.points.at(-1)?.at[0]).toBeCloseTo(Math.SQRT1_2 * 10, 5);
  expect(sketch.shapes).toEqual([
    { id: "a1", kind: "arc", center: "c", start: "a", end: point },
    { id: "a2", kind: "arc", center: "c", start: point, end: "b" },
  ]);
});

test("deleting takes along what can't stay, and leaves a gap", () => {
  const sized: Sketch = {
    ...corner,
    constraints: [{ id: "c1", kind: "coincident", items: ["p1", "origin"] }],
    dimensions: [
      { id: "d1", kind: "distance", items: ["l1"], value: 30 },
      { id: "d2", kind: "distance", items: ["p2", "p3"], value: 30 },
    ],
  };
  const left = remove(sized, ["l1"]);
  expect(left.points.map(({ id }) => id)).toEqual(["p2", "p3"]);
  expect(left.shapes.map(({ id }) => id)).toEqual(["l2"]);
  expect(rulesLost(sized, left)).toEqual({ constraints: ["c1"], dimensions: ["d1"] });

  expect(remove(sized, ["p2"])).toMatchObject({ points: [], shapes: [], dimensions: [] });
  expect(remove(sized, ["p2"], ["p1"]).points.map(({ id }) => id)).toEqual(["p1"]);
});

test("dissolving a corner leaves one line, unless there would be nothing left", () => {
  const joined = dissolved(corner, at, "p2");
  expect(joined.shapes).toEqual([line("l1", "p1", "p3")]);
  expect(joined.points.map(({ id }) => id)).toEqual(["p1", "p3"]);

  const triangle = { ...corner, shapes: [...corner.shapes, line("l3", "p3", "p1")] };
  expect(dissolve(triangle, at, "p2")).toContain("already a line");
});

test("construction lines are switched on and off", () => {
  const guides = switchConstruction(corner, ["l1"]);
  expect(shapeIn(guides, "l1")).toEqual({ ...line("l1", "p1", "p2"), construction: true });
  expect(switchConstruction(guides, ["l1"])).toEqual(corner);
});
