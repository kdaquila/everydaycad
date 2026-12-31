import { expect, test } from "vite-plus/test";

import type { Position } from "@/format";
import { line, sketchForTest } from "@/sketch/tools/editing/sketchForTest";
import { finder } from "@/sketch/where";

import { type Draft, draftAt, drawingOf, placeLabel, spanOf, switched } from "./geometry";
import { labelText } from "./words";

const sketch = sketchForTest(
  { a: [0, 0], b: [30, 0], c: [0, 0], d: [20, 20], e: [10, 40], m: [50, 10] },
  [
    line("flat", "a", "b"),
    line("up", "c", "d"),
    { id: "o", kind: "circle", center: "m", radius: 4 },
  ],
);
const find = finder(sketch);
const draft = (picked: string[], at: Position) => {
  const { kind, items, reverse = false } = draftAt(picked, find, at) ?? {};
  return { kind, items, reverse };
};
const size = (each: Draft) => spanOf(each, find)?.size;

test("two points are measured across, up or straight, by where the label goes", () => {
  expect(draft(["a", "d"], [10, 60]).kind).toBe("horizontal");
  expect(draft(["a", "d"], [60, 10]).kind).toBe("vertical");
  expect(draft(["a", "d"], [6, 14]).kind).toBe("distance");
  expect(size({ kind: "horizontal", items: ["a", "e"] })).toBe(10);
  expect(size({ kind: "vertical", items: ["a", "e"] })).toBe(40);
  expect(size({ kind: "distance", items: ["a", "d"] })).toBeCloseTo(Math.hypot(20, 20), 9);
});

test("each side of two crossing lines has its own angle", () => {
  const at: [Position, number][] = [
    [[20, 8], 45],
    [[-4, 20], 135],
    [[-20, -8], 45],
    [[4, -20], 135],
  ];
  for (const [place, degrees] of at) {
    const found = draftAt(["flat", "up"], find, place);
    expect(found?.kind).toBe("angle");
    expect(found && size(found)).toBeCloseTo(degrees, 9);
  }
});

const isGuide = (id: string) => id === "flat";

test("a diameter is twice the radius, and twice the distance to a construction line", () => {
  const around = switched({ kind: "distance", items: ["m", "flat"] }, isGuide);
  expect(around?.kind).toBe("diameter");
  expect(around && size(around)).toBe(20);
  expect(switched({ kind: "distance", items: ["m", "up"] }, isGuide)).toBeUndefined();
  expect(size({ kind: "radius", items: ["o"] })).toBe(4);
  expect(size({ kind: "diameter", items: ["o"] })).toBe(8);
});

test("what is gone has no size, and nothing is drawn as a broken number", () => {
  expect(spanOf({ kind: "distance", items: ["a", "gone"] }, find)).toBeUndefined();
  for (const each of [
    { kind: "distance", items: ["a", "c"] },
    { kind: "horizontal", items: ["a", "b"] },
    { kind: "angle", items: ["flat", "up"] },
    { kind: "radius", items: ["o"] },
  ] satisfies Draft[]) {
    const span = spanOf(each, find)!;
    const { lines, arrows } = drawingOf(span, span.middle, ([x, y]) => ({ x: x * 5, y: -y * 5 }));
    const numbers = [...lines.flat(), ...arrows.flatMap(({ tip, from }) => [tip, from])];
    expect(numbers.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
  }
});

test("a label shows a formula with what it comes to", () => {
  expect(labelText("distance", "width / 3", 20)).toBe("width / 3 = 20");
  expect(labelText("angle", 40, undefined)).toBe("40°");
  expect(labelText("radius", 12.34567, undefined)).toBe("R 12.346");
  expect(labelText("distance", "gone", undefined)).toBe("gone = ?");
});

test("a line has an angle to an axis on each side, and no line leads to the axis", () => {
  for (const [place, degrees] of [
    [[20, 8], 45],
    [[-4, 20], 135],
    [[-20, -8], 45],
    [[4, -20], 135],
  ] as const) {
    const found = draftAt(["up", "x-axis"], find, [...place]);
    expect(found?.kind).toBe("angle");
    const span = found && spanOf(found, find);
    expect(span?.size).toBeCloseTo(degrees, 9);
    expect(span?.kind === "angle" && span.lines.filter(Boolean)).toHaveLength(1);
  }
});

test("a distance to an axis is measured from the other one, whichever is picked first", () => {
  for (const picked of [
    ["m", "x-axis"],
    ["x-axis", "m"],
  ]) {
    const found = draftAt(picked, find, [60, 5]);
    expect(found).toMatchObject({ kind: "distance", items: ["m", "x-axis"] });
    expect(found && size(found)).toBe(10);
  }
  expect(size({ kind: "distance", items: ["y-axis", "m"] })).toBe(50);
  expect(size({ kind: "diameter", items: ["m", "y-axis"] })).toBe(100);
  expect(draftAt(["x-axis"], find, [20, 20])).toBeUndefined();
});

test("an angle of a line that hardly leans gets its label beside the line", () => {
  const nearly = finder(sketchForTest({ a: [100, 50], b: [140, 51] }, [line("l1", "a", "b")]));
  const span = spanOf({ kind: "angle", items: ["x-axis", "l1"] }, nearly)!;
  expect(span.middle[0]).toBeCloseTo(-1900, 6);
  const [x, y] = placeLabel(span, 0.1, [120, 50], () => false);
  expect(span.middle[0] + x).toBeGreaterThan(90);
  expect(span.middle[0] + x).toBeLessThan(150);
  expect(span.middle[1] + y).toBeGreaterThan(0);
  expect(span.middle[1] + y).toBeLessThan(51);
});
