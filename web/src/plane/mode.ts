import { isExtruding, whyNotBesideExtrude } from "@/extrude/state";
import { isSame } from "@/isSame";
import type { EcadFile, LeanPlace, PlaneStep, Position, Size } from "@/format";
import { hover, select, useSelection } from "@/model/selection";
import { isNoting } from "@/notes/state";
import { useServer } from "@/server/store";
import type { Plane } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import {
  type NewId,
  newIdOf,
  renamedVariables,
  renameInFormulas,
  toSize,
  valueProblem,
  withNewIds,
} from "@/state/edits";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";

import { baseOf, frameOf, isAfter, isInFile, PICK_BASE, sidesOf } from "./bases";
import { leaning, leanProblem } from "./lean";
import { type Base, type Draft, isPlacing, type Typed, usePlane } from "./state";

/* Making a plane that leans, and changing one. Nothing is in the file until OK. */

const { getState: get, setState: set } = usePlane;
const EMPTY: Typed = { towardX: "0", towardY: "0", x: "0", y: "0" };

const FIELDS = ["towardX", "towardY", "x", "y"] as const;

export function whyNotPlane() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (isPlacing()) return "Finish the plane first.";
  if (isNoting()) return "Finish the note first.";
  if (hasDraft()) return "Finish the new variable first.";
  if (isExtruding()) return whyNotBesideExtrude();
  return useSketch.getState().open ? "Finish the sketch first." : undefined;
}

/** Starts a new plane, measured from what is selected if that can be. */
export function startPlane() {
  const { selected } = useSelection.getState();
  const [only] = selected;
  const base = selected.length === 1 && only ? baseOf(only) : undefined;
  begin({
    ...EMPTY,
    documentId: files.currentDocument()?.id ?? "",
    base: typeof base === "object" ? base : undefined,
  });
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
  begin({
    id: step.id,
    before: step.place,
    documentId: files.currentDocument()?.id ?? "",
    base: isLost ? undefined : baseIn(step),
    ...typedIn(step.place),
  });
}

function baseIn({ part, place: { on, face } }: PlaneStep): Base {
  const base = { on, face, part };
  return { ...base, faces: sidesOf(base) };
}

/** What the fields show for a plane that is in the file. */
const typedIn = ({ at = [0, 0], toward_x: x = 0, toward_y: y = 0 }: LeanPlace): Typed => ({
  towardX: String(x),
  towardY: String(y),
  x: String(at[0]),
  y: String(at[1]),
});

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
  else type({ base, lost: undefined });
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

/** Whether anything in the panel is different from the file, or was filled in for a new plane. */
export function isChanged(draft: Draft) {
  const { base, lost, before } = draft;
  const from = base ?? lost;
  const typed = before ? typedIn(before) : EMPTY;
  const isOther = before ? from && (from.on !== before.on || from.face !== before.face) : base;
  return Boolean(isOther) || FIELDS.some((name) => draft[name].trim() !== typed[name].trim());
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
  if (draft.id && !isChanged(draft)) {
    leaveOn(draft.id);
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
  cancelPlane(); // First, or it would follow its own change.
  if (draft.id) files.changePlane(draft.id, place);
  leaveOn(draft.id ?? files.addPlane(place, part));
}

/** Leaves the panel, with the plane selected. */
function leaveOn(id: string | undefined) {
  cancelPlane();
  const step = files.planeIn(files.currentDocument(), id);
  if (step) select({ kind: "step", part: step.part ?? "", name: step.id });
}

/**
 * Esc keeps what was done, like in every other tool. While there is nothing to measure from, it only
 * closes what has nothing typed in it. Gives back whether it was for this.
 */
export function escapePlane() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (!draft.base && !isChanged(draft)) cancelPlane();
  else finishPlane();
  return true;
}

// Keeping up with the file

let followed = useServer.getState().newIds;

/** Undo, another program or another document can take the plane away. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  const step = files.planeIn(document, draft.id);
  if (document?.id !== draft.documentId || (draft.id && !step)) {
    cancelPlane();
    return;
  }
  let next = step && !isSame(step.place, draft.before) ? takeOver(draft, step) : draft;
  if (next.base && !isInFile(next.base)) next = { ...next, base: undefined, lost: next.base };
  else if (next.lost && isInFile(next.lost)) next = { ...next, base: next.lost, lost: undefined };
  if (next !== draft) set({ draft: next });
}

/** Takes over what something else changed, except for what was changed here as well. */
function takeOver(draft: Draft, step: PlaneStep): Draft {
  const { before = step.place, base, lost } = draft;
  const [was, now] = [typedIn(before), typedIn(step.place)];
  const pick = (name: keyof Typed) => (draft[name] === was[name] ? now[name] : draft[name]);
  const isAsBefore = (from: { on: string; face?: string }) =>
    from.on === before.on && from.face === before.face;
  // Without any, it was to be picked again. Something else may have done that.
  const mine = base ?? lost;
  const isTaken = mine ? isAsBefore(mine) : !isAsBefore(step.place);
  return {
    ...draft,
    before: step.place,
    ...(isTaken && { base: baseIn(step), lost: undefined }),
    towardX: pick("towardX"),
    towardY: pick("towardY"),
    x: pick("x"),
    y: pick("y"),
  };
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(was: EcadFile | null, ids: NewId[]) {
  const { draft } = get();
  const home = was?.documents.find(({ id }) => id === draft?.documentId);
  if (!draft || !home) return;
  const change = <Data>(data: Data) => withNewIds(data, home, ids);
  // Each of its sides is the name of a face, like `face`.
  const changeBase = (base: Base | undefined) =>
    base && { ...change(base), faces: base.faces?.map((face) => change({ face }).face) };
  const { id, before, base, lost } = draft;
  set({
    draft: {
      ...draft,
      id: id && newIdOf(ids, "documents", home.id, "steps", id),
      before: change(before),
      documentId: newIdOf(ids, "documents", home.id),
      base: changeBase(base),
      lost: changeBase(lost),
    },
  });
}

/** What was typed has to use the name that a variable has by now. */
function followNames(was: EcadFile | null, now: EcadFile | null) {
  if (!was || !now || !isPlacing()) return;
  for (const names of renamedVariables(was, now, files.isMadeHere())) followName(...names);
}

function followName(old: string, name: string) {
  const { draft } = get();
  if (!draft) return;
  // As they are called in the file, as those are the fields that can hold a formula.
  const { towardX, towardY, x, y } = draft;
  const sizes = { toward_x: towardX, toward_y: towardY, at: [x, y] as const };
  const next = renameInFormulas(sizes, old, name);
  set({
    draft: {
      ...draft,
      before: draft.before && renameInFormulas(draft.before, old, name),
      towardX: next.toward_x,
      towardY: next.toward_y,
      x: next.at[0],
      y: next.at[1],
    },
  });
}

useServer.subscribe((now, before) => {
  // Another file can have a step with the same id.
  if (now.name !== before.name && now.file !== before.file) cancelPlane();
  else {
    if (now.newIds && now.newIds !== before.newIds) followIds(before.file, now.newIds);
    followed = now.newIds;
    followNames(before.file, now.file);
    follow();
  }
});
files.useFile.subscribe((now, before) => {
  // A document that only gets another id is still the same one.
  if (now.currentId !== before.currentId && useServer.getState().newIds === followed) cancelPlane();
  else follow();
});
