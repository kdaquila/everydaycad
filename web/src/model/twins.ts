import { useBlend } from "@/blend/state";
import { useExtrude } from "@/extrude/state";
import type { EcadDocument, EcadFile } from "@/format";
import { useHole } from "@/hole/state";
import { useLoft } from "@/loft/state";
import { usePlane } from "@/plane/state";
import { useQuick } from "@/quick/state";
import { useShell } from "@/shell/state";
import { useSketch } from "@/sketch/state";
import { homesOf, insertOf } from "@/state/copies";
import { PARTS, stepsNamedIn, textsIn } from "@/state/edits";
import { builds } from "@/state/removing";

/*
 * While something is being made, every part is where it was drawn. A copy of a part is then right
 * inside its original, where nobody could tell which of them a click is on. So the view has only one of
 * them then: the one that is being worked on, or the original as long as that is neither.
 */

/** Steps and parts that these things have to do with, in one text, so that a store can compare it. */
const idsIn = (thing: object | undefined) =>
  thing
    ? [
        ...new Set(
          textsIn(thing).flatMap(({ text, field }) =>
            text.includes("/")
              ? stepsNamedIn(text).map((id) => `step ${id}`)
              : [`${PARTS.has(field) ? "part" : "step"} ${text}`],
          ),
        ),
      ].join("\n")
    : "";

const STORES = [usePlane, useExtrude, useBlend, useLoft, useShell, useHole, useQuick] as const;

const together = (ids: string[]) => ids.filter(Boolean).join("\n");

/** What the open tool is about. */
export const atWork = () =>
  together([
    idsIn({ sketch: useSketch.getState().open?.id }),
    ...STORES.map((store) => idsIn(store.getState().draft)),
  ]);

export function useAtWork() {
  return together([
    useSketch(({ open }) => idsIn({ sketch: open?.id })),
    usePlane(({ draft }) => idsIn(draft)),
    useExtrude(({ draft }) => idsIn(draft)),
    useBlend(({ draft }) => idsIn(draft)),
    useLoft(({ draft }) => idsIn(draft)),
    useShell(({ draft }) => idsIn(draft)),
    useHole(({ draft }) => idsIn(draft)),
    useQuick(({ draft }) => idsIn(draft)),
  ]);
}

/** The parts that those have to do with, also by way of a sketch that is on one. */
function partsAt({ steps }: EcadDocument, work: string) {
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
  for (const { id, part } of steps)
    if (part !== undefined && (ids.has(`step ${id}`) || named.has(id))) parts.add(part);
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
  /** The part at the start of the line. */
  const firstOf = (part: string) => {
    let first = part;
    for (const seen = new Set<string>(); !seen.has(first);) {
      seen.add(first);
      first = insertOf(homes.get(first), first)?.original ?? first;
    }
    return first;
  };
  const families = new Map<string, string[]>();
  for (const id of shown) {
    const first = firstOf(id);
    families.set(first, [...(families.get(first) ?? []), id]);
  }
  const busy = partsAt(document, work);
  for (const [original, family] of families) {
    const isBusy = family.some((id) => busy.has(id));
    // Without the original in the view, the first of the copies stands for it.
    const first = family.includes(original) ? original : family[0];
    for (const id of family)
      if (isBusy ? !busy.has(id) : id !== first && !isBuiltOn(id)) hidden.add(id);
  }
  return hidden;
}
