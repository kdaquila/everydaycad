import type { EcadDocument, EcadFile, Insert, Part, Step } from "@/format";

import { combinedIn, within } from "./combining";
import { builds } from "./repeating";

/*
 * Parts that are copies of another part of the same file, in this document or in another one.
 * `format.py` has the same functions for the Python API. What is on a copy has the copy's own step in front of what the
 * original calls it, such as `crank-2/crank-bar/top`.
 */

/** The document that each part is in. */
export const homesOf = ({ documents }: EcadFile) =>
  new Map(documents.flatMap((home) => home.parts.map(({ id }) => [id, home] as const)));

export const insertsOf = ({ steps }: EcadDocument): Insert[] =>
  steps.filter((step) => step.kind === "insert");

/** The step that makes this part a copy of another one, if it is one. */
export const insertOf = (document: EcadDocument | undefined, part: string | undefined) =>
  document && insertsOf(document).find((step) => step.part === part);

/** Bar and 2 for "Bar 2", and Bar and 1 for "Bar". */
export function splitName(name: string): [base: string, number: number] {
  const [, base, number] = /^(.*[^ ]) +([0-9]{1,6})$/s.exec(name) ?? [];
  return base === undefined ? [name, 1] : [base, Number(number)];
}

/** This name, or the next one after it if a part of the document has it already: Bar 2 for Bar, and
 * Bar 3 for Bar 2. */
export function freePartName({ parts }: EcadDocument, name: string) {
  const taken = new Set(parts.map((part) => part.name));
  if (!taken.has(name)) return name;
  const [base, own] = splitName(name);
  let number = own + 1;
  while (taken.has(`${base} ${number}`)) number++;
  return `${base} ${number}`;
}

/** These parts, with all copies of them, and copies of those. */
export function withCopies(file: EcadFile, parts: Iterable<string>): Set<string> {
  const found = new Set(parts);
  const inserts = file.documents.flatMap(insertsOf);
  for (let before = -1; before !== found.size;) {
    before = found.size;
    for (const { part, original } of inserts) if (found.has(original)) found.add(part);
  }
  return found;
}

/** The parts that come from a file, and all copies of them, in any document. Each with the kind of
 * file: `STEP`, `STL` or `OBJ`. */
export function importedIn(file: EcadFile): ReadonlyMap<string, string> {
  const found = new Map<string, string[]>();
  for (const step of file.documents.flatMap(({ steps }) => steps)) {
    if (step.kind !== "import" && step.kind !== "mesh") continue;
    const kind = step.file.slice(step.file.lastIndexOf(".") + 1).toUpperCase();
    found.set(kind, [...(found.get(kind) ?? []), step.part]);
  }
  return new Map(
    [...found].flatMap(([kind, parts]) =>
      [...withCopies(file, parts)].map((part) => [part, kind] as const),
    ),
  );
}

const knownMeshes = new WeakMap<EcadFile, ReadonlySet<string>>();

/** The parts that are meshes, with only triangles, and all copies of them, in any document. */
export function meshesIn(file: EcadFile): ReadonlySet<string> {
  const known = knownMeshes.get(file);
  if (known) return known;
  const own = file.documents.flatMap(({ steps }) =>
    steps.flatMap((step) => (step.kind === "mesh" ? [step.part] : [])),
  );
  const found = withCopies(file, own);
  knownMeshes.set(file, found);
  return found;
}

/**
 * What every copy of a part has in front of what this step of the original made, with the document
 * that the copy is in.
 */
export function calledOnCopies(file: EcadFile, part: string, step: string) {
  const found: { document: EcadDocument; called: string }[] = [];
  const waiting = [{ original: part, called: step }];
  const done = new Set([part]);
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    for (const document of file.documents) {
      for (const by of document.steps) {
        if (!combinedIn(by).includes(next.original) || by.part === undefined) continue;
        if (done.has(by.part)) continue;
        done.add(by.part); // It has those faces from there on.
        waiting.push({ original: by.part, called: next.called });
      }
    }
    for (const document of file.documents)
      for (const insert of insertsOf(document)) {
        if (insert.original !== next.original) continue;
        const called = `${insert.id}/${next.called}`;
        found.push({ document, called });
        if (done.has(insert.part)) continue;
        done.add(insert.part);
        waiting.push({ original: insert.part, called });
      }
  }
  return found;
}

