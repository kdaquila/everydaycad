import { create } from "zustand";

import { makeFilesIn } from "@/state/file";
import { isObject, read, write } from "@/state/kept";
import { say } from "@/state/window";

import { isGridSize, type LengthUnit } from "./lengths";

/**
 * What someone chose in the Settings window, and the grid size of the view menu. It belongs to the
 * person and the computer, and is never in a file. The unit that a file is in is saved in that file,
 * and this one is only for new ones.
 */
export const SETTINGS = "everydaycad.settings";

interface Settings {
  /** What new files are in. */
  unit: LengthUnit;
  /** Whether inches are shown as fractions, such as 23/32, where one fits. */
  hasFractions: boolean;
  /** How big the squares of the grid are, in mm, for files in each unit. Without one it follows the zoom. */
  grids: Partial<Record<LengthUnit, number>>;
}

function gridsFrom(kept: unknown): Settings["grids"] {
  if (!isObject(kept)) return {};
  const { mm, in: inches } = kept;
  return { ...(isGridSize(mm) && { mm }), ...(isGridSize(inches) && { in: inches }) };
}

const settingsFrom = (kept: unknown): Settings => ({
  unit: isObject(kept) && kept.unit === "in" ? "in" : "mm",
  hasFractions: !isObject(kept) || kept.hasFractions !== false,
  grids: gridsFrom(isObject(kept) && kept.grids),
});

export const useSettings = create<Settings>(() => settingsFrom(read(SETTINGS)));
const { getState: get, setState: set } = useSettings;
makeFilesIn(get().unit);
useSettings.subscribe(({ unit }) => makeFilesIn(unit));

/** Whether the browser took it the last time. If not, only this page has it. */
let isKept = true;

/** Takes the settings as the browser has them. */
export function restoreSettings() {
  isKept = true;
  set(settingsFrom(read(SETTINGS)));
}

// What was chosen in another window of the app counts here too.
window.addEventListener("storage", ({ key }) => {
  if ((key === SETTINGS || key === null) && isKept) set(settingsFrom(read(SETTINGS)));
});

export function changeSettings(change: Partial<Settings>) {
  const kept = isKept ? read(SETTINGS) : undefined;
  const next = { ...get(), ...change };
  set(next);
  // With what only another version understands.
  isKept = write(SETTINGS, { ...(isObject(kept) && kept), ...next });
  if (!isKept) say("The browser didn't keep that. It is forgotten when you close the page.");
}
