import { create } from "zustand";

import { pathSketches, type Piece } from "@/extrude/state";
import type { AlongPath, Extrude, Position } from "@/format";

export type Kind = "box" | "cylinder" | "sphere" | "pipe" | "coil";

/** The sizes, as they were typed. They can be formulas. */
export interface Sizes {
  /** Along the x of the sketch. This and the next are only for a box. */
  width: string;
  /** Along its y. */
  depth: string;
  /** For all but a box. That of a coil is measured to the middle of its wire. */
  diameter: string;
  /** Of a box or a cylinder. */
  height: string;
  /** How thick the wall of a pipe is. With 0, or nothing, it is a solid rod. */
  wall: string;
  /** How thick the wire of a coil is. */
  wire: string;
  /** How far a coil goes up in one turn. */
  pitch: string;
  /** How often it goes round. */
  turns: string;
}

/**
 * The sizes that each has, in the order of the panel. Those with a dimension in the sketch come
 * first, in the order that it has them.
 */
export const SIZES: Record<Kind, (keyof Sizes)[]> = {
  box: ["width", "depth", "height"],
  cylinder: ["diameter", "height"],
  sphere: ["diameter"],
  pipe: ["diameter", "wall"],
  coil: ["diameter", "wire", "pitch", "turns"],
};

/** What it stands on. */
export interface Base {
  /** A plane or a flat face, as the file calls it. */
  on: string;
  /** The part that is on, if any. */
  home?: string;
}

/** Where a click lands. */
export interface Spot extends Base {
  /** The middle of the solid, in a sketch on that. */
  at: Position;
}

/** The solid that is being made. */
export interface Draft extends Sizes {
  kind: Kind;
  /** The document it goes in. */
  documentId: string;
  /** Nothing until it is put somewhere. A pipe has a path instead. */
  spot?: Spot;
  /** The plane or face that was chosen, until a click says where on it. */
  base?: Base;
  /** Whether it stands somewhere, but another plane or face is being chosen for it. */
  isChoosingBase?: boolean;
  /** What a pipe goes along, in the order of picking. */
  path: Piece[];
  /** How a pipe goes round a sharp turn. */
  corners: NonNullable<AlongPath["corners"]>;
  /** Whether a click in the view picks the path. */
  isPickingPath: boolean;
  operation: Extrude["operation"];
  /** Whether someone chose that. Until then it goes by what is clicked. */
  isOperationChosen: boolean;
  /** What it adds to or cuts. */
  part?: string;
  /** Whether it goes against the way that the plane or face faces. */
  reverse: boolean;
  /** Whether anything was chosen or typed here. */
  isTouched: boolean;
}

interface QuickState {
  draft?: Draft;
  /** What a click would choose, and where that would put it if that is what the click is for. */
  aimed?: Base & Partial<Pick<Spot, "at">>;
}

export const useQuick = create<QuickState>(() => ({}));

/** Whether one of the quick solids is open. */
export const isQuick = () => useQuick.getState().draft !== undefined;

/** The pipe that is being made, if it is one. */
export const pipeOf = ({ draft }: QuickState) => (draft?.kind === "pipe" ? draft : undefined);

/** The sketches whose lines stay in the view for it. See `keptSketches`. */
export function keptForPipe(state: QuickState) {
  const pipe = pipeOf(state);
  return pipe && pathSketches(pipe);
}
