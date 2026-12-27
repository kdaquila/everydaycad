import { create } from "zustand";

import type { Plane } from "@/sketch/plane";

/** Where the view is cut open. It belongs to the window, like the camera, so it is never saved. */
export interface Section {
  /** The document it was made for, as faces and planes go by its names. */
  documentId: string;
  /** What it lies along, by the name in the file: XZ, plate/top or pin-plane/plane. */
  on: string;
  /** Where that is, or was before it went away. */
  base: Plane;
  isGone: boolean;
  /** How far from there, as it was typed. It can be a formula. */
  distance: string;
  /** What that came to the last time it could be worked out. */
  length: number;
  /** What is wrong with what was typed. */
  problem?: string;
  /** Usually what is in front of the plane goes. */
  isFlipped: boolean;
}

interface SectionState {
  /** It is kept while it is off, to go back to. */
  section?: Section;
  isOn: boolean;
  /** Whether its panel is open. Then the view needs the mouse to pick a plane or a face. */
  isOpen: boolean;
  /** What there was when the panel was opened, for Cancel. */
  before?: Pick<SectionState, "section" | "isOn">;
  /** The plane that a click would take. Faces are lit up by `hover`. */
  aimed?: string;
}

export const useSection = create<SectionState>(() => ({ isOn: false, isOpen: false }));

/** Whether its panel is open. A section that is only on is in nobody's way. */
export const isSectioning = () => useSection.getState().isOpen;

/** Why nothing else that needs the mouse can start. */
export const whyNotBesideSection = () => (isSectioning() ? "Finish the section first." : undefined);
