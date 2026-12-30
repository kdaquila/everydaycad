import { create } from "zustand";

import type { VisiblePart } from "@/section/shown";

/** How many times every pixel is looked at. Each choice takes about four times as long as the last. */
export const SAMPLES = [16, 64, 256, 1024];

/** One render, from the click on the button until it is closed. */
export interface Render {
  stage: "preparing" | "rendering" | "denoising" | "done" | "stopped" | "failed";
  /** So far. */
  samples: number;
  /** Samples in the picture that shows. Without one, the 3D view still does. */
  shown: number | undefined;
  /** The picture. It stays the same one, and gets better. */
  picture: HTMLCanvasElement;
  /** What it was made of, to say when that has changed. */
  parts: VisiblePart[];
}

interface RenderState {
  /** Whether this browser has WebGPU and a graphics chip for it. Until that is known, it hasn't. */
  canRender: boolean;
  render: Render | undefined;
  samples: number;
  denoise: boolean;
}

export const useRender = create<RenderState>(() => ({
  canRender: false,
  render: undefined,
  samples: 64,
  denoise: true,
}));

export const isRendering = () => useRender.getState().render !== undefined;

/** Commands that still work beside a render, although others of their menu don't. */
const BESIDE = new Set([
  "render",
  "material",
  "newVariable",
  "history",
  "modelLayout",
  "saveLayout",
]);
const OFF = new Set(["Create", "Modify", "Assemble", "View"]);
const OFF_TOO = new Set(["import", "paste", "delete", "dissolve", "group", "ungroup"]);

/** A render locks the view, so nothing turns it or draws in it meanwhile. */
export function whyNotWhileRendering({ id, menu }: { id: string; menu: string }) {
  if (!isRendering() || BESIDE.has(id)) return undefined;
  return OFF.has(menu) || OFF_TOO.has(id) ? "Close the render first." : undefined;
}
