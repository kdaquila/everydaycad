// @vitest-environment node
// Makes the same changes with the Python API, and compares the files.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import type { EcadFile, Position, Sketch } from "../format";
import { conicAt, rhoThrough } from "../sketch/conic";
import { type Corner, Draft } from "../sketch/tools/shapes/draft";
import * as shapes from "../sketch/tools/shapes/shapes";
import { type From, type Landing, place } from "../sketch/tools/editing/penPath";
import { keepMirrored, leading, withMirrored } from "../sketch/mirroring";
import { withProjected } from "../sketch/projecting";
import type { OutsideShape } from "../server/messages";
import { turnAlong, withCopy, withFix } from "../sketch/moving/pieces";
import { aroundSplit } from "../sketch/tools/editing/aroundSplit";
import * as reshape from "../sketch/tools/editing/reshape";
import { endsAt, handleAt, plus } from "../sketch/handles";
import * as edits from "./edits";
import * as materials from "./materials";
import { drawingsIn, letGo, type Linework, withLines } from "./linework";
import { carryOut, carryOutCopies, planCopies, planRemoval, settled } from "./removing";

const root = path.resolve(import.meta.dirname, "../../..");
const example = path.join(root, "examples/two-plates.ecad.json");
const plates: EcadFile = JSON.parse(readFileSync(example, "utf8"));
const withoutJoints: EcadFile = {
  ...plates,
  documents: plates.documents.map((document) => ({ ...document, joints: [] })),
};
const [length, pin] = plates.variables;
if (!length || !pin) throw new Error("The example has changed.");

const plateBase = plates.documents[0]?.steps.find((step) => step.id === "base");
if (plateBase?.kind !== "extrude") throw new Error("The example has changed.");

/** The example with everything that a file can leave out and the page has no controls for. */
function withExtras(): EcadFile {
  const file = structuredClone(plates);
  const [document] = file.documents;
  const [sketch, extrude] = document?.steps ?? [];
  if (!document?.parts[0] || sketch?.kind !== "sketch" || extrude?.kind !== "extrude")
    throw new Error("The example has changed.");
  document.parts[0].description = "Birch, along the length";
  if (sketch.shapes[0]) sketch.shapes[0].name = "length";
  extrude.extent = { kind: "distance", distance: 4, back: "length / 30" };
  extrude.keep_lines = true;
  return file;
}
const onPlates = (part: string) => ({
  at: { kind: "center" as const, on: `${part}/top` },
  z: `${part}/top`,
});
const extrasInPython = `
base = model.parts["base"]
base.description = "Birch, along the length"
sketch = model.sketches["base-outline"]
sketch.rename_shape("l1", "length")
model.extrudes["base"].data.extent.back = "length / 30"
model.extrudes["base"].data.keep_lines = True`;

/** A file with a document of this name, twice. The second one needs another id. */
const twice = (name: string) => edits.addDocument(edits.newFile(name), name);
const twiceInPython = (name: string) => `
model = ecad.new(${JSON.stringify(name)})
id = format.new_id(model.file, "document", ${JSON.stringify(name)})
document = model.file.documents[0].model_copy(update={"id": id})
model.file.documents.append(document)`;

/** The example with a shape that is drawn by clicking these places. */
const withShape = (add: (draft: Draft) => boolean) =>
  edits.changeSketch(plates, "base-outline", (sketch) => {
    const draft = new Draft(sketch, edits.itemIds(plates, sketch));
    add(draft);
    return draft.sketch;
  });
/** Python also gives it sizes and a place. Clicking doesn't, so those are taken off. */
const shapeInPython = (call: string, constraints: number) => `
data = model.sketches["base-outline"].data
sizes, ties = len(data.dimensions), len(data.constraints)
model.sketches["base-outline"].${call}
del data.dimensions[sizes:], data.constraints[ties + ${constraints}:]`;
const click = (x: number, y: number): Corner => ({ at: [x, y] });

/** The first sketch with a conic in it, changed like this. */
function withConic(
  edit: (sketch: Sketch, places: ReadonlyMap<string, Position>, file: EcadFile) => Sketch,
) {
  const file = withShape((draft) => {
    const [start, end, corner] = [click(0, 0), click(16, 0), click(3, 12)].map((at) =>
      draft.point(at),
    );
    draft.conic(start!, end!, corner!, 0.7);
    return true;
  });
  return edits.changeSketch(file, "base-outline", (sketch) => {
    const places = new Map(sketch.points.map(({ id, at }) => [id, at]));
    return edit(sketch, places, file);
  });
}
const conicInPython = `${shapeInPython("conic((0, 0), (16, 0), (3, 12), 0.7)", 0)}
`;

/** What the pen draws in a new sketch with these clicks, each going on from the one before. */
function drawn(clicks: Landing[]): EcadFile {
  const file = edits.addSketch(edits.newFile("Pen"), "pen", { name: "Sketch 1", on: "XY" });
  let from: From | undefined;
  return clicks.reduce(
    (now, landing) =>
      edits.changeSketch(now, "sketch-1", (sketch) => {
        const places = new Map(sketch.points.map(({ id, at }) => [id, at]));
        const placed = place(now, sketch, places, from, landing);
        from = { id: placed.id, out: landing.pull };
        return placed.sketch;
      }),
    file,
  );
}

/** The example with one of a kind for each of these places. */
const each = (kind: edits.Marker["kind"], places: edits.Marker["place"][]) =>
  places.reduce(
    (file, where) =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- All are of this kind.
      edits.addMarker(file, "two-plates", { name: "M", kind, place: where } as edits.Placing & {
        name: string;
      }),
    plates,
  );
/** Two curves and a line, in a loop, with a tie and a corner that isn't part of it. */
const withLevelSize = (sketch: Sketch): Sketch => ({
  ...sketch,
  dimensions: [
    ...sketch.dimensions,
    { id: "d9", kind: "horizontal", items: ["p1", "p3"], value: "length", label: [4, 50] },
  ],
});

/** With a formula, a label, and one that is about something else too. */
const labelled: Sketch["dimensions"] = [
  { id: "d1", kind: "distance", items: ["l1"], value: "length / 2", label: [3, -8] },
  { id: "d2", kind: "angle", items: ["l1", "l2"], value: 90, reverse: true, label: [5, 5] },
  { id: "d3", kind: "horizontal", items: ["p1", "p3"], value: 80, label: [0, 9] },
  { id: "d4", kind: "distance", items: ["origin", "p1"], value: 50, label: [1, 2] },
];

const leaf = edits.changeSketch(
  drawn([
    { at: [0, 0] },
    { at: [30, 20], pull: [3, 10] },
    { at: [0, 40] },
    { at: [0, 0], id: "p1" },
  ]),
  "sketch-1",
  (sketch) => ({
    ...sketch,
    points: [...sketch.points, { id: "p4", at: [50, 20] }],
    constraints: [
      { id: "c1", kind: "vertical", items: ["l1"] },
      { id: "c2", kind: "horizontal", items: ["p2", "p4"] },
    ],
  }),
);
const leafInPython = `
from everydaycad import format_types as ft
model.file, _ = format.parse(${JSON.stringify(JSON.stringify(leaf))})
sketch = model.sketches["sketch-1"]
leaf = [shape.id for shape in sketch.data.shapes]`;
const outline = ["l1", "l2", "l3", "l4"];

/** New ids for a bit of everything, as when someone else had the same ones. */
const newIds: edits.NewId[] = (
  [
    ["parts/arm", "arm-2"],
    ["steps/base", "base-2"],
    ["steps/base-outline/points/p1", "p9"],
    ["steps/base-outline/shapes/l1", "l9"],
    ["steps/arm-outline/points/p1", "p8"],
    ["steps/arm-outline/shapes/l2", "l8"],
    ["steps/base-hole-outline/shapes/o1", "o7"],
  ] as const
).map(([where, id]) => ({ where: ["documents", "two-plates", ...where.split("/")], id }));

/** For a part with copies: of its step, of points of its sketch, and of a copy. */
const copiedIds: edits.NewId[] = [
  { where: ["documents", "two-plates", "parts", "base"], id: "slab-9" },
  { where: ["documents", "two-plates", "steps", "base"], id: "base-7" },
  { where: ["documents", "two-plates", "steps", "base-outline", "points", "p1"], id: "p9" },
  { where: ["documents", "two-plates", "steps", "base-outline", "points", "p3"], id: "p8" },
  { where: ["documents", "works", "steps", "base-2"], id: "copy" },
];

/** The example with a plane of the base that the arm uses. */
const withLid = edits.addMarker(plates, "two-plates", {
  kind: "plane",
  name: "Lid",
  part: "base",
  place: { kind: "lean", on: "XY", offset: 9 },
});
const shared = edits.putOn(
  {
    ...withLid,
    // It has to come before what uses it.
    documents: withLid.documents.map((document) => ({
      ...document,
      steps: [...document.steps.slice(-1), ...document.steps.slice(0, -1)],
    })),
  },
  "arm-hole-outline",
  "lid/plane",
);
const sharedInPython = `model.file, _ = format.parse(${JSON.stringify(JSON.stringify(shared))})`;
function removed(asked: { steps?: string[]; parts?: string[] }, withDependents: boolean) {
  const [document] = shared.documents;
  if (!document) throw new Error("The example has changed.");
  return carryOut(shared, "two-plates", planRemoval(document, asked), withDependents);
}

/** The base with two widths, the first of which a sketch still mentions once it is gone. */
const stepped = edits.putOn(
  edits.changeExtrude(plates, "base", {
    ...plateBase,
    widths: [
      { id: "w1", depth: 1, out: "pin / 8" },
      { id: "w2", depth: "length / 100", out: -1, taper: 5 },
    ],
  }),
  "arm-outline",
  "base/ledge(w1)",
);
const steppedInPython = `
base = model.extrudes["base"]
base.widths = [ecad.Width(1, out="pin / 8"), ecad.Width("length / 100", out=-1, taper=5)]
model.sketches["arm-outline"].put_on(base.ledge("w1"))
`;

const widthAfter = (file: EcadFile) => edits.newWidthId(file, file.documents[0]!, []);

/** The example, with a second document that has copies of the base, and one with a copy of those. */
const worked = [
  edits.addInsert(edits.addDocument(edits.addDocument(plates, "Works"), "Yard"), "works", {
    original: "base",
  }),
]
  .map((file) => edits.addInsert(file, "works", { original: "base", place: { moved: [90, 0, 0] } }))
  .map((file) => edits.addInsert(file, "yard", { original: "base-2", name: "Slab" }))
  .map((file) =>
    edits.addRounds(file, "works", {
      name: "Soft",
      part: "base-2",
      kind: "fillet",
      groups: [{ edges: ["base-2/base/p1", "base-2/base/p2"], radius: 1 }],
    }),
  )
  .map((file) =>
    edits.addRounds(file, "yard", {
      name: "Softer",
      part: "slab",
      kind: "chamfer",
      groups: [{ edges: ["slab/base-2/base/p3"], distance: 1 }],
    }),
  )[0]!;
