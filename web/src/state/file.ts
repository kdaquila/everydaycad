import { create } from "zustand";

import type { EcadDocument, EcadFile, Size, Variable } from "@/format";

/*
 * A stand-in for the open file, kept in memory only. The real file will replace this store, so
 * nothing outside it should depend on how the contents are kept.
 */

interface Contents extends Pick<EcadFile, "documents" | "variables"> {
  currentId: string;
}

interface FileState extends Contents {
  name: string;
  past: Contents[];
  future: Contents[];
}

/** A new document with a permanent id made from its name, the same way the engine does it. */
function makeDocument(name: string, others: EcadDocument[] = []): EcadDocument {
  const plain = name.normalize("NFKD").replace(/[^\p{ASCII}]/gu, "");
  const slug =
    plain
      .toLowerCase()
      .match(/[a-z\d]+/g)
      ?.join("-") ?? "item";
  const taken = new Set(others.map((document) => document.id));
  let id = slug;
  for (let number = 2; taken.has(id); number++) id = `${slug}-${number}`;
  return { id, name, parts: [], steps: [], joints: [] };
}

export function emptyFile(): FileState {
  const first = makeDocument("Document 1");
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

export const canUndo = (file = get()) => file.past.length > 0;
export const canRedo = (file = get()) => file.future.length > 0;
export const hasChanges = canUndo;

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
  const added = makeDocument(`Document ${number}`, documents);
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
  const index = documents.findIndex((document) => document.id === id);
  const original = documents[index];
  if (!original) return;
  // Only the name for now. Copying parts and steps means giving them new ids.
  const copy = makeDocument(`${original.name} copy`, documents);
  change({ documents: documents.toSpliced(index + 1, 0, copy), currentId: copy.id });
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

/** Words that formulas already use. `format.py` has the same list. */
const UNITS = ["mm", "cm", "m", "in", "deg"];
const FUNCTIONS = ["sqrt", "abs", "round", "floor", "ceil", "min", "max", "sin", "cos", "tan"];
const RESERVED = new Set([...UNITS, ...FUNCTIONS, "pi"]);

/** Finds variables in a formula. A number takes its unit along, so `3 m` isn't a variable. */
const FORMULA_PART = new RegExp(
  `(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?(?:\\s*(?:${UNITS.join("|")})\\b)?|([A-Za-z_]\\w*)\\b(?!\\s*\\()`,
  "g",
);

/** Plain numbers are kept as numbers, and anything else as a formula. */
export function toSize(typed: string): Size {
  const text = typed.trim();
  const number = Number(text);
  return text && Number.isFinite(number) ? number : text;
}

/** What is wrong with a variable's name, or nothing. `current` is the name it has now. */
export function nameProblem(typed: string, current?: string) {
  const name = typed.trim();
  if (!name) return "Type a name.";
  if (!/^[a-z_]\w*$/i.test(name)) return "Use letters, digits and _, and don't start with a digit.";
  if (RESERVED.has(name)) return "Formulas already use this name. Pick another.";
  if (name !== current && get().variables.some((variable) => variable.name === name))
    return `There's already a variable called ${name}.`;
  return undefined;
}

export const valueProblem = (typed: string) =>
  typed.trim() ? undefined : "Type a number or a formula.";

/** The file leaves out a note that says nothing. */
const tidy = ({ name, value, note }: Variable): Variable =>
  note ? { name, value, note } : { name, value };

export const addVariable = (variable: Variable) =>
  change({ variables: [...get().variables, tidy(variable)] });

/** Names can change, so a row in a list needs something else to recognise its variable by. */
const rowKeys = new WeakMap<Variable, string>();
export function rowKey(variable: Variable) {
  const key = rowKeys.get(variable) ?? crypto.randomUUID();
  rowKeys.set(variable, key);
  return key;
}

export function changeVariable(name: string, next: Partial<Variable>) {
  // Formulas that use a renamed variable follow it.
  const follow = (value: Size) =>
    typeof value === "number"
      ? value
      : value.replace(FORMULA_PART, (part, used) => (used === name ? (next.name ?? name) : part));
  change({
    variables: get().variables.map((variable) => {
      const now = variable.name === name ? { ...variable, ...next } : variable;
      const changed = tidy({ ...now, value: follow(now.value) });
      rowKeys.set(changed, rowKey(variable));
      return changed;
    }),
  });
}

export const deleteVariable = (name: string) =>
  change({ variables: get().variables.filter((variable) => variable.name !== name) });
