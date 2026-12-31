import type { EcadDocument, EcadFile } from "@/format";
import { isSame } from "@/isSame";
import { changeIds, type NewId, newIdOf } from "@/state/edits";
import { currentDocument, openFile, useCurrentDocument } from "@/state/file";
import { isArrayCopy, isOfParts } from "@/state/repeating";
import { useServer } from "@/server/store";

/*
 * What a tool made that is still open. Its panel can go on to change anything, such as making a new part
 * instead of a cut. So every change makes the new things again, from the file as it is without them,
 * and puts them in the place of the old ones.
 *
 * Everything else that happens to the file meanwhile stays: other changes, and also a name, a material
 * or a place that the new things were given outside of the panel.
 */

export interface Made {
  /** The file without it. */
  base: EcadFile;
  /** The file with it, as the tool made it. */
  result: EcadFile;
  /** The same, as it was saved: with what else had changed about it. */
  saved: EcadFile;
  /** The id of the step, joint or group that the panel is about. */
  id: string;
}

/** The lists of a document that a tool can add to. */
const LISTS = ["parts", "steps", "joints", "rigid_groups"] as const;
type List = (typeof LISTS)[number];
interface Item {
  id: string;
  kind?: string;
}

/** What people change about something without its panel. */
const LOOKS = ["name", "description", "group", "material", "place", "grounded"];

const itemsOf = (document: EcadDocument | undefined, list: List): Item[] => document?.[list] ?? [];

const documentIn = (file: EcadFile, id: string) =>
  file.documents.find((document) => document.id === id);

const withLists = (document: EcadDocument, lists: Partial<Record<List, Item[]>>): EcadDocument => {
  const changed = LISTS.filter((list) => {
    const [now, next] = [itemsOf(document, list), lists[list] ?? []];
    return now.length !== next.length || now.some((item, index) => item !== next[index]);
  });
  if (!changed.length) return document;
  return { ...document, ...Object.fromEntries(changed.map((list) => [list, lists[list]])) };
};

const eachList = (make: (list: List) => Item[]) =>
  Object.fromEntries(LISTS.map((list) => [list, make(list)]));

/** The things of a list that aren't in the other version. */
function added(before: EcadDocument | undefined, after: EcadDocument | undefined, list: List) {
  const known = new Set(itemsOf(before, list).map(({ id }) => id));
  return itemsOf(after, list).filter(({ id }) => !known.has(id));
}

const withoutLooks = (item: Item) =>
  Object.fromEntries(Object.entries(item).filter(([field]) => !LOOKS.includes(field)));

const byId = (items: Item[]) => new Map(items.map((item) => [item.id, item]));

/** The file as it would be if the tool had never made anything. */
export function takeOut(file: EcadFile, { base, result, saved }: Omit<Made, "id">): EcadFile {
  if (file === saved) return base;
  const documents = file.documents.map((document) => {
    const [was, made] = [documentIn(base, document.id), documentIn(result, document.id)];
    if (!was || !made) return document;
    return withLists(
      document,
      eachList((list) => {
        const [before, after] = [byId(itemsOf(was, list)), byId(itemsOf(made, list))];
        return itemsOf(document, list).flatMap((item) => {
          const [old, now] = [before.get(item.id), after.get(item.id)];
          if (!now) return [item];
          if (!old) return [];
          // Something that the tool changed on the way, such as the part that a sketch is of.
          return [!isSame(old, now) && isSame(item, now) ? old : item];
        });
      }),
    );
  });
  const next = { ...file, documents };
  return isSame(next, base) ? base : next;
}

/** Gives new things the ids of those that they take the place of, in the order they were made. */
function withOldIds(next: EcadFile, base: EcadFile, last: Omit<Made, "id">): EcadFile {
  const ids: NewId[] = [];
  for (const document of next.documents) {
    const [before, was] = [last.base, last.result].map((file) => documentIn(file, document.id));
    for (const list of LISTS) {
      const old = added(before, was, list);
      for (const item of added(documentIn(base, document.id), document, list)) {
        const index = old.findIndex(({ kind }) => kind === item.kind);
        const [same] = index < 0 ? [] : old.splice(index, 1);
        if (same && same.id !== item.id)
          ids.push({ where: ["documents", document.id, list, item.id], id: same.id });
      }
    }
  }
  return ids.length ? changeIds(next, ids) : next;
}

/**
 * With the copies of whole parts that an array had made already. The engine takes out those that are
 * too many, and the others keep their names and looks.
 */
function withCopies(next: EcadFile, { result }: Omit<Made, "id">): EcadFile {
  const documents = next.documents.map((document) => {
    const was = documentIn(result, document.id);
    const arrays = new Set(document.steps.filter(isOfParts).map(({ id }) => id));
    const there = new Set(document.steps.map(({ id }) => id));
    const copies = (was?.steps ?? [])
      .filter(isArrayCopy)
      .filter(({ id, array }) => arrays.has(array) && !there.has(id));
    if (!copies.length) return document;
    const theirs = new Set(copies.map(({ part }) => part));
    const parts = was!.parts.filter(({ id }) => theirs.has(id));
    return {
      ...document,
      parts: [...document.parts, ...parts],
      steps: [...document.steps, ...copies],
    };
  });
  return { ...next, documents };
}

/**
 * Puts what a tool makes now in the place of what it made before. `made` is from the file without it, and
 * `file` is the open one.
 */
