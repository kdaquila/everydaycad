import { create } from "zustand";

import type { Position } from "@/format";

export type Kind = "plain" | "counterbore" | "countersink";
/** How much room a screw has. */
export type Fit = "close" | "normal" | "loose";

/** The sizes, as they were typed. They can be formulas. */
export interface Sizes {
  diameter: string;
  /** How wide the counterbore or the countersink is at the face. */
  headWidth: string;
  /** How deep the counterbore is. */
  headDepth: string;
  /** Between the two sides of the countersink, in degrees. */
  angle: string;
}

/** The holes that are being made. */
export interface Draft extends Sizes {
  /** The document they go in. */
  documentId: string;
  /** The flat face they go into, and its part. Nothing until a spot on one is clicked. */
  on?: string;
  part?: string;
  /** Their centers, in a sketch on that face. */
  spots: Position[];
  kind: Kind;
  /** The screw that the sizes are for, such as "M6". Empty when they are for no screw. */
  screw: string;
  fit: Fit;
  goes: "all" | "distance";
  distance: string;
  /** Whether anything was chosen or typed here. */
  isTouched: boolean;
}

interface HoleState {
  draft?: Draft;
  /** Where the next hole would go. */
  aimed?: Aimed;
}

export interface Aimed {
  on: string;
  part: string;
  at: Position;
}

export const useHole = create<HoleState>(() => ({}));

export const isDrilling = () => useHole.getState().draft !== undefined;

/** Why another tool can't start, as that would throw away what was chosen. */
export const whyNotBesideHole = () => (isDrilling() ? "Finish the hole first." : undefined);
