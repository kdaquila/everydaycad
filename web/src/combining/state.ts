import { create } from "zustand";

import type { Combine, OtherPart } from "@/format";

export type Operation = Combine["operation"];

/** A part that is used on the other one. */
export interface Used {
  part: string;
  /** Where the step has it already. Without this it is used where it is now. */
  was?: OtherPart;
}

/** The combine that is being made or changed. */
export interface Draft {
  /** The step, if it is there already. */
  id?: string;
  /** What that step was the last time this looked, to notice when something else changes it. */
  before?: Combine;
  /** The document it goes in. */
  documentId: string;
  /** The part that stays. Nothing until one is picked. */
  part?: string;
  /** Those that are used on it, in the order that they were picked. */
  others: Used[];
  operation: Operation;
  /** Whether the used ones stay parts of their own too. */
  keep: boolean;
  /** Whether the lines stay where a join meets the part. */
  keepLines: boolean;
  /** Whether anything was chosen here. */
  isTouched: boolean;
}

export const useCombine = create<{ draft?: Draft }>(() => ({}));

export const isCombining = () => useCombine.getState().draft !== undefined;

/** Why another tool can't start, as that would throw away what was chosen. */
export const whyNotBesideCombine = () => (isCombining() ? "Finish the combine first." : undefined);
