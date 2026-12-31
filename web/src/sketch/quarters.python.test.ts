// @vitest-environment node
// The quarters of a tilted circle that the page offers have to be those that the engine finds by their names.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { Vector3 } from "three";
import { expect, test } from "vite-plus/test";

import type { OutsideShape } from "@/server/messages";
import { type Edge, readShapes } from "@/server/shapes";

import { wholeFrom } from "./outside";
import type { Plane } from "./plane";
import {
  pairQuarters,
  quarterNames,
  quartersOf,
  readQuarter,
  TILTED,
  whichQuarters,
} from "./quarters";

const root = path.resolve(import.meta.dirname, "../../..");
const script = `
import base64, json, random
import everydaycad as ecad
from build123d import Plane, Vector
from everydaycad.drawing import draw
from everydaycad.places import all_of
from everydaycad.quarters import quarter_names, quarters, which_quarters
from everydaycad.rebuild import rebuild
from everydaycad.worker import Build, pack

model = ecad.new("Pegs")
part = model.add_part("Peg")
outline = part.add_sketch("Outline")
outline.circle(20, at=(5, 3))
part.extrude(outline, 30, name="Peg")
# A rim that is an ellipse.
cutter = part.add_sketch("Cutter", on="XZ")
cutter.path([(-20, 12), (30, 24), (30, 60), (-20, 60)], closed=True)
part.cut(cutter, 100, back=100, name="Slant")
part = model.add_part("Leaning")
outline = part.add_sketch("Round", on=part.add_plane("Lean", toward_x=25, toward_y=40, offset=9))
outline.circle(7, at=(100, 70))
part.extrude(outline, 30, name="Leaning")
drawings = [draw(id, part) for id, part in rebuild(model.file).parts.items()]

rng = random.Random(392)
ways = [(1, 1, 1), (1, -1, 0), (0, 1, 1), (1e-5, 0, 1), (0, 1, 1e-5), (0, 1, 1e-7), (0, 0, 1), (1, 0, 0), (-0.24, 0, 1)]
ways += [tuple(rng.gauss(0, 1) for _ in range(3)) for _ in range(40)]
planes = [Plane((1, 2, 3), z_dir=way) for way in ways]
WORDS = [["x"], ["-y and z"], ["x and y"], ["x and -y and z"], ["x and y", "x and -y", "-x and y", "-x and -y"]]
WORDS += [["x", "x and y", "y"], ["y", "-y", "z", "-z", "x"]]

def seen(plane, edge):
    whole = all_of(plane, edge)
    if not isinstance(whole, str):
        return {"whole": whole.points, "quarters": {}, "fits": []}
    found = quarters(plane, edge)
    names = quarter_names(plane, edge, "it")
    return {
        "whole": whole,
        "quarters": {name: {"points": it.seen.points, "rho": it.seen.rho} for name, it in zip(names, found)},
        "fits": [[None if at is None else names[at] for at in which_quarters(found, words)] for words in WORDS],
    }

answer = [
    {
        "at": tuple(plane.origin), "x": tuple(plane.x_dir), "y": tuple(plane.y_dir), "out": tuple(plane.z_dir),
        "seen": [[seen(plane, edge.exact) for edge in it.measured.edges if edge.exact.is_closed] for it in drawings],
    }
    for plane in planes
]
message = base64.b64encode(pack(Build("a.ecad.json", "r", b""), drawings, [], [])).decode()
print(json.dumps({"message": message, "words": WORDS, "answer": answer}))`;

type Place = [number, number, number];
interface Seen {
  whole: string | OutsideShape["points"];
  quarters: Record<string, OutsideShape>;
  fits: (string | null)[][];
}
interface Answer {
  message: string;
  words: string[][];
  answer: { at: Place; x: Place; y: Place; out: Place; seen: Seen[][] }[];
}

const { message, words, answer }: Answer = JSON.parse(
  execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", script], {
    cwd: path.join(root, "engine"),
    encoding: "utf8",
    maxBuffer: 1e9,
    timeout: 60_000,
  }),
);
const { parts } = readShapes(new Uint8Array(Buffer.from(message, "base64")).buffer);

