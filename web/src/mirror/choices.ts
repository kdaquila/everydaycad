import type { EcadDocument, EcadFile, Insert, Mirror } from "@/format";
import {
  addInsert,
  addMirror,
  changeMirror,
  changeMirrorImage,
  type Mirrored,
} from "@/state/edits";
import { nextName } from "@/state/file";
import { closure, isMirror } from "@/state/repeating";

import { placeAcross } from "./across";
import type { Draft } from "./state";

/* What the choices in the panel come to, and what the file would be with them. */

export function draftOf(step: Mirror | Insert, documentId: string): Draft {
  const own = { id: step.id, before: step, documentId, across: step.across, isTouched: false };
  return isMirror(step)
    ? {
        ...own,
        of: step.repeats ? "steps" : "parts",
        part: step.part,
        isNew: false,
        repeats: [...(step.repeats ?? [])],
      }
    : { ...own, of: "parts", part: step.original, isNew: true, repeats: [] };
}

/** Whether nothing is chosen to mirror. */
export const isEmpty = ({ of, part, repeats }: Draft) =>
  of === "steps" ? !repeats.length : part === undefined;

const ASK_WHAT = {
  steps: "Click what to mirror: something that adds to the part, or a cut.",
  parts: "Click the part to mirror.",
};
const ASK_ACROSS = "Click a flat face or a plane to mirror across.";

/** What still has to be chosen, or nothing when that is all of it. */
export function whyNotReady(draft: Draft): string | undefined {
  if (isEmpty(draft)) return ASK_WHAT[draft.of];
  return draft.across === undefined ? ASK_ACROSS : undefined;
}

/** What the next click is for, for the bottom of the window. */
export function askFor(draft: Draft): string {
  const { picking, of } = draft;
  if (picking === "across") return ASK_ACROSS;
  const missing = whyNotReady(draft);
  if (picking === "what" && of === "steps" && !isEmpty(draft))
    return draft.across === undefined
      ? "Click more features, or Across in the panel."
      : "Click more features. Enter keeps this. ✗ cancels.";
  return missing ?? "Enter keeps this. ✗ cancels.";
}

/** Whether something in it turns one way, such as a thread, and so comes out the other way. */
export function hasCoil({ steps }: EcadDocument, { of, part, repeats }: Draft) {
  const inside = of === "steps" ? closure(steps, { repeats }) : undefined;
  return steps.some(
    (step) =>
      step.kind === "sweep" &&
      step.path.kind === "helix" &&
      (inside ? inside.has(step.id) : step.part === part),
  );
}

/** What the file would be with this, and which step it is there. Nothing while it isn't ready. */
export function fileWith(draft: Draft, file: EcadFile, document: EcadDocument) {
  const { id, before, part, across, isNew } = draft;
  if (whyNotReady(draft) || part === undefined || across === undefined) return undefined;
  const last = (next: EcadFile) => ({
    file: next,
    step: next.documents.find((each) => each.id === document.id)?.steps.at(-1)?.id ?? "",
  });
  if (isNew) {
    const own = before?.kind === "insert" ? before : undefined;
    const isSame = own?.original === part && own.across === across;
    // It may have been moved since, and that is only lost if it goes somewhere else.
    const saved = document.parts.find((it) => it.id === own?.part)?.place;
    const place = isSame ? saved : placeAcross(part, across);
    if (id)
      return { file: changeMirrorImage(file, id, { original: part, across, place }), step: id };
    return last(addInsert(file, document.id, { original: part, across, place }));
  }
  const [first, ...others] = draft.repeats;
  const chosen: Mirrored = {
    part,
    across,
    ...(draft.of === "steps" && first !== undefined && { repeats: [first, ...others] }),
  };
  if (id) return { file: changeMirror(file, id, chosen), step: id };
  return last(addMirror(file, document.id, { ...chosen, name: nextName(document, "Mirror") }));
}
