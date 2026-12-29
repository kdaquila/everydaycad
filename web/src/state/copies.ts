import type { EcadDocument, EcadFile, Insert, Part } from "@/format";

import { combinedIn } from "./combining";

/*
 * Parts that are copies of a part in another document of the same file. `format.py` has the same
 * functions for the Python API. What is on a copy has the copy's own step in front of what the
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

/** Every document that this one can't be built without, by way of others too. */
export function allNeeded(file: EcadFile, document: EcadDocument): Set<EcadDocument> {
  const homes = homesOf(file);
  const found = new Set<EcadDocument>();
  const waiting = [document];
  for (let next = waiting.pop(); next; next = waiting.pop())
    for (const { original } of insertsOf(next)) {
      const home = homes.get(original);
      if (!home || found.has(home)) continue;
      found.add(home);
      waiting.push(home);
    }
  return found;
}

/** Why this document can't have a copy of a part of `home`, if it can't. */
export function whyNotFrom(file: EcadFile, document: EcadDocument, home: EcadDocument) {
  if (home.id === document.id)
    return `That part is in "${document.name}" itself. Insert a part from another document.`;
  const needs = (from: EcadDocument) =>
    [...allNeeded(file, from)].some(({ id }) => id === document.id);
  if (!needs(home)) return undefined;
  const homes = homesOf(file);
  const direct = new Set(insertsOf(home).map(({ original }) => homes.get(original)));
  if (![...direct].some((each) => each?.id === document.id)) {
    const between = file.documents.find((each) => direct.has(each) && needs(each))?.name;
    return (
      `"${home.name}" has a part from "${between}", which can't be built without ` +
      `"${document.name}". So "${document.name}" can't have a part from "${home.name}", as ` +
      "neither could be built first."
    );
  }
  return (
    `"${home.name}" already has a part from "${document.name}" in it. Two documents can't each ` +
    "have a part of the other, as neither could be built first."
  );
}

/** This name, or with a number after it if a part of the document has it already. */
export function freePartName({ parts }: EcadDocument, name: string) {
  const taken = new Set(parts.map((part) => part.name));
  let free = name;
  for (let number = 2; taken.has(free); number++) free = `${name} ${number}`;
  return free;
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
const MAKER = /(?<![a-z0-9/-])(?:[a-z0-9-]+\/)+/g;

/** The steps in front of each name in this one, with those of originals: `crank-2/crank-bar`. */
export const makersIn = (name: string) =>
  [...name.matchAll(MAKER)].map(([steps]) => steps.slice(0, -1));

/** Whether a name has something on a copy of a part in it. */
export const isOnCopy = (name: string) => makersIn(name).some((steps) => steps.includes("/"));

/**
 * All steps that made something in a document, in order, as they are called there: after the step of
 * a copy come those of the original.
 */
export function allSteps(
  file: EcadFile,
  document: EcadDocument,
  homes = homesOf(file),
  within: EcadDocument[] = [],
): string[] {
  return document.steps.flatMap((step) => {
    const home = step.kind === "insert" ? homes.get(step.original) : undefined;
    if (!home || home === document || within.includes(home)) return [step.id];
    const others = allSteps(file, home, homes, [...within, document]);
    return [step.id, ...others.map((id) => `${step.id}/${id}`)];
  });
}
