// @vitest-environment node
// Makes the same changes with the Python API, and compares the files.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import type { EcadFile, Sketch } from "../format";
import { type Corner, Draft } from "../sketch/tools/shapes/draft";
import * as shapes from "../sketch/tools/shapes/shapes";
import { type From, type Landing, place } from "../sketch/tools/editing/penPath";
import { turnAlong, withCopy, withFix } from "../sketch/moving/pieces";
import * as edits from "./edits";

const root = path.resolve(import.meta.dirname, "../../..");
const example = path.join(root, "examples/two-plates.ecad.json");
const plates: EcadFile = JSON.parse(readFileSync(example, "utf8"));
const [length, pin] = plates.variables;
if (!length || !pin) throw new Error("The example has changed.");

/** The example with everything that a file can leave out and the page has no controls for. */
function withExtras(): EcadFile {
  const file = structuredClone(plates);
  const [document] = file.documents;
  const [sketch, extrude] = document?.steps ?? [];
  if (!document?.parts[0] || sketch?.kind !== "sketch" || extrude?.kind !== "extrude")
    throw new Error("The example has changed.");
  document.parts[0].note = "Birch, along the length";
  if (sketch.shapes[0]) sketch.shapes[0].name = "length";
  if (sketch.dimensions[0]) sketch.dimensions[0].note = "The length of the tray";
  extrude.extent = { kind: "distance", distance: 4, back: "length / 30" };
  extrude.keep_lines = true;
  return file;
}
const extrasInPython = `
base = model.parts["base"]
base.note = "Birch, along the length"
sketch = model.sketches["base-outline"]
sketch.name_shape("l1", "length")
sketch.set_dimension("d1", "length", note="The length of the tray")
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
    ["notes/rounder-here-please-by", "note-2"],
  ] as const
).map(([where, id]) => ({ where: ["documents", "two-plates", ...where.split("/")], id }));

/** The example with two notes. */
const noted = edits.addNote(
  edits.addNote(plates, "two-plates", {
    text: "Rounder here, please: by hand",
    spot: {
      part: "base",
      kind: "face",
      on: "base/top",
      measured_from: "base/top & base-hole/o1",
      offset: [-4, 0, 0],
      facing: [0, 0, 1],
    },
  }),
  "two-plates",
  {
    text: "Rounder here, please: again",
    spot: { part: "base", kind: "corner", on: "base/l1 & base/l2 & base/top" },
  },
);

/** Each change made here, and in Python. Without Python, the result only has to make sense. */
const changes: Record<string, [EcadFile, python?: string]> = {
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
      edits.addPlane(plates, "two-plates", {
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
  "a new variable": [
    edits.addVariable(plates, { name: "gap", value: "length / 3", note: "Air" }),
    'model.set_variable("gap", "length / 3", note="Air")',
  ],
  "a variable without a note": [
    edits.addVariable(plates, { name: "gap", value: 2, note: "" }),
    'model.set_variable("gap", 2)',
  ],
  "another value, keeping the note": [
    edits.changeVariable(plates, pin, { value: edits.toSize("7.0") }),
    'model.set_variable("pin", 7.0)',
  ],
  "another note": [
    edits.changeVariable(plates, length, { note: "Of the base" }),
    'model.set_variable("length", 60, note="Of the base")',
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
    edits.pickAreas(plates, "base", [["l1", "l2", "l3", "l4"], ["-l1"]]),
    'model.extrudes["base"].pick_areas([["l1", "l2", "l3", "l4"], ["-l1"]])',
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
    edits.addPlane(plates, "two-plates", {
      name: "Tilt",
      place: { kind: "lean", on: "XY", at: [0, 0], toward_x: 5, toward_y: 0 },
    }),
    'model.add_plane("Tilt", toward_x=5)',
  ],
  "a plane that leans both ways from an edge": [
    edits.addPlane(plates, "two-plates", {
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
    edits.changePlane(
      edits.addSketch(
        edits.addPlane(plates, "two-plates", {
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
  "a copied document with a plane": [
    edits.duplicateDocument(
      edits.addSketch(
        edits.addPlane(plates, "two-plates", {
          name: "Tilt",
          place: { kind: "lean", on: "base/top", toward_x: "length / 12" },
        }),
        "two-plates",
        { name: "Pin", on: "tilt/plane" },
      ),
      "two-plates",
    ),
  ],
  "notes on a face and a corner": [
    noted,
    `
