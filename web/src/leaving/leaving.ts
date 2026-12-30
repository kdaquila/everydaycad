import { create } from "zustand";

import { useAreas } from "@/area/state";
import { cancelCombine, finishCombine, whyNotReady as whyNotCombined } from "@/combining/mode";
import { useCombine } from "@/combining/state";
import { cancelBlend, finishBlend, whyNotDone as whyNotBlended } from "@/blend/mode";
import { useBlend } from "@/blend/state";
import { cancelLoft, finishLoft, whyNotDone as whyNotLofted } from "@/loft/mode";
import { useLoft } from "@/loft/state";
import { cancelArray, finishArray, whyNotDone as whyNotRepeated } from "@/array/mode";
import { cancelShell, finishShell, whyNotDone as whyNotHollowed } from "@/shell/mode";
import { useArray } from "@/array/state";
import { cancelMirror, finishMirror, whyNotDone as whyNotMirrored } from "@/mirror/mode";
import { useMirroring } from "@/mirror/state";
import { useShell } from "@/shell/state";
import { cancelThread, finishThread, whyNotDone as whyNotThreaded } from "@/thread/mode";
import { useThread } from "@/thread/state";
import { cancelExtrude, finishExtrude, whyNotDone } from "@/extrude/mode";
import { useExtrude } from "@/extrude/state";
import { cancelHole, finishHole, whyNotDone as whyNotDrilled } from "@/hole/mode";
import { useHole } from "@/hole/state";
import { cancelQuick, finishQuick, whyNotDone as whyNotMade } from "@/quick/mode";
import { useQuick } from "@/quick/state";
import { isChanged as isJointChanged } from "@/joint/choice";
import { cancelJoint, finishJoint, whyNotYet } from "@/joint/mode";
import { useJoint } from "@/joint/state";
import { cancelRigidGroup, finishRigidGroup, whyNotDone as whyNotGrouped } from "@/grouping/mode";
import { isGroupChanged, useGrouping } from "@/grouping/state";
import { cancelImport, finishImport, isTouched, whyNotReady } from "@/importing/mode";
import { useImport } from "@/importing/state";
import { cancelDuplicate, finishDuplicate, whyNotReady as whyNotCopied } from "@/duplicating/mode";
import { useDuplicate } from "@/duplicating/state";
import { cancelInsert, finishInsert, whyNotReady as whyNotInserted } from "@/inserting/mode";
import { useInsert } from "@/inserting/state";
import { cancelBringing, finishBringing, whyNotBring } from "@/sketch/bringing/bringing";
import { isBringing, useBringing } from "@/sketch/bringing/state";
import { cancelPickAgain, finishPickAgain, usePickAgain, whyNotPickAgain } from "@/model/pickAgain";
import { cancelPlacing, finishPlacing, isChanged, whyNotPlaced } from "@/plane/mode";
import { CALLED, usePlane } from "@/plane/state";
import { afterAdding } from "@/sketch/adding";
import { finishSketch } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { useServer } from "@/server/store";
import { askToSave } from "@/state/askToSave";
import { emptyDraft, hasUnsavedDraft, openFile, shortName, undo } from "@/state/file";
import { cancelTool, finishTool, hasDraft, say, useWindow, whyNotFinish } from "@/state/window";

/*
 * Going to another document or file closes the panel of the current tool. If something was chosen or
 * typed in it, this asks first what to do with that. A panel as it started just closes.
 */

/** Something in a panel that isn't in the file yet. */
export interface Unfinished {
  /** What to call it, such as "extrude". */
  what: string;
  /** Why it can't be finished as it is. */
  whyNot?: string;
  finish: () => void;
  drop: () => void;
}

