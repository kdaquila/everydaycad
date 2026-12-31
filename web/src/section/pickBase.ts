import { shownOrigin } from "@/hiding/eyes";
import { notHidden } from "@/hiding/look";
import { PLANE_NAMES } from "@/model/origin";
import { hover } from "@/model/selection";
import { madePlanes, nameOf } from "@/plane/bases";
import { squareAt } from "@/sketch/originPlanes";
import { currentDocument } from "@/state/file";
import { useWindow } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { pickFace, rayAt } from "@/view/pick";
import { useView } from "@/view/view";

import { chooseBase, chooseThing } from "./mode";
import { visibleSolids } from "./shown";
import { useSection } from "./state";

/* The mouse in the 3D view, while the panel of the section is open. */

/** The plane of a step, or else the face. The planes are drawn over the parts. */
function under(element: HTMLElement, mouse: { x: number; y: number }) {
  const { x, y } = pixelIn(element, mouse);
  const lens = lensOf(element);
  const on = squareAt(
    useView.getState().pose,
    rayAt(lens, x, y),
    notHidden(madePlanes()),
    shownOrigin().filter((name) => PLANE_NAMES.includes(name)),
  );
  return { on, face: on ? null : pickFace(visibleSolids(), lens, x, y) };
}

export function aimSection(element: HTMLElement, mouse: { x: number; y: number } | undefined) {
  const { on, face } = mouse ? under(element, mouse) : { on: undefined, face: null };
  if (useSection.getState().aimed !== on) {
    useSection.setState({ aimed: on });
    useWindow.setState({ hovered: on ? nameOf({ on }, currentDocument()) : "" });
  }
  hover(face);
}

export function clickSection(element: HTMLElement, mouse: { x: number; y: number }) {
  const { on, face } = under(element, mouse);
  if (on) chooseBase(on);
  else chooseThing(face);
}
