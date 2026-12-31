import { useMemo } from "react";

import { hiddenByEye, hiddenNow, useHidden, useHiddenByEye } from "@/hiding/look";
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

// Without the hidden ones

const seen = (parts: ShownPart[], hidden: ReadonlySet<string>) =>
  hidden.size ? parts.filter(({ solid }) => !hidden.has(solid.id)) : parts;

/** The parts that aren't hidden, and all of each: what there is to look at and to light. */
export const wholeParts = () => seen(shownParts(), hiddenNow());

export function useWholeParts() {
  const parts = useShownParts();
  const hidden = useHidden();
  return useMemo(() => seen(parts, hidden), [parts, hidden]);
}

/**
 * The same, also while all bodies are switched off. Where they are is where the sketches and planes are too,
 * so the camera and the frame of a section go by these.
 */
export const partsAround = () => seen(shownParts(), hiddenByEye());

export function usePartsAround() {
  const parts = useShownParts();
  const hidden = useHiddenByEye();
  return useMemo(() => seen(parts, hidden), [parts, hidden]);
}

// As far as the section leaves them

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
export const visibleParts = () => visible(wholeParts(), cutNow());
/** The same, of solids that aren't in the view, such as those from before a step. */
export function openedUp(solids: Solid[]) {
  const cut = cutNow();
  const hidden = hiddenNow();
  const there = notInside(solids).filter(({ id }) => !hidden.has(id));
  return cut ? there.flatMap((solid) => open(solid, cut)?.solid ?? []) : there;
}
export const visibleSolids = () => visibleParts().map(({ solid }) => solid);

export function useVisibleParts() {
  const parts = useWholeParts();
  const section = useSection(({ section: made, isOn }) => (isOn ? made : undefined));
  return useMemo(() => visible(parts, section && cutOf(section)), [parts, section]);
}
