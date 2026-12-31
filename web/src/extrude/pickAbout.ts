import { create } from "zustand";

import { itemIn, shownPlane } from "@/plane/bases";
import { closest, pixelOf } from "@/plane/pickBase";
import { solvedIn } from "@/sketch/built";
import { toSpace } from "@/sketch/plane";
import { baseDocument } from "@/saving/made";
import { sketchIn } from "@/state/file";
import { say, useWindow } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { CORNER_REACH } from "@/view/pick";

import { choose } from "./mode";
import { type Draft, useExtrude } from "./state";

/* Picking the point of its sketch that an extrude with an end size scales about. */

/** What a click would take, such as base/p1. */
export const useAimedAbout = create<{ aimed?: string }>(() => ({}));

function aimAt(aimed: string | undefined) {
  if (aimed === useAimedAbout.getState().aimed) return;
  useAimedAbout.setState({ aimed });
  useWindow.setState({ hovered: aimed ? nameOfPoint(aimed) : "" });
}

useExtrude.subscribe(({ draft }) => {
  if (!draft?.isPickingAbout) aimAt(undefined);
});

/** What to call it. */
export function nameOfPoint(about: string) {
  const { sketch, point } = itemIn(about) ?? {};
  if (!sketch || !point) return "A point that is gone";
  // What people see is the circle or arc, and not its center point.
  const isCenter = sketch.shapes.some((each) => "center" in each && each.center === point.id);
  return `${isCenter ? "Center" : "Point"} in ${sketch.name}`;
}

/** Every point that can be picked, and where it is in the view. */
export function pointsOf(draft: Draft | undefined) {
  const sketch = sketchIn(baseDocument(), draft?.sketch);
  const plane = sketch && shownPlane(sketch);
  if (!plane) return [];
  return [...solvedIn(sketch).points].map(([id, at]) => ({
    on: `${sketch.id}/${id}`,
    at: toSpace(plane, at),
  }));
}

function under(element: HTMLElement, mouse: { x: number; y: number }) {
  const { x, y } = pixelIn(element, mouse);
  const lens = lensOf(element);
  const points = pointsOf(useExtrude.getState().draft).map(({ on, at }) => {
    const pixel = pixelOf(at, lens);
    return { thing: on, off: Math.hypot(pixel.x - x, pixel.y - y) };
  });
  return closest(points, CORNER_REACH);
}

/** Lights up what a click would take. */
export const aimAbout = (element: HTMLElement, mouse: { x: number; y: number } | undefined) =>
  aimAt(mouse && under(element, mouse));

export function clickAbout(element: HTMLElement, mouse: { x: number; y: number }) {
  const about = under(element, mouse);
  if (about) choose({ about, isPickingAbout: false });
  else say("Click one of the points of the sketch.");
}
