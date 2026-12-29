import type { EcadDocument, Size } from "@/format";
import { limitsIn } from "@/joint/choice";
import { endsIn } from "@/linking/choice";
import type { End } from "@/linking/state";
import type { ExportMotion } from "@/server/messages";
import { awake } from "@/state/combining";
import { toSize } from "@/state/edits";

import { type Motion, useExport } from "./state";

/* The ready-made motion in a glTF file: what can be chosen, and what the engine is told. */

export const keyOf = ({ joint, move }: End) => `${move} ${joint}`;

/** Every way that a joint can go, by name. */
export function movesIn(document: EcadDocument) {
  const there = awake(document);
  const all = endsIn(there);
  return all.map((end) => {
    const name = there.joints.find(({ id }) => id === end.joint)?.name ?? end.joint;
    const isTwice = all.filter(({ joint }) => joint === end.joint).length > 1;
    return { end, name: isTwice ? `${name}, ${end.move}` : name };
  });
}

/** What was chosen, unless that joint is gone or in another document. */
export function motionIn(document: EcadDocument): Motion | undefined {
  const { format, motion } = useExport.getState();
  if (format !== "glb" || !motion) return undefined;
  return movesIn(document).some(({ end }) => keyOf(end) === keyOf(motion.end)) ? motion : undefined;
}

/** Where it starts and ends if nothing is typed. A slide that doesn't stop has no such place. */
export function endsOf(document: EcadDocument, { joint, move }: End): [Size?, Size?] {
  const found = document.joints.find(({ id }) => id === joint);
  const limits = found && limitsIn(found)[move === "turn" ? "angle" : "distance"];
  if (limits) return [limits.min, limits.max];
  return move === "turn" ? [0, 360] : [];
}

export function whyNoMotion(document: EcadDocument) {
  const motion = motionIn(document);
  if (!motion) return undefined;
  const [least, most] = endsOf(document, motion.end);
  if ((!motion.from.trim() && least === undefined) || (!motion.to.trim() && most === undefined))
    return "Type from where to where the joint goes, as it doesn't stop there by itself.";
  const seconds = Number(useExport.getState().seconds);
  return seconds > 0 && Number.isFinite(seconds)
    ? undefined
    : "Type how many seconds the motion takes.";
}

/** The same for the engine. It knows the limits, so those are left out. */
export function askedMotion(document: EcadDocument): ExportMotion | undefined {
  const motion = motionIn(document);
  if (!motion) return undefined;
  const { end, from, to } = motion;
  return {
    joint: end.joint,
    moves: end.move,
    ...(from.trim() && { start: toSize(from) }),
    ...(to.trim() && { end: toSize(to) }),
    seconds: Number(useExport.getState().seconds),
  };
}
