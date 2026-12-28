import type { Curve, EcadFile, Position, Sketch } from "@/format";
import { itemIds } from "@/state/edits";

import { AXES, isAxis } from "./axes";
import { solvedIn } from "./built";
import {
  type End,
  endsAt,
  farSide,
  handleAt,
  handleField,
  lengthOf,
  minus,
  NOTHING,
  type Places,
  plus,
  type PointType,
  type Side,
  times,
  withLength,
} from "./handles";
import { edgeCalled, isOutside } from "./outside";
import {
  changePoint,
  pointsOf,
  tidySpot,
  tiedTo,
  withHandle,
  withType,
  writeDown,
} from "./tools/editing/reshape";

/*
 * Mirrors shapes across a line, and keeps curves like their mirror image. Constraints hold the points
 * of the copy. Nothing solves the handles of a curve, so those are worked out again whenever something
 * moved. `mirroring.py` does the same in Python, and `edits.python.test.ts` compares them.
 */

type Shape = Sketch["shapes"][number];
type Constraint = Sketch["constraints"][number];

/** How near the line a point counts as on it, in millimeters. */
const ON = 1e-4;
/** How far a handle can be off before it is written down again, in millimeters. */
const SAME = 1e-5;
const SIDES = ["start", "end"] as const;

/** An endless line to mirror across. */
interface Mirror {
  place: (at: Position) => Position;
  handle: (handle: Position) => Position;
}

/** The line with this id, an axis, or an edge outside. Nothing if it isn't there or has no length. */
function mirrorAcross(sketch: Sketch, places: Places, about: string): Mirror | undefined {
  let ends: (Position | undefined)[] = [];
  if (isAxis(about)) ends = [[0, 0], AXES[about].way];
  else if (isOutside(about)) ends = edgeCalled(sketch, about)?.points ?? [];
  else {
    const line = sketch.shapes.find(({ id }) => id === about);
    if (line?.kind === "line") ends = [places.get(line.start), places.get(line.end)];
  }
  const [start, end] = ends;
  if (!start || !end || lengthOf(minus(end, start)) < NOTHING) return undefined;
  const [x, y] = withLength(minus(end, start), 1);
  const handle = ([hx, hy]: Position): Position => {
    const along = hx * x + hy * y;
    return [2 * along * x - hx, 2 * along * y - hy];
  };
  return { handle, place: (at) => plus(start, handle(minus(at, start))) };
}

const apart = (a: Position, b: Position) => lengthOf(minus(a, b));
const placeIn = (places: Places, id: string): Position => places.get(id) ?? [0, 0];
const isInLine = (type: PointType | undefined) => type === "smooth" || type === "symmetric";

// Making a copy

/**
 * Adds the mirror image of these points and shapes, and holds it there. Points on the line are in
 * both, so what is open there gets closed. What is its own mirror image, such as a circle around a
 * point on the line, stays as it is. Gives back the new id for each old one, or why not.
 */
