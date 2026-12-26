import { create } from "zustand";

/*
 * A stand-in for the open file, kept in memory only. The real file will replace this store, so
 * nothing outside it should depend on how the contents are kept.
 */

export interface Document {
  id: string;
  name: string;
}

export interface Variable {
  id: string;
  name: string;
  /** A number in millimeters, or a formula. */
  value: string;
  note: string;
}

interface Contents {
  documents: Document[];
  currentId: string;
  variables: Variable[];
}

interface FileState extends Contents {
  name: string;
  past: Contents[];
  future: Contents[];
}

const newId = () => crypto.randomUUID();

export function emptyFile(): FileState {
  const first = { id: newId(), name: "Document 1" };
  return {
    name: "Untitled",
    documents: [first],
    currentId: first.id,
    variables: [],
    past: [],
    future: [],
  };
}

export const useFile = create<FileState>(emptyFile);
const { getState: get, setState: set } = useFile;

const contents = ({ documents, currentId, variables }: FileState): Contents => ({
  documents,
  currentId,
  variables,
});

/** Every change goes through here, so every change can be undone. */
function change(next: Partial<Contents>) {
  const file = get();
  set({ ...next, past: [...file.past, contents(file)], future: [] });
}

export function undo() {
  const file = get();
  const last = file.past.at(-1);
  if (last)
    set({ ...last, past: file.past.slice(0, -1), future: [contents(file), ...file.future] });
}

export function redo() {
  const file = get();
  const [next, ...future] = file.future;
  if (next) set({ ...next, past: [...file.past, contents(file)], future });
}

export const currentDocument = (file: FileState) =>
  file.documents.find((document) => document.id === file.currentId);

export const openDocument = (id: string) => set({ currentId: id });

export function newDocument() {
  const { documents } = get();
  const taken = new Set(documents.map((document) => document.name));
  let number = 1;
  while (taken.has(`Document ${number}`)) number++;
  const added = { id: newId(), name: `Document ${number}` };
  change({ documents: [...documents, added], currentId: added.id });
}

export function renameDocument(id: string, typed: string) {
  const name = typed.trim();
  const { documents } = get();
  if (!name || documents.some((document) => document.id === id && document.name === name)) return;
  change({
    documents: documents.map((document) => (document.id === id ? { ...document, name } : document)),
  });
}

export function duplicateDocument(id: string) {
  const { documents } = get();
  const copy = { id: newId(), name: "" };
  change({
    documents: documents.flatMap((document) =>
      document.id === id
        ? [document, { ...document, ...copy, name: `${document.name} copy` }]
        : [document],
    ),
    currentId: copy.id,
  });
}

export const whyNotDeleteDocument = () =>
  get().documents.length < 2 ? "A file needs at least one document." : undefined;

export function deleteDocument(id: string) {
  const file = get();
  if (whyNotDeleteDocument()) return;
  const index = file.documents.findIndex((document) => document.id === id);
  const documents = file.documents.filter((document) => document.id !== id);
  const neighbour = documents[Math.min(index, documents.length - 1)];
  change({
    documents,
    currentId: file.currentId === id && neighbour ? neighbour.id : file.currentId,
  });
}

/** What is wrong with a variable's name, or nothing. */
export function nameProblem(typed: string, ownId?: string) {
  const name = typed.trim();
  if (!name) return "Type a name.";
  if (!/^[a-z_]\w*$/i.test(name)) return "Use letters, digits and _, and don't start with a digit.";
  if (get().variables.some((variable) => variable.name === name && variable.id !== ownId))
    return `There's already a variable called ${name}.`;
  return undefined;
}

export const valueProblem = (typed: string) =>
  typed.trim() ? undefined : "Type a number or a formula.";

export function addVariable(variable: Omit<Variable, "id">) {
  change({ variables: [...get().variables, { ...variable, id: newId() }] });
}

export function changeVariable(id: string, next: Partial<Omit<Variable, "id">>) {
  const { variables } = get();
  const old = variables.find((variable) => variable.id === id);
  if (!old) return;
  const changed = { ...old, ...next };
  // Formulas that use a renamed variable follow it.
  const uses = new RegExp(`\\b${old.name}\\b`, "g");
  change({
    variables: variables.map((variable) => {
      const now = variable.id === id ? changed : variable;
      return { ...now, value: now.value.replace(uses, changed.name) };
    }),
  });
}

export function deleteVariable(id: string) {
  change({ variables: get().variables.filter((variable) => variable.id !== id) });
}
