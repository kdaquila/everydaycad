import { create } from "zustand";

import type { PointRef } from "@/format";
import type { Marker } from "@/state/edits";

export type Kind = Marker["kind"];

/** What to call each kind in a sentence, and what its first one is called. */
export const CALLED: Record<Kind, { word: string; name: string }> = {
  plane: { word: "plane", name: "Plane" },
  axis: { word: "axis", name: "Axis" },
  point: { word: "point", name: "Point" },
  ucs: { word: "UCS", name: "UCS" },
};

/** Something to measure from, taken in one way. An edge can be a direction, or the point halfway. */
export interface Base {
  /**
   * flat has a place, an x and a y. line is straight, and a plane can lean from it. straight only has
   * a direction, as an axis and the line through a hole do. round is a round face. spot is a point.
   */
  as: "flat" | "line" | "straight" | "round" | "spot";
  /** By the names in the file: XY, X, origin, plate/top, row/l1 or pin-plane/plane. */
  on: string;
  /** For a point: which one of the thing. */
  at?: PointRef["kind"];
  /** For an edge that a plane leans from: which of its two faces the leans are measured from. */
  face?: string;
  /** The flat faces beside an edge, to pick that one from. */
  faces?: string[];
  /** The part it belongs to. */
  part?: string;
}

/** Something that was picked. */
export interface Taken extends Base {
  /** What else it can be taken as, if that fits better with the rest. */
  or?: Base[];
  /** The engine couldn't find it, so it has to be picked again. */
  isGone?: boolean;
}

/** What has been typed. All of it can be a formula. */
export interface Typed {
  towardX: string;
  towardY: string;
  x: string;
  y: string;
  offset: string;
  angle: string;
  turn: string;
}

/** The plane, axis, point or UCS that is being made or changed. */
export interface Draft extends Typed {
  kind: Kind;
  /** The step, if it is there already. */
  id?: string;
  /** Where that step was the last time this looked, to notice when something else changes it. */
  before?: Marker["place"];
  /** The document it goes in. */
  documentId: string;
  /** In the order they were clicked. For a UCS: its place, its z and its x, any of which can be empty. */
  picks: (Taken | undefined)[];
  /** For a UCS: which of those the next click is for. */
  slot: number;
  reverse: boolean;
}

interface PlaneState {
  draft?: Draft;
  /** What a click would take. Faces, edges and corners are lit up by `hover` as well. */
  aimed?: Taken;
}

export const usePlane = create<PlaneState>(() => ({}));

/** Whether the mouse is needed to pick what a plane, axis, point or UCS is measured from. */
export const isPlacing = () => usePlane.getState().draft !== undefined;

/** Why nothing else can start while one is being made. */
export function whyNotBesidePlacing() {
  const { draft } = usePlane.getState();
  return draft && `Finish the ${CALLED[draft.kind].word} first.`;
}