export function withMirrored(
  file: EcadFile,
  before: Sketch,
  items: string[],
  about: string,
): { sketch: Sketch; ids: ReadonlyMap<string, string> } | string {
  const solved = solvedIn(before);
  const written = writeDown(before, solved, tiedTo(before, [...items, about]));
  const sketch = keepMirrored(written, solved.points);
  const places: Places = new Map(sketch.points.map(({ id, at }) => [id, at]));
  const mirror = mirrorAcross(sketch, places, about);
  if (!mirror) return "That line can't be found, or has no length.";
  const chosen = sketch.shapes.filter(({ id }) => items.includes(id));
  const twins = new Map(
    sketch.points
      .filter(({ at }) => apart(mirror.place(at), at) / 2 < ON)
      .map(({ id }) => [id, id]),
  );
  const pair = (a: string, b: string) => {
    if (!twins.has(a)) twins.set(a, b);
  };
  const own = chosen.filter((shape) => isOwnImage(sketch, places, mirror, shape));
  for (const shape of own)
    if (shape.kind !== "circle") {
      pair(shape.start, shape.end);
      pair(shape.end, shape.start);
    }
  const copied = chosen.filter((shape) => !own.includes(shape));
  const alone = items.filter(
    (id) => !twins.has(id) && sketch.points.some((point) => point.id === id),
  );
  if (!copied.length && !alone.length) return "This is its own mirror image across that line.";

  const newId = itemIds(file, sketch);
  const needed = new Set([...alone, ...copied.flatMap(pointsOf)]);
  const used = sketch.points.filter(({ id }) => needed.has(id));
  const points = used.flatMap((point) => {
    if (twins.has(point.id)) return [];
    const id = newId("p");
    twins.set(point.id, id);
    return [{ ...point, id, at: tidySpot(mirror.place(point.at)) }];
  });
  const twin = (id: string) => twins.get(id) ?? id;
  const ids = new Map(
    [...twins]
      .filter(([id]) => needed.has(id) || items.includes(id))
      .concat(own.map(({ id }) => [id, id])),
  );
  const shapes = copied.map((shape) => {
    const id = newId(shape.id.replace(/\d+$/, ""));
    ids.set(shape.id, id);
    return imageOf(shape, id, twin, mirror);
  });

  const constraints: Constraint[] = [];
  const held = new Set<string>();
  const hold = (a: string, b: string) =>
    constraints.push({ id: newId("c"), kind: "symmetric", items: [a, b], about });
  for (const shape of copied) {
    if (shape.kind === "line") continue;
    hold(shape.id, ids.get(shape.id)!);
    for (const id of pointsOf(shape)) held.add(id);
  }
  const onLine = heldOn(sketch, about);
  for (const { id } of used) {
    if (held.has(id)) continue;
    const other = twin(id);
    if (other !== id) {
      hold(id, other);
      held.add(id).add(other);
    } else if (!onLine.has(id))
      constraints.push({ id: newId("c"), kind: "coincident", items: [id, about] });
  }
  const next = {
    ...sketch,
    points: [...sketch.points, ...points],
    shapes: [...sketch.shapes, ...shapes],
    constraints: [...sketch.constraints, ...constraints],
  };
  const shared = used.map(({ id }) => id).filter((id) => twin(id) === id);
  const all: Places = new Map(next.points.map(({ id, at }) => [id, at]));
  return { sketch: keepMirrored(freeWhereBent(next, all, mirror, shared), all), ids };
}

function imageOf(original: Shape, id: string, twin: (id: string) => string, mirror: Mirror): Shape {
  const { name: _, ...shape } = original;
  if (shape.kind === "circle") return { ...shape, id, center: twin(shape.center) };
  const [start, end] = [twin(shape.start), twin(shape.end)];
  // Arcs go counter-clockwise, so in the mirror they start at the other end.
  if (shape.kind === "arc")
    return { ...shape, id, start: end, end: start, center: twin(shape.center) };
  if (shape.kind === "line") return { ...shape, id, start, end };
  let copy: Curve = { ...shape, id, start, end };
  for (const side of SIDES) {
    const handle = shape[handleField(side)];
    copy = withHandle(copy, side, handle && mirror.handle(handle));
  }
  return copy;
}

function isOwnImage(sketch: Sketch, places: Places, mirror: Mirror, shape: Shape) {
  const isSame = (a: string, b: string) =>
    apart(mirror.place(placeIn(places, a)), placeIn(places, b)) < 2 * ON;
  if (shape.kind === "circle") return isSame(shape.center, shape.center);
  const isTurned = isSame(shape.start, shape.end) && isSame(shape.end, shape.start);
  if (shape.kind === "arc") return isTurned && isSame(shape.center, shape.center);
  const isAlong = isSame(shape.start, shape.start) && isSame(shape.end, shape.end);
  if (shape.kind === "line") return isTurned || isAlong;
  const out = handleAt(sketch, places, { shape, side: "start" });
  const back = handleAt(sketch, places, { shape, side: "end" });
  const isImage = (a: Position, b: Position) => apart(mirror.handle(a), b) < 2 * ON;
  return (isAlong && isImage(out, out) && isImage(back, back)) || (isTurned && isImage(out, back));
}

/** The points that are on this line anyway. */
function heldOn(sketch: Sketch, about: string) {
  const line = sketch.shapes.find(({ id }) => id === about);
  const held = new Set(line?.kind === "line" ? [line.start, line.end] : []);
  for (const { kind, items } of sketch.constraints)
    if ((kind === "coincident" || kind === "midpoint") && items.some((id) => id === about))
      for (const id of items) held.add(id);
  return held;
}

/**
 * A curve that doesn't cross the line squarely can't go on smoothly into its mirror image. It keeps
 * its shape, and the point there becomes a free one.
 */
