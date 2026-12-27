// @vitest-environment node
// Makes the same changes with the Python API, and compares the files.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import type { EcadFile } from "../format";
import * as edits from "./edits";

const root = path.resolve(import.meta.dirname, "../../..");
const example = path.join(root, "examples/two-plates.ecad.json");
const plates: EcadFile = JSON.parse(readFileSync(example, "utf8"));
const [length, pin] = plates.variables;
if (!length || !pin) throw new Error("The example has changed.");

/** A file with a document of this name, twice. The second one needs another id. */
const twice = (name: string) => edits.addDocument(edits.newFile(name), name);
const twiceInPython = (name: string) => `
model = ecad.new(${JSON.stringify(name)})
id = format.new_id(model.file, "document", ${JSON.stringify(name)})
document = model.file.documents[0].model_copy(update={"id": id})
model.file.documents.append(document)`;

/** Each change made here, and in Python. Without Python, the result only has to make sense. */
const changes: Record<string, [EcadFile, python?: string]> = {
  "a new file": [edits.newFile("Two plates"), 'model = ecad.new("Two plates")'],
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
  "a sketch on a plane": [
    edits.addSketch(plates, "two-plates", { name: "Sketch 1", on: "XZ" }),
    'model.add_sketch("Sketch 1", on="XZ")',
  ],
  "a sketch on a face": [
    edits.addSketch(plates, "two-plates", { name: "Arm", on: "arm/top", part: "arm" }),
    'model.parts["arm"].add_sketch("Arm", on=model.extrudes["arm"].top)',
  ],
  "a new point in a sketch": [
    edits.changeSketch(plates, "base-outline", (sketch) => ({
      ...sketch,
      points: [...sketch.points, { id: edits.newItemId(plates, sketch, "p"), at: [1, 2] }],
    })),
    'model.sketches["base-outline"]._point(1, 2)',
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
    scope = {"ecad": ecad, "format": format, "model": ecad.open(sys.argv[1])}
    if python:
        exec(python, scope)
    results[name] = {
        "page": format.to_text(file),
        "python": format.to_text(scope["model"].file) if python else None,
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
