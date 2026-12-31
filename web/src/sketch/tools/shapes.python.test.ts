// @vitest-environment node

import { afterAll, beforeAll, expect, test } from "vite-plus/test";

import type { Position, Sketch } from "@/format";
import type { Looked } from "@/server/messages";
import { useServer } from "@/server/store";
import { solvedIn } from "@/sketch/built";
import { stopEngine, useEngine } from "@/sketch/engineForTest";

import { line, sketchForTest } from "./editing/sketchForTest";
import { type Corner, Draft } from "./shapes/draft";
import * as shapes from "./shapes/shapes";
import { endingAt, nearestOn, touchableIn } from "./shapes/touching";

/* Each quick way to draw a shape, with the real engine: nothing in it is said twice, and it is still
 * right after a size was changed. */

beforeAll(useEngine);
afterAll(stopEngine);

const EMPTY = sketchForTest({}, []);
/** A corner at p2, and a round one that is far off. */
const LINES = sketchForTest({ p1: [40, 0], p2: [0, 0], p3: [0, 40], p4: [40, 50], p5: [80, 20] }, [
  line("l1", "p1", "p2"),
  line("l2", "p2", "p3"),
  line("l3", "p1", "p3"),
  { id: "o1", kind: "circle", center: "p5", radius: 10 },
]);

function drawnOn(sketch: Sketch, draw: (draft: Draft) => boolean) {
  const ids = [...sketch.points, ...sketch.shapes, ...sketch.constraints].map(({ id }) => id);
  const newId = (prefix: string) => {
    let count = 1;
    while (ids.includes(`${prefix}${count}`)) count++;
    ids.push(`${prefix}${count}`);
    return `${prefix}${count}`;
  };
  const draft = new Draft(sketch, newId);
  expect(draw(draft)).toBe(true);
  return draft.sketch;
}
const at = (x: number, y: number): Corner => ({ at: [x, y] });
/** A click on a point of the sketch. */
const on = (sketch: Sketch, id: string): Corner => {
  const point = solvedIn(sketch).points.get(id)!;
  return { at: point, id, goesOn: endingAt(sketch, id) };
};
/** A click on a line, arc or circle, near a place. */
const touch = (sketch: Sketch, id: string, x: number, y: number): Corner => {
  const shape = touchableIn(sketch, id)!;
  return { at: nearestOn([x, y], shape), on: { id, shape } };
};

async function look(sketch: Sketch, added: string[] = []): Promise<Looked> {
  const question = { sketch: { ...sketch }, variables: [], new: added };
  const looked = await useServer.getState().askSketch("look", question);
  if (typeof looked === "string") throw new Error(looked);
  return looked;
}
type Size = Omit<Sketch["dimensions"][number], "id">;

const length = ([ax, ay]: Position, [bx, by]: Position) => Math.hypot(ax - bx, ay - by);

/** Looks at everything once solved, in the shape's own words. */
function seen(sketch: Sketch, { place }: Looked) {
  if (!place) throw new Error("It can't be solved.");
  const spot = (id: string) => place.points[id]!;
  const ends = (id: string) => {
    const shape = sketch.shapes.find((each) => each.id === id)!;
    if (shape.kind === "circle") throw new Error("A circle has no ends.");
    return [spot(shape.start), spot(shape.end)] as const;
  };
  const way = (id: string): Position => {
    const [a, b] = ends(id);
    return [(b[0] - a[0]) / length(a, b), (b[1] - a[1]) / length(a, b)];
  };
  const radius = (id: string) => {
    const shape = sketch.shapes.find((each) => each.id === id)!;
    if (shape.kind === "arc") return length(spot(shape.center), spot(shape.start));
    return place.radii[id]!;
  };
  return {
    spot,
    radius,
    long: (id: string) => length(...ends(id)),
    middle: (id: string): Position => {
      const [a, b] = ends(id);
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    },
    /** 0 for a right angle, and 1 or -1 for parallel. */
    along: (a: string, b: string) => way(a)[0] * way(b)[0] + way(a)[1] * way(b)[1],
    /** From a point to a line that goes on forever. */
    beside: (id: string, other: string) => {
      const [[x, y], [a]] = [spot(id), ends(other)];
      const [dx, dy] = way(other);
      return Math.abs(dx * (y - a[1]) - dy * (x - a[0]));
    },
  };
}
type Seen = ReturnType<typeof seen>;

const near = (a: number | Position, b: number | Position) => {
  const off = typeof a === "number" || typeof b === "number" ? Number(a) - Number(b) : length(a, b);
  expect(off).toBeCloseTo(0, 4);
};

interface Case {
  draw: (draft: Draft) => boolean;
  start?: Sketch;
  /** In how many ways the shape itself can move or change. */
  freedoms: number;
  size: Size;
  right: (seen: Seen) => void;
}

