// @vitest-environment node

import { expect, test } from "vite-plus/test";

import type { AreaShape } from "@/server/messages";
import type { DrawnLine } from "@/sketch/lines";

import { aroundSplit } from "./aroundSplit";

const straight = (id: string, ...points: DrawnLine["points"]): DrawnLine => ({
  id,
  points,
  isConstruction: false,
});
const area = (around: string[], ...outline: [number, number][]): AreaShape => ({
  around,
  size: 1,
  outlines: [outline],
  is_in_whole: false,
});

/** A long base line, crossed by two others at x = 0 and x = 20, with a lid on top. */
const lines = [
  straight("l1", [-30, 0], [60, 0]),
  straight("l2", [0, 30], [0, -10]),
  straight("l3", [20, -10], [20, 30]),
  straight("l4", [-30, 20], [60, 20]),
];
const box = ["l1", "l3", "-l4", "l2"];
// The engine can start the outline at another corner than the name.
const areas = [area(box, [20, 0], [20, 20], [0, 20], [0, 0])];
const at = (x: number) => (x + 30) / 90;

test.each([
  ["after the area", 50, ["l1", "l3", "-l4", "l2"]],
  ["before it", -20, ["l5", "l3", "-l4", "l2"]],
  ["in the middle of it", 10, ["l1", "l5", "l3", "-l4", "l2"]],
])("a point %s", (_, x, name) => {
  expect(aroundSplit("l1", "l5", at(x), areas, lines)(box)).toEqual(name);
});

test("a line that the area is on the other side of", () => {
  const split = aroundSplit("l4", "l5", at(10), areas, lines);
  expect(split(box)).toEqual(["l1", "l3", "-l5", "-l4", "l2"]);
});

test("an area that meets the line twice has the right half in each place", () => {
  const around = ["l1", "a", "b", "c", "l1", "d", "e", "f"];
  const outline: [number, number][] = [
    [0, 0],
    [10, 0],
    [10, 5],
    [40, 5],
    [40, 0],
    [50, 0],
    [50, 20],
    [0, 20],
  ];
  const all = [
    straight("l1", [0, 0], [50, 0]),
    straight("a", [10, 0], [10, 5]),
    straight("b", [10, 5], [40, 5]),
    straight("c", [40, 5], [40, 0]),
    straight("d", [50, 0], [50, 20]),
    straight("e", [50, 20], [0, 20]),
    straight("f", [0, 20], [0, 0]),
  ];
  expect(aroundSplit("l1", "l9", 0.5, [area(around, ...outline)], all)(around)).toEqual([
    "l1",
    "a",
    "b",
    "c",
    "l9",
    "d",
    "e",
    "f",
  ]);
});

test("without the engine's areas, both halves count", () => {
  expect(aroundSplit("l1", "l5", 0.5, [], lines)(box)).toEqual(["l1", "l5", "l3", "-l4", "l2"]);
});
