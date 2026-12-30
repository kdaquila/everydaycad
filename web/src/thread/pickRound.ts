import { hover } from "@/model/selection";
import { openedUp } from "@/section/shown";
import { lensOf, pixelIn } from "@/view/lens";
import { pickFace } from "@/view/pick";

import { solidsBefore } from "./look";
import { canTake, chooseRound } from "./mode";

/* The mouse in the 3D view, while a round face is picked. */

function faceAt(element: HTMLElement, mouse: { x: number; y: number }) {
  const { x, y } = pixelIn(element, mouse);
  return pickFace(openedUp(solidsBefore()), lensOf(element), x, y);
}

/** Only what a click would take lights up. */
export function aimRound(element: HTMLElement, mouse: { x: number; y: number } | undefined) {
  const thing = mouse ? faceAt(element, mouse) : null;
  hover(thing && canTake(thing) ? thing : null);
}

export const clickRound = (element: HTMLElement, mouse: { x: number; y: number }) =>
  chooseRound(faceAt(element, mouse));
