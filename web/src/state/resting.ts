import type { Joint } from "@/format";

import { usedUp } from "./combining";
import { currentDocument } from "./file";

/** Why a joint can't be changed for now, as a combine used up a part of it. */
export function whyResting(it: Joint) {
  const document = currentDocument();
  if (!document) return undefined;
  const used = usedUp(document);
  const by = it.parts.map((part) => used.get(part)).find(Boolean);
  return (
    by && `${it.name} is off, as ${by.name} used up a part of it. Delete that to have it back.`
  );
}
