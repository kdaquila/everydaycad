import { Box3, Vector3 } from "three";

import { isSame } from "@/isSame";
import type { JointValues } from "@/server/messages";
import type { Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument } from "@/state/file";
import { say } from "@/state/window";

import { waysOf } from "./choice";
import { isLooked, placesFrom } from "./look";
import { type Draft, type Look, type Slid, useJoint, type Way } from "./state";

/*
 * The sliders of a joint, and playing it. The engine moves the joint that it was last asked about,
 * with all that hangs on it, as far as limits and other joints let it. Nothing is in the file until
 * OK. What a slider does is kept then, and what is played goes back as soon as it stops.
 */

const { getState: get, setState: set } = useJoint;

// How far a slider goes

export interface Track {
  min: number;
  max: number;
  /** How finely it moves. */
  step: number;
  /** Whether it goes round and round. */
  isEndless: boolean;
}

/** 1, 2 or 5, or that times 10, 100 and so on: the nearest one that isn't smaller. */
function roundUp(size: number) {
  const ten = 10 ** Math.floor(Math.log10(size));
  return ten * ([1, 2, 5].find((each) => each * ten >= size * (1 - 1e-9)) ?? 10);
}

/** The longest side of a part, only to know about how far a slider should go. */
const longest = ({ positions }: Solid) =>
  Math.max(...new Box3().setFromArray(positions).getSize(new Vector3()).toArray(), 0);

/** From where to where the slider goes: between the limits, or as far as makes sense. */
export function trackOf(draft: Draft, look: Look, way: Way): Track | undefined {
  const at = look.at?.[way];
  if (at === undefined) return undefined;
  if (way === "angle") {
    const { min = -Infinity, max = Infinity } = look.turns ?? {};
    // Nothing counts full turns, so limits that far apart don't stop it.
    if (max - min >= 360 - 1e-6) return { min: -180, max: 180, step: 1, isEndless: true };
    return { min, max, step: stepIn(min, max, 1), isEndless: false };
  }
  const ids = draft.sides.map((side) => side?.part);
  const parts = useServer.getState().solids?.parts.filter(({ id }) => ids.includes(id)) ?? [];
  const far = roundUp(Math.max(...parts.map(longest), 1));
  const { min, max } = look.slides ?? {};
  const low = min ?? Math.min(max === undefined ? -far : max - far, at);
  const high = max ?? Math.max(min === undefined ? far : min + far, at);
  const step = stepIn(low, high, roundUp(Math.max(high - low, 0.001) / 500));
  return { min: low, max: high, step, isEndless: false };
}

/** About this step, such that both ends can be reached. */
const stepIn = (min: number, max: number, about: number) =>
  max > min ? (max - min) / Math.max(Math.round((max - min) / about), 10) : about;

/** Where the mouse put a slider, on a round number unless that is an end. */
export function tidied(value: number, { min, max, step }: Track) {
  if (value - min < step / 2) return min;
  if (max - value < step / 2) return max;
  const by = roundUp(step / 2);
  return Math.min(max, Math.max(min, Number((Math.round(value / by) * by).toFixed(6))));
}

/** Where the joint is now, for its sliders. */
export const valuesNow = ({
  look,
  slid,
  play,
}: Pick<ReturnType<typeof get>, "look" | "slid" | "play">): JointValues =>
  play?.at ?? slid?.at ?? look?.at ?? {};

/** How many full turns it is past what the slider shows. Right at an end, it is on this side of it. */
const turnsOf = (angle: number) =>
  Math.sign(angle) * Math.max(0, Math.ceil(Math.abs(angle) / 360 - 0.5 - 1e-6));

/** The angle that a slider shows, for one that was counted past a full turn. */
export const withinTurn = (angle: number) => angle - 360 * turnsOf(angle);

/** Whether Motion Links tie how far this joint turns to how far it slides, as in a screw. */
function isScrew({ id }: Draft) {
  const links = currentDocument()?.links ?? [];
  const found = new Set([`turn ${id}`]);
  for (const _ of links)
    for (const { joints, moves } of links) {
      const ends = [`${moves[0]} ${joints[0]}`, `${moves[1]} ${joints[1]}`];
      if (ends.some((end) => found.has(end))) for (const end of ends) found.add(end);
    }
  return found.has(`slide ${id}`);
}

/** The angle that a slider means. A screw that was slid along has made full turns, and keeps them. */
function counted(value: number) {
  const turns = turnsOf(valuesNow({ ...get(), play: undefined }).angle ?? 0);
  // The very end would already be the next turn.
  return turns ? Math.min(Math.max(value, -179.99), 179.99) + 360 * turns : value;
}

// Moving it

