import { useShownParts } from "@/model/open";

import { solvedIn, useBuilt } from "./built";
import { rhoOf } from "./conic";
import { usePieceHint } from "./PieceView";
import { followingEdges } from "./projecting";
import { useOpenSketch, useSketch } from "./state";
import { toolCalled } from "./tools";
import { useAddPoint } from "./tools/editing/addPoint";
import { useEditing } from "./tools/editing/editing";
import { usePiece } from "./tools/editing/piece";

/** What the dot on a conic is for, and what its rho says. */
function useConicHint() {
  const saved = useOpenSketch();
  const moving = useEditing((state) => state.moving);
  const selected = useEditing((state) => state.selected);
  const isPiece = usePiece(({ piece }) => piece?.cut !== undefined);
  useBuilt();
  const sketch = moving ?? saved;
  const shape = sketch?.shapes.find(({ id }) => id === selected[0]);
  if (isPiece || selected.length !== 1 || !sketch || shape?.kind !== "conic") return undefined;
  if (followingEdges(sketch).has(shape.id))
    return "This curve follows something outside the sketch, so it can't be pulled. Change that instead.";
  const rho = rhoOf(shape, solvedIn(sketch));
  const what =
    Math.abs(rho - 0.5) < 0.0005 ? "a parabola" : rho < 0.5 ? "part of an ellipse" : "a hyperbola";
  const dot = "Drag the dot to pull the curve towards its corner, or away from it.";
  return `${dot} Its rho is ${Math.round(rho * 1000) / 1000}, so it's ${what}.`;
}

/** What to do next in the sketch, for the bottom left, and whether new lines are construction lines. */
export function SketchHint() {
  const isConstruction = useSketch((state) => state.isConstruction);
  return (
    <>
      {isConstruction && "New lines are construction lines. "}
      <NextHint />
    </>
  );
}

function NextHint() {
  const isPicking = useSketch((state) => state.isPicking);
  const Hint = toolCalled(useSketch((state) => state.tool))?.Hint;
  const sketch = useOpenSketch();
  const pieceHint = usePieceHint();
  const conicHint = useConicHint();
  const hasSelection = useEditing(({ selected }) =>
    selected.some((id) => sketch?.shapes.some((shape) => shape.id === id)),
  );
  const isAddingPoint = useAddPoint(({ id }) => id !== undefined);
  const hasParts = useShownParts().length > 0;
  if (isPicking) {
    const what = hasParts ? "a plane or a flat face" : "a plane";
    return `Click ${what} to sketch on. Esc cancels.`;
  }
  if (Hint) return <Hint />;
  if (isAddingPoint) return "Click on the line where the point should go. Esc stops.";
  if (conicHint) return conicHint;
  if (pieceHint) return pieceHint;
  if (hasSelection)
    return "Drag it to move it, or Alt-drag it to copy it. The round handle turns it. Alt-drag beside it turns the view.";
  return sketch?.shapes.length
    ? "Drag points and lines to move them, or drag beside them to select with a box. Enter closes the sketch."
    : "Pick a tool to draw with, or press Enter to close the sketch.";
}
