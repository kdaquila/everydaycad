import { create } from "zustand";

import type { Extrude } from "@/format";

/** How far an extrude goes, as the panel asks it. */
export type Goes = "distance" | "face" | "next" | "all";

/** What has been typed. Both can be a formula. */
export interface Typed {
  distance: string;
  /** How far it goes the other way too. Empty when it doesn't. */
  back: string;
}

/** The extrude or cut that is being made or changed. The areas it takes are in `useAreas`. */
export interface Draft extends Typed {
  /** The step, if it is there already. */
  id?: string;
  /** What that step was the last time this looked, to notice when something else changes it. */
  before?: Extrude;
  /** The document it goes in. */
  documentId: string;
  /** Nothing until one is picked. */
  sketch?: string;
  operation: Extrude["operation"];
  /** What it adds to or cuts. A new part gets one of its own, unless its sketch is in an empty one. */
  part?: string;
  goes: Goes;
  /** The face it goes up to. */
  face?: string;
  /** What that was, until it went away. */
  lost?: string;
  /** As in the file. The panel shows whether it is the other way than usual. */
  reverse: boolean;
  keepsLines: boolean;
  /** Whether a click in the view picks the face, instead of areas. */
  isPickingFace: boolean;
  /** Whether anything was chosen or typed here. */
  isTouched: boolean;
}

interface ExtrudeState {
  draft?: Draft;
}

export const useExtrude = create<ExtrudeState>(() => ({}));

export const isExtruding = () => useExtrude.getState().draft !== undefined;

/** Why another tool can't start, as that would throw away what was chosen. */
export const whyNotBesideExtrude = () => (isExtruding() ? "Finish the extrude first." : undefined);
