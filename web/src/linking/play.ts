import { placesFrom } from "@/joint/look";
import type { JointValues } from "@/server/messages";
import { useServer } from "@/server/store";
import { say } from "@/state/window";

import { isLooked } from "./look";
import { type Draft, useLinking } from "./state";

/* Playing a Motion Link. The engine moves one of its joints, and the other one goes along. */

const { getState: get, setState: set } = useLinking;

/** Degrees in a second. */
const SPEED = 120;
/** How far it goes before it turns back: full turns, or mm if both slide. Gears just go on. */
const TURNS = 2;
const SLIDE = 40;
/** The longest time that one picture stands for, in seconds. */
const LONGEST = 0.1;

const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));

export const stopPlay = () => set({ play: undefined });

/** What moves, how far each way and how fast. The engine drives the joint that turns, if one does. */
export function rangeOf({ ends }: Draft) {
  const turning = ends.filter((end) => end?.move === "turn").length;
  if (!turning) return { way: "distance", far: SLIDE, speed: SLIDE } as const;
  return { way: "angle", far: turning === 2 ? Infinity : 360 * TURNS, speed: SPEED } as const;
}

async function drive(to: JointValues) {
  const { look } = get();
  const reply = await useServer.getState().askJoints("drive_joint", { to, is_play: true });
  return get().look === look && isLooked(look) ? reply : undefined;
}

/** Plays until it is stopped, and turns back wherever something stops it. */
export async function startPlay() {
  const { draft, look } = get();
  if (!draft || !look?.canPlay) return;
  const { way, far, speed } = rangeOf(draft);
  let mine: ReturnType<typeof get>["play"] = {};
  set({ play: mine });
  const isMine = () => get().play === mine;
  const start = await drive({});
  if (!isMine() || !start || typeof start === "string") {
    if (isMine()) stopPlay();
    return;
  }
  const first = start.at[way] ?? 0;
  let at = first;
  let forth = 1;
  let blocked = 0;
  let before = await nextFrame();
  while (isMine()) {
    const now = await nextFrame();
    const seconds = Math.min(Math.max((now - before) / 1000, 0.001), LONGEST);
    before = now;
    if (!isMine()) return;
    const by = speed * seconds;
    const to = Math.min(
      first + far,
      Math.max(first - (far === Infinity ? far : 0), at + forth * by),
    );
    const reply = await drive({ [way]: to });
    if (!isMine()) return;
    if (!reply || typeof reply === "string") {
      stopPlay();
      say(reply ?? "");
      return;
    }
    const last = at;
    at = reply.at[way] ?? at;
    if (!reply.is_there || to === first + far || (to === first && forth < 0)) forth = -forth;
    blocked = Math.abs(at - last) > 1e-3 * by ? 0 : blocked + 1;
    if (blocked === 3) {
      stopPlay();
      say("Something holds these joints, so they can't move.");
      return;
    }
    mine = { places: placesFrom(reply.parts) };
    set({ play: mine });
  }
}
