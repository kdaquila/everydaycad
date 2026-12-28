import { makeLook } from "@/model/stepLook";
import { currentDocument, openFile } from "@/state/file";

import { fileWith, SIZES } from "./choices";
import { type Sizes, useQuick } from "./state";

/* What the engine makes of the box or cylinder in the panel. */

export const { useLook, problemNow, problemAt, keepUp } = makeLook<keyof Sizes>({
  want() {
    const { draft } = useQuick.getState();
    const [file, document] = [openFile(), currentDocument()];
    if (!draft || !file || !document || document.id !== draft.documentId) return undefined;
    return fileWith(draft, file, document);
  },
  // The dimensions of the sizes come first, in the order of the panel. The others are its place.
  inSketch(at, { dimensions }) {
    const { draft } = useQuick.getState();
    const index = dimensions.findIndex(({ id }) => at.startsWith(`dimensions/${id}/`));
    const name = draft && SIZES[draft.kind][index];
    return name === "height" ? undefined : name;
  },
  inStep: (at) => (at.startsWith("extent") ? "height" : undefined),
});

useQuick.subscribe((now, was) => {
  if (now.draft !== was.draft) keepUp();
});
