import { landOn } from "@/hole/landing";
import { solidsBefore } from "@/saving/solidsBefore";
import type { Solid } from "@/server/shapes";
import type { Mouse } from "@/hole/pickSpot";
import { usePreview } from "@/model/preview";
import { hover } from "@/model/selection";
import { nameOf } from "@/plane/bases";
import { notHidden } from "@/hiding/look";
import { openedUp, visibleSolids } from "@/section/shown";
import { startOn } from "@/sketch/mode";
import { squareAt } from "@/sketch/originPlanes";
import { meet, toPixel } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { baseDocument } from "@/saving/made";
import { say, useWindow } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { castRay, type Ray, rayAt } from "@/view/pick";
import { useView } from "@/view/view";

import { askFor, asksForBase, PICK_START, planeOn, planesBefore } from "./choices";
import { chooseBase, putAt } from "./mode";
import { type Base, type Spot, useQuick } from "./state";

/* The mouse in the 3D view, while a plane or a face is picked for a quick solid, and then a place on it. */

/** How far away a click on a plane still counts, in times how far the camera is from its target. */
const FAR = 3;
const BESIDE = "That isn't on the face. Click on it, or press Esc to choose something else.";

/** What a click finds: a plane or face, and in the end also where on that. */
type Found = Base & { at?: Spot["at"]; name?: string };

const homeSolid = ({ home }: Base) => solidsBefore().find(({ id }) => id === home);

const isOnFace = (base: Base) =>
  Boolean(homeSolid(base)?.faces.some(({ name }) => name === base.on));

/** The place on a plane or a face that a ray meets, where it snaps to. */
function landing(
  element: HTMLElement,
  mouse: Mouse,
  ray: Ray,
  { on, home }: Base,
  far: number,
): Found | undefined {
  const plane = planeOn({ on, home });
  const hit = plane && meet(plane, ray);
  if (!hit || hit.distance > far) return undefined;
  const lens = lensOf(element);
  const how = {
    isOn: useSketch.getState().isSnapping !== Boolean(mouse.ctrlKey),
    toPixel: (place: Spot["at"]) => toPixel(plane, place, lens),
  };
  const { at, name } = landOn({ solid: homeSolid({ on, home }), face: on, plane }, hit.at, how);
  return { on, home, at, name };
}

/** The flat face under the mouse, or why it can't go there. */
function faceUnder(ray: Ray): Base | string | undefined {
  const thing = castRay(openedUp(solidsBefore()), ray)?.thing;
  if (!thing) return undefined;
  const start = startOn(thing, solidsBefore());
  // Where the view is cut open, there is no face.
  if (typeof start === "string") return thing.kind === "face" ? start : PICK_START;
  return { on: start.on, home: thing.part };
}

function baseUnder(ray: Ray) {
  // The planes are drawn over the parts.
  const planes = notHidden(planesBefore());
  const on = squareAt(useView.getState().pose, ray, planes);
  if (on) return { on, home: planes.find((each) => each.on === on)?.part };
  return faceUnder(ray);
}

let alone: { solid: Solid; name: string; face: Solid } | undefined;

/** The solid with nothing but this face, so that what is in front of that doesn't count. */
function onlyFace(solid: Solid, name: string) {
  if (alone?.solid !== solid || alone.name !== name) {
    const faces = solid.faces.filter((face) => face.name === name);
    alone = { solid, name, face: { ...solid, faces } };
  }
  return alone.face;
}

/** What a click would choose, or where it would put it, or why it can't do that. */
function foundAt(element: HTMLElement, mouse: Mouse): Found | string | undefined {
  const { draft } = useQuick.getState();
  if (!draft) return undefined;
  const { x, y } = pixelIn(element, mouse);
  const ray = rayAt(lensOf(element), x, y);
  if (asksForBase(draft)) return baseUnder(ray);
  // A plane goes on for ever, but a face ends.
  const far = FAR * useView.getState().pose.distance;
  const { base, spot } = draft;
  if (base && askFor(draft)) {
    if (!isOnFace(base)) return landing(element, mouse, ray, base, far);
    // Parts in front of it don't matter by now.
    const solid = openedUp(solidsBefore()).find(({ id }) => id === base.home);
    return solid && castRay([onlyFace(solid, base.on)], ray)
      ? landing(element, mouse, ray, base, Infinity)
      : BESIDE;
  }
  const made = usePreview.getState().preview?.step;
  // The solid itself is in front of what it stands on.
  if (made && castRay(visibleSolids(), ray)?.thing.name.startsWith(`${made}/`)) return undefined;
  const face = faceUnder(ray);
  if (typeof face === "string") return face;
  if (face) return landing(element, mouse, ray, face, Infinity);
  return spot && !isOnFace(spot) ? landing(element, mouse, ray, spot, far) : undefined;
}

export function aimStart(element: HTMLElement, mouse: Mouse | undefined) {
  const { draft, aimed: before } = useQuick.getState();
  const found = mouse ? foundAt(element, mouse) : undefined;
  const spot = typeof found === "object" ? found : undefined;
  const aimed = spot && { on: spot.on, home: spot.home, at: spot.at };
  if (aimed?.on !== before?.on || String(aimed?.at) !== String(before?.at))
    useQuick.setState({ aimed });
  // What it is only has to stand out while there is one to choose.
  const choice = asksForBase(draft) ? aimed : undefined;
  const isFace = choice !== undefined && isOnFace(choice);
  const called = choice && !isFace ? nameOf({ on: choice.on }, baseDocument()) : "";
  const name = spot?.name ?? called;
  if (useWindow.getState().hovered !== name) useWindow.setState({ hovered: name });
  hover(isFace ? { kind: "face", part: choice.home ?? "", name: choice.on } : null);
}

export function clickStart(element: HTMLElement, mouse: Mouse) {
  const found = foundAt(element, mouse);
  if (typeof found === "string") say(found);
  else if (found) {
    const { on, home, at } = found;
    say("");
    if (at) putAt({ on, home, at });
    else chooseBase({ on, home });
  }
}
