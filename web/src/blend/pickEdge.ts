import { hover } from "@/model/selection";
import { openedUp } from "@/section/shown";
import { lensOf, pixelIn } from "@/view/lens";
import { pick } from "@/view/pick";
import { isSeeThrough } from "@/view/view";

import { aimAt } from "./lit";
import { solidsBefore } from "./look";
import { chooseEdge } from "./mode";

/* The mouse in the 3D view, while edges are picked. Rounded ones can still be clicked, to leave
 * them as they were. */

function thingAt(element: HTMLElement, mouse: { x: number; y: number }) {
  const { x, y } = pixelIn(element, mouse);
  return pick(openedUp(solidsBefore()), lensOf(element), x, y, isSeeThrough(), false);
}

export function aimEdge(element: HTMLElement, mouse: { x: number; y: number } | undefined) {
  const thing = mouse ? thingAt(element, mouse) : null;
  hover(thing?.kind === "edge" ? thing : null);
  aimAt(thing?.kind === "edge" ? thing.name : undefined);
}

export const clickEdge = (element: HTMLElement, mouse: { x: number; y: number }) =>
  chooseEdge(thingAt(element, mouse));
