import { create } from "zustand";

import type { Shell } from "@/format";

/** Faces that get walls of a thickness of their own. */
export interface Wall {
  /** By their names. One that is lost stays until it is taken out or replaced. */
  faces: string[];
  /** As it was typed. It can be a formula. */
  thickness: string;
}

/** Which list of faces: the open ones, or those of one of the other walls. */
export type List = "open" | number;

/** The shell that is being made or changed. */
export interface Draft {
  /** The step, if it is there already. */
  id?: string;
  /** What that step was the last time this looked, to notice when something else changes it. */
  before?: Shell;
  /** The document it goes in. */
  documentId: string;
  /** The part to hollow out. Nothing until one is known. */
  part?: string;
  thickness: string;
  /** The faces that are taken away. */
  open: string[];
  walls: Wall[];
  isOutward: boolean;
  /** The list that gets the faces that are clicked. */
  active: List;
  /** The lost face that the next click is for: its list, and its place there. */
  replacing?: { list: List; place: number };
  /** Whether anything was chosen or typed here. */
  isTouched: boolean;
}

interface ShellState {
  draft?: Draft;
}

export const useShell = create<ShellState>(() => ({}));

export const isShelling = () => useShell.getState().draft !== undefined;

/** Why another tool can't start, as that would throw away what was chosen. */
export const whyNotBesideShell = () => (isShelling() ? "Finish the shell first." : undefined);
