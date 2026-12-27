import type { Arc, Position, Sketch } from "@/format";
import { solvedIn } from "@/sketch/built";
import { handleAt, lengthOf, minus, plus, type Side, withLength } from "@/sketch/handles";

import { isTied, itemsOf, pointsOf, setHandle, settle, tidySpot } from "./reshape";

/* Dragging things in a sketch. */

/** What the mouse has hold of. */
export type Hold =
  | { kind: "handle"; curve: string; side: Side }
  /** The outside of a circle or arc, which changes its size. */
  | { kind: "rim"; id: string }
  /** Points and whole shapes, which all move by the same amount. */
  | { kind: "items"; ids: string[] };

export interface Drag {
  /** The mouse is here now. `show` gets the sketch as it is then, unless nothing can move. */
  pull: (at: Position) => void;
}

/**
 * Starts a drag from `from`. Nothing is saved until the button is let go.
 *
 * This is the place for the solver: with it, `pull` sends the mouse's place to the engine, and calls
 * `show` with the places that come back. Nothing else has to change, as `select` only ever keeps
 * what it was last shown. Until then, a drag that would break a constraint or dimension doesn't
 * move, or slides along the one direction that they leave open.
 */
export function startDrag(
  sketch: Sketch,
  hold: Hold,
  from: Position,
  show: (moved: Sketch | undefined) => void,
): Drag {
  return {
    pull(at) {
      if (hold.kind !== "items") {
        const moved =
          hold.kind === "rim" ? withRim(sketch, hold.id, at) : withPull(sketch, hold, at);
        show(moved && keepsRules(sketch, moved) ? moved : undefined);
        return;
      }
      const [x, y] = minus(at, from);
      if (lengthOf([x, y]) === 0) {
        show(sketch);
        return;
      }
      const ways: Position[] =
        Math.abs(x) >= Math.abs(y)
          ? [
              [x, 0],
              [0, y],
            ]
          : [
              [0, y],
              [x, 0],
            ];
      for (const way of [[x, y] satisfies Position, ...ways]) {
        // Not going anywhere isn't sliding.
        if (lengthOf(way) === 0) continue;
        const moved = moveBy(sketch, hold.ids, way);
        if (moved && keepsRules(sketch, moved)) {
          show(moved);
          return;
        }
      }
      show(undefined);
    },
  };
}

const isArc = (shape: Sketch["shapes"][number]): shape is Arc => shape.kind === "arc";

/** Turns and stretches `at` around a point, the way that takes `was` to `now`. */
function follow(at: Position, around: Position, was: Position, now: Position): Position {
  const [a, b, c] = [minus(at, around), minus(was, around), minus(now, around)];
  const size = b[0] ** 2 + b[1] ** 2;
  const [cos, sin] = [(b[0] * c[0] + b[1] * c[1]) / size, (b[0] * c[1] - b[1] * c[0]) / size];
  return plus(around, [a[0] * cos - a[1] * sin, a[0] * sin + a[1] * cos]);
}

/** Every point that moves along with these points and shapes. */
export function movingPoints(sketch: Sketch, ids: string[]) {
  const those = new Set(ids);
  const moving = new Set(sketch.points.flatMap(({ id }) => (those.has(id) ? [id] : [])));
  for (const shape of sketch.shapes)
    if (those.has(shape.id)) for (const point of pointsOf(shape)) moving.add(point);
  // An arc moves as a whole with its center, or with both of its ends.
  for (let before = -1; before !== moving.size;) {
    before = moving.size;
    for (const { center, start, end } of sketch.shapes.filter(isArc))
      if (moving.has(center) || (moving.has(start) && moving.has(end)))
        for (const point of [center, start, end]) moving.add(point);
    // A polygon too: with its center, or with all of its corners.
    for (const rule of sketch.constraints) {
      if (rule.kind !== "polygon") continue;
      const sides = new Set<string>(rule.items);
      const corners = sketch.shapes.filter(({ id }) => sides.has(id)).flatMap(pointsOf);
      const { center } = rule;
      const isWhole = corners.length > 0 && corners.every((point) => moving.has(point));
      if ((center && moving.has(center)) || isWhole)
        for (const point of center ? [center, ...corners] : corners) moving.add(point);
    }
  }
  return moving;
}

/** The sketch with these moved, or nothing if its arcs can't follow. */
export function moveBy(sketch: Sketch, ids: string[], by: Position): Sketch | undefined {
  const was = solvedIn(sketch).points;
  const moving = movingPoints(sketch, ids);
  const now = new Map([...was].map(([id, at]) => [id, moving.has(id) ? plus(at, by) : at]));
  const arcs = sketch.shapes.filter(isArc);
  const left = new Set(arcs);
  const hasMoved = (id: string) => lengthOf(minus(now.get(id)!, was.get(id)!)) > 0;
  /** One end of this arc moved. The other end and how round it is stay, if its center is free. */
  function mend(arc: Arc) {
    const [moved, other] = hasMoved(arc.start) ? [arc.start, arc.end] : [arc.end, arc.start];
    const isShared =
      isTied(sketch, arc.center) ||
      sketch.shapes.some((shape) => shape !== arc && pointsOf(shape).includes(arc.center));
    const center = was.get(arc.center)!;
    if (isShared) {
      const radius = lengthOf(minus(now.get(moved)!, center));
      now.set(other, plus(center, withLength(minus(was.get(other)!, center), radius)));
    } else {
      now.set(arc.center, follow(center, was.get(other)!, was.get(moved)!, now.get(moved)!));
    }
  }
  for (let next: Arc | undefined; ;) {
    next = [...left].find(({ start, end }) => hasMoved(start) || hasMoved(end));
    if (!next) break;
    left.delete(next);
    if (!(hasMoved(next.start) && hasMoved(next.end) && hasMoved(next.center))) mend(next);
  }
  const areRound = arcs.every(({ center, start, end }) => {
    const [a, b] = [start, end].map((id) => lengthOf(minus(now.get(id)!, now.get(center)!)));
    const [c, d] = [start, end].map((id) => lengthOf(minus(was.get(id)!, was.get(center)!)));
    return Math.abs(a! - b!) < 1e-4 + Math.abs(c! - d!) * 2 && a! > 1e-3;
  });
  return areRound ? put(sketch, now) : undefined;
}

