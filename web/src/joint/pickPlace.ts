import { isSame } from "@/isSame";
import { hover } from "@/model/selection";
import { nameOf, pickOf } from "@/plane/bases";
import { baseUnder } from "@/plane/pickBase";
import { currentDocument } from "@/state/file";
import { useWindow } from "@/state/window";

import { choose, choosePart } from "./mode";
import { useJoint } from "./state";

/* The mouse in the 3D view, while a joint is made or changed. */

/** Without the origin, as that isn't on a part, and would be in the way of a hole that is there. */
const under = (element: HTMLElement, mouse: { x: number; y: number }) =>
  baseUnder({ kind: "ucs", picks: [] }, element, mouse, false);

/** Lights up what a click would take. */
export function aimPlace(element: HTMLElement, mouse: { x: number; y: number } | undefined) {
  const { aimed } = useJoint.getState();
  const found = mouse ? under(element, mouse) : null;
  const isThing = found && "kind" in found;
  const taken = isThing ? pickOf("ucs", found) : found;
  const next = taken && typeof taken === "object" ? taken : undefined;
  if (!isSame(aimed, next)) useJoint.setState({ aimed: next });
  useWindow.setState({ hovered: next && !isThing ? nameOf(next, currentDocument()) : "" });
  hover(isThing && next ? found : null);
}

export function clickPlace(element: HTMLElement, mouse: { x: number; y: number }) {
  const found = under(element, mouse);
  if (!found) return;
  const taken = "kind" in found ? pickOf("ucs", found) : found;
  // Something that can't be measured from still says which part it is.
  if (typeof taken === "string" && "kind" in found && choosePart(found.part)) return;
  choose(taken);
}
