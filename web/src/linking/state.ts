import { create } from "zustand";

import type { EcadFile, MotionLink } from "@/format";
import type { Places } from "@/move/state";

/** What a joint does in a link: turn, or slide. */
export type Move = MotionLink["moves"][number];

/** One of the two joints, with what the link ties of it. */
export interface End {
  joint: string;
  move: Move;
}

/** All that can be chosen in the panel. */
export interface Choice {
  ends: [End | undefined, End | undefined];
  /** A number or a formula, as it was typed. */
  ratio: string;
  /** Whether the second one goes the opposite way. */
  reverse: boolean;
}

/** The Motion Link that is being made or changed. */
export interface Draft extends Choice {
  /** The link, if it is there already. */
  id?: string;
  /** That link the last time this looked, to notice when something else changes it. */
  before?: MotionLink;
  documentId: string;
  /** Which of the two the next click is for. */
  slot: 0 | 1;
  /** How it started, to see whether anything was changed. */
  start: Choice;
}

/** What the engine made of it. */
export interface Look {
  /** The version of the file that it looked at. */
  file: EcadFile;
  /** Why it can't be done like this. */
  problem?: string;
  /** Whether there is a joint to play it with. */
  canPlay: boolean;
}

interface LinkingState {
  draft?: Draft;
  /** The last answer. It stays while a newer one is worked out, so that nothing jumps. */
  look?: Look;
  /** What is playing. Only the view shows that, and it is never kept. */
  play?: { places?: Places };
  /** OK was pressed, and it only waits for the engine. */
  isFinishing?: boolean;
}

export const useLinking = create<LinkingState>(() => ({}));

/** Where the parts are while it plays. */
export const playedPlaces = ({ play }: LinkingState) => play?.places;

export const isLinking = () => useLinking.getState().draft !== undefined;
