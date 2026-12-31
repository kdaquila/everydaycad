// @vitest-environment node
// What the page shows of an edge or face has to be what the engine holds a sketch to.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { Vector3 } from "three";
import { expect, test } from "vite-plus/test";

import type { EcadFile } from "@/format";
import { fits } from "@/model/fits";
import type { OutsideShape, SketchPlane } from "@/server/messages";
import { readShapes } from "@/server/shapes";

import { useBuilt } from "./built";
import { seenAsAxis, seenAsPlane } from "./markers";
import { alongIn } from "./others";
import { seenAlong, seenAsFace, seenFrom, wholeAlong, wholeFrom } from "./outside";
import { type Plane, planeOf } from "./plane";

const root = path.resolve(import.meta.dirname, "../../..");
const script = `
import base64, json, math
import everydaycad as ecad
from build123d import Axis, Plane, Vector
from everydaycad.drawing import draw, draw_sketch
from everydaycad.faces import edge_in_space
from everydaycad.flat import read_shapes
from everydaycad.places import (
    all_of, lifted, seen_as_axis, seen_as_face, seen_as_plane, seen_as_point, seen_from
)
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

# Walls along curves, one of which is flat.
bends = ecad.new("Bends")
part = bends.add_part("Bent")
bent = part.add_sketch("Bent")
bent.path([
    ecad.PathPoint(0, 0, ahead=(10, -4)),
    ecad.PathPoint(30, 5, ahead=(4, 9)),
    (12, 30),
], closed=True)
part.extrude(bent, 7)
# Conics of three kinds, and an ellipse where a round pin is cut at an angle.
for number, rho in enumerate((0.3, 0.5, 0.8)):
    part = bends.add_part(f"Bow {number}")
    outline = part.add_sketch(f"Bow {number}")
    bow = outline.conic((20, 0), (0, 0), (5, 18), rho)
    outline.path([bow.end, bow.start])
    part.extrude(outline, 4)
part = bends.add_part("Pin")
outline = part.add_sketch("Pin")
arc = outline.arc((10, 0), (0, 10), 10)
outline.path([arc.end, (0, 0), arc.start])
part.extrude(outline, 30)
side = part.add_sketch("Side", on="XZ")
side.path([(-20, 10), (20, 20), (20, 40), (-20, 40)], closed=True)
part.cut(side, 40, back=40)
bent_drawings = [draw(f"bends-{id}", part) for id, part in rebuild(bends.file).parts.items()]
drawings += bent_drawings

# Arcs from hardly any to nearly all of a circle.
discs = ecad.new("Discs")
for wide in (0.05, 7, 39.97):
    part = discs.add_part(f"Disc {wide}")
    outline = part.add_sketch("Outline")
    outline.circle(40, at=(1 / 3, 2 / 7))
    disc = part.extrude(outline, 8)
    slot = part.add_sketch("Slot", on=disc.top)
    slot.rectangle(30, wide, at=(1 / 3, 2 / 7 - wide / 2))
    part.cut(slot, 3)
drawings += [draw(f"discs-{id}", part) for id, part in rebuild(discs.file).parts.items()]

# A small hole far away, where the numbers of a drawing are rounded the most.
far = ecad.new("Far")
part = far.add_part("Far")
block = part.add_sketch("Block", on=part.add_plane("High", offset=1000.1))
block.rectangle(9, 9)
block.circle(1, at=(4, 4))
part.extrude(block, 5.3)
drawings += [draw(f"far-{id}", part) for id, part in rebuild(far.file).parts.items()]

# A round housing cuts the top of a plate in two, and meets both halves.
wide = ecad.new("Housings")
for name, size in (("Wide", 30), ("Touching", 20)):
    part = wide.add_part(name)
    outline = part.add_sketch("Outline")
    outline.rectangle(60, 20)
    plate = part.extrude(outline, 4, name=f"{name} plate")
    circle = part.add_sketch("Circle", on=plate.top)
    circle.circle(size, at=(30, 10))
    part.extrude(circle, 10, back=14, name=f"{name} housing")
# Both edges at the top of a blade touch the same faces, as do those of a bar that lies in a plate.
blade = wide.add_part("Blade")
outline = blade.add_sketch("Outline")
outline.circle(16)
blade.extrude(outline, 30, name="Blade bar")
sides = blade.add_sketch("Sides", on="blade-bar/top")
sides.rectangle(40, 20, at=(-20, 3))
sides.rectangle(40, 20, at=(-20, -23))
blade.cut(sides, 20, name="Blade sides")
blade.mirrored_copy("YZ", name="Blade image")
part = wide.add_part("Lying")
outline = part.add_sketch("Outline")
outline.rectangle(60, 40)
part.extrude(outline, 6, name="Lying plate")
circle = part.add_sketch("Circle", on=part.add_plane("Upright", "YZ", offset=10))
circle.circle(10, at=(20, 7))
part.extrude(circle, 40, name="Lying bar")
housings = [draw(f"housings-{id}", part) for id, part in rebuild(wide.file).parts.items()]

def fitting(kind, drawing):
    """Which things each name fits, also with what tells the others apart."""
    things = getattr(drawing.measured.shapes, kind)
    named = {it.name for it in things if it.lasting}
    ends = {name[name.index("["):] for name in named if "[" in name}
    names = sorted(named | {name.partition("[")[0] + end for name in named for end in ends})
    return {name: [at for at, it in enumerate(things) if it.fits(name)] for name in names}

fits = [{kind: fitting(kind, it) for kind in ("faces", "edges", "corners")} for it in housings]

def plain(fixed):
    if isinstance(fixed, str):
        return fixed
    return fixed and {"points": fixed.points, "radius": fixed.radius, "rho": fixed.rho, "endless": fixed.endless or None}

# A sketch with one of each, on planes that lie, lean and stand. It is taken as it was solved.
tied = ecad.new("Tied")
part = tied.add_part("Part")
leaning = part.add_plane("Leaning", offset=4, toward_x=25, toward_y=10)
for number, on in enumerate(("XY", "XZ", leaning)):
    drawing = part.add_sketch(f"Each {number}", on=on)
    drawing.circle(7.3, at=(4, 9))
    drawing.arc((10, 1 / 3), (3, 12), 11)
    drawing.path([(0, 0), (30, 5), ecad.PathPoint(30, 25, ahead=(4, 9)), (12, 40)])
    drawing.conic((50, 0), (30, 3), (35, 18), 0.4)
    drawing.path([(-20, 0), (-20, 5), (-32, 5)])
done = rebuild(tied.file)
drawn = []
for sketch in tied.file.documents[0].steps:
    if sketch.kind != "sketch":
        continue
    place, result = done.places[sketch.id], done.sketches[sketch.id]
    flats = read_shapes(result.flat.source, result.solved, guides=True)
    things = {id: lifted(place.plane, at, 0) for id, at in result.solved.points.items()}
    things |= {id: edge_in_space(flat, place.plane) for id, flat in flats.items()}
    drawn.append((draw_sketch(sketch.id, place, result), things))

def in_sketch(see, plane, thing):
    """As the engine has it for a shape of an earlier sketch, or a point."""
    if isinstance(thing, Vector):
        return None if see is all_of else seen_as_point(plane, thing)
    return see(plane, thing)

every = planes + [place.plane for place in done.places.values()]
# What goes on forever. Of each, there is one that stands up from every plane, and one that lies in it.
others = every + [Plane((7, 8, 9), z_dir=plane.x_dir - plane.y_dir * 0.3) for plane in every]
lines = [Axis(it.origin, way) for it in others for way in (it.z_dir, it.x_dir)]
endless = {
    "planes": [{"at": tuple(it.origin), "x": tuple(it.x_dir), "y": tuple(it.y_dir)} for it in others],
    "axes": [{"at": tuple(it.position), "way": tuple(it.direction)} for it in lines],
}
def drawn_alike(seen):
    # The page says more about a plane that it can't use than what a rebuild adds to that.
    return seen if isinstance(seen, str) else plain(seen)

seen = [
    {
        "planes": [drawn_alike(seen_as_plane(plane, it)) for it in others],
        "axes": [plain(seen_as_axis(plane, it)) for it in lines],
        "corners": [[plain(seen_as_point(plane, Vector(*it.at))) for it in d.measured.corners] for d in drawings],
        "at": tuple(plane.origin),
        "x": tuple(plane.x_dir),
        "y": tuple(plane.y_dir),
        "out": tuple(plane.z_dir),
        "faces": [[plain(seen_as_face(plane, f)) for f in map(exact, d.measured.faces)] for d in drawings],
        "wholes": [[plain(all_of(plane, e)) for e in map(exact, d.measured.edges)] for d in drawings],
        "edges": [[plain(seen_from(plane, e)) for e in map(exact, d.measured.edges)] for d in drawings],
        "drawn": [
            {id: [plain(in_sketch(see, plane, it)) for see in (seen_from, all_of)] for id, it in things.items()}
            for _, things in drawn
        ],
    }
    for plane in every
]
message = base64.b64encode(pack(Build("a.ecad.json", "r", b""), drawings + housings, [], [shape for shape, _ in drawn])).decode()
print(json.dumps({"seen": seen, "endless": endless, "fits": fits, "message": message, "file": tied.file.model_dump(mode="json", exclude_none=True)}))`;