const SLOT = { a: "a1", b: "a2" };
const isSlot = ({ along, long, beside, radius }: Seen, r: number) => {
  near(along("l1", "l2"), -1);
  near(long("l1"), long("l2"));
  near(radius(SLOT.a), r);
  near(radius(SLOT.b), r);
  near(beside("p3", "l2"), 2 * r);
};
const isHexagon = ({ spot, long }: Seen, center: string, side: number) => {
  for (const id of ["l1", "l2", "l3", "l4", "l5", "l6"]) near(long(id), side);
  near(length(spot(center), spot("p2")), side);
};

const CASES: Record<string, Case> = {
  "midpoint line": {
    draw: (draft) => shapes.addMidLine(draft, [at(10, 10), at(30, 20)]),
    freedoms: 4,
    size: { kind: "distance", items: ["l1"], value: 100 },
    right: ({ long, middle, spot }) => {
      near(long("l1"), 100);
      near(middle("l1"), spot("p1"));
    },
  },
  "center rectangle": {
    draw: (draft) => shapes.addCenterRectangle(draft, [at(10, 10), at(40, 30)]),
    freedoms: 4,
    size: { kind: "distance", items: ["l1"], value: 100 },
    right: ({ long, middle, spot, along }) => {
      near(long("l1"), 100);
      near(along("l1", "l2"), 0);
      for (const id of ["l5", "l6"]) near(middle(id), spot("p5"));
    },
  },
  "3-point rectangle": {
    draw: (draft) => shapes.addThreeRectangle(draft, [at(0, 0), at(30, 10), at(25, 40)]),
    freedoms: 5,
    size: { kind: "distance", items: ["l2"], value: 70 },
    right: ({ long, along }) => {
      near(long("l4"), 70);
      near(long("l1"), long("l3"));
      for (const [a, b] of [
        ["l1", "l2"],
        ["l2", "l3"],
        ["l3", "l4"],
        ["l4", "l1"],
      ] as const)
        near(along(a, b), 0);
    },
  },
  "3-point rectangle with a side through a point": {
    start: LINES,
    draw: (draft) => shapes.addThreeRectangle(draft, [at(-50, 0), at(-20, 10), on(LINES, "p4")]),
    freedoms: 4,
    size: { kind: "distance", items: ["l4"], value: 50 },
    right: ({ long, along, beside }) => {
      near(long("l6"), 50);
      near(along("l4", "l5"), 0);
      near(beside("p4", "l6"), 0);
    },
  },
  "2-point circle": {
    draw: (draft) => shapes.addTwoCircle(draft, [at(0, 0), at(30, 10)]),
    freedoms: 4,
    size: { kind: "diameter", items: ["o1"], value: 80 },
    right: ({ long, middle, spot }) => {
      near(long("l1"), 80);
      near(middle("l1"), spot("p3"));
    },
  },
  "3-point circle": {
    start: LINES,
    draw: (draft) => shapes.addThreeCircle(draft, [on(LINES, "p1"), on(LINES, "p3"), at(50, 30)]),
    freedoms: 1,
    size: { kind: "radius", items: ["o2"], value: 60 },
    right: ({ spot, radius }) => {
      near(radius("o2"), 60);
      for (const id of ["p1", "p3"]) near(length(spot(id), spot("p6")), 60);
    },
  },
  "2-tangent circle with two lines": {
    start: LINES,
    draw: (draft) =>
      shapes.addTouchTwoCircle(draft, [
        touch(LINES, "l1", 20, 0),
        touch(LINES, "l2", 0, 20),
        at(9, 11),
      ]),
    freedoms: 1,
    size: { kind: "radius", items: ["o2"], value: 25 },
    right: ({ beside, spot }) => {
      for (const id of ["l1", "l2"]) near(beside("p6", id), 25);
      expect(spot("p6")[0]).toBeGreaterThan(0);
    },
  },
  "2-tangent circle with a line and a circle": {
    start: LINES,
    draw: (draft) =>
      shapes.addTouchTwoCircle(draft, [
        touch(LINES, "l1", 60, 0),
        touch(LINES, "o1", 70, 20),
        at(55, 15),
      ]),
    freedoms: 1,
    size: { kind: "radius", items: ["o2"], value: 6 },
    right: ({ beside, spot, radius }) => {
      near(beside("p6", "l1"), 6);
      near(length(spot("p6"), spot("p5")), radius("o1") + 6);
    },
  },
  "3-tangent circle": {
    start: LINES,
    draw: (draft) =>
      shapes.addTouchThreeCircle(draft, [
        touch(LINES, "l1", 12, 0),
        touch(LINES, "l2", 0, 12),
        touch(LINES, "l3", 20, 20),
      ]),
    freedoms: 0,
    size: { kind: "distance", items: ["l1"], value: 90 },
    right: ({ beside, radius }) => {
      for (const id of ["l1", "l2", "l3"]) near(beside("p6", id), radius("o2"));
    },
  },
  "center arc": {
    draw: (draft) => shapes.addCenterArc(draft, [at(0, 0), at(20, 0), at(0, 50)]),
    freedoms: 5,
    size: { kind: "radius", items: ["a1"], value: 35 },
    right: ({ spot }) => {
      for (const id of ["p2", "p3"]) near(length(spot(id), spot("p1")), 35);
    },
  },
  "tangent arc on a line": {
    start: LINES,
    draw: (draft) => shapes.addTangentArc(draft, [on(LINES, "p3"), at(-30, 60)]),
    freedoms: 2,
    size: { kind: "radius", items: ["a1"], value: 50 },
    right: ({ beside, radius }) => {
      near(radius("a1"), 50);
      near(beside("p7", "l3"), 50); // It bends less from this one than from l2.
    },
  },
  "center slot": {
    draw: (draft) => shapes.addCenterSlot(draft, [at(10, 10), at(40, 20), at(10, 25)]),
    freedoms: 5,
    size: { kind: "distance", items: ["l3"], value: 120 },
    right: (all) => {
      near(all.long("l1"), 120);
      near(all.middle("l3"), all.spot("p7"));
      isSlot(all, all.radius("a1"));
    },
  },
  "end-to-end slot": {
    draw: (draft) => shapes.addEndSlot(draft, [at(0, 0), at(80, 20), at(40, 22)]),
    freedoms: 5,
    size: { kind: "distance", items: ["l3"], value: 150 },
    right: (all) => {
      near(all.long("l3"), 150);
      near(all.long("l1"), 150 - 2 * all.radius("a1"));
      isSlot(all, all.radius("a1"));
    },
  },
  "arc slot": {
    draw: (draft) => shapes.addArcSlot(draft, [at(-30, 0), at(30, 0), at(0, 25), at(0, 33)]),
    freedoms: 6,
    size: { kind: "radius", items: ["a2"], value: 12 },
    right: ({ radius, spot }) => {
      near(radius("a4"), 12);
      near(radius("a1") - radius("a3"), 24);
      for (const id of ["p2", "p3"]) near(length(spot("p1"), spot(id)), radius("a3") + 12);
    },
  },
  "mid-side polygon": {
    draw: (draft) => shapes.addMidSidePolygon(draft, [at(5, 5), at(25, 10)], 6),
    freedoms: 4,
    size: { kind: "distance", items: ["l7"], value: 60 },
    right: (all) => {
      isHexagon(all, "p1", 120 / Math.sqrt(3));
      near(all.middle("l1"), all.spot("p8"));
      near(all.along("l1", "l7"), 0);
    },
  },
  "edge polygon": {
    draw: (draft) => shapes.addEdgePolygon(draft, [at(0, 0), at(20, 5), at(10, -30)], 6),
    freedoms: 4,
    size: { kind: "distance", items: ["l1"], value: 45 },
    right: (all) => isHexagon(all, "p1", 45),
  },
};

