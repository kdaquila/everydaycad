import { expect, test } from "vite-plus/test";

import type { EcadDocument } from "@/format";

import { describe, describeEdge, shortName, stepsIn } from "./names";
import { factsOf, pairOf, show } from "./readout";
import type { Picked } from "./selection";
import { solidForTest } from "./solidForTest";

const solid = solidForTest();
const solids = [solid];
const face: Picked = { kind: "face", part: "plate", name: "plate/top" };
const bottom: Picked = { ...face, name: "plate/bottom" };
const edge: Picked = { kind: "edge", part: "plate", name: "plate/l1 & plate/top" };
const corner: Picked = { kind: "corner", part: "plate", name: "plate/l1 & plate/l2 & plate/top" };

const said = (selected: Picked[], ...rest: [Parameters<typeof factsOf>[2]?]) =>
  factsOf(selected, solids, ...rest).map((fact) => `${fact.label} ${show(fact)}`);

test("one thing says what it measures", () => {
  expect(said([])).toEqual([]);
  expect(said([face])).toEqual(["Area 100"]);
  expect(said([edge])).toEqual(["Length 10"]);
  expect(said([corner])).toEqual(["X 10", "Y 0", "Z 10"]);
  expect(said([{ kind: "part", part: "plate", name: "" }])).toEqual(["Volume 1"]);
});

const round = (closed: boolean) => {
  const edges = [{ ...solid.edges[0]!, radius: 3, closed }];
  return factsOf([edge], [{ ...solid, edges }])[0];
};

test("a whole circle has a diameter, and part of one a radius", () => {
  expect(round(true)).toMatchObject({ label: "Diameter", value: 6 });
  expect(round(false)).toMatchObject({ label: "Radius", value: 3 });
});

test("two things have a distance, and more of them a total", () => {
  const gap = { kind: "measured", reply_to: 1, distance: 10 } as const;
  expect(said([face, bottom], gap)).toEqual(["Distance 10", "Total area 200"]);
  expect(said([edge, edge, edge])).toEqual(["Total length 30"]);
  expect(pairOf([face, bottom])).toEqual([face, bottom]);
  expect(pairOf([face])).toBeUndefined();
  expect(pairOf([face, { kind: "step", part: "plate", name: "plate" }])).toBeUndefined();
});

test("a copied number has no commas in it", () => {
  const fact = { label: "Area", value: 9600.126, decimals: 2 };
  expect([show(fact), show(fact, false)]).toEqual(["9,600.13", "9600.13"]);
});

test("names are put in plain words", () => {
  const extrude = {
    kind: "extrude",
    part: "plate",
    sketch: "s",
    operation: "add",
    extent: { kind: "distance", distance: 10 },
  } as const;
  const document: EcadDocument = {
    id: "d",
    name: "D",
    parts: [{ id: "plate", name: "Base plate" }],
    steps: [
      {
        id: "s",
        name: "Outline",
        kind: "sketch",
        on: "XY",
        points: [],
        shapes: [{ id: "l1", name: "felt seat", kind: "line", start: "p1", end: "p2" }],
        constraints: [],
        dimensions: [],
      },
      { ...extrude, id: "plate", name: "Slab" },
      { ...extrude, id: "hole", name: "Hole", operation: "cut" },
    ],
    joints: [],
  };
  const words = (thing: Picked) => describe(thing, document);
  expect(words(face)).toBe("Top of Slab");
  expect(words({ ...face, name: "plate/top[near plate/l4]" })).toBe("Top of Slab");
  expect(words({ ...face, name: "hole/c1" })).toBe("Wall of Hole");
  expect(words({ ...face, name: "plate/l1[near hole/c1]" })).toBe("felt seat of Slab");
  expect(words({ ...face, name: "plate/l1 (1 of 2)" })).toBe("felt seat of Slab");
  expect(words({ ...face, name: "hole/c1(w1)" })).toBe("Wall of Hole");
  expect(words({ ...face, name: "plate/l1(back)" })).toBe("felt seat of Slab");
  expect(words({ ...face, name: "hole/ledge(w1)[near hole/c1]" })).toBe("Ledge of Hole");
  expect(describeEdge("hole/c1(w1) & hole/ledge(w1)", document)).toBe("Ledge of Hole");
  expect(describeEdge("plate/p1(w1)", document)).toBe("Corner of Slab");
  expect(words(edge)).toBe("Edge of Base plate");
  expect(stepsIn("hole/c1 & plate/top[near plate/l4]")).toEqual(["hole", "plate", "plate"]);
});

test("a name that says where an edge starts and ends is shown without that", () => {
  const name = "bar/o1 & bar/top[from cut/l1, to cut/l5, along x and -y]";
  expect(shortName(name)).toBe("bar/o1 & bar/top, along x and −y");
  const near = "plate/top & housing/o1[near plate/top[near plate/l4]]";
  expect(shortName(near)).toBe(near);
});