/** Writes down where the points are now. Those that didn't move are left as they are. */
function put(sketch: Sketch, now: Map<string, Position>): Sketch {
  const was = solvedIn(sketch).points;
  const points = sketch.points.map((point) => {
    const at = now.get(point.id);
    const before = was.get(point.id);
    return at && before && lengthOf(minus(at, before)) > 0 ? { ...point, at: tidySpot(at) } : point;
  });
  return settle({ ...sketch, points }, now);
}

/** A circle or arc that goes through this place. An arc keeps its ends. */
function withRim(sketch: Sketch, id: string, at: Position): Sketch | undefined {
  const shape = sketch.shapes.find((each) => each.id === id);
  const { points } = solvedIn(sketch);
  if (shape?.kind === "circle") {
    const [radius] = tidySpot([lengthOf(minus(at, points.get(shape.center)!)), 0]);
    if (radius < 1e-3) return undefined;
    const shapes = sketch.shapes.map((each) => (each === shape ? { ...shape, radius } : each));
    return { ...sketch, shapes };
  }
  if (shape?.kind !== "arc") return undefined;
  const [start, end] = [points.get(shape.start)!, points.get(shape.end)!];
  const [a, b] = [minus(at, start), minus(end, start)];
  const turn = b[0] * a[1] - b[1] * a[0];
  // It always goes counter-clockwise, so it can only bulge out on the right of its ends.
  if (turn > -1e-3 * lengthOf(b) ** 2) return undefined;
  const isShared = sketch.shapes.some(
    (other) => other !== shape && pointsOf(other).includes(shape.center),
  );
  if (isShared) return undefined;
  const [aa, bb] = [a[0] ** 2 + a[1] ** 2, b[0] ** 2 + b[1] ** 2];
  const center: Position = [
    (b[1] * aa - a[1] * bb) / (-2 * turn),
    (a[0] * bb - b[0] * aa) / (-2 * turn),
  ];
  return put(sketch, new Map([...points, [shape.center, plus(start, center)]]));
}

function withPull(sketch: Sketch, hold: Hold & { kind: "handle" }, at: Position) {
  const { points } = solvedIn(sketch);
  const curve = sketch.shapes.find(({ id }) => id === hold.curve);
  const point = curve?.kind === "curve" && points.get(curve[hold.side]);
  return point ? setHandle(sketch, points, hold.curve, hold.side, minus(at, point)) : undefined;
}

const CLOSE = 1e-5; // millimeters

/**
 * Whether every constraint and dimension is as true as it was. It says no when it isn't sure: only
 * the solver can tell for all of them.
 */
export function keepsRules(before: Sketch, after: Sketch) {
  const [was, now] = [solvedIn(before), solvedIn(after)];
  const shapes = new Map(before.shapes.map((shape) => [shape.id, shape]));
  const later = new Map(after.shapes.map((shape) => [shape.id, shape]));
  /** The points something stands for. The origin and what is outside the sketch never move. */
  const places = (item: string) => {
    const shape = shapes.get(item);
    return shape ? pointsOf(shape) : [item];
  };
  const shift = (id: string): Position => {
    const [a, b] = [was.points.get(id), now.points.get(id)];
    return a && b ? minus(b, a) : [0, 0];
  };
  // An automatic point can bend a curve without anything in the curve itself changing.
  const isReshaped = (item: string) => {
    const [a, b] = [shapes.get(item), later.get(item)];
    if (a?.kind === "circle") return was.radii.get(item) !== now.radii.get(item);
    if (a?.kind !== "curve" || b?.kind !== "curve") return a?.kind !== b?.kind;
    return (["start", "end"] as const).some((side) => {
      const handle = handleAt(before, was.points, { shape: a, side });
      const next = handleAt(after, now.points, { shape: b, side });
      return lengthOf(minus(handle, next)) > CLOSE;
    });
  };
  return [...before.constraints, ...before.dimensions].every((rule) => {
    const items = itemsOf(rule);
    const moved = items.flatMap(places).map(shift);
    const [first = [0, 0] as Position] = moved;
    if (items.some(isReshaped)) return false;
    // All of it went the same way.
    if (moved.every((by) => lengthOf(minus(by, first)) < CLOSE)) return true;
    const [a, b] = items.flatMap(places);
    if (!a || !b || moved.length !== 2) return false;
    const [dx, dy] = minus(shift(b), shift(a));
    const isSize = "value" in rule;
    // A level line stays level when its ends go up equally, but its width stays by going sideways.
    if (rule.kind === "horizontal") return Math.abs(isSize ? dx : dy) < CLOSE;
    if (rule.kind === "vertical") return Math.abs(isSize ? dy : dx) < CLOSE;
    // How far it is to something outside the sketch is for the solver to say.
    const isHere = (id: string) => id === "origin" || was.points.has(id);
    if (rule.kind !== "distance" || !isHere(a) || !isHere(b)) return false;
    const length = (points: Map<string, Position>) =>
      lengthOf(minus(points.get(b) ?? [0, 0], points.get(a) ?? [0, 0]));
    return Math.abs(length(was.points) - length(now.points)) < CLOSE;
  });
}
