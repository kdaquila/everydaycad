import { ToolPanel } from "@/pieces/ToolPanel";
import { sketchIn, useCurrentDocument } from "@/state/file";

import { AreaList } from "./AreaList";
import { useAreasOf, useIsUpToDate } from "./areas";
import { finishAreas, hideAreas, whyNotAreas } from "./mode";
import { useAreas } from "./state";

/** Asks which areas of its sketch an extrude takes. */
export function AreaTool() {
  const picking = useAreas((state) => state.picking);
  const areas = useAreasOf(picking?.sketch);
  const isNew = useIsUpToDate();
  const document = useCurrentDocument();
  const step = document?.steps.find(({ id }) => id === picking?.step);
  if (!picking || !step) return null;
  return (
    <ToolPanel
      title="Pick areas"
      whyNotOk={whyNotAreas(picking, areas, isNew)}
      onOk={finishAreas}
      onCancel={hideAreas}
    >
      <p className="wrap-anywhere">
        Click the areas of {sketchIn(document, picking.sketch)?.name} that {step.name} takes, or
        pick them here.
      </p>
      <AreaList />
    </ToolPanel>
  );
}
