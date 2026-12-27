// @vitest-environment node
// Spots that are made here have to be found again by the engine, in the same place.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { Vector3 } from "three";
import { expect, test } from "vite-plus/test";

import type { NoteSpot } from "@/format";
import { readShapes, type Solid } from "@/server/shapes";
import type { Spotted } from "@/view/pick";

import { makeSpot } from "./spots";

const root = path.resolve(import.meta.dirname, "../../..");

const start = `
import base64, json, sys
import everydaycad as ecad
from everydaycad.drawing import draw
from everydaycad.format_types import NoteSpot
from everydaycad.rebuild import rebuild
from everydaycad.spots import find_spot, make_spot
from everydaycad.worker import Build, pack

drawings = []
for name in ("two-plates", "bracket", "swing-arm"):
    file = ecad.open(f"../examples/{name}.ecad.json").file
    parts = rebuild(file).parts
    drawings += [draw(f"{name}-{id}", part) for id, part in parts.items()]
`;
const send = `
message = pack(Build("a.ecad.json", "r", b""), drawings, [])
print(base64.b64encode(message).decode())`;
const find = `
measured = {drawing.part.id: drawing.measured for drawing in drawings}
results = []
for data, at in json.load(sys.stdin):
    spot = NoteSpot.model_validate(data)
    part = measured[spot.part]
    thing, place = find_spot(spot, part)
    ours = make_spot(spot.part, thing, place, part)
    results.append({"at": place, "same": ours.measured_from == spot.measured_from})
print(json.dumps(results))`;

const python = (script: string, input = "") =>
  execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", script], {
    cwd: path.join(root, "engine"),
    encoding: "utf8",
    maxBuffer: 1e9,
    input,
  });

/** A click on each thing of a part: in the middle of a triangle, along an edge, and on a corner. */
function clicksOn({ id: part, faces, edges, corners, positions, triangles }: Solid): Spotted[] {
  const point = (index: number) => new Vector3().fromArray(positions, triangles[index]! * 3);
  return [
    ...faces.map(({ name, start: first, triangles: count }) => {
      const at = (first + Math.floor(count / 3)) * 3;
      const place = point(at)
        .add(point(at + 1))
        .add(point(at + 2))
        .divideScalar(3);
      return { thing: { kind: "face", part, name } as const, place };
    }),
    ...edges.map(({ name, line }) => {
      const [a, b] = [new Vector3().fromArray(line), new Vector3().fromArray(line, 3)];
      return { thing: { kind: "edge", part, name } as const, place: a.lerp(b, 0.7) };
    }),
    ...corners.map(({ name, at }) => ({
      thing: { kind: "corner", part, name } as const,
      place: new Vector3(...at),
    })),
  ];
}

test("the engine finds every spot that was clicked here", () => {
  const { buffer } = Uint8Array.from(Buffer.from(python(start + send), "base64"));
  const solids = readShapes(buffer).parts;
  const clicks = solids.flatMap((solid) =>
    clicksOn(solid).flatMap((click): [NoteSpot, Vector3][] => {
      const spot = makeSpot(click, solid);
      return typeof spot === "string" ? [] : [[spot, click.place]];
    }),
  );
  const results: { at: [number, number, number]; same: boolean }[] = JSON.parse(
    python(start + find, JSON.stringify(clicks)),
  );

  expect(clicks.length).toBeGreaterThan(100);
  const wrong = clicks.flatMap(([spot, place], index) => {
    const { at, same } = results[index]!;
    // Round things are drawn with flat pieces, so a click is a little off. A spot that is about all of
    // something can be anywhere on it.
    const off = spot.offset || spot.kind === "corner" ? place.distanceTo(new Vector3(...at)) : 0;
    return off < 0.1 && same ? [] : [{ spot, off, same }];
  });
  expect(wrong).toEqual([]);
}, 120_000);
