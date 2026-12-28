import { create } from "zustand";

import type { Picture, Position } from "@/format";

/** What the tool for tracing a picture is doing. */
interface Trace {
  /** The picture as a drag or the slider has it now. It is saved when that ends. */
  shown?: Picture;
  /** The places that were clicked to set the real size, once that has started. */
  ends?: Position[];
}

export const useTrace = create<Trace>(() => ({}));