const workedInPython = `
model.add_document("Works")
model.add_document("Yard")
first = model.insert_part("base", document="works")
model.insert_part("base", document="works").move((90, 0, 0))
last = model.insert_part(first, document="yard", name="Slab")
first.fillet(["base-2/base/p1", "base-2/base/p2"], 1, name="Soft")
last.chamfer("slab/base-2/base/p3", 1, name="Softer")
`;
/** The example with copies of the base beside it, a copy of one of those, and a hole in another that is
 * drawn on the base. */
const linked = [plates]
  .map((file) => edits.addInsert(file, "two-plates", { original: "base" }))
  .map((file) =>
    edits.addInsert(file, "two-plates", { original: "base-2", place: { moved: [90, 0, 0] } }),
  )
  .map((file) =>
    edits.addRounds(file, "two-plates", {
      name: "Soft",
      part: "base-2",
      kind: "fillet",
      groups: [{ edges: ["base-2/base/p1"], radius: 1 }],
    }),
  )
  .map((file) =>
    edits.addRounds(file, "two-plates", {
      name: "Softer",
      part: "base-3",
      kind: "chamfer",
      groups: [{ edges: ["base-3/base-2/base/p3"], distance: 1 }],
    }),
  )
  .map((file) =>
    edits.addSketch(file, "two-plates", { name: "Loose", on: "base/top", part: "base-3" }),
  )[0]!;
const linkedInPython = `
first = model.insert_part("base")
last = model.insert_part(first)
last.move((90, 0, 0))
first.fillet("base-2/base/p1", 1, name="Soft")
last.chamfer("base-3/base-2/base/p3", 1, name="Softer")
last.add_sketch("Loose", on="base/top")
`;
function withoutLinked(part: string, withCopies: boolean) {
  const asked = { parts: [part] };
  const next = carryOut(linked, "two-plates", planRemoval(linked.documents[0]!, asked), withCopies);
  return withCopies ? carryOutCopies(next, planCopies(linked, [part], "two-plates", asked)) : next;
}

/** Without the base, and with or without its copies. */
function withoutBase(withCopies: boolean) {
  const removal = planRemoval(worked.documents[0]!, { parts: ["base"] });
  const next = carryOut(worked, "two-plates", removal, withCopies);
  return withCopies ? carryOutCopies(next, planCopies(worked, ["base"])) : next;
}

const drilled = {
  on: "base/top",
  part: "base",
  spots: [
    [10, 20],
    [30, 20.5],
  ] satisfies [number, number][],
  diameter: 5,
  radius: 2.5,
  sketchName: "Bolts outline",
  cutName: "Bolts",
};
/** Python also gives them a place. A click leaves them loose. */
const holeInPython = (given: string) => `
model.parts["base"].hole(${given})
sketch = model.sketches["bolts-outline"].data
sketch.dimensions = [it for it in sketch.dimensions if it.kind == "diameter"]`;

/** The outline of the base, with an area picked beside its lines, and a change to those lines. */
const picked = edits.changeExtrude(plates, "base", {
  ...plateBase,
  areas: edits.toAreas([["l1", "l2", "l3", "l4"]]),
});
const pickedInPython = 'model.extrudes["base"].pick_areas([["l1", "l2", "l3", "l4"]])\n';
function reshaped(
  edit: (sketch: Sketch, places: Map<string, [number, number]>) => Sketch | string,
  follow: (sketch: Sketch) => (around: string[]) => string[],
) {
  let around: ReturnType<typeof follow> | undefined;
  const next = edits.changeSketch(picked, "base-outline", (sketch) => {
    around = follow(sketch);
    const after = edit(sketch, new Map(sketch.points.map(({ id, at }) => [id, [at[0], at[1]]])));
    if (typeof after === "string") throw new Error(after);
    return after;
  });
  if (!around) throw new Error("The example has changed.");
  return edits.followAreas(next, "base-outline", around);
}

/** Something swept along two sides of the outline. */
const along = edits.addExtrude(plates, "two-plates", {
  name: "Sweep 1",
  sketch: "arm-outline",
  part: "base",
  operation: "add",
  path: {
    kind: "along",
    items: [
      { id: "s1", on: "base-outline/l2" },
      { id: "s2", on: "base-outline/l3" },
    ],
  },
});
const alongInPython = `model.parts["base"].sweep(
    model.sketches["arm-outline"], ["base-outline/l2", "base-outline/l3"], name="Sweep 1")
`;
function remade(
  edit: (sketch: Sketch, places: Map<string, [number, number]>) => Sketch | string | undefined,
  how: edits.Remade,
) {
  const next = edits.changeSketch(along, "base-outline", (sketch) => {
    const after = edit(sketch, new Map(sketch.points.map(({ id, at }) => [id, [at[0], at[1]]])));
    if (typeof after !== "object") throw new Error(after);
    return after;
  });
  return edits.followPaths(next, "base-outline", how);
}

/** Matches before, at and after a quarter of a line. */
const matched = edits.loftPart(plates, "two-plates", {
  partName: "Part 1",
  name: "Loft 1",
  sections: [
    { id: "s1", kind: "outline", sketch: "base-outline" },
    { id: "s2", kind: "outline", sketch: "arm-outline" },
  ],
  smooth: false,
  matches: [0.1, 0.25, 0.7].map((part, index) => ({
    id: `m${index + 1}`,
    places: [
      { section: "s1", item: "l2", along: part },
      { section: "s2", item: `p${index + 1}` },
    ],
  })),
});
const matchedInPython = `model.add_part("Part 1").loft(
    [model.sketches["base-outline"], model.sketches["arm-outline"]], name="Loft 1",
    matches=[(("base-outline/l2", along), f"arm-outline/p{n}")
             for n, along in enumerate((0.1, 0.25, 0.7), 1)])
`;

/** Curves with every type of point: beside each other, and beside a line and an arc. */
const wavy = edits.changeSketch(
  edits.addSketch(edits.newFile("Pen"), "pen", { name: "Sketch 1", on: "XY" }),
  "sketch-1",
  (sketch) => ({
    ...sketch,
    points: [
      { id: "p1", at: [0, 0] },
      { id: "p2", at: [30, 0], type: "automatic" },
      { id: "p3", at: [50, 25], type: "automatic" },
      { id: "p4", at: [35, 60], type: "symmetric" },
      { id: "p5", at: [5, 50], type: "smooth" },
      { id: "p6", at: [-10, 30], type: "free" },
      { id: "p7", at: [-10, 10] },
      { id: "p8", at: [0, 10] },
    ],
    shapes: [
      { id: "l1", name: "floor", kind: "line", start: "p1", end: "p2" },
      { id: "s1", kind: "curve", start: "p2", end: "p3" },
      { id: "s2", kind: "curve", start: "p3", end: "p4", end_handle: [9, -3] },
      {
        id: "s3",
        kind: "curve",
        start: "p5",
        end: "p4",
        start_handle: [8, 4],
        end_handle: [-9, 3],
      },
      { id: "s4", kind: "curve", start: "p5", end: "p6", start_handle: [-4, -2] },
      { id: "l2", kind: "line", start: "p7", end: "p6" },
      { id: "a1", kind: "arc", start: "p7", end: "p1", center: "p8" },
    ],
    dimensions: [{ id: "d1", kind: "distance", items: ["l1"], value: 30, label: [2, -7] }],
  }),
);

/** Changes to the lines and curves of a sketch. What the page doesn't allow raises an error. */
function bends(name: string, file: EcadFile): typeof changes {
  const sketch = file.documents[0]?.steps[0];
  if (sketch?.kind !== "sketch") throw new Error("There is no sketch.");
  const places = new Map(sketch.points.map(({ id, at }) => [id, at]));
  const found: typeof changes = {};
  const add = (what: string, next: Sketch | string | undefined, call: string) => {
    const isLeft = !next || typeof next === "string";
    found[`${name}: ${what}`] = [
      isLeft ? file : edits.changeSketch(file, sketch.id, () => next),
      `sketch = model.sketches["sketch-1"]
try:
    sketch.${call}
except ecad.SketchError:
    pass`,
      file,
    ];
  };
  for (const { id } of sketch.points) {
    if (reshape.hasType(sketch, id))
      for (const { type } of reshape.TYPES)
        add(
          `${id} ${type}`,
          reshape.setType(sketch, places, id, type),
          `set_point_type("${id}", "${type}")`,
        );
    const joined = reshape.dissolve(sketch, places, id);
    // Where the page takes the line out too, that is \`remove_items\` in Python.
    if (endsAt(sketch, id).length === 2) add(`no gap at ${id}`, joined, `close_gap("${id}")`);
  }
  for (const shape of sketch.shapes) {
    const { id, kind } = shape;
    add(`${id} as a guide`, reshape.switchConstruction(sketch, [id]), `set_construction("${id}")`);
    if (kind !== "line" && kind !== "curve") continue;
    const call = kind === "line" ? "bend" : "straighten";
    add(`${call} ${id}`, reshape.bendOrStraighten(sketch, places, id), `${call}("${id}")`);
    if (kind === "line") continue;
    const [start, end] = [places.get(shape.start)!, places.get(shape.end)!];
    for (const side of ["start", "end"] as const)
      for (const to of [
        [7, 3],
        [-2, -11],
      ] as const)
        add(
          `the ${side} of ${id} at ${to.join()}`,
          reshape.setHandle(sketch, places, id, side, [...to]),
          `set_handle("${id}", "${side}", (${to.join()}))`,
        );
    for (const t of [0.3, 0.5]) {
      const [b, c] = [
        plus(start, handleAt(sketch, places, { shape, side: "start" })),
        plus(end, handleAt(sketch, places, { shape, side: "end" })),
      ];
      const at = [0, 1].map(
        (axis) =>
          (1 - t) ** 3 * start[axis]! +
          3 * (1 - t) ** 2 * t * b[axis]! +
          3 * (1 - t) * t ** 2 * c[axis]! +
          t ** 3 * end[axis]!,
      );
      const halves = reshape.split(file, sketch, places, id, t);
      add(`${id} in two at ${t}`, halves?.sketch, `split("${id}", (${at.join()}))`);
    }
  }
  return found;
}

/** An edge of each kind as a shape in a sketch, which is seen like this. */
function projected(): typeof changes {
  const seen: Record<string, OutsideShape> = {
    line: {
      points: [
        [1, 2],
        [30.1234567, 4],
      ],
    },
    circle: { points: [[5, 5]], radius: 4 },
    arc: {
      points: [
        [0, 0],
        [10, 0],
        [0, 10],
      ],
      radius: 10,
    },
    curve: {
      points: [
        [0, 0],
        [10, -4],
        [26, -4],
        [30, 5],
      ],
    },
    conic: {
      points: [
        [0, 0],
        [10, 25.1234567],
        [30, 5],
      ],
      rho: 0.41421356237,
    },
    "curve with one handle": {
      points: [
        [0, 0],
        [0, 0],
        [26, -4],
        [30, 5],
      ],
    },
  };
  return Object.fromEntries(
    Object.entries(seen).map(([name, shape]) => [
      `a projected ${name}`,
      [
        edits.changeSketch(
          plates,
          "arm-outline",
          (sketch) => withProjected(plates, sketch, "base/l1 & base/top", shape).sketch,
        ),
        `from everydaycad.outside import Fixed
from everydaycad.projecting import add_projected
sketch = model.sketches["arm-outline"].data
seen = Fixed(${JSON.stringify(shape.points)}, ${shape.radius ?? "None"}, ${shape.rho ?? "None"})
add_projected(sketch, "base/l1 & base/top", seen, format.item_ids(model.file, sketch))`,
      ],
    ]),
  );
}

