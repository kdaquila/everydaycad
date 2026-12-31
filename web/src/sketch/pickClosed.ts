import type { Sketch } from "@/format";
import { shownSketches } from "@/plane/pickBase";
import { flatScreenOf, CORNER_REACH, EDGE_REACH, type Lens } from "@/view/pick";

import { solvedIn } from "./built";
import { linesOf } from "./lines";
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

/**
 * The closed sketch that has a line, a curve or a loose point at a pixel. They are all drawn over the
 * parts, so nothing is in front of them. Of two that look like one, it is the front one, and the first
 * in the list if they lie in the same place.
 */
export function sketchUnder(lens: Lens, x: number, y: number): Sketch | undefined {
  let best: { sketch: Sketch; off: number; depth: number } | undefined;
  for (const { sketch, plane } of shownSketches()) {
    const { offPoint, offLine } = flatScreenOf(lens, plane);
    let near: { off: number; depth: number } | undefined;
    for (const { points } of linesOf(sketch)) {
      for (let i = 1; i < points.length; i++) {
        const found = offLine(x, y, points[i - 1]!, points[i]!, near?.off ?? EDGE_REACH);
        if (found) near = found;
      }
    }
    const { points } = solvedIn(sketch);
    for (const id of loosePoints(sketch)) {
      const at = points.get(id);
      const found = at && offPoint(x, y, at, near?.off ?? CORNER_REACH);
      if (found) near = found;
    }
    if (!near) continue;
    const isSame = best && Math.abs(near.off - best.off) < SAME_PLACE;
    if (!best || (isSame ? near.depth < best.depth - SAME_DEPTH : near.off < best.off))
      best = { sketch, ...near };
  }
  return best?.sketch;
}
