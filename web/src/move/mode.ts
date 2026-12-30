import type { Vector3 } from "three";
import { isCombining, useCombine, whyNotBesideCombine } from "@/combining/state";
import { usedUp } from "@/state/combining";

import { isBlending, useBlend, whyNotBesideBlend } from "@/blend/state";
import { isLofting, useLoft, whyNotBesideLoft } from "@/loft/state";
import { isArraying, useArray, whyNotBesideArray } from "@/array/state";
import { isMirroring, useMirroring, whyNotBesideMirror } from "@/mirror/state";
import { isShelling, useShell, whyNotBesideShell } from "@/shell/state";
import { isThreading, useThread, whyNotBesideThread } from "@/thread/state";
import { isDeleting, useDeleting, whyNotBesideDeleting } from "@/deleting/state";
import { isDuplicating, useDuplicate } from "@/duplicating/state";
import { useExport } from "@/export/state";
import { isImporting, useImport } from "@/importing/state";
import { isInserting, useInsert } from "@/inserting/state";
import { isExtruding, useExtrude, whyNotBesideExtrude } from "@/extrude/state";
import { isDrilling, useHole, whyNotBesideHole } from "@/hole/state";
import { isQuick, useQuick, whyNotBesideQuick } from "@/quick/state";
import { isJointing, useJoint, whyNotBesideJoint } from "@/joint/state";
import { isGrouping, useGrouping } from "@/grouping/state";
import { isSame } from "@/isSame";
import { places, type ShownPart, shownParts } from "@/model/open";
import { hiddenNow } from "@/hiding/look";
import { wholeParts } from "@/section/shown";
import { isPickingAgain, usePickAgain } from "@/model/pickAgain";
import { hover, type Picked, select, useSelection } from "@/model/selection";
import { isPlacing, usePlane, whyNotBesidePlacing } from "@/plane/state";
import { isSectioning, useSection, whyNotBesideSection } from "@/section/state";
import { useServer } from "@/server/store";
import { isSketching, useSketch } from "@/sketch/state";
import type { EcadFile, PartPlace } from "@/format";
import type { Author, PartShift } from "@/server/messages";
import type { Notice } from "@/server/store";
import * as edits from "@/state/edits";
import { bodiesIn } from "@/state/bodies";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";
import { quantityOf } from "@/state/workOut";

import {
  arrivedWithin,
  hold,
  holdAgain,
  isStaying,
  isJoined,
  pullTo,
  type Reached,
  release,
  tryShift,
} from "./joined";
import { andThen, isMoved, isNear, placingOf, pointIn, undone, writtenOf } from "./placing";
import { middleOf, shifted, shiftTo, WAYS, wholeShift } from "./shift";
import {
  type Axis,
  type Handle,
  isMoving,
  type Joined,
  type Places,
  type Shift,
  useMove,
} from "./state";

/*
 * Moving and turning whole parts. Each drag and each amount that is typed is in the file right away,
 * so there is nothing to lose when another tool starts, and this one just stops then.
 *
 * A part with joints goes where they let it, and takes others along. Where to is up to the engine,
 * in `joined.ts`. Then `moving` has all of them.
 */

const { getState: get, setState: set } = useMove;

/** Why no part can be moved now. */
function whyNotNow() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (useSketch.getState().open) return "Finish the sketch first.";
  if (hasDraft()) return "Finish the new variable first.";
  if (usePickAgain.getState().chosen) return "Finish picking the face first.";
  return (
    whyNotBesidePlacing() ??
    whyNotBesideExtrude() ??
    whyNotBesideBlend() ??
    whyNotBesideShell() ??
    whyNotBesideThread() ??
    whyNotBesideArray() ??
    whyNotBesideMirror() ??
    whyNotBesideLoft() ??
    whyNotBesideCombine() ??
    whyNotBesideHole() ??
    whyNotBesideQuick() ??
    whyNotBesideJoint() ??
    whyNotBesideDeleting() ??
    whyNotBesideSection()
  );
}

const partIn = (id: string, document = files.currentDocument()) =>
  document?.parts.find((part) => part.id === id);
const nameOf = (id: string) => partIn(id)?.name ?? "The part";
const shownPart = (id: string) => shownParts().find(({ solid }) => solid.id === id);

/** The parts that something is selected on. */
export const partsWith = (selected: Picked[]) => [
  ...new Set(selected.flatMap(({ part }) => (part ? [part] : []))),
];

