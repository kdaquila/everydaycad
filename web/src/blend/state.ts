import { create } from "zustand";

import type { Chamfer, Fillet } from "@/format";

export type Kind = (Fillet | Chamfer)["kind"];

/** Edges that get the same size. */
export interface Group {
  /** By their names. One that is lost stays until it is taken out or replaced. */
  edges: string[];
  /** The radius or the distance, as it was typed. It can be a formula. */
  size: string;
}

/** The fillet or chamfer that is being made or changed. */
export interface Draft {
  kind: Kind;
  /** The step, if it is there already. */
  id?: string;
  /** What that step was the last time this looked, to notice when something else changes it. */
  before?: Fillet | Chamfer;
  /** The document it goes in. */
  documentId: string;
  /** The part of the edges. Nothing until one is picked. */
  part?: string;
  groups: Group[];
  /** Which of them gets the edges that are clicked. */
  active: number;
  /** The lost edge that the next click is for: which group it is in, and its place there. */
  replacing?: { group: number; edge: number };
  /** Whether anything was chosen or typed here. */
  isTouched: boolean;
}

interface BlendState {
  draft?: Draft;
}

export const useBlend = create<BlendState>(() => ({}));

export const isBlending = () => useBlend.getState().draft !== undefined;

/** Why another tool can't start, as that would throw away what was chosen. */
export function whyNotBesideBlend() {
  const { draft } = useBlend.getState();
  return draft && `Finish the ${draft.kind} first.`;
}
