// @vitest-environment node

import { expect, test } from "vite-plus/test";

import type { Position, Sketch } from "@/format";
import { itemIds } from "@/state/edits";

import { Draft } from "../shapes/draft";
import { addPolygon, addSlot } from "../shapes/shapes";
import {
  bendOrStraighten,
  dissolve,
  remove,
  rulesLost,
  setType,
  split,
  whereShown,
  whyNotBend,
  whyNotSplit,
  whyNotType,
} from "./reshape";
import { fileWith, line, placesOf, sketchForTest } from "./sketchForTest";

/* Editing what the Polygon and Slot tools draw. Both have to stay in shape, or stop being one. */

function drawn(add: (draft: Draft) => boolean) {
  const empty = sketchForTest({}, []);
  const draft = new Draft(empty, itemIds(fileWith(empty), empty));
  add(draft);
  return draft.sketch;
}
/** Its center is p1, its corners are p2 to p7, and its sides l1 to l6. */
const hexagon = drawn((draft) => addPolygon(draft, [{ at: [50, 50] }, { at: [70, 50] }], 6));
/** Its round ends are a1 and a2, around p2 and p1, and its sides l1 and l2. */
const slot = drawn((draft) => addSlot(draft, [{ at: [0, 0] }, { at: [40, 0] }, { at: [0, 10] }]));
const SIDES = ["l1", "l2", "l3", "l4", "l5", "l6"];
const kinds = (sketch: Sketch) => sketch.constraints.map(({ kind }) => kind);

test("a polygon is only lines once a side or corner is deleted", () => {
  const without = remove(hexagon, ["l2"]);
  expect(without.shapes).toHaveLength(5);
  expect(kinds(without)).toEqual([]);
  expect(without.points.map(({ id }) => id)).toContain("p1");
  expect(rulesLost(hexagon, without).constraints).toEqual(["c1"]);

  expect(kinds(remove(hexagon, ["p3"]))).toEqual([]);
  const closed = dissolve(hexagon, placesOf(hexagon), "p3");
  if (typeof closed === "string") throw new Error(closed);
  expect(closed.shapes).toHaveLength(5);
  expect(kinds(closed)).toEqual([]);
});

test("deleting the center of a polygon only drops the center", () => {
  const dissolved = dissolve(hexagon, placesOf(hexagon), "p1");
  for (const without of [remove(hexagon, ["p1"]), dissolved]) {
    if (typeof without === "string") throw new Error(without);
    expect(without.shapes).toEqual(hexagon.shapes);
    expect(without.constraints).toEqual([{ id: "c1", kind: "polygon", items: SIDES }]);
    expect(rulesLost(hexagon, without).constraints).toEqual([]);
  }
});

test("the center goes with the whole polygon, and stays while the polygon needs it", () => {
  expect(remove(hexagon, SIDES)).toMatchObject({ points: [], shapes: [], constraints: [] });
  const circle: Sketch["shapes"][number] = { id: "o1", kind: "circle", center: "p1", radius: 3 };
  const nut = { ...hexagon, shapes: [...hexagon.shapes, circle] };
  expect(remove(nut, ["o1"])).toEqual(hexagon);
  expect(remove(nut, SIDES).points.map(({ id }) => id)).toEqual(["p1"]);
});

test("a side of a polygon can be split or bent, and then it is no polygon any more", () => {
  const places = placesOf(hexagon);
  expect(whyNotSplit(hexagon, "l1")).toBeUndefined();
  expect(whyNotBend(hexagon, "l1")).toBeUndefined();
  expect(whyNotType(hexagon, "p2", "smooth")).toBeUndefined();
  const halves = split(fileWith(hexagon), hexagon, places, "l1", 0.5)?.sketch;
  const results = [
    halves!,
    bendOrStraighten(hexagon, places, "l1"),
    setType(hexagon, places, "p2", "smooth"),
    setType(hexagon, places, "p2", "automatic"),
  ];
  for (const next of results) expect(kinds(next)).toEqual([]);
});

test("something else that holds a side of a polygon still stands in the way", () => {
  const constraints: Sketch["constraints"] = [
    ...hexagon.constraints,
    { id: "c9", kind: "equal", items: ["l1", "l9"] },
  ];
  const other = [...hexagon.shapes, line("l9", "p2", "p1")];
  const held = { ...hexagon, constraints, shapes: other };
  expect(whyNotSplit(held, "l1")).toBeDefined();
  expect(whyNotBend(held, "l1")).toBeDefined();
  expect(split(fileWith(held), held, placesOf(held), "l1", 0.5)).toBeUndefined();
});

test("only what a lost constraint held in place is written down where it is shown", () => {
  const draft = new Draft(hexagon, itemIds(fileWith(hexagon), hexagon));
  addPolygon(draft, [{ at: [90, 50] }, { at: [99, 50] }], 3);
  const both = draft.sketch;
  const points = new Map(both.points.map(({ id, at: [x, y] }) => [id, [x, y + 1] as Position]));
  const next = whereShown(both, { points, radii: new Map() }, ["c1"]);
  const moved = next.points.filter((point, index) => point !== both.points[index]);
  expect(moved.map(({ id }) => id)).toEqual(hexagon.points.map(({ id }) => id));
});

test("deleting a piece of a slot takes along what tied it to the rest", () => {
  expect(kinds(remove(slot, ["l1"]))).toEqual(["tangent", "tangent", "equal"]);
  expect(kinds(remove(slot, ["a1"]))).toEqual(["tangent", "tangent"]);
  expect(remove(slot, ["l1", "l2", "a1", "a2"])).toMatchObject({ points: [], constraints: [] });
});
