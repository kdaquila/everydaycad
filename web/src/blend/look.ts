import { makePickLook } from "@/model/pickLook";
import type { Thing } from "@/server/messages";

import { fileWith, usedGroups } from "./choices";
import { useBlend } from "./state";

/** What is wrong with one size, or with one of the edges. */
export interface Trouble {
  /** Its place in the panel. */
  group: number;
  /** The place of the edge there, if it is about that and not about the size. */
  edge?: number;
  message: string;
  /** What to pick from instead, if the edge is lost. */
  choices: Thing[];
}

export const { useLook, saving, problemNow, solidsBefore, solidOf, edgeCalled } = makePickLook({
  useDraft: useBlend,
  fileWith,
  // Many edges take longer than usual. One that fails says so early, and is never waited for.
  patience: 1000,
  troubleOf: ({ at: [list, group, field, item], message, choices }, draft): Trouble | undefined => {
    if (list !== "groups") return undefined;
    const place = usedGroups(draft)[Number(group?.replace("item ", "")) - 1]?.place;
    if (place === undefined) return undefined;
    const edge = field === "edges" && item ? Number(item.replace("item ", "")) - 1 : undefined;
    return { group: place, edge, message, choices };
  },
});
