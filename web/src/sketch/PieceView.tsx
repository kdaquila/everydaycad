import { useMemo } from "react";

import { WideLine } from "@/view/WideLine";

import { flat } from "./Planes";
import { useOpenSketch } from "./state";
import { useEditing } from "./tools/editing/editing";
import { usePiece } from "./tools/editing/piece";

/* The piece of a line that is picked: how it looks, and what to do with it. */

/** Drawn over the rest of its line. */
export function PieceLine() {
  const points = usePiece(({ piece }) => piece?.cut?.piece);
  const line = useMemo(() => points && flat(points), [points]);
  return line && <WideLine points={line} color="selected" width={3} onTop order={2} />;
}

/** What a second click does, and then Delete. For the bottom left. */
export function usePieceHint() {
  const sketch = useOpenSketch();
  const selected = useEditing((state) => state.selected);
  const isPiece = usePiece(({ piece }) => piece?.cut !== undefined);
  const moves = usePiece(({ piece }) => piece?.moves?.join(", "));
  const [id] = selected;
  if (selected.length !== 1 || !sketch?.shapes.some((shape) => shape.id === id)) return undefined;
  if (isPiece && moves)
    return `Delete takes out this piece, and moves ${moves}, which is measured from the start of the line. Esc goes back to the whole line.`;
  return isPiece
    ? "Delete takes out this piece. Esc goes back to the whole line."
    : "Drag it to move it, or Alt-drag to copy it. Click it again for just the piece between crossings.";
}
