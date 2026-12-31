import { create } from "zustand";

import type { Export, Outlined } from "@/server/messages";
import type { ExportedFile, Refusal, ServerState } from "@/server/store";

export type Format = Export["format"];
export type Fineness = NonNullable<Export["fineness"]>;

/** Those with the outline of one sketch or flat face, instead of parts. */
export type FlatFormat = Extract<Format, "svg" | "dxf">;
export const isFlat = (format: Format): format is FlatFormat =>
  format === "svg" || format === "dxf";
/** Those with triangles. */
export type MeshFormat = Exclude<Format, "step" | FlatFormat>;
export const isMesh = (format: Format): format is MeshFormat =>
  format !== "step" && !isFlat(format);

/** An outline, which is made right away, as only the engine can say how big it is. */
export interface Flat {
  of: Outlined;
  format: FlatFormat;
  /** The version of the file that it is from. */
  file: ServerState["file"];
  /** The file, once it is there. Export only hands it out. */
  made?: ExportedFile;
  refusal?: Refusal;
}

/** What the Export panel asks for. */
export interface Draft {
  /** Only the parts that have something selected on them, instead of all of them. */
  isOnlySelected: boolean;
  /** Set while the engine is at it. */
  isBusy: boolean;
  /** Why the last try gave nothing. */
  refusal?: Refusal;
  /** What is picked for a flat format. */
  flat?: Flat;
}

interface ExportState {
  draft?: Draft;
  /** These two stay as they were for the next export. */
  format: Format;
  /** Each kind of file with triangles has its own. STEP keeps exact curves. */
  fineness: Record<MeshFormat, Fineness>;
}

export const useExport = create<ExportState>(() => ({
  format: "step",
  fineness: { stl: "normal", "3mf": "normal", glb: "fine" },
}));

export const isExporting = () => useExport.getState().draft !== undefined;
