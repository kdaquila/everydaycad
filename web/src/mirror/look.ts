import { makePickLook } from "@/model/pickLook";
import { places } from "@/model/open";
import { placedSolid } from "@/move/placedSolid";
import type { Thing } from "@/server/messages";

import { fileWith } from "./choices";
import { useMirroring } from "./state";

export interface Trouble {
  /** Where the panel says it. */
  field: "what" | "across";
  message: string;
  /** What to pick from instead, if something is lost. */
  choices: Thing[];
}

export const { useLook, saving, problemNow, solidsBefore, faceCalled } = makePickLook({
  useDraft: useMirroring,
  fileWith,
  changesOthers: ({ isNew }) => isNew,
  troubleOf: ({ at: [name], message, choices }): Trouble | undefined => {
    if (name === "repeats" || name === "original") return { field: "what", message, choices };
    return name === "across" ? { field: "across", message, choices } : undefined;
  },
});

/** The solids to pick from, without the other side that this makes, where the view has them. */
export const solidsToPick = () => {
  const placeOf = places();
  return solidsBefore().map((solid) => placedSolid(solid, placeOf(solid.id)));
};
