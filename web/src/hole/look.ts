import { makeLook } from "@/model/stepLook";
import { solidsBefore } from "@/saving/solidsBefore";
import { startOn } from "@/sketch/mode";
import type { Start } from "@/sketch/state";
import { baseDocument, baseFile, withMade } from "@/saving/made";

import { fileWith } from "./choices";
import { type Draft, isDrilling, type Sizes, useHole } from "./state";

/*
 * What the engine makes of the holes in the panel. Spots are picked on the solids that are saved, as
 * the preview has the holes in it already.
 */

/** Where the engine says something about each field. */
const FIELDS: [RegExp, keyof Sizes][] = [
  [/^widths\/[^/]+\/diameter$/, "headWidth"],
  [/^widths\/[^/]+\/depth$/, "headDepth"],
  [/^widths\/[^/]+\/taper$/, "angle"],
];

export const { useLook, problemNow, problemAt, saving, keepUp } = makeLook<keyof Sizes>({
  isOpen: isDrilling,
  want() {
    const { draft } = useHole.getState();
    const [file, document] = [baseFile(), baseDocument()];
    if (!draft || !file || !document || document.id !== draft.documentId) return undefined;
    const made = fileWith(draft, file, document);
    return made && withMade(made);
  },
  inSketch: (at) => (at.startsWith("dimensions/") ? "diameter" : undefined),
  inStep: (at) => FIELDS.find(([pattern]) => pattern.test(at))?.[1],
});

/** Where the spots of a face are in the view, unless the face is gone. */
export function placeOn({ on, part }: Pick<Draft, "on" | "part">): Start | undefined {
  if (!on || !part) return undefined;
  const start = startOn({ kind: "face", part, name: on }, solidsBefore());
  return typeof start === "string" ? undefined : start;
}

useHole.subscribe((now, was) => {
  if (now.draft !== was.draft) keepUp();
});
