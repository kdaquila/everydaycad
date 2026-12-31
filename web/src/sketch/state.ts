import { create } from "zustand";

import type { Position, Sketch } from "@/format";
import { useCurrentDocument, currentDocument, sketchIn } from "@/state/file";
import type { Pose } from "@/view/orbit";

import type { Place } from "./built";

/** What a new sketch can start on: XY, XZ or YZ, or a flat face of a part. */
export interface Start {
  on: string;
  part?: string;
  place: Place;
}

/** Where the next point would land, and where that is in the view. */
export interface Mark {
  at: Position;
  /** What it landed on, such as "Corner". */
  name?: string;
  pixel: { x: number; y: number };
}

/** The tools that can tie the sketch to planes, axes, points and coordinate systems, which then show. */
const TYING = new Set([
  "coincident",
  "level",
  "tangent",
  "equal",
  "parallel",
  "perpendicular",
  "symmetric",
  "dimension",
  "mirror",
  "pickAgain",
]);

export const canTie = (tool: string | undefined) => tool !== undefined && TYING.has(tool);

/** The sketch that is open for drawing. */
export interface Open {
  id: string;
  /** The last place it is known to have been, so losing its face doesn't take the view away. */
  place: Place;
  /** Whether it was made when it was opened. If it is still empty at the end, it goes away. */
  isNew?: boolean;
  /** Where the view was, to go back to. */
  view: { pose: Pose; facing: boolean };
}

interface SketchState {
  /** Waiting for a plane or a face, to start a sketch on. */
  isPicking: boolean;
  /** The plane under the mouse or the keyboard, while picking. */
  aimed?: string;
  open?: Open;
  /** The drawing tool that is in use. */
  tool?: string;
  isSnapping: boolean;
  /** Whether everything new is drawn as construction lines. */
  isConstruction: boolean;
  mark?: Mark;
  /** The 3D view on the page. */
  element?: HTMLElement;
}

export const useSketch = create<SketchState>(() => ({
  isPicking: false,
  isSnapping: true,
  isConstruction: false,
}));

/** The sketch that is open, as it is in the file now. */
export const openSketch = () => sketchIn(currentDocument(), useSketch.getState().open?.id);

export function useOpenSketch() {
  const id = useSketch((state) => state.open?.id);
  return sketchIn(useCurrentDocument(), id);
}

/**
 * Makes construction lines of the shapes that weren't there before, while that is switched on. What
 * waits for the engine says itself whether it was, as it can be switched meanwhile.
 */
export function drawnNow(
  before: Sketch,
  after: Sketch,
  isConstruction = useSketch.getState().isConstruction,
): Sketch {
  if (!isConstruction) return after;
  const old = new Set(before.shapes.map(({ id }) => id));
  const shapes = after.shapes.map((each) =>
    old.has(each.id) ? each : { ...each, construction: true },
  );
  return { ...after, shapes };
}

/** Whether the mouse is needed for sketching, so that it doesn't select parts. */
export const isSketching = () => {
  const { isPicking, open } = useSketch.getState();
  return isPicking || Boolean(open);
};
