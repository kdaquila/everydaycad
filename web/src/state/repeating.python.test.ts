// @vitest-environment node
// The page and the engine each work out what an array repeats and what its copies are called.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import type { Array1, EcadDocument, PartPlace, Sketch, Step } from "@/format";
import type { Places } from "@/move/state";

import { itemIds } from "./edits";
import {
  closure,
  isArray,
  isRepeating,
  loosePoints,
  originalsOf,
  placedIn,
  renamedOn,
  spread,
} from "./repeating";

const script = `
import json, sys
from everydaycad.format_types import EcadDocument, PartPlace
from everydaycad import repeating
from everydaycad.placing import Placing

given = json.load(sys.stdin)
home = lambda: EcadDocument.model_validate(given["document"])
document = home()
steps = {step.id: step for step in document.steps}
places = []
for asked in given["places"]:
    moved = home()
    repeating.place_parts(moved, {
        id: Placing.of(PartPlace.model_validate(place) if place else None)
        for id, place in asked.items()
    })
    places.append({
        part.id: part.place.model_dump(exclude_none=True) if part.place else None
        for part in moved.parts
    })
arrays = [step for step in document.steps if step.kind in ("array", "mirror")]
print(json.dumps({
    "names": [repeating.renamed(name, set(given["inside"]), "row", "3") for name in given["names"]],
    "spread": repeating.spread(given["edges"], [tuple(it) for it in given["arrays"]]),
    "closures": {it.id: sorted(repeating.closure(steps, it)) for it in arrays},
    "originals": {it.id: repeating.originals(document, it) for it in arrays if it.kind == "array" and it.part is None},
    "loose": repeating.loose_points(steps["spots"]),
    "places": places,
}))
`;

const line = { kind: "line", count: 3, axis: "X", distance: 20 } as const;
const array = (id: string, more: Partial<Array1>): Array1 => ({
  id,
  name: id,
  kind: "array",
  shape: line,
  ...more,
});
const copy = (id: string, original: string, from: string, number: number | string): Step => ({
  id,
  name: id,
  kind: "insert",
  part: id,
  original,
  array: from,
  number,
});
const spots: Sketch = {
  id: "spots",
  name: "Spots",
  kind: "sketch",
  on: "XY",
  points: ["p1", "p2", "p3", "p4", "p5"].map((id, at) => ({ id, at: [at, 0] })),
  shapes: [
    { id: "l1", kind: "line", start: "p2", end: "p4" },
    { id: "o1", name: "p5", kind: "circle", center: "p1", radius: 2 },
  ],
  constraints: [],
  dimensions: [],
};
const turned: PartPlace = { moved: [1, 2, 3], turned: { around: [0, 0, 1], angle: 90 } };
const document: EcadDocument = {
  id: "d",
  name: "D",
  parts: [
    { id: "bolt", name: "Bolt", place: turned },
    { id: "bolt-2", name: "Bolt 2", place: turned },
    { id: "bolt-3", name: "Bolt 3", place: { moved: [9, 0, 0] } },
    { id: "nut", name: "Nut" },
    { id: "bolt-2-2", name: "Bolt 2 2", place: turned },
  ],
  steps: [
    spots,
    array("inner", { part: "nut", repeats: ["peg"] }),
    array("outer", { part: "nut", repeats: ["inner", "hole"] }),
    array("row", { parts: ["bolt"] }),
    copy("bolt-2", "bolt", "row", 2),
    copy("bolt-3", "bolt", "row", 3),
    array("grid", { repeats: ["row"], parts: ["nut"] }),
    copy("bolt-2-2", "bolt-2", "grid", 2),
    { id: "flip", name: "flip", kind: "mirror", part: "nut", across: "YZ", repeats: ["inner"] },
    array("again", { part: "nut", repeats: ["flip"] }),
    {
      id: "join",
      name: "join",
      kind: "combine",
      part: "nut",
      operation: "join",
      others: [{ part: "bolt" }],
    },
    { id: "whole", name: "whole", kind: "mirror", part: "nut", across: "YZ" },
  ],
  joints: [],
};
const PLACES: Places[] = [
  { bolt: { moved: [5, 0, 0] } },
  { bolt: undefined },
  {
    bolt: { moved: [0, 0, 7], turned: { around: [1, 0, 0], angle: 30 } },
    "bolt-2": { moved: [1, 1, 1] },
  },
  { "bolt-3": { moved: [4, 4, 4] } },
  { nut: { moved: [2, 2, 2] } },
  { bolt: turned },
];
const NAMES = [
  "peg/top",
  "plate/top",
  "peg/o1 & peg/top",
  "peg/o1 & plate/top",
  "plate/l1 & plate/top",
  "peg/l1 & peg/l2 & plate/top",
  "soft/side(peg/o1+peg/top)",
  "soft/side(plate/l1+plate/top)",
  "soft/corner(peg/l1+peg/l2+plate/top) & plate/top",
  "peg/p1(s2) & peg/end",
  "inner/2(peg/top)",
  "other/2(peg/top)",
  "peg/l1 & row/2(peg/l3)",
  "peg/l1 & other/2(peg/l3)",
  "peg/l1 & other/2(rib/l3)",
  "weld/from(peg/top)",
  "peg/l1[2] & plate/top",
  "peg/top [2]",
  "bolt-2/peg/top",
  "peg/again/top",
  "peg/again/l1 & plate/top",
  "XY",
];