const ringOf = ({ ring, radius }: Edge) => {
  const [center, long, short] = [ring!.center, ring!.long, ring!.short].map(
    (at) => new Vector3(...at),
  );
  return { center: center!, long: long!, short: short!, isCircle: radius !== undefined };
};
const isNear = (ours: OutsideShape["points"], theirs: OutsideShape["points"]) =>
  ours.length === theirs.length &&
  ours.every(([x, y], index) => Math.hypot(x - theirs[index]![0], y - theirs[index]![1]) < 1e-6);

test("quarters are the same here as in the engine", () => {
  const count = { tilted: 0, others: 0, clear: 0 };
  for (const { at, x, y, out, seen } of answer) {
    const [a, b, c, d] = [at, x, y, out].map((place) => new Vector3(...place));
    const plane: Plane = { at: a!, x: b!, y: c!, out: d! };
    for (const [index, solid] of parts.entries()) {
      const closed = solid.edges.filter((edge) => edge.closed);
      expect(closed.length).toBe(seen[index]!.length);
      for (const [nth, edge] of closed.entries()) {
        const theirs = seen[index]![nth]!;
        const where = `${edge.name} from ${out.join(" ")}`;
        const whole = wholeFrom(plane, edge);
        const isSame =
          typeof whole === "string" || typeof theirs.whole === "string"
            ? whole === theirs.whole
            : isNear(whole.points, theirs.whole);
        expect([where, isSame]).toEqual([where, true]);
        if (whole !== TILTED) {
          count.others++;
          continue;
        }
        count.tilted++;
        const quarters = quartersOf(plane, ringOf(edge));
        const names = quarterNames(plane, ringOf(edge), "it");
        expect([where, names.toSorted()]).toEqual([where, Object.keys(theirs.quarters).toSorted()]);
        for (const [each, name] of names.entries()) {
          const [ours, exact] = [quarters[each]!.seen, theirs.quarters[name]!];
          expect([where, name, isNear(ours.points, exact.points)]).toEqual([where, name, true]);
          expect(ours.rho).toBeCloseTo(exact.rho!, 12);
          expect(whichQuarters(quarters, [readQuarter(name)!.toward])).toEqual([quarters[each]]);
        }
        const fits = words.map((each) =>
          whichQuarters(quarters, each).map((found) =>
            found ? names[quarters.indexOf(found)] : null,
          ),
        );
        expect([where, fits]).toEqual([where, theirs.fits]);
        count.clear += fits.flat().filter((each) => each !== null).length;
      }
    }
  }
  expect(count.tilted).toBeGreaterThan(100);
  expect(count.others).toBeGreaterThan(5);
  expect(count.clear).toBeGreaterThan(20);
});

test("in place of others, each gets one of its own, as near as can be", () => {
  const plane: Plane = {
    at: new Vector3(),
    x: new Vector3(1, 0, 0),
    y: new Vector3(0, 1, 0),
    out: new Vector3(0, 0, 1),
  };
  const ring = {
    center: new Vector3(),
    long: new Vector3(9, 0, 0),
    short: new Vector3(0, 5, 0),
    isCircle: false,
  };
  const names = quarterNames(plane, ring, "new");
  const four = quartersOf(plane, ring).map((quarter, index) => ({ quarter, name: names[index]! }));
  const old = ["-x", "-y", "x", "y"].map((way) => `old[quarter ${way}]`);
  const got = pairQuarters(old, four).names;
  expect(new Set(got).size).toBe(4);
  // They still go round in the same order.
  const turns = got.map((name) => names.indexOf(name));
  expect(turns.map((turn, index) => (turns[(index + 1) % 4]! - turn + 4) % 4)).toEqual([
    1, 1, 1, 1,
  ]);
  expect(pairQuarters(["old[quarter x and y]"], four).names).toEqual(["new[quarter x and y]"]);
});
