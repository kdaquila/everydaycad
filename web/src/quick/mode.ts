import { useAreas } from "@/area/state";
import { madeBefore, usualReverse, whyNotOperation } from "@/extrude/choices";
import { holdPreview } from "@/extrude/look";
import type { EcadDocument, EcadFile, Extrude } from "@/format";
import { spotClicked, whyNotNow } from "@/hole/mode";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { hover, select } from "@/model/selection";
import { isNoting, useNotes } from "@/notes/state";
import { shownParts } from "@/model/open";
import { drawnPlanes, isInFile } from "@/plane/bases";
import { isPlacing, usePlane } from "@/plane/state";
import { useServer } from "@/server/store";
import { selectedStep } from "@/sketch/mode";
import { isSketching, useSketch } from "@/sketch/state";
import { type NewId, newIdOf, renamedVariables, renameInFormulas, withNewIds } from "@/state/edits";
import * as files from "@/state/file";
import { say, useWindow } from "@/state/window";

import { fileWith, homeIn, whyNotReady } from "./choices";
import { problemNow } from "./look";
import { type Draft, isQuick, type Kind, SIZES, type Sizes, type Spot, useQuick } from "./state";

/*
 * Making a box, a cylinder, a sphere, a pipe or a coil. It is only a quick way to a sketch and an
 * extrude, a revolve or a sweep, which open in their own panels afterwards. Nothing is in the file
 * until OK.
 */

const { getState: get, setState: set } = useQuick;

const START: Sizes = {
  width: "20",
  depth: "20",
  diameter: "20",
  height: "10",
  wall: "1",
  wire: "2",
  pitch: "5",
  turns: "5",
};
/** What suits one of them better. */
const OWN: Partial<Record<Kind, Partial<Sizes>>> = { pipe: { diameter: "6" } };

// Starting

export const whyNotQuick = whyNotNow;

/** A pipe needs something to go along. */
export const whyNotPipe = () =>
  whyNotNow() ??
  (shownParts().length || files.currentDocument()?.steps.some(({ kind }) => kind === "sketch")
    ? undefined
    : "Draw the path in a sketch first, such as a line.");

/** The plane that is selected in the list, or the spot that was just clicked on a face. */
function chosenBefore(): Spot | undefined {
  const plane = drawnPlanes().find(({ id }) => id === selectedStep());
  if (plane) return { on: plane.on, home: plane.part, at: [0, 0] };
  const spot = spotClicked();
  return spot && { on: spot.on, home: spot.part, at: spot.at };
}

export function startQuick(kind: Kind) {
  const spot = kind === "pipe" ? undefined : chosenBefore();
  // Only one thing at a time can be picked for.
  cancelPickAgain();
  select(null);
  hover(null);
  useWindow.setState({ draft: undefined });
  useSketch.setState({ isPicking: false, aimed: undefined });
  const document = files.currentDocument();
  const draft: Draft = {
    ...START,
    ...OWN[kind],
    kind,
    documentId: document?.id ?? "",
    path: [],
    corners: "round",
    isPickingPath: kind === "pipe",
    operation: "new",
    isOperationChosen: false,
    part: madeBefore(document).at(-1)?.id,
    reverse: false,
    isTouched: false,
  };
  set({ draft, aimed: undefined });
  if (spot) putAt(spot);
}

// Choosing

/** Changes something in the panel. */
export function choose(chosen: Partial<Draft>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, isTouched: true, ...chosen } });
}

/** Whether it goes against the way that what it is on faces, unless someone turns it round. */
const usual = ({ operation, spot }: Pick<Draft, "operation" | "spot">) =>
  usualReverse({ kind: "extrude", operation }, spot);

export const isTurned = (draft: Draft) => draft.reverse !== usual(draft);

/** What it does for a start, and to which part, when it is on this one. */
function purposeOf(draft: Draft, home: string | undefined): Pick<Draft, "operation" | "part"> {
  const own = madeBefore(files.currentDocument()).find(({ id }) => id === home);
  // As with Extrude, what isn't on a part is most likely the next one.
  const operation = draft.isOperationChosen ? draft.operation : own ? "add" : "new";
  return { operation, part: own?.id ?? draft.part };
}

/** Changes what a pipe goes along, or whether that is being picked. */
export function choosePath({
  path,
  isPickingPath,
}: Partial<Pick<Draft, "path" | "isPickingPath">>) {
  const { draft } = get();
  if (!draft) return;
  const next = {
    path: path ?? draft.path,
    isPickingPath: isPickingPath ?? draft.isPickingPath,
  };
  const home = homeIn({ kind: "pipe", path: next.path });
  const isOther = home !== homeIn(draft);
  choose({ ...next, ...(isOther && purposeOf(draft, home)) });
}

/** Puts it on a plane or a face, or somewhere else on the same one. */
export function putAt(spot: Spot) {
  const { draft } = get();
  if (!draft) return;
  const { on, home } = draft.spot ?? {};
  if (spot.on === on && spot.home === home) {
    choose({ spot });
    return;
  }
  const { operation, part } = purposeOf(draft, spot.home);
  // Whoever turned it round before meant that for here too.
  const reverse = usual({ operation, spot }) !== isTurned(draft);
  choose({ spot, operation, part, reverse });
}

