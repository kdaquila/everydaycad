import { useServer } from "@/server/store";

import { lengthsIn } from "./lengths";
import { useSettings } from "./settings";

/** How sizes are written in the open file, for whoever has the settings that are chosen. */
export const lengthsNow = () =>
  lengthsIn(useServer.getState().file?.unit ?? "mm", useSettings.getState().hasFractions);

/** The size of a small grid square in mm, from so far away. */
export const gridStep = (distance: number) => lengthsNow().grid(distance).step;

/** The same for a component, which is drawn again when either changes. */
export function useLengths() {
  const unit = useServer(({ file }) => file?.unit ?? "mm");
  const hasFractions = useSettings((state) => state.hasFractions);
  return lengthsIn(unit, hasFractions);
}
