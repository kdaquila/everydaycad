import { create } from "zustand";

import type { Insert, Mirror } from "@/format";
import type { Taken } from "@/plane/state";

/** What the next click in the view is for. */
export type Picking = "what" | "across";

/** The mirror that is being made or changed. */
export interface Draft {
  /** The step, if it is there already. */
  id?: string;
  /** What that step was the last time this looked, to notice when something else changes it. */
  before?: Mirror | Insert;
  /** The document it goes in. */
  documentId: string;
  /** Whether it mirrors steps of a part, or the whole part. */
  of: "steps" | "parts";
  /** The part, or the one that the steps are of. Nothing until something is picked. */
  part?: string;
  /** Whether the other half becomes a part of its own. Steps always join. */
  isNew: boolean;
  /** The steps. */
  repeats: string[];
  /** The flat face, plane or UCS that it goes across. */
  across?: string;
  picking?: Picking;
  /** Whether anything was chosen here. */
  isTouched: boolean;
}

export const useMirroring = create<{ draft?: Draft }>(() => ({}));

export const isMirroring = () => useMirroring.getState().draft !== undefined;

/** Whether the view has the parts where they were drawn, as steps go by that. A new part goes by where
 * they are. */
export const isMirroringAsDrawn = () => useMirroring.getState().draft?.isNew === false;

/** Why another tool can't start, as that would throw away what was chosen. */
export const whyNotBesideMirror = () => (isMirroring() ? "Finish the mirror first." : undefined);

/** The plane or face that a click would mirror across. */
export const useAimedPlane = create<{ aimed?: Taken }>(() => ({}));
