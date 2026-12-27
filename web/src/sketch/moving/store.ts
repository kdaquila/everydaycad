import { create } from "zustand";

import type { Position, Sketch } from "@/format";
import type { TurnHeld } from "@/server/messages";

/* What goes on with moving, turning and copying. `state.ts` changes it. */

/** What is selected, and what the engine says about turning it. */
export interface Held {
  sketch: Sketch;
  items: string[];
  answer: TurnHeld;
}

interface Turning {
  held: Held;
  /** How far it is turned now, in degrees. */
  angle: number;
}

interface Moving {
  /** The middle that the mouse is on, by the lines around it. */
  aimed?: string[];
  held?: Held;
  turning?: Turning;
  /** How far a copy has been dragged, while that goes on. */
  copied?: Position;
  /** Whether it shows what can be done about something that can't turn. */
  isOffering: boolean;
}

export const useMoving = create<Moving>(() => ({ isOffering: false }));
