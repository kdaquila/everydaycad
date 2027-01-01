import { create } from "zustand";

import type {
  Camera,
  Chamfer,
  EcadDocument,
  EcadFile,
  Fillet,
  Joint,
  Material,
  RigidGroup,
  Loft,
  Shell,
  Thread,
  Sketch,
  Variable,
} from "@/format";
import { isSame } from "@/isSame";
import type { Places } from "@/move/state";
import { DRAFT, isDraft } from "@/server/drafts";
import type { Solids } from "@/server/shapes";
import { type OpenClash, type OutsideNews, useServer } from "@/server/store";
import type { LengthUnit } from "@/units/lengths";

import * as edits from "./edits";
import * as materials from "./materials";
import { newCircle } from "./order";
import * as removing from "./removing";
import type { Removal } from "./removing";
import { type ArrayStep, isArray, withSynced } from "./repeating";
import { whoMade } from "./who";

/*
 * The open file, and everything that can be done to it. The file itself is in `useServer`,
 * which saves it. This adds which document is shown, and the versions to undo and redo.
 */

/** One change: the whole file on the other side of it, and the document shown before and after. */
interface Step {
  file: EcadFile;
  from: string;
  to: string;
  /** Who made it, if that was someone else. */
  by?: string;
  /** What it left to settle. Undoing it settles that too, with your side. */
  clashes?: OpenClash[];
}

interface FileState {
  currentId: string;
  past: Step[];
  future: Step[];
}

export const useFile = create<FileState>(() => ({ currentId: "", past: [], future: [] }));
const { getState: get, setState: set } = useFile;

export const openFile = () => useServer.getState().file;

const ENDING = ".ecad.json";
/** The names in the history are longer, and they have to fit on the disk too. */
export const LONGEST_NAME = 150;
/** A file's name the way people see it. */
export const shortName = (name: string) =>
  isDraft(name) ? "the draft" : name.replace(/\.ecad\.json$/, "");

// Undo and redo

/** Versions made here share most of their parts, but those from outside are whole copies. */
const MOST_FROM_OUTSIDE = 50;
const fromOutside = new WeakSet<EcadFile>();

/** Drops the oldest versions of other programs, and never one that was made here. */
function trim(past: Step[]) {
  let extra = past.filter(({ file }) => fromOutside.has(file)).length - MOST_FROM_OUTSIDE;
  return past.filter(({ file }) => !fromOutside.has(file) || extra-- <= 0);
}

/** True while a change made here is on its way to `useServer`. */
let isOurs = false;
export const isMadeHere = () => isOurs;

/** Clashes that came in before the file changed because of them. */
const hasStep = new WeakSet<OpenClash>();

/** Whatever replaced the file from outside is one more step, so undo brings back the version before. */
useServer.subscribe((now, before) => {
  if (!now.file || now.file === before.file) return;
  if (!before.file || now.name !== before.name) {
    set({ currentId: now.file.documents[0]?.id ?? "", past: [], future: [] });
    return;
  }
  keepRowKeys(before.file, now.file);
  if (isOurs) return;
  if (now.newIds && now.newIds !== before.newIds) {
    // Only ids are different. The older versions get them too, or undoing would hit other things.
    const ids = now.newIds;
    const follow = (step: Step) => ({
      ...step,
      file: edits.changeIds(step.file, ids),
      from: edits.newIdOf(ids, "documents", step.from),
      to: edits.newIdOf(ids, "documents", step.to),
    });
    set(({ currentId, past, future }) => ({
      currentId: edits.newIdOf(ids, "documents", currentId),
      past: past.map(follow),
      future: future.map(follow),
    }));
    return;
  }
  fromOutside.add(now.file);
  const { currentId, past, future } = get();
  const here = { from: currentId, to: currentId };
  // Nobody here chose to give up what could be redone. So the history goes there and back.
  const steps: Step[] = [];
  let file = before.file;
  for (const step of future) {
    steps.push({ ...step, file });
    file = step.file;
  }
  if (future.length) steps.push({ ...here, file });
  const news = now.notice?.kind === "news" && now.notice !== before.notice ? now.notice : null;
  const clashes = now.clashes.filter((clash) => clash.isUndoable && !hasStep.has(clash));
  for (const clash of clashes) hasStep.add(clash);
  const authors = [...(news?.by ?? []), ...clashes.flatMap((clash) => clash.by)];
  const step: Step = {
    ...here,
    file: before.file,
    ...((news ?? clashes.length) && { by: whoMade(authors) }),
    ...(clashes.length && { clashes }),
  };
  set({ past: trim([...past, ...steps, step]), future: [] });
});

