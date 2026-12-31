import type { Position, Sketch } from "@/format";
import { wordsFor } from "@/model/fits";
import { onSketchChange } from "@/state/file";

import { isFixed } from "./axes";
import { placeOf, solvedIn, useBuilt } from "./built";
import type { Places } from "./handles";
import { edgeCalled, isOutside } from "./outside";
import { useSolving } from "./solving";

/*
 * Which side of something outside the sketch a distance is on, by the axes of the document. So it
 * stays there when that grows or moves past it. `whichside.py` says it in the same way.
 */

type Dimension = Sketch["dimensions"][number];

/** Closer than this, in millimeters, it is on neither side. */
const NEAR = 1e-5;

const canHaveSide = ({ kind, items, value }: Dimension) =>
  kind !== "angle" &&
  kind !== "radius" &&
  value !== 0 &&
  items.length === 2 &&
  items.some(isOutside) &&
  !items.every(isFixed);

/** The shortest way from a line to a point. */
function fromLine([a, b]: [Position, Position], spot: Position): Position {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const long = dx * dx + dy * dy || 1;
  const off = (dx * (spot[1] - a[1]) - dy * (spot[0] - a[0])) / long;
  return [-dy * off, dx * off];
}

/** The way from what is outside to what is in the sketch, as far as it is. */
function wayOf(sketch: Sketch, places: Places, { kind, items }: Dimension): Position | undefined {
  const own = items.find((id) => !isFixed(id));
  const other = items.find(isOutside);
  const edge = other === undefined ? undefined : edgeCalled(sketch, other);
  if (own === undefined || !edge) return undefined;
  const shape = sketch.shapes.find(({ id }) => id === own);
  const line = shape?.kind === "line" ? [places.get(shape.start), places.get(shape.end)] : [];
  const center = shape?.kind === "circle" || shape?.kind === "arc" ? shape.center : own;
  const spot = line[0] ?? places.get(center);
  const [a, b] = edge.points;
  if (!spot || !a) return undefined;
  if (b) return fromLine([a, b], spot);
  if (line[0] && line[1]) {
    const [x, y] = fromLine([line[0], line[1]], a);
    return [-x, -y];
  }
  const way: Position = [spot[0] - a[0], spot[1] - a[1]];
  if (kind === "horizontal") return [way[0], 0];
  return kind === "vertical" ? [0, way[1]] : way;
}

/** What each distance to something outside should say, when everything is at these places. */
export function sidesIn(sketch: Sketch, places: Places): ReadonlyMap<string, string> {
  const sized = sketch.dimensions.filter(canHaveSide);
  const plane = sized.length ? placeOf(sketch)?.plane : undefined;
  if (!plane) return new Map();
  return new Map(
    sized.flatMap((size): [string, string][] => {
      const [x, y] = wayOf(sketch, places, size) ?? [0, 0];
      const far = Math.hypot(x, y);
      if (far <= NEAR) return [];
      const way = plane.x.clone().multiplyScalar(x).addScaledVector(plane.y, y);
      return [[size.id, wordsFor(way.divideScalar(far).toArray())]];
    }),
  );
}

function withThese(sketch: Sketch, sides: ReadonlyMap<string, string>): Sketch {
  const isNew = ({ id, side }: Dimension) => (sides.get(id) ?? side) !== side;
  if (!sketch.dimensions.some(isNew)) return sketch;
  return {
    ...sketch,
    dimensions: sketch.dimensions.map((size) =>
      isNew(size) ? { ...size, side: sides.get(size.id) } : size,
    ),
  };
}

/**
 * The sketch with every side as it is at these places, or only of those with these ids. For all of
 * them, the places have to be an answer of the engine.
 */
export function withSides(sketch: Sketch, places: Places, only?: string[]) {
  const sides = [...sidesIn(sketch, places)];
  return withThese(sketch, new Map(only ? sides.filter(([id]) => only.includes(id)) : sides));
}

/**
 * An older file doesn't say any sides. Once its sketch is changed, each distance says the one that
 * it was on until then. Not if that isn't known, as when the sketch can't be solved.
 */
export function withOldSides(before: Sketch, after: Sketch): Sketch {
  const lacks = after.dimensions.filter((size) => size.side === undefined && canHaveSide(size));
  if (!lacks.length || useSolving.getState().problem) return after;
  if (!Object.keys(useBuilt.getState().sketches.get(before.id)?.points ?? {}).length) return after;
  const sides = sidesIn(before, solvedIn(before).points);
  const old = new Map(before.dimensions.map((size) => [size.id, size.items.join()]));
  const found = lacks.flatMap(({ id, items }): [string, string][] => {
    const side = old.get(id) === items.join() ? sides.get(id) : undefined;
    return side === undefined ? [] : [[id, side]];
  });
  return withThese(after, new Map(found));
}
onSketchChange(withOldSides);
