import type { Curve, EcadFile, Position, Sketch } from "@/format";
import type { OutsideShape } from "@/server/messages";
import { itemIds } from "@/state/edits";

import { LEAST, MOST } from "./conic";
import { minus } from "./handles";
import { edgeCalled, WHOLE } from "./outside";
import { readQuarter } from "./quarters";
import { isSameSide } from "./sides";
import { tidySpot } from "./tools/editing/reshape";

/*
 * Edges of earlier parts, and lines of earlier sketches, that are projected into a sketch as shapes of
 * their own. Both are called edges here. A constraint holds the points of such a shape where those of
 * the edge are. Nothing solves the handles of a curve or the
 * rho of a conic, so `keepProjected` sets those. `projecting.py` does the same in Python, and `edits.python.test.ts`
 * compares them.
 */

type Shape = Sketch["shapes"][number];

/** How far a handle can be from where it should be and stay as it is, in millimeters. */
const OFF = 1e-6;

const SAME_RHO = 1e-8;
const tidyRho = (rho: number) => Math.min(Math.max(Number(rho.toFixed(9)), LEAST), MOST);

/** The edges that shapes of this sketch are projected from, by the id of the shape. */
export const projectedIn = (sketch: Sketch) =>
  new Map(
    sketch.constraints.flatMap((rule) =>
      rule.kind === "projected" ? [[rule.items[0], rule.items[1]] as const] : [],
    ),
  );

/** Those that get their shape from an edge: what is projected, and all that mirrors it. */
export function followingEdges(sketch: Sketch): ReadonlySet<string> {
  const found = new Set(projectedIn(sketch).keys());
  // What is added on the way comes round too.
  for (const each of found)
    for (const { kind, items } of sketch.constraints)
      if (kind === "symmetric" && items.some((id) => id === each))
        for (const id of items) found.add(id);
  return found;
}

export const IS_THERE = "That is in the sketch already.";

/** Two spots closer than this, in millimeters, are the same one. */
const SAME = 1e-6;

/** Whether two names mean the same quarter of a tilted circle. The words can change when that turns a bit. */
function isSameQuarter(sketch: Sketch, a: string, b: string) {
  const [one, other] = [readQuarter(a), readQuarter(b)];
  if (!one || !other || facesOf(one.edge) !== facesOf(other.edge)) return false;
  if (one.toward === other.toward) return true;
  const [here, there] = [a, b].map((name) => edgeCalled(sketch, name + WHOLE)?.points[1]);
  return here && there ? Math.hypot(...minus(here, there)) < SAME : false;
}

const facesOf = (edge: string) => edge.split(" & ").toSorted().join(" & ");

/** Whether a shape of this sketch, other than `but`, is projected from this edge. */
export const isProjected = (sketch: Sketch, edge: string, but?: string) =>
  [...projectedIn(sketch)].some(
    ([id, each]) =>
      id !== but &&
      (facesOf(each) === facesOf(edge) ||
        isSameSide(each, edge) ||
        isSameQuarter(sketch, each, edge)),
  );

/** The sketch with all of these, or nothing if one of them can't be found. */
export function withAll(file: EcadFile, sketch: Sketch, names: string[]): Sketch | undefined {
  let next = sketch;
  for (const name of names) {
    const seen = edgeCalled(sketch, name + WHOLE);
    if (!seen) return undefined;
    // Two quick clicks are only one edge.
    if (!isProjected(next, name)) next = withProjected(file, next, name, seen).sketch;
  }
  return next;
}

/** Whether a shape can be this edge. `seen` is all of the edge. */
export function fitsEdge({ kind }: Shape, { points, radius, rho }: OutsideShape) {
  if (kind === "conic" || rho !== undefined) return kind === "conic" && rho !== undefined;
  const count = { circle: 1, line: 2, arc: 3, curve: 4 }[kind];
  const isRound = kind === "circle" || kind === "arc";
  return points.length === count && (radius !== undefined) === isRound;
}

