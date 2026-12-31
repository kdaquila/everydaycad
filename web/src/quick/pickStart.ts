import { landOn } from "@/hole/landing";
import { solidsBefore } from "@/saving/solidsBefore";
import type { Mouse } from "@/hole/pickSpot";
import { usePreview } from "@/model/preview";
import { hover } from "@/model/selection";
import { drawnPlanes, nameOf } from "@/plane/bases";
import { notHidden } from "@/hiding/look";
import { openedUp, visibleSolids } from "@/section/shown";
import { startOn } from "@/sketch/mode";
import { squareAt } from "@/sketch/originPlanes";
import { meet, type Plane, toPixel } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { baseDocument } from "@/saving/made";
import { say, useWindow } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { castRay, rayAt } from "@/view/pick";
import { useView } from "@/view/view";

import { PICK_START, planeOn } from "./choices";
import { putAt } from "./mode";
import { type Spot, useQuick } from "./state";

/* The mouse in the 3D view, while a plane or a face is picked for a quick solid. */

/** How far away a click on a plane still counts, in times how far the camera is from its target. */
const FAR = 3;

/** Where it would go, or why it can't go there. */
function spotAt(
  element: HTMLElement,
  mouse: Mouse,
): (Spot & { name?: string }) | string | undefined {
  const lens = lensOf(element);
  const { x, y } = pixelIn(element, mouse);
  const ray = rayAt(lens, x, y);
  const { pose } = useView.getState();
  const land = (on: string, home: string | undefined, plane: Plane, far = Infinity) => {
    const hit = meet(plane, ray);
    if (!hit || hit.distance > far) return undefined;
    const solid = solidsBefore().find(({ id }) => id === home);
    const how = {
      isOn: useSketch.getState().isSnapping !== Boolean(mouse.ctrlKey),
      toPixel: (place: Spot["at"]) => toPixel(plane, place, lens),
    };
    const { at, name } = landOn({ solid, face: on, plane }, hit.at, how);
    return { on, home, at, name };
  };
  const { draft } = useQuick.getState();
  const now = draft?.spot;
  const plane = now && planeOn(now);
  if (!plane) {
    // The planes are drawn over the parts.
    const planes = notHidden(drawnPlanes());
    const on = squareAt(pose, ray, planes);
    const picked = on ? planeOn({ on }) : undefined;
    if (on && picked) return land(on, planes.find((each) => each.on === on)?.part, picked);
  }
  const made = usePreview.getState().preview?.step;
  // The solid itself is in front of what it stands on.
  if (plane && made && castRay(visibleSolids(), ray)?.thing.name.startsWith(`${made}/`))
    return undefined;
  const thing = castRay(openedUp(solidsBefore()), ray)?.thing;
  if (thing) {
    const start = startOn(thing, solidsBefore());
    // Where the view is cut open, there is no face.
    if (typeof start === "string") return thing.kind === "face" ? start : PICK_START;
    return land(start.on, thing.part, start.place.plane);
  }
  // A plane goes on for ever, but a face ends.
  const isFace = now && placeIsFace(now);
  return now && plane && !isFace ? land(now.on, now.home, plane, FAR * pose.distance) : undefined;
}

const placeIsFace = ({ on, home }: Spot) =>
  solidsBefore().some(({ id, faces }) => id === home && faces.some(({ name }) => name === on));

export function aimStart(element: HTMLElement, mouse: Mouse | undefined) {
  const { draft, aimed: before } = useQuick.getState();
  const found = mouse ? spotAt(element, mouse) : undefined;
  const spot = typeof found === "object" ? found : undefined;
  const aimed = spot && { on: spot.on, home: spot.home, at: spot.at };
  if (aimed?.on !== before?.on || String(aimed?.at) !== String(before?.at))
    useQuick.setState({ aimed });
  const isFace = aimed !== undefined && placeIsFace(aimed);
  const isPlaced = Boolean(draft?.spot && planeOn(draft.spot));
  const called = aimed && !isFace && !isPlaced ? nameOf({ on: aimed.on }, baseDocument()) : "";
  const name = spot?.name ?? called;
  if (useWindow.getState().hovered !== name) useWindow.setState({ hovered: name });
  // The face only has to stand out while there is one to choose.
  hover(isFace && !isPlaced ? { kind: "face", part: aimed.home ?? "", name: aimed.on } : null);
}

export function clickStart(element: HTMLElement, mouse: Mouse) {
  const spot = spotAt(element, mouse);
  if (typeof spot === "string") say(spot);
  else if (spot) {
    say("");
    putAt({ on: spot.on, home: spot.home, at: spot.at });
  }
}
