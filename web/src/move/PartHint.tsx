import { useSelection } from "@/model/selection";

import { partsWith, partToMove } from "./mode";

/** What to do next with the tool, for the bottom left. */
export function PartHint() {
  const selected = useSelection((state) => state.selected);
  if (partsWith(selected).length > 1) return "Click the one part to move.";
  if (!partToMove(selected)) return "Click a part to move it, or just drag it. Esc is done.";
  return "Drag the part, an arrow or a ring, or type how far. Hold Ctrl for no steps. Esc is done.";
}