/** The first step in front of each name. */
const FIRST = /(?<![a-z0-9/-])[a-z0-9-]+(?=\/)/g;
const OF_COPY = /(?<![a-z0-9/-])[a-z0-9-]+\//g;

/** The material and color to show a part in. A copy looks like its original, as far as it has
 * nothing of its own. `dressed` in Python is the same. */
export function dressed(
  file: EcadFile | null | undefined,
  document: EcadDocument,
  part: Part,
  seen: string[] = [],
): Pick<Part, "material" | "color"> {
  const { material, color } = part;
  const original = insertOf(document, part.id)?.original;
  // With a material of its own, the color of the original would be a wrong one.
  if (!file || material || original === undefined || seen.includes(original))
    return { material, color };
  const home = homesOf(file).get(original);
  const like = home?.parts.find(({ id }) => id === original);
  if (!home || !like) return { material, color };
  const look = dressed(file, home, like, [...seen, part.id]);
  return { material: look.material, color: color ?? look.color };
}

/**
 * The original that a name on a copy goes back to: its document, and what it is called there. A name
 * that isn't on a copy stays as it is.
 */
export function onOriginal(
  file: EcadFile | null | undefined,
  document: EcadDocument | undefined,
  name: string,
): { document: EcadDocument | undefined; name: string } {
  let at = { document, name };
  const homes = file && homesOf(file);
  // Each turn takes one step off the name, so this ends.
  for (;;) {
    const [step, ...others] = new Set([...at.name.matchAll(FIRST)].map(([id]) => id));
    if (others.length) return at; // Something of its own is in it too.
    const insert = at.document && insertsOf(at.document).find(({ id }) => id === step);
    const home = insert && homes?.get(insert.original);
    if (!home) return at;
    at = { document: home, name: at.name.replace(OF_COPY, "") };
  }
}

/** Every step in front of a name, as in `crank-2/crank-bar/`. */
export const MAKER = /(?<![a-z0-9/-])(?:[a-z0-9-]+\/)+/g;

/** The steps in front of each name in this one, with those of originals: `crank-2/crank-bar`. */
export const makersIn = (name: string) =>
  [...name.matchAll(MAKER)].map(([steps]) => steps.slice(0, -1));

/** Whether a name has something on a copy of a part in it. */
export const isOnCopy = (name: string) => makersIn(name).some((steps) => steps.includes("/"));

/**
 * All steps that made something in a document, in order, as they are called there: after the step of
 * a copy come those of the original.
 */
export function allSteps(file: EcadFile, document: EcadDocument, homes = homesOf(file)): string[] {
  const pieces = new Map<EcadDocument, ReturnType<typeof within>>();
  const known = new Map<string, string[]>();
  const named = (steps: Step[], copied: string[]): string[] =>
    steps.flatMap((step) =>
      step.kind === "insert"
        ? [step.id, ...behind(step.original, copied).map((id) => `${step.id}/${id}`)]
        : [step.id],
    );
  /** The steps that made a part, as they are called there. */
  function behind(original: string, copied: string[]): string[] {
    const home = homes.get(original);
    if (!home || copied.includes(original)) return [];
    const before = known.get(original);
    if (before) return before;
    if (!pieces.has(home)) pieces.set(home, within(home));
    const parts = pieces.get(home)!.get(original);
    const own = home.steps.filter((step) => builds(step) && parts?.has(step.part ?? ""));
    const found = named(own, [...copied, original]);
    known.set(original, found);
    return found;
  }
  return named(document.steps, []);
}
