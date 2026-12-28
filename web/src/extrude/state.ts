import { create } from "zustand";

import type { Extrude } from "@/format";
import type { FromSketch } from "@/state/edits";

/** How far an extrude goes, as the panel asks it. */
export type Goes = "distance" | "face" | "next" | "all";

/** How far a revolve turns. "both" is half of the angle each way. */
export type Turns = "full" | "angle" | "both";

/** How an extrude gets narrower or wider: by the angle of its sides, or by how big it ends. */
export type NarrowsBy = "taper" | "size";

/** One width of an extrude. It has either `out` or `diameter`, which can both be empty. */
export interface TypedWidth {
  /** As in the file. */
  id: string;
  /** Empty when its taper says how deep it is. */
  depth: string;
  out?: string;
  diameter?: string;
  /** In degrees. Empty when its sides are straight. */
  taper: string;
}

/** What has been typed. Each can be a formula. */
export interface Typed {
  distance: string;
  /** How far it goes the other way too. Empty when it doesn't. */
  back: string;
  /** How far it turns, in degrees. */
  angle: string;
  /** How much its sides lean, in degrees. Empty when they don't. */
  taper: string;
  /** How big it ends, in percent of the sketch. */
  endSize: string;
  widths: TypedWidth[];
}

/** The extrude, revolve or cut that is being made or changed. The areas it takes are in `useAreas`. */
export interface Draft extends Typed {
  kind: FromSketch["kind"];
  /** The step, if it is there already. */
  id?: string;
  /** What that step was the last time this looked, to notice when something else changes it. */
  before?: FromSketch;
  /** The document it goes in. */
  documentId: string;
  /** Nothing until one is picked. */
  sketch?: string;
  operation: Extrude["operation"];
  /** What it adds to or cuts. A new part gets one of its own, unless its sketch is in an empty one. */
  part?: string;
  goes: Goes;
  turns: Turns;
  /** The face that an extrude goes up to, or what a revolve turns around. */
  target?: string;
  /** What that was, until it went away. */
  lost?: string;
  /** Which of the two the file gets. What was typed for the other one is kept while this is open. */
  narrowsBy: NarrowsBy;
  /** The point of the sketch that an end size scales about. Nothing for the middle of each area. */
  about?: string;
  /** As in the file. The panel shows whether it is the other way than usual. */
  reverse: boolean;
  keepsLines: boolean;
  /** Whether a click in the view picks the target, instead of areas. */
  isPickingTarget: boolean;
  /** Whether a click in the view picks the point to scale about. */
  isPickingAbout: boolean;
  /** Whether anything was chosen or typed here. */
  isTouched: boolean;
}

interface ExtrudeState {
  draft?: Draft;
}

export const useExtrude = create<ExtrudeState>(() => ({}));

export const isExtruding = () => useExtrude.getState().draft !== undefined;

/** Whether one of this kind is open. */
export const isMaking = (kind: Draft["kind"]) => useExtrude.getState().draft?.kind === kind;

/** Why another tool can't start, as that would throw away what was chosen. */
export function whyNotBesideExtrude() {
  const { draft } = useExtrude.getState();
  return draft && `Finish the ${draft.kind} first.`;
}

/**
 * The sketch whose lines stay in the view: the one that is being turned, as one of them can be the
 * axis, or one that a point is being picked of.
 */
export const turnedSketch = ({ draft }: ExtrudeState) =>
  draft?.kind === "revolve" || draft?.isPickingAbout ? draft.sketch : undefined;
