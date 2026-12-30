import { useMemo } from "react";

import type { EcadDocument } from "@/format";
import { atWork, partsAt, useAtWork } from "@/model/twins";
import { usedUp, wholeOf } from "@/state/combining";
import { currentDocument, useCurrentDocument } from "@/state/file";

import { useHiding } from "./state";

/*
 * Which parts to leave out of the view right now. A part that the open tool or sketch works on always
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

/** Without what is in a hidden part, such as its planes. */
export const notHidden = <Thing extends { part?: string }>(
  things: Thing[],
  hidden = hiddenNow(),
): Thing[] =>
  hidden.size ? things.filter(({ part }) => part === undefined || !hidden.has(part)) : things;
