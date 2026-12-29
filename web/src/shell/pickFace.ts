import { hover } from "@/model/selection";
import { openedUp } from "@/section/shown";
import { lensOf, pixelIn } from "@/view/lens";
import { pickFace } from "@/view/pick";

import { solidsBefore } from "./look";
import { chooseFace } from "./mode";

/* The mouse in the 3D view, while faces are picked. Open ones can still be clicked, to close them. */

function faceAt(element: HTMLElement, mouse: { x: number; y: number }) {
  const { x, y } = pixelIn(element, mouse);
  return pickFace(openedUp(solidsBefore()), lensOf(element), x, y);
}

export const aimFace = (element: HTMLElement, mouse: { x: number; y: number } | undefined) =>
  hover(mouse ? faceAt(element, mouse) : null);

export const clickFace = (element: HTMLElement, mouse: { x: number; y: number }) =>
  chooseFace(faceAt(element, mouse));
