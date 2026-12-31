// @vitest-environment node
// Works out where sketches belong with the Python API as well, and compares the two.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import type { EcadDocument, EcadFile, Sketch, Step } from "../format";
import { belongingIn } from "./belonging";
import { planRemoval } from "./removing";

const root = path.resolve(import.meta.dirname, "../../..");

const sketch = (id: string, on = "XY", part?: string): Sketch => ({
  id,
  name: id,
  kind: "sketch",
  ...(part && { part }),
  on,
  points: [{ id: "p1", at: [0, 0] }],
  shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
  constraints: [],
  dimensions: [],
});
const push = (id: string, part: string, from: string, operation: "new" | "cut" = "cut"): Step => ({
  id,
  name: id,
  kind: "extrude",
  part,
  operation,
  sketch: from,
  extent: { kind: "distance", distance: 10 },
});
const plane = (id: string, on: string, part?: string): Step => ({
  id,
  name: id,
  kind: "plane",
  ...(part && { part }),
  place: { kind: "lean", on, offset: 5 },
});

const document: EcadDocument = {
  id: "d",
  name: "D",
  parts: [
    { id: "base", name: "Base" },
    { id: "arm", name: "Arm" },
  ],
  steps: [
    sketch("unused"),
    sketch("early"),
    sketch("shared"),
    sketch("guide"),
    sketch("under-loose"),
    sketch("under-inner"),
    sketch("outline", "XY", "base"),
    push("slab", "base", "outline", "new"),
    sketch("arm-outline", "XY", "arm"),
    push("lever", "arm", "arm-outline", "new"),
    // By way of another sketch, a plane in no part, and a plane in a part.
    {
      ...sketch("on-guide"),
      constraints: [{ id: "c1", kind: "equal", items: ["o1", "guide/o1"] }],
    },
    plane("loose", "under-loose/o1"),
    plane("inner", "under-inner/o1", "arm"),
    push("one", "base", "early"),
    push("again", "base", "early"),
    push("two", "base", "shared"),
    push("three", "arm", "shared"),
    push("four", "arm", "on-guide"),
  ],
  joints: [],
};

test("the app and Python agree on which part a sketch belongs to, and what goes with that", () => {
  const file: EcadFile = { version: 2, variables: [], documents: [document] };
  const script = `
import json, sys
from everydaycad import removing
from everydaycad.belonging import belonging_in
from everydaycad.format_types import EcadFile
file = EcadFile.model_validate(json.loads(sys.stdin.read()))
[document] = file.documents
gone = removing.plan(document, parts={"arm"})
print(json.dumps([belonging_in(document), gone.steps, gone.freed]))`;
  const output = execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", script], {
    cwd: path.join(root, "engine"),
    input: JSON.stringify(file),
    encoding: "utf8",
  });
  const homes = Object.fromEntries([...belongingIn(document)].map(([id, { part }]) => [id, part]));
  const { steps, freed } = planRemoval(document, { parts: ["arm"] });
  expect(homes).toEqual({
    early: "base",
    guide: "arm",
    "on-guide": "arm",
    "under-inner": "arm",
  });
  expect(steps).toEqual(expect.arrayContaining(["guide", "on-guide", "under-inner"]));
  expect(JSON.parse(output)).toEqual([homes, steps, freed]);
  expect(belongingIn(document).get("early")?.before).toBe("one");
});
