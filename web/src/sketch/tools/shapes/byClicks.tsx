import type { ComponentType } from "react";
import { create } from "zustand";

import type { Position, Sketch } from "@/format";
import { itemIds } from "@/state/edits";
import { changeSketch } from "@/state/file";
import { say } from "@/state/window";
import { Dot } from "@/view/Parts";
import { SLIP } from "@/view/useMouse";
import { WideLine } from "@/view/WideLine";

import { solvedIn } from "../../built";
import { linesOf } from "../../lines";
import { drawnNow, openSketch, useOpenSketch, useSketch } from "../../state";
import type { DrawingTool, Spot } from "../../tools";
import { onNewItemIds } from "../editing/editing";
import { type Corner, Draft } from "./draft";

/** A shape that is drawn by clicking a few places. */
interface ByClicks<Places extends Corner[]> {
  /** The id of its command. */
  id: string;
  /** What to do for each click, for the bottom left. There are as many clicks as hints. */
  hints: { [Index in keyof Places]: string };
  /** What to say when that click leaves nothing to draw. */
  tooSmall?: string;
  /** Adds the shape, or gives back false if there is nothing to draw. */
  add: (draft: Draft, places: Places) => boolean;
  /** Why the last of these can't go there, or nothing. */
  whyNot?: (places: Corner[]) => string | undefined;
  /** Lines that only help, for the places so far. */
  guides?: (places: Corner[]) => Position[][];
  Options?: ComponentType;
}

/** What is being drawn. Only one tool is in use at a time, so they share it. */
interface Drawing {
  placed: Corner[];
  /** Where the mouse is. */
  next?: Corner;
}

const useDrawing = create<Drawing>(() => ({ placed: [] }));
const forget = () => useDrawing.setState({ placed: [], next: undefined });
const follow = ({ at, id, exact }: Spot) => useDrawing.setState({ next: { at, id, exact } });

/** The shape stays on your own points, also when someone else added one with the same id. */
onNewItemIds((change) => {
  const { placed, next } = useDrawing.getState();
  const move = (place: Corner) => (place.id ? { ...place, id: change(place.id) } : place);
  useDrawing.setState({ placed: placed.map(move), next: next && move(next) });
});

const EMPTY: Sketch = {
  id: "drawing",
  name: "Drawing",
  kind: "sketch",
  on: "XY",
  points: [],
  shapes: [],
  constraints: [],
  dimensions: [],
};

/** The whole shape, drawn on its own. */
function drawnAlone<Places extends Corner[]>({ add }: ByClicks<Places>, places: Places) {
  let count = 0;
  // The points of the open sketch aren't here, and could have the same ids as those of the shape.
  const draft = new Draft(EMPTY, (prefix) => `${prefix}${++count}`, false);
  return add(draft, places) ? draft.sketch : undefined;
}

const flat = (points: Position[]) => points.flatMap(([x, y]) => [x, y, 0]);
const isSame = (a: Position, b: Position) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;

/**
 * The places as they are now. A point can have moved since it was clicked. And a click right on a
 * point uses it even without snapping, so that a double click doesn't leave two.
 */
function placesIn(sketch: Sketch, places: Corner[]): Corner[] {
  const { points } = solvedIn(sketch);
  return places.map((place) => {
    const at = place.id && points.get(place.id);
    if (at) return { ...place, at };
    const [id] = [...points].find(([, point]) => isSame(point, place.at)) ?? [];
    return { ...place, id };
  });
}

/** Lines that go on from each other as one, which is quicker to draw. */
function joined(lines: { points: Position[] }[]) {
  const paths: Position[][] = [];
  for (const { points } of lines) {
    const last = paths.at(-1);
    const [end, start] = [last?.at(-1), points[0]];
    if (last && end && start && isSame(end, start)) last.push(...points.slice(1));
    else paths.push([...points]);
  }
  return paths;
}

