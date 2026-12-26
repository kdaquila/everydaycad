import { create } from "zustand";

import type { EcadFile, Variable } from "@/format";
import { useServer } from "@/server/store";

import * as edits from "./edits";

/*
 * The open file, and everything that can be done to it. The file itself is in `useServer`,
 * which saves it. This adds which document is shown, and the versions to undo and redo.
 */

/** A version of the whole file, and the document that was shown. */
interface Version {
  file: EcadFile;
  currentId: string;
}

interface FileState {
  currentId: string;
  past: Version[];
  future: Version[];
}

export const useFile = create<FileState>(() => ({ currentId: "", past: [], future: [] }));
const { getState: get, setState: set } = useFile;

export const openFile = () => useServer.getState().file;

const ENDING = ".ecad.json";
/** A file's name the way people see it. */
export const shortName = (name: string) => name.replace(/\.ecad\.json$/, "");

// Undo and redo

/** Whatever replaced the file from outside is one more version, so undo brings back the one before. */
useServer.subscribe((now, before) => {
  if (!now.file || now.file === before.file) return;
  if (!before.file || now.name !== before.name) {
    set({ currentId: now.file.documents[0]?.id ?? "", past: [], future: [] });
    return;
  }
  keepRowKeys(before.file, now.file);
  const { currentId, past, future } = get();
  const last = { file: before.file, currentId };
  // Nobody here chose to give up what could be redone, so that stays in the history too.
  const undone = future.length ? [last, ...future] : [];
  set({ past: [...past, ...undone, last], future: [] });
});

/** Show a version, and save it. */
function show({ file, currentId }: Version, past: Version[], future: Version[]) {
  useServer.getState().change(file);
  set({ currentId, past, future });
}

/** Every change made here goes through this, so every change is saved and can be undone. */
function change(edit: (file: EcadFile) => EcadFile, currentId = get().currentId) {
  const file = openFile();
  const next = file && edit(file);
  if (!next || next === file) return;
  const { past, currentId: before } = get();
  show({ file: next, currentId }, [...past, { file, currentId: before }], []);
}

export const canUndo = () => get().past.length > 0;
export const canRedo = () => get().future.length > 0;

export function undo() {
  const file = openFile();
  const { currentId, past, future } = get();
  const last = past.at(-1);
  if (file && last) show(last, past.slice(0, -1), [{ file, currentId }, ...future]);
  forgetReplaced();
}

export function redo() {
  const file = openFile();
  const { currentId, past, future } = get();
  const [next, ...rest] = future;
  if (file && next) show(next, [...past, { file, currentId }], rest);
  forgetReplaced();
}

/** The news that another program's version is showing is old once you go to another version. */
function forgetReplaced() {
  const { notice, dismissNotice } = useServer.getState();
  if (notice?.kind === "replaced") dismissNotice();
}

// Files

/** What is wrong with a name for a new file, or nothing. */
export function fileNameProblem(typed: string) {
  const name = typed.trim();
  if (!name) return "Type a name.";
  if (/[<>:"/\\|?*]/.test(name)) return 'Leave out < > : " / \\ | ? and *.';
  if (name.startsWith(".")) return "Don't start with a dot.";
  const taken = useServer.getState().files.map((file) => file.toLowerCase());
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
}

export const addVariable = (variable: Variable) =>
  change((file) => edits.addVariable(file, variable));

export const changeVariable = (variable: Variable, next: Partial<Variable>) =>
  change((file) => {
    const changed = edits.changeVariable(file, variable, next);
    const now = changed.variables[file.variables.indexOf(variable)];
    if (now) rowKeys.set(now, rowKey(variable));
    return changed;
  });

export const deleteVariable = (variable: Variable) =>
  change((file) => edits.removeVariable(file, variable));
