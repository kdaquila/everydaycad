// @vitest-environment node
// The side lines that the page offers have to be those that the engine finds by their names.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { Vector3 } from "three";
import { expect, test } from "vite-plus/test";

import { readShapes } from "@/server/shapes";

import type { Plane } from "./plane";
import { isSameSide, readSide, sideCalled, sidesOf } from "./sides";

const root = path.resolve(import.meta.dirname, "../../..");
const script = `
import base64, json, math
import everydaycad as ecad
from build123d import Plane
from everydaycad.drawing import draw
from everydaycad.rebuild import rebuild
from everydaycad.sides import side_line, side_names
from everydaycad.told import OnSide
from everydaycad.worker import Build, pack

drawings = []
for name in ("two-plates", "bracket", "swing-arm"):
    parts = rebuild(ecad.open(f"../examples/{name}.ecad.json").file).parts
    drawings += [draw(f"{name}-{id}", part) for id, part in parts.items()]

model = ecad.new("Round")
def pin(name, size=20, at=(0, 0), on="XY", **more):
    part = model.add_part(name)
    outline = part.add_sketch(f"{name} outline", on=on)
    outline.circle(size, at=at)
    part.extrude(outline, 30, name=name, **more)
    return part
for taper in (-60, -20, 10, 15):
    pin(f"Cone {taper + 90}", taper=taper, at=(7, 3))
leaning = model.add_plane("Leaning", toward_x=25, toward_y=40, offset=9)
pin("Leaning pin", on=leaning.plane)
pin("Far away", size=2, at=(900, 700))
# A slot in one side, a flat, a hole across, and an end that is cut at a slant.
def cut(part, name, points, on="XZ"):
    sketch = part.add_sketch(name, on=on)
    sketch.path(points, closed=True)
    part.cut(sketch, 200, back=200, name=name)
cut(pin("Slotted"), "Slot", [(6, 8), (15, 8), (15, 14), (6, 14)])
cut(pin("Flat"), "Flatten", [(6, -5), (15, -5), (15, 22), (6, 22)])
cut(pin("Slanted"), "Slant", [(-20, 10), (20, 25), (20, 50), (-20, 50)])
# It ends right where the side lines are.
cut(pin("Half"), "Halve", [(-20, -5), (20, -5), (20, 0), (-20, 0)], on="XY")
across = pin("Drilled")
drill = across.add_sketch("Drill", on="YZ")
drill.circle(5, at=(0, 12))
across.cut(drill, 200, back=200, name="Drill hole")
# Its wall only touches the side of the pin.
touched = pin("Touched")
touching = touched.add_sketch("Touch", on="XZ")
touching.circle(6, at=(7, 15))
touched.cut(touching, 200, back=200, name="Touching hole")
spike = model.add_part("Spike")
outline = spike.add_sketch("Spike outline", on="XZ")
outline.path([(0, 0), (10, 0), (0, 25)], closed=True)
spike.revolve(outline, "Z", name="Spike")
drawings += [draw(f"round-{id}", part) for id, part in rebuild(model.file).parts.items()]

def tipped(degrees):
    turn = math.radians(degrees)
    return Plane((3, 1, 2), (1, 0, 0), (0, -math.sin(turn), math.cos(turn)))
planes = [Plane.XY, Plane.XZ, Plane.YZ, Plane((1, 2, 3), (1, 1, 0), (1, -1, 0.5))]
planes += [tipped(degrees) for degrees in (8, 25, 59, 61, 85, 120, 155)]

def seen(plane, face):
    return {
        name: [[tuple(at) for at in piece] for piece in side_line(plane, face.exact, OnSide(face.name, name[name.rindex("[side ") + 6 : -1]))]
        for name in side_names(plane, face.exact, face.name)
        if not face.name.endswith(")") or " of " not in face.name
    }

answer = [
    {
        "at": tuple(plane.origin), "x": tuple(plane.x_dir), "y": tuple(plane.y_dir), "out": tuple(plane.z_dir),
        "sides": [[seen(plane, face) for face in drawing.measured.faces] for drawing in drawings],
    }
    for plane in planes
]
message = base64.b64encode(pack(Build("a.ecad.json", "r", b""), drawings, [], [])).decode()
print(json.dumps({"message": message, "answer": answer}))`;

type Place = [number, number, number];
interface Seen {
  at: Place;
  x: Place;
  y: Place;
  out: Place;
  /** For each part and face, the pieces of each side line by its name. */
  sides: Record<string, [Place, Place][]>[][];
}

const { message, answer }: { message: string; answer: Seen[] } = JSON.parse(
  execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", script], {
    cwd: path.join(root, "engine"),
    encoding: "utf8",
    maxBuffer: 1e9,
    timeout: 60_000,
  }),
);
const { parts } = readShapes(new Uint8Array(Buffer.from(message, "base64")).buffer);

test("side lines are the same here as in the engine", () => {
  const wrong: unknown[] = [];
  const count = { lines: 0, cones: 0, pieces: 0 };
  for (const { at, x, y, out, sides } of answer) {
    const [a, b, c, d] = [at, x, y, out].map((place) => new Vector3(...place));
    const plane: Plane = { at: a!, x: b!, y: c!, out: d! };
    for (const [index, solid] of parts.entries())
      for (const [nth, face] of solid.faces.entries()) {
        const ours = sidesOf(plane, solid, face);
        const theirs = sides[index]![nth]!;
        const where = `${solid.id} from ${out.join(" ")}`;
        if (
          ours
            .map(({ name }) => name)
            .toSorted()
            .join() !== Object.keys(theirs).toSorted().join()
        )
          wrong.push([where, ours.map(({ name }) => name), Object.keys(theirs)]);
        for (const { name, stretches } of ours) {
          const exact = theirs[name] ?? [];
          // The page only has places along a slanted end.
          const isNear =
            exact.length === stretches.length &&
            stretches.every(
              ([start, end], piece) =>
                start.distanceTo(new Vector3(...exact[piece]![0])) < 0.02 &&
                end.distanceTo(new Vector3(...exact[piece]![1])) < 0.02,
            );
          if (!isNear) wrong.push([where, name, stretches, exact]);
          const found = sideCalled(plane, [solid], readSide(name)!);
          if (found?.length !== stretches.length) wrong.push([where, name, "isn't found"]);
          count.lines++;
          if (face.cone) count.cones++;
          if (stretches.length > 1) count.pieces++;
        }
      }
  }
  expect(wrong).toEqual([]);
  expect(count.lines).toBeGreaterThan(200);
  expect(count.cones).toBeGreaterThan(40);
  expect(count.pieces).toBeGreaterThan(2);
});

test("a seam of a round face is no edge here", () => {
  const seams = parts.flatMap(({ edges }) => edges.filter(({ faces: [a, b] }) => a === b));
  expect(seams).toEqual([]);
});

test("the same side can be said in other words", () => {
  expect(isSameSide("a/o1[side x]", "a/o1[side x and y]")).toBe(true);
  expect(isSameSide("a/o1[side x]", "a/o1[side -x and y]")).toBe(false);
  expect(isSameSide("a/o1[side x]", "b/o1[side x]")).toBe(false);
  expect(isSameSide("a/o1", "a/o1")).toBe(false);
});
