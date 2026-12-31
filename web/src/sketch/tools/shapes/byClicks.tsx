import type { ComponentType } from "react";
import { create } from "zustand";

import type { EcadFile, Position, Sketch } from "@/format";
import { useServer } from "@/server/store";
import { itemIds } from "@/state/edits";
import { changeSketch, openFile } from "@/state/file";
import { say } from "@/state/window";
import { Dot } from "@/view/Parts";
import { SLIP } from "@/view/useMouse";
import { WideLine } from "@/view/WideLine";

import { inLine, watchIds } from "../../adding";
import { solvedIn } from "../../built";
import { linesOf } from "../../lines";
import { isSameSketch } from "../../sameSketch";
import { aboutSketch } from "../../solving";
import { drawnNow, openSketch, useOpenSketch, useSketch } from "../../state";
import type { DrawingTool, Spot } from "../../tools";
import { itemUnder, onNewItemIds } from "../editing/editing";
import { type Corner, Draft } from "./draft";
import { endingAt, nearestOn, touchableIn, touchableUnder } from "./touching";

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
  /** The first clicks, as many as this, pick a line, arc or circle that the shape touches. */
  touches?: number;
  /** The first click has to be on the end of a line or arc, for a shape that goes on from it. */
  goesOn?: boolean;
  /** The last place is somewhere around the first one, and it matters which way the mouse went. */
  turns?: boolean;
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