/** What would be lost by going to another document. */
export function unfinished(): Unfinished | undefined {
  const { draft: extrude } = useExtrude.getState();
  if (extrude && (extrude.isTouched || useAreas.getState().picking?.isChanged))
    return {
      what: extrude.kind,
      whyNot: whyNotDone(extrude),
      finish: finishExtrude,
      drop: cancelExtrude,
    };
  const { draft: blend } = useBlend.getState();
  if (blend?.isTouched)
    return {
      what: blend.kind,
      whyNot: whyNotBlended(blend),
      finish: finishBlend,
      drop: cancelBlend,
    };
  const { draft: loft } = useLoft.getState();
  if (loft?.isTouched)
    return {
      what: "loft",
      whyNot: whyNotLofted(loft),
      finish: finishLoft,
      drop: cancelLoft,
    };
  const { draft: shell } = useShell.getState();
  if (shell?.isTouched)
    return {
      what: "shell",
      whyNot: whyNotHollowed(shell),
      finish: finishShell,
      drop: cancelShell,
    };
  const { draft: thread } = useThread.getState();
  if (thread?.isTouched)
    return {
      what: "thread",
      whyNot: whyNotThreaded(thread),
      finish: finishThread,
      drop: cancelThread,
    };
  const { draft: array } = useArray.getState();
  if (array?.isTouched)
    return {
      what: "array",
      whyNot: whyNotRepeated(array),
      finish: finishArray,
      drop: cancelArray,
    };
  const { draft: mirror } = useMirroring.getState();
  if (mirror?.isTouched)
    return {
      what: "mirror",
      whyNot: whyNotMirrored(mirror),
      finish: finishMirror,
      drop: cancelMirror,
    };
  const { draft: combine } = useCombine.getState();
  if (combine?.isTouched)
    return {
      what: "combine",
      whyNot: whyNotCombined(combine),
      finish: finishCombine,
      drop: cancelCombine,
    };
  const { draft: hole } = useHole.getState();
  if (hole?.isTouched)
    return {
      what: "hole",
      whyNot: whyNotDrilled(hole),
      finish: finishHole,
      drop: cancelHole,
    };
  const { draft: quick } = useQuick.getState();
  if (quick?.isTouched)
    return {
      what: quick.kind,
      whyNot: whyNotMade(quick),
      finish: finishQuick,
      drop: cancelQuick,
    };
  const { draft: joint } = useJoint.getState();
  if (joint && isJointChanged(joint))
    return {
      what: "joint",
      whyNot: whyNotYet(joint),
      finish: finishJoint,
      drop: cancelJoint,
    };
  const { draft: group } = useGrouping.getState();
  if (group && isGroupChanged(group))
    return {
      what: "rigid group",
      whyNot: whyNotGrouped(group),
      finish: finishRigidGroup,
      drop: cancelRigidGroup,
    };
  const { draft: placed } = usePlane.getState();
  if (placed && isChanged(placed))
    return {
      what: CALLED[placed.kind].word,
      whyNot: whyNotPlaced(placed),
      finish: finishPlacing,
      drop: cancelPlacing,
    };
  const { draft: imported } = useImport.getState();
  if (imported && isTouched(imported))
    return {
      what: "import",
      whyNot: whyNotReady(imported),
      finish: finishImport,
      drop: cancelImport,
    };
  const { draft: inserted } = useInsert.getState();
  if (inserted?.isTouched)
    return {
      what: "new copy",
      whyNot: whyNotInserted(inserted),
      finish: finishInsert,
      drop: cancelInsert,
    };
  const { draft: copied } = useDuplicate.getState();
  if (copied?.isTouched)
    return {
      what: "set of copies",
      whyNot: whyNotCopied(copied),
      finish: finishDuplicate,
      drop: cancelDuplicate,
    };
  const { draft: drawing } = useBringing.getState();
  if (drawing && isBringing())
    return {
      what: "import",
      whyNot: whyNotBring(drawing),
      finish: finishBringing,
      drop: cancelBringing,
    };
  const picking = usePickAgain.getState();
  if (picking.chosen)
    return {
      what: "new face",
      whyNot: whyNotPickAgain(picking),
      finish: finishPickAgain,
      drop: cancelPickAgain,
    };
  return undefined;
}

/** What would be lost by going to another file. A new variable is for every document of the file. */
export function unfinishedInFile(): Unfinished | undefined {
  const { draft } = useWindow.getState();
  const variable = draft &&
    hasDraft() && {
      what: "new variable",
      whyNot: whyNotFinish(draft),
      finish: finishTool,
      drop: cancelTool,
    };
  return unfinished() ?? (variable || undefined);
}

export interface Move {
  /** What someone is about to do, such as "Opening Lid". */
  doing: string;
  go: () => void;
  /** Puts back what already looks as if they went there. */
  stay?: () => void;
  /** Whether it goes to another file. */
  isOtherFile?: boolean;
}

/** The move that waits for an answer, and what it would lose. */
export const useLeaving = create<{
  asking?: Move & { what: string };
  /** The one that waits because it would lose the open draft. */
  losing?: Move;
}>(() => ({}));
const { getState: get, setState: set } = useLeaving;

export const lostBy = ({ isOtherFile }: Move) => (isOtherFile ? unfinishedInFile() : unfinished());

/** Goes there once nothing is lost by it. */
export function whenFinished(move: Move) {
  const lost = lostBy(move);
  if (lost) set({ asking: { ...move, what: lost.what } });
  else if (move.isOtherFile && hasUnsavedDraft()) set({ losing: move });
  else move.go();
}

/** The same, for when the open sketch closes too. All of that is saved already, so it is like ✓. */
export function leaveFor(move: Move) {
  if (!useSketch.getState().open) {
    whenFinished(move);
    return;
  }
  finishSketch();
  afterAdding(() => {
    if (useSketch.getState().open) {
      say("The size you typed can't be used yet. Change it, or press Esc.");
      move.stay?.();
    } else whenFinished(move);
  });
}

/** Stays where it is, with everything as it was. */
export function stay() {
  const { asking, losing } = get();
  set({ asking: undefined, losing: undefined });
  asking?.stay?.();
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

/** Throws it away, or finishes it first, and goes on. */
export function goOn(isKept: boolean) {
  const { asking } = get();
  const lost = asking && lostBy(asking);
  if (!asking) return;
  if (isKept && lost?.whyNot) {
    say(lost.whyNot);
    return;
  }
  set({ asking: undefined });
  if (isKept) lost?.finish();
  else lost?.drop();
  const left = lostBy(asking);
  if (left && left.what === lost?.what) asking.stay?.(); // It couldn't be finished, and said why.
  else whenFinished(asking); // There can be a new variable as well.
}
