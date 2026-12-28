import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import type { EcadFile, Position } from "@/format";
import { useServer } from "@/server/store";
import { newFile } from "@/state/edits";
import { openForTest } from "@/state/openForTest";

import { fileWith } from "./choices";
import type { Draft } from "./state";

/* Lets the engine build what a box and a cylinder leave in the file. */

const inPython = `
import json, sys, tempfile, pathlib
import everydaycad as ecad

found = []
for index, data in enumerate(json.load(sys.stdin)):
    path = pathlib.Path(tempfile.mkdtemp()) / "quick.ecad.json"
    path.write_text(json.dumps(data), encoding="utf8")
    model = ecad.open(path)
    [sketch] = model.sketches.values()
    # Another size has to leave the middle where it was.
    sketch.set_dimension("d1", 30)
    [part] = model.parts.values()
    box = part._drawn_solid.bounding_box()
    found.append({
        "problems": [str(problem) for problem in model.problems],
        "loose": sketch.loose,
        "freedoms": sketch.freedoms,
        "low": [round(value, 4) + 0.0 for value in box.min],
        "high": [round(value, 4) + 0.0 for value in box.max],
    })
print(json.dumps(found))
`;

const file: EcadFile = { ...newFile("Quick"), variables: [{ name: "wall", value: 4 }] };

function made(kind: Draft["kind"], at: Position, more: Partial<Draft> = {}) {
  openForTest(file);
  useServer.setState({ solids: null });
  const draft: Draft = {
    kind,
    documentId: file.documents[0]!.id,
    spot: { on: "XY", at },
    operation: "new",
    isOperationChosen: false,
    reverse: false,
    width: "20",
    depth: "12",
    diameter: "20",
    height: "10",
    isTouched: true,
    ...more,
  };
  return fileWith(draft, file, file.documents[0]!)!.file;
}

test("the sketch is held by its dimensions, and grows from its middle", () => {
  const files = [
    made("box", [0, 0]),
    made("box", [-7.5, 3], { depth: "wall * 2", height: "wall" }),
    made("box", [0, -4], { reverse: true }),
    made("cylinder", [0, 0]),
    made("cylinder", [6, 0]),
    made("cylinder", [-6, -8], { height: "wall" }),
  ];
  const held = { problems: [], loose: [], freedoms: [] };
  const found: unknown = JSON.parse(
    execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", inPython], {
      cwd: path.resolve(import.meta.dirname, "../../../engine"),
      input: JSON.stringify(files),
      encoding: "utf8",
    }),
  );
  expect(found).toEqual([
    { ...held, low: [-15, -6, 0], high: [15, 6, 10] },
    { ...held, low: [-22.5, -1, 0], high: [7.5, 7, 4] },
    { ...held, low: [-15, -10, -10], high: [15, 2, 0] },
    { ...held, low: [-15, -15, 0], high: [15, 15, 10] },
    { ...held, low: [-9, -15, 0], high: [21, 15, 10] },
    { ...held, low: [-21, -23, 0], high: [9, 7, 4] },
  ]);
}, 60_000);