/** The shape stays on your own points, also when someone else added one with the same id. */
onNewItemIds((change) => {
  const { placed, next } = useDrawing.getState();
  const move = ({ id, on, ...place }: Corner): Corner => ({
    ...place,
    ...(id && { id: change(id) }),
    ...(on && { on: { ...on, id: change(on.id) } }),
  });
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
    if (place.on) {
      const shape = touchableIn(sketch, place.on.id);
      return { ...place, on: shape && { ...place.on, shape } };
    }
    const at = place.id && points.get(place.id);
    if (at) return { ...place, at, ...(place.goesOn && { goesOn: endingAt(sketch, place.id!) }) };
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
  // What it touches says little about the shape until all of them are there.
  if (!sketch && shape.touches) return { points: [], lines: [], dashed: [] };
  if (!sketch) {
    const points = places.slice(0, guides.length ? undefined : 2).map(({ at }) => at);
    const lines = guides.length ? guides : points.length > 1 ? [points] : [];
    return { points, lines, dashed: [] };
  }
  const points = new Map(sketch.points.map(({ id, at }) => [id, at]));
  const drawn = linesOf(sketch, { points, radii: new Map() });
  const lines = joined(drawn.filter((line) => !line.isConstruction));
  const dashed = drawn.filter((line) => line.isConstruction).map((line) => line.points);
  return { points: [...points.values()], lines: [...lines, ...guides], dashed };
}

const CIRCLE = 2 * Math.PI;

/** How far around the center it is by now, less than a whole circle. Without a before, the short way. */
function turnedTo(center: Position, from: Position, to: Position, before = 0) {
  const angle = (at: Position) => Math.atan2(at[1] - center[1], at[0] - center[0]);
  const step = angle(to) - angle(from) - before;
  const turned = before + step - CIRCLE * Math.round(step / CIRCLE);
  return turned % CIRCLE;
}

/** Makes the tool that draws a shape. Clicking each place works, and so does dragging to the second. */
export function byClicks<Places extends Corner[]>(shape: ByClicks<Places>): DrawingTool {
  const { id, hints, add, tooSmall, whyNot, touches = 0, goesOn, turns, Options } = shape;
  const isComplete = (each: Corner[]): each is Places => each.length === hints.length;
  /** Whether the press under way is one of the clicks. Stopping gives it up. */
  let isHeld = false;
  /** Where the press was that placed the first point, which can also be a drag to the second. */
  let start: { x: number; y: number } | undefined;

  /** The place under the mouse, or why it isn't one. */
  function placeUnder(sketch: Sketch, spot: Spot): Corner | string {
    const { at, id: point, exact } = spot;
    const { placed, next } = useDrawing.getState();
    if (placed.length < touches) {
      const on = touchableUnder(sketch, spot);
      const touched = on && touchableIn(sketch, on);
      if (!on || !touched) return "Click a line, arc or circle of this sketch.";
      if (placed.some((each) => each.on?.id === on)) return "That one is picked already.";
      return { at: nearestOn(exact, touched), exact, on: { id: on, shape: touched } };
    }
    if (goesOn && !placed.length) {
      const hit = itemUnder(sketch, spot);
      const ends = hit?.kind === "point" ? endingAt(sketch, hit.id) : [];
      const end = solvedIn(sketch).points.get(hit?.id ?? "");
      if (!hit || !end || !ends.length) return "Click the end of a line or arc.";
      return { at: end, id: hit.id, exact, goesOn: ends };
    }
    const [center, from] = placed;
    if (turns && center && from)
      return { at, id: point, exact, turned: turnedTo(center.at, from.at, at, next?.turned) };
    return { at, id: point, exact };
  }

  function follow(spot: Spot) {
    const sketch = openSketch();
    const next = sketch && placeUnder(sketch, spot);
    useDrawing.setState({ next: typeof next === "string" ? undefined : next });
  }

  const drawn = (sketch: Sketch, file: EcadFile, places: Places) => {
    const draft = new Draft(sketch, itemIds(file, sketch));
    add(draft, places);
    return draft.sketch;
  };
  const draw = (open: string, places: Places, isLastNeeded = true) =>
    changeSketch(open, (sketch, file) => {
      const next = drawn(sketch, file, places);
      const constraints = isLastNeeded ? next.constraints : next.constraints.slice(0, -1);
      return drawnNow(sketch, { ...next, constraints });
    });

  /** Leaves out its last constraint if the others say that already. Only the engine knows. */
  async function drawWithoutRepeat(open: string, places: Places) {
    const [file, sketch, isStale] = [openFile(), openSketch(), watchIds()];
    if (!file || sketch?.id !== open) return;
    const next = drawn(sketch, file, places);
    const last = next.constraints.slice(-1).map((constraint) => constraint.id);
    const looked = await useServer
      .getState()
      .askSketch("look", { ...aboutSketch(next), new: last });
    const now = openSketch();
    if (isStale() || !now || !isSameSketch(now, sketch)) {
      say("The sketch was changed meanwhile. Try that again.");
      return;
    }
    draw(open, places, typeof looked === "string" || !looked.adds_nothing);
  }

  function place(spot: Spot) {
    const { open } = useSketch.getState();
    const drawnOn = openSketch();
    if (!open || !drawnOn) return;
    const placed = placesIn(drawnOn, useDrawing.getState().placed);
    // Undo, or someone else, can take away what was picked before.
    const isGone =
      placed.slice(0, touches).some(({ on }) => !on) || (goesOn && placed[0] && !placed[0].id);
    if (isGone) {
      forget();
      say("What you picked is gone. Start again.");
      return;
    }
    const corner = placeUnder(drawnOn, spot);
    if (typeof corner === "string") {
      say(corner);
      return;
    }
    const places = [...placed, ...placesIn(drawnOn, [corner])];
    if (!isComplete(places)) {
      const [last, now] = places.slice(-2);
      // Twice in the same place, such as a double click, is once.
      if (now && last && !now.on && isSame(now.at, last.at)) return;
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
    // From the middle between two lines, a circle that touches one of them touches the other too. And
    // three corners can have a right angle already.
    const [last, ...others] = places.toReversed();
    if (last?.id && (touches || others.every((each) => each.id)))
      void inLine(() => drawWithoutRepeat(open.id, places));
    else draw(open.id, places);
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
    isPicking: () => useDrawing.getState().placed.length < touches,
    Hint: () => {
      const count = useDrawing((state) => state.placed.length);
      return hints[count];
    },
    Preview: () => {
      const { placed, next } = useDrawing();
      const sketch = useOpenSketch();
      const isConstruction = useSketch((state) => state.isConstruction);
      // What would be picked lights up before the first click too.
      if (!sketch || (!placed.length && !(touches && next))) return null;
      const places = placesIn(sketch, next ? [...placed, next] : placed);
      const { points, lines, dashed } = previewOf(shape, places);
      const touched = new Set(places.map(({ on }) => on?.id));
      return (
        <>
          {touches > 0 &&
            linesOf(sketch)
              .filter((line) => touched.has(line.id))
              .map((line) => (
                <WideLine
                  key={line.id}
                  points={flat(line.points)}
                  color="selected"
                  width={3}
                  onTop
                />
              ))}
          {dashed.map((line, index) => (
            <WideLine key={index} points={flat(line)} color="moving" width={2} onTop isDashed />
          ))}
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
