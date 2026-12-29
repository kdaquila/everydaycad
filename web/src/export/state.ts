import { create } from "zustand";

import type { End } from "@/linking/state";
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

/** A joint that moves in the file, with all that hangs together with it. The rest is as typed. */
export interface Motion {
  end: End;
  /** Empty for its limit there. */
  from: string;
  to: string;
}

interface ExportState {
  draft?: Draft;
  /** These stay as they were for the next export. */
  format: Format;
  fineness: Fineness;
  motion?: Motion;
  seconds: string;
}

export const useExport = create<ExportState>(() => ({
  format: "step",
  fineness: "normal",
  seconds: "2",
}));

export const isExporting = () => useExport.getState().draft !== undefined;
