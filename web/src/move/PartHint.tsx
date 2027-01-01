import { useSelection } from "@/model/selection";
import { useHidden } from "@/hiding/look";
import { useHiding } from "@/hiding/state";
import { useWholeParts } from "@/section/shown";

import { useJoints } from "./joined";
import { partsWith, partToMove } from "./mode";

/** What to do next with the tool, for the bottom left. */
export function PartHint() {
  const selected = useSelection((state) => state.selected);
  const parts = useWholeParts();
  const freedoms = useJoints((state) => state.freedoms);
  const hidden = useHidden();
  const areOff = useHiding(({ off }) => off.has("bodies"));
  const [first, ...others] = partsWith(selected);
  if (others.length) return "Click the one part to move.";
  if (first !== undefined && hidden.has(first))
    return areOff
      ? "All bodies are hidden. Turn on Bodies in the View menu."
      : "This part is hidden. The eye in the Outline shows it again.";
  if (!partToMove(selected, parts)) {
    if (freedoms === undefined) return "Click a part to move it, or just drag it. Esc is done.";
    if (!freedoms) return "The joints hold every part with white edges. Esc is done.";
    const ways = freedoms === 1 ? "1 way" : `${freedoms} ways`;
    return `Drag a part with blue edges. The joints leave ${ways} to move. Esc is done.`;
  }
  return "Drag the part, an arrow or a ring, or type how far. Hold Ctrl for no steps. Esc is done.";
}
