import { create } from "zustand";

import type { LeanPlace } from "@/format";

/** What a plane is measured from. */
export interface Base {
  /** By the names in the file: XY, plate/top, row/l1 or pin-plane/plane. */
  on: string;
  /** For an edge: which of its two faces the leans are measured from. */
  face?: string;
  /** The flat faces beside an edge, to pick that one from. */
  faces?: string[];
  /** The part it belongs to. */
  part?: string;
}

/** What has been typed. All of it can be a formula. */
export interface Typed {
  towardX: string;
  towardY: string;
  x: string;
  y: string;
}

/** The plane that is being made or changed. */
export interface Draft extends Typed {
  /** The step, if it is there already. */
  id?: string;
  /** Where that step was the last time this looked, to notice when something else changes it. */
  before?: LeanPlace;
  /** The document it goes in. */
  documentId: string;
  base?: Base;
  /** What it was measured from until that went away. It comes back if that does. */
  lost?: Base;
}

interface PlaneState {
  draft?: Draft;
  /** What the mouse or keyboard is on, except for faces and edges. Those are lit up by `hover`. */
  aimed?: string;
}

export const usePlane = create<PlaneState>(() => ({}));

/** Whether the mouse is needed to pick what a plane is measured from. */
export const isPlacing = () => usePlane.getState().draft !== undefined;