function freeWhereBent(sketch: Sketch, places: Places, mirror: Mirror, shared: string[]): Sketch {
  const bent = sketch.points.filter(
    ({ id, type }) =>
      shared.includes(id) &&
      isInLine(type) &&
      endsAt(sketch, id).some(({ shape, side }) => {
        if (shape.kind !== "curve") return false;
        const handle = handleAt(sketch, places, { shape, side });
        return lengthOf(plus(mirror.handle(handle), handle)) > SAME;
      }),
  );
  return bent.reduce((now, { id }) => changePoint(now, id, { type: "free" }), sketch);
}

// Keeping curves alike

/**
 * Gives every curve that mirrors another one the handles and types of points that go with it. The
 * first of the two leads, unless only the second is in `lead`.
 */
export function keepMirrored(sketch: Sketch, places: Places, lead: string[] = []): Sketch {
  if (!sketch.constraints.some(({ kind }) => kind === "symmetric")) return sketch;
  const curves = new Set(sketch.shapes.flatMap(({ id, kind }) => (kind === "curve" ? [id] : [])));
  const waiting = sketch.constraints.flatMap((rule) =>
    rule.kind === "symmetric" && rule.items.every((id) => curves.has(id)) ? [rule] : [],
  );
  const done = new Set(lead);
  let next = sketch;
  while (waiting.length) {
    // One that is right already comes first, so that it reaches all of a row.
    const index = waiting.findIndex(({ items }) => items.some((id) => done.has(id)));
    const [rule] = waiting.splice(Math.max(index, 0), 1);
    if (!rule) break;
    let [a, b] = rule.items;
    if (done.has(b) && !done.has(a)) [a, b] = [b, a];
    done.add(a).add(b);
    const mirror = mirrorAcross(next, places, rule.about);
    if (mirror) next = madeAlike(next, places, mirror, a, b);
  }
  // The next time nothing leads, and that shouldn't change anything.
  return lead.length ? keepMirrored(next, places) : next;
}

function curveIn(sketch: Sketch, id: string) {
  const curve = sketch.shapes.find((shape) => shape.id === id);
  if (curve?.kind !== "curve") throw new Error(`There is no curve ${id}.`);
  return curve;
}

const withCurve = (sketch: Sketch, curve: Curve): Sketch => ({
  ...sketch,
  shapes: sketch.shapes.map((shape) => (shape.id === curve.id ? curve : shape)),
});

const ownHandle = ({ shape, side }: End<Curve>) => shape[handleField(side)];

function isOff(end: End<Curve>, wanted: Position | undefined) {
  const now = ownHandle(end);
  return now && wanted ? apart(now, wanted) > SAME : now !== wanted;
}

function madeAlike(start: Sketch, places: Places, mirror: Mirror, a: string, b: string): Sketch {
  let sketch = start;
  const [one, two] = [curveIn(sketch, a), curveIn(sketch, b)];
  const image = mirror.place(placeIn(places, one.start));
  const isCrossed =
    apart(image, placeIn(places, two.end)) < apart(image, placeIn(places, two.start));
  const types = new Map(sketch.points.map(({ id, type }) => [id, type]));
  const change = (curve: string, side: Side, handle: Position | undefined) => {
    const shape = curveIn(sketch, curve);
    if (isOff({ shape, side }, handle)) sketch = withCurve(sketch, withHandle(shape, side, handle));
  };
  for (const side of SIDES) {
    const other = isCrossed ? farSide(side) : side;
    const [here, there] = [one[side], two[other]];
    const type = types.get(here);
    let handle = ownHandle({ shape: curveIn(sketch, a), side });
    if (here === there && isInLine(type) && handle) {
      // It is joined to its mirror image, and goes straight across the line.
      const square = times(minus(handle, mirror.handle(handle)), 0.5);
      if (lengthOf(square) < NOTHING) sketch = withType(sketch, here, "free");
      else {
        handle = square;
        change(a, side, handle);
      }
    }
    if (types.get(there) !== type) sketch = withType(sketch, there, type ?? "corner");
    let wanted = handle && mirror.handle(handle);
    if (!wanted && type === "automatic") {
      // What is worked out goes by the line beside it, which may not be mirrored.
      const bare = withHandle(curveIn(sketch, b), other, undefined);
      const trial = withCurve(sketch, bare);
      const shape = curveIn(sketch, a);
      const worked = mirror.handle(handleAt(trial, places, { shape, side }));
      if (apart(handleAt(trial, places, { shape: bare, side: other }), worked) > SAME)
        wanted = worked;
    }
    change(b, other, wanted);
  }
  return sketch;
}
