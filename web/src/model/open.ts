import { useMemo } from "react";

import type { EcadDocument, Part } from "@/format";
import type { Problem } from "@/server/messages";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument, useCurrentDocument } from "@/state/file";

/* What the window shows of the open document: its solids, and what is wrong with it. */

/** A part that can be drawn. Its place in the list decides its color if it has none of its own. */
export interface ShownPart {
  solid: Solid;
  index: number;
  material: Part["material"];
  color: Part["color"];
}

function show(document: EcadDocument | undefined, solids: Solids | null): ShownPart[] {
  if (!document || !solids) return [];
  const byId = new Map(solids.parts.map((solid) => [solid.id, solid]));
  return document.parts.flatMap(({ id, material, color }, index) => {
    const solid = byId.get(id);
    return solid ? [{ solid, index, material, color }] : [];
  });
}

export function useShownParts() {
  const document = useCurrentDocument();
  const solids = useServer((state) => state.solids);
  return useMemo(() => show(document, solids), [document, solids]);
}

export const shownParts = () => show(currentDocument(), useServer.getState().solids);

/** Everything wrong with the file. The rebuild finds more than opening does, so it wins. */
export function useProblems(): Problem[] {
  const found = useServer((state) => state.problems);
  const built = useServer((state) => state.solids?.problems);
  return built ?? found;
}
