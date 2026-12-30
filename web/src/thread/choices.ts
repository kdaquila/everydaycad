import type { EcadDocument, EcadFile, Thread } from "@/format";
import { sizeProblem } from "@/shell/choices";
import { addThread, changeThread, type Threading, toSize } from "@/state/edits";
import { nextName } from "@/state/file";

import type { Draft } from "./state";

/* What the choices in the panel come to, and what the file would be with them. */

export const PICK_ROUND = "Click a round face, such as the side of a rod or a hole.";

/** What a click in the view is for. */
export function askForRound({ face, isReplacing, isWhole }: Draft) {
  if (!face) return PICK_ROUND;
  if (isReplacing) return "Click the round face to take instead.";
  return isWhole
    ? "Click another round face to put the thread there instead. Enter keeps it."
    : "Click the face at an end to start the thread there. Enter keeps it.";
}

/** What still has to be chosen, or nothing when that is all of it. */
export function whyNotReady({ part, face, size, pitch, isWhole, start, distance }: Draft) {
  if (!part || !face) return PICK_ROUND;
  const problem = size ? undefined : sizeProblem(pitch);
  if (problem || isWhole) return problem;
  return start ? sizeProblem(distance) : "Choose the end where the thread starts.";
}

/** What the panel shows of a step that is in the file. */
export const choicesOf = ({ face, size, pitch, reach, left_handed: isLeft }: Thread) => ({
  face,
  size,
  pitch: pitch === undefined ? "" : String(pitch),
  isWhole: !reach,
  start: reach?.face,
  distance: reach ? String(reach.distance) : "",
  isLeft: isLeft === true,
});

function threadingOf(draft: Draft, face: string): Threading {
  const { size, pitch, isWhole, start, distance, isLeft } = draft;
  return {
    face,
    ...(size ? { size } : { pitch: toSize(pitch) }),
    ...(!isWhole && start && { reach: { face: start, distance: toSize(distance) } }),
    ...(isLeft && { left_handed: true }),
  };
}

/** What the file would be with this, and which step it is there. Nothing while it isn't ready. */
export function fileWith(draft: Draft, file: EcadFile, document: EcadDocument) {
  if (whyNotReady(draft) || !draft.part || !draft.face) return undefined;
  const threading = threadingOf(draft, draft.face);
  if (draft.id) return { file: changeThread(file, draft.id, threading), step: draft.id };
  const name = nextName(document, "Thread");
  const next = addThread(file, document.id, { ...threading, name, part: draft.part });
  const step = next.documents.find(({ id }) => id === document.id)?.steps.at(-1)?.id ?? "";
  return { file: next, step };
}