/** The one part that is selected, or has something selected on it, if the view has it. */
export function partToMove(selected = useSelection.getState().selected, parts = wholeParts()) {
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
  const [first, ...others] = partsWith(useSelection.getState().selected);
  // A hidden one stays selected, so that the hint can say why it doesn't move.
  const isHidden = first !== undefined && !others.length && hiddenNow().has(first);
  const part = isHidden ? first : partToMove()?.solid.id;
  useWindow.setState({ draft: undefined });
  useSketch.setState({ isPicking: false, aimed: undefined });
  usePickAgain.setState(usePickAgain.getInitialState(), true);
  hover(null);
  set({ isOn: true });
  select(part === undefined ? null : { kind: "part", part, name: "" });
}

export function stopMove() {
  if (!isMoving()) return;
  keepEnding();
  release();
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

/**
 * Takes hold of a part. Nothing is in the file until `letGo`. `at` is the spot that is held, which is
 * the middle of the part if it is left out.
 */
export function takeHold(part: string, handle: Handle, at?: Vector3) {
  keepEnding();
  const before = partIn(part)?.place;
  const from = places();
  const start = from(part);
  const around = handle.kind === "turn" ? handle.axis : get().around;
  const shift: Shift = { by: [0, 0, 0], angle: 0, around };
  const file = files.openFile();
  const drag = { part, before, start, handle, shift };
  const moving = { [part]: start };
  const drawn = shownPart(part)?.drawn;
  if (!file || !drawn || !isJoined(part)) {
    set({ drag, moving, around });
    return;
  }
  set({ drag: { ...drag, joined: { file, from, others: [] } }, moving, around });
  const spot = at ? pointIn(undone(placingOf(start)), at) : middleOf(drawn);
  hold({ part, at: spot, start, see, lose });
}

/** Shows where the parts are after one more pull. */
function see(reached: Reached) {
  const { drag, moving = {} } = get();
  const drawn = drag && shownPart(drag.part)?.drawn;
  if (!drag || !drawn) return;
  const last = (id: string) => (id in moving ? moving[id] : drag.joined?.from(id));
  const now = Object.fromEntries(
    // One that stays keeps the very same place, so nothing about it is drawn again.
    Object.entries(reached.places).map(([id, place]) => [
      id,
      isNear(place, last(id)) ? last(id) : place,
    ]),
  );
  const shift = shiftTo(drawn, drag.start, now[drag.part], drag.shift);
  set({ drag: { ...drag, shift }, moving: { ...moving, ...now } });
}

function lose(why: string) {
  dropDrag();
  say(`${why} What you dragged went back.`);
}

const isNothing = ({ by, angle }: Shift) => !angle && by.every((each) => !each);

/** Moves it along with the mouse, counted from where it was before the drag. */
export function dragTo(change: Partial<Shift>) {
  const { drag } = get();
  const drawn = drag && shownPart(drag.part)?.drawn;
  if (!drag || !drawn) return;
  const { kind } = drag.handle;
  if (drag.joined) {
    // What the handle doesn't ask for goes where the joints take it.
    const [x, y, z] = change.by ?? [];
    const { axis } = { axis: undefined, ...drag.handle };
    if (kind === "part") pullTo({ shift: { x, y, z } });
    else if (kind === "turn")
      pullTo({ shift: { angle: change.angle ?? 0, around: WAYS[drag.shift.around] } });
    else pullTo({ shift: axis === "X" ? { x } : axis === "Y" ? { y } : { z } });
    return;
  }
  const shift = { ...drag.shift, ...change };
  if (isSame(shift, drag.shift)) return;
  // Back at the start is no change, also if the file has the same place in other numbers.
  const place = isNothing(shift) ? drag.start : writtenOf(shifted(drawn, drag.start, shift));
  set({ drag: { ...drag, shift }, moving: { [drag.part]: place } });
}

/** Whether a drag of this part itself follows the mouse freely, as far as its joints let it. */
export const isLoose = (part: string) => isJoined(part) && !isStaying(part);

/** Brings the held spot under the mouse, which is anywhere along this line. */
export const dragUnder = ({ from, way }: { from: Vector3; way: Vector3 }) =>
  pullTo({ ray: { from: from.toArray(), way: way.toArray() } });

/** The longest that parts go on after the mouse let go, in milliseconds. */
const LAST_BIT = 300;

export function letGo() {
  const { drag, moving } = get();
  if (drag?.joined) {
    if (drag.joined.isEnding) return;
    set({ drag: { ...drag, joined: { ...drag.joined, isEnding: true } } });
    // It may still be on its way, but nobody waits long for that. Whatever else changes the file
    // before then puts it there first.
    const { from } = drag.joined;
    void arrivedWithin(LAST_BIT).then(() => {
      if (get().drag?.joined?.from === from) keepEnding();
    });
    return;
  }
  // First, or it would notice its own change. The part stays there until the file has it there.
  set({ drag: undefined });
  if (moving && drag && !isNothing(drag.shift)) files.placeParts(moving);
  set({ moving: undefined });
}

/** Whether a drag that the mouse has let go of isn't in the file yet. */
export const isEnding = () => get().drag?.joined?.isEnding === true;

/** Writes down where all parts are after a drag with joints that the mouse has let go of. */
function keepEnding() {
  const { drag, moving = {} } = get();
  if (!drag?.joined?.isEnding) return;
  const { file, from, others } = drag.joined;
  release();
  set({ drag: undefined });
  if (Object.keys(moving).some((id) => !isNear(moving[id], from(id))))
    putInFile(moving, file, others, nameOf(drag.part));
  set({ moving: undefined });
}
files.finishFirst(keepEnding);

/** Puts parts in their places. If someone else moved one of them since, both sides are shown. */
function putInFile(moved: Places, before: EcadFile, others: Author[], name: string) {
  const [then, now] = [before, files.openFile()].map((file) =>
    file?.documents.flatMap(({ parts }) => parts),
  );
  const placeIn = (parts: typeof now, id: string) => parts?.find((it) => it.id === id)?.place;
  if (Object.keys(moved).every((id) => isSame(placeIn(then, id), placeIn(now, id)))) {
    files.placeParts(moved);
    return;
  }
  const after = edits.placeParts(before, moved);
  useServer.getState().apply({ before, after, note: `Moved ${name}.`, others });
}

/** Puts it back to where it was before the drag. */
export const dropDrag = () => {
  if (!get().drag) return;
  release();
  set({ drag: undefined, moving: undefined });
};

export const isDragging = () => {
  const { drag } = get();
  return drag !== undefined && !drag.joined?.isEnding;
};

// Typing

/** What has been typed: mm along each axis, and degrees. Each can be a formula, or empty. */
export type Typed = Readonly<Record<Axis | "angle", string>>;

const LENGTH = "That isn't a length.";
const ANGLE = "That isn't an angle.";

/** What a formula comes to now, or why it can't be used. The part keeps only that number. */
export async function numberFor(
  typed: string,
  isAngle: boolean,
): Promise<number | undefined | string> {
  const text = typed.trim();
  if (!text) return undefined;
  const size = edits.toSize(text);
  if (typeof size === "number") return size;
  const found = await quantityOf(text);
  if (typeof found === "string") return found;
  const { value, length = 0, angle = 0, problem } = found ?? {};
  // A plain number, such as 2 * 3, is fine for both.
  const isRight = isAngle ? !length && (angle === 0 || angle === 1) : !angle && length < 2;
  if (value !== undefined && isRight && length >= 0) return value;
  return problem ?? (isAngle ? ANGLE : LENGTH);
}

const CHANGED = "The part was changed meanwhile. Try that again.";

/** Moves and turns a part by what was typed, as one step to undo. Says whether it did. */
export async function shiftBy(part: string, typed: Typed, around: Axis) {
  keepEnding();
  const before = partIn(part)?.place;
  const numbers = await Promise.all([
    numberFor(typed.X, false),
    numberFor(typed.Y, false),
    numberFor(typed.Z, false),
    numberFor(typed.angle, true),
  ]);
  const problem = numbers.find((each) => typeof each === "string");
  if (typeof problem === "string") {
    say(problem);
    return false;
  }
  const [x, y, z, angle] = numbers.map((each) => (each === undefined ? each : Number(each)));
  const shown = shownPart(part);
  if (!isMoving() || !shown || !isSame(partIn(part)?.place, before)) {
    say(CHANGED);
    return false;
  }
  if (isJoined(part)) {
    // What is left empty goes where the joints take it.
    const turn = angle === undefined ? {} : { angle, around: WAYS[around] };
    const why = `The joints don't let ${nameOf(part)} go that far that way, so nothing was moved.`;
    return shiftJoined(shown, { x, y, z, ...turn }, why);
  }
  const shift: Shift = { by: [x ?? 0, y ?? 0, z ?? 0], angle: angle ?? 0, around };
  const start = places()(part);
  if (!isNothing(shift))
    files.placeParts({ [part]: writtenOf(shifted(shown.drawn, start, shift)) });
  return true;
}

/** The farthest that a part can be from where it should go, in mm, to count as there. */
const CLOSE = 0.01;

/** Moves a part exactly so far, with what its joints take along, or not at all. */
async function shiftJoined({ solid: { id }, drawn }: ShownPart, shift: PartShift, why: string) {
  dropDrag();
  const [document, from, wasOn] = [files.currentDocument(), places(), isMoving()];
  const reached = await tryShift({ part: id, at: middleOf(drawn), start: from(id) }, shift);
  if (typeof reached === "string") {
    say(reached);
    return false;
  }
  // Putting back works from the list too, without this tool.
  if (isMoving() !== wasOn || files.currentDocument() !== document) {
    say(CHANGED);
    return false;
  }
  if (reached.off > CLOSE) {
    say(why);
    return false;
  }
  if (Object.entries(reached.places).some(([it, place]) => !isNear(place, from(it))))
    files.placeParts(reached.places);
  return true;
}

// Putting it back

/** The selected parts that were moved. */
const movedParts = () =>
  partsWith(useSelection.getState().selected).filter(
    (id) => isMoved(partIn(id) ?? {}) && !usedUp(files.currentDocument()!).has(id),
  );

export const whyNotPutBack = () =>
  whyNotNow() ?? (movedParts().length ? undefined : "Select a part that was moved.");

/** Puts the selected parts where they were drawn, as one step to undo. */
export function putBack() {
  keepEnding();
  dropDrag();
  const document = files.currentDocument();
  if (!document) return;
  // What a rigid group holds together goes back as one, by the first of them that is selected.
  const bodies = bodiesIn(document);
  const moved = movedParts();
  const parts = moved.filter(
    (id) => moved.find((each) => bodies.get(each) === bodies.get(id)) === id,
  );
  const names = parts.map(nameOf).join(", ");
  const [is, them] = parts.length > 1 ? ["are", "them"] : ["is", "it"];
  const done = `${names} ${is} back where the steps drew ${them}.`;
  const [only, ...others] = parts;
  const shown = only !== undefined && !others.length && isJoined(only) && shownPart(only);
  if (shown) {
    const why = `The joints hold ${names} somewhere else than where it was drawn, so it can't go back.`;
    const shift = wholeShift(shown.drawn, shown.place, undefined);
    void shiftJoined(shown, shift, why).then((isDone) => isDone && say(done));
    return;
  }
  const now = places();
  const back = (id: string) => {
    const by = undone(placingOf(now(id)));
    return [...bodies].flatMap(([other, body]): [string, PartPlace | undefined][] =>
      other !== id && body === bodies.get(id)
        ? [[other, writtenOf(andThen(placingOf(now(other)), by))]]
        : [],
    );
  };
  files.placeParts(Object.fromEntries(parts.flatMap((id) => [[id, undefined], ...back(id)])));
  say(done);
}

// Keeping up

useServer.subscribe((now, before) => {
  if (now.name !== before.name && now.file !== before.file) {
    dropDrag();
    stopMove();
    return;
  }
  const { drag } = get();
  if (drag?.joined && (now.file !== before.file || now.solids !== before.solids)) {
    goOn(drag.joined, before.file, now.notice !== before.notice ? now.notice : null);
    return;
  }
  if (!drag || now.file === before.file) return;
  const part = partIn(drag.part);
  if (part && isSame(part.place, drag.before)) return;
  dropDrag();
  say(`${part?.name ?? "The part"} was changed meanwhile, so what you dragged went back.`);
});

/** Goes on with a drag of parts with joints after the file changed, or once it is built again. */
function goOn(joined: Joined, before: EcadFile | null, notice: Notice | null) {
  const { drag, moving = {} } = get();
  if (!drag) return;
  // An undo here is about something else than what is under the mouse.
  const old = new Map(before?.documents.flatMap(({ parts }) => parts.map((it) => [it.id, it])));
  const isOther = (id: string) => !isSame(partIn(id)?.place, old.get(id)?.place);
  if (!partIn(drag.part) || (files.isMadeHere() && Object.keys(moving).some(isOther))) {
    dropDrag();
    say(
      `${old.get(drag.part)?.name ?? "The part"} was changed meanwhile, so what you dragged went back.`,
    );
    return;
  }
  if (notice?.kind === "news")
    set({ drag: { ...drag, joined: { ...joined, others: [...joined.others, ...notice.by] } } });
  holdAgain();
}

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
useExtrude.subscribe(stopFor(isExtruding));
useBlend.subscribe(stopFor(isBlending));
useLoft.subscribe(stopFor(isLofting));
useShell.subscribe(stopFor(isShelling));
useThread.subscribe(stopFor(isThreading));
useArray.subscribe(stopFor(isArraying));
useMirroring.subscribe(stopFor(isMirroring));
useCombine.subscribe(stopFor(isCombining));
useHole.subscribe(stopFor(isDrilling));
useQuick.subscribe(stopFor(isQuick));
useJoint.subscribe(stopFor(isJointing));
useGrouping.subscribe(stopFor(isGrouping));
useDeleting.subscribe(stopFor(isDeleting));
useSection.subscribe(stopFor(isSectioning));
useExport.subscribe(stopFor(() => useExport.getState().draft !== undefined));
useImport.subscribe(stopFor(isImporting));
useInsert.subscribe(stopFor(isInserting));
useDuplicate.subscribe(stopFor(isDuplicating));
usePickAgain.subscribe(stopFor(isPickingAgain));
