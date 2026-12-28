import { isBlending, useBlend, whyNotBesideBlend } from "@/blend/state";
import { isDeleting, useDeleting, whyNotBesideDeleting } from "@/deleting/state";
import { useExport } from "@/export/state";
import { isImporting, useImport } from "@/importing/state";
import { isExtruding, useExtrude, whyNotBesideExtrude } from "@/extrude/state";
import { isDrilling, useHole, whyNotBesideHole } from "@/hole/state";
import { isSame } from "@/isSame";
import { places, shownParts } from "@/model/open";
import { isPickingAgain, usePickAgain } from "@/model/pickAgain";
import { hover, type Picked, select, useSelection } from "@/model/selection";
import { isNoting, useNotes } from "@/notes/state";
import { isPlacing, usePlane, whyNotBesidePlacing } from "@/plane/state";
import { isSectioning, useSection, whyNotBesideSection } from "@/section/state";
import { useServer } from "@/server/store";
import { isSketching, useSketch } from "@/sketch/state";
import { toSize } from "@/state/edits";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";
import { quantityOf } from "@/state/workOut";

import { isMoved, writtenOf } from "./placing";
import { shifted } from "./shift";
import { type Axis, type Handle, isMoving, type Shift, useMove } from "./state";

/*
 * Moving and turning whole parts. Each drag and each amount that is typed is in the file right away,
 * so there is nothing to lose when another tool starts, and this one just stops then.
 */

const { getState: get, setState: set } = useMove;

/** Why no part can be moved now. */
function whyNotNow() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (useSketch.getState().open) return "Finish the sketch first.";
  if (isNoting()) return "Finish the note first.";
  if (hasDraft()) return "Finish the new variable first.";
  if (usePickAgain.getState().chosen) return "Finish picking the face first.";
  return (
    whyNotBesidePlacing() ??
    whyNotBesideExtrude() ??
    whyNotBesideBlend() ??
    whyNotBesideHole() ??
    whyNotBesideDeleting() ??
    whyNotBesideSection()
  );
}

const partIn = (id: string) => files.currentDocument()?.parts.find((part) => part.id === id);

/** The parts that something is selected on. */
export const partsWith = (selected: Picked[]) => [
  ...new Set(selected.flatMap(({ part }) => (part ? [part] : []))),
];

/** The one part that is selected, or has something selected on it, if the view has it. */
export function partToMove(selected = useSelection.getState().selected, parts = shownParts()) {
  const [id, ...others] = partsWith(selected);
  return others.length ? undefined : parts.find(({ solid }) => solid.id === id);
}

// The tool

export const whyNotMove = () =>
  isMoving()
    ? undefined
    : (whyNotNow() ?? (shownParts().length ? undefined : "There's no part to move yet."));

/** Starts with the part that is selected. Otherwise the next click picks one. */
export function switchMove() {
  if (isMoving()) {
    stopMove();
    return;
  }
  const part = partToMove()?.solid.id;
  useWindow.setState({ draft: undefined });
  useSketch.setState({ isPicking: false, aimed: undefined });
  usePickAgain.setState(usePickAgain.getInitialState(), true);
  hover(null);
  set({ isOn: true });
  select(part === undefined ? null : { kind: "part", part, name: "" });
}

export function stopMove() {
  if (!isMoving()) return;
  hover(null);
  set({ isOn: false, drag: undefined, moving: undefined });
}

/** Esc puts the tool away. Gives back whether it was for this. */
export function escapeMove() {
  if (!isMoving()) return false;
  say("");
  stopMove();
  return true;
}

// Dragging

/** Takes hold of a part. Nothing is in the file until `letGo`. */
export function takeHold(part: string, handle: Handle) {
  const before = partIn(part)?.place;
  const start = places()(part);
  const around = handle.kind === "turn" ? handle.axis : get().around;
  const shift: Shift = { by: [0, 0, 0], angle: 0, around };
  set({ drag: { part, before, start, handle, shift }, moving: { [part]: start }, around });
}

const isNothing = ({ by, angle }: Shift) => !angle && by.every((each) => !each);

/** Moves it along with the mouse, counted from where it was before the drag. */
export function dragTo(change: Partial<Shift>) {
  const { drag } = get();
  const drawn = drag && shownParts().find(({ solid }) => solid.id === drag.part)?.drawn;
  if (!drag || !drawn) return;
  const shift = { ...drag.shift, ...change };
  if (isSame(shift, drag.shift)) return;
  // Back at the start is no change, also if the file has the same place in other numbers.
  const place = isNothing(shift) ? drag.start : writtenOf(shifted(drawn, drag.start, shift));
  set({ drag: { ...drag, shift }, moving: { [drag.part]: place } });
}

