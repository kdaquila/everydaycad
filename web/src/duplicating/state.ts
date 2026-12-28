import { create } from "zustand";

export const AXES = ["X", "Y", "Z"] as const;
export type Axis = (typeof AXES)[number];

/** How far the copies go along one axis. */
export interface Far {
  /** A number or a formula, as it was typed. */
  typed: string;
  /** What that comes to, in mm. Nothing while it is being worked out, or if it can't be. */
  value?: number;
  problem?: string;
}

/** What the panel for copies with their joints asks for. */
export interface Draft {
  /** The document that the parts are in, which the copies go into as well. */
  documentId: string;
  /** The parts to copy. They are the ones that are selected. */
  parts: string[];
  /** How far from the originals. Left out until something is typed, and then they get a free spot. */
  far?: Record<Axis, Far>;
  /** The joints to parts that aren't copied, as far as someone said whether the copies get them too. */
  outside: Record<string, boolean>;
  /** The same for the rigid groups with parts that aren't copied. */
  groups: Record<string, boolean>;
  /** Whether parts were selected already when it opened. */
  hadParts: boolean;
  /** Whether something was chosen, that would be lost without OK. */
  isTouched: boolean;
}

export const useDuplicate = create<{ draft?: Draft }>(() => ({}));

export const isDuplicating = () => useDuplicate.getState().draft !== undefined;
