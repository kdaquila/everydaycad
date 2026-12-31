import { create } from "zustand";

import type { Conic, Curve, Position, Sketch } from "@/format";
import { solvedIn } from "@/sketch/built";
import { conicAt, endsOf, rhoOf } from "@/sketch/conic";
import { type End, endsAt, handleAt, lengthOf, minus, NOTHING, plus } from "@/sketch/handles";
import { linesOf } from "@/sketch/lines";
import { keepMirrored, asDrawn } from "@/sketch/mirroring";
import { followingEdges } from "@/sketch/projecting";
import { openSketch, useSketch } from "@/sketch/state";
import { useServer } from "@/server/store";
import { newItemIdOf } from "@/state/edits";
import { useFile } from "@/state/file";

import { pointsOf } from "./reshape";

/* What is selected in the open sketch, what is being dragged, and what is under the mouse. */

interface Editing {
  /** The ids of points and shapes, and of constraints and dimensions. */
  selected: string[];
  hovered?: string;
  /** The sketch as a drag has it now. It is only saved when the button is let go. */
  moving?: Sketch;
  /** The points and shapes that have moved in it. */
  moves: string[];
  /** What would go if you clicked what the mouse is over in the panel: dimensions and constraints too. */
  doomed: string[];
}

export const useEditing = create<Editing>(() => ({ selected: [], moves: [], doomed: [] }));
const { getState: get, setState: set } = useEditing;

export const selectItems = (selected: string[]) => set({ selected });

export function hoverItem(hovered: string | undefined) {
  if (get().hovered !== hovered) set({ hovered });
}

export const clearEditing = () => set(useEditing.getInitialState(), true);

const itemsIn = (sketch: Sketch | undefined) =>
  new Set(
    sketch &&
      [...sketch.points, ...sketch.shapes, ...sketch.constraints, ...sketch.dimensions].map(
        ({ id }) => id,
      ),
  );

/** Undo and other programs can take away what is selected. */
function follow() {
  const { selected, hovered } = get();
  if (!selected.length && !hovered) return;
  const there = itemsIn(openSketch());
  if (selected.some((id) => !there.has(id)))
    set({ selected: selected.filter((id) => there.has(id)) });
  if (hovered && !there.has(hovered)) set({ hovered: undefined });
}
/** Calls this when things in the open sketch get other ids, with the new one for each old one. */
export function onNewItemIds(change: (follow: (id: string) => string) => void) {
  useServer.subscribe((now, before) => {
    const { newIds: ids } = now;
    const { open } = useSketch.getState();
    if (!ids || ids === before.newIds || !open) return;
    // Only what is in a sketch that both sides had already gets new ids, so that one kept its own.
    const { currentId } = useFile.getState();
    change((id) => newItemIdOf(ids, currentId, open.id, id));
  });
}
type NewIds = Parameters<Parameters<typeof onNewItemIds>[0]>[0];
/** What has to know the new ids before the selection has them, as it goes by the selection. */
export const aheadOfSelection: ((follow: NewIds) => void)[] = [];
onNewItemIds((change) => {
  for (const tell of aheadOfSelection) tell(change);
  const { selected, hovered, doomed } = get();
  set({
    selected: selected.map(change),
    ...(hovered && { hovered: change(hovered) }),
    doomed: doomed.map(change),
  });
});
useServer.subscribe((now, before) => {
  if (now.file !== before.file) follow();
});
useSketch.subscribe((now, before) => {
  if (now.open?.id !== before.open?.id) clearEditing();
});

/** Everything joined to a line, arc or curve, from point to point. */
export function wholeShape(sketch: Sketch, id: string): string[] {
  const found = new Set([id]);
  const left = sketch.shapes.filter((shape) => shape.id === id);
  for (let shape = left.pop(); shape; shape = left.pop()) {
    if (shape.kind === "circle") continue;
    for (const { shape: next } of [shape.start, shape.end].flatMap((point) =>
      endsAt(sketch, point),
    )) {
      if (found.has(next.id)) continue;
      found.add(next.id);
      left.push(next);
    }
  }
  return [...found];
}

// Handles

export interface Handle extends End<Curve> {
  /** The point it belongs to, and where it ends. */
  from: Position;
  to: Position;
}

/**
 * The handles to show: of the curves that are selected, and those at a point that is. A drawing that is
 * held as one piece keeps its shape, so it has none.
 */
export function handlesShown(saved: Sketch, selected: string[]): Handle[] {
  const those = new Set(selected);
  const { points } = solvedIn(saved);
  const sketch = asDrawn(saved, points);
  // One that is projected goes by its edge, and so does its mirror image.
  const projected = followingEdges(saved);
  return sketch.shapes.flatMap((shape) =>
    shape.kind === "curve" && shape.drawing === undefined && !projected.has(shape.id)
      ? (["start", "end"] as const).flatMap((side): Handle[] => {
          if (!those.has(shape.id) && !those.has(shape[side])) return [];
          const from = points.get(shape[side]);
          const handle = handleAt(sketch, points, { shape, side });
          if (!from || lengthOf(handle) < NOTHING) return [];
          return [{ shape, side, from, to: plus(from, handle) }];
        })
      : [],
  );
}

