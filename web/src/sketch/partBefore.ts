import { create } from "zustand";

import { shapingIn } from "@/hiding/steps";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument } from "@/state/file";

/*
 * The view has the parts with all of their steps while a sketch is open. What a sketch takes is as it was
 * where the sketch is made. The engine still has that, so this asks for it when later steps changed a part.
 */

interface Before {
  /** What the engine had made when this was asked. After a change it is asked again. */
  solids?: Solids | null;
  sketch?: string;
  /** By the id of the part. Nothing if there was none of it yet, and a text if the engine can't say. */
  parts: ReadonlyMap<string, Solid | string | undefined>;
}

export const useBefore = create<Before>(() => ({ parts: new Map() }));

const BUSY = "That can't be looked up right now. Try it again in a moment.";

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

const knownFor = (sketch: string) => {
  const known = useBefore.getState();
  const isStill = known.sketch === sketch && known.solids === useServer.getState().solids;
  return isStill ? known.parts : new Map<string, Solid | string | undefined>();
};

/**
 * The parts as this sketch takes them, as far as that is known by now. Others are as they are after all of
 * their steps.
 */
export function partsBefore(sketch: string): Solid[] {
  const parts = useServer.getState().solids?.parts ?? [];
  const known = knownFor(sketch);
  return known.size
    ? parts.map((part) => {
        const before = known.get(part.id);
        return typeof before === "object" ? before : part;
      })
    : parts;
}

/** That part, if it is known, or why it can't be known. Nothing if it has to be asked for. */
export function partBefore(sketch: string, part: string): Solid | string | undefined {
  const last = lastBefore(sketch, part);
  if (last?.isAll) return useServer.getState().solids?.parts.find(({ id }) => id === part);
  if (last && last.step === undefined)
    return "That is made after this sketch. Only what is made before it can be in it.";
  return knownFor(sketch).get(part);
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
  useBefore.setState({ solids, sketch, parts: new Map(knownFor(sketch)).set(part, found) });
  return found;
}
