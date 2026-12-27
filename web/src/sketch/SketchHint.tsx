import { useShownParts } from "@/model/open";

import { usePieceHint } from "./PieceView";
import { useOpenSketch, useSketch } from "./state";
import { toolCalled } from "./tools";
import { useEditing } from "./tools/editing/editing";

/** What to do next in the sketch, for the bottom left. */
export function SketchHint() {
  const isPicking = useSketch((state) => state.isPicking);
  const Hint = toolCalled(useSketch((state) => state.tool))?.Hint;
  const sketch = useOpenSketch();
  const pieceHint = usePieceHint();
  const hasSelection = useEditing(({ selected }) =>
    selected.some((id) => sketch?.shapes.some((shape) => shape.id === id)),
  );
  const hasParts = useShownParts().length > 0;
  if (isPicking) {
    const what = hasParts ? "a plane or a flat face" : "a plane";
    return `Click ${what} to sketch on. Esc cancels.`;
  }
  if (Hint) return <Hint />;
  if (pieceHint) return pieceHint;
  if (hasSelection) return "Drag it to move it, or Alt-drag to copy it. The round handle turns it.";
  return sketch?.shapes.length
    ? "Drag points and lines to move them. Press ✓ or Enter to finish."
    : "Pick a tool to draw with, or press ✓ or Enter to finish.";
}