/** Show a version, and save it. The note is for the history. */
function show(file: EcadFile, state: FileState, note?: string) {
  isOurs = true;
  useServer.getState().change(file, note);
  isOurs = false;
  set(state);
}

const finishers: (() => void)[] = [];
export const finish = () => {
  for (const action of finishers) action();
};
/** What is still on its way to the file, such as a drag that just ended, goes there with this. It is
 * called before anything else changes the file, takes something back or opens something else. */
export const finishFirst = (action: () => void) => finishers.push(action);

const holders: (() => boolean)[] = [];
/** For what can't be in the file, such as text that is no size. An undo takes that back first, and
 * then nothing else. This gives back whether there was any. */
export const takeBackFirst = (action: () => boolean) => holders.push(action);

let isBack = false;
/** Whether the file is changing because of an undo or a redo. */
export const isGoingBack = () => isBack;

let refuse = (_why: string) => {};
/** Says why a change was refused. It is called after whoever asked for it is done. */
export const whenRefused = (action: (why: string) => void) => (refuse = action);

/** Every change made here goes through this, so every change is saved and can be undone. One that would
 * leave a copy of a part that its original needs is refused. */
function change(edit: (file: EcadFile) => EcadFile, currentId = get().currentId) {
  finish();
  const file = openFile();
  const next = file && edit(file);
  if (!next) return;
  const circle = newCircle(file, next);
  if (circle) queueMicrotask(() => refuse(circle));
  else put(next, currentId);
}

/** Answers that say which copies of parts there have to be, and that were seen to. */
const isSynced = new WeakSet<Solids>();

/**
 * Only the engine knows how many copies of a whole part an array makes, as that can come from a
 * formula or a sketch. Adding them belongs to the last change, so it is nothing to undo by itself.
 */
useServer.subscribe(({ file, solids, saved, isBuilding }) => {
  if (!file || !solids?.synced?.length || !saved || isBuilding || isSynced.has(solids)) return;
  isSynced.add(solids);
  const next = withSynced(file, solids.synced);
  if (!isSame(next, file)) show(next, get());
});

/** One more version, which can be undone. */
function put(next: EcadFile, currentId: string, note?: string) {
  const file = openFile();
  if (!file || isSame(next, file)) return;
  const { past, currentId: from } = get();
  show(next, { currentId, past: [...past, { file, from, to: currentId }], future: [] }, note);
}

export const canUndo = () => get().past.length > 0;
export const canRedo = () => get().future.length > 0;

/** The document that is shown after an undo or a redo. */
export const undoShows = () => get().past.at(-1)?.from;
export const redoShows = () => get().future[0]?.to;

/** Gives back what to say about it, which is only something if it was someone else's change. */
export function undo(): string {
  finish();
  if (holders.some((takeBack) => takeBack())) return "";
  const file = openFile();
  const { past, future } = get();
  const step = past.at(-1);
  if (!file || !step) return "";
  const { notice, dismissNotice } = useServer.getState();
  if (notice?.kind === "news" && notice.after === file) dismissNotice();
  // Your side is back, so there is nothing to choose, unless this is done again.
  const { clashes: open } = useServer.getState();
  const clashes = step.clashes?.filter((clash) => open.includes(clash));
  if (clashes) useServer.setState({ clashes: open.filter((clash) => !clashes.includes(clash)) });
  isBack = true;
  show(step.file, {
    currentId: step.from,
    past: past.slice(0, -1),
    future: [{ ...step, file, ...(clashes && { clashes }) }, ...future],
  });
  isBack = false;
  return step.by ? `Undid what ${step.by} changed. Ctrl+Y brings it back.` : "";
}

export function redo() {
  finish();
  const file = openFile();
  const { past, future } = get();
  const [step, ...rest] = future;
  if (!file || !step) return;
  const { clashes: open } = useServer.getState();
  if (step.clashes?.length) useServer.setState({ clashes: [...open, ...step.clashes] });
  isBack = true;
  show(step.file, { currentId: step.to, past: [...past, { ...step, file }], future: rest });
  isBack = false;
}

