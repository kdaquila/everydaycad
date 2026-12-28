import { create } from "zustand";

import type { EcadFile, PartPlace } from "@/format";
import type { Author } from "@/server/messages";

/** Where parts go, by their ids. Nothing for one that goes back to where it was drawn. */
export type Places = Readonly<Record<string, PartPlace | undefined>>;

export type Axis = "X" | "Y" | "Z";
export const AXES: Axis[] = ["X", "Y", "Z"];

/** Moves a part along the document's axes, and turns it around a line through its middle. */
export interface Shift {
  /** In mm, along X, Y and Z. */
  by: [number, number, number];
  /** In degrees. */
  angle: number;
  around: Axis;
}

/** What a drag has hold of: an arrow, a ring, or the part itself. */
export type Handle = { kind: "move" | "turn"; axis: Axis } | { kind: "part" };

/** What is being dragged. */
interface Drag {
  part: string;
  /** What the file said before it. */
  before?: PartPlace;
  /** Where the part was before it. Joints can have put it somewhere else than the file says. */
  start?: PartPlace;
  handle: Handle;
  shift: Shift;
  /** If joints decide where it goes. Then others move along. */
  joined?: Joined;
}

export interface Joined {
  /** The file before the drag. */
  file: EcadFile;
  /** Where the parts were before it. */
  from: (part: string) => PartPlace | undefined;
  /** Whether the mouse let go, and only the last bit of the way is left. */
  isEnding?: true;
  /** Who else changed the file meanwhile. */
  others: Author[];
}

interface MoveState {
  /** Whether the tool is on. Then the mouse moves the part that is selected. */
  isOn: boolean;
  /** The axis that a typed angle goes around. */
  around: Axis;
  drag?: Drag;
  /** Where parts are during a drag, which the file only gets to know at the end. */
  moving?: Places;
}

export const useMove = create<MoveState>(() => ({ isOn: false, around: "Z" }));

export const isMoving = () => useMove.getState().isOn;
