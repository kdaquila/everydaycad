import { makeLook } from "@/model/stepLook";
import type { Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { startOn } from "@/sketch/mode";
import type { Start } from "@/sketch/state";
import { currentDocument, openFile } from "@/state/file";

import { fileWith } from "./choices";
import { type Draft, type Sizes, useHole } from "./state";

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

export const { useLook, problemNow, problemAt, keepUp } = makeLook<keyof Sizes>({
  want() {
    const { draft } = useHole.getState();
    const [file, document] = [openFile(), currentDocument()];
    if (!draft || !file || !document || document.id !== draft.documentId) return undefined;
    return fileWith(draft, file, document);
  },
  inSketch: (at) => (at.startsWith("dimensions/") ? "diameter" : undefined),
  inStep: (at) => FIELDS.find(([pattern]) => pattern.test(at))?.[1],
});

/** The solids to pick spots on. */
export function savedSolids(): Solid[] {
  const ids = new Set(currentDocument()?.parts.map(({ id }) => id));
  return useServer.getState().solids?.parts.filter(({ id }) => ids.has(id)) ?? [];
}

/** Where the spots of a face are in the view, unless the face is gone. */
export function placeOn({ on, part }: Pick<Draft, "on" | "part">): Start | undefined {
  if (!on || !part) return undefined;
  const start = startOn({ kind: "face", part, name: on }, savedSolids());
  return typeof start === "string" ? undefined : start;
}

useHole.subscribe((now, was) => {
  if (now.draft !== was.draft) keepUp();
});
