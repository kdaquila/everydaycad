import { isSame } from "@/isSame";
import { hover, type Picked } from "@/model/selection";
import { madePlanes, nameOf, pickMade, pickOf, pickOrigin } from "@/plane/bases";
import type { Taken } from "@/plane/state";
import { notHidden } from "@/hiding/look";
import { openedUp } from "@/section/shown";
import { squareAt } from "@/sketch/originPlanes";
import { currentDocument } from "@/state/file";
import { say, useWindow } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { pickFace, rayAt } from "@/view/pick";
import { useView } from "@/view/view";

import { solidsToPick } from "./look";
import { chooseAcross, chooseWhat } from "./mode";
import { useAimedPlane, useMirroring } from "./state";

/* The mouse in the 3D view, while something is mirrored. */

type Mouse = { x: number; y: number };

export function aimAt(aimed: Taken | undefined) {
  if (!isSame(aimed, useAimedPlane.getState().aimed)) useAimedPlane.setState({ aimed });
}
useMirroring.subscribe(({ draft }) => {
  if (draft?.picking !== "across") aimAt(undefined);
});

const faceUnder = (element: HTMLElement, mouse: Mouse) => {
  const { x, y } = pixelIn(element, mouse);
  return pickFace(openedUp(solidsToPick()), lensOf(element), x, y);
};

/** The square of a plane under the mouse. Those are drawn over the parts. */
function squareUnder(element: HTMLElement, mouse: Mouse): Taken | undefined {
  const { x, y } = pixelIn(element, mouse);
  const planes = notHidden(madePlanes());
  const on = squareAt(useView.getState().pose, rayAt(lensOf(element), x, y), planes);
  if (on === undefined) return undefined;
  const made = planes.find((each) => each.on === on);
  return made ? pickMade("plane", on, made.part) : pickOrigin("plane", on);
}

/** What it means as a plane, or why it can't be one. */
export function flatOf(thing: Picked): Taken | string {
  const taken = pickOf("plane", thing);
  if (typeof taken === "string") return taken;
  return taken.as === "flat" ? taken : "That isn't flat. Click a flat face or a plane.";
}

const tell = (hovered: string) => {
  if (useWindow.getState().hovered !== hovered) useWindow.setState({ hovered });
};

export function aimMirror(element: HTMLElement, mouse: Mouse | undefined) {
  const { draft } = useMirroring.getState();
  if (!draft) return;
  const { picking, of } = draft;
  const square = mouse && picking === "across" ? squareUnder(element, mouse) : undefined;
  aimAt(square);
  tell(square ? nameOf(square, currentDocument()) : "");
  const face = mouse && picking && !square ? faceUnder(element, mouse) : null;
  if (picking === "across") hover(face && typeof flatOf(face) === "object" ? face : null);
  else hover(face && of === "parts" ? { kind: "part", part: face.part, name: "" } : face);
}

export function clickMirror(element: HTMLElement, mouse: Mouse) {
  const { draft } = useMirroring.getState();
  if (!draft?.picking) return;
  const square = draft.picking === "across" ? squareUnder(element, mouse) : undefined;
  const face = square ? null : faceUnder(element, mouse);
  aimAt(undefined);
  tell("");
  hover(null);
  if (square) chooseAcross(square.on);
  else if (draft.picking === "what") chooseWhat(face);
  else if (face) {
    const flat = flatOf(face);
    if (typeof flat === "string") say(flat);
    else chooseAcross(flat.on);
  }
}
