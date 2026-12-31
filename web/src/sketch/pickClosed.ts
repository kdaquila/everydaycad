import type { Position, Sketch } from "@/format";
import { shownSketches } from "@/plane/pickBase";
import { flatScreenOf, CORNER_REACH, EDGE_REACH, type FlatBox, type Lens } from "@/view/pick";

import { solvedIn } from "./built";
import { eyeOn } from "./eye";
import { finely } from "./fine";
import { type DrawnLine, linesOf } from "./lines";
import { pointsOf } from "./tools/editing/reshape";

/* Finding a whole sketch under the mouse, while no sketch is open. */

/** Closer together than this, in pixels, two lines look like one. */
const SAME_PLACE = 1;
/** Two lines that are this close in depth lie in the same place, apart from rounding. */
const SAME_DEPTH = 1e-9;

const known = new WeakMap<Sketch, string[]>();

/**
 * The points that nothing is drawn with. They have a dot, as nothing else would show them. The middle of
 * a polygon isn't one. Hovering asks this all the time, so the answer is remembered.
 */
export function loosePoints(sketch: Sketch): string[] {
  const last = known.get(sketch);
  if (last) return last;
  const middles = sketch.constraints.flatMap((rule) =>
    rule.kind === "polygon" && rule.center !== undefined ? [rule.center] : [],
  );
  const used = new Set([...sketch.shapes.flatMap(pointsOf), ...middles]);
  const loose = sketch.points.flatMap(({ id }) => (used.has(id) ? [] : [id]));
  known.set(sketch, loose);
  return loose;
}

interface Boxes {
  all: FlatBox;
  each: FlatBox[];
}
const boxes = new WeakMap<DrawnLine[], Boxes>();

function boxAround(places: Position[]): FlatBox {
  const box: FlatBox = { low: [Infinity, Infinity], high: [-Infinity, -Infinity] };
  for (const [x, y] of places) {
    box.low = [Math.min(box.low[0], x), Math.min(box.low[1], y)];
    box.high = [Math.max(box.high[0], x), Math.max(box.high[1], y)];
  }
  return box;
}

/** The boxes around the lines of a sketch. They stay the same until it is changed or built again. */
function boxesOf(lines: DrawnLine[]): Boxes {
  const last = boxes.get(lines);
  if (last) return last;
  const each = lines.map(({ points }) => boxAround(points));
  const made = { all: boxAround(each.flatMap(({ low, high }) => [low, high])), each };
  boxes.set(lines, made);
  return made;
}

/**
 * The closed sketch that has a line, a curve or a loose point at a pixel. They are all drawn over the
 * parts, so nothing is in front of them. Of two that look like one, it is the front one, and the first
 * in the file if they lie in the same place.
 */
export function sketchUnder(lens: Lens, x: number, y: number): Sketch | undefined {
  const found: { sketch: Sketch; off: number; depth: number }[] = [];
  for (const { sketch, plane } of shownSketches()) {
    const { canBeNear, offPoint, offLine } = flatScreenOf(lens, plane);
    let near: { off: number; depth: number } | undefined;
    const lines = finely(linesOf(sketch), eyeOn(plane));
    const { all, each } = boxesOf(lines);
    if (lines.length && canBeNear(x, y, all, EDGE_REACH))
      for (const [index, { points }] of lines.entries()) {
        // A straight line is as quick to look at as its box.
        if (points.length > 2 && !canBeNear(x, y, each[index]!, EDGE_REACH)) continue;
        for (let i = 1; i < points.length; i++) {
          const nearer = offLine(x, y, points[i - 1]!, points[i]!, near?.off ?? EDGE_REACH);
          if (nearer) near = nearer;
        }
      }
    const { points } = solvedIn(sketch);
    for (const id of loosePoints(sketch)) {
      const at = points.get(id);
      const nearer = at && offPoint(x, y, at, near?.off ?? CORNER_REACH);
      if (nearer) near = nearer;
    }
    if (near) found.push({ sketch, ...near });
  }
  const closest = Math.min(...found.map(({ off }) => off));
  const [first, ...others] = found.filter(({ off }) => off < closest + SAME_PLACE);
  let front = first;
  for (const each of others) if (each.depth < front!.depth - SAME_DEPTH) front = each;
  return front?.sketch;
}