/** The mirror image of these, and of a handle and a type that are changed on either side after that. */
function mirrors(name: string, file: EcadFile, items: string[], about: string): typeof changes {
  const found: typeof changes = {};
  const [was] = file.documents[0]?.steps ?? [];
  if (was?.kind !== "sketch") throw new Error("There is no sketch.");
  const mirrored = withMirrored(file, was, items, about);
  if (typeof mirrored === "string") throw new Error(mirrored);
  const { sketch, ids } = mirrored;
  const after = edits.changeSketch(file, was.id, () => sketch);
  const add = (what: string, next: Sketch, call: string, start = after) => {
    found[`${name} across ${about}${what}`] = [
      edits.changeSketch(file, was.id, () => next),
      `sketch = model.sketches["sketch-1"]\n${call}`,
      start,
    ];
  };
  // The others go on from what this one shows to be the same in both.
  add("", sketch, `sketch.mirror(${JSON.stringify(items)}, "${about}")`, file);
  const places = new Map(sketch.points.map(({ id, at }) => [id, at]));
  for (const { id, kind, ...shape } of sketch.shapes) {
    if (kind !== "curve" || !("start" in shape)) continue;
    if (![...ids].some((pair) => pair[0] !== pair[1] && pair.includes(id))) continue;
    for (const side of ["start", "end"] as const) {
      const pulled = reshape.setHandle(sketch, places, id, side, [7, 3]);
      const call = `sketch.set_handle("${id}", "${side}", (7, 3))`;
      add(`, the ${side} of ${id}`, keepMirrored(pulled, places, leading(pulled, id, side)), call);
      const point = shape[side];
      const lead = endsAt(sketch, point).map((end) => end.shape.id);
      for (const { type } of reshape.TYPES) {
        const typed = reshape.setType(sketch, places, point, type);
        add(
          `, ${point} ${type}`,
          keepMirrored(typed, places, lead),
          `try:
    sketch.set_point_type("${point}", "${type}")
except ecad.SketchError:
    pass`,
        );
      }
    }
  }
  return found;
}

/** One change after the other. */
const changed = (start: EcadFile, ...changes: ((file: EcadFile) => EcadFile)[]) =>
  changes.reduce((file, change) => change(file), start);

/** What is in a file from another program, and in a newer version of it. */
const redSteel = {
  name: "Red steel",
  realistic: { color: "#ff0000", roughness: 0.32, metallic: 1, opacity: 1 },
};
const kit: edits.FoundSolid[] = [
  { name: "Motor", solid: "Motor", material: null, made: redSteel },
  { name: "Motor", solid: "Motor at 0 0 9", material: "plain", made: null },
  { name: "", solid: "solid", material: null, made: redSteel },
];
const newerKit: edits.FoundSolid[] = [
  { name: "Motor", solid: "Motor", material: "plain", made: null },
  { name: "Rotor", solid: "Rotor", material: "brass", made: null },
  { name: "Arm", solid: "Arm", material: "plain", made: null },
];
const [only] = kit;
if (!only) throw new Error("There is no solid.");
const alone = { ...only, name: "Old name", solid: "Old name" };
const imported = (solids: edits.FoundSolid[]) =>
  edits.addImports(plates, "two-plates", { file: "kit-0a1b2c3d.step", called: "My kit", solids });
const update = (solids: edits.FoundSolid[], newer: edits.FoundSolid[], picks = {}) =>
  edits.updateImports(imported(solids), "two-plates", {
    from: "kit-0a1b2c3d.step",
    file: "kit-4e5f6a7b.step",
    called: "Newer kit",
    solids: newer,
    known: solids.map(({ solid }) => solid),
    picks,
  });
/** Without files, as reading those is the server's work in the app. */
const importing = (files: Record<string, edits.FoundSolid[]>) => `
from types import SimpleNamespace
from everydaycad.format_types import RealisticLook
from everydaycad.materials import Found
def read(material, made, **solid):
    found = made and Found(None, made["name"], RealisticLook(**made["realistic"]))
    return SimpleNamespace(**solid, material=found or Found(material))
files = {
    file: SimpleNamespace(
        solids=[read(**solid) for solid in solids],
        warnings=lambda: [],
        solid=lambda called: None,
    )
    for file, solids in json.loads(${JSON.stringify(JSON.stringify(files))}).items()
}
import everydaycad.importing as importing
importing.READER = SimpleNamespace(contents=lambda name, *_: files[name])
names = {"My  kit.step": "kit-0a1b2c3d.step", "Newer kit.STP": "kit-4e5f6a7b.step"}
model._read_import = lambda path: (names[path], files[names[path]])
model.import_file("My  kit.step")`;

const scan = { file: "scan-0a1b2c3d.stl", called: "My scan", unit: "in" } as const;
const withScan = edits.addMesh(plates, "two-plates", scan);
/** Without files, for the same reason. */
const scanning = `
meshes = {"My  scan.stl": "scan-0a1b2c3d.stl", "Newer.obj": "newer-4e5f6a7b.obj"}
from types import SimpleNamespace
contents = SimpleNamespace(warnings=lambda: [], in_unit=lambda _: SimpleNamespace(size=(1, 1, 1)))
model._read_mesh = lambda path: (meshes[path], b"", contents)
model._effects = lambda *_: SimpleNamespace(moved=[], reshaped=[], broken=[])
model._with_problems = lambda: None
model.import_file("My  scan.stl", unit="in")`;

/** One of each kind of shape, as the server finds them in a file. */
const gasket: Linework = {
  name: "gasket",
  points: [
    [0, 0],
    [10, 0],
    [10, 1 / 3],
    [5, 7],
    [0, 7],
    [2.0000005, 3],
    [10, 7],
    [5, 1 / 7],
  ],
  smooth: [3],
  shapes: [
    { kind: "line", start: 0, end: 1 },
    { kind: "arc", start: 1, end: 2, center: 7 },
    { kind: "conic", start: 2, end: 3, corner: 6, rho: Math.SQRT2 - 1 },
    { kind: "curve", start: 3, end: 4, start_handle: [-1, 0], end_handle: [1 / 3, 2] },
    { kind: "curve", start: 4, end: 0, start_handle: [-1, -2], end_handle: [-1, 2] },
    { kind: "circle", center: 5, radius: 2 / 3 },
  ],
  box: [0, 0, 10, 7],
  unit: "in",
  likely: "in",
  keeps_place: true,
  warnings: [],
};
const placing = { scale: 25.4, shift: [-1 / 3, 200] as Position };
const inSketch = (file: EcadFile, edit: (sketch: Sketch, file: EcadFile) => Sketch) =>
  edits.changeSketch(file, "base-outline", (sketch) => edit(sketch, file));
const broughtIn = (file = plates) =>
  inSketch(file, (sketch) => withLines(file, sketch, gasket, placing).sketch);
const broughtInPython = `
from everydaycad import linework
from everydaycad.copying import turn_along
sketch = model.sketches["base-outline"]
found = linework.Linework(**json.loads(${JSON.stringify(JSON.stringify(gasket))}))
def bring_in():
    return linework.add_lines(sketch.data, found, 25.4, (-1 / 3, 200), sketch._new_id)
name, shapes = bring_in()
`;
const brought = broughtIn();
const broughtShapes = (file: EcadFile) => {
  const sketch = file.documents[0]?.steps.find(({ id }) => id === "base-outline");
  if (sketch?.kind !== "sketch") throw new Error("The example has changed.");
  return drawingsIn(sketch).get("gasket") ?? [];
};
const renamedDrawing = [
  {
    where: ["documents", "two-plates", "steps", "base-outline", "drawings", "gasket"],
    id: "gasket 2",
  },
];
const placesIn = (sketch: Sketch) => new Map(sketch.points.map(({ id, at }) => [id, at]));

/** The example with a third part, and a rigid group of that and the arm. */
const third: EcadFile = {
  ...plates,
  documents: plates.documents.map((document) => ({
    ...document,
    parts: [...document.parts, { id: "knob", name: "Knob" }],
  })),
};
const grouped = edits.putRigidGroup(third, "two-plates", {
  id: "handle",
  name: "Handle",
  parts: ["arm", "knob"],
});
const ofThree = edits.putRigidGroup(grouped, "two-plates", {
  id: "handle",
  name: "Handle",
  parts: ["base", "arm", "knob"],
});
/** The example with two cameras. */
const withCameras = edits.addCamera(
  edits.addCamera(plates, "two-plates", "Front", {
    at: [0, -200, 10],
    look_at: [0, 0, 10],
    shape: [16, 9],
  }),
  "two-plates",
  "Side",
  { at: [200, 0, 10], look_at: [0, 0, 10], lens: "orthographic", shape: [4, 3] },
);
const groupedInPython = `
arm, knob = model.parts["arm"], model.add_part("Knob")
handle = model.add_rigid_group("Handle", [arm, knob])`;

/** The file as the page changes it, the same in Python, and what that starts from if not the plates. */
/** Each change made here, and in Python. Without Python, the result only has to make sense. */
/** Everything that can go by a point of a sketch: edges, sketches, planes, lofts, copies and arrays. */
const pointed = edits.addInsert(
  {
    ...matched,
    documents: [
      ...matched.documents.map((document) => ({
        ...document,
        steps: [
          ...document.steps,
          {
            id: "soft",
            name: "Soft",
            kind: "fillet",
            part: "base",
            groups: [
              { radius: 2, edges: ["base/p1", "base/p4"] },
              { radius: 1, edges: ["base/p3"] },
            ],
          },
          {
            id: "tips",
            name: "Tips",
            kind: "chamfer",
            part: "base",
            groups: [
              {
                distance: 1,
                edges: ["soft/side(base/p1+base/p3) & soft/side(base/p2) & base/top"],
              },
            ],
          },
          {
            id: "tied",
            name: "Tied",
            kind: "sketch",
            on: "soft/side(base/p1)",
            points: [
              { id: "p1", at: [1, 1] },
              { id: "p10", at: [2, 1] },
            ],
            shapes: [],
            constraints: [
              { id: "c1", kind: "coincident", items: ["p1", "base-outline/p1"] },
              { id: "c2", kind: "horizontal", items: ["p1", "base-outline/p3"] },
              { id: "c3", kind: "horizontal", items: ["p1", "arm-outline/p1"] },
            ],
            dimensions: [],
          },
          {
            id: "row",
            name: "Row",
            kind: "array",
            part: "base",
            repeats: ["base-hole"],
            shape: { kind: "points", sketch: "base-outline", first: "p1" },
          },
          {
            id: "rim",
            name: "Rim",
            kind: "fillet",
            part: "part-1",
            groups: [{ radius: 1, edges: ["loft-1/p1(s1-s2)", "loft-1/p1(s2)", "loft-1/p3(s1)"] }],
          },
        ] satisfies EcadFile["documents"][number]["steps"],
      })),
      {
        id: "yard",
        name: "Yard",
        parts: [],
        steps: [],
        joints: [],
      },
    ],
  },
  "yard",
  { original: "base" },
);
const pointedAt: EcadFile = {
  ...pointed,
  documents: pointed.documents.map((document) =>
    document.id === "yard"
      ? {
          ...document,
          steps: [
            ...document.steps,
            {
              id: "far",
              name: "Far",
              kind: "fillet",
              part: "base-2",
              groups: [{ radius: 1, edges: ["base-2/base/p1", "base-2/base/p2"] }],
            },
          ],
        }
      : document,
  ),
};
/** One corner of the outline goes by another. Python follows it as `join` does. */
const following = (gone: string, kept: string): [EcadFile, string, EcadFile] => [
  edits.followPoint(pointedAt, pointedAt.documents[0]!, "base-outline", gone, kept),
  `
from everydaycad import renaming
renaming.follow_point(model.file, model.file.documents[0], "base-outline", "${gone}", "${kept}")`,
  pointedAt,
];

