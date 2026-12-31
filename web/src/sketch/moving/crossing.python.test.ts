// @vitest-environment node
// What the page shades and picks has to be the areas that the engine finds, where a curve crosses a line.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { beforeAll, expect, test } from "vite-plus/test";

import { areasOf } from "@/area/areas";
import { areaSeenAt } from "@/area/drawn";
import type { Position, Sketch } from "@/format";
import type { AreaShape } from "@/server/messages";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { fileWith, line, sketchForTest } from "@/sketch/tools/editing/sketchForTest";

import { closedShapes, cutApart, fillings, middleAt } from "./closed";

const curve = (id: string, start: string, end: string, out: Position, back: Position) =>
  ({ id, kind: "curve", start, end, start_handle: out, end_handle: back }) as const;

/** A curve like an S, across the straight line between its ends. */
const once = sketchForTest({ p1: [0, 0], p2: [40, 0] }, [
  line("l1", "p1", "p2"),
  curve("s1", "p1", "p2", [10, 20], [-10, -20]),
]);
/** Two of them, one after the other, so it crosses the line in three places. */
const more = sketchForTest({ p1: [0, 0], p2: [40, 1], p3: [80, 0] }, [
  line("l1", "p1", "p3"),
  curve("s1", "p1", "p2", [10, 20], [-10, -20]),
  curve("s2", "p2", "p3", [10, 20], [-10, -20]),
]);
/** One and its mirror image. They cross in the middle of both, at a place that both are drawn through. */
const mirrored = sketchForTest({ p1: [0, 0], p2: [40, 0] }, [
  curve("s1", "p1", "p2", [10, 20], [-10, -20]),
  curve("s2", "p1", "p2", [10, -20], [-10, 20]),
]);

const script = `
import json, sys
from everydaycad.drawing import _areas
from everydaycad.format import EcadFile
from everydaycad.rebuild import rebuild
answers = []
for text in json.load(sys.stdin):
    file = EcadFile.model_validate(text)
    results = rebuild(file).sketches
    answers.append([each.model_dump(exclude_none=True) for each in _areas(results["sketch-1"])])
print(json.dumps(answers))
`;

let found: AreaShape[][];
beforeAll(() => {
  const answer = execFileSync("uv", ["run", "python", "-c", script], {
    cwd: path.resolve(import.meta.dirname, "../../../../engine"),
    encoding: "utf8",
    input: JSON.stringify([once, more, mirrored].map(fileWith)),
  });
  found = JSON.parse(answer);
}, 60_000);

function show(sketch: Sketch, areas: AreaShape[]) {
  const file = fileWith(sketch);
  useServer.setState({ file });
  const plane = { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] } as const;
  const points = Object.fromEntries(sketch.points.map(({ id, at }) => [id, at]));
  const shape = { id: sketch.id, plane, points, radii: {}, areas, outline: [], outside: {} };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- It has all that is asked for here.
  useBuilt.setState({ file, sketches: new Map([[sketch.id, shape as never]]) });
}

const sizeOf = (outline: Position[]) =>
  Math.abs(
    outline.reduce((sum, [x, y], index) => {
      const [u, v] = outline.at(index - 1)!;
      return sum + (u * y - v * x) / 2;
    }, 0),
  );

test("a curve that crosses the line between its ends has an area on either side", () => {
  show(once, found[0]!);
  expect(closedShapes(once)).toEqual([]);
  const sizes = fillings(once, false).map(({ outline }) => sizeOf(outline));
  expect(sizes.map(Math.round)).toEqual([75, 75]);
  const [left, right] = [
    areaSeenAt(once.id, [10, 3], undefined),
    areaSeenAt(once.id, [30, -3], undefined),
  ];
  expect(new Set([left, right])).toEqual(new Set(areasOf(once.id)));
  expect(areaSeenAt(once.id, [25, 2], undefined)).toBeUndefined(); // That was shaded once.
  expect(middleAt(once, [10, 3])?.toSorted()).toEqual(["l1", "s1"]);
  expect(middleAt(once, [25, 2])).toBeUndefined();
});

test("one that crosses it in three places has four", () => {
  show(more, found[1]!);
  expect(closedShapes(more)).toEqual([]);
  const filled = fillings(more, false);
  expect(filled).toHaveLength(4);
  const all = found[1]!.reduce((sum, { size }) => sum + size, 0);
  expect(filled.reduce((sum, { outline }) => sum + sizeOf(outline), 0)).toBeCloseTo(all, 0);
  const spots: Position[] = [
    [10, 3],
    [30, -3],
    [50, 5],
    [72, -2],
  ];
  expect(new Set(spots.map((spot) => areaSeenAt(more.id, spot, undefined))).size).toBe(4);
});

test("a loop that doesn't cross itself is still one shape", () => {
  const bow = sketchForTest({ p1: [0, 0], p2: [40, 0] }, [
    line("l1", "p1", "p2"),
    curve("s1", "p1", "p2", [10, 20], [-10, 20]),
  ]);
  expect(closedShapes(bow).map(({ ids }) => ids)).toEqual([["l1", "s1"]]);
});

const inOrder = (filled: ReturnType<typeof fillings>) =>
  filled.map(({ outline }) => sizeOf(outline)).toSorted((a, b) => a - b);

test("while it is dragged, the page fills the same areas itself", () => {
  show(once, found[0]!);
  const sizes = fillings(once, true).map(({ outline }) => sizeOf(outline));
  expect(sizes.map(Math.round)).toEqual([75, 75]);
  show(more, found[1]!);
  const [moving, still] = [true, false].map((isMoving) => inOrder(fillings(more, isMoving)));
  expect(moving).toHaveLength(4);
  moving!.forEach((size, index) => expect(size).toBeCloseTo(still![index]!, 0));
});

test("a star is cut into what is around it and its middle, which it goes around twice", () => {
  const star = [0, 2, 4, 1, 3].map((tip): Position => {
    const angle = (tip * 2 * Math.PI) / 5;
    return [Math.cos(angle), Math.sin(angle)];
  });
  const corners = cutApart(star).map(({ length }) => length);
  expect(corners.toSorted((a, b) => a - b)).toEqual([5, 10]);
});

test("two curves that cross in the middle of both have an area on either side", () => {
  show(mirrored, found[2]!);
  expect(closedShapes(mirrored)).toEqual([]);
  for (const isMoving of [false, true]) {
    const sizes = fillings(mirrored, isMoving).map(({ outline }) => sizeOf(outline));
    expect(sizes.map(Math.round)).toEqual([150, 150]);
  }
});

test("while the engine is still at it, a loop that crosses itself stays shaded", () => {
  show(once, found[0]!);
  const longer = { ...once, points: once.points.map((point) => ({ ...point })) };
  longer.points[1]!.at = [50, 0];
  useServer.setState({ file: fileWith(longer) });
  expect(fillings(longer, false)).toHaveLength(2);
  expect(middleAt(longer, [10, 3])?.toSorted()).toEqual(["l1", "s1"]);
});

test("a circle in one of its areas isn't filled once more", () => {
  const holed = sketchForTest({ p1: [0, 0], p2: [40, 0], p3: [10, 3] }, [
    line("l1", "p1", "p2"),
    curve("s1", "p1", "p2", [10, 20], [-10, -20]),
    { id: "c1", kind: "circle", center: "p3", radius: 1 },
  ]);
  expect(closedShapes(holed)).toHaveLength(1);
  expect(fillings(holed, true).map(({ ids }) => ids)).toEqual([
    ["l1", "s1"],
    ["l1", "s1"],
  ]);
});
