import { create } from "zustand";

import { giveWay, mustWait } from "@/saving/panels";
import { useServer } from "@/server/store";
import { askToSave } from "@/state/askToSave";
import { emptyDraft, hasUnsavedDraft, openFile, shortName, undo } from "@/state/file";
import { say } from "@/state/window";

/*
 * Going to another document or file closes the panel of the current tool. What was done in it is saved
 * by then. Only a draft that has no place on the disk yet needs a question.
 */

export interface Move {
  /** What someone is about to do, such as "Opening Lid". */
  doing: string;
  go: () => void;
  /** Puts back what already looks as if they went there. */
  stay?: () => void;
  /** Whether it goes to another file. */
  isOtherFile?: boolean;
}

/** The move that waits for an answer, because it would lose the open draft. */
export const useLeaving = create<{ losing?: Move }>(() => ({}));
const { getState: get, setState: set } = useLeaving;

/** Goes there once nothing is lost by it. */
export function whenFinished(move: Move) {
  giveWay();
  if (move.isOtherFile && hasUnsavedDraft()) set({ losing: move });
  else move.go();
}

/** The same, once what was only just typed is saved too. */
export function leaveFor(move: Move) {
  if (!mustWait(() => leaveFor(move))) whenFinished(move);
}

/** Stays where it is, with everything as it was. */
export function stay() {
  const { losing } = get();
  set({ losing: undefined });
  losing?.stay?.();
}

/** Saves the draft first, or throws it away, and goes on. */
export async function goOnWithoutDraft(isKept: boolean) {
  const { losing } = get();
  if (!losing) return;
  set({ losing: undefined });
  if (isKept) {
    if (await askToSave()) whenFinished(losing);
    else losing.stay?.();
    return;
  }
  emptyDraft();
  whenFinished(losing);
  if (useServer.getState().opening !== null) backIfItFails();
}

/** Brings back the draft that was just thrown away, if what should take its place doesn't open. */
function backIfItFails() {
  const { name } = useServer.getState();
  const empty = openFile();
  const stop = useServer.subscribe((now) => {
    if (now.name !== name || now.file !== empty) stop();
    else if (now.notice?.kind === "failed" && now.notice.doing === "open") {
      stop();
      const why = now.notice.problems.map((it) => it.message).join(" ");
      const what = shortName(now.notice.name);
      // After everyone has heard about it. Saving the draft again takes that message away.
      queueMicrotask(() => {
        undo();
        say(`Couldn't open ${what}, so your draft is back. ${why}`);
      });
    }
  });
}