const changes: Record<string, [EcadFile, python?: string, start?: EcadFile]> = {
  "a new file": [edits.newFile("Two plates"), 'model = ecad.new("Two plates")'],
  "new ids": [
    edits.changeIds(plates, newIds),
    `
from everydaycad import apart
ids = ${JSON.stringify(newIds)}
apart.rename(model.file, {tuple(each["where"]): each["id"] for each in ids})`,
  ],
  "new ids for the line and sketch that a plane is on": [
    edits.changeIds(
      edits.addMarker(plates, "two-plates", {
        kind: "plane",
        name: "Tilt",
        place: { kind: "lean", on: "arm-outline/l2", toward_x: 5 },
      }),
      newIds,
    ),
    `
from everydaycad import apart
model.add_plane("Tilt", on="arm-outline/l2", toward_x=5)
ids = ${JSON.stringify(newIds)}
apart.rename(model.file, {tuple(each["where"]): each["id"] for each in ids})`,
  ],
  "copies of a part, and copies of those": [worked, workedInPython],
  "copies of a part in the same document": [linked, linkedInPython],
  "a copied document with copies of its own parts": [
    edits.duplicateDocument(linked, "two-plates"),
    `${linkedInPython}\nmodel.documents["two-plates"].duplicate()`,
  ],
  "a part that goes, with its copies in the same document": [
    withoutLinked("base", true),
    `${linkedInPython}\nmodel.parts["base"].remove("remove")`,
  ],
  "a copy that goes, without the copy of that": [
    withoutLinked("base-2", false),
    `${linkedInPython}\nmodel.parts["base-2"].remove("keep")`,
  ],
  "a copy of another part": [
    edits.changeInsert(worked, "base-3", "arm"),
    `${workedInPython}\nmodel.inserts["base-3"].original = "arm"`,
  ],
  "new ids for a part that has copies": [
    edits.changeIds(worked, copiedIds),
    `${workedInPython}
from everydaycad import apart
ids = ${JSON.stringify(copiedIds)}
apart.rename(model.file, {tuple(each["where"]): each["id"] for each in ids})`,
  ],
  "a copied document with copies of parts": [
    edits.duplicateDocument(worked, "works"),
    `${workedInPython}\nmodel.documents["works"].duplicate()`,
  ],
  "a part that goes, with its copies": [
    withoutBase(true),
    `${workedInPython}\nmodel.parts["base"].remove("remove")`,
  ],
  "a part that goes, without its copies": [
    withoutBase(false),
    `${workedInPython}\nmodel.parts["base"].remove("keep")`,
  ],
  "a new variable": [
    edits.addVariable(plates, { name: "gap", value: "length / 3", description: "Air" }),
    'model.set_variable("gap", "length / 3", description="Air")',
  ],
  "a variable without a description": [
    edits.addVariable(plates, { name: "gap", value: 2, description: "" }),
    'model.set_variable("gap", 2)',
  ],
  "another value, keeping the description": [
    edits.changeVariable(plates, pin, { value: edits.toSize("7.0") }),
    'model.set_variable("pin", 7.0)',
  ],
  "another description": [
    edits.changeVariable(plates, length, { description: "Of the base" }),
    'model.set_variable("length", 60, description="Of the base")',
  ],
  ...Object.fromEntries(
    ["Café Straße №5", "ＡＢ ſ İ x²", "Foo™ K", "日本", "--"].map((name) => [
      `ids from ${name}`,
      [twice(name), twiceInPython(name)],
    ]),
  ),
  "a sketch on another face": [
    edits.putOn(plates, "arm-outline", "base/bottom"),
    'model.sketches["arm-outline"].put_on("base/bottom")',
  ],
  "other areas of a sketch": [
    edits.changeExtrude(plates, "base", {
      ...plateBase,
      areas: edits.toAreas([["l1", "l2", "l3", "l4"], ["-l1"]]),
    }),
    'model.extrudes["base"].pick_areas([["l1", "l2", "l3", "l4"], ["-l1"]])',
  ],
  "a cut up to a face": [
    edits.addExtrude(plates, "two-plates", {
      name: "Cut 1",
      sketch: "arm-outline",
      part: "base",
      operation: "cut",
      extent: { kind: "face", face: "base/top" },
      reverse: true,
      keep_lines: true, // Only means something when it adds.
    }),
    `model.parts["base"].cut(
    model.sketches["arm-outline"], up_to="base/top", reverse=True, name="Cut 1")`,
  ],
  "more of a part, both ways": [
    edits.addExtrude(plates, "two-plates", {
      name: "Extrude 1",
      sketch: "base-outline",
      part: "base",
      operation: "add",
      extent: { kind: "distance", distance: "length / 2", back: 3 },
      keep_lines: true,
    }),
    `model.parts["base"].extrude(
    model.sketches["base-outline"], "length / 2", back=3, keep_lines=True, name="Extrude 1")`,
  ],
  "a new part up to the next face": [
    edits.extrudePart(plates, "two-plates", {
      partName: "Part 1",
      name: "Extrude 1",
      sketch: "base-outline",
      extent: { kind: "next" },
      reverse: true,
    }),
    `model.add_part("Part 1").extrude(
    model.sketches["base-outline"], up_to="next", reverse=True, name="Extrude 1")`,
  ],
  "a taper": [
    edits.changeExtrude(plates, "base", { ...plateBase, taper: "pin / 4" }),
    'model.extrudes["base"].taper = "pin / 4"',
  ],
  "no taper any more": [
    edits.changeExtrude(
      edits.changeExtrude(plates, "base", { ...plateBase, taper: 3 }),
      "base",
      plateBase,
    ),
    'model.extrudes["base"].taper = 3\nmodel.extrudes["base"].taper = None',
  ],
  "an end size about a point instead of a taper": [
    edits.changeExtrude(edits.changeExtrude(plates, "base", { ...plateBase, taper: 3 }), "base", {
      ...plateBase,
      end_size: "pin * 20",
      about: "base-outline/p1",
    }),
    `base = model.extrudes["base"]
base.taper = 3
base.taper = None
base.end_size = "pin * 20"
base.about = "p1"`,
  ],
  "widths on the way": [stepped, steppedInPython],
  "a width with an id that nothing mentions": [
    edits.changeExtrude(stepped, "base", {
      ...plateBase,
      widths: [
        {
          id: widthAfter(edits.changeExtrude(stepped, "base", plateBase)),
          depth: 2,
          out: 1,
        },
      ],
    }),
    `${steppedInPython}base.widths = []
base.widths = [ecad.Width(2, out=1)]`,
  ],
  "a hole": [
    edits.addHoles(plates, "two-plates", {
      ...drilled,
      spots: [[10, 20]],
      extent: { kind: "all" },
    }),
    holeInPython(`"base/top", (10, 20), 5, name="Bolts"`),
  ],
  "holes with a counterbore": [
    edits.addHoles(plates, "two-plates", {
      ...drilled,
      extent: { kind: "distance", distance: 3 },
      widths: [{ id: "w1", depth: "pin / 5", diameter: 9 }],
    }),
    holeInPython(
      `"base/top", [(10, 20), (30, 20.5)], 5, 3, counterbore=(9, "pin / 5"), name="Bolts"`,
    ),
  ],
  "holes with a countersink": [
    edits.addHoles(plates, "two-plates", {
      ...drilled,
      extent: { kind: "all" },
      widths: [{ id: "w1", diameter: 9, taper: 41 }],
    }),
    holeInPython(`"base/top", [(10, 20), (30, 20.5)], 5, countersink=9, angle=82, name="Bolts"`),
  ],
  "a fillet with two sizes, on a chamfer": [
    edits.addRounds(
      edits.addRounds(plates, "two-plates", {
        kind: "chamfer",
        name: "Chamfer 1",
        part: "arm",
        groups: [{ edges: ["arm/p1"], distance: 1.5 }],
      }),
      "two-plates",
      {
        kind: "fillet",
        name: "Fillet 1",
        part: "arm",
        groups: [
          { edges: ["arm/top & chamfer-1/side(arm/p1)", "arm/p2"], radius: "pin / 4" },
          { edges: ["arm/p3"], radius: 2 },
        ],
      },
    ),
    `arm = model.parts["arm"]
bevel = arm.chamfer("arm/p1", 1.5, name="Chamfer 1")
fillet = arm.fillet(["arm/top & " + bevel.side("arm/p1"), "arm/p2"], "pin / 4", name="Fillet 1")
fillet.add_edges("arm/p3", 2)`,
  ],
  "a shell with walls of several sizes": [
    edits.addShell(plates, "two-plates", {
      name: "Shell 1",
      part: "arm",
      thickness: "pin / 4",
      open: ["arm/top", "arm/l1"],
      walls: [{ faces: ["arm/bottom"], thickness: 2 }],
      isOutward: true,
    }),
    `arm = model.parts["arm"]
shell = arm.shell("pin / 4", ["arm/top", "arm/l1"], outward=True, name="Shell 1")
shell.set_walls("arm/bottom", 2)`,
  ],
  "a shell that is closed again": [
    edits.changeShell(
      edits.addShell(plates, "two-plates", {
        name: "Shell 1",
        part: "arm",
        thickness: 1,
        open: ["arm/top"],
        walls: [],
        isOutward: true,
      }),
      "shell-1",
      { thickness: 1.5, open: [], walls: [], isOutward: false },
    ),
    `shell = model.parts["arm"].shell(1, "arm/top", outward=True, name="Shell 1")
shell.close_faces("arm/top")
shell.resize(1.5)
shell.outward = False`,
  ],
  "a thread of a common size": [
    edits.addThread(plates, "two-plates", {
      name: "Thread 1",
      part: "arm",
      face: "arm-hole/o1",
      size: "M6",
    }),
    `model.parts["arm"].thread("arm-hole/o1", "M6", name="Thread 1")`,
  ],
  "a thread that is changed in every way": [
    edits.changeThread(
      edits.addThread(plates, "two-plates", {
        name: "Thread 1",
        part: "arm",
        face: "arm/l1",
        size: "M6",
      }),
      "thread-1",
      {
        face: "arm-hole/o1",
        pitch: "pin / 8",
        reach: { face: "arm/top", distance: 2 },
        left_handed: true,
      },
    ),
    `thread = model.parts["arm"].thread("arm/l1", "M6", name="Thread 1")
thread.move_to("arm-hole/o1")
thread.resize(pitch="pin / 8")
thread.set_length(2, "arm/top")
thread.left_handed = True`,
  ],
  "a chamfer with another size and fewer edges": [
    edits.changeRounds(
      edits.addRounds(plates, "two-plates", {
        kind: "chamfer",
        name: "Chamfer 1",
        part: "arm",
        groups: [{ edges: ["arm/p1", "arm/p2"], distance: 1.5 }],
      }),
      "chamfer-1",
      { kind: "chamfer", groups: [{ edges: ["arm/p2"], distance: "pin / 8" }] },
    ),
    `bevel = model.parts["arm"].chamfer(["arm/p1", "arm/p2"], 1.5, name="Chamfer 1")
bevel.remove_edges("arm/p1")
bevel.resize("pin / 8")`,
  ],
  "a revolve": [
    edits.addExtrude(plates, "two-plates", {
      name: "Revolve 1",
      sketch: "base-outline",
      part: "base",
      operation: "add",
      axis: "base-outline/l1",
      extent: { kind: "angle", angle: "length / 2", both_ways: true },
      keep_lines: true,
    }),
    `sketch = model.sketches["base-outline"]
model.parts["base"].revolve(
    sketch, sketch.line_name("l1"), "length / 2", both_ways=True, keep_lines=True, name="Revolve 1")`,
  ],
  "a new part by a full turn, and then less of one": [
    edits.changeExtrude(
      edits.extrudePart(plates, "two-plates", {
        partName: "Part 1",
        name: "Revolve 1",
        sketch: "base-outline",
        axis: "X",
        extent: { kind: "full" },
      }),
      "revolve-1",
      {
        part: "part-1",
        operation: "new",
        axis: "Y",
        extent: { kind: "angle", angle: 90 },
        areas: edits.toAreas([["l1", "l2", "l3", "l4"]]),
        reverse: true,
      },
    ),
    `step = model.add_part("Part 1").revolve(
    model.sketches["base-outline"], "X", name="Revolve 1", reverse=True)
step.resize(90)
step.turn_around("Y")
step.pick_areas([["l1", "l2", "l3", "l4"]])`,
  ],
  "a sweep along edges, and then more of them": [
    edits.changeExtrude(
      edits.addExtrude(plates, "two-plates", {
        name: "Sweep 1",
        sketch: "arm-outline",
        part: "base",
        operation: "cut",
        path: { kind: "along", items: [{ id: "s1", on: "base/l1 & base/top" }] },
      }),
      "sweep-1",
      {
        part: "base",
        operation: "add",
        path: {
          kind: "along",
          items: [
            { id: "s1", on: "base/l1 & base/top" },
            { id: "s2", on: "base/l2 & base/top" },
          ],
          corners: "round",
        },
        keep_lines: true,
      },
    ),
    `step = model.parts["base"].sweep(
    model.sketches["arm-outline"], "base/l1 & base/top", cut=True, name="Sweep 1")
step.follow(["base/l1 & base/top", "base/l2 & base/top"])
step.round_corners = True
step.operation = "add"
step.keep_lines = True`,
  ],
  "a coil, and then a longer one the other way": [
    edits.changeExtrude(
      edits.extrudePart(plates, "two-plates", {
        partName: "Part 1",
        name: "Sweep 1",
        sketch: "base-outline",
        path: { kind: "helix", axis: "X", pitch: "length", turns: 3 },
      }),
      "sweep-1",
      {
        part: "part-1",
        operation: "new",
        path: { kind: "helix", axis: "X", pitch: 5, height: 40, left_handed: true, reverse: true },
      },
    ),
    `step = model.add_part("Part 1").sweep(
    model.sketches["base-outline"], ecad.Helix("X", "length", 3), name="Sweep 1")
step.follow(ecad.Helix("X", 5, height=40, left_handed=True, reverse=True))`,
  ],
  "a new part from one outline to another": [
    edits.loftPart(plates, "two-plates", {
      partName: "Part 1",
      name: "Loft 1",
      sections: [
        { id: "s1", kind: "outline", sketch: "base-outline" },
        { id: "s2", kind: "outline", sketch: "arm-outline" },
      ],
      smooth: false,
      matches: [],
    }),
    `model.add_part("Part 1").loft([model.sketches["base-outline"],
    model.sketches["arm-outline"]], name="Loft 1")`,
  ],
  "a loft that cuts, and then ends in a point": [
    edits.changeLoft(
      edits.addLoft(plates, "two-plates", {
        name: "Loft 1",
        part: "base",
        operation: "cut",
        sections: [
          { id: "s1", kind: "outline", sketch: "base-outline" },
          { id: "s2", kind: "outline", sketch: "arm-outline" },
        ],
        smooth: false,
        matches: [
          {
            id: "m1",
            places: [
              { section: "s1", item: "p1" },
              { section: "s2", item: "l1", along: 0.25 },
            ],
          },
        ],
      }),
      "loft-1",
      {
        part: "base",
        operation: "add",
        sections: [
          {
            id: "s2",
            kind: "outline",
            sketch: "arm-outline",
            areas: edits.toAreas([["l1", "l2", "l3", "l4"]]),
          },
          { id: "s1", kind: "outline", sketch: "base-outline" },
          { id: "s3", kind: "point", at: { kind: "point", on: "origin" } },
        ],
        smooth: true,
        matches: [
          {
            id: "m1",
            places: [
              { section: "s1", item: "p1" },
              { section: "s2", item: "p2" },
            ],
          },
        ],
        keep_lines: true,
      },
    ),
    `outlines = [model.sketches["base-outline"], model.sketches["arm-outline"]]
step = model.parts["base"].loft(outlines, cut=True, name="Loft 1",
    matches=[("base-outline/p1", ("arm-outline/l1", 0.25))])
step.go_through([ecad.Outline(outlines[1], [["l1", "l2", "l3", "l4"]]), outlines[0], "origin"])
step.match([("base-outline/p1", "arm-outline/p2")])
step.smooth = True
step.operation = "add"
step.keep_lines = True`,
  ],
  "a mesh": [withScan, scanning],
  "a newer version of a mesh, in another unit": [
    edits.updateMeshes(withScan, "two-plates", {
      from: scan.file,
      file: "newer-4e5f6a7b.obj",
      unit: "cm",
    }),
    `${scanning}
model.update_import(model.parts["my-scan"], "Newer.obj")
model.meshes["my-scan"].unit = "cm"`,
  ],
  "parts from another program": [imported(kit), importing({ "kit-0a1b2c3d.step": kit })],
  "a newer version of what was imported": [
    update(kit, newerKit, { "my-kit": "Rotor" }),
    `${importing({ "kit-0a1b2c3d.step": kit, "kit-4e5f6a7b.step": newerKit })}
model.update_import(model.parts["motor"], "Newer kit.STP", {"my-kit": "Rotor"})`,
  ],
  "a newer version with its only solid renamed": [
    update([alone], [only]),
    `${importing({ "kit-0a1b2c3d.step": [alone], "kit-4e5f6a7b.step": [only] })}
model.update_import(model.parts["old-name"], "Newer kit.STP")`,
  ],
  "a sketch on a plane": [
    edits.addSketch(plates, "two-plates", { name: "Sketch 1", on: "XZ" }),
    'model.add_sketch("Sketch 1", on="XZ")',
  ],
  "a sketch on a face": [
    edits.addSketch(plates, "two-plates", { name: "Arm", on: "arm/top", part: "arm" }),
    'model.parts["arm"].add_sketch("Arm", on=model.extrudes["arm"].top)',
  ],
  "a plane that leans one way": [
    edits.addMarker(plates, "two-plates", {
      kind: "plane",
      name: "Tilt",
      place: { kind: "lean", on: "XY", at: [0, 0], toward_x: 5, toward_y: 0 },
    }),
    'model.add_plane("Tilt", toward_x=5)',
  ],
  "a plane that leans both ways from an edge": [
    edits.addMarker(plates, "two-plates", {
      kind: "plane",
      name: "Tilt",
      part: "base",
      place: {
        kind: "lean",
        on: "base/l1 & base/top",
        face: "base/top",
        at: ["length / 2", 0],
        toward_x: 20,
        toward_y: "pin",
      },
    }),
    `model.parts["base"].add_plane(
    "Tilt", "base/l1 & base/top", face="base/top", at=("length / 2", 0), toward_x=20, toward_y="pin"
)`,
  ],
  "a plane that was moved, with a sketch on it": [
    edits.changeMarker(
      edits.addSketch(
        edits.addMarker(plates, "two-plates", {
          kind: "plane",
          name: "Tilt",
          place: { kind: "lean", on: "XY", toward_x: 5 },
        }),
        "two-plates",
        { name: "Pin", on: "tilt/plane" },
      ),
      "tilt",
      { kind: "lean", on: "base/top", toward_x: -5, toward_y: 0 },
    ),
    `
tilt = model.add_plane("Tilt", toward_x=5)
model.add_sketch("Pin", on=tilt)
tilt.put_on("base/top")
tilt.lean(-5)`,
  ],
  "each way to place a plane": [
    each("plane", [
      { kind: "lean", on: "base/top", at: [3, 0], offset: "pin", toward_y: 5 },
      { kind: "middle", between: ["base/top", "arm/top"] },
      {
        kind: "through",
        through: [
          { kind: "point", on: "origin" },
          { kind: "point", on: "base-outline/p2" },
          { kind: "corner", on: "arm/l1 & arm/l2 & arm/top" },
        ],
      },
      { kind: "square", on: "base-outline/l1", through: { kind: "center", on: "arm/top" } },
      { kind: "touching", on: "base-hole/o1", angle: "pin * 3" },
    ]),
    `
base, arm = model.extrudes["base"], model.extrudes["arm"]
outline, corner = model.sketches["base-outline"], "arm/l1 & arm/l2 & arm/top"
model.add_plane("M", base.top, at=(3, 0), offset="pin", toward_y=5)
model.add_plane("M", between=(base.top, arm.top))
model.add_plane("M", through=("origin", outline.point_name("p2"), corner))
model.add_plane("M", square_to=outline.line_name("l1"), through=arm.top)
model.add_plane("M", touching="base-hole/o1", angle="pin * 3")`,
  ],
  "each way to place an axis": [
    each("axis", [
      { kind: "along", on: "Z", reverse: true },
      { kind: "along", on: "base/l1 & base/top", reverse: false },
      {
        kind: "through",
        through: [
          { kind: "point", on: "base-outline/p1" },
          { kind: "point", on: "base-outline/p2" },
        ],
      },
      { kind: "square", on: "arm/top", through: { kind: "point", on: "origin" } },
      { kind: "meeting", between: ["XY", "base/l1"], reverse: true },
    ]),
    `
outline = model.sketches["base-outline"]
model.add_axis("M", "Z", reverse=True)
model.add_axis("M", "base/l1 & base/top")
model.add_axis("M", through=(outline.point_name("p1"), outline.point_name("p2")))
model.add_axis("M", square_to="arm/top", through="origin")
model.add_axis("M", where=("XY", "base/l1"), reverse=True)`,
  ],
  "each way to place a point": [
    each("point", [
      { kind: "corner", on: "arm/l1 & arm/l2 & arm/top" },
      { kind: "measured", on: "base/top", at: ["length / 2", 0], offset: 4 },
      { kind: "measured", on: "XY", at: [0, 0], offset: 0 },
      { kind: "meeting", on: "Z", through: "arm/top" },
    ]),
    `
model.add_point("M", "arm/l1 & arm/l2 & arm/top")
model.add_point("M", on="base/top", at=("length / 2", 0), offset=4)
model.add_point("M", on="XY")
model.add_point("M", where=("Z", "arm/top"))`,
  ],
  "a UCS, plain and with everything": [
    each("ucs", [
      { at: { kind: "point", on: "origin" }, reverse: false, turn: 0, offset: [0, 0, 0] },
      {
        at: { kind: "center", on: "base/top" },
        z: "base/top",
        x: "base-outline/l1",
        reverse: true,
        turn: "pin",
        offset: [0, 0, "length / 2"],
      },
    ]),
    `
base = model.extrudes["base"]
model.add_ucs("M", "origin")
model.add_ucs(
    "M", base.top, z=base.top, x=model.sketches["base-outline"].line_name("l1"),
    reverse=True, turn="pin", offset=(0, 0, "length / 2"),
)`,
  ],
  "a copied document with a plane": [
    edits.duplicateDocument(
      edits.addSketch(
        edits.addMarker(plates, "two-plates", {
          kind: "plane",
          name: "Tilt",
          place: { kind: "lean", on: "base/top", toward_x: "length / 12" },
        }),
        "two-plates",
        { name: "Pin", on: "tilt/plane" },
      ),
      "two-plates",
    ),
    `
model.add_plane("Tilt", on="base/top", toward_x="length / 12")
model.add_sketch("Pin", on="tilt/plane")
model.documents["two-plates"].duplicate()`,
  ],
  "materials that are built in, and gone back to the plain one": [
    materials.putMaterial(
      materials.putMaterial(plates, ["base", "arm"], "cast iron"),
      ["arm"],
      undefined,
    ),
    `
model.parts["base"].material = "cast iron"
model.parts["arm"].material = "plain"`,
  ],
  "materials of your own, made by changing a color": [
    changed(
      plates,
      (file) => materials.putMaterial(file, ["base", "arm"], "cast iron"),
      (file) => materials.adjustMaterial(file, ["base", "arm"], { color: "#c0392b" }),
      (file) => materials.shadeMaterial(file, ["base"], "#ff0000"),
      (file) => materials.separateMaterial(file, ["arm"], "cast-iron-2")[0],
      (file) => materials.shadeMaterial(file, ["arm"], undefined),
      (file) => materials.renameMaterial(file, "cast-iron-2", "Ärmel ß"),
      (file) => materials.separateMaterial(file, [], "cast-iron-2")[0],
    ),
    `
own = model.materials["cast iron"].copy()
for part in model.parts.values():
    part.material = own
own.color = "#c0392b"
own.shaded_color = "#ff0000"
other = own.copy()
model.parts["arm"].material = other
other.shaded_color = None
own.rename("Ärmel ß")
own.copy()`,
  ],
  "roughness, metallic, opacity, a coat and a sheen": [
    changed(
      plates,
      (file) => materials.adjustMaterial(file, ["base"], { roughness: 0.6, metallic: 0.25 }),
      (file) => materials.adjustMaterial(file, ["base"], { opacity: 0.5, coat: { amount: 0.8 } }),
      (file) => materials.adjustMaterial(file, ["base"], { coat: { roughness: 0.3 } }),
      (file) => materials.separateMaterial(file, ["arm"], "plain-2")[0],
      // One without a coat remembers how rough it was, and one that is as good as none is left out.
      (file) => materials.adjustMaterial(file, ["base"], { coat: { amount: 0 } }),
      (file) => materials.adjustMaterial(file, ["arm"], { coat: { amount: 0, roughness: 0.1 } }),
      (file) =>
        materials.adjustMaterial(file, ["arm"], { sheen: { amount: 0.4, color: "#ffeedd" } }),
    ),
    `
own = model.materials["plain"].copy()
model.parts["base"].material = own
own.roughness, own.metallic, own.opacity = 0.6, 0.25, 0.5
own.coat, own.coat_roughness = 0.8, 0.3
other = own.copy()
model.parts["arm"].material = other
own.coat = 0
other.coat, other.coat_roughness = 0, 0.1
other.sheen, other.sheen_color = 0.4, "#ffeedd"`,
  ],
  "materials that are deleted": [
    changed(
      plates,
      (file) => materials.adjustMaterial(file, ["base"], { color: "#c0392b" }),
      (file) => materials.adjustMaterial(file, ["arm"], { color: "#2980b9" }),
      (file) => materials.removeMaterial(file, "plain-2"),
    ),
    `
red, blue = (model.materials["plain"].copy() for _ in range(2))
red.color, blue.color = "#c0392b", "#2980b9"
model.parts["base"].material, model.parts["arm"].material = red, blue
red.remove()`,
  ],
  "parts that are moved, turned and put back": [
    edits.placeParts(
      edits.placeParts(withoutJoints, {
        base: { moved: [1, 0, -2.5] },
        arm: { moved: [0, 0, 3], turned: { angle: 30, around: [0, 0, 1] } },
      }),
      { base: undefined },
    ),
    `
model.joints["Pin"].remove()
model.parts["base"].move((1, 0, -2.5))
model.parts["arm"].turn(30, about=(0, 0, 0))
model.parts["arm"].move((0, 0, 3))
model.parts["base"].put_back()`,
  ],
  "new ids for a bit of everything": [
    edits.changeIds(plates, newIds),
    `
from everydaycad import apart
ids = ${JSON.stringify(newIds)}
apart.rename(model.file, {tuple(each["where"]): each["id"] for each in ids})`,
  ],
  "a new joint, another name for one, and one that is deleted": [
    carryOut(
      edits.renameJoint(
        edits.putJoint(
          edits.placeParts(plates, {
            arm: {
              moved: [-20.238428367, 55.3091835479, 12],
              turned: { angle: 180, around: [1, 0, 0] },
            },
          }),
          "two-plates",
          {
            id: "drawer",
            name: "Drawer",
            parts: ["base", "arm"],
            kind: "slider",
            places: [onPlates("base"), { ...onPlates("arm"), reverse: true }],
          },
        ),
        "two-plates",
        "drawer",
        "Rail",
      ),
      "two-plates",
      planRemoval(plates.documents[0]!, { joints: ["pin"] }),
      false,
    ),
    `
base, arm = model.parts["base"], model.parts["arm"]
model.joints["Pin"].remove()
model.add_slider("Drawer", base, arm, ("base/top", "arm/top")).rename("Rail")`,
  ],
  "a rigid group, with another name and a copy": [
    edits.duplicateDocument(
      edits.renameRigidGroup(grouped, "two-plates", "handle", "Grip", "Glued"),
      "two-plates",
    ),
    `${groupedInPython}
handle.rename("Grip")
handle.description = "Glued"
model.documents["two-plates"].duplicate()`,
  ],
  "cameras, and a copy of their document": [
    edits.duplicateDocument(
      edits.removeCamera(
        edits.duplicateCamera(
          edits.renameCamera(
            edits.changeCamera(withCameras, "two-plates", "side", {
              at: [0, 0, 300],
              look_at: [0, 0, 0],
              turn: 30,
              shape: [1, 1],
            }),
            "two-plates",
            "side",
            "Above",
          ),
          "two-plates",
          "side",
        ),
        "two-plates",
        "front",
      ),
      "two-plates",
    ),
    `
front = model.add_camera("Front", (0, -200, 10), (0, 0, 10), shape=(16, 9))
side = model.add_camera("Side", (200, 0, 10), (0, 0, 10), lens="orthographic")
side.change(at=(0, 0, 300), look_at=(0, 0, 0), turn=30, lens="perspective", shape=(1, 1))
side.rename("Above")
side.duplicate()
front.remove()
model.documents["two-plates"].duplicate()`,
  ],
  "a rigid group with other parts": [
    edits.putRigidGroup(grouped, "two-plates", {
      id: "handle",
      name: "Handle",
      parts: ["base", "knob"],
    }),
    `${groupedInPython}
handle.parts = [model.parts["base"], knob]`,
  ],
  "a part of a rigid group of three, which only loses that": [
    carryOut(ofThree, "two-plates", planRemoval(ofThree.documents[0]!, { parts: ["knob"] }), true),
    `${groupedInPython}
handle.parts = [model.parts["base"], arm, knob]
knob.remove("remove")`,
  ],
  "a part of a rigid group of two, which takes the group along": [
    carryOut(grouped, "two-plates", planRemoval(grouped.documents[0]!, { parts: ["knob"] }), true),
    `${groupedInPython}
knob.remove("remove")`,
  ],
  "a rigid group that is taken out": [
    carryOut(
      grouped,
      "two-plates",
      planRemoval(grouped.documents[0]!, { groups: ["handle"] }),
      true,
    ),
    `${groupedInPython}
handle.remove()`,
  ],
  "a part that is grounded, in place of the first one": [
    edits.setGrounded(plates, "two-plates", ["arm"], true),
    `
model.parts["arm"].grounded = True`,
  ],
  "parts that are grounded and let go again": [
    edits.setGrounded(
      edits.setGrounded(third, "two-plates", ["base", "knob"], true),
      "two-plates",
      ["base", "knob"],
      false,
    ),
    `
base, knob = model.parts["base"], model.add_part("Knob")
base.grounded = knob.grounded = True
knob.grounded = False
base.grounded = False`,
  ],
  "a first part that doesn't stay": [
    edits.setGrounded(plates, "two-plates", ["base"], false),
    `
model.parts["base"].grounded = False`,
  ],
  "a new document, with another name, and one that is taken out": [
    edits.removeDocument(
      edits.renameDocument(edits.addDocument(plates, "Lid"), "lid", "Cover"),
      "two-plates",
    ),
    `
model.add_document("Lid").rename("Cover")
model.documents["two-plates"].remove()`,
  ],
  "a variable that is taken out": [
    edits.removeVariable(edits.addVariable(plates, { name: "gap", value: 2 }), {
      name: "gap",
      value: 2,
    }),
    `
model.set_variable("gap", 2)
model.remove_variable("gap")`,
  ],
  "a variable without its description": [
    edits.changeVariable(plates, pin, { description: "" }),
    'model.set_variable("pin", 6, description="")',
  ],
  "a cut that adds to another part": [
    edits.changeExtrude(plates, "base-hole", {
      part: "arm",
      operation: "add",
      extent: { kind: "distance", distance: 5 },
      reverse: true,
      keep_lines: true,
    }),
    `
cut = model.extrudes["base-hole"]
cut.resize(5)
cut.operation, cut.reverse, cut.keep_lines = "add", True, True
cut.put_in(model.parts["arm"])`,
  ],
  "a label that was moved": [
    edits.changeSketch(plates, "base-outline", (sketch) => ({
      ...sketch,
      dimensions: sketch.dimensions.map((size) =>
        size.id === "d1" ? { ...size, label: [4, -9.5] } : size,
      ),
    })),
    'model.sketches["base-outline"].set_label("d1", (4, -9.5))',
  ],
  ...bends("a leaf", leaf),
  ...bends("a wavy outline", wavy),
  ...mirrors("a leaf", leaf, outline.slice(0, 1).concat("s1", "s2", "p4"), "y-axis"),
  ...mirrors("a leaf", leaf, ["s1", "s2"], "l1"),
  ...mirrors("a wavy outline", wavy, ["l1", "s1", "s2", "s3", "s4", "l2", "a1"], "x-axis"),
  ...mirrors("an open curve", wavy, ["s3", "s2"], "l2"),
  ...projected(),
  "a new point in a sketch": [
    edits.changeSketch(plates, "base-outline", (sketch) => ({
      ...sketch,
      points: [...sketch.points, { id: edits.newItemId(plates, sketch, "p"), at: [1, 2] }],
    })),
    'model.sketches["base-outline"]._point(1, 2)',
  ],
  "a point": [
    withShape((draft) => shapes.addPoint(draft, [click(3, 4)])),
    shapeInPython("point((3, 4))", 0),
  ],
  "a rectangle": [
    withShape((draft) => shapes.addRectangle(draft, [click(80, 30), click(70, 10)])),
    shapeInPython("rectangle(10, 20, at=(70, 10))", 4),
  ],
  "a circle": [
    withShape((draft) => shapes.addCircle(draft, [click(10, 10), click(13, 14)])),
    shapeInPython("circle(10, at=(10, 10))", 0),
  ],
  "an arc": [
    withShape((draft) => shapes.addArc(draft, [click(0, 0), click(16, 0), click(8, -4)])),
    shapeInPython("arc((0, 0), (16, 0), 10)", 0),
  ],
  "a long arc": [
    withShape((draft) => shapes.addArc(draft, [click(0, 0), click(16, 0), click(8, -16)])),
    shapeInPython("arc((0, 0), (16, 0), 10, long=True)", 0),
  ],
  "a conic curve": [
    withShape((draft) =>
      shapes.addConic(draft, [click(0, 0), click(16, 0), click(3, 12), click(7, 5)]),
    ),
    shapeInPython(
      `conic((0, 0), (16, 0), (3, 12), ${rhoThrough(
        [
          [0, 0],
          [3, 12],
          [16, 0],
        ],
        [7, 5],
      )})`,
      0,
    ),
  ],
  "a conic in two": [
    withConic((sketch, places, file) => reshape.split(file, sketch, places, "k1", 0.3)!.sketch),
    `${conicInPython}model.sketches["base-outline"].split("k1", (${conicAt(
      [
        [0, 0],
        [3, 12],
        [16, 0],
      ],
      0.7,
      0.3,
    ).join()}))`,
  ],
  "a conic that goes by a variable in two": [
    withConic(
      (sketch, places, file) =>
        reshape.split(
          { ...file, variables: [{ name: "fullness", value: 0.7 }] },
          reshape.setRho(sketch, "k1", "fullness"),
          places,
          "k1",
          0.3,
          new Map([["k1", 0.7]]),
        )!.sketch,
    ),
    `${conicInPython}model.set_variable("fullness", 0.7)
model.sketches["base-outline"].set_rho("k1", "fullness")
model.sketches["base-outline"].split("k1", (${conicAt(
      [
        [0, 0],
        [3, 12],
        [16, 0],
      ],
      0.7,
      0.3,
    ).join()}))
model.remove_variable("fullness")`,
  ],
  "a conic with a formula for rho": [
    withConic((sketch) => reshape.setRho(sketch, "k1", "0.2 * 2")),
    `${conicInPython}model.sketches["base-outline"].set_rho("k1", "0.2 * 2")`,
  ],
  "a conic with another rho": [
    withConic((sketch) => reshape.setRho(sketch, "k1", 0.35)),
    `${conicInPython}model.sketches["base-outline"].set_rho("k1", 0.35)`,
  ],
  "a polygon": [
    withShape((draft) =>
      shapes.addPolygon(draft, [click(5, 6), click(-5, 6 - 10 * Math.sqrt(3))], 6),
    ),
    shapeInPython("polygon(6, side=20, at=(5, 6))", 1),
  ],
  "a slot": [
    withShape((draft) => shapes.addSlot(draft, [click(1, 2), click(31, 42), click(1, 12)])),
    shapeInPython("slot((1, 2), (31, 42), 12)", 5),
  ],
  "lines and curves from the pen": [
    drawn([
      { at: [0, 0] },
      { at: [40, 0] },
      { at: [60, 20], pull: [0, 10.5] },
      { at: [30, 50], pull: [-12, 0] },
      { at: [0, 40] },
      { at: [0, 0], id: "p1" },
    ]),
    `
model = ecad.new("Pen")
model.add_sketch("Sketch 1").path(
    [
        (0, 0),
        (40, 0),
        ecad.PathPoint(60, 20, ahead=(0, 10.5)),
        ecad.PathPoint(30, 50, ahead=(-12, 0)),
        (0, 40),
    ],
    closed=True,
)`,
  ],
  "a change beside what the page has no controls for": [
    edits.changeVariable(withExtras(), pin, { value: 7 }),
    `${extrasInPython}\nmodel.set_variable("pin", 7)`,
  ],
  "a renamed variable that an extrude uses both ways": [
    edits.changeVariable(withExtras(), length, { name: "long" }),
    `${extrasInPython}
model.rename_variable("length", "long")`,
  ],
  "a copied document that keeps its extras": [
    edits.duplicateDocument(withExtras(), "two-plates"),
    `${extrasInPython}\nmodel.documents["two-plates"].duplicate()`,
  ],
  "a copy of a shape, without its tie to the origin": [
    edits.changeSketch(
      plates,
      "base-outline",
      (sketch) => withCopy(plates, sketch, outline, [70.25, -5]).sketch,
    ),
    'model.sketches["base-outline"].copy(["l1", "l2", "l3", "l4"], by=(70.25, -5))',
  ],
  "a copy of a shape, without its ties to the axes": [
    edits.changeSketch(plates, "base-outline", (sketch) => {
      const tied: Sketch = {
        ...sketch,
        constraints: [
          { id: "c1", kind: "parallel", items: ["l1", "x-axis"] },
          { id: "c2", kind: "perpendicular", items: ["l1", "l2"] },
        ],
      };
      return withCopy(plates, tied, outline, [70.25, -5]).sketch;
    }),
    `from everydaycad import format_types as ft
sketch = model.sketches["base-outline"]
ties = [
    {"id": "c1", "kind": "parallel", "items": ["l1", "x-axis"]},
    {"id": "c2", "kind": "perpendicular", "items": ["l1", "l2"]},
]
sketch.data.constraints[:] = [ft.PairConstraint.model_validate(tie) for tie in ties]
sketch.copy(["l1", "l2", "l3", "l4"], by=(70.25, -5))`,
  ],
  "a copy of a shape in another sketch, with what is inside it": [
    edits.changeSketch(plates, "arm-outline", (sketch) => {
      const source = plates.documents[0]?.steps.find(({ id }) => id === "base-outline");
      if (source?.kind !== "sketch") throw new Error("The example has changed.");
      return withCopy(plates, source, outline, [5, 0], sketch).sketch;
    }),
    `sketches = model.sketches
sketches["base-outline"].copy(["l1", "l2", "l3", "l4"], by=(5, 0), to=sketches["arm-outline"])`,
  ],
  "a copy of curves": [
    edits.changeSketch(
      leaf,
      "sketch-1",
      (sketch) =>
        withCopy(
          leaf,
          sketch,
          sketch.shapes.map(({ id }) => id),
          [1 / 3, 60],
        ).sketch,
    ),
    `${leafInPython}
sketch.copy(leaf, by=("1 / 3", 60))`,
  ],
  "a shape that is let turn": [
    edits.changeSketch(plates, "base-outline", (sketch) =>
      withFix(plates, sketch, {
        remove: ["c1", "c2", "c3", "c4"],
        add: [
          { kind: "perpendicular", items: ["l1", "l2"] },
          { kind: "parallel", items: ["l1", "l3"] },
          { kind: "perpendicular", items: ["l1", "l4"] },
        ],
        change: [],
      }),
    ),
    'model.sketches["base-outline"].let_turn(["l1", "l2", "l3", "l4"])',
  ],
  "a level size of a shape that is let turn": [
    edits.changeSketch(plates, "base-outline", (sketch) =>
      withFix(plates, withLevelSize(sketch), {
        remove: ["c1", "c2", "c3", "c4"],
        add: [
          { kind: "perpendicular", items: ["l1", "l2"] },
          { kind: "parallel", items: ["l1", "l3"] },
          { kind: "perpendicular", items: ["l1", "l4"] },
        ],
        change: [{ id: "d9", kind: "distance", items: ["p1", "l2"] }],
      }),
    ),
    `from everydaycad import format_types as ft
sketch = model.sketches["base-outline"]
size = {"id": "d9", "kind": "horizontal", "items": ["p1", "p3"], "value": "length", "label": (4, 50)}
sketch.data.dimensions.append(ft.Dimension.model_validate(size))
sketch.let_turn(["l1", "l2", "l3", "l4"])`,
  ],
  "handles that turn with their curves": [
    edits.changeSketch(leaf, "sketch-1", (sketch) => ({
      ...turnAlong({ ...sketch, constraints: [] }, ["s1", "s2", "l1"], 30),
    })),
    `${leafInPython}
sketch.data.constraints.clear()
places = [point.at for point in sketch.data.points]
sketch.turn(leaf, 30)
# Where the points go is for the engine, also in the app.
for point, at in zip(sketch.data.points, places): point.at = at`,
  ],
  "sizes that turn with their lines, and a copy of them": [
    edits.changeSketch(plates, "base-outline", (sketch) => {
      const all = ["l1", "l2", "l3", "l4"];
      const turned = turnAlong({ ...sketch, constraints: [], dimensions: labelled }, all, 30);
      return withCopy(plates, turned, all, [100, 0]).sketch;
    }),
    `import math
from everydaycad import format_types as ft
from everydaycad.copying import add_copy, turn_along
sketch = model.sketches["base-outline"]
sketch.data.constraints.clear()
sketch.data.dimensions[:] = [ft.Dimension.model_validate(it) for it in json.loads(${JSON.stringify(JSON.stringify(labelled))})]
turn_along(sketch.data, ["l1", "l2", "l3", "l4"], math.radians(30))
add_copy(sketch.data, ["l1", "l2", "l3", "l4"], (100, 0), sketch._new_id)`,
  ],
  "a step without what needs it, which stays": [
    removed({ steps: ["base-outline"] }, false),
    `${sharedInPython}\nmodel.steps["base-outline"].remove("keep")`,
  ],
  "a step with all that needs it": [
    removed({ steps: ["base-outline"] }, true),
    `${sharedInPython}\nmodel.steps["base-outline"].remove("remove")`,
  ],
  "a part, but not its plane that another part uses": [
    removed({ parts: ["base"] }, false),
    `${sharedInPython}\nmodel.parts["base"].remove("keep")`,
  ],
  "a part with what needs it": [
    removed({ parts: ["base"] }, true),
    `${sharedInPython}\nmodel.parts["base"].remove("remove")`,
  ],
  "descriptions of a step, a part and a joint, and one that is taken away": [
    edits.renamePart(
      edits.renamePart(
        edits.renameJoint(
          edits.renameStep(plates, "base", "Slab", "Cut from one sheet"),
          "two-plates",
          "pin",
          "",
          "Oil it",
        ),
        "base",
        "",
        "Birch",
      ),
      "base",
      "",
      "",
    ),
    `
model.steps["base"].rename("Slab")
model.steps["base"].description = "Cut from one sheet"
model.joints["pin"].description = "Oil it"
model.parts["base"].description = "Birch"
model.parts["base"].description = ""`,
  ],
  "other names for a step and a part, and a group": [
    edits.groupSteps(
      edits.groupSteps(
        edits.renamePart(edits.renameStep(plates, "base", "Slab"), "arm", "Lever"),
        ["base-hole", "base-hole-outline", "base"],
        "Pin hole",
      ),
      ["base"],
      undefined,
    ),
    `
model.steps["base"].rename("Slab")
model.parts["arm"].rename("Lever")
model.steps["base-hole"].group = model.steps["base-hole-outline"].group = "Pin hole"`,
  ],
  "a point on a line, beside an area that is picked": [
    reshaped(
      (sketch, places) => reshape.split(picked, sketch, places, "l2", 0.25)?.sketch ?? "No.",
      () => aroundSplit("l2", "l5", 0.25, [], []),
    ),
    `${pickedInPython}model.sketches["base-outline"].split("l2", (60, 10))`,
  ],
  "a gap that is closed, beside an area that is picked": [
    reshaped(
      (sketch, places) => reshape.dissolve(sketch, places, "p3"),
      (sketch) => reshape.aroundJoined(sketch, "p3"),
    ),
    `${pickedInPython}model.sketches["base-outline"].close_gap("p3")`,
  ],
  "matches of a loft on a line that is split": [
    edits.followMatches(
      edits.changeSketch(matched, "base-outline", (sketch) => {
        const places = new Map(sketch.points.map(({ id, at }) => [id, [at[0], at[1]] as const]));
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Plain numbers.
        return reshape.split(matched, sketch, places as never, "l2", 0.25)!.sketch;
      }),
      "base-outline",
      ["l2", "l5"],
      { point: "p5", part: 0.25 },
    ),
    `${matchedInPython}model.sketches["base-outline"].split("l2", (60, 10))`,
  ],
  "a line of a path that is split": [
    remade((sketch, places) => reshape.split(along, sketch, places, "l2", 0.25)?.sketch, {
      split: ["l2", "l5"],
    }),
    `${alongInPython}model.sketches["base-outline"].split("l2", (60, 10))`,
  ],
  "two lines of a path that are joined": [
    remade((sketch, places) => reshape.dissolve(sketch, places, "p3"), { joined: ["l2", "l3"] }),
    `${alongInPython}model.sketches["base-outline"].close_gap("p3")`,
  ],
  "a line that is taken out": [
    edits.changeSketch(plates, "base-outline", (sketch) => reshape.remove(sketch, ["l3"])),
    'model.sketches["base-outline"].remove_items("l3")',
  ],
  "what goes by a point that went into a later one": following("p1", "p4"),
  "what goes by a point that went into an earlier one": following("p3", "p1"),
  "an imported drawing": [brought, broughtInPython],
  "the same drawing again, under another name": [
    broughtIn(brought),
    `${broughtInPython}bring_in()`,
  ],
  "a drawing on a place that rounds to two sides": [
    inSketch(
      plates,
      (sketch, file) =>
        withLines(file, sketch, gasket, { scale: 1, shift: [1 / 128, -3 / 128] }).sketch,
    ),
    broughtInPython.replace("25.4, (-1 / 3, 200)", "1, (1 / 128, -3 / 128)"),
  ],
  "another name for a drawing, though a line has that id": [
    edits.changeIds(brought, renamedDrawing),
    `${broughtInPython}
from everydaycad import apart
ids = ${JSON.stringify(renamedDrawing)}
apart.rename(model.file, {tuple(each["where"]): each["id"] for each in ids})`,
  ],
  "a drawing that is let go": [
    inSketch(brought, (sketch) => letGo(sketch, "gasket")),
    `${broughtInPython}sketch.let_go("gasket")`,
  ],
  "a copy of a whole drawing": [
    inSketch(
      brought,
      (sketch, file) => withCopy(file, sketch, broughtShapes(brought), [300, 0]).sketch,
    ),
    `${broughtInPython}sketch.copy(shapes, by=(300, 0))`,
  ],
  "a copy of some of a drawing, which is loose": [
    inSketch(
      brought,
      (sketch, file) => withCopy(file, sketch, broughtShapes(brought).slice(1, 4), [300, 0]).sketch,
    ),
    `${broughtInPython}sketch.copy(shapes[1:4], by=(300, 0))`,
  ],
  "the handles of a drawing that turns by one of its lines": [
    inSketch(brought, (sketch) => turnAlong(sketch, broughtShapes(brought).slice(0, 1), 30)),
    `import math
${broughtInPython}turn_along(sketch.data, shapes[:1], math.radians(30))`,
  ],
  "a line of a drawing that is bent": [
    inSketch(brought, (sketch) =>
      reshape.bendOrStraighten(sketch, placesIn(sketch), broughtShapes(brought)[0]!),
    ),
    `${broughtInPython}sketch.bend(shapes[0])`,
  ],
  "a gap that is closed in a drawing": [
    inSketch(brought, (sketch) => {
      const curve = sketch.shapes.findLast(({ kind }) => kind === "curve");
      const next =
        curve?.kind === "curve" && reshape.dissolve(sketch, placesIn(sketch), curve.start);
      if (!next || typeof next === "string") throw new Error(next || "There is no curve.");
      return next;
    }),
    `${broughtInPython}sketch.close_gap(sketch.shape(shapes[4]).start)`,
  ],
  "a renamed variable": [
    edits.changeVariable(plates, length, { name: "long" }),
    'model.rename_variable("length", "long")',
  ],
  "a copied document": [
    edits.duplicateDocument(edits.duplicateDocument(plates, "two-plates"), "two-plates"),
    `
document = model.documents["Two plates"]
document.duplicate()
document.duplicate()`,
  ],
};

