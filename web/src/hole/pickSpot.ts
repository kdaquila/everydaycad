import { solidsBefore } from "@/saving/solidsBefore";
import { hover } from "@/model/selection";
import { openedUp } from "@/section/shown";
import { startOn } from "@/sketch/mode";
import { meet, toPixel } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { say, useWindow } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { castRay, pickFace, rayAt } from "@/view/pick";

import { PICK_SPOT, radiusOf } from "./choices";
import { landOn } from "./landing";
import { placeOn } from "./look";
import { addSpot, isSameSpot, removeSpot } from "./mode";
import { useHole } from "./state";

/* The mouse in the 3D view, while spots for holes are picked. */

export interface Mouse {
  x: number;
  y: number;
  /** Turns snapping round while it is held, as in a sketch. */
  ctrlKey?: boolean;
}

/** How near the middle of a small hole counts as in it, in pixels. */
const REACH = 8;

/** Where a hole would go, the one that is there already, or why there can't be one. */
function spotAt(element: HTMLElement, mouse: Mouse) {
  const lens = lensOf(element);
  const { x, y } = pixelIn(element, mouse);
  const solids = openedUp(solidsBefore());
  const face = pickFace(solids, lens, x, y);
  // Where the view is cut open, there is no face.
  if (!face) return castRay(solids, rayAt(lens, x, y)) ? PICK_SPOT : undefined;
  const start = startOn(face, solidsBefore());
  if (typeof start === "string") return start;
  const { plane } = start.place;
  const hit = meet(plane, rayAt(lens, x, y));
  if (!hit) return undefined;
  const { draft } = useHole.getState();
  const spot = { on: start.on, part: face.part };
  const isOwn = draft && draft.on === spot.on && draft.part === spot.part;
  const taken = isOwn
    ? draft.spots.findIndex((at) => {
        const middle = toPixel(plane, at, lens);
        const isIn = Math.hypot(at[0] - hit.at[0], at[1] - hit.at[1]) < (radiusOf(draft) ?? 0);
        return isIn || Math.hypot(middle.x - x, middle.y - y) < REACH;
      })
    : -1;
  if (taken >= 0) return { ...spot, at: draft!.spots[taken]!, taken };
  const { at, name } = landOn(
    { solid: solidsBefore().find(({ id }) => id === spot.part), face: spot.on, plane },
    hit.at,
    {
      isOn: useSketch.getState().isSnapping !== Boolean(mouse.ctrlKey),
      toPixel: (place) => toPixel(plane, place, lens),
    },
  );
  // Snapping reaches further than the hole itself.
  const same = isOwn ? draft.spots.findIndex((each) => isSameSpot(each, at)) : -1;
  if (same >= 0) return { ...spot, at, taken: same };
  return { ...spot, at, name };
}

export function aimSpot(element: HTMLElement, mouse: Mouse | undefined) {
  const { draft, aimed: before } = useHole.getState();
  const found = mouse ? spotAt(element, mouse) : undefined;
  const spot = typeof found === "object" ? found : undefined;
  const isElsewhere = Boolean(
    spot &&
    draft?.spots.length &&
    (spot.on !== draft.on || spot.part !== draft.part) &&
    placeOn(draft),
  );
  const aimed = spot && !isElsewhere ? { on: spot.on, part: spot.part, at: spot.at } : undefined;
  if (aimed?.on !== before?.on || String(aimed?.at) !== String(before?.at))
    useHole.setState({ aimed });
  const name = !aimed ? "" : "taken" in spot! ? "Click to take this hole out" : (spot!.name ?? "");
  if (useWindow.getState().hovered !== name) useWindow.setState({ hovered: name });
  // The face only has to stand out while there is one to choose.
  const isChoosing = aimed && !draft?.spots.length;
  hover(isChoosing ? { kind: "face", part: aimed.part, name: aimed.on } : null);
}

export function clickSpot(element: HTMLElement, mouse: Mouse) {
  const spot = spotAt(element, mouse);
  if (typeof spot === "string") say(spot);
  else if (spot && "taken" in spot) removeSpot(spot.taken);
  else if (spot) addSpot(spot);
}
