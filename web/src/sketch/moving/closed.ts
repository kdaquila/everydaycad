import { areaAt, areasOf, isUpToDate } from "@/area/areas";
import type { Position, Sketch } from "@/format";
import { solvedIn } from "@/sketch/built";
import { endsAt } from "@/sketch/handles";
import { type DrawnLine, linesOf } from "@/sketch/lines";

/*
 * Closed shapes, which have a middle to drag them by. This is about what was drawn as one, so it is
 * something else than the areas that lines cut out when they cross. The engine finds those.
 */

export interface Closed {
  /** The lines around it. */
  ids: string[];
  /** Points close together. */
  outline: Position[];
  /** No other one has this. Both halves of a circle that was cut have the same lines around them. */
  key: string;
}

/** One answer for all points that a constraint holds together. */
function joined(sketch: Sketch) {
  const points = new Set(sketch.points.map(({ id }) => id));
  const same = new Map<string, string>();
  const first = (id: string): string => {
    const next = same.get(id);
    return next === undefined ? id : first(next);
  };
  for (const { kind, items } of sketch.constraints) {
    const [a, b] = items;
    if (kind !== "coincident" || !a || !b || !points.has(a) || !points.has(b)) continue;
    if (first(a) !== first(b)) same.set(first(a), first(b));
  }
  return first;
}

const known = new WeakMap<DrawnLine[], Closed[]>();

/**
 * Circles, and lines that go round in one loop without anything else joined to them. The last
 * answer is remembered, as the same lines always give the same.
 */
export function closedShapes(sketch: Sketch): Closed[] {
  const lines = linesOf(sketch, solvedIn(sketch));
  const found = known.get(lines) ?? findClosed(sketch, lines);
  known.set(lines, found);
  return found;
}

function findClosed(sketch: Sketch, lines: DrawnLine[]): Closed[] {
  const drawn = new Map(lines.map((line) => [line.id, line.points]));
  const cornerOf = joined(sketch);
  const found: Closed[] = [];
  const at = new Map<string, { id: string; from: string; to: string }[]>();
  const edges = sketch.shapes.flatMap((shape) => {
    const outline = drawn.get(shape.id);
    if (shape.construction || !outline) return [];
    if (shape.kind === "circle") {
      found.push({ ids: [shape.id], outline, key: shape.id });
      return [];
    }
    return [{ id: shape.id, from: cornerOf(shape.start), to: cornerOf(shape.end) }];
  });
  for (const edge of edges)
    for (const corner of [edge.from, edge.to]) at.set(corner, [...(at.get(corner) ?? []), edge]);

  const seen = new Set<string>();
  for (const start of edges) {
    if (seen.has(start.id)) continue;
    const ids: string[] = [];
    const outline: Position[] = [];
    const around: typeof edges = [];
    let edge: typeof start | undefined = start;
    let corner = start.from;
    while (edge && !seen.has(edge.id)) {
      seen.add(edge.id);
      ids.push(edge.id);
      around.push(edge);
      const isForward: boolean = edge.from === corner;
      const points = drawn.get(edge.id) ?? [];
      outline.push(...(isForward ? points : points.toReversed()).slice(1));
      corner = isForward ? edge.to : edge.from;
      edge = at.get(corner)?.find(({ id }) => !seen.has(id));
    }
    const corners = around.flatMap(({ from, to }) => [from, to]);
    if (corner === start.from && corners.every((each) => at.get(each)?.length === 2))
      found.push({ ids, outline, key: ids.join() });
  }
  return found;
}

export const isInside = ({ outline }: Pick<Closed, "outline">, spot: Position) =>
  areaAt([{ around: [], size: 0, is_in_whole: true, outlines: [outline] }], spot) !== undefined;

const sizeOf = ({ outline }: Closed) =>
  Math.abs(
    outline.reduce((sum, [x, y], index) => {
      const [nextX, nextY] = outline[(index + 1) % outline.length]!;
      return sum + x * nextY - y * nextX;
    }, 0),
  );

/** Everything joined to a line, through its points. */
function allJoined(sketch: Sketch, ids: string[]) {
  const all = new Set(ids);
  for (const id of all) {
    const shape = sketch.shapes.find((each) => each.id === id);
    if (!shape || shape.kind === "circle") continue;
    for (const point of [shape.start, shape.end])
      for (const { shape: next } of endsAt(sketch, point)) if (!next.construction) all.add(next.id);
  }
  return [...all];
}

/** The areas that lines cut out where no closed shape is, such as in a box with a line across it. */
export const otherAreas = (sketch: Sketch): Closed[] => {
  if (!isUpToDate(sketch.id)) return [];
  const closed = new Set(closedShapes(sketch).flatMap(({ ids }) => ids));
  return areasOf(sketch.id).flatMap(({ around, outlines: [outline] }) => {
    const ids = [...new Set(around.map((name) => name.replace(/^-/, "")))];
    if (!outline || ids.every((id) => closed.has(id))) return [];
    return [{ ids, outline, key: [...ids, ...outline.slice(0, 2)].join() }];
  });
};

/** The shapes whose middle this place is in. The smallest one wins, as it lies on the others. */
export function middleAt(sketch: Sketch, spot: Position): string[] | undefined {
  const within = closedShapes(sketch).filter((shape) => isInside(shape, spot));
  const smallest = within.toSorted((a, b) => sizeOf(a) - sizeOf(b))[0];
  if (smallest) return smallest.ids;
  const area = otherAreas(sketch).find((each) => isInside(each, spot));
  return area && allJoined(sketch, area.ids);
}

/** The box around a shape: its lowest x and y, and its highest. */
function boxOf({ outline }: Closed) {
  const box = [Infinity, Infinity, -Infinity, -Infinity] as [number, number, number, number];
  for (const [x, y] of outline) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

/** The outermost shape that each closed shape is in, for those that are inside another one. */
export function outermost(sketch: Sketch): Map<Closed, Closed> {
  const outer: { shape: Closed; size: number; box: ReturnType<typeof boxOf> }[] = [];
  const found = new Map<Closed, Closed>();
  const all = closedShapes(sketch).map((shape) => ({
    shape,
    size: sizeOf(shape),
    box: boxOf(shape),
  }));
  for (const each of all.toSorted((a, b) => b.size - a.size)) {
    const [x0, y0, x1, y1] = each.box;
    // The boxes say most of it, so a drawing with hundreds of holes stays quick.
    const around = outer.find(
      ({ shape, size, box }) =>
        size > each.size &&
        box[0] <= x0 &&
        box[1] <= y0 &&
        box[2] >= x1 &&
        box[3] >= y1 &&
        each.shape.outline.every((spot) => isInside(shape, spot)),
    );
    if (around) found.set(each.shape, around.shape);
    else outer.push(each);
  }
  return found;
}

/** What to fill in. A shape inside another one is in its filling already. */
export function fillings(sketch: Sketch, isMoving: boolean): Closed[] {
  const inner = outermost(sketch);
  const outer = closedShapes(sketch).filter((shape) => !inner.has(shape));
  // What the engine found is where things were before the drag.
  return isMoving ? outer : [...outer, ...otherAreas(sketch)];
}
