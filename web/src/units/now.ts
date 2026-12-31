import { useServer } from "@/server/store";

import { lengthsIn } from "./lengths";
import { useSettings } from "./settings";

/** How sizes are written in the open file, for whoever has the settings that are chosen. */
export const lengthsNow = () =>
  lengthsIn(useServer.getState().file?.unit ?? "mm", useSettings.getState().hasFractions);

/**
 * The grid from so far away, in mm: what someone chose in the view menu, or a size that follows the
 * zoom. Everything that draws it or goes by it asks here.
 */
export function gridNow(distance: number) {
  const lengths = lengthsNow();
  const { step: usual, strong } = lengths.grid(distance);
  const chosen = useSettings.getState().grids[lengths.unit];
  return {
    /** What to snap to. */
    size: chosen ?? usual,
    /** What follows the zoom, for where the grid isn't meant. */
    usual,
    /** The squares that are drawn, and how many there are to a strong line. */
    ...(chosen === undefined ? { square: usual, strong } : lengths.gridOf(chosen, distance)),
  };
}

/** The same for `snap`. */
export function gridStep(distance: number) {
  const { size, usual } = gridNow(distance);
  return { size, usual };
}

/** The same for a component, which is drawn again when either changes. */
export function useLengths() {
  const unit = useServer(({ file }) => file?.unit ?? "mm");
  const hasFractions = useSettings((state) => state.hasFractions);
  return lengthsIn(unit, hasFractions);
}
