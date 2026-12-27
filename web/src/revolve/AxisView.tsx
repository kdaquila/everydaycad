import { useExtrude } from "@/extrude/state";
import { usePreview } from "@/model/preview";
import { straightAt } from "@/plane/bases";
import { AxisLine, Mark } from "@/plane/PlaneView";
import { useServer } from "@/server/store";

import { useAimedAxis } from "./pickAxis";

/** What a revolve turns around, with an arrow that shows which way is up. */
export function AxisView() {
  const draft = useExtrude((state) => state.draft);
  const aimed = useAimedAxis((state) => state.aimed);
  useServer((state) => state.solids);
  usePreview();
  const axis = draft?.target && !draft.isPickingTarget ? straightAt(draft.target) : undefined;
  return (
    <>
      {axis && <AxisLine axis={axis} look="selected" />}
      {aimed && <Mark pick={aimed} />}
    </>
  );
}
