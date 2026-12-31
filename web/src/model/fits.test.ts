// @vitest-environment node

import { expect, test } from "vite-plus/test";

import { fits, fitting, fittingOnCopy } from "./fits";
import { solidForTest } from "./solidForTest";

test("what tells a split edge apart has to be true for one of its pieces", () => {
  const { faces, edges } = solidForTest();
  const [TOP, BOTTOM, L1, L2] = [0, 1, 2, 3];
  const edge = { ...edges[0]!, faces: [TOP, L1], beside: [BOTTOM, L2] };
  const split = { ...edge, pieces: [[BOTTOM], [L2]] };
  const name = "plate/l1 & plate/top";
  for (const near of ["", "[near plate/bottom]", "[near plate/l2]"]) {
    expect(fits(name + near, split, faces)).toBe(true);
  }
  // This is another edge, which touches both.
  const both = `${name}[near plate/bottom, plate/l2]`;
  expect(fits(both, edge, faces)).toBe(true);
  expect(fits(both, split, faces)).toBe(false);
});

test("a name on the original stands for every piece of it on a copy", () => {
  const { faces, edges } = solidForTest();
  const [TOP, BOTTOM, L1, L2] = [0, 1, 2, 3];
  const name = "plate/l1 & plate/top";
  const [one, two] = [BOTTOM, L2].map((beside) => ({
    ...edges[0]!,
    faces: [TOP, L1],
    beside: [beside],
  }));
  expect(fitting(name, [one!, two!], faces)).toEqual([one, two]);
  expect(fitting(`${name}[near plate/l2]`, [one!, two!], faces)).toEqual([two]);
  // What tells it apart on the original isn't there, so it has to be the only one.
  const gone = `${name}[near other/l9]`;
  expect(fitting(gone, [one!], faces)).toEqual([one]);
  expect(fitting(gone, [one!, two!], faces)).toEqual([]);
});

test("a line that no longer crosses the axis of a revolve has only one side", () => {
  const { faces, edges } = solidForTest();
  const named = (...names: string[][]) =>
    faces.map((face, place) => ({ ...face, names: names[place] ?? face.names }));
  const edge = { ...edges[0]!, faces: [0, 1] };
  const crossing = named(["knob/l1(start)", "knob/l1"], ["knob/l2"], ["knob/l1(end)", "knob/l1"]);
  expect(crossing.map((face) => fits("knob/l1(end)", face, crossing)).indexOf(true)).toBe(2);
  expect(fits("knob/l1(end) & knob/l2", edge, crossing)).toBe(false);
  const half = named(["knob/l1"], ["knob/l2"]);
  expect(fits("knob/l1(end)", half[0]!, half)).toBe(true);
  expect(fits("knob/l1(end) & knob/l2", edge, half)).toBe(true);
  // The line still crosses it, but that side is cut away.
  const cut = named(["knob/l1(start)", "knob/l1"], ["knob/l2"]);
  expect(cut.some((face) => fits("knob/l1(end)", face, cut))).toBe(false);
});

/** Two edges between the same faces, which go opposite ways. */
function twoEnds() {
  const { faces, edges } = solidForTest();
  const [TOP, BOTTOM, L1, L2] = [0, 1, 2, 3];
  const edge = { ...edges[0]!, faces: [TOP, L1], beside: [BOTTOM, L2] };
  const one = { ...edge, run: { start: [BOTTOM], end: [L2], way: [0.6, 0.8, 0] as Place } };
  const two = { ...edge, run: { start: [L2], end: [BOTTOM], way: [-0.6, -0.8, 0] as Place } };
  return { faces, one, two };
}
type Place = [number, number, number];

const goingAlongX = (start: string, end: string) =>
  `plate/top & plate/l1[from ${start}, to ${end}, along x]`;

test("where an edge starts and ends has to be true, and which way it goes too", () => {
  const { faces, one, two } = twoEnds();
  const ends = "from plate/bottom, to plate/l2";
  const name = `plate/top & plate/l1[${ends}, along x and y]`;
  expect(fitting(name, [one, two], faces)).toEqual([one]);
  // The other face is on the left here, so this is the way back.
  expect(fitting(`plate/l1 & plate/top[${ends}, along x and y]`, [one, two], faces)).toEqual([two]);
  for (const wrong of ["-x and -y", "-y", "z", "x and -y"])
    expect(fits(`plate/top & plate/l1[${ends}, along ${wrong}]`, one, faces)).toBe(false);
  const { run: _, ...closed } = one;
  expect(fits(name, closed, faces)).toBe(false);
});

test("on a copy, an edge can be split, or end at a face that isn't copied", () => {
  const { faces, one, two } = twoEnds();
  const name = goingAlongX("plate/bottom", "plate/l2");
  const both = [one, two];
  const copied = goingAlongX("a/bottom", "a/l2");
  expect(fittingOnCopy(name, copied, both, faces)).toEqual([one]);
  // Something cuts it in two, so each piece has only one of its ends.
  const start = { ...one, run: { ...one.run, end: [4] } };
  const end = { ...one, run: { ...one.run, start: [4] } };
  expect(fittingOnCopy(name, copied, [start, two, end], faces)).toEqual([start, end]);
  // With other faces at both ends, it is only sure if those aren't copied.
  const other = goingAlongX("plate/l3", "plate/l4");
  expect(fittingOnCopy(other, other, both, faces)).toEqual([one]);
  expect(fittingOnCopy(other, copied, both, faces)).toEqual([]);
});