export function putBack(
  made: EcadFile,
  file: EcadFile,
  base: EcadFile,
  last: Omit<Made, "id">,
): Omit<Made, "id"> {
  const result = withCopies(withOldIds(made, base, last), last);
  const documents = result.documents.map((document) => {
    const [now, was, before] = [file, last.result, base].map((it) => documentIn(it, document.id));
    return withLists(
      document,
      eachList((list) => {
        const old = byId(itemsOf(was, list));
        const current = itemsOf(now, list);
        const news = new Set(added(before, document, list).map(({ id }) => id));
        const items = new Map(
          itemsOf(document, list).map((item) => {
            const [one, other] = [old.get(item.id), current.find(({ id }) => id === item.id)];
            const isNew = news.has(item.id) && one && other;
            return [item.id, isNew ? withLooks(item, one, other) : item];
          }),
        );
        const inPlace = current.flatMap(({ id }) => items.get(id) ?? []);
        const there = new Set(inPlace.map(({ id }) => id));
        return [...inPlace, ...[...items.values()].filter(({ id }) => !there.has(id))];
      }),
    );
  });
  return { base, result, saved: { ...result, documents } };
}

/** With what was changed about its looks since it was made. */
function withLooks(item: Item, was: Item, now: Item): Item {
  const next = new Map(Object.entries(item));
  const [before, after] = [new Map(Object.entries(was)), new Map(Object.entries(now))];
  for (const field of LOOKS) {
    if (isSame(before.get(field), after.get(field))) continue;
    if (after.has(field)) next.set(field, after.get(field));
    else next.delete(field);
  }
  return { ...Object.fromEntries(next), id: item.id };
}

/** Whether someone else changed or removed what was made. Another name or material doesn't count. */
export const isTampered = (file: EcadFile, { base, result }: Made) =>
  result.documents.some((document) =>
    LISTS.some((list) => {
      const now = byId(itemsOf(documentIn(file, document.id), list));
      return added(documentIn(base, document.id), document, list).some((item) => {
        const there = now.get(item.id);
        return !there || !isSame(withoutLooks(there), withoutLooks(item));
      });
    }),
  );

// What the open panel made

let made: Made | undefined;
let known: { file: EcadFile; made: Made; base: EcadFile } | undefined;

export const madeNow = () => made;
export const setMade = (next: Made | undefined) => {
  made = next;
};

/** A version of the file without what the open panel made. */
function without(file: EcadFile): EcadFile {
  if (!made) return file;
  if (known?.file !== file || known.made !== made)
    known = { file, made, base: takeOut(file, made) };
  return known.base;
}

/** The open file, without what the open panel made. A new step is worked out from this one. */
export function baseFile() {
  const file = openFile();
  return file && without(file);
}

const baseOf = (document: EcadDocument | undefined, file: EcadFile | null) =>
  document && file && made ? documentIn(without(file), document.id) : document;

/** The same for the document that is shown. */
export const baseDocument = () => baseOf(currentDocument(), openFile());

export function useBaseDocument() {
  const file = useServer((state) => state.file);
  return baseOf(useCurrentDocument(), file);
}

/** What the file is with something that was made from `baseFile()`, and the id that a step has there. */
export function withMade<Next extends { file: EcadFile; step?: string }>(next: Next): Next {
  const [file, base] = [openFile(), baseFile()];
  if (!made || !file || !base) return next;
  const { result, saved } = putBack(next.file, file, base, made);
  plain.set(saved, result);
  return { ...next, file: saved, ...(next.step && { step: stepNow(next, saved) }) };
}

/** What `withMade` gave back, as the tool made it. */
const plain = new WeakMap<EcadFile, EcadFile>();

/** The same change to what `withMade` gave back and to what the tool made, as from the engine. */
export function changeMade(file: EcadFile, change: (file: EcadFile) => EcadFile) {
  const next = change(file);
  const as = plain.get(file);
  if (as) plain.set(next, change(as));
  return next;
}

/** Keeps in mind what the open panel is about to save. `next` is from `withMade`, and `saved` holds the same. */
export function noteMade(next: EcadFile, saved: EcadFile, id: string) {
  const base = baseFile();
  if (base) made = { base, result: plain.get(next) ?? next, saved, id };
}

function idNow(ids: NewId[], { result, id }: Made) {
  for (const document of result.documents)
    for (const list of LISTS)
      if (itemsOf(document, list).some((item) => item.id === id))
        return newIdOf(ids, "documents", document.id, list, id);
  return id;
}

/** Something else can have used the same ids meanwhile. Then what was made here gets other ids. */
export function followMadeIds(ids: NewId[], saved: EcadFile) {
  if (!made) return;
  const [base, result] = [made.base, made.result].map((file) => changeIds(file, ids));
  made = { base: base!, result: result!, saved, id: idNow(ids, made) };
}

/** Steps keep their order, so the new one is found by its place among the new ones. */
function stepNow({ file, step }: { file: EcadFile; step?: string }, result: EcadFile) {
  const base = baseFile();
  for (const document of base ? file.documents : []) {
    const was = documentIn(base!, document.id);
    const index = added(was, document, "steps").findIndex(({ id }) => id === step);
    if (index < 0) continue;
    if (documentIn(result, document.id)?.steps.some(({ id }) => id === step)) return step;
    return added(was, documentIn(result, document.id), "steps")[index]?.id;
  }
  return step;
}

/**
 * What there is to look at while a panel holds something that can't be: the file, with what was saved
 * last. `id` is what the panel changes, if that was there already.
 */
export function lastSaved(id: string | undefined) {
  const [file, step] = [openFile(), id ?? made?.id];
  return file && step ? { file, step } : undefined;
}