export function chooseOperation(operation: Extrude["operation"]) {
  const { draft } = get();
  if (!draft) return;
  const problem = whyNotOperation(operation, { kind: "extrude" }, files.currentDocument());
  if (problem) {
    say(problem);
    return;
  }
  // Whoever turned it round meant that.
  const reverse = isTurned(draft) ? draft.reverse : usual({ ...draft, operation });
  choose({ operation, reverse, isOperationChosen: true });
}

// Leaving

export function cancelQuick() {
  if (!isQuick()) return;
  set({ draft: undefined, aimed: undefined });
  hover(null);
  useWindow.setState({ hovered: "" });
}

/** Why it can't be done yet. What the engine hasn't looked at yet doesn't hold it up. */
export const whyNotDone = (draft: Draft) => whyNotReady(draft) ?? problemNow();

export function finishQuick() {
  const { draft } = get();
  const [file, document] = [files.openFile(), files.currentDocument()];
  if (!draft || !file || !document) return;
  const problem = whyNotDone(draft);
  const done = problem ? undefined : fileWith(draft, file, document);
  if (!done) {
    say(problem ?? "");
    return;
  }
  const next = holdPreview(done.file);
  cancelQuick(); // First, or it would follow its own change.
  files.saveExtrude(() => next);
  const step = files.extrudeIn(files.currentDocument(), done.step);
  if (step) select({ kind: "step", part: step.part, name: step.id });
}

/** Esc keeps what was done, like in every other tool. Gives back whether it was for this. */
export function escapeQuick() {
  const { draft } = get();
  if (!draft) return false;
  say("");
  if (draft.isTouched) finishQuick();
  else cancelQuick();
  return true;
}

// Keeping up with the file

let followed = useServer.getState().newIds;

/** Undo, another program or another document can take away what it was about. */
function follow() {
  const { draft } = get();
  if (!draft || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  if (document?.id !== draft.documentId) {
    cancelQuick();
    return;
  }
  followPath(document);
  const made = madeBefore(document);
  if (draft.part && made.some(({ id }) => id === draft.part)) return;
  const part = made.at(-1)?.id;
  if (part === draft.part) return;
  const operation = part ? draft.operation : "new";
  const reverse = isTurned(draft) ? draft.reverse : usual({ ...draft, operation });
  set({ draft: { ...get().draft!, part, operation, reverse } });
}

/** Leaves out what isn't in the file any more. An edge can also be gone, and the panel says that. */
function followPath(document: EcadDocument) {
  const { draft } = get();
  const path = draft?.path.filter(({ on }) => isInFile({ on }, document)) ?? [];
  if (draft && path.length < draft.path.length) set({ draft: { ...draft, path } });
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(was: EcadFile | null, ids: NewId[]) {
  const { draft } = get();
  const home = was?.documents.find(({ id }) => id === draft?.documentId);
  if (!draft || !home) return;
  const documentId = newIdOf(ids, "documents", home.id);
  const partId = (old: string | undefined) =>
    old && newIdOf(ids, "documents", home.id, "parts", old);
  const { spot, path } = draft;
  const moved = spot && {
    ...spot,
    on: withNewIds({ on: spot.on }, home, ids).on,
    home: partId(spot.home),
  };
  const next = { documentId, part: partId(draft.part), spot: moved };
  set({ draft: { ...draft, ...next, path: withNewIds(path, home, ids) }, aimed: undefined });
}

/** What was typed has to use the name that a variable has by now. */
function followNames(was: EcadFile | null, now: EcadFile | null) {
  if (!was || !now) return;
  for (const [old, name] of renamedVariables(was, now, files.isMadeHere())) {
    const { draft } = get();
    if (!draft) return;
    const renamed = (size: keyof Sizes) =>
      // Under a name that the file has for a size, or it wouldn't be taken for one.
      renameInFormulas({ distance: draft[size] }, old, name).distance;
    const sizes = Object.fromEntries(SIZES[draft.kind].map((size) => [size, renamed(size)]));
    set({ draft: { ...draft, ...sizes } });
  }
}

useServer.subscribe((now, before) => {
  // Another file can have a part with the same id.
  if (now.name !== before.name && now.file !== before.file) cancelQuick();
  else {
    if (now.newIds && now.newIds !== before.newIds) followIds(before.file, now.newIds);
    followed = now.newIds;
    if (now.file !== before.file) {
      followNames(before.file, now.file);
      follow();
    }
  }
});
files.useFile.subscribe(follow);

// One tool at a time. They ask first, but nothing may be left half open.
const stopFor = (isBusy: () => boolean) => () => {
  if (isBusy()) cancelQuick();
};
useWindow.subscribe(stopFor(() => Boolean(useWindow.getState().draft)));
useSketch.subscribe(stopFor(isSketching));
usePlane.subscribe(stopFor(isPlacing));
useNotes.subscribe(stopFor(isNoting));
useAreas.subscribe(stopFor(() => useAreas.getState().picking !== undefined));
usePickAgain.subscribe(stopFor(() => Boolean(usePickAgain.getState().where)));
