import { Area } from "@/area/AreaView";
import { planeOf } from "@/sketch/plane";
import { OnPlane } from "@/sketch/Planes";

import { useAimed } from "./pickSketch";
import { useExtrude } from "./state";

/** What an extrude adds to the 3D view. The areas it takes are in `AreaView`. */
export function ExtrudeView() {
  const isPicking = useExtrude(({ draft }) => draft && !draft.sketch);
  const aimed = useAimed((state) => state.aimed);
  if (!isPicking || !aimed) return null;
  return (
    <OnPlane plane={planeOf(aimed.plane)}>
      <Area area={aimed.area} look="aimed" />
    </OnPlane>
  );
}
