import { create } from "zustand";

import type { Sketch } from "@/format";
import { isShaping } from "@/hiding/steps";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument } from "@/state/file";

/*
 * The view has the parts with all of their steps while a sketch is open. What a sketch takes is as it was
 * where the sketch is made. The engine still has that, so this asks for it when later steps shaped any part.
 */

interface Before {
  sketch?: string;
  /** What the engine had made when this was asked. After a change it is asked again. */
  solids?: Solids | null;
  /** The parts, or why the engine can't say. */
  parts?: Solid[] | string;
}

export const useBefore = create<Before>(() => ({}));

export const BUSY = "That can't be looked up right now. Try it again in a moment.";

const allParts = () => useServer.getState().solids?.parts ?? [];

/** Whether any step after this sketch shaped a part. */
function isChangedLater(sketch: string) {
  const steps = currentDocument()?.steps ?? [];
  const here = steps.findIndex(({ id }) => id === sketch);
  return here >= 0 && steps.slice(here + 1).some(isShaping);
}

/**
 * The parts as this sketch takes them, as far as that is known by now, and then as they are after all of
 * their steps. So the first one with a name counts. While the engine is asked again, what it said last
 * still counts.
 */
export function partsBefore(sketch: string): Solid[] {
  const { sketch: about, parts } = useBefore.getState();
  return about === sketch && typeof parts === "object" && isChangedLater(sketch)
    ? [...parts, ...allParts()]
    : allParts();
}

/** Only those as this sketch takes them, or why that can't be known. Nothing if it has to be asked for. */
export function exactlyBefore(sketch: string): Solid[] | string | undefined {
  if (!isChangedLater(sketch)) return allParts();
  const known = useBefore.getState();
  const isNew = known.sketch === sketch && known.solids === useServer.getState().solids;
  return isNew ? known.parts : undefined;
}

const coming = new Map<string, Promise<unknown>>();

/** The same, once the engine has said it. */
export async function askBefore(sketch: string): Promise<Solid[] | string> {
  const there = exactlyBefore(sketch);
  if (there !== undefined) return there;
  const { solids, showAfter } = useServer.getState();
  const document = currentDocument()?.id;
  if (!solids || document === undefined) return BUSY;
  const key = `${solids.name} ${solids.revision} ${document}/${sketch}`;
  const asking = coming.get(key);
  if (asking) {
    await asking;
    return exactlyBefore(sketch) ?? BUSY;
  }
  const answer = showAfter({ document, step: sketch });
  coming.set(key, answer);
  const built = await answer.finally(() => coming.delete(key));
  // The file has changed since, or the connection is gone.
  if (built === null || useServer.getState().solids !== solids) return BUSY;
  const parts = typeof built === "string" ? built : built.parts;
  useBefore.setState({ sketch, solids, parts });
  return parts;
}

/**
 * Asks for them if an edge that this sketch follows isn't there any more after later steps. Without that,
 * its shape would be loose here.
 */
export function keepBefore({ id, constraints }: Sketch) {
  const there = new Set(allParts().flatMap(({ edges }) => edges.map(({ name }) => name)));
  const isGone = constraints.some(
    ({ kind, items }) => kind === "projected" && items[1].includes(" & ") && !there.has(items[1]),
  );
  if (isGone) void askBefore(id);
}
