import { create } from "zustand";

import { useArray } from "@/array/state";
import { useBlend } from "@/blend/state";
import { useCombine } from "@/combining/state";
import { useDuplicate } from "@/duplicating/state";
import { useExtrude } from "@/extrude/state";
import type { EcadDocument, EcadFile } from "@/format";
import { useGrouping } from "@/grouping/state";
import { useHole } from "@/hole/state";
import { useJoint } from "@/joint/state";
import { useLoft } from "@/loft/state";
import { useMirroring } from "@/mirror/state";
import { usePlane } from "@/plane/state";
import { useQuick } from "@/quick/state";
import { useShell } from "@/shell/state";
import { useThread } from "@/thread/state";
import { useSketch } from "@/sketch/state";
import { homeOf } from "@/state/belonging";
import { homesOf, insertOf } from "@/state/copies";
import { PARTS, STEPS, stepsNamedIn, textsIn } from "@/state/edits";
import { builds, isArrayCopy } from "@/state/repeating";

import { type Picked, useSelection } from "./selection";

/*
 * While something is being made, every part is where it was drawn. A copy of a part is then right
 * inside its original, where nobody could tell which of them a click is on. So the view has only one of
 * them then: the one that is being worked on, or else the one that is selected, such as by a click in
 * the list. If that is none of them, it is the original.
 */

/** Steps and parts that these things have to do with, in one text, so that a store can compare it. */
const idsIn = (thing: object | undefined) =>
  thing
    ? [
        ...new Set(
          textsIn(thing).flatMap(({ text, field }) =>
            text.includes("/")
              ? stepsNamedIn(text).map((id) => `step ${id}`)
              : PARTS.has(field)
                ? [`part ${text}`]
                : // Anything else is a choice such as "cut", which can be the id of a step as well.
                  field === "id" || STEPS.has(field)
                  ? [`step ${text}`]
                  : [],
          ),
        ),
      ].join("\n")
    : "";

const STORES = [
  usePlane,
  useExtrude,
  useBlend,
  useArray,
  useMirroring,
  useLoft,
  useShell,
  useThread,
  useHole,
  useQuick,
  useCombine,
] as const;

/** A joint has an id of its own, which can be that of a step too. So only what it is on counts. */
const joined = (draft: { sides: object } | undefined) => idsIn(draft && { sides: draft.sides });

/** For a rigid group and for copies, those are the parts that are selected. */
const taken = (draft: { parts: string[] } | undefined) => idsIn(draft && { parts: draft.parts });

const together = (ids: string[]) => ids.filter(Boolean).join("\n");

/** The parts that are selected, or that something is selected on. */
const picked = (selected: Picked[]) =>
  [...new Set(selected.flatMap(({ part }) => (part ? [`picked ${part}`] : [])))].join("\n");

/** What was selected when the tool opened. `leftOn.ts` keeps this. */
export const useLeftOn = create<{ selected: Picked[] }>(() => ({ selected: [] }));

/** What the open tool is about, and what is selected. */
export const atWork = () =>
  together([
    idsIn({ sketch: useSketch.getState().open?.id }),
    ...STORES.map((store) => idsIn(store.getState().draft)),
    joined(useJoint.getState().draft),
    taken(useGrouping.getState().draft),
    taken(useDuplicate.getState().draft),
    picked(useSelection.getState().selected),
    picked(useLeftOn.getState().selected),
  ]);

export function useAtWork() {
  return together([
    useSketch(({ open }) => idsIn({ sketch: open?.id })),
    usePlane(({ draft }) => idsIn(draft)),
    useExtrude(({ draft }) => idsIn(draft)),
    useBlend(({ draft }) => idsIn(draft)),
    useArray(({ draft }) => idsIn(draft)),
    useMirroring(({ draft }) => idsIn(draft)),
    useLoft(({ draft }) => idsIn(draft)),
    useShell(({ draft }) => idsIn(draft)),
    useThread(({ draft }) => idsIn(draft)),
    useHole(({ draft }) => idsIn(draft)),
    useQuick(({ draft }) => idsIn(draft)),
    useCombine(({ draft }) => idsIn(draft)),
    useJoint(({ draft }) => joined(draft)),
    useGrouping(({ draft }) => taken(draft)),
    useDuplicate(({ draft }) => taken(draft)),
    useSelection(({ selected }) => picked(selected)),
    useLeftOn(({ selected }) => picked(selected)),
  ]);
}

/** The parts that those have to do with, also by way of a sketch that is on one. */
export function partsAt(document: EcadDocument, work: string) {
  const { steps } = document;
  const ids = new Set(work.split("\n"));
  const parts = new Set(
    [...ids].flatMap((id) => (id.startsWith("part ") ? [id.slice("part ".length)] : [])),
  );
  const own = steps.filter(({ id }) => ids.has(`step ${id}`));
  const named = new Set(
    own.flatMap((step) =>
      textsIn(step).flatMap(({ text }) => (text.includes("/") ? stepsNamedIn(text) : [])),
    ),
  );
  for (const step of steps) {
    const isIt = ids.has(`step ${step.id}`) || named.has(step.id);
    const part = isIt ? homeOf(step, document) : undefined;
    if (part !== undefined) parts.add(part);
  }
  return parts;
}

/** Which of these parts to leave out of the view while all are where they were drawn. */
export function hiddenTwins(
  file: EcadFile,
  document: EcadDocument,
  shown: string[],
  work: string,
): ReadonlySet<string> {
  const hidden = new Set<string>();
  if (!document.steps.some(({ kind }) => kind === "insert")) return hidden;
  const homes = homesOf(file);
  const isBuiltOn = (part: string) =>
    document.steps.some((step) => step.part === part && builds(step) && step.kind !== "insert");
  /** The part at the start of the line. A mirror image is somewhere else than its original, but copies
   * of it are inside each other. */
  const firstOf = (part: string) => {
    let [first, flips] = [part, ""];
    for (const seen = new Set<string>(); !seen.has(first);) {
      seen.add(first);
      const insert = insertOf(homes.get(first), first);
      if (insert?.across !== undefined) flips += ` across ${insert.across}`;
      first = insert?.original ?? first;
    }
    return first + flips;
  };
  const families = new Map<string, string[]>();
  // The copies in an array are next to each other, also where they were drawn.
  const inArrays = new Set(document.steps.flatMap((it) => (isArrayCopy(it) ? [it.part] : [])));
  for (const id of shown) {
    if (inArrays.has(id)) continue;
    const first = firstOf(id);
    families.set(first, [...(families.get(first) ?? []), id]);
  }
  const busy = partsAt(document, work);
  const lines = new Set(work.split("\n"));
  for (const [original, family] of families) {
    const atWorkOn = family.filter((id) => busy.has(id));
    const wanted = atWorkOn.length ? atWorkOn : family.filter((id) => lines.has(`picked ${id}`));
    // Without the original in the view, the first of the copies stands for it.
    const first = family.includes(original) ? original : family[0];
    for (const id of family)
      if (wanted.length ? !wanted.includes(id) : id !== first && !isBuiltOn(id)) hidden.add(id);
  }
  return hidden;
}
