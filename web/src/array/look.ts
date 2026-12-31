import { placedSolid } from "@/move/placedSolid";
import { makePickLook } from "@/model/pickLook";
import { places } from "@/model/open";
import type { Thing } from "@/server/messages";

import { fileWith } from "./choices";
import { useArray } from "./state";

/** Where the panel says what is wrong. */
export type TroubleField =
  | "what"
  | "count"
  | "distance"
  | "angle"
  | "by"
  | "axis"
  | "path"
  | "point";

export interface Trouble {
  field: TroubleField;
  message: string;
  /** What to pick from instead, if something is lost. */
  choices: Thing[];
}

const FIELDS: Record<string, TroubleField> = {
  count: "count",
  distance: "distance",
  angle: "angle",
  by: "by",
  axis: "axis",
  path: "path",
  sketch: "point",
  first: "point",
};

export const { useLook, saving, problemNow, solidsBefore } = makePickLook({
  useDraft: useArray,
  fileWith,
  changesOthers: ({ of }) => of === "parts",
  troubleOf: ({ at: [list, name = ""], message, choices }): Trouble | undefined => {
    if (list === "repeats" || list === "parts") return { field: "what", message, choices };
    const field = list === "shape" ? FIELDS[name] : undefined;
    return field && { field, message, choices };
  },
});

/** The solids to pick from, without the copies that this array makes, where the view has them. */
export const solidsToPick = () => {
  const placeOf = places();
  return solidsBefore().map((solid) => placedSolid(solid, placeOf(solid.id)));
};
