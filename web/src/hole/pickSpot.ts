import { Vector3 } from "three";

import type { Position } from "@/format";
import { hover } from "@/model/selection";
import { openedUp } from "@/section/shown";
import { startOn } from "@/sketch/mode";
import { meet, type Plane, toPixel, toSketch } from "@/sketch/plane";
import { snap, type SnapPoint } from "@/sketch/snap";
import { useSketch } from "@/sketch/state";
import { say, useWindow } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { gridStep } from "@/view/orbit";
import { castRay, pickFace, rayAt } from "@/view/pick";
import { useView } from "@/view/view";

import { PICK_SPOT, radiusOf } from "./choices";
import { placeOn, savedSolids } from "./look";
import { addSpot, removeSpot } from "./mode";
import { type Aimed, useHole } from "./state";

/* The mouse in the 3D view, while spots for holes are picked. */

export interface Mouse {
  x: number;
  y: number;
  /** Turns snapping round while it is held, as in a sketch. */
  ctrlKey?: boolean;
}

/** How near the middle of a small hole counts as in it, in pixels. */
const REACH = 8;

/** The middle of a face, and of every round edge on it. */
function pointsOn({ on, part }: Pick<Aimed, "on" | "part">, plane: Plane): SnapPoint[] {
  const solid = savedSolids().find(({ id }) => id === part);
  const index = solid?.faces.findIndex(({ name }) => name === on) ?? -1;
  const middle = solid?.faces[index]?.center;
  const at = (place: [number, number, number]) => toSketch(plane, new Vector3(...place));
  return [
    ...(solid?.edges ?? []).flatMap(({ center, faces }) =>
      center && faces.includes(index) ? [{ at: at(center), name: "Center" }] : [],
    ),
    ...(middle ? [{ at: at(middle), name: "Middle of the face" }] : []),
    { at: [0, 0], name: "Origin" },
  ];
}

/** Where a hole would go, the one that is there already, or why there can't be one. */
function spotAt(element: HTMLElement, mouse: Mouse) {
  const lens = lensOf(element);
  const { x, y } = pixelIn(element, mouse);
  const solids = openedUp(savedSolids());
  const face = pickFace(solids, lens, x, y);
  // Where the view is cut open, there is no face.
  if (!face) return castRay(solids, rayAt(lens, x, y)) ? PICK_SPOT : undefined;
  const start = startOn(face, savedSolids());
  if (typeof start === "string") return start;
  const { plane } = start.place;
  const hit = meet(plane, rayAt(lens, x, y));
  if (!hit) return undefined;
  const { draft } = useHole.getState();
  const spot = { on: start.on, part: face.part };
  const taken =
    draft && draft.on === spot.on && draft.part === spot.part
      ? draft.spots.findIndex((at) => {
          const middle = toPixel(plane, at, lens);
          const isIn = Math.hypot(at[0] - hit.at[0], at[1] - hit.at[1]) < (radiusOf(draft) ?? 0);
          return isIn || Math.hypot(middle.x - x, middle.y - y) < REACH;
        })
      : -1;
  if (taken >= 0) return { ...spot, at: draft!.spots[taken]!, taken };
  const { at, name } = snap(
    hit.at,
    { points: pointsOn(spot, plane), lines: [] },
    {
      isOn: useSketch.getState().isSnapping !== Boolean(mouse.ctrlKey),
      step: {
        size: gridStep(useView.getState().pose.distance),
        shows: useWindow.getState().showGrid,
      },
      toPixel: (place: Position) => toPixel(plane, place, lens),
    },
  );
  return { ...spot, at, name };
}

export function aimSpot(element: HTMLElement, mouse: Mouse | undefined) {
  const { draft, aimed: before } = useHole.getState();
  const found = mouse ? spotAt(element, mouse) : undefined;
  const spot = typeof found === "object" ? found : undefined;
  const isElsewhere = Boolean(
    spot && draft?.spots.length && spot.on !== draft.on && placeOn(draft),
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
