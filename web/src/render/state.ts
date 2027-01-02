import { create } from "zustand";

import type { VisiblePart } from "@/section/shown";
import { isObject, read, write } from "@/state/kept";

import type { Size } from "./size";

/** How many times every pixel is looked at. Each choice takes about four times as long as the last. */
export const SAMPLES = [16, 64, 256, 1024];

/** One render, from the click on the button until it is closed. */
export interface Render {
  stage: "preparing" | "rendering" | "denoising" | "stopping" | "done" | "stopped" | "failed";
  /** So far. */
  samples: number;
  /** Samples in the picture that shows. Without one, the 3D view still does. */
  shown: number | undefined;
  /** How many samples there were at Stop. It stays at those until it goes on. */
  stoppedAt?: number;
  /** The picture. It stays the same one, and gets better. */
  picture: HTMLCanvasElement;
  /** What it was made of, to say when that has changed. */
  parts: VisiblePart[];
  /** How wide the picture is to how high. It is known once the picture is started on. */
  ratio?: number;
}

/** How the picture is looked at. */
export interface Zoom {
  /** 1 is the whole picture. */
  scale: number;
  /** What is in the middle of the view, in parts of the picture from its top left corner. */
  x: number;
  y: number;
}
export const WHOLE: Zoom = { scale: 1, x: 0.5, y: 0.5 };

interface RenderState {
  /** Whether this browser has WebGPU and a graphics chip for it. Until that is known, it hasn't. */
  canRender: boolean;
  /** Whether the settings show, before Start. The view is still free then, and there is no `render`. */
  isSettingUp: boolean;
  render: Render | undefined;
  /** It stays when a render goes on or is made again, unless `size` changes. */
  zoom: Zoom;
  /** How many pixels the last picture has. */
  size: Size | undefined;
  samples: number;
  denoise: boolean;
  /** The color behind the parts, if it isn't the gray of the 3D view. */
  background: string | undefined;
  /** How many times the light of the parts is doubled. Below 0, it is halved. */
  exposure: number;
}

/** How far the exposure goes, both ways. */
export const MOST_EXPOSURE = 2;

/** What was chosen last. It belongs to the person and the computer, and is never in a file. */
export const SNAPSHOT = "everydaycad.snapshot";

function keptSettings() {
  const kept = read(SNAPSHOT);
  const { samples, denoise, background, exposure } = isObject(kept) ? kept : {};
  return {
    samples: SAMPLES.find((each) => each === samples) ?? 64,
    denoise: denoise !== false,
    background:
      typeof background === "string" && /^#[\da-f]{6}$/.test(background) ? background : undefined,
    exposure: typeof exposure === "number" && Math.abs(exposure) <= MOST_EXPOSURE ? exposure : 0,
  };
}

export const useRender = create<RenderState>(() => ({
  canRender: false,
  isSettingUp: false,
  render: undefined,
  zoom: WHOLE,
  size: undefined,
  ...keptSettings(),
}));
useRender.subscribe(({ samples, denoise, background, exposure }, before) => {
  const isNew =
    samples !== before.samples ||
    denoise !== before.denoise ||
    background !== before.background ||
    exposure !== before.exposure;
  if (isNew) write(SNAPSHOT, { samples, denoise, background, exposure });
});

/** From Start on, until it is closed. */
export const isRendering = () => useRender.getState().render !== undefined;

/** Commands that still work beside a render, although others of their menu don't. */
const BESIDE = new Set(["materials", "steps", "history", "cameras", "saveCamera", "resetPanels"]);
/** They zoom the picture, once there is one. */
const FOR_PICTURE = new Set(["zoomIn", "zoomOut", "zoomToFit"]);
const OFF = new Set(["Create", "Modify", "Assemble", "View"]);
const OFF_TOO = new Set(["import", "paste", "delete", "dissolve", "group", "ungroup"]);

/** A render locks the view, so nothing turns it or draws in it meanwhile. */
export function whyNotWhileRendering({ id, menu = "" }: { id: string; menu?: string }) {
  if (!isRendering() || BESIDE.has(id)) return undefined;
  if (FOR_PICTURE.has(id))
    return useRender.getState().render?.shown === undefined ? "There's no picture yet." : undefined;
  return OFF.has(menu) || OFF_TOO.has(id) ? "Close the snapshot first." : undefined;
}
