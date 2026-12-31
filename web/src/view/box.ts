import { Vector3 } from "three";
import { create } from "zustand";

import type { Position, Sketch } from "@/format";
import type { Solid } from "@/server/shapes";
import { solvedIn } from "@/sketch/built";
import { eyeOn } from "@/sketch/eye";
import { finely } from "@/sketch/fine";
import { linesOf } from "@/sketch/lines";
import { type Plane, toSpace } from "@/sketch/plane";

import { type Lens, screenOf } from "./pick";

/* A box that is drawn with the mouse, to select what is in it. */

interface Pixel {
  x: number;
  y: number;
}

/** In pixels of the view. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** Drawn from right to left, it also takes what is only partly inside. */
  takesTouched: boolean;
}

interface Boxing {
  box?: Box;
  /** What is in it so far, which lights up: parts, or points and shapes of the open sketch. */
  parts: ReadonlySet<string>;
  items: ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();
export const useBox = create<Boxing>(() => ({ parts: NONE, items: NONE }));

export function clearBox() {
  if (useBox.getState().box) useBox.setState(useBox.getInitialState(), true);
}

/** It stays inside the view, as nobody sees what is beside that. */
export function boxBetween(from: Pixel, to: Pixel, { width, height }: Lens): Box {
  const [x, y] = [Math.min(Math.max(to.x, 0), width), Math.min(Math.max(to.y, 0), height)];
  return {
    left: Math.min(from.x, x),
    top: Math.min(from.y, y),
    right: Math.max(from.x, x),
    bottom: Math.max(from.y, y),
    takesTouched: to.x < from.x,
  };
}

const isInside = ({ left, top, right, bottom }: Box, { x, y }: Pixel) =>
  x >= left && x <= right && y >= top && y <= bottom;

/** Whether a line or something flat without dents touches the box. Its corners are in order. */
export function touches({ left, top, right, bottom }: Box, corners: Pixel[]) {
  const [xs, ys] = [corners.map(({ x }) => x), corners.map(({ y }) => y)];
  if (Math.max(...xs) < left || Math.min(...xs) > right) return false;
  if (Math.max(...ys) < top || Math.min(...ys) > bottom) return false;
  // They are apart if one of its sides has all of it on one side, and all of the box on the other.
  return corners.every((from, index) => {
    const to = corners[(index + 1) % corners.length]!;
    const [dx, dy] = [to.x - from.x, to.y - from.y];
    const off = (x: number, y: number) => (x - from.x) * dy - (y - from.y) * dx;
    const its = corners.map(({ x, y }) => off(x, y));
    const ofBox = [off(left, top), off(right, top), off(right, bottom), off(left, bottom)];
    return Math.max(...ofBox) >= Math.min(...its) && Math.min(...ofBox) <= Math.max(...its);
  });
}

// Points and shapes of a sketch

/** The points and shapes of a sketch that a box takes. */
export function itemsIn(box: Box, sketch: Sketch, plane: Plane, lens: Lens): string[] {
  const { nearest, toScreen, cut } = screenOf(lens);
  const solved = solvedIn(sketch);
  const place = (at: Position) => toSpace(plane, at);
  const points = [...solved.points].flatMap(([id, at]) => {
    const spot = toScreen(place(at));
    return spot.w > nearest && isInside(box, spot) ? [id] : [];
  });
  const shapes = finely(linesOf(sketch, solved), eyeOn(plane)).filter(({ points: along }) => {
    const places = along.map(place);
    if (!box.takesTouched)
      return places.map(toScreen).every((spot) => spot.w > nearest && isInside(box, spot));
    return places.some((to, index) => {
      const ends = index > 0 && cut(places[index - 1]!, to);
      return ends && touches(box, [...ends]);
    });
  });
  return [...points, ...shapes.map(({ id }) => id)];
}

// Parts

/** Where a part is in the picture. */
interface Seen {
  xs: Float32Array;
  ys: Float32Array;
  /** Around all of it. */
  around: Omit<Box, "takesTouched">;
  /** Whether some of it is behind the camera. */
  isBehind: boolean;
}

/** A box can be drawn over hundreds of parts, and only the box changes meanwhile. */
const known = new WeakMap<Solid, { key: string; seen: Seen }>();

function seenIn(solid: Solid, lens: Lens): Seen {
  const { camera, width, height } = lens;
  const { elements } = camera.matrixWorldInverse;
  const key = [...camera.projectionMatrix.elements, ...elements, width, height].join();
  const last = known.get(solid);
  if (last?.key === key) return last.seen;
  const { nearest, toScreen } = screenOf(lens);
  const { positions, triangles } = solid;
  const [xs, ys] = [positions.length, positions.length].map((all) => new Float32Array(all / 3));
  const at = new Vector3();
  for (let point = 0; point < xs!.length; point++) {
    const { x, y, w } = toScreen(at.fromArray(positions, point * 3));
    xs![point] = w > nearest ? x : NaN;
    ys![point] = w > nearest ? y : NaN;
  }
  const around = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  let isBehind = false;
  // A section view leaves points that nothing uses any more.
  for (const point of triangles) {
    const [x, y] = [xs![point]!, ys![point]!];
    if (Number.isNaN(x)) {
      isBehind = true;
      continue;
    }
    if (x < around.left) around.left = x;
    if (x > around.right) around.right = x;
    if (y < around.top) around.top = y;
    if (y > around.bottom) around.bottom = y;
  }
  const seen = { xs: xs!, ys: ys!, around, isBehind };
  known.set(solid, { key, seen });
  return seen;
}

function isTouched(box: Box, solid: Solid, lens: Lens) {
  const { xs, ys, around, isBehind } = seenIn(solid, lens);
  const { left, top, right, bottom } = box;
  const isBeside =
    around.right < left || around.left > right || around.bottom < top || around.top > bottom;
  if (isBeside && !isBehind) return false;
  const { cut } = screenOf(lens);
  const { positions, triangles } = solid;
  const placeOf = (point: number) => new Vector3().fromArray(positions, point * 3);
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = [triangles[i]!, triangles[i + 1]!, triangles[i + 2]!];
    const [ax, bx, cx, ay, by, cy] = [xs[a]!, xs[b]!, xs[c]!, ys[a]!, ys[b]!, ys[c]!];
    if (Number.isNaN(ax + bx + cx)) {
      const places = [placeOf(a), placeOf(b), placeOf(c)];
      const corners = places.flatMap((from, side) => cut(from, places[(side + 1) % 3]!) ?? []);
      if (corners.length && touches(box, corners)) return true;
      continue;
    }
    // Most are far from it, and there can be hundreds of thousands.
    if (ax < left && bx < left && cx < left) continue;
    if (ax > right && bx > right && cx > right) continue;
    if (ay < top && by < top && cy < top) continue;
    if (ay > bottom && by > bottom && cy > bottom) continue;
    const corners = [
      { x: ax, y: ay },
      { x: bx, y: by },
      { x: cx, y: cy },
    ];
    if (touches(box, corners)) return true;
  }
  return false;
}

/** The ids of the parts that a box takes, also those behind others. */
export function partsIn(box: Box, solids: Solid[], lens: Lens): string[] {
  const isTaken = (solid: Solid) => {
    if (!solid.triangles.length) return false;
    if (box.takesTouched) return isTouched(box, solid, lens);
    const { around, isBehind } = seenIn(solid, lens);
    const { left, top, right, bottom } = around;
    return (
      !isBehind && isInside(box, { x: left, y: top }) && isInside(box, { x: right, y: bottom })
    );
  };
  return solids.filter(isTaken).map(({ id }) => id);
}
