import { useMemo } from "react";

import { WideLine } from "@/view/WideLine";

import { useEye } from "./eye";
import { finerAlong } from "./fine";
import { linesOf } from "./lines";
import { flat } from "./Planes";
import { useOpenSketch } from "./state";
import { useEditing } from "./tools/editing/editing";
import { usePiece } from "./tools/editing/piece";

/* The piece of a line that is picked: how it looks, and what to do with it. */

/** Drawn over the rest of its line. */
export function PieceLine() {
  const piece = usePiece((state) => state.piece);
  const sketch = useOpenSketch();
  const eye = useEye();
  const line = useMemo(() => {
    const points = piece?.cut?.piece;
    const whole = points && sketch ? linesOf(sketch).filter(({ id }) => id === piece.id) : [];
    return points && flat(finerAlong(points, whole, eye, false));
  }, [piece, sketch, eye]);
  return line && <WideLine points={line} color="selected" width={3} onTop order={2} />;
}

/** What a second click does, and then Delete. For the bottom left. */
export function usePieceHint() {
  const sketch = useOpenSketch();
  const selected = useEditing((state) => state.selected);
  const isPiece = usePiece(({ piece }) => piece?.cut !== undefined);
  const moves = usePiece(({ piece }) => piece?.moves?.join(", "));
  const lost = usePiece(({ piece }) => piece?.lost);
  const [id] = selected;
  if (selected.length !== 1 || !sketch?.shapes.some((shape) => shape.id === id)) return undefined;
  const along = moves ? `, and moves ${moves}, which is measured from the line` : "";
  const after = lost ? ` Then ${lost}` : "";
  return isPiece
    ? `Delete takes out this piece${along}.${after} Esc goes back to the whole line.`
    : "Drag it to move it, or Alt-drag it to copy it. Click it again for just the piece between crossings.";
}