/** Moves the joint in the engine. `isPlay` is only to look at. */
async function drive(to: JointValues, isPlay: boolean) {
  const { look } = get();
  const reply = await useServer.getState().askJoints("drive_joint", { to, is_play: isPlay });
  // What comes too late is about a joint that isn't there any more like that.
  if (get().look !== look || !isLooked(look)) return undefined;
  if (typeof reply === "string") return reply;
  return { at: reply.at, places: placesFrom(reply.parts), isThere: reply.is_there };
}

let isBusy = false;
/** Whether the engine still has to say where a slider has the parts. */
export const isSliding = () => isBusy;

/** The last thing that a slider asked for, and which answer of the engine that was about. */
let done: { to?: JointValues; look?: Look } = {};

const isNew = () => {
  const { draft, look } = get();
  if (!draft?.to || !look?.at || !isLooked(look)) return false;
  return !isSame(draft.to, done.look === look ? done.to : look.to);
};

/** One question at a time, and the next one goes to where the slider is by then. */
async function follow() {
  if (isBusy) return;
  isBusy = true;
  let slid: Slid | undefined;
  while (isNew()) {
    const { draft, look } = get();
    const to = draft?.to ?? {};
    const reached = await drive(to, false);
    if (reached === undefined) continue;
    done = { to, look };
    if (typeof reached === "string") {
      say(reached);
      set({ isFinishing: false }); // OK would wait for good.
      break;
    }
    slid = { at: reached.at, places: reached.places };
    if (isNew()) set({ slid });
  }
  isBusy = false;
  // Last, as OK may be waiting for this.
  if (slid && get().look === done.look && get().draft) set({ slid });
}

/** Puts a slider somewhere. */
export function slideTo(way: Way, value: number) {
  const { draft, look } = get();
  if (!draft) return;
  // What a screw is told last is what counts, as both go together.
  const isTied = isScrew(draft);
  const others = isTied ? {} : draft.to;
  const isRound = way === "angle" && look && trackOf(draft, look, way)?.isEndless;
  const to = isTied && isRound ? counted(value) : value;
  set({
    draft: { ...draft, to: { ...others, [way]: to } },
    play: undefined,
    isFinishing: false,
  });
  void follow();
}

// The sliders can have moved on while the engine looked at something else.
useJoint.subscribe((now, before) => {
  if (now.look !== before.look) void follow();
});

// Playing

/** Degrees in a second. */
const SPEED = 90;
/** Seconds from one end to the other, for what doesn't turn far or slides. */
const SWAY = 1.5;
/** The longest time that one picture stands for, in seconds. A window in the background has none. */
const LONGEST = 0.1;

const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));

export const stopPlay = () => set({ play: undefined });

/**
 * Turns the joint round and round, or moves it to and fro between where it stops. That can also be
 * where another joint holds it.
 */
export async function startPlay(way: Way) {
  stopPlay();
  const { draft, look } = get();
  const track = draft && look && trackOf(draft, look, way);
  if (!track) return;
  const mine = { way };
  set({ play: mine });
  let shown: ReturnType<typeof get>["play"] = mine;
  const isMine = () => get().play === shown;
  // It starts from where the sliders have it.
  while (isSliding()) await nextFrame();
  if (isMine()) await drive({}, false);
  const wide = track.max - track.min;
  const speed = way === "angle" ? Math.min(SPEED, wide / SWAY) : wide / SWAY;
  let at = valuesNow({ ...get(), play: undefined })[way] ?? 0;
  let forth = at < track.max || track.isEndless ? 1 : -1;
  let blocked = 0;
  let before = await nextFrame();
  while (isMine()) {
    const now = await nextFrame();
    const seconds = Math.min(Math.max((now - before) / 1000, 0.001), LONGEST);
    before = now;
    if (!isMine()) return;
    const next = at + forth * speed * seconds;
    const to = track.isEndless ? next : Math.min(track.max, Math.max(track.min, next));
    const reached = await drive({ [way]: to }, true);
    if (!isMine()) return;
    if (!reached || typeof reached === "string") {
      stopPlay();
      say(reached ?? "");
      return;
    }
    const { at: values, places, isThere } = reached;
    const last = at;
    at = values[way] ?? at;
    // At an end, or where something else stops it.
    if (!isThere || to !== next) forth = -forth;
    blocked = isThere || Math.abs(at - last) > 1e-3 * speed * seconds ? 0 : blocked + 1;
    if (blocked === 3) {
      stopPlay();
      say("Something holds this joint, so it can't move.");
      return;
    }
    shown = { way, at: values, places };
    set({ play: shown });
  }
}

/** The ways that a joint of this kind can be slid now. */
export const slidable = (draft: Draft, look: Look | undefined) =>
  look && !look.problem ? waysOf(draft.kind).filter((way) => look.at?.[way] !== undefined) : [];
