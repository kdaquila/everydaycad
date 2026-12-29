import { useExtrude } from "@/extrude/state";
import { usePreview } from "@/model/preview";
import { pipeOf, useQuick } from "@/quick/state";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { WideLine } from "@/view/WideLine";

import { lineOf, useAimedPath } from "./pickPath";

/** What a sweep or a pipe goes along, and what a click would add to that. */
export function PathView() {
  const extruding = useExtrude((state) => state.draft);
  const pipe = useQuick(pipeOf);
  const draft = pipe ?? (extruding?.follows === "along" ? extruding : undefined);
  const aimed = useAimedPath((state) => state.aimed);
  // Where they are changes with these.
  useBuilt();
  usePreview();
  useServer((state) => state.solids);
  if (!draft) return null;
  const lines = [
    ...draft.path.filter(({ on }) => !aimed.includes(on)).map(({ on }) => ({ on, isLit: false })),
    ...aimed.map((on) => ({ on, isLit: true })),
  ];
  return lines.map(({ on, isLit }) => {
    const points = lineOf(on, draft);
    const color = isLit ? "hovered" : "selected";
    return points && <WideLine key={on} points={points} color={color} width={4} onTop />;
  });
}
