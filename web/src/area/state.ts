import { create } from "zustand";

import type { AreaShape } from "@/server/messages";

/** Areas of a sketch that are being picked in the view. */
export interface Picking {
  /** The document and the sketch they are in. */
  documentId: string;
  sketch: string;
  /**
   * The shapes around each area that is picked, as the file has them. Left out until something is
   * picked, for the whole sketch: what an extrude takes that names no areas.
   */
  chosen?: string[][];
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
