import { create } from "zustand";

import type { EcadFile } from "@/format";
import type { Solids } from "@/server/shapes";

/** A version of the file that isn't saved, which the view shows instead of the one that is. */
interface Preview {
  file: EcadFile;
  solids: Solids;
  /** The step that it is about, whose faces stand out. */
  step?: string;
}

export const usePreview = create<{ preview?: Preview }>(() => ({}));
