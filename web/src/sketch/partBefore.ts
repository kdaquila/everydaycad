import { create } from "zustand";

import type { Sketch } from "@/format";
import { shapingIn } from "@/hiding/steps";
import { stepsIn } from "@/model/names";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument } from "@/state/file";

/*
 * The view has the parts with all of their steps while a sketch is open. What a sketch takes is as it was
 * where the sketch is made. The engine still has that, so this asks for it when later steps changed a part.
 */

interface Before {
  sketch?: string;
  /** By the id of the part. */
  parts: ReadonlyMap<string, Known>;
}

interface Known {
  /** What the engine had made when this was asked. After a change it is asked again. */
  solids: Solids | null;
  /** The part, or why the engine can't say. */
  part: Solid | string;
}

export const useBefore = create<Before>(() => ({ parts: new Map() }));

export const BUSY = "That can't be looked up right now. Try it again in a moment.";

/** The last step that shaped a part before this sketch, and whether others did after it. */
function lastBefore(sketch: string, part: string) {
  const document = currentDocument();
  if (!document) return undefined;
  const ids = document.steps.map(({ id }) => id);
  const here = ids.indexOf(sketch);
  const steps = shapingIn(document, part);
  const before = steps.filter((id) => ids.indexOf(id) < here);
  return { document: document.id, step: before.at(-1), isAll: before.length === steps.length };
}

const knownFor = (sketch: string, part: string) => {
  const known = useBefore.getState();
  return known.sketch === sketch ? known.parts.get(part) : undefined;
};

/**
 * The parts as this sketch takes them, as far as that is known by now. Others are as they are after all of
 * their steps. While the engine is asked again, what it said last still counts.
 */
export function partsBefore(sketch: string): Solid[] {
  const parts = useServer.getState().solids?.parts ?? [];
  return parts.map((part) => {
    const before = knownFor(sketch, part.id)?.part;
    return typeof before === "object" && !lastBefore(sketch, part.id)?.isAll ? before : part;
  });
}

/** That part, if it is known, or why it can't be known. Nothing if it has to be asked for. */
export function partBefore(sketch: string, part: string): Solid | string | undefined {
  const last = lastBefore(sketch, part);
  if (last?.isAll) return useServer.getState().solids?.parts.find(({ id }) => id === part);
  if (last && last.step === undefined)
    return "That is made after this sketch. Only what is made before it can be in it.";
  const known = knownFor(sketch, part);
  return known?.solids === useServer.getState().solids ? known?.part : undefined;
}

const coming = new Map<string, Promise<unknown>>();

/** The same, once the engine has said it. */
export async function askBefore(sketch: string, part: string): Promise<Solid | string> {
  const there = partBefore(sketch, part);
  if (there !== undefined) return there;
  const { solids, showAfter } = useServer.getState();
  const last = lastBefore(sketch, part);
  if (!last || last.step === undefined) return BUSY;
  const key = `${last.document}/${last.step}/${part}`;
  const asking = coming.get(key);
  if (asking) {
    await asking;
    return partBefore(sketch, part) ?? BUSY;
  }
  const answer = showAfter({ document: last.document, step: last.step });
  coming.set(key, answer);
  const built = await answer.finally(() => coming.delete(key));
  // The file has changed since, or the connection is gone.
  if (built === null || useServer.getState().solids !== solids) return BUSY;
  const found = typeof built === "string" ? built : built.parts.find(({ id }) => id === part);
  if (found === undefined) return BUSY;
  const known = useBefore.getState();
  const parts = new Map(known.sketch === sketch ? known.parts : []).set(part, {
    solids,
    part: found,
  });
  useBefore.setState({ sketch, parts });
  return found;
}

/**
 * Asks for the parts whose edges are in this sketch, where a later step took one of those away. Without
 * them, what follows such an edge would be loose here.
 */
export function keepBefore({ id, constraints }: Sketch) {
  const document = currentDocument();
  const { solids } = useServer.getState();
  if (!document || !solids) return;
  const there = new Set(solids.parts.flatMap(({ edges }) => edges.map(({ name }) => name)));
  const gone = constraints.flatMap(({ kind, items }) =>
    kind === "projected" && items[1].includes(" & ") && !there.has(items[1]) ? [items[1]] : [],
  );
  const parts = new Set(
    gone.flatMap(stepsIn).map((step) => document.steps.find((each) => each.id === step)?.part),
  );
  for (const part of parts) if (part !== undefined) void askBefore(id, part);
}