/** Whether nothing was changed after it, so that undoing it is a plain undo. */
export const isLastChange = (news: OutsideNews) => news.after === openFile() && canUndo();

/** Takes back what someone else changed, and only that, whatever has been done since. */
export function undoNews(news: OutsideNews): string {
  finish();
  const { apply, dismissNotice } = useServer.getState();
  if (isLastChange(news)) return undo();
  const who = whoMade(news.by);
  apply({ before: news.after, after: news.before, note: `Undid what ${who} changed.` });
  dismissNotice();
  return `Undid what ${who} changed, and kept what came after it.`;
}

/** Settles a clash with your side of it. */
export function takeMine(clash: OpenClash) {
  const { apply, dismissClash } = useServer.getState();
  apply({ before: clash.base, after: clash.file, note: "" });
  dismissClash(clash);
}

/** Goes back to an old version, as one more change. Gives back whether it was any different. */
export function goBackTo(file: EcadFile, note: string) {
  finish();
  const before = openFile();
  put(file, get().currentId, note);
  const isOther = openFile() !== before;
  if (isOther) useServer.setState({ clashes: [] }); // The choice is that whole version now.
  return isOther;
}

// Files

/** What a file is called on the disk, from what someone typed. */
export const fullName = (typed: string) => `${shortName(typed.trim())}${ENDING}`;

