import { create } from "zustand";

import type { AreaShape } from "@/server/messages";

/** Areas of a sketch that are being picked in the view. */
export interface Picking {
  /** The document and the sketch they are in. */
  documentId: string;
  sketch: string;
  /** The shapes around each area that is picked, as the file has them. */
  chosen: string[][];
  /** The extrude that they are for, if it is there already and only its areas change. */
  step?: string;
  /** What that extrude had the last time this looked, to notice when something else changes it. */
  before?: string[][];
  /** Whether anything was picked or left out here. */
  isChanged: boolean;
}

interface AreasState {
  picking?: Picking;
  /** What the mouse is on, in the view or in the list. */
  aimed?: AreaShape;
}

export const useAreas = create<AreasState>(() => ({}));

/** Whether the mouse is needed to pick areas. */
export const isPickingAreas = () => useAreas.getState().picking !== undefined;
