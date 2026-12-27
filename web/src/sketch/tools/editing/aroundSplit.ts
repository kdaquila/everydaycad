import type { Position } from "@/format";
import type { AreaShape } from "@/server/messages";
import { keyOf } from "@/area/areas";
import type { DrawnLine } from "@/sketch/lines";

/*
 * The names of areas say which shapes are around them. Once a line is two, an area that lay along all
 * of it has both around it. Where lines cross, one can lie along only a part, and that may be on one
 * side of the new point. `reshape.py` follows them too, and there the engine can look for itself.
 */

/** Which of the two halves a stretch of an outline is on. */
type Touched = readonly [first: boolean, second: boolean];
const BOTH: Touched = [true, true];

/** How far a place is from a line, and how much of the line comes before that: 0 to 1. */
function nearestOn({ points }: DrawnLine, [x, y]: Position) {
  let best = { off: Infinity, along: 0 };
  points.slice(1).forEach(([bx, by], index) => {
    const [ax, ay] = points[index]!;
    const [u, v] = [bx - ax, by - ay];
    const whole = u * u + v * v;
    const part = whole ? Math.min(1, Math.max(0, ((x - ax) * u + (y - ay) * v) / whole)) : 0;
    const off = Math.hypot(ax + u * part - x, ay + v * part - y);
    if (off < best.off) best = { off, along: (index + part) / (points.length - 1) };
  });
  return best;
}

/** The lines that an outline goes along, one after the other, and how far along each it goes. */
function stretchesOf(outline: Position[], lines: DrawnLine[]) {
  const stretches: { id: string; from: number; to: number }[] = [];
  outline.forEach((b, index) => {
    const a = outline.at(index - 1)!;
    const middle: Position = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const found = lines.map((line) => {
      const places = [a, middle, b].map((at) => nearestOn(line, at));
      return {
        id: line.id,
        off: Math.max(...places.map(({ off }) => off)),
        from: Math.min(...places.map(({ along }) => along)),
        to: Math.max(...places.map(({ along }) => along)),
      };
    });
    const best = found.toSorted((one, other) => one.off - other.off)[0];
    if (!best) return;
    const last = stretches.at(-1);
    if (last?.id !== best.id) stretches.push({ id: best.id, from: best.from, to: best.to });
    else {
      last.from = Math.min(last.from, best.from);
      last.to = Math.max(last.to, best.to);
    }
  });
  // It can start in the middle of a stretch.
  const [first] = stretches;
  const last = stretches.at(-1);
  if (first && last && first !== last && first.id === last.id) {
    first.from = Math.min(first.from, last.from);
    first.to = Math.max(first.to, last.to);
    stretches.pop();
  }
  return stretches;
}

/** Which halves each of the names stands for. Nothing if the outline doesn't fit the names. */
function touchedBy(around: string[], outline: Position[], lines: DrawnLine[], at: number) {
  const slack = 1e-3;
  const stretches = stretchesOf(outline, lines);
  const ids = around.map((name) => name.replace(/^-/, ""));
  if (stretches.length !== ids.length) return undefined;
  const turned = ids.map((_, start) => [...stretches.slice(start), ...stretches.slice(0, start)]);
  return turned
    .find((way) => way.every(({ id }, index) => id === ids[index]))
    ?.map(({ from, to }): Touched => [from < at - slack, to > at + slack]);
}

/**
 * What an area is called once a line has a point at `at`, from 0 to 1. `areas` and `lines` are from
 * before that. The first half keeps the id.
 */
export const aroundSplit =
  (id: string, second: string, at: number, areas: AreaShape[], lines: DrawnLine[]) =>
  (around: string[]) => {
    const key = keyOf(around);
    const outline = areas.find((area) => keyOf(area.around) === key)?.outlines[0];
    const touched = outline && touchedBy(around, outline, lines, at);
    return around.flatMap((name, index) => {
      const [first, last] = touched?.[index] ?? BOTH;
      if (name === id) return [...(first ? [id] : []), ...(last ? [second] : [])];
      return name === `-${id}`
        ? [...(last ? [`-${second}`] : []), ...(first ? [name] : [])]
        : [name];
    });
  };
