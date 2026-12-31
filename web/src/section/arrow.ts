import type { Arrow } from "@/extrude/arrow";
import { plainSize } from "@/units/formula";

import { middleOfParts, typeDistance } from "./mode";
import { cutOf } from "./shown";
import { type Section, useSection } from "./state";

/* The arrow that moves a section. `extrude/arrow.ts` has the mouse for it. */

/** How long it is, as a part of the distance from the camera. */
const LENGTH = 0.085;

/**
 * It is in the middle of the parts, and points to what the cut takes away. There is none for a
 * formula, as dragging would throw that away.
 */
export function sectionArrow(
  far: number,
  section: Section | undefined = useSection.getState().section,
): Arrow | undefined {
  if (!section || plainSize(section.distance) === undefined) return undefined;
  const { at, out } = section.base;
  const middle = middleOfParts();
  const from = middle.addScaledVector(out, at.clone().sub(middle).dot(out));
  const start = from.clone().addScaledVector(out, section.length);
  const tip = start.clone().addScaledVector(cutOf(section).out, LENGTH * far);
  return { from, start, tip, out, distance: section.length };
}

export const dragSection = (distance: number) => typeDistance(String(distance + 0));
