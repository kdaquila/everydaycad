import { useMemo } from "react";

import type { EcadDocument } from "@/format";
import type { Problem } from "@/server/messages";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument, useCurrentDocument } from "@/state/file";

import { usePreview } from "./preview";

/* What the window shows of the open document: its solids, and what is wrong with it. */

/** A part that can be drawn, with its place in the list, which decides its color. */
export interface ShownPart {
  solid: Solid;
  index: number;
}

function show(document: EcadDocument | undefined, solids: Solids | null): ShownPart[] {
  if (!document || !solids) return [];
  const byId = new Map(solids.parts.map((solid) => [solid.id, solid]));
  return document.parts.flatMap(({ id }, index) => {
    const solid = byId.get(id);
    return solid ? [{ solid, index }] : [];
  });
}

type Preview = ReturnType<typeof usePreview.getState>["preview"];
const inPreview = (preview: Preview, document: EcadDocument | undefined) =>
  preview?.file.documents.find(({ id }) => id === document?.id);

/** What the view shows: the parts as they are, or as they would be after what is being done. */
export function useShownParts() {
  const document = useCurrentDocument();
  const solids = useServer((state) => state.solids);
  const preview = usePreview((state) => state.preview);
  return useMemo(
    () => (preview ? show(inPreview(preview, document), preview.solids) : show(document, solids)),
    [document, solids, preview],
  );
}

export function shownParts() {
  const { preview } = usePreview.getState();
  const document = currentDocument();
  return preview
    ? show(inPreview(preview, document), preview.solids)
    : show(document, useServer.getState().solids);
}

/** Everything wrong with the file. The rebuild finds more than opening does, so it wins. */
export function useProblems(): Problem[] {
  const found = useServer((state) => state.problems);
  const built = useServer((state) => state.solids?.problems);
  return built ?? found;
}