/** These leave something that has to be pointed at something else. */
const TO_MEND = [
  "a step without what needs it, which stays",
  "a part, but not its plane that another part uses",
  "a part that goes, without its copies",
  "a copy that goes, without the copy of that",
];

const script = `
import json, sys
import everydaycad as ecad
from everydaycad import format
from everydaycad.rebuild import Memory

plates = open(sys.argv[1], encoding="utf-8").read()
memory = Memory()  # so that what is the same in many of these is only built once
results = {}
for name, (page, python, start) in json.load(sys.stdin).items():
    file, problems = format.parse(json.dumps(page))
    before = format.parse(json.dumps(start) if start else plates)[0]
    model = ecad.Model(before, memory=memory)
    scope = {"ecad": ecad, "json": json, "format": format, "model": model}
    if python is not None:
        exec(python, scope)
    ours, theirs = format.to_text(file), format.to_text(scope["model"].file)
    is_same = python is None or ours == theirs
    results[name] = {
        "different": [] if is_same else [ours, theirs],
        "problems": [str(problem) for problem in problems],
    }
lists = {name: sorted(getattr(format, name)) for name in ("SIZES", "GEOMETRY", "UNITS", "FUNCTIONS")}
print(json.dumps({"results": results, "lists": lists}))
`;

interface Output {
  results: Record<string, { different: string[]; problems: string[] }>;
  lists: Record<string, string[]>;
}

