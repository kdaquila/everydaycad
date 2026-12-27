import type { ComponentType } from "react";
import { create } from "zustand";

import type { Position, Sketch } from "@/format";
import { itemIds } from "@/state/edits";
import { changeSketch } from "@/state/file";
import { say } from "@/state/window";
import { Dot } from "@/view/Parts";
import { SLIP } from "@/view/useMouse";
import { WideLine } from "@/view/WideLine";

import { linesOf } from "../../lines";
import { useSketch } from "../../state";
import type { DrawingTool, Spot } from "../../tools";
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
const follow = ({ at, id }: Spot) => useDrawing.setState({ next: { at, id } });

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

/** The shape as it would be with a click right here, or else a line through the places so far. */
export function previewOf<Places extends Corner[]>(shape: ByClicks<Places>, places: Corner[]) {
  const isComplete = (each: Corner[]): each is Places => each.length === shape.hints.length;
  const sketch = isComplete(places) ? drawnAlone(shape, places) : undefined;
  if (!sketch) {
    const points = places.slice(0, 2).map(({ at }) => at);
    const line = { id: "l1", points, isConstruction: false };
    return { points, lines: points.length > 1 ? [line] : [] };
  }
  const points = new Map(sketch.points.map(({ id, at }) => [id, at]));
  return { points: [...points.values()], lines: linesOf(sketch, { points, radii: new Map() }) };
}

/** Makes the tool that draws a shape. Clicking each place works, and so does dragging to the second. */
export function byClicks<Places extends Corner[]>(shape: ByClicks<Places>): DrawingTool {
  const { id, hints, add, tooSmall, Options } = shape;
  const isComplete = (each: Corner[]): each is Places => each.length === hints.length;
  /** Whether the press under way is one of the clicks. Stopping gives it up. */
  let isHeld = false;
  /** Where the press was that placed the first point, which can also be a drag to the second. */
  let start: { x: number; y: number } | undefined;

  function place({ at, id: on }: Spot) {
    const places = [...useDrawing.getState().placed, { at, id: on }];
    if (!isComplete(places)) {
      const [last, now] = places.slice(-2);
      // Twice in the same place, such as a double click, is once.
      if (now && last && Math.hypot(now.at[0] - last.at[0], now.at[1] - last.at[1]) < 1e-6) return;
      useDrawing.setState({ placed: places, next: undefined });
      return;
    }
    const { open } = useSketch.getState();
    if (!open) return;
    if (!drawnAlone(shape, places)) {
      if (tooSmall) say(tooSmall);
      return;
    }
    forget();
    changeSketch(open.id, (sketch, file) => {
      const draft = new Draft(sketch, itemIds(file, sketch));
      add(draft, places);
      return draft.sketch;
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
      if (!placed.length) return null;
      const { points, lines } = previewOf(shape, next ? [...placed, next] : placed);
      return (
        <>
          {lines.map(({ id: line, points: along, isConstruction }) => (
            <WideLine
              key={line}
              points={flat(along)}
              color="moving"
              width={isConstruction ? 1.25 : 3}
              isDashed={isConstruction}
              onTop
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