/** Where to pull at a conic to change how far it goes towards its corner. */
export interface Bulge {
  shape: Conic;
  /** Halfway between its ends, and the top of the curve. */
  from: Position;
  to: Position;
  /** From one end to its corner, and on to the other. */
  guide: Position[];
}

/** Those of the conics that are selected, or that have a selected point. */
export function bulgesShown(saved: Sketch, selected: string[]): Bulge[] {
  const those = new Set(selected);
  const solved = solvedIn(saved);
  const { points } = solved;
  const projected = followingEdges(saved);
  return keepMirrored(saved, points).shapes.flatMap((shape): Bulge[] => {
    if (shape.kind !== "conic" || shape.drawing !== undefined || projected.has(shape.id)) return [];
    if (![shape.id, ...pointsOf(shape)].some((id) => those.has(id))) return [];
    const ends = endsOf(points, shape);
    if (!ends) return [];
    const [start, , end] = ends;
    const from: Position = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2];
    return [{ shape, from, to: conicAt(ends, rhoOf(shape, solved), 0.5), guide: [...ends] }];
  });
}

// Finding what is under the mouse

/** How near the mouse has to be, in pixels. */
const POINT_REACH = 10;
const HANDLE_REACH = 9;
export const LINE_REACH = 7;

export interface Hit {
  id: string;
  kind: "point" | "shape";
}

function nearest<Thing>(things: Thing[], reach: number, offBy: (thing: Thing) => number) {
  let best: { thing: Thing; off: number } | undefined;
  for (const thing of things) {
    const off = offBy(thing);
    if (off <= reach && off < (best?.off ?? Infinity)) best = { thing, off };
  }
  return best?.thing;
}

export interface Aim {
  exact: Position;
  pixel: number;
}

export const handleUnder = (sketch: Sketch, selected: string[], { exact, pixel }: Aim) =>
  nearest(handlesShown(sketch, selected), HANDLE_REACH * pixel, ({ to }) =>
    lengthOf(minus(to, exact)),
  );

export const bulgeUnder = (sketch: Sketch, selected: string[], { exact, pixel }: Aim) =>
  nearest(bulgesShown(sketch, selected), HANDLE_REACH * pixel, ({ to }) =>
    lengthOf(minus(to, exact)),
  );

/** The point or shape under the mouse. Points win, as they lie on the shapes, unless they are left out. */
export function itemUnder(
  sketch: Sketch,
  { exact, pixel }: Aim,
  hasPoints = true,
): Hit | undefined {
  const solved = solvedIn(sketch);
  const point = nearest(hasPoints ? [...solved.points] : [], POINT_REACH * pixel, ([, at]) =>
    lengthOf(minus(at, exact)),
  );
  if (point) return { id: point[0], kind: "point" };
  const near = linesOf(sketch, solved).map(({ id, points }) => ({ id, ...along(points, exact) }));
  const shape = nearest(near, LINE_REACH * pixel, ({ off }) => off);
  return shape && { id: shape.id, kind: "shape" };
}

/** Where the mouse is on this shape, if it is on it: the place, and how far along, from 0 to 1. */
export function placeOn(sketch: Sketch, id: string, { exact, pixel }: Aim) {
  const line = linesOf(sketch).find((each) => each.id === id);
  const place = line && along(line.points, exact);
  return place && place.off <= LINE_REACH * pixel ? place : undefined;
}

function along(points: Position[], at: Position) {
  let best: { off: number; along: number; at: Position } = { off: Infinity, along: 0, at };
  for (let index = 1; index < points.length; index++) {
    const [a, b] = [points[index - 1]!, points[index]!];
    const [way, there] = [minus(b, a), minus(at, a)];
    const length = way[0] ** 2 + way[1] ** 2 || 1;
    const part = Math.min(Math.max((way[0] * there[0] + way[1] * there[1]) / length, 0), 1);
    const on: Position = [way[0] * part, way[1] * part];
    const off = lengthOf(minus(there, on));
    if (off < best.off)
      best = { off, along: (index - 1 + part) / (points.length - 1), at: plus(a, on) };
  }
  return best;
}

/** What a drag takes along, which shouldn't be snapped to. */
export function touching(sketch: Sketch, moving: Set<string>) {
  const shapes = sketch.shapes.filter((shape) => pointsOf(shape).some((id) => moving.has(id)));
  return [...moving, ...shapes.map(({ id }) => id)];
}