const sorted = (names: Iterable<string>) => [...names].toSorted();

test("the page and the Python API make the same changes", () => {
  const input = Object.fromEntries(
    Object.entries(changes).map(([name, [page, python, start]]) => [
      name,
      [page, python ?? null, start ?? null],
    ]),
  );
  const output = execFileSync(
    "uv",
    ["run", "--locked", "python", "-X", "utf8", "-c", script, example],
    { cwd: path.join(root, "engine"), input: JSON.stringify(input), encoding: "utf8" },
  );
  const { results, lists }: Output = JSON.parse(output);

  const wrong = Object.entries(results).filter(
    ([name, { different, problems }]) =>
      problems.length > 0 !== TO_MEND.includes(name) || different.length > 0,
  );
  expect(Object.keys(results)).toEqual(Object.keys(changes));
  expect(wrong).toEqual([]);
  expect(lists).toEqual({
    SIZES: sorted(edits.SIZES),
    GEOMETRY: sorted(edits.GEOMETRY),
    UNITS: sorted(edits.UNITS),
    FUNCTIONS: sorted(edits.FUNCTIONS),
  });
}, 60_000);

/** The corners of the outline that something else goes by. */
const used = (file: EcadFile) =>
  ["p1", "p2", "p3", "p4"].filter((id) =>
    edits.usesPoint(file, file.documents[0]!, "base-outline", id),
  );

