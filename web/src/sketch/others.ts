import type { EcadDocument, Position, Sketch } from "@/format";
import { sketchIn } from "@/state/file";

import { placeOf, type Solved, solvedIn } from "./built";
import { endsOf, isRho, rhoOf } from "./conic";
import { handleAt } from "./handles";
import { linesOf } from "./lines";
import { asDrawn } from "./mirroring";
import type { Along } from "./outside";
import { toSpace } from "./plane";
import { readQuarter } from "./quarters";

/* The points and shapes of other sketches, which a later sketch can be tied to. */

/**
 * The sketch and item that a name such as sketch-1/l1 is for, if there is a sketch with that id. Part of a
 * tilted circle there is for that circle.
 */
export function drawnCalled(document: EcadDocument | undefined, name: string) {
  const [id, item, ...more] = (readQuarter(name)?.edge ?? name).split("/");
  const other = more.length || item === undefined ? undefined : sketchIn(document, id);
  return other && item !== undefined ? { other, item } : undefined;
}

/** What something in another sketch is, for messages and lists. */
export function kindCalled({ other, item }: { other: Sketch; item: string }) {
  if (other.points.some(({ id }) => id === item)) return "point";
  return other.shapes.find(({ id }) => id === item)?.kind;
}

/**
 * The conic that an arc is as well, if it is less than half of a circle. Seen at an angle it is still
 * one, but not round. Its corner is where the lines that touch its ends meet.
 */
function conicOfArc(points: Position[], [x, y]: Position, radius: number) {
  const [start, end] = [points[0]!, points.at(-1)!];
  const turn = ([a, b]: Position) => Math.atan2(b - y, a - x);
  const wide = (turn(end) - turn(start) + 4 * Math.PI) % (2 * Math.PI);
  const weight = Math.cos(wide / 2); // Arcs go counter-clockwise.
  const rho = weight / (1 + weight);
  if (wide >= Math.PI || !isRho(rho)) return undefined;
  const [middle, far] = [turn(start) + wide / 2, radius / weight];
  const corner: Position = [x + far * Math.cos(middle), y + far * Math.sin(middle)];
  return { ends: [start, corner, end], rho };
}

/** A sketch that isn't open stays where it is, and a drag in the open one asks this in each frame. */
const known = new WeakMap<Solved, Map<string, Along | undefined>>();

/** Where a point or shape of a sketch lies in space, exactly as it was solved. */
export function alongIn(other: Sketch, item: string): Along | undefined {
  const solved = solvedIn(other);
  const found = known.get(solved) ?? new Map<string, Along | undefined>();
  known.set(solved, found);
  if (!found.has(item)) found.set(item, workOut(other, item, solved));
  return found.get(item);
}

function workOut(other: Sketch, item: string, solved: Solved): Along | undefined {
  const plane = placeOf(other)?.plane;
  if (!plane) return undefined;
  const place = (at: Position) => toSpace(plane, at);
  const point = solved.points.get(item);
  if (point) return { points: [place(point)], isExact: true };
  const drawn = asDrawn(other, solved.points);
  const shape = drawn.shapes.find(({ id }) => id === item);
  const line = linesOf(other, solved).find(({ id }) => id === item);
  if (!shape || !line) return undefined;
  const along: Along = { points: line.points.map(place), isExact: true };
  if (shape.kind === "circle" || shape.kind === "arc") {
    const [x, y] = line.center!;
    const [start] = line.points;
    const radius = solved.radii.get(item) ?? Math.hypot(start![0] - x, start![1] - y);
    const isClosed = shape.kind === "circle";
    const bow = isClosed ? undefined : conicOfArc(line.points, [x, y], radius);
    const conic = bow && { points: bow.ends.map(place), rho: bow.rho };
    const center = place([x, y]);
    const [long, short] = [plane.x, plane.y].map((way) => way.clone().multiplyScalar(radius));
    const ring = isClosed ? { center, long: long!, short: short!, isCircle: true } : undefined;
    return { ...along, center, radius, closed: isClosed, conic, ring };
  }
  if (shape.kind === "conic") {
    const ends = endsOf(solved.points, shape);
    return ends && { ...along, conic: { points: ends.map(place), rho: rhoOf(shape, solved) } };
  }
  if (shape.kind === "curve") {
    const [start, end] = [line.points[0]!, line.points.at(-1)!];
    const [out, back] = (["start", "end"] as const).map((side) =>
      handleAt(drawn, solved.points, { shape, side }),
    );
    const poles: Position[] = [
      start,
      [start[0] + out![0], start[1] + out![1]],
      [end[0] + back![0], end[1] + back![1]],
      end,
    ];
    return { ...along, poles: poles.map(place) };
  }
  return along;
}

/** Whether one step comes before another one. */
export const isBefore = (document: EcadDocument | undefined, id: string, open: string) => {
  const steps = document?.steps.map((step) => step.id) ?? [];
  return steps.indexOf(id) < steps.indexOf(open);
};
