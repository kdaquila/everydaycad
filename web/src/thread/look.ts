import { makePickLook } from "@/model/pickLook";
import type { Thing } from "@/server/messages";

import { fileWith } from "./choices";
import { useThread } from "./state";

/** What is wrong with something in the panel. */
export interface Trouble {
  field: "face" | "size" | "pitch" | "start" | "distance";
  message: string;
  /** What to pick from instead, if a face is lost. */
  choices: Thing[];
}

export const { useLook, saving, problemNow, solidsBefore, solidOf, faceCalled } = makePickLook({
  useDraft: useThread,
  fileWith,
  troubleOf: ({ at: [field, own], ...said }): Trouble | undefined => {
    if (field === "face" || field === "size" || field === "pitch") return { ...said, field };
    if (field !== "reach") return undefined;
    return { ...said, field: own === "face" ? "start" : "distance" };
  },
});
