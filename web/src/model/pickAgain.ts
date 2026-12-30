import { isDeleting, whyNotBesideDeleting } from "@/deleting/state";
import { whyNotBesideCombine } from "@/combining/state";
import { create } from "zustand";

import { isBlending, whyNotBesideBlend } from "@/blend/state";
import { isLofting, whyNotBesideLoft } from "@/loft/state";
import { isArraying, whyNotBesideArray } from "@/array/state";
import { isMirroring, whyNotBesideMirror } from "@/mirror/state";
import { isShelling, whyNotBesideShell } from "@/shell/state";
import { isThreading, whyNotBesideThread } from "@/thread/state";
import { isExtruding, whyNotBesideExtrude } from "@/extrude/state";
import { isDrilling, whyNotBesideHole } from "@/hole/state";
import { isQuick, whyNotBesideQuick } from "@/quick/state";
import { whyNotBesideJoint } from "@/joint/state";
import type { Thing } from "@/server/messages";
import { useServer } from "@/server/store";
import { isPlacing, usePlane, whyNotBesidePlacing } from "@/plane/state";
import { whyNotBesideSection } from "@/section/state";
import { stopPicking } from "@/sketch/mode";
import { isSketching, useSketch } from "@/sketch/state";
import { currentDocument, putOn, useFile } from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";

import { fits } from "./fits";
import { shownParts } from "./open";
import { hover, isOnlyCounted, isSame, type Picked, select } from "./selection";

/*
 * Picking another face for a sketch whose own is lost. The engine says what there is to pick from.
 * Those are the faces at that step, and later steps may have changed what the view shows since.
 */

interface PickAgain {
  /** The field that needs another name, as the problem says it. Empty when nothing is being picked. */
  where: string;
  chosen: Thing | null;
}

const start: PickAgain = { where: "", chosen: null };
export const usePickAgain = create<PickAgain>(() => start);
const { getState: get, setState: set } = usePickAgain;

export const isPickingAgain = () => get().where !== "";

const NONE: Thing[] = [];
const choicesAt = (where: string) =>
  useServer.getState().solids?.problems.find((problem) => problem.where === where)?.choices ?? NONE;

/** The choices for what is being picked now. */
export const useChoices = () => {
  const { where } = usePickAgain();
  return useServer(
    ({ solids }) => solids?.problems.find((problem) => problem.where === where)?.choices ?? NONE,
  );
};

/** The sketch in `documents/hinge/steps/peg-outline/on`. */
export function sketchAt(where: string) {
  const [, , , id] = where.split("/");
  const step = currentDocument()?.steps.find((each) => each.id === id);
  return step?.kind === "sketch" ? step : undefined;
}

export function startPickAgain(where: string) {
  if (useSketch.getState().open) {
    say("Finish the sketch first.");
    return;
  }
  if (isPlacing()) {
    say(whyNotBesidePlacing() ?? "");
    return;
  }
  if (isExtruding()) {
    say(whyNotBesideExtrude() ?? "");
    return;
  }
  if (isBlending()) {
    say(whyNotBesideBlend() ?? "");
    return;
  }
  if (isLofting()) {
    say(whyNotBesideLoft() ?? "");
    return;
  }
  if (isShelling()) {
    say(whyNotBesideShell() ?? "");
    return;
  }
  if (isThreading()) {
    say(whyNotBesideThread() ?? "");
    return;
  }
  if (isArraying()) {
    say(whyNotBesideArray() ?? "");
    return;
  }
  if (isMirroring()) {
    say(whyNotBesideMirror() ?? "");
    return;
  }
  if (whyNotBesideCombine()) {
    say(whyNotBesideCombine() ?? "");
    return;
  }
  if (isDrilling()) {
    say(whyNotBesideHole() ?? "");
    return;
  }
  if (isQuick()) {
    say(whyNotBesideQuick() ?? "");
    return;
  }
  if (whyNotBesideJoint()) {
    say(whyNotBesideJoint() ?? "");
    return;
  }
  if (isDeleting()) {
    say(whyNotBesideDeleting() ?? "");
    return;
  }
  const besideSection = whyNotBesideSection();
  if (besideSection) {
    say(besideSection);
    return;
  }
  if (hasDraft()) {
    say("Finish the new variable first.");
    return;
  }
  useWindow.setState({ draft: undefined });
  stopPicking();
  select(null);
  set({ where, chosen: null });
}

/** The faces in the view that a choice is now. None if later steps took it away. */
const shownFaces = ({ part, name }: Thing): Picked[] =>
  shownParts()
    .filter(({ solid }) => solid.id === part)
    .flatMap(({ solid }) => solid.faces.filter((face) => fits(name, face, solid.faces)))
    .map((face) => ({ kind: "face", part, name: face.name }));

/** Lights up a choice in the view while the mouse is over it in the list. */
export const hoverChoice = (choice: Thing | null) =>
  hover((choice && shownFaces(choice)[0]) ?? null);

export function choose(choice: Thing) {
  set({ chosen: choice });
  select(null);
  for (const face of shownFaces(choice)) select(face, true);
}

/** Takes the face that was clicked in the view, if that can only be one of the choices. */
export function chooseShown(thing: Picked | null) {
  if (!thing) return;
  const [choice, ...others] = choicesAt(get().where).filter((each) =>
    shownFaces(each).some((face) => isSame(face, thing)),
  );
  if (choice && !others.length) choose(choice);
  else if (isOnlyCounted(thing.name))
    say("Nothing tells this face apart from another one. Pick one from the list.");
  else say("A sketch can't go on that face at this step. Pick one from the list.");
}

export const cancelPickAgain = () => {
  if (!isPickingAgain()) return;
  set(start);
  hover(null);
};

export const whyNotPickAgain = ({ chosen }: PickAgain) => (chosen ? undefined : "Pick a face.");

export function finishPickAgain() {
  const { where, chosen } = get();
  const sketch = sketchAt(where);
  if (!chosen || !sketch) {
    say("Pick a face.");
    return;
  }
  cancelPickAgain();
  putOn(sketch.id, chosen.name);
}

/** Esc keeps what was picked, like in every other tool. */
export function escapePickAgain() {
  say("");
  if (get().chosen) finishPickAgain();
  else cancelPickAgain();
}

/** After a rebuild there may be other choices, or nothing to pick any more. */
useServer.subscribe((now, before) => {
  if (!isPickingAgain()) return;
  if (now.name !== before.name && now.file !== before.file) {
    cancelPickAgain();
    return;
  }
  if (now.solids === before.solids) return;
  const { where, chosen } = get();
  const choices = choicesAt(where);
  if (!choices.length) cancelPickAgain();
  else if (chosen && !choices.some((each) => isSame(each, chosen))) set({ chosen: null });
});
useFile.subscribe((now, before) => {
  if (now.currentId !== before.currentId) cancelPickAgain();
});
/** One tool at a time. */
useWindow.subscribe(({ draft }) => {
  if (draft) cancelPickAgain();
});
useSketch.subscribe(() => {
  if (isSketching()) cancelPickAgain();
});
usePlane.subscribe(() => {
  if (isPlacing()) cancelPickAgain();
});