type Place = [number, number, number];
type Seen = (OutsideShape | null)[][];
type Kind = "faces" | "edges" | "corners";
interface Answer {
  message: string;
  file: EcadFile;
  endless: { planes: SketchPlane[]; axes: { at: Place; way: Place }[] };
  /** For each housing, the places of the things that a name fits. */
  fits: Record<Kind, Record<string, number[]>>[];
  seen: {
    at: Place;
    x: Place;
    y: Place;
    out: Place;
    faces: Seen;
    edges: Seen;
    wholes: (OutsideShape | string)[][];
    planes: (OutsideShape | string)[];
    axes: OutsideShape[];
    corners: OutsideShape[][];
    /** For each sketch, how its points and shapes are seen, and then all of them. */
    drawn: Record<string, [OutsideShape | null, OutsideShape | string | null]>[];
  }[];
}

const numbersOf = (shape: OutsideShape) => [
  ...shape.points.flat(),
  shape.radius ?? 0,
  shape.rho ?? 0,
];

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

const answer: Answer = JSON.parse(
  execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", script], {
    cwd: path.join(root, "engine"),
    encoding: "utf8",
    maxBuffer: 1e9,
    timeout: 60_000,
  }),
);
const { parts, sketches } = readShapes(
  new Uint8Array(Buffer.from(answer.message, "base64")).buffer,
);

