import { create } from "zustand";

import { areaSeenAt } from "@/area/drawn";
import type { AreaShape, SketchPlane } from "@/server/messages";
import { notHidden } from "@/hiding/look";
import { useBuilt } from "@/sketch/built";
import { eyeOn } from "@/sketch/eye";
import { meet, planeOf } from "@/sketch/plane";
import { baseDocument } from "@/saving/made";
import { sketchIn } from "@/state/file";
import { useWindow } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { rayAt } from "@/view/pick";

import { chooseSketch } from "./mode";
import { useExtrude } from "./state";

/* Picking a sketch in the 3D view, by clicking one of its areas. */

interface Aimed {
  sketch: string;
  plane: SketchPlane;
  area: AreaShape;
}

/** The area under the mouse, of any sketch. */
export const useAimed = create<{ aimed?: Aimed }>(() => ({}));

// It can also be over, or be picked from the list, while one is lit up.
useExtrude.subscribe(({ draft }) => {
  if ((!draft || draft.sketch) && useAimed.getState().aimed)
    useAimed.setState({ aimed: undefined });
});

function under(element: HTMLElement, mouse: { x: number; y: number }): Aimed | undefined {
  const { x, y } = pixelIn(element, mouse);
  const ray = rayAt(lensOf(element), x, y);
  const { sketches } = useBuilt.getState();
  const found = notHidden(baseDocument()?.steps ?? []).flatMap((step) => {
    const shape = step.kind === "sketch" ? sketches.get(step.id) : undefined;
    if (!shape) return [];
    const plane = planeOf(shape.plane);
    const spot = meet(plane, ray);
    const area = spot && areaSeenAt(step.id, spot.at, eyeOn(plane));
    if (!area || area.problem) return [];
    return [{ aimed: { sketch: step.id, plane: shape.plane, area }, distance: spot.distance }];
  });
  // The sketches are all drawn over the parts, so the closest one is the one to take.
  return found.toSorted((a, b) => a.distance - b.distance)[0]?.aimed;
}

export function aimSketch(element: HTMLElement, mouse: { x: number; y: number } | undefined) {
  const aimed = mouse && under(element, mouse);
  if (aimed?.area === useAimed.getState().aimed?.area) return;
  useAimed.setState({ aimed });
  const name = sketchIn(baseDocument(), aimed?.sketch)?.name;
  useWindow.setState({ hovered: name ? `Area of ${name}` : "" });
}

export function clickSketch(element: HTMLElement, mouse: { x: number; y: number }) {
  const found = under(element, mouse);
  if (!found) return;
  useAimed.setState({ aimed: undefined });
  chooseSketch(found.sketch, found.area);
}