/** What is wrong with a name for a file, beside others that are there, or nothing. */
export function fileNameProblem(typed: string, others: string[], full = fullName) {
  const name = typed.trim();
  if (!name) return "Type a name.";
  if (/[<>:"/\\|?*]/.test(name)) return 'Leave out < > : " / \\ | ? and *.';
  if (name.startsWith(".")) return "Don't start with a dot.";
  if (name.length > LONGEST_NAME) return `Use a shorter name, of ${LONGEST_NAME} letters at most.`;
  if (others.some((file) => file.toLowerCase() === full(name).toLowerCase()))
    return "There's already a file with this name.";
  return undefined;
}

/** Saves what is only here because its file was deleted or broken, before going to another file. */
function keepUnsaved() {
  const { file, saved, change: save } = useServer.getState();
  if (file && !saved) save(file);
}

export function openAnother(name: string) {
  if (name === useServer.getState().name) return;
  finish();
  keepUnsaved();
  useServer.getState().open(name);
}

/** Does this once all of the open file is saved. `name` is what opens then, in another folder. */
export function leaveFile(name: string, go: () => void) {
  finish();
  keepUnsaved();
  useServer.getState().leave(name, go);
}

const EMPTY = edits.newFile("Document 1");

/** Whether there is work in the open draft, which would be lost without saving it. */
export function hasUnsavedDraft({ name, file } = useServer.getState()) {
  if (!isDraft(name) || !file) return false;
  const { unit: _, ...rest } = file;
  return !isSame(rest, EMPTY);
}

/** Whether something is in the way of saving. Every change takes a moment to save, and that isn't it. */
export const isNotSaved = ({ saved, stuck, connection } = useServer.getState()) =>
  !saved && (stuck || connection !== "connected");

/** What new files are in. */
let newUnit: LengthUnit = "mm";
const emptyFile = () => edits.changeUnit(EMPTY, newUnit);

/** Puts an empty draft that nobody did anything to in that unit. It is nothing to undo. */
function applyNewUnit(isAsked: boolean) {
  const { name, file } = useServer.getState();
  const { past, future } = get();
  if (!file || !isDraft(name) || hasUnsavedDraft() || past.length || future.length) return;
  // One that says its unit was opened before, and someone can have chosen that.
  if (!isAsked && file.unit) return;
  const next = edits.changeUnit(file, newUnit);
  if (next !== file) show(next, get());
}

/** Sets the unit of files that are made from now on, and of the draft if it is still empty. */
export function makeFilesIn(unit: LengthUnit) {
  const isOther = unit !== newUnit;
  newUnit = unit;
  if (isOther) applyNewUnit(true);
}
// Once everyone knows about the file that was opened.
useServer.subscribe((now, before) => {
  if (now.file && now.name !== before.name) queueMicrotask(() => applyNewUnit(false));
});

/** Makes the open draft empty again. That can still be undone while it is open. */
export const emptyDraft = () => change(emptyFile, EMPTY.documents[0]?.id);

/** Has sizes in the open file shown and typed in this unit. No part changes. */
export const changeUnit = (unit: LengthUnit) => change((file) => edits.changeUnit(file, unit));

/** Opens the draft, which can have work in it from before. */
export const openDraft = () => openAnother(DRAFT);

/** Why the open file can't have another name right now. */
export function whyNotRenameFile() {
  const { name, file, saved, stuck, connection } = useServer.getState();
  if (!file) return "Open a file first.";
  if (isDraft(name)) return "Save the draft first. Then it has a name.";
  if (connection !== "connected") return "There's no connection to EverydayCAD right now.";
  if (stuck && !saved) return "This file has to be saved first, and something is in the way.";
  return undefined;
}

/** Gives back why it didn't work, if it didn't. */
export async function renameFile(typed: string) {
  const { name, rename } = useServer.getState();
  const to = fullName(typed);
  return whyNotRenameFile() ?? (to === name ? undefined : rename(to));
}

/** Why a copy of the open file can't be made right now. Trouble with saving is no reason: then this helps. */
export function whyNotSaveAs() {
  const { file, connection } = useServer.getState();
  if (!file) return "Open a file first.";
  if (connection !== "connected") return "There's no connection to EverydayCAD right now.";
  return undefined;
}

/** The names of the pictures and imported files that a version uses, which are beside the file. */
const keptBeside = ({ documents }: EcadFile) =>
  documents.flatMap(({ steps }) =>
    steps.flatMap((step) => {
      if (step.kind === "sketch") return step.picture?.file ?? [];
      return step.kind === "import" || step.kind === "mesh" ? step.file : [];
    }),
  );

/**
 * Makes a copy in the folder with this path, and goes on in that one. What can be undone goes along,
 * with all that it needs. `more` names files beside it that something open still needs. Gives back why it didn't work, if it didn't.
 */
export function saveAs(path: string, to: string, more: string[] = []) {
  finish();
  const { past, future } = get();
  const also = new Set([...more, ...[...past, ...future].flatMap(({ file }) => keptBeside(file))]);
  return useServer.getState().saveCopy(path, to, [...also]);
}

// Documents

const findDocument = (file: EcadFile | null, id: string) =>
  // Another program, or an undo, may have taken away the one that was shown.
  file?.documents.find((document) => document.id === id) ?? file?.documents[0];

export const currentDocument = () => findDocument(openFile(), get().currentId);

export function useCurrentDocument() {
  const id = useFile((state) => state.currentId);
  return useServer(({ file }) => findDocument(file, id));
}

export const openDocument = (id: string) => {
  finish();
  set({ currentId: id });
};

export const whyNoFile = () => (openFile() ? undefined : "Open a file first.");
export const whyNoDocument = () =>
  whyNoFile() ?? (currentDocument() ? undefined : "Add a document first.");
export const whyNotDeleteDocument = () =>
  whyNoDocument() ??
  ((openFile()?.documents.length ?? 0) < 2 ? "A file needs at least one document." : undefined);

/** Makes a change that adds a document, and shows that one. */
function addAndOpen(edit: (file: EcadFile) => EcadFile) {
  finish();
  const file = openFile();
  if (!file) return;
  const next = edit(file);
  const added = next.documents.find((document) => !file.documents.includes(document));
  change(() => next, added?.id);
}

export const newDocument = () =>
  addAndOpen((file) => {
    const taken = new Set(file.documents.map((document) => document.name));
    let number = 1;
    while (taken.has(`Document ${number}`)) number++;
    return edits.addDocument(file, `Document ${number}`);
  });

export const duplicateDocument = (id: string) =>
  addAndOpen((file) => edits.duplicateDocument(file, id));

export function renameDocument(id: string, typed: string) {
  const name = typed.trim();
  if (name) change((file) => edits.renameDocument(file, id, name));
}

export function deleteDocument(id: string) {
  const documents = openFile()?.documents ?? [];
  if (whyNotDeleteDocument()) return;
  const index = documents.findIndex((document) => document.id === id);
  const neighbour = documents[index + 1] ?? documents[index - 1];
  const isShown = currentDocument()?.id === id;
  change((file) => edits.removeDocument(file, id), isShown ? neighbour?.id : undefined);
}

// Sketches

export const sketchIn = (document: EcadDocument | undefined, id: string | undefined) =>
  document?.steps.find((step): step is Sketch => step.kind === "sketch" && step.id === id);

/** The first of "Sketch 1", "Sketch 2" and so on that nothing in the list has yet. */
export function nextName({ parts, steps }: EcadDocument, kind: string) {
  const taken = new Set([...parts, ...steps].map(({ name }) => name));
  let number = 1;
  while (taken.has(`${kind} ${number}`)) number++;
  return `${kind} ${number}`;
}

/** Adds a sketch to the document that is shown, and gives back its id. */
export function addSketch(on: string, part?: string) {
  const document = currentDocument();
  if (!document) return undefined;
  const name = nextName(document, "Sketch");
  change((file) => edits.addSketch(file, document.id, { name, on, part }));
  return currentDocument()?.steps.at(-1)?.id;
}

/** Adds the parts of a file from another CAD program. */
export const addImports = (from: edits.ImportedFile) =>
  change((file) => edits.addImports(file, get().currentId, from));

/** Adds a part for a mesh that the server keeps already. */
export const addMesh = (from: edits.ImportedMesh) =>
  change((file) => edits.addMesh(file, get().currentId, from));

export const updateMeshes = (newer: Parameters<typeof edits.updateMeshes>[2]) =>
  change((file) => edits.updateMeshes(file, get().currentId, newer));

/** Puts a newer version of such a file in the place of an older one. */
export const updateImports = (newer: Parameters<typeof edits.updateImports>[2]) =>
  change((file) => edits.updateImports(file, get().currentId, newer));

type Complete = (before: Sketch, after: Sketch) => Sketch;
let complete: Complete = (_, after) => after;

/** Adds what every change of a sketch has to write down too. */
export function onSketchChange(add: Complete) {
  complete = add;
}

/** Changes a sketch. Call it once for each finished action, as each call is one step to undo. */
export const changeSketch = (id: string, edit: (sketch: Sketch, file: EcadFile) => Sketch) =>
  change((file) => edits.changeSketch(file, id, (sketch) => complete(sketch, edit(sketch, file))));

export const putOn = (sketch: string, on: string) =>
  change((file) => edits.putOn(file, sketch, on));

/** Takes a piece out of a line, as one step to undo. The engine says what is left. */
export const putTrimmed = (sketch: Sketch, picks: Record<string, string[][]>) =>
  change((file) => edits.putTrimmed(file, sketch, picks));

/** One point in place of two ends, for all that went by either, as one step to undo. */
export const putJoined = (sketch: Sketch, gone: string, kept: string) =>
  change((file) => edits.putJoined(file, sketch, gone, kept));

/**
 * Changes the lines of a sketch, and lets the extrudes that take some of its areas follow, and the
 * sweeps that go along a line that was split or joined.
 */
export const changeLines = (
  id: string,
  edit: (sketch: Sketch, file: EcadFile) => Sketch,
  follow: (around: string[]) => string[],
  remade: () => edits.Remade | undefined = () => undefined,
) =>
  change((file) => {
    const next = edits.changeSketch(file, id, (sketch) => complete(sketch, edit(sketch, file)));
    const made = remade();
    const met =
      made && "split" in made && made.cut
        ? edits.followMatches(next, id, made.split, made.cut)
        : next;
    const along = made ? edits.followPaths(met, id, made) : next;
    return edits.followAreas(along, id, follow);
  });

// Steps and parts, for the list

/* An empty name keeps the old one. The name and the description are one step to undo. */

export const renameStep = (id: string, typed: string, description?: string) =>
  change((file) => edits.renameStep(file, id, typed.trim(), description?.trim()));

export const renamePart = (id: string, typed: string, description?: string) =>
  change((file) => edits.renamePart(file, id, typed.trim(), description?.trim()));

export const groupSteps = (ids: string[], group: string | undefined) =>
  change((file) => edits.groupSteps(file, ids, group));

/** Takes out steps and parts, as was worked out and shown before. */
export const carryOut = (
  removal: Removal,
  withDependents: boolean,
  copies: removing.CopiesRemoval[] = [],
) =>
  change((file) => {
    const id = currentDocument()?.id ?? "";
    const { placed = [] } = useServer.getState().solids ?? {};
    const gone = withDependents ? copies : [];
    // Without its joints, nothing else says where a part is.
    const settled = [id, ...gone.map(({ documentId }) => documentId)].reduce(
      (before, each) => removing.settled(before, each, placed),
      file,
    );
    return removing.carryOutCopies(removing.carryOut(settled, id, removal, withDependents), gone);
  });

export const removeStep = (id: string) => change((file) => edits.removeStep(file, id));

// Extrudes and revolves

/** The extrude, revolve or cut with this id. */
export const extrudeIn = (document: EcadDocument | undefined, id: string | undefined) =>
  document?.steps.find(
    (step): step is edits.FromSketch => edits.isFromSketch(step) && step.id === id,
  );

export const roundsIn = (document: EcadDocument | undefined, id: string | undefined) =>
  document?.steps.find(
    (step): step is Fillet | Chamfer =>
      (step.kind === "fillet" || step.kind === "chamfer") && step.id === id,
  );

export const loftIn = (document: EcadDocument | undefined, id: string | undefined) =>
  document?.steps.find((step): step is Loft => step.kind === "loft" && step.id === id);

export const shellIn = (document: EcadDocument | undefined, id: string | undefined) =>
  document?.steps.find((step): step is Shell => step.kind === "shell" && step.id === id);

export const threadIn = (document: EcadDocument | undefined, id: string | undefined) =>
  document?.steps.find((step): step is Thread => step.kind === "thread" && step.id === id);

export const arrayIn = (document: EcadDocument | undefined, id: string | undefined) =>
  document?.steps.find((step): step is ArrayStep => isArray(step) && step.id === id);

/** Saves an extrude, revolve, fillet, chamfer, shell or thread that was worked out, and shown, before. */
export const saveExtrude = (edit: (file: EcadFile) => EcadFile) => change(edit);

// Planes, axes, points and coordinate systems

export const markerIn = (document: EcadDocument | undefined, id: string | undefined) =>
  document?.steps.find((step): step is edits.Marker => edits.isMarker(step) && step.id === id);

/** Adds one to the document that is shown, and gives back its id. `kind` is the start of its name. */
export function addMarker(placing: edits.Placing, kind: string, part?: string) {
  const document = currentDocument();
  if (!document) return undefined;
  const name = nextName(document, kind);
  change((file) => edits.addMarker(file, document.id, { ...placing, name, part }));
  return currentDocument()?.steps.at(-1)?.id;
}

export const changeMarker = (id: string, place: edits.Marker["place"]) =>
  change((file) => edits.changeMarker(file, id, place));

// Joints

export const jointIn = (document: EcadDocument | undefined, id: string | undefined) =>
  document?.joints.find((joint) => joint.id === id);

/** Adds or changes a joint, with the parts where it puts them, as one step to undo. */
export const putJoint = (joint: Joint, places: Places) =>
  change((file) => {
    const id = currentDocument()?.id ?? "";
    const { placed = [] } = useServer.getState().solids ?? {};
    const there = removing.settled(file, id, placed);
    return edits.putJoint(edits.placeParts(there, places), id, joint);
  });

export const renameJoint = (id: string, typed: string, description?: string) =>
  change((file) => {
    const home = currentDocument()?.id ?? "";
    return edits.renameJoint(file, home, id, typed.trim(), description?.trim());
  });

export const rigidGroupIn = (document: EcadDocument | undefined, id: string | undefined) =>
  document?.rigid_groups?.find((group) => group.id === id);

/** What stays, and what is held together, goes by where the parts are, so that is written down too. */
const changeSettled = (edit: (file: EcadFile, documentId: string) => EcadFile) =>
  change((file) => {
    const id = currentDocument()?.id ?? "";
    const { placed = [] } = useServer.getState().solids ?? {};
    return edit(removing.settled(file, id, placed), id);
  });

/** Adds or changes a rigid group. Its parts stay as they are to each other now. */
export const putRigidGroup = (group: RigidGroup) =>
  changeSettled((file, id) => edits.putRigidGroup(file, id, group));

export const renameRigidGroup = (id: string, typed: string, description?: string) =>
  change((file) => {
    const home = currentDocument()?.id ?? "";
    return edits.renameRigidGroup(file, home, id, typed.trim(), description?.trim());
  });

export const setGrounded = (parts: string[], isOn: boolean) =>
  changeSettled((file, id) => edits.setGrounded(file, id, parts, isOn));

// Cameras

export const cameraIn = (document: EcadDocument | undefined, id: string | undefined) =>
  document?.cameras?.find((camera) => camera.id === id);

/** Gives back the new camera. */
function newCamera(edit: (file: EcadFile, documentId: string) => EcadFile): Camera | undefined {
  const before = new Set(currentDocument()?.cameras?.map(({ id }) => id));
  change((file) => edit(file, get().currentId));
  return currentDocument()?.cameras?.find(({ id }) => !before.has(id));
}

export const addCamera = (name: string, view: edits.CameraView) =>
  newCamera((file, home) => edits.addCamera(file, home, name, view));

export const duplicateCamera = (id: string) =>
  newCamera((file, home) => edits.duplicateCamera(file, home, id));

export const changeCamera = (id: string, view: edits.CameraView) =>
  change((file) => edits.changeCamera(file, get().currentId, id, view));

export const renameCamera = (id: string, typed: string) =>
  change((file) => edits.renameCamera(file, get().currentId, id, typed.trim()));

export const removeCamera = (id: string) =>
  change((file) => edits.removeCamera(file, get().currentId, id));

// Materials

/** Without one, a copy goes by its original again. */
export const setMaterial = (parts: string[], material: Material | undefined) =>
  change((file) => materials.putMaterial(file, parts, material));

/** Changes the file with something that makes a material, and gives back the id of that. */
function makeMaterial(make: (file: EcadFile) => [file: EcadFile, id: string]) {
  let made: string | undefined;
  change((file) => {
    const [next, id] = make(file);
    made = id;
    return next;
  });
  return made;
}

/** Makes a new one with default settings, and gives it to these parts. */
export const customMaterial = (parts: string[]) =>
  makeMaterial((file) => materials.customMaterial(file, parts));

/** Changes a material that someone made, for every part that has it. */
export const changeMaterial = (edit: (file: EcadFile) => EcadFile) => change(edit);

/** Gives these parts one that looks the same, but isn't shared with others. */
export const separateMaterial = (parts: string[], material: Material) =>
  makeMaterial((file) => materials.separateMaterial(file, parts, material));

export const renameMaterial = (material: Material, typed: string) =>
  change((file) => materials.renameMaterial(file, material, typed.trim()));

export const removeMaterial = (material: Material) =>
  change((file) => materials.removeMaterial(file, material));

/** Moves parts, as one step to undo. */
export const placeParts = (places: Places) => change((file) => edits.placeParts(file, places));

// Variables

const NONE: Variable[] = [];
const variablesOf = (file: EcadFile | null) => file?.variables ?? NONE;

export const useVariables = () => useServer(({ file }) => variablesOf(file));

export const nameProblem = (typed: string, current?: Variable) =>
  edits.nameProblem(variablesOf(openFile()), typed, current);

/** Names can change, so a row in a list needs something else to recognise its variable by. */
const rowKeys = new WeakMap<Variable, string>();
export function rowKey(variable: Variable) {
  const key = rowKeys.get(variable) ?? crypto.randomUUID();
  rowKeys.set(variable, key);
  return key;
}

/** Rows go on where they were after a change from outside, with anything half typed in them. */
function keepRowKeys(before: EcadFile, after: EcadFile) {
  const keys = new Map(before.variables.map((variable) => [variable.name, rowKey(variable)]));
  for (const variable of after.variables) {
    const key = keys.get(variable.name);
    keys.delete(variable.name);
    if (key && !rowKeys.has(variable)) rowKeys.set(variable, key);
  }
  // What is left was renamed, if something new is in the same place.
  before.variables.forEach(({ name }, index) => {
    const key = keys.get(name);
    const renamed = after.variables[index];
    if (key && renamed && !rowKeys.has(renamed)) rowKeys.set(renamed, key);
  });
}

export const addVariable = (variable: Variable) =>
  change((file) => edits.addVariable(file, variable));

export const changeVariable = (variable: Variable, next: Partial<Variable>) =>
  change((file) => {
    const changed = edits.changeVariable(file, variable, next);
    const now = changed.variables[edits.indexOfVariable(file.variables, variable)];
    if (now) rowKeys.set(now, rowKey(variable));
    return changed;
  });

/** Gives back how many sizes still need it. */
export function deleteVariable(variable: Variable) {
  change((file) => edits.removeVariable(file, variable));
  const file = openFile();
  return file ? edits.countMissing(file, variable.name) : 0;
}
