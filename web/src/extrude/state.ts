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

/** What a sweep goes along. */
export type Follows = "along" | "helix";

/** How long a helix is: by how often it goes round, or by how high it gets. */
export type Measures = "turns" | "height";

/** One piece of a path. */
export interface Piece {
  /** As in the file. */
  id: string;
  /** A shape of a sketch or an edge, by its name. */
  on: string;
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
  /** How far a helix goes along its axis in one turn. */
  pitch: string;
  /** How often a helix goes round. */
  coils: string;
  /** How far a helix goes along its axis in all. */
  height: string;
}

/** The extrude, revolve, sweep or cut that is being made or changed. The areas it takes are in `useAreas`. */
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
  follows: Follows;
  /** The path of a sweep, in the order of picking. */
  path: Piece[];
  corners: "sharp" | "round";
  measures: Measures;
  leftHanded: boolean;
  /** The face that an extrude goes up to, or what a revolve or a helix goes around. */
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
  /** Whether a click in the view picks the path, instead of areas. */
  isPickingPath: boolean;
  /** The piece of the path that the next click is for, by its id. */
  replacing?: string;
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

/** Whether it goes around an axis. */
export const goesRound = (draft: Pick<Draft, "kind" | "follows"> | undefined) =>
  draft?.kind === "revolve" || (draft?.kind === "sweep" && draft.follows === "helix");

/** Whether it goes up to or around something, which is its target. */
export const hasTarget = (draft: Pick<Draft, "kind" | "goes" | "follows">) =>
  goesRound(draft) || (draft.kind === "extrude" && draft.goes === "face");

/** Stands for every sketch that nothing is made of, beside the ids of other ones. */
export const PATHS = "+paths";

/** In what is kept: every sketch, as any of them can be picked. */
export const EVERY = "+every";

/**
 * The sketches whose lines stay in the view, by their ids, with spaces between them: the one that is
 * being turned, as one of them can be the axis, one that a point is being picked of, and those that a
 * sweep goes along or could go along.
 */
export function keptSketches({ draft }: ExtrudeState) {
  if (goesRound(draft) || draft?.isPickingAbout) return draft?.sketch;
  return draft?.kind === "sweep" ? pathSketches(draft) : undefined;
}

/** The same for a path: the sketches that it goes along, and those that it could go along. */
export function pathSketches({ path, isPickingPath }: Pick<Draft, "path" | "isPickingPath">) {
  const homes = new Set(path.map(({ on }) => on.split("/")[0]!));
  return [...homes, ...(isPickingPath ? [PATHS] : [])].join(" ");
}