/** The shape as it would be with a click right here, or else a line through the places so far. */
export function previewOf<Places extends Corner[]>(shape: ByClicks<Places>, places: Corner[]) {
  const isComplete = (each: Corner[]): each is Places => each.length === shape.hints.length;
  const sketch = isComplete(places) ? drawnAlone(shape, places) : undefined;
  const guides = shape.guides?.(places) ?? [];
  if (!sketch) {
    const points = places.slice(0, guides.length ? undefined : 2).map(({ at }) => at);
    return { points, lines: guides.length ? guides : points.length > 1 ? [points] : [] };
  }
  const points = new Map(sketch.points.map(({ id, at }) => [id, at]));
  const lines = joined(linesOf(sketch, { points, radii: new Map() }));
  return { points: [...points.values()], lines: [...lines, ...guides] };
}

/** Makes the tool that draws a shape. Clicking each place works, and so does dragging to the second. */
export function byClicks<Places extends Corner[]>(shape: ByClicks<Places>): DrawingTool {
  const { id, hints, add, tooSmall, whyNot, Options } = shape;
  const isComplete = (each: Corner[]): each is Places => each.length === hints.length;
  /** Whether the press under way is one of the clicks. Stopping gives it up. */
  let isHeld = false;
  /** Where the press was that placed the first point, which can also be a drag to the second. */
  let start: { x: number; y: number } | undefined;

  function place({ at, id: on, exact }: Spot) {
    const { open } = useSketch.getState();
    const drawnOn = openSketch();
    if (!open || !drawnOn) return;
    const places = placesIn(drawnOn, [...useDrawing.getState().placed, { at, id: on, exact }]);
    if (!isComplete(places)) {
      const [last, now] = places.slice(-2);
      // Twice in the same place, such as a double click, is once.
      if (now && last && isSame(now.at, last.at)) return;
      const problem = whyNot?.(places);
      if (problem) say(problem);
      else useDrawing.setState({ placed: places, next: undefined });
      return;
    }
    if (!drawnAlone(shape, places)) {
      if (tooSmall) say(tooSmall);
      return;
    }
    forget();
    changeSketch(open.id, (sketch, file) => {
      const draft = new Draft(sketch, itemIds(file, sketch));
      add(draft, places);
      return drawnNow(sketch, draft.sketch);
    });
  }

  function stop() {
    const wasDrawing = useDrawing.getState().placed.length > 0;
    isHeld = false;
    forget();
    return wasDrawing;
  }

  return {
    id,
    Options,
    Hint: () => {
      const count = useDrawing((state) => state.placed.length);
      return hints[count];
    },
    Preview: () => {
      const { placed, next } = useDrawing();
      const sketch = useOpenSketch();
      const isConstruction = useSketch((state) => state.isConstruction);
      if (!placed.length || !sketch) return null;
      const places = placesIn(sketch, next ? [...placed, next] : placed);
      const { points, lines } = previewOf(shape, places);
      return (
        <>
          {lines.map((line, index) => (
            <WideLine
              key={index}
              points={flat(line)}
              color="moving"
              width={3}
              onTop
              isDashed={isConstruction}
            />
          ))}
          {points.map(([x, y], index) => (
            <Dot key={index} at={[x, y, 0]} color="moving" size={12} />
          ))}
        </>
      );
    },
    press: (spot) => {
      isHeld = true;
      start = undefined;
      if (useDrawing.getState().placed.length || hints.length === 1) return;
      start = { x: spot.event.clientX, y: spot.event.clientY };
      place(spot);
    },
    drag: (spot) => {
      if (isHeld) follow(spot);
    },
    move: follow,
    release: (spot) => {
      const { clientX, clientY } = spot.event;
      const wasClick = start && Math.hypot(clientX - start.x, clientY - start.y) < SLIP;
      if (isHeld && !wasClick) place(spot);
      isHeld = false;
    },
    stop,
    leave: stop,
  };
}
