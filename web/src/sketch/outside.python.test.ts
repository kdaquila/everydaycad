// @vitest-environment node
// What the page shows of an edge or face has to be what the engine holds a sketch to.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { Vector3 } from "three";
import { expect, test } from "vite-plus/test";

import type { OutsideShape } from "@/server/messages";
import { readShapes } from "@/server/shapes";

import { seenAsFace, seenFrom } from "./outside";
import type { Plane } from "./plane";

const root = path.resolve(import.meta.dirname, "../../..");
const script = `
import base64, json, math
import everydaycad as ecad
from build123d import Plane
from everydaycad.drawing import draw
from everydaycad.places import seen_as_face, seen_from
from everydaycad.rebuild import rebuild
from everydaycad.worker import Build, pack

planes = [Plane((5, 3, 2)), Plane.XZ, Plane((1, 2, 3), (1, 1, 0), (1, -1, 0.5))]
drawings = []
for name in ("two-plates", "bracket", "swing-arm"):
    parts = rebuild(ecad.open(f"../examples/{name}.ecad.json").file).parts
    drawings += [draw(f"{name}-{id}", part) for id, part in parts.items()]

exact = lambda each: each.exact

# Round faces that stand straight up from planes that lean.
pins = ecad.new("Pins")
for number, (x, y) in enumerate([(30, 0), (50, 0), (20, 35)]):
    part = pins.add_part(f"Pin {number}")
    lean = part.add_plane(f"Lean {number}", toward_x=x, toward_y=y)
    round = part.add_sketch(f"Round {number}", on=lean)
    round.circle(6, at=(4, 9))
    part.extrude(round, 10)
    way = (math.tan(math.radians(x)), math.tan(math.radians(y)), 1)
    planes.append(Plane((3, 1, 2), z_dir=way))
drawings += [draw(f"pins-{id}", part) for id, part in rebuild(pins.file).parts.items()]

def plain(fixed):
    return fixed and {"points": fixed.points, "radius": fixed.radius}

seen = [
    {
        "at": tuple(plane.origin),
        "x": tuple(plane.x_dir),
        "y": tuple(plane.y_dir),
        "out": tuple(plane.z_dir),
        "faces": [[plain(seen_as_face(plane, f)) for f in map(exact, d.measured.faces)] for d in drawings],
        "edges": [[plain(seen_from(plane, e)) for e in map(exact, d.measured.edges)] for d in drawings],
    }
    for plane in planes
]
message = base64.b64encode(pack(Build("a.ecad.json", "r", b""), drawings, [])).decode()
print(json.dumps({"seen": seen, "message": message}))`;

type Place = [number, number, number];
type Seen = (OutsideShape | null)[][];
interface Answer {
  message: string;
  seen: { at: Place; x: Place; y: Place; out: Place; faces: Seen; edges: Seen }[];
}

const numbersOf = (shape: OutsideShape) => [...shape.points.flat(), shape.radius ?? 0];

/**
 * The page measures on a drawing that was rounded, so it is only nearly the same. Least of all where
 * a face with a round edge ends, as both only try some places along that.
 */
function isNear(ours: OutsideShape | undefined, theirs: OutsideShape | null) {
  if (!ours || !theirs) return !ours && !theirs;
  const others = numbersOf(theirs);
  const numbers = numbersOf(ours);
  return (
    numbers.length === others.length &&
    numbers.every((value, index) => Math.abs(value - others[index]!) < 5e-3)
  );
}

test("edges and faces are seen from a sketch as the engine sees them", () => {
  const answer: Answer = JSON.parse(
    execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", script], {
      cwd: path.join(root, "engine"),
      encoding: "utf8",
      maxBuffer: 1e9,
    }),
  );
  const bytes = new Uint8Array(Buffer.from(answer.message, "base64"));
  const { parts } = readShapes(bytes.buffer);
  const wrong: unknown[] = [];
  const count = { faces: 0, edges: 0, round: 0 };
  for (const { at, x, y, out, faces, edges } of answer.seen) {
    const [a, b, c, d] = [at, x, y, out].map((place) => new Vector3(...place));
    const plane: Plane = { at: a!, x: b!, y: c!, out: d! };
    for (const [index, solid] of parts.entries()) {
      for (const [nth, face] of solid.faces.entries()) {
        const ours = seenAsFace(plane, solid, face);
        const theirs = faces[index]![nth]!;
        if (!isNear(ours, theirs)) wrong.push([`${solid.id} ${face.name}`, ours, theirs]);
        if (ours) count[ours.radius === undefined ? "faces" : "round"]++;
      }
      for (const [nth, edge] of solid.edges.entries()) {
        const ours = seenFrom(plane, edge);
        const theirs = edges[index]![nth]!;
        if (!isNear(ours, theirs)) wrong.push([`${solid.id} ${edge.name}`, ours, theirs]);
        if (ours) count.edges++;
      }
    }
  }
  expect(wrong).toEqual([]);
  expect(count.faces).toBeGreaterThan(10);
  expect(count.round).toBeGreaterThan(5);
  expect(count.edges).toBeGreaterThan(20);
}, 60_000);