base = model.parts["base"]
base.add_note("Rounder here, please: by hand", "base/top", (46, 20, 4))
base.add_note("Rounder here, please: again", "base/l1 & base/l2 & base/top")`,
  ],
  "a note that was changed, moved and done": [
    edits.changeNote(
      edits.changeNote(noted, "two-plates", "rounder-here-please-by", {
        text: "Flatter",
        spot: { part: "base", kind: "face", on: "base/l4" },
      }),
      "two-plates",
      "rounder-here-please-again",
      { done: true },
    ),
    `
base = model.parts["base"]
note = base.add_note("Rounder here, please: by hand", "base/top", (46, 20, 4))
note.text = "Flatter"
note.pin("base/l4")
base.add_note("Rounder here, please: again", "base/l1 & base/l2 & base/top").done = True`,
  ],
  "a note that was opened again, and one that was deleted": [
    edits.removeNote(
      edits.changeNote(
        edits.changeNote(noted, "two-plates", "rounder-here-please-by", { done: true }),
        "two-plates",
        "rounder-here-please-by",
        { done: false },
      ),
      "two-plates",
      "rounder-here-please-again",
    ),
    'model.parts["base"].add_note("Rounder here, please: by hand", "base/top", (46, 20, 4))',
  ],
  "no notes any more": [
    edits.removeNote(
      edits.removeNote(noted, "two-plates", "rounder-here-please-by"),
      "two-plates",
      "rounder-here-please-again",
    ),
    "",
  ],
  "new ids for a note and what it is on": [
    edits.changeIds(noted, newIds),
    `
from everydaycad import apart
base = model.parts["base"]
base.add_note("Rounder here, please: by hand", "base/top", (46, 20, 4))
base.add_note("Rounder here, please: again", "base/l1 & base/l2 & base/top")
ids = ${JSON.stringify(newIds)}
apart.rename(model.file, {tuple(each["where"]): each["id"] for each in ids})`,
  ],
  "a copied document with notes": [edits.duplicateDocument(noted, "two-plates")],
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
import json
text = format.to_text(model.file).replace('"name": "length", "value"', '"name": "long", "value"')
for old, new in (('"length"', '"long"'), ('"length ', '"long '), ('"name": "long", "kind"', '"name": "length", "kind"')):
    text = text.replace(old, new)
model.file = format.parse(text)[0]`,
  ],
  "a copied document that keeps its extras": [edits.duplicateDocument(withExtras(), "two-plates")],
  "a copy of a shape, without its tie to the origin": [
    edits.changeSketch(
      plates,
      "base-outline",
      (sketch) => withCopy(plates, sketch, outline, [70.25, -5]).sketch,
    ),
    'model.sketches["base-outline"].copy(["l1", "l2", "l3", "l4"], by=(70.25, -5))',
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
  "a renamed variable": [edits.changeVariable(plates, length, { name: "long" })],
  "a copied document": [
    edits.duplicateDocument(edits.duplicateDocument(plates, "two-plates"), "two-plates"),
  ],
};

const script = `
import json, sys
import everydaycad as ecad
from everydaycad import format

results = {}
for name, (page, python) in json.load(sys.stdin).items():
    file, problems = format.parse(json.dumps(page))
    scope = {"ecad": ecad, "json": json, "format": format, "model": ecad.open(sys.argv[1])}
    if python is not None:
        exec(python, scope)
    results[name] = {
        "page": format.to_text(file),
        "python": format.to_text(scope["model"].file) if python is not None else None,
        "problems": [str(problem) for problem in problems],
    }
lists = {name: sorted(getattr(format, name)) for name in ("SIZES", "GEOMETRY", "UNITS", "FUNCTIONS")}
print(json.dumps({"results": results, "lists": lists}))
`;

interface Output {
  results: Record<string, { page: string; python: string | null; problems: string[] }>;
  lists: Record<string, string[]>;
}

const sorted = (names: Iterable<string>) => [...names].toSorted();

test("the page and the Python API make the same changes", () => {
  const input = Object.fromEntries(
    Object.entries(changes).map(([name, [page, python]]) => [name, [page, python ?? null]]),
  );
  const output = execFileSync(
    "uv",
    ["run", "--locked", "python", "-X", "utf8", "-c", script, example],
    { cwd: path.join(root, "engine"), input: JSON.stringify(input), encoding: "utf8" },
  );
  const { results, lists }: Output = JSON.parse(output);

  const wrong = Object.entries(results).filter(
    ([, { page, python, problems }]) => problems.length > 0 || (python !== null && page !== python),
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
  expect(fieldsWith("Id")).toEqual(sorted(["id", ...edits.PARTS, ...edits.STEPS]));
  expect(fieldsWith("GeometryName", "SketchReference")).toEqual(sorted(edits.GEOMETRY));
});
