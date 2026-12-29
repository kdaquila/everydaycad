import type { Joint, MotionLink } from "@/format";

import { usedUp } from "./combining";
import { currentDocument } from "./file";

/** Why a joint or a motion link can't be changed for now, as a combine used up a part of it. */
export function whyResting(it: Joint | MotionLink) {
  const document = currentDocument();
  if (!document) return undefined;
  const used = usedUp(document);
  const parts =
    "ratio" in it
      ? document.joints.flatMap((joint) => (it.joints.includes(joint.id) ? joint.parts : []))
      : it.parts;
  const by = parts.map((part) => used.get(part)).find(Boolean);
  return (
    by && `${it.name} is off, as ${by.name} used up a part of it. Delete that to have it back.`
  );
}
