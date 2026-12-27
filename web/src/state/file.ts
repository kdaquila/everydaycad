import { create } from "zustand";

import type { EcadDocument, EcadFile, LeanPlace, PlaneStep, Sketch, Variable } from "@/format";
import { isSame } from "@/isSame";
import { useServer } from "@/server/store";

import * as edits from "./edits";

/*
 * The open file, and everything that can be done to it. The file itself is in `useServer`,
 * which saves it. This adds which document is shown, and the versions to undo and redo.
 */

/** One change: the whole file on the other side of it, and the document shown before and after. */
interface Step {
  file: EcadFile;
  from: string;
  to: string;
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
/** A file's name the way people see it. */
export const shortName = (name: string) => name.replace(/\.ecad\.json$/, "");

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

/** Whatever replaced the file from outside is one more step, so undo brings back the version before. */
useServer.subscribe((now, before) => {
  if (!now.file || now.file === before.file) return;
  if (!before.file || now.name !== before.name) {
    set({ currentId: now.file.documents[0]?.id ?? "", past: [], future: [] });
    return;
  }
  keepRowKeys(before.file, now.file);
  if (isOurs) return;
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
  set({ past: trim([...past, ...steps, { ...here, file: before.file }]), future: [] });
});

/** Show a version, and save it. */
function show(file: EcadFile, state: FileState) {
  const { change: save, dismissNotice } = useServer.getState();
  isOurs = true;
  save(file);
  isOurs = false;
  set(state);
  // By now it is old news that another program's version is showing.
  if (useServer.getState().notice?.kind === "replaced") dismissNotice();
}

/** Every change made here goes through this, so every change is saved and can be undone. */
function change(edit: (file: EcadFile) => EcadFile, currentId = get().currentId) {
  const file = openFile();
  const next = file && edit(file);
  if (!next || isSame(next, file)) return;
  const { past, currentId: from } = get();
  show(next, { currentId, past: [...past, { file, from, to: currentId }], future: [] });
}

export const canUndo = () => get().past.length > 0;
export const canRedo = () => get().future.length > 0;

export function undo() {
  const file = openFile();
  const { past, future } = get();
  const step = past.at(-1);
  if (!file || !step) return;
  show(step.file, {
    currentId: step.from,
    past: past.slice(0, -1),
    future: [{ ...step, file }, ...future],
  });
}

export function redo() {
  const file = openFile();
  const { past, future } = get();
  const [step, ...rest] = future;
  if (!file || !step) return;
  show(step.file, { currentId: step.to, past: [...past, { ...step, file }], future: rest });
}

// Files

/** What is wrong with a name for a new file, or nothing. */
export function fileNameProblem(typed: string) {
  const name = typed.trim();
  if (!name) return "Type a name.";
  if (/[<>:"/\\|?*]/.test(name)) return 'Leave out < > : " / \\ | ? and *.';
  if (name.startsWith(".")) return "Don't start with a dot.";
  // The open file may have been deleted, but it still has its name.
  const { files, name: open } = useServer.getState();
  const taken = [...(files ?? []), open ?? ""].map((file) => file.toLowerCase());
  if (taken.includes(`${shortName(name)}${ENDING}`.toLowerCase()))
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
  keepUnsaved();
  useServer.getState().open(name);
}

export function createFile(typed: string) {
  const name = shortName(typed.trim());
  keepUnsaved();
  useServer.getState().create(`${name}${ENDING}`, edits.newFile(name));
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

export const openDocument = (id: string) => set({ currentId: id });

export const whyNoFile = () => (openFile() ? undefined : "Open a file first.");
export const whyNoDocument = () =>
  whyNoFile() ?? (currentDocument() ? undefined : "Add a document first.");
export const whyNotDeleteDocument = () =>
  whyNoDocument() ??
  ((openFile()?.documents.length ?? 0) < 2 ? "A file needs at least one document." : undefined);

/** Makes a change that adds a document, and shows that one. */
function addAndOpen(edit: (file: EcadFile) => EcadFile) {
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

/** The first of "Sketch 1", "Sketch 2" and so on that no step has yet. */
function nextName(document: EcadDocument, kind: string) {
  const taken = new Set(document.steps.map((step) => step.name));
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

/** Changes a sketch. Call it once for each finished action, as each call is one step to undo. */
export const changeSketch = (id: string, edit: (sketch: Sketch, file: EcadFile) => Sketch) =>
  change((file) => edits.changeSketch(file, id, (sketch) => edit(sketch, file)));

export const putOn = (sketch: string, on: string) =>
  change((file) => edits.putOn(file, sketch, on));

export const removeStep = (id: string) => change((file) => edits.removeStep(file, id));

// Planes

export const planeIn = (document: EcadDocument | undefined, id: string | undefined) =>
  document?.steps.find((step): step is PlaneStep => step.kind === "plane" && step.id === id);

/** Adds a plane to the document that is shown, and gives back its id. */
export function addPlane(place: LeanPlace, part?: string) {
  const document = currentDocument();
  if (!document) return undefined;
  const name = nextName(document, "Plane");
  change((file) => edits.addPlane(file, document.id, { name, part, place }));
  return currentDocument()?.steps.at(-1)?.id;
}

export const changePlane = (id: string, place: LeanPlace) =>
  change((file) => edits.changePlane(file, id, place));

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
