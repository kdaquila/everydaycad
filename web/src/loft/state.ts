import { create } from "zustand";

import { EVERY } from "@/extrude/state";
import type { Loft, LoftMatch, OutlinePlace } from "@/format";
import type { LoftSection } from "@/state/edits";

/** What a click in the view is for: an outline, the point that it ends in, or which corners meet. */
export type Active = "outlines" | "point" | "corners";

/** The loft that is being made or changed. */
export interface Draft {
  kind: "loft";
  /** The step, if it is there already. */
  id?: string;
  /** What that step was the last time this looked, to notice when something else changes it. */
  before?: Loft;
  /** The document it goes in. */
  documentId: string;
  operation: Loft["operation"];
  /** What it adds to or cuts. */
  part?: string;
  /** In order, as the file has them. There can still be too few. */
  sections: LoftSection[];
  smooth: boolean;
  /** What was said to meet. All else is up to the engine. */
  matches: LoftMatch[];
  keepsLines: boolean;
  active: Active;
  /** The point that the next click puts another one in place of, by its id. */
  replacing?: string;
  /** The first of two places that are to meet. */
  first?: OutlinePlace;
  /** Whether anything was chosen here. */
  isTouched: boolean;
}

interface LoftState {
  draft?: Draft;
}

export const useLoft = create<LoftState>(() => ({}));

export const isLofting = () => useLoft.getState().draft !== undefined;

/**
 * All sketches stay in the view for it, as an outline can also be one of another loft. Its own do so even
 * if they are hidden.
 */
export const keptByLoft = ({ draft }: LoftState) =>
  draft &&
  [
    ...draft.sections.map((each) =>
      each.kind === "outline" ? each.sketch : each.at.on.split("/")[0],
    ),
    EVERY,
  ].join(" ");
