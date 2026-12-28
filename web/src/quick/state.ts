import { create } from "zustand";

import type { Extrude, Position } from "@/format";

export type Kind = "box" | "cylinder";

/** The sizes, as they were typed. They can be formulas. */
export interface Sizes {
  /** Along the x of the sketch. This and the next are only for a box. */
  width: string;
  /** Along its y. */
  depth: string;
  /** Only for a cylinder. */
  diameter: string;
  height: string;
}

/** Where a click lands. */
export interface Spot {
  /** A plane or a flat face, as the file calls it. */
  on: string;
  /** The part that is on, if any. */
  home?: string;
  /** The middle of the solid, in a sketch on that. */
  at: Position;
}

/** The box or cylinder that is being made. */
export interface Draft extends Sizes {
  kind: Kind;
  /** The document it goes in. */
  documentId: string;
  /** Nothing until a plane or a face is clicked. */
  spot?: Spot;
  operation: Extrude["operation"];
  /** Whether someone chose that. Until then it goes by what is clicked. */
  isOperationChosen: boolean;
  /** What it adds to or cuts. */
  part?: string;
  /** Whether it goes against the way that the plane or face faces. */
  reverse: boolean;
  /** Whether anything was chosen or typed here. */
  isTouched: boolean;
}

interface QuickState {
  draft?: Draft;
  /** Where a click would put it. */
  aimed?: Spot;
}

export const useQuick = create<QuickState>(() => ({}));

/** Whether Quick box or Quick cylinder is open. */
export const isQuick = () => useQuick.getState().draft !== undefined;

/** Why another tool can't start, as that would throw away what was chosen. */
export function whyNotBesideQuick() {
  const { draft } = useQuick.getState();
  return draft && `Finish the ${draft.kind} first.`;
}
