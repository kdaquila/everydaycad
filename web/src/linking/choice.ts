import type { EcadDocument, Joint, MotionLink } from "@/format";
import { isSame } from "@/isSame";
import { waysOf } from "@/joint/choice";
import { toSize } from "@/state/edits";

import type { Choice, Draft, End, Move } from "./state";

/* What can be chosen for a Motion Link, and what that is in the file. */

export const FRESH: Choice = { ends: [undefined, undefined], ratio: "1", reverse: false };

/** What a joint can do in a link. A ball joint has no single way to turn. */
export const movesOf = ({ kind }: Joint): Move[] =>
  waysOf(kind).map((way) => (way === "angle" ? "turn" : "slide"));

/** Every joint that can be in a link, once for each thing that it does. */
export const endsIn = ({ joints }: EcadDocument): End[] =>
  joints.flatMap((joint) => movesOf(joint).map((move) => ({ joint: joint.id, move })));

export const choiceOf = ({ joints, moves, ratio, reverse }: MotionLink): Choice => ({
  ends: [
    { joint: joints[0], move: moves[0] },
    { joint: joints[1], move: moves[1] },
  ],
  ratio: String(ratio),
  reverse: reverse ?? false,
});

export const isChanged = ({ ends, ratio, reverse, start }: Draft) =>
  !isSame({ ends, ratio: ratio.trim(), reverse }, { ...start, ratio: start.ratio.trim() });

/** Whether one of them turns and the other slides. Then the ratio is in mm for each turn. */
export const isMixed = ({ ends: [one, two] }: Choice) =>
  one !== undefined && two !== undefined && one.move !== two.move;

/** The link as it goes in the file, once both joints are known. */
export function linkOf(draft: Draft, id: string, name: string): MotionLink | undefined {
  const [one, two] = draft.ends;
  if (!one || !two) return undefined;
  const { reverse: _, ...before } = draft.before ?? { id, name };
  return {
    ...before,
    joints: [one.joint, two.joint],
    moves: [one.move, two.move],
    ratio: toSize(draft.ratio),
    ...(draft.reverse && { reverse: true }),
  };
}

/** With this joint for the next click, or why it can't be. */
export function withJoint(draft: Draft, joint: Joint): Partial<Draft> | string {
  const { ends, slot } = draft;
  const other = ends[slot === 0 ? 1 : 0];
  const moves = movesOf(joint);
  if (!moves.length)
    return `${joint.name} has no single way to turn or slide, so it can't be linked.`;
  // The same joint twice is a screw, if it both turns and slides.
  const move = moves.find((each) => other?.joint !== joint.id || other.move !== each);
  if (!move) return `${joint.name} is in the link already. Pick another joint.`;
  return withEnd(draft, { joint: joint.id, move });
}

/** With this for the next click, which goes on to the other one if that is still empty. */
export function withEnd({ ends, slot }: Draft, end: End, at = slot): Partial<Draft> {
  const next: Choice["ends"] = at === 0 ? [end, ends[1]] : [ends[0], end];
  const other = at === 0 ? 1 : 0;
  return { ends: next, slot: next[other] ? at : other };
}

/** What the ratio means, in a sentence. */
export function meaningOf(draft: Draft, nameOf: (id: string) => string) {
  const [one, two] = draft.ends;
  if (!one || !two) return undefined;
  const [first, second] = [nameOf(one.joint), nameOf(two.joint)];
  if (one.joint === two.joint) return "How far it slides in one full turn: the pitch of a screw.";
  if (one.move === two.move) {
    const verb = one.move === "turn" ? "turns" : "slides";
    const teeth =
      one.move === "turn" ? " For gears, teeth of the first / teeth of the second." : "";
    return `How far ${second} ${verb} while ${first} ${verb} by 1.${teeth}`;
  }
  const [turning, sliding] = one.move === "turn" ? [first, second] : [second, first];
  return `How far ${sliding} slides while ${turning} turns once.`;
}
