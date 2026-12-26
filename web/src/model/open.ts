import { useMemo } from "react";

import type { EcadDocument, EcadFile } from "@/format";
import type { Problem } from "@/server/messages";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useFile } from "@/state/file";

/*
 * What the window shows: the open document, its solids and its problems. Only this file knows where
 * they come from.
 */

/** A part that can be drawn, with its place in the list, which decides its color. */
export interface ShownPart {
  solid: Solid;
  index: number;
}

const find = (file: EcadFile | null, id: string) =>
  file?.documents.find((document) => document.id === id) ?? file?.documents[0];

export function useOpenDocument(): EcadDocument | undefined {
  const file = useServer((state) => state.file);
  const id = useFile((state) => state.currentId);
  return find(file, id);
}

export const openDocument = () => find(useServer.getState().file, useFile.getState().currentId);

function show(document: EcadDocument | undefined, solids: Solids | null): ShownPart[] {
  if (!document || !solids) return [];
  const byId = new Map(solids.parts.map((solid) => [solid.id, solid]));
  return document.parts.flatMap(({ id }, index) => {
    const solid = byId.get(id);
    return solid ? [{ solid, index }] : [];
  });
}

export function useShownParts() {
  const document = useOpenDocument();
  const solids = useServer((state) => state.solids);
  return useMemo(() => show(document, solids), [document, solids]);
}

export const shownParts = () => show(openDocument(), useServer.getState().solids);

/** Everything wrong with the file. The rebuild finds more than opening does, so it wins. */
export function useProblems(): Problem[] {
  const found = useServer((state) => state.problems);
  const built = useServer((state) => state.solids?.problems);
  return built ?? found;
}
