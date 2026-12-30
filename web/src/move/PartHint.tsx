import { useSelection } from "@/model/selection";
import { useWholeParts } from "@/section/shown";

import { useJoints } from "./joined";
import { partsWith, partToMove } from "./mode";

/** What to do next with the tool, for the bottom left. */
export function PartHint() {
  const selected = useSelection((state) => state.selected);
  const parts = useWholeParts();
  const freedoms = useJoints((state) => state.freedoms);
  if (partsWith(selected).length > 1) return "Click the one part to move.";
  if (!partToMove(selected, parts)) {
    if (freedoms === undefined) return "Click a part to move it, or just drag it. Esc is done.";
    if (!freedoms) return "The joints hold every part with white edges. Esc is done.";
    const ways = freedoms === 1 ? "1 way" : `${freedoms} ways`;
    return `Drag a part with blue edges. The joints leave ${ways} to move. Esc is done.`;
  }
  return "Drag the part, an arrow or a ring, or type how far. Hold Ctrl for no steps. Esc is done.";
}
