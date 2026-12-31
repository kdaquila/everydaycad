import { create } from "zustand";

import type { Thing } from "@/server/messages";
import { useServer } from "@/server/store";
import { stopPicking } from "@/sketch/mode";
import { addPanel, mustWait } from "@/saving/panels";
import { currentDocument, putOn, useFile } from "@/state/file";
import { say } from "@/state/window";

import { fits } from "./fits";
import { shownParts } from "./open";
import { hover, isOnlyCounted, isSame, type Picked, select } from "./selection";

/*
 * Picking another face for a sketch whose own is lost. The engine says what there is to pick from.
 * Those are the faces at that step, and later steps may have changed what the view shows since.
 */

/** The field that needs another name, as the problem says it. Empty when nothing is being picked. */
export const usePickAgain = create<{ where: string }>(() => ({ where: "" }));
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
  if (mustWait(() => startPickAgain(where))) return;
  stopPicking();
  select(null);
  set({ where });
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

/** Puts the sketch on it. There is nothing left to pick then, so the panel closes. */
export function choose(choice: Thing) {
  const sketch = sketchAt(get().where);
  cancelPickAgain();
  if (sketch) putOn(sketch.id, choice.name);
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
  set({ where: "" });
  hover(null);
};

addPanel({
  isOpen: isPickingAgain,
  close: cancelPickAgain,
  enter: () => say("Pick a face."),
});

/** After a rebuild there may be other choices, or nothing to pick any more. */
useServer.subscribe((now, before) => {
  if (!isPickingAgain()) return;
  if (now.name !== before.name && now.file !== before.file) {
    cancelPickAgain();
    return;
  }
  if (now.solids === before.solids) return;
  if (!choicesAt(get().where).length) cancelPickAgain();
});
useFile.subscribe((now, before) => {
  if (now.currentId !== before.currentId) cancelPickAgain();
});
