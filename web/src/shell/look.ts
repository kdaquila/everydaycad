import { makePickLook } from "@/model/pickLook";
import type { Thing } from "@/server/messages";

import { fileWith, usedWalls } from "./choices";
import { type List, useShell } from "./state";

/** What is wrong with a thickness, or with the faces of a list. */
export interface Trouble {
  /** Where the panel has it. The usual thickness isn't in a list. */
  list?: List;
  /** The place of the face there, if it is about that. */
  place?: number;
  /** Whether it is about the thickness. */
  isSize: boolean;
  message: string;
  /** What to pick from instead, if the face is lost. */
  choices: Thing[];
}

const placeOf = (item: string | undefined) =>
  item ? Number(item.replace("item ", "")) - 1 : undefined;

export const { useLook, saving, problemNow, solidsBefore, solidOf, faceCalled } = makePickLook({
  useDraft: useShell,
  fileWith,
  troubleOf: ({ at: [field, item, own, face], ...said }, draft): Trouble | undefined => {
    if (field === "thickness") return { ...said, isSize: true };
    if (field === "open") return { ...said, isSize: false, list: "open", place: placeOf(item) };
    if (field !== "walls") return undefined;
    const list = usedWalls(draft)[placeOf(item) ?? 0]?.place;
    if (list === undefined) return undefined;
    return { ...said, isSize: own !== "faces", list, place: placeOf(face) };
  },
});
