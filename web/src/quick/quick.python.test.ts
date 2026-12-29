import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import type { EcadFile, Position, Sketch } from "@/format";
import { useServer } from "@/server/store";
import { newFile } from "@/state/edits";
import { openForTest } from "@/state/openForTest";

import { fileWith } from "./choices";
import type { Draft } from "./state";

/* Lets the engine build what the quick solids leave in the file. */

const route: Sketch = {
  id: "route",
  name: "Route",
  kind: "sketch",
  on: "XZ",
  points: Object.entries({
    p1: [5, 0],
    p2: [5, 40],
    p3: [85, 40],
    p4: [-50, 3],
    p5: [-90, 3],
    p6: [-70, 3],
    p7: [7, -100],
  }).map(([id, [x = 0, y = 0]]) => ({ id, at: [x, y] })),
  shapes: [
    { id: "l1", kind: "line", start: "p1", end: "p2" },
    { id: "l2", kind: "line", start: "p2", end: "p3" },
    { id: "a1", kind: "arc", center: "p6", start: "p4", end: "p5" },
    { id: "o1", kind: "circle", center: "p7", radius: 40 },
  ],
  constraints: [],
  dimensions: [],
};
const along = (...items: string[]) => ({
  path: items.map((item, index) => ({ id: `s${index + 1}`, on: `route/${item}` })),
});

const inPython = `
import json, sys, tempfile, pathlib
import everydaycad as ecad

found = []
for index, data in enumerate(json.load(sys.stdin)):
    path = pathlib.Path(tempfile.mkdtemp()) / "quick.ecad.json"
    path.write_text(json.dumps(data), encoding="utf8")
    first = [str(problem) for problem in ecad.open(path).problems]
    model = ecad.open(path)
    sketch = [*model.sketches.values()][-1]
    # Another size has to leave the middle where it was.
    sketch.set_dimension("d1", 30)
    [part] = model.parts.values()
    box = part._drawn_solid.bounding_box()
    found.append({
        "problems": first + [str(problem) for problem in model.problems],
        "loose": sketch.loose,
        "freedoms": sketch.freedoms,
        "low": [round(value, 4) + 0.0 for value in box.min],
        "volume": round(part._drawn_solid.volume),
        "high": [round(value, 4) + 0.0 for value in box.max],
    })
print(json.dumps(found))
`;

const plain: EcadFile = { ...newFile("Quick"), variables: [{ name: "wall", value: 4 }] };
/** With a sketch that has two lines, half a circle and a circle to go along. */
const withPaths: EcadFile = {
  ...plain,
  documents: plain.documents.map((document) => ({ ...document, steps: [route] })),
};

function made(kind: Draft["kind"], at: Position, more: Partial<Draft> = {}, file = plain) {
  openForTest(file);
  useServer.setState({ solids: null });
  const draft: Draft = {
    kind,
    documentId: file.documents[0]!.id,
    spot: { on: "XY", at },
    operation: "new",
    isOperationChosen: false,
    reverse: false,
    path: [],
    corners: "round",
    isPickingPath: false,
    width: "20",
    depth: "12",
    diameter: "20",
    height: "10",
    wall: "1",
    wire: "2",
    pitch: "wall",
    turns: "3",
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
    made("sphere", [3, 0]),
    made("coil", [0, 0]),
    made("coil", [3, -4], { reverse: true, pitch: "5", turns: "wall / 2" }),
    made("pipe", [0, 0], along("l2", "l1"), withPaths),
    made("pipe", [0, 0], { ...along("l1", "l2"), corners: "sharp", wall: "wall" }, withPaths),
    made("pipe", [0, 0], { ...along("a1"), wall: "0" }, withPaths),
    made("pipe", [0, 0], along("o1"), withPaths),
  ];
  const held = { problems: [], loose: [], freedoms: [] };
  const found: unknown = JSON.parse(
    execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", inPython], {
      cwd: path.resolve(import.meta.dirname, "../../../engine"),
      input: JSON.stringify(files),
      encoding: "utf8",
    }),
  );
  expect(found).toMatchObject([
    { ...held, low: [-15, -6, 0], high: [15, 6, 10] },
    { ...held, low: [-22.5, -1, 0], high: [7.5, 7, 4] },
    { ...held, low: [-15, -10, -10], high: [15, 2, 0] },
    { ...held, low: [-15, -15, 0], high: [15, 15, 10] },
    { ...held, low: [-9, -15, 0], high: [21, 15, 10] },
    { ...held, low: [-21, -23, 0], high: [9, 7, 4] },
    { ...held, low: [-12, -15, -15], high: [18, 15, 15], volume: 14137 },
    // The middle of the wire is on the plane, so half of it is below.
    { ...held, low: [-16, -16, -1], high: [16, 16, 13], volume: 888 },
    { ...held, low: [-13, -20, -11], high: [19, 12, 1], volume: 592 },
    { ...held, low: [-10, -15, 0], high: [85, 15, 55], volume: 10752 },
    { ...held, low: [-10, -15, 0], high: [85, 15, 55], volume: 39207 },
    { ...held, low: [-105, -15, 3], high: [-35, 15, 38], volume: 44413 },
    { ...held, low: [-48, -15, -155], high: [62, 15, -45], volume: 22897 },
  ]);
}, 60_000);
