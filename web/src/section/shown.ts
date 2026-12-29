import { useMemo } from "react";

import { notInside, type ShownPart, shownParts, useShownParts } from "@/model/open";
import type { Solid } from "@/server/shapes";

import { type Cut, cutSolid, NO_OUTLINE, type Opened } from "./cut";
import { type Section, useSection } from "./state";

/** A part as far as the section leaves it. */
export interface VisiblePart extends ShownPart {
  /** All of it. This is the same one as `solid` if nothing was cut off. */
  whole: Solid;
  /** The lines around what the cut made. */
  outline: Float32Array[];
}

/** The plane that a section cuts along, facing what it takes away. */
export function cutOf({ base, length, isFlipped }: Section): Cut {
  const at = base.at.clone().addScaledVector(base.out, length);
  return { at, out: isFlipped ? base.out.clone().negate() : base.out.clone() };
}

/** What a part came to the last time, as the view and the mouse both ask, again and again. */
const known = new WeakMap<Solid, { key: string; opened: Opened | null }>();

function open(solid: Solid, cut: Cut) {
  const key = [...cut.at.toArray(), ...cut.out.toArray()].join();
  const last = known.get(solid);
  if (last?.key === key) return last.opened;
  const opened = cutSolid(solid, cut);
  known.set(solid, { key, opened });
  return opened;
}

function visible(parts: ShownPart[], cut: Cut | undefined): VisiblePart[] {
  return parts.flatMap((part) => {
    const opened = cut ? open(part.solid, cut) : { solid: part.solid, outline: NO_OUTLINE };
    return opened ? [{ ...part, ...opened, whole: part.solid }] : [];
  });
}

/** Where the view is cut open right now, if it is. */
export function cutNow() {
  const { section, isOn } = useSection.getState();
  return isOn && section ? cutOf(section) : undefined;
}

/** What is left to see and to click. Whatever is measured or looked up needs `shownParts` instead. */
export const visibleParts = () => visible(shownParts(), cutNow());
/** The same, of solids that aren't in the view, such as those from before a step. */
export function openedUp(solids: Solid[]) {
  const cut = cutNow();
  const there = notInside(solids);
  return cut ? there.flatMap((solid) => open(solid, cut)?.solid ?? []) : there;
}
export const visibleSolids = () => visibleParts().map(({ solid }) => solid);

export function useVisibleParts() {
  const parts = useShownParts();
  const section = useSection(({ section: made, isOn }) => (isOn ? made : undefined));
  return useMemo(() => visible(parts, section && cutOf(section)), [parts, section]);
}