test("the page knows which points later steps go by", () => {
  expect(used(pointedAt)).toEqual(["p1", "p2", "p3", "p4"]);
  const after = following("p3", "p1")[0];
  expect(used(after)).toEqual(["p1", "p2", "p4"]);
  expect(used(following("p1", "p4")[0])).toEqual(["p2", "p3", "p4"]);
  expect(JSON.stringify(after)).toContain("arm-outline/p1");
});

interface Schema {
  $defs: Record<string, { properties?: Record<string, object> }>;
}

/** The fields that hold one of these, directly, in a list or as one of several options. */
function fieldsWith(...types: string[]) {
  const file = path.join(root, "schema/ecad.schema.json");
  const schema: Schema = JSON.parse(readFileSync(file, "utf8"));
  const fields = Object.values(schema.$defs).flatMap(({ properties = {} }) =>
    Object.entries(properties)
      .filter(([, field]) =>
        types.some((type) => JSON.stringify(field).includes(`"#/$defs/${type}"`)),
      )
      .map(([name]) => name),
  );
  return sorted(new Set(fields));
}

test("every field in the schema that holds a size or refers to something is known", () => {
  // Otherwise a copy could still refer to the original.
  expect(fieldsWith("Size")).toEqual(sorted(edits.SIZES));
  expect(fieldsWith("Id")).toEqual(sorted(["id", "original", ...edits.PARTS, ...edits.STEPS]));
  const names = ["GeometryName", "FlatName", "StraightName", "DirectionName", "SketchReference"];
  expect(fieldsWith(...names)).toEqual(sorted(edits.GEOMETRY));
});

test("parts stay where joints put them once those go", () => {
  const [document] = shared.documents;
  const [first, second] = document!.parts;
  const there = { moved: [0, 0, 5] as [number, number, number] };
  const parts = settled(shared, document!.id, [
    { id: first!.id, was: first!.place, place: there },
    { id: second!.id, was: { moved: [9, 9, 9] }, place: there }, // The file says something newer.
  ]).documents[0]!.parts;
  expect(parts[0]).toEqual({ ...first, place: there });
  expect(parts[1]).toBe(second);
});