for (const [name, { start = EMPTY, draw, freedoms, size, right }] of Object.entries(CASES))
  test(`${name}: nothing is said twice, and another size keeps it right`, async () => {
    const before = start === EMPTY ? 0 : (await look(start)).freedoms!;
    const sketch = drawnOn(start, draw);
    const looked = await look(sketch);
    expect(looked.freedoms! - before).toBe(freedoms);
    // It is drawn where it stays.
    for (const { id, at: drawn } of sketch.points) near(looked.place!.points[id]!, drawn);
    const repeats: string[] = [];
    for (const { id } of sketch.constraints)
      if ((await look(sketch, [id])).adds_nothing) repeats.push(id);
    expect(repeats).toEqual([]);
    const sized: Sketch = { ...sketch, dimensions: [{ ...size, id: "d1" }] };
    right(seen(sized, await look(sized)));
  });

test("between two sides of a rectangle, from its center, a second tangent says nothing new", async () => {
  const start = drawnOn(EMPTY, (draft) => shapes.addCenterRectangle(draft, [at(0, 0), at(30, 10)]));
  const sketch = drawnOn(start, (draft) =>
    shapes.addTouchTwoCircle(draft, [
      touch(start, "l1", 5, -10),
      touch(start, "l3", 5, 10),
      on(start, "p5"),
    ]),
  );
  // The tool asks the same, and leaves it out.
  expect((await look(sketch, [sketch.constraints.at(-1)!.id])).adds_nothing).toBe(true);
});

test("on three corners of a rectangle, another right angle says nothing new", async () => {
  const start = drawnOn(EMPTY, (draft) => shapes.addRectangle(draft, [at(0, 0), at(30, 10)]));
  const corners = [on(start, "p1"), on(start, "p2"), on(start, "p3")] as const;
  const sketch = drawnOn(start, (draft) => shapes.addThreeRectangle(draft, [...corners]));
  const { id } = sketch.constraints.at(-1)!;
  expect((await look(sketch, [id])).adds_nothing).toBe(true);
});
