import type { Conic, Curve, EcadFile, Position, Sketch } from "@/format";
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
  partnerOf,
  type Places,
  plus,
  type PointType,
  type Side,
  times,
  typeOf,
  withLength,
} from "./handles";
import { edgeCalled, isOutside } from "./outside";
import { keepProjected, projectedIn } from "./projecting";
import {
  changePoint,
  pointsOf,
  settle,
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
 * point on the line, stays as it is, and so does what has its image there already. With `isConstruction`,
 * all of the image is construction lines. Gives back the new id for each old one, or why not.
 */
export function withMirrored(
  file: EcadFile,
  before: Sketch,
  items: string[],
  about: string,
  isConstruction = false,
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
  const thereAlready = new Map<string, string>();
  for (const shape of chosen) {
    // Its own image comes before one that lies on top of it.
    for (const other of [shape, ...sketch.shapes]) {
      const isAlike = Boolean(shape.construction) === Boolean(other.construction);
      // A construction line on top of what is there would say nothing new.
      if (!isAlike && !isConstruction) continue;
      const pairs = pairsWith(sketch, places, mirror, shape, other);
      if (!pairs) continue;
      thereAlready.set(shape.id, other.id);
      for (const [a, b] of pairs) pair(a, b);
      break;
    }
  }
  const copied = chosen.filter(({ id }) => !thereAlready.has(id));
  const alone = items.filter(
    (id) => !twins.has(id) && sketch.points.some((point) => point.id === id),
  );
  if (!copied.length && !alone.length) return "The mirror image of this is there already.";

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
    [...twins].filter(([id]) => needed.has(id) || items.includes(id)).concat([...thereAlready]),
  );
  const shapes = copied.map((shape) => {
    const id = newId(shape.id.replace(/\d+$/, ""));
    ids.set(shape.id, id);
    const image = imageOf(shape, id, twin, mirror);
    return isConstruction ? { ...image, construction: true } : image;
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
  // What it mirrors is held to it, so it is no drawing by itself.
  const { name: _, drawing: __, ...shape } = original;
  if (shape.kind === "circle") return { ...shape, id, center: twin(shape.center) };
  const [start, end] = [twin(shape.start), twin(shape.end)];
  // Arcs go counter-clockwise, so in the mirror they start at the other end.
  if (shape.kind === "arc")
    return { ...shape, id, start: end, end: start, center: twin(shape.center) };
  if (shape.kind === "line") return { ...shape, id, start, end };
  if (shape.kind === "conic") return { ...shape, id, start, end, corner: twin(shape.corner) };
  let copy: Curve = { ...shape, id, start, end };
  for (const side of SIDES) {
    const handle = shape[handleField(side)];
    copy = withHandle(copy, side, handle && mirror.handle(handle));
  }
  return copy;
}

/** Which points of the second shape are those of the first in the mirror, if it is its mirror image. */
function pairsWith(
  sketch: Sketch,
  places: Places,
  mirror: Mirror,
  shape: Shape,
  other: Shape,
): [string, string][] | undefined {
  const areSame = (pairs: [string, string][]) =>
    pairs.every(([a, b]) => apart(mirror.place(placeIn(places, a)), placeIn(places, b)) < 2 * ON);
  if (shape.kind === "circle" || other.kind === "circle") {
    if (shape.kind !== other.kind || !("radius" in shape) || !("radius" in other)) return undefined;
    const pairs: [string, string][] = [[shape.center, other.center]];
    return Math.abs(shape.radius - other.radius) < 2 * ON && areSame(pairs) ? pairs : undefined;
  }
  if (shape.kind === "arc" || other.kind === "arc") {
    if (shape.kind !== "arc" || other.kind !== "arc") return undefined;
    const pairs: [string, string][] = [
      [shape.center, other.center],
      [shape.start, other.end],
      [shape.end, other.start],
    ];
    return areSame(pairs) ? pairs : undefined;
  }
  if (shape.kind === "conic" || other.kind === "conic") {
    if (shape.kind !== "conic" || other.kind !== "conic") return undefined;
    if (!isSameRho(shape.rho, other.rho)) return undefined;
    return SIDES.map((side): [string, string][] => [
      [shape.start, other[side]],
      [shape.end, other[farSide(side)]],
      [shape.corner, other.corner],
    ]).find(areSame);
  }
  if (shape.kind !== other.kind) return undefined;
  for (const isTurned of [false, true]) {
    const there = (side: Side) => (isTurned ? farSide(side) : side);
    const pairs = SIDES.map((side): [string, string] => [shape[side], other[there(side)]]);
    const isAlike =
      shape.kind !== "curve" ||
      other.kind !== "curve" ||
      SIDES.every((side) => {
        const own = mirror.handle(handleAt(sketch, places, { shape, side }));
        return apart(own, handleAt(sketch, places, { shape: other, side: there(side) })) < 2 * ON;
      });
    if (areSame(pairs) && isAlike) return pairs;
  }
  return undefined;
}

const isSameRho = (a: Conic["rho"], b: Conic["rho"]) =>
  typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 1e-6 : a === b;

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
 * first of the two leads, unless only the second is in `lead`. The handles of what is projected come
 * from its edge, and that leads too.
 */
export function keepMirrored(start: Sketch, places: Places, lead: string[] = []): Sketch {
  const projected = new Set(projectedIn(start).keys());
  const sketch = keepConics(keepProjected(start, places), lead, projected);
  if (!sketch.constraints.some(({ kind }) => kind === "symmetric")) return sketch;
  const curves = new Set(sketch.shapes.flatMap(({ id, kind }) => (kind === "curve" ? [id] : [])));
  const waiting = sketch.constraints.flatMap((rule) =>
    rule.kind === "symmetric" && rule.items.every((id) => curves.has(id)) ? [rule] : [],
  );
  const done = new Set([...lead, ...projected]);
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
    if (mirror) next = madeAlike(next, places, mirror, a, b, a !== rule.items[0]);
  }
  if (!lead.length) return next;
  // A line beside the original can hold a handle that was pulled on the other side. The next time
  // nothing leads, and that shouldn't change anything.
  return keepMirrored(settle(next, places), places);
}

/** Gives every conic that mirrors another one its rho, in the same way. One that is projected always has that of its edge. */
function keepConics(sketch: Sketch, lead: string[], projected: Set<string>): Sketch {
  const rho = new Map(
    sketch.shapes.flatMap((shape) =>
      shape.kind === "conic" ? [[shape.id, shape.rho] as const] : [],
    ),
  );
  const waiting = sketch.constraints.flatMap(({ kind, items }) =>
    kind === "symmetric" && items.every((id) => rho.has(id)) ? [items] : [],
  );
  if (!waiting.length) return sketch;
  const done = new Set([...lead, ...projected]);
  while (waiting.length) {
    const index = waiting.findIndex((items) => items.some((id) => done.has(id)));
    const [items] = waiting.splice(Math.max(index, 0), 1);
    let [a, b] = items ?? [];
    if (!a || !b) break;
    if ((done.has(b) && !done.has(a)) || (projected.has(b) && !projected.has(a))) [a, b] = [b, a];
    done.add(a).add(b);
    if (!projected.has(b)) rho.set(b, rho.get(a)!);
  }
  return {
    ...sketch,
    shapes: sketch.shapes.map((shape) =>
      shape.kind === "conic" && shape.rho !== rho.get(shape.id)
        ? { ...shape, rho: rho.get(shape.id)! }
        : shape,
    ),
  };
}

/**
 * The sketch with the handles that curves are shown with, which can be other ones than were written:
 * those that are mirrored, or in line with something that moved. `_as_shown` does it in Python.
 */
export const asDrawn = (sketch: Sketch, places: Places) =>
  keepMirrored(settle(sketch, places), places);

export const asShown = (sketch: Sketch) => asDrawn(sketch, solvedIn(sketch).points);

/** What leads after one handle was pulled: its curve, and the one across the point, unless that is the mirror image. */
export function leading(sketch: Sketch, id: string, side: Side): string[] {
  const partner = partnerOf(sketch, { shape: curveIn(sketch, id), side })?.shape.id;
  const isImage = sketch.constraints.some(
    ({ kind, items }) =>
      kind === "symmetric" &&
      items.some((each) => each === id) &&
      items.some((each) => each === partner && each !== id),
  );
  return partner === undefined || isImage ? [id] : [id, partner];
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

/** Gives b the handles of a. `isBack` if a is the image of b. */
function madeAlike(
  start: Sketch,
  places: Places,
  mirror: Mirror,
  a: string,
  b: string,
  isBack: boolean,
): Sketch {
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
    // What the image has written at an automatic point was only worked out.
    if (isBack && type === "automatic") wanted = undefined;
    else if (!wanted && type === "automatic") {
      // What is worked out goes by the line beside it, which may not be mirrored.
      const bare = withHandle(curveIn(sketch, b), other, undefined);
      const trial = withCurve(sketch, bare);
      const shape = curveIn(sketch, a);
      const worked = mirror.handle(handleAt(trial, places, { shape, side }));
      if (apart(handleAt(trial, places, { shape: bare, side: other }), worked) > SAME)
        wanted = worked;
    }
    change(b, other, wanted);
    if (wanted && isInLine(type) && here !== there) sketch = linedUp(sketch, b, other, wanted);
  }
  return sketch;
}

/** Keeps the curve across the point in line with this handle. */
function linedUp(sketch: Sketch, id: string, side: Side, handle: Position): Sketch {
  const partner = partnerOf(sketch, { shape: curveIn(sketch, id), side });
  const shape = partner?.shape;
  if (!partner || shape?.kind !== "curve" || shape.id === id) return sketch;
  const now = ownHandle({ shape, side: partner.side }) ?? handle;
  const isEven = typeOf(sketch, shape[partner.side]) === "symmetric";
  const wanted = withLength(handle, -lengthOf(isEven ? handle : now));
  if (!isOff({ shape, side: partner.side }, wanted)) return sketch;
  return withCurve(sketch, withHandle(shape, partner.side, wanted));
}
