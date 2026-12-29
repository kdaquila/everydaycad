import { create } from "zustand";

import type { Export } from "@/server/messages";
import type { Refusal } from "@/server/store";

export type Format = Export["format"];
export type Fineness = NonNullable<Export["fineness"]>;

/** What the Export panel asks for. */
export interface Draft {
  /** Only the parts that have something selected on them, instead of all of them. */
  isOnlySelected: boolean;
  /** Set while the engine is at it. */
  isBusy: boolean;
  /** Why the last try gave nothing. */
  refusal?: Refusal;
}

interface ExportState {
  draft?: Draft;
  /** These two stay as they were for the next export. */
  format: Format;
  /** Each kind of file with triangles has its own. STEP keeps exact curves. */
  fineness: Record<Exclude<Format, "step">, Fineness>;
}

export const useExport = create<ExportState>(() => ({
  format: "step",
  fineness: { stl: "normal", glb: "fine" },
}));

export const isExporting = () => useExport.getState().draft !== undefined;
