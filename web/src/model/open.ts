import { useMemo } from "react";

import type { EcadDocument, Part } from "@/format";
import type { Problem } from "@/server/messages";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument, useCurrentDocument } from "@/state/file";

import { usePreview } from "./preview";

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

type Preview = NonNullable<ReturnType<typeof usePreview.getState>["preview"]>;

/** Materials and colors come from the file that is open, as they can change under a preview. */
function showPreview({ file, solids }: Preview, document: EcadDocument | undefined): ShownPart[] {
  const looks = new Map(document?.parts.map((part) => [part.id, part]));
  const parts = show(
    file.documents.find(({ id }) => id === document?.id),
    solids,
  );
  return parts.map((shown) => {
    const { material, color } = looks.get(shown.solid.id) ?? shown;
    return { ...shown, material, color };
  });
}

/** What the view shows: the parts as they are, or as they would be after what is being done. */
export function useShownParts() {
  const document = useCurrentDocument();
  const solids = useServer((state) => state.solids);
  const preview = usePreview((state) => state.preview);
  return useMemo(
    () => (preview ? showPreview(preview, document) : show(document, solids)),
    [document, solids, preview],
  );
}

export function shownParts() {
  const { preview } = usePreview.getState();
  const document = currentDocument();
  return preview ? showPreview(preview, document) : show(document, useServer.getState().solids);
}

/** Everything wrong with the file. The rebuild finds more than opening does, so it wins. */
export function useProblems(): Problem[] {
  const found = useServer((state) => state.problems);
  const built = useServer((state) => state.solids?.problems);
  return built ?? found;
}