test("a name fits the same things here as in the engine", () => {
  const housings = parts.filter(({ id }) => id.startsWith("housings-"));
  expect(housings.length).toBe(5);
  let pieces = 0;
  const byEnds = new Set<string>();
  for (const [index, solid] of housings.entries())
    for (const kind of ["faces", "edges", "corners"] as const)
      for (const [name, places] of Object.entries(answer.fits[index]![kind])) {
        const found = [...solid[kind].entries()].filter(([, it]) => fits(name, it, solid.faces));
        expect([name, found.map(([place]) => place)]).toEqual([name, places]);
        if (/\[.*\[/.test(name) && places.length === 1) pieces++;
        if (name.includes("[from ") && places.length === 1) byEnds.add(`${solid.id} ${name}`);
      }
  expect(pieces).toBeGreaterThan(10);
  expect(byEnds.size).toBeGreaterThanOrEqual(6);
});

test("edges and faces are seen from a sketch as the engine sees them", () => {
  const wrong: unknown[] = [];
  const count = { faces: 0, edges: 0, round: 0, wholes: 0, curves: 0, arcs: 0, conics: 0 };
  for (const { at, x, y, out, faces, edges, wholes } of answer.seen) {
    const [a, b, c, d] = [at, x, y, out].map((place) => new Vector3(...place));
    const plane: Plane = { at: a!, x: b!, y: c!, out: d! };
    for (const [index, solid] of parts.slice(0, faces.length).entries()) {
      // Only roughly the same for a face with a bent edge, which the engine works out again.
      const isRough = /^(bends|discs)/.test(solid.id);
      for (const [nth, face] of isRough ? [] : solid.faces.entries()) {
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
        const [all, exact] = [wholeFrom(plane, edge), wholes[index]![nth]!];
        const isRight =
          typeof all === "string" || typeof exact === "string" ? all === exact : isNear(all, exact);
        if (!isRight) wrong.push([`all of ${solid.id} ${edge.name}`, all, exact]);
        if (typeof all === "string") continue;
        count.wholes++;
        if (all.points.length === 4) count.curves++;
        if (all.rho !== undefined) count.conics++;
        else if (all.points.length === 3) count.arcs++;
        // Nothing can move the ends of an arc, so the engine can't solve one that is off its circle.
        const [center, ...ends] = all.points;
        const off = ends.map((end) => Math.hypot(end[0] - center[0], end[1] - center[1]));
        if (all.radius !== undefined && off.some((far) => Math.abs(far - all.radius!) > 1e-9))
          wrong.push([`the ends of ${solid.id} ${edge.name}`, all]);
      }
    }
  }
  expect(wrong).toEqual([]);
  expect(count.faces).toBeGreaterThan(10);
  expect(count.round).toBeGreaterThan(5);
  expect(count.edges).toBeGreaterThan(20);
  expect(count.wholes).toBeGreaterThan(20);
  expect(count.curves).toBeGreaterThan(5);
  expect(count.arcs).toBeGreaterThan(9);
  expect(count.conics).toBeGreaterThan(20);
}, 60_000);

type Answered = OutsideShape | string | null | undefined;

/** Nothing here is rounded, so these are the same but for the last digits. */
function isExact(ours: Answered, theirs: Answered) {
  if (typeof ours === "string" || typeof theirs === "string") return ours === theirs;
  if (!ours || !theirs) return !ours && !theirs;
  if (Boolean(ours.endless) !== Boolean(theirs.endless)) return false;
  const others = numbersOf(theirs);
  return numbersOf(ours).every((value, index) => Math.abs(value - others[index]!) < 1e-6);
}

test("points and shapes of another sketch are seen as the engine sees them, and exactly", () => {
  useBuilt.setState({
    file: answer.file,
    sketches: new Map(sketches.map((each) => [each.id, each])),
  });
  const others = answer.file.documents[0]!.steps.filter((step) => step.kind === "sketch");
  const wrong: unknown[] = [];
  const count = { seen: 0, wholes: 0 };
  for (const { at, x, y, out, drawn } of answer.seen) {
    const [a, b, c, d] = [at, x, y, out].map((place) => new Vector3(...place));
    const plane: Plane = { at: a!, x: b!, y: c!, out: d! };
    for (const [index, other] of others.entries())
      for (const [id, [seen, whole]] of Object.entries(drawn[index]!)) {
        const along = alongIn(other, id)!;
        const ours = seenAlong(plane, along);
        if (!isExact(ours, seen)) wrong.push([`${other.id}/${id}`, ours, seen]);
        if (ours) count.seen++;
        if (whole === null) continue; // A point can't be projected.
        const all = wholeAlong(plane, along);
        if (!isExact(all, whole)) wrong.push([`all of ${other.id}/${id}`, all, whole]);
        if (typeof all !== "string") count.wholes++;
      }
  }
  expect(others).toHaveLength(3);
  expect(wrong).toEqual([]);
  expect(count.seen).toBeGreaterThan(100);
  expect(count.wholes).toBeGreaterThan(100);
});

test("planes, axes and corners are seen as the engine sees them", () => {
  const wrong: unknown[] = [];
  const count = { lines: 0, points: 0, corners: 0, reasons: new Set<string>() };
  const check = (what: string, ours: Answered, theirs: Answered) => {
    if (!isExact(ours, theirs)) wrong.push([what, ours, theirs]);
  };
  for (const { at, x, y, out, planes, axes, corners } of answer.seen) {
    const [a, b, c, d] = [at, x, y, out].map((place) => new Vector3(...place));
    const plane: Plane = { at: a!, x: b!, y: c!, out: d! };
    for (const [index, other] of answer.endless.planes.entries()) {
      const ours = seenAsPlane(plane, planeOf(other));
      const theirs = planes[index]!;
      if (typeof ours !== "string") count.lines++;
      else count.reasons.add(ours);
      const isSaid = typeof theirs === "string" && typeof ours === "string";
      if (!isSaid) check(`plane ${index}`, ours, theirs);
      else if (!ours.startsWith(theirs)) wrong.push([ours, theirs]);
    }
    for (const [index, axis] of answer.endless.axes.entries()) {
      const ours = seenAsAxis(plane, new Vector3(...axis.at), new Vector3(...axis.way));
      if (ours.points.length === 1) count.points++;
      check(`axis ${index}`, ours, axes[index]);
    }
    for (const [index, solid] of parts.slice(0, corners.length).entries())
      for (const [nth, corner] of solid.corners.entries()) {
        const spot = { points: [new Vector3(...corner.at)], isExact: true };
        const [ours, theirs] = [seenAlong(plane, spot), corners[index]![nth]!];
        count.corners++;
        if (!isNear(ours, theirs)) wrong.push([corner.name, ours, theirs]);
      }
  }
  expect(wrong).toEqual([]);
  expect(count.lines).toBeGreaterThan(10);
  expect(count.points).toBeGreaterThan(20);
  expect(count.corners).toBeGreaterThan(100);
  expect(count.reasons.size).toBe(2);
});
