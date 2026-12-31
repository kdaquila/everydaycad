import { makeLook } from "@/model/stepLook";
import { baseDocument, baseFile, withMade } from "@/saving/made";

import { fileWith } from "./choices";
import { isQuick, type Kind, SIZES, type Sizes, useQuick } from "./state";

/* What the engine makes of the solid in the panel. */

/** What the outline of a step is here. Nobody has seen the sketch yet that it is in. */
const OUTLINES: Partial<Record<Kind, string>> = { pipe: "pipe", coil: "wire" };

/** Where the engine says something about each field of the step. */
const FIELDS: [RegExp, keyof Sizes][] = [
  [/^extent/, "height"],
  [/^path\/pitch/, "pitch"],
  [/^path\/turns/, "turns"],
];
const IN_STEP = new Set(FIELDS.map(([, name]) => name));

export const { useLook, problemNow, problemAt, saving, keepUp } = makeLook<keyof Sizes>({
  isOpen: isQuick,
  want() {
    const { draft } = useQuick.getState();
    const [file, document] = [baseFile(), baseDocument()];
    if (!draft || !file || !document || document.id !== draft.documentId) return undefined;
    const made = fileWith(draft, file, document);
    return made && withMade(made);
  },
  // The dimensions of the sizes come first, in the order of the panel. The others are its place.
  inSketch(at, { dimensions }) {
    const { draft } = useQuick.getState();
    const index = dimensions.findIndex(({ id }) => at.startsWith(`dimensions/${id}/`));
    const name = draft && SIZES[draft.kind][index];
    return name && IN_STEP.has(name) ? undefined : name;
  },
  inStep: (at) => FIELDS.find(([pattern]) => pattern.test(at))?.[1],
  reword(message) {
    const { draft } = useQuick.getState();
    return message.replaceAll("outline", (draft && OUTLINES[draft.kind]) ?? "outline");
  },
});

useQuick.subscribe((now, was) => {
  if (now.draft !== was.draft) keepUp();
});
