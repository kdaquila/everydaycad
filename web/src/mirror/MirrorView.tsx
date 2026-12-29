import { usePreview } from "@/model/preview";
import { frameOf } from "@/plane/bases";
import { useServer } from "@/server/store";
import { squareOf } from "@/sketch/originPlanes";
import { Planes, Square } from "@/sketch/Planes";
import { useView } from "@/view/view";

import { useLook } from "./look";
import { useAimedPlane, useMirroring } from "./state";

/** What a mirror goes across, or the planes to pick one from. */
export function MirrorView() {
  const draft = useMirroring((state) => state.draft);
  const aimed = useAimedPlane((state) => state.aimed);
  const distance = useView((view) => view.pose.distance);
  // Where things are changes with these.
  usePreview();
  useLook();
  useServer((state) => state.solids);
  if (!draft) return null;
  if (draft.picking === "across") return <Planes aimed={aimed?.on} made={[]} />;
  const on = draft.across;
  const plane = on === undefined ? undefined : frameOf({ as: "flat", on });
  return plane ? <Square square={squareOf({ on: "", plane }, distance)} look="aimed" /> : null;
}
