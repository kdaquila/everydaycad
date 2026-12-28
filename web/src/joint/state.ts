import { create } from "zustand";

import type { EcadFile, Joint, Revolute, UcsPlace } from "@/format";
import { isLinking } from "@/linking/state";
import type { Places } from "@/move/state";
import type { Taken } from "@/plane/state";
import type { JointRange, JointValues } from "@/server/messages";

export type Kind = Joint["kind"];

/** Where a joint sits on one of its parts. */
export interface Side {
  part: string;
  /** Nothing if only the part counts, as the parts stay where they are. */
  at?: Taken;
  /** What z goes by. Without one, it is the way up. */
  z?: Taken;
  /** What x goes by. That is the way that a slot goes. */
  x?: Taken;
}

/** All that can be chosen in the panel. */
export interface Choice {
  kind: Kind;
  sides: [Side | undefined, Side | undefined];
  /** Whether the parts stay where they are, instead of moving into place. */
  stays: boolean;
  /** Turns the second part over. */
  flip: boolean;
  /** The first place as it is measured from what was picked. All but `reverse` can be formulas. */
  x: string;
  y: string;
  offset: string;
  turn: string;
  reverse: boolean;
  /** Where it stops, in degrees and mm. Empty if it doesn't. All can be formulas. */
  leastTurn: string;
  mostTurn: string;
  leastSlide: string;
  mostSlide: string;
  /** For a hinge that has its line in numbers, until something is picked for it. */
  plain?: Pick<Revolute, "at" | "direction">;
}

/** The joint that is being made or changed. */
export interface Draft extends Choice {
  /** The joint, if it is there already. */
  id?: string;
  /** That joint the last time this looked, to notice when something else changes it. */
  before?: Joint;
  documentId: string;
  /** What the next click is for: a place on the first or second part, or the way of the slot. */
  slot: 0 | 1 | 2;
  /** Where its sliders were put, in degrees and mm. */
  to?: JointValues;
  /** How it started, to see whether anything was changed. */
  start: Choice;
}

/** What the engine made of it. */
export interface Look {
  /** The version of the file that it looked at. */
  file: EcadFile;
  /** Where the parts go. Nothing if they stay. */
  places?: Places;
  /** For parts that stay: what the joint has to say for that. */
  sits?: UcsPlace[];
  /** Why it can't be done like this. */
  problem?: string;
  /** What won't work after this, though it can be done. */
  warnings: string[];
  /** How far the joint is turned and slid. Nothing if it can't be, or if it holds nothing. */
  at?: JointValues;
  /** Its limits, with their formulas worked out. */
  turns?: JointRange;
  slides?: JointRange;
  /** Where its sliders were put when the engine was asked. */
  to?: JointValues;
}

/** The two ways that a joint can move with a slider: turning and sliding. */
export type Way = keyof JointValues;

/** Where a slider has the joint. */
export interface Slid {
  at: JointValues;
  places: Places;
}

interface JointState {
  draft?: Draft;
  /** What a click would take. Faces, edges and corners are lit up by `hover` as well. */
  aimed?: Taken;
  /** The last answer. It stays while a newer one is worked out, so that nothing jumps. */
  look?: Look;
  /** Where its sliders have it since that answer. */
  slid?: Slid;
  /** What is playing. Only the view shows that, and it is never kept. */
  play?: Partial<Slid> & { way: Way };
  /** OK was pressed, and it only waits for the engine. */
  isFinishing?: boolean;
}

export const useJoint = create<JointState>(() => ({}));

/** Where the parts are with this joint. Nothing if they stay. */
export const joinedPlaces = ({ look, slid, play }: JointState) =>
  play?.places ?? slid?.places ?? look?.places;

/** Whether the mouse is needed to pick what a joint sits on. */
export const isJointing = () => useJoint.getState().draft !== undefined;

/** Why nothing else can start meanwhile, beside a joint or a Motion Link. */
export const whyNotBesideJoint = () => {
  if (isJointing()) return "Finish the joint first.";
  return isLinking() ? "Finish the motion link first." : undefined;
};
