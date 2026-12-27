import type { LeanPlace, Position, Size } from "@/format";
import { hover, select, useSelection } from "@/model/selection";
import { useServer } from "@/server/store";
import type { Plane } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { toSize, valueProblem } from "@/state/edits";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";

import { baseOf, frameOf, isAfter, PICK_BASE, sidesOf } from "./bases";
import { leaning, leanProblem } from "./lean";
import { type Base, type Draft, isPlacing, type Typed, usePlane } from "./state";

/* Making a plane that leans, and changing one. Nothing is in the file until OK. */

const { getState: get, setState: set } = usePlane;
const EMPTY: Typed = { towardX: "0", towardY: "0", x: "0", y: "0" };

export function whyNotPlane() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (isPlacing()) return "Finish the plane first.";
  if (hasDraft()) return "Finish the new variable first.";
  return useSketch.getState().open ? "Finish the sketch first." : undefined;
}

/** Starts a new plane, measured from what is selected if that can be. */
export function startPlane() {
  const { selected } = useSelection.getState();
  const [only] = selected;
  const base = selected.length === 1 && only ? baseOf(only) : undefined;
  begin({ ...EMPTY, base: typeof base === "object" ? base : undefined });
}

/** The lines of a sketch that is selected stay in the view, to pick from. */
function begin(draft: Draft) {
  const [only] = useSelection.getState().selected;
  const isSketch = Boolean(only && files.sketchIn(files.currentDocument(), only.name));
  if (only?.kind !== "step" || !isSketch) select(null);
  hover(null);
  useWindow.setState({ draft: undefined });
  // Only one thing at a time can be picked for.
  useSketch.setState({ isPicking: false, aimed: undefined });
  set({ draft, aimed: undefined });
}

export const whyNotEditPlane = (id: string | undefined) =>
  whyNotPlane() ??
  (files.planeIn(files.currentDocument(), id) ? undefined : "Select a plane in the list first.");

/** Opens a plane. `isLost` says that what it was measured from has to be picked again. */
export function editPlane(id: string | undefined, isLost = false) {
  const problem = whyNotEditPlane(id);
  const step = files.planeIn(files.currentDocument(), id);
  if (problem || !step) {
    say(problem ?? "");
    return;
  }
  const { on, face, at = [0, 0], toward_x: towardX = 0, toward_y: towardY = 0 } = step.place;
  const base: Base = { on, face, part: step.part };
  begin({
    id: step.id,
    base: isLost ? undefined : { ...base, faces: sidesOf(base) },
    towardX: String(towardX),
    towardY: String(towardY),
    x: String(at[0]),
    y: String(at[1]),
  });
}

export const type = (typed: Partial<Draft>) => {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, ...typed } });
};

/** Measures from something that was picked, or says why that can't be. */
export function chooseBase(base: Base | string) {
  const { draft } = get();
  if (!draft) return;
  if (typeof base === "string") say(base);
  else if (isAfter(base, draft.id))
    say("That was made after this plane. Pick something from before.");
  else type({ base });
}

// What was typed

const isNumber = (size: Size): size is number => typeof size === "number";

/** What is wrong with each field, or nothing. Formulas are for the engine to check. */
export function problemsIn(draft: Draft): Partial<Record<keyof Typed, string>> {
  const { towardX, towardY, x, y } = draft;
  const [a, b] = [toSize(towardX), toSize(towardY)];
  // A formula could be anything, so only a limit that holds by itself counts beside it.
  const [byX, byY] = [isNumber(a) ? a : 0, isNumber(b) ? b : 0];
  const problem = leanProblem(byX, byY);
  const isX = Math.abs(byX) >= Math.abs(byY);
  return {
    towardX: valueProblem(towardX) ?? (isX ? problem : undefined),
    towardY: valueProblem(towardY) ?? (isX ? undefined : problem),
    x: valueProblem(x),
    y: valueProblem(y),
  };
}

export const whyNotPlaced = (draft: Draft) =>
  draft.base ? Object.values(problemsIn(draft)).find(Boolean) : PICK_BASE;

/** Whether all of it is plain numbers, so that it can be drawn before the engine has seen it. */
export const isPlain = ({ towardX, towardY, x, y }: Draft) =>
  [towardX, towardY, x, y].every((typed) => isNumber(toSize(typed)));

/** Where the plane would lie, and what it is measured from. */
export function previewOf(draft: Draft): { base: Plane; plane?: Plane } | undefined {
  const base = draft.base && frameOf(draft.base);
  if (!base) return undefined;
  if (!isPlain(draft) || whyNotPlaced(draft)) return { base };
  const at: Position = [Number(draft.x), Number(draft.y)];
  return { base, plane: leaning(base, at, Number(draft.towardX), Number(draft.towardY)) };
}

// Leaving

export function cancelPlane() {
  if (!isPlacing()) return;
  set({ draft: undefined, aimed: undefined });
  hover(null);
  useWindow.setState({ hovered: "" });
}

export function finishPlane() {
  const { draft } = get();
  if (!draft) return;
  const problem = whyNotPlaced(draft);
  if (problem || !draft.base) {
    say(problem ?? PICK_BASE);
    return;
  }
  const { on, face, part } = draft.base;
  const place: LeanPlace = {
    kind: "lean",
    on,
    face,
    at: [toSize(draft.x), toSize(draft.y)],
    toward_x: toSize(draft.towardX),
    toward_y: toSize(draft.towardY),
  };
  cancelPlane();
  if (draft.id) files.changePlane(draft.id, place);
  const id = draft.id ?? files.addPlane(place, part);
  const step = files.planeIn(files.currentDocument(), id);
  if (step) select({ kind: "step", part: step.part ?? "", name: step.id });
}

/** Whether there is nothing in it yet that would be lost. */
const isUntouched = ({ base, towardX, towardY, x, y }: Draft) =>
  !base && [towardX, towardY, x, y].every((typed) => !typed.trim() || toSize(typed) === 0);

/** Esc keeps what was done, like in every other tool. Gives back whether it was for this. */
export function escapePlane() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (isUntouched(draft)) cancelPlane();
  else finishPlane();
  return true;
}

// Keeping up with the file

/** Undo, another program or another document can take the plane away. */
function follow() {
  const { draft } = get();
  if (!draft) return;
  const document = files.currentDocument();
  if (!document || (draft.id && !files.planeIn(document, draft.id))) cancelPlane();
}
useServer.subscribe((now, before) => {
  // Another file can have a step with the same id.
  if (now.name !== before.name && now.file !== before.file) cancelPlane();
  else follow();
});
files.useFile.subscribe((now, before) => {
  if (now.currentId !== before.currentId) cancelPlane();
  else follow();
});