/** Without the last digits, and without what says that nothing is there. */
const inShort = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value ?? null), (_, each: unknown) =>
    typeof each === "number" ? Number(each.toFixed(7)) + 0 : each,
  );

test("the page and the engine agree about what arrays repeat, and the names on copies", () => {
  const inside = ["peg", "inner"];
  const edges = ["peg/o1 & peg/top", "plate/l1 & plate/top"];
  const arrays = [
    { id: "inner", inside: ["peg"], copies: ["2", "3"] },
    { id: "spots-row", inside: ["peg", "inner"], copies: ["p2", "p10"] },
  ];
  const asked = {
    document,
    places: PLACES.map((places) =>
      Object.fromEntries(Object.entries(places).map(([id, place]) => [id, place ?? null])),
    ),
    names: NAMES,
    inside,
    edges,
    arrays: arrays.map((each) => [each.id, each.inside, each.copies]),
  };
  const output = execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", script], {
    cwd: path.resolve(import.meta.dirname, "../../../engine"),
    input: JSON.stringify(asked),
    encoding: "utf8",
  });
  const all = document.steps.filter(isRepeating);
  const spreading = arrays.map((each) => ({ ...each, inside: new Set(each.inside) }));
  const ours = {
    names: NAMES.map((name) => renamedOn(name, new Set(inside), "row", "3") ?? null),
    spread: Object.fromEntries(spread(edges, spreading)),
    closures: Object.fromEntries(
      all.map((each) => [each.id, [...closure(document.steps, each)].toSorted()]),
    ),
    originals: Object.fromEntries(
      all
        .filter(isArray)
        .flatMap((each) => (each.part ? [] : [[each.id, originalsOf(document, each)]])),
    ),
    loose: loosePoints(spots),
    places: PLACES.map((places) =>
      Object.fromEntries(
        placedIn(document, places).parts.map(({ id, place }) => [id, place ?? null]),
      ),
    ),
  };
  expect(inShort(ours)).toEqual(inShort(JSON.parse(output)));
  // The two could still be wrong in the same way.
  expect(ours.names.slice(0, 4)).toEqual([
    "row/3(peg/top)",
    null,
    "row/3(peg/o1) & row/3(peg/top)",
    "row/3(peg/o1) & plate/top",
  ]);
  expect(Object.keys(ours.spread)).toHaveLength(1 + 1 + 2 + 6);
  expect(ours.originals).toEqual({
    row: ["bolt"],
    grid: ["bolt", "bolt-2", "bolt-3", "nut"],
  });
  expect(ours.loose).toEqual(["p3", "p5"]);
  expect(ours.closures.again).toEqual(["flip", "inner", "peg"]);
  expect(ours.closures.whole).toEqual(["again", "flip", "inner", "join", "outer"]);
}, 60_000);

test("a new point doesn't get the id of one that an array goes by", () => {
  const dots: Sketch = {
    id: "spots",
    name: "Spots",
    kind: "sketch",
    on: "XY",
    points: [{ id: "p1", at: [0, 0] }],
    shapes: [],
    constraints: [],
    dimensions: [],
  };
  const home: EcadDocument = {
    id: "home",
    name: "Home",
    parts: [],
    joints: [],
    steps: [
      dots,
      array("row", {
        parts: ["bolt"],
        shape: { kind: "points", sketch: "spots", first: "p2" },
        skip: ["p3"],
      }),
      copy("bolt-2", "bolt", "row", "p4"),
    ],
  };
  const next = itemIds({ version: 1, variables: [], documents: [home] }, dots);

  expect([next("p"), next("p")]).toEqual(["p5", "p6"]);
});
