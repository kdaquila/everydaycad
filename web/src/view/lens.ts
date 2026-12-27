import { OrthographicCamera, PerspectiveCamera } from "three";

import { place } from "./Camera";
import type { Lens } from "./pick";
import { isOrthographic, useView } from "./view";

const perspective = new PerspectiveCamera();
const orthographic = new OrthographicCamera();

/** What the view shows right now, for finding things in it. Only good until the next call. */
export function lensOf(element: HTMLElement): Lens {
  const view = useView.getState();
  const { width, height } = element.getBoundingClientRect();
  const camera = isOrthographic(view) ? orthographic : perspective;
  place(camera, view.pose, width / height);
  return { camera, width, height };
}

/** Where the mouse is in an element, in pixels from its top left corner. */
export function pixelIn(element: HTMLElement, { x, y }: { x: number; y: number }) {
  const { left, top } = element.getBoundingClientRect();
  return { x: x - left, y: y - top };
}