export function letGo() {
  const { drag, moving } = get();
  // First, or it would notice its own change. The part stays there until the file has it there.
  set({ drag: undefined });
  if (moving && drag && !isNothing(drag.shift)) files.placeParts(moving);
  set({ moving: undefined });
}

/** Puts it back to where it was before the drag. */
export const dropDrag = () => {
  if (get().drag) set({ drag: undefined, moving: undefined });
};

export const isDragging = () => get().drag !== undefined;

// Typing

/** What has been typed: mm along each axis, and degrees. Each can be a formula, or empty. */
export type Typed = Readonly<Record<Axis | "angle", string>>;

const LENGTH = "That isn't a length.";
const ANGLE = "That isn't an angle.";

/** What a formula comes to now, or why it can't be used. The part keeps only that number. */
async function numberFor(typed: string, isAngle: boolean): Promise<number | string> {
  const text = typed.trim();
  if (!text) return 0;
  const size = toSize(text);
  if (typeof size === "number") return size;
  const found = await quantityOf(text);
  if (typeof found === "string") return found;
  const { value, length = 0, angle = 0, problem } = found ?? {};
  // A plain number, such as 2 * 3, is fine for both.
  const isRight = isAngle ? !length && (angle === 0 || angle === 1) : !angle && length < 2;
  if (value !== undefined && isRight && length >= 0) return value;
  return problem ?? (isAngle ? ANGLE : LENGTH);
}

/** Moves and turns a part by what was typed, as one step to undo. Says whether it did. */
export async function shiftBy(part: string, typed: Typed, around: Axis) {
  const before = partIn(part)?.place;
  const [x, y, z, angle] = await Promise.all([
    numberFor(typed.X, false),
    numberFor(typed.Y, false),
    numberFor(typed.Z, false),
    numberFor(typed.angle, true),
  ]);
  for (const problem of [x, y, z, angle])
    if (typeof problem === "string") {
      say(problem);
      return false;
    }
  const drawn = shownParts().find(({ solid }) => solid.id === part)?.drawn;
  if (!isMoving() || !drawn || !isSame(partIn(part)?.place, before)) {
    say("The part was changed meanwhile. Try that again.");
    return false;
  }
  const shift: Shift = { by: [Number(x), Number(y), Number(z)], angle: Number(angle), around };
  const start = places()(part);
  if (!isNothing(shift)) files.placeParts({ [part]: writtenOf(shifted(drawn, start, shift)) });
  return true;
}

// Putting it back

/** The selected parts that were moved. */
const movedParts = () =>
  partsWith(useSelection.getState().selected).filter((id) => isMoved(partIn(id) ?? {}));

export const whyNotPutBack = () =>
  whyNotNow() ?? (movedParts().length ? undefined : "Select a part that was moved.");

/** Puts the selected parts where they were drawn, as one step to undo. */
export function putBack() {
  dropDrag();
  const parts = movedParts();
  files.placeParts(Object.fromEntries(parts.map((id) => [id, undefined])));
  const names = parts.map((id) => partIn(id)?.name).join(", ");
  say(
    `${names} ${parts.length > 1 ? "are" : "is"} back where the steps drew ${parts.length > 1 ? "them" : "it"}.`,
  );
}

// Keeping up

useServer.subscribe((now, before) => {
  if (now.name !== before.name && now.file !== before.file) {
    stopMove();
    return;
  }
  const { drag } = get();
  if (!drag || now.file === before.file) return;
  const part = partIn(drag.part);
  if (part && isSame(part.place, drag.before)) return;
  dropDrag();
  say(`${part?.name ?? "The part"} was changed meanwhile, so what you dragged went back.`);
});
files.useFile.subscribe((now, before) => {
  if (now.currentId !== before.currentId) dropDrag();
});

// One tool at a time. Nothing in this one is lost when another starts.
const stopFor = (isBusy: () => boolean) => () => {
  if (isBusy()) stopMove();
};
useWindow.subscribe(stopFor(() => Boolean(useWindow.getState().draft)));
useSketch.subscribe(stopFor(isSketching));
usePlane.subscribe(stopFor(isPlacing));
useNotes.subscribe(stopFor(isNoting));
useExtrude.subscribe(stopFor(isExtruding));
useBlend.subscribe(stopFor(isBlending));
useHole.subscribe(stopFor(isDrilling));
useDeleting.subscribe(stopFor(isDeleting));
useSection.subscribe(stopFor(isSectioning));
useExport.subscribe(stopFor(() => useExport.getState().draft !== undefined));
useImport.subscribe(stopFor(isImporting));
usePickAgain.subscribe(stopFor(isPickingAgain));
