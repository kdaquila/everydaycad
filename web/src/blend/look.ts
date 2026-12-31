import { makePickLook } from "@/model/pickLook";
import type { Thing } from "@/server/messages";

import { fileWith, usedGroups } from "./choices";
import { useBlend } from "./state";

/** What is wrong with one size, or with one of the edges. */
export interface Trouble {
  /** Its place in the panel. */
  group: number;
  /** The place of the edge there, if it is about one. */
  edge?: number;
  /** Whether the size is what to change. */
  isSize: boolean;
  message: string;
  /** What to pick from instead, if the edge is lost. */
  choices: Thing[];
}

export const { useLook, saving, problemNow, solidsBefore, isFailing, solidOf, edgeCalled } =
  makePickLook({
    useDraft: useBlend,
    fileWith,
    // Many edges take longer than usual. One that fails says so early, and is never waited for.
    patience: 1000,
    troubleOf: ({ at, about, message, choices }, draft): Trouble | undefined => {
      const [list, group, field, item] = about ?? at;
      if (list !== "groups") return undefined;
      const place = usedGroups(draft)[Number(group?.replace("item ", "")) - 1]?.place;
      if (place === undefined) return undefined;
      const edge = field === "edges" && item ? Number(item.replace("item ", "")) - 1 : undefined;
      return { group: place, edge, isSize: at[2] !== "edges", message, choices };
    },
  });
