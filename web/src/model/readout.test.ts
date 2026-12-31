import { expect, test } from "vite-plus/test";

import type { EcadDocument } from "@/format";

import { describe, stepsIn } from "./names";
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
  expect(stepsIn("hole/c1 & plate/top[near plate/l4]")).toEqual(["hole", "plate", "plate"]);
});

const extrude = {
  kind: "extrude",
  part: "plate",
  sketch: "s",
  operation: "add",
  extent: { kind: "distance", distance: 10 },
} as const;

test("an edge says where it is, without what tells it apart from others", () => {
  const document: EcadDocument = {
    id: "d",
    name: "D",
    parts: [{ id: "plate", name: "Base plate" }],
    steps: [
      { ...extrude, id: "plate", name: "Slab" },
      { ...extrude, id: "hole", name: "Hole", operation: "cut" },
      {
        id: "rim",
        name: "Rim",
        kind: "fillet",
        part: "plate",
        groups: [{ edges: [""], radius: 1 }],
      },
    ],
    joints: [],
  };
  const words = (name: string) => describe({ kind: "edge", part: "plate", name }, document);
  expect(words("plate/l1 & plate/top")).toBe("Top of Slab");
  expect(words("plate/l1 & plate/l2")).toBe("Edge of Slab");
  expect(words("plate/p1(w1)")).toBe("Corner of Slab");
  expect(words("hole/c1(w1) & hole/ledge(w1)")).toBe("Ledge of Hole");
  expect(words("hole/o1 & plate/top (1 of 2)")).toBe("Between Hole and Slab");
  expect(words("plate/o1 & plate/top[from hole/l1, to hole/l5, along x and -y]")).toBe(
    "Top of Slab",
  );
  // What is in brackets can have edges in it too, and each side can have its own.
  expect(words("rim/side(hole/o1 & plate/top) & plate/l1[near rim/side(a & b)]")).toBe(
    "Between Rim and Slab",
  );
  expect(words("plate/top[near plate/l4] & hole/o1[near plate/l1]")).toBe("Between Slab and Hole");
});

test("what only an open panel shows so far has words too", () => {
  const document: EcadDocument = { id: "d", name: "D", parts: [], steps: [], joints: [] };
  const words = (kind: "face" | "edge" | "corner" | "part", name: string) =>
    describe({ kind, part: "extrude-1", name }, document);
  expect(words("face", "extrude-1/top")).toBe("Top");
  expect(words("edge", "extrude-1/l1 & extrude-1/top")).toBe("Edge");
  expect(words("corner", "extrude-1/l1 & extrude-1/l2 & extrude-1/top")).toBe("Corner");
  expect(words("part", "")).toBe("New part");
  expect(words("face", "array-1/2(extrude-1/top)")).toBe("Top, on a copy");
});