const handle = (from: Position, to: Position) => {
  const way = tidySpot(minus(to, from));
  return way[0] || way[1] ? way : undefined;
};

const isOff = (now: Position = [0, 0], wanted: Position = [0, 0]) =>
  Math.hypot(...minus(now, wanted)) > OFF;

function withHandles(curve: Curve, start?: Position, end?: Position): Curve {
  if (!isOff(curve.start_handle, start) && !isOff(curve.end_handle, end)) return curve;
  const { start_handle: _, end_handle: __, ...rest } = curve;
  return { ...rest, ...(start && { start_handle: start }), ...(end && { end_handle: end }) };
}

/** Gives every projected curve the handles of its edge, and every conic its rho, for as far as that is there. */
export function keepProjected(sketch: Sketch, places: ReadonlyMap<string, Position>): Sketch {
  const edges = projectedIn(sketch);
  if (!edges.size) return sketch;
  let isSame = true;
  const shapes = sketch.shapes.map((shape) => {
    const edge = edges.get(shape.id);
    if (edge === undefined || (shape.kind !== "curve" && shape.kind !== "conic")) return shape;
    const whole = edgeCalled(sketch, edge + WHOLE);
    if (shape.kind === "conic") {
      if (whole?.rho === undefined) return shape;
      const rho = tidyRho(whole.rho);
      if (typeof shape.rho === "number" && Math.abs(shape.rho - rho) <= SAME_RHO) return shape;
      isSame = false;
      return { ...shape, rho };
    }
    const seen = whole?.points;
    if (!seen || shape.kind !== "curve" || seen.length !== 4) return shape;
    const [from, to] = [places.get(shape.start), places.get(shape.end)];
    if (!from || !to) return shape;
    const [way, along] = [minus(to, from), minus(seen[3], seen[0])];
    // It keeps the way that it is drawn, whichever way the edge goes.
    const isTurned = way[0] * along[0] + way[1] * along[1] < 0;
    const [a, b, c, d] = isTurned ? seen.toReversed() : seen;
    const next = withHandles(shape, handle(a!, b!), handle(d!, c!));
    isSame &&= next === shape;
    return next;
  });
  return isSame ? sketch : { ...sketch, shapes };
}

/** Adds an edge as a shape, and holds it there. `seen` is all of the edge. Gives back its id too. */
export function withProjected(
  file: EcadFile,
  sketch: Sketch,
  edge: string,
  seen: OutsideShape,
): { sketch: Sketch; id: string } {
  const newId = itemIds(file, sketch);
  const isCurve = seen.points.length === 4;
  const points: Sketch["points"] = [];
  const point = (at: Position | undefined) => {
    const id = newId("p");
    points.push({ id, at: tidySpot(at ?? [0, 0]), ...(isCurve && { type: "free" as const }) });
    return id;
  };
  const [a, b, c, d] = seen.points;
  let shape: Shape;
  if (seen.rho !== undefined) {
    const [start, end, corner] = [point(a), point(c), point(b)];
    shape = { id: newId("k"), kind: "conic", start, end, corner, rho: tidyRho(seen.rho) };
  } else if (seen.radius === undefined) {
    const [start, end] = [point(a), point(isCurve ? d : b)];
    shape = isCurve
      ? withHandles({ id: newId("s"), kind: "curve", start, end }, handle(a, b!), handle(d!, c!))
      : { id: newId("l"), kind: "line", start, end };
  } else {
    const center = point(a);
    shape =
      b && c
        ? { id: newId("a"), kind: "arc", center, start: point(b), end: point(c) }
        : { id: newId("o"), kind: "circle", center, radius: seen.radius };
  }
  const next: Sketch = {
    ...sketch,
    points: [...sketch.points, ...points],
    shapes: [...sketch.shapes, shape],
    constraints: [
      ...sketch.constraints,
      { id: newId("c"), kind: "projected", items: [shape.id, edge] },
    ],
  };
  return { sketch: next, id: shape.id };
}
