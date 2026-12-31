import { useMemo } from "react";

import type { EcadDocument } from "@/format";
import { atWork, partsAt, useAtWork } from "@/model/twins";
import { usedUp, wholeOf } from "@/state/combining";
import { currentDocument, useCurrentDocument } from "@/state/file";

import { type Eye, useHiding } from "./state";

/*
 * What to leave out of the view right now. A part that the open tool or sketch works on always
 * shows, or you couldn't see what you do. It is hidden again once that is finished.
 */

/** The parts that this work is about, and what they are pieces of. */
const worked = (document: EcadDocument, work: string) =>
  [...partsAt(document, work)].flatMap((id) => [id, wholeOf(document, id)]);

/** The parts that the open tool or sketch works on. */
export function partsAtWork() {
  const document = currentDocument();
  return new Set(document ? worked(document, atWork()) : []);
}

/** What a combine used up is a piece of another part, so it is hidden when that one is. */
export function withPieces(
  hidden: ReadonlySet<string>,
  document: EcadDocument | undefined,
): ReadonlySet<string> {
  const used = document && usedUp(document);
  if (!document || !hidden.size || !used?.size) return hidden;
  const wholes = [...hidden].filter((id) => !used.has(id));
  const pieces = [...used.keys()].filter((id) => hidden.has(wholeOf(document, id)));
  return new Set([...wholes, ...pieces]);
}

function without(
  chosen: ReadonlySet<string>,
  document: EcadDocument | undefined,
  work: string,
): ReadonlySet<string> {
  const hidden = withPieces(chosen, document);
  if (!hidden.size || !document) return hidden;
  const shown = worked(document, work).filter((id) => hidden.has(id));
  return shown.length ? new Set([...hidden].filter((id) => !shown.includes(id))) : hidden;
}

export function hiddenNow() {
  const { hidden } = useHiding.getState();
  return hidden.size ? without(hidden, currentDocument(), atWork()) : hidden;
}

export function useHidden() {
  const hidden = useHiding((state) => state.hidden);
  const document = useCurrentDocument();
  const work = useAtWork();
  return useMemo(() => without(hidden, document, work), [hidden, document, work]);
}

/** What was hidden or shown by its eye, in the open document. */
export interface HidingNow {
  /** The parts that are out of the view. */
  hidden: ReadonlySet<string>;
  /** What else someone hid or showed, by the id of the step, or the name of something of the origin. */
  eyes: ReadonlyMap<string, Eye>;
}

const NONE: ReadonlyMap<string, Eye> = new Map();

/** Those of this document and of the origin. */
export function eyesIn(eyes: ReadonlyMap<string, Eye>, documentId: string | undefined) {
  if (!eyes.size) return NONE;
  return new Map(
    [...eyes].flatMap(([key, eye]) => {
      const [document, step] = key.split("/");
      if (step === undefined) return [[key, eye] as const];
      return document === documentId ? [[step, eye] as const] : [];
    }),
  );
}

export const hidingNow = (): HidingNow => ({
  hidden: hiddenNow(),
  eyes: eyesIn(useHiding.getState().eyes, currentDocument()?.id),
});

export function useHidingNow(): HidingNow {
  const hidden = useHidden();
  const all = useHiding((state) => state.eyes);
  const id = useCurrentDocument()?.id;
  return useMemo(() => ({ hidden, eyes: eyesIn(all, id) }), [hidden, all, id]);
}

/**
 * Without what someone hid, by its own eye or by that of its part. What just isn't there at first, such
 * as a sketch that something was made from, stays.
 */
export const notHidden = <Thing extends { id: string; part?: string }>(
  things: Thing[],
  { hidden, eyes } = hidingNow(),
): Thing[] =>
  hidden.size || eyes.size
    ? things.filter(({ id, part }) => {
        const eye = eyes.get(id);
        if (eye === "hidden") return false;
        return eye === "alone" || part === undefined || !hidden.has(part);
      })
    : things;
