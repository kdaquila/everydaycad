import { Box3, Vector3 } from "three";

import { isSame } from "@/isSame";
import type { JointValues } from "@/server/messages";
import type { Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { say } from "@/state/window";
import { INCH } from "@/units/lengths";
import { lengthsNow } from "@/units/now";

import { waysOf } from "./choice";
import { isLooked, placesFrom } from "./look";
import { type Draft, type Look, type Slid, useJoint, type Way } from "./state";

/*
 * The sliders of a joint. The engine moves the joint that it was last asked about, with all that hangs
 * on it, as far as limits and other joints let it. Where it ends up is saved once the mouse lets go.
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
  /** What a round number is one of, in mm, if that isn't mm itself. */
  unit?: number;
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
  const unit = lengthsNow().isInches ? INCH : 1;
  const step = stepIn(low, high, roundUp(Math.max(high - low, 0.001) / 500 / unit) * unit);
  return { min: low, max: high, step, isEndless: false, ...(unit !== 1 && { unit }) };
}

/** About this step, such that both ends can be reached. */
const stepIn = (min: number, max: number, about: number) =>
  max > min ? (max - min) / Math.max(Math.round((max - min) / about), 10) : about;

/** Where the mouse put a slider, on a round number unless that is an end. */
export function tidied(value: number, { min, max, step, unit = 1 }: Track) {
  if (value - min < step / 2) return min;
  if (max - value < step / 2) return max;
  const by = roundUp(step / 2 / unit) * unit;
  return Math.min(max, Math.max(min, Number((Math.round(value / by) * by).toFixed(6))));
}

/** Where the joint is now, for its sliders. */
export const valuesNow = ({
  look,
  slid,
}: Pick<ReturnType<typeof get>, "look" | "slid">): JointValues => slid?.at ?? look?.at ?? {};

// Moving it

/** Moves the joint in the engine. */
async function drive(to: JointValues) {
  const { look } = get();
  const reply = await useServer.getState().askJoints("drive_joint", { to });
  // What comes too late is about a joint that isn't there any more like that.
  if (get().look !== look || !isLooked(look)) return undefined;
  if (typeof reply === "string") return reply;
  return { at: reply.at, places: placesFrom(reply.parts) };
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
  let isRefused = false;
  while (isNew()) {
    const { draft, look } = get();
    const to = draft?.to ?? {};
    const reached = await drive(to);
    if (reached === undefined) continue;
    done = { to, look };
    if (typeof reached === "string") {
      say(reached);
      isRefused = true;
      break;
    }
    slid = reached;
    if (isNew()) set({ slid });
  }
  isBusy = false;
  // Last, as saving it or closing the panel may be waiting for this, also if the engine refused.
  const { draft, look } = get();
  if (slid && look === done.look && draft) set({ slid });
  else if (isRefused && draft) set({ draft: { ...draft } });
}

/** Puts a slider somewhere. */
export function slideTo(way: Way, value: number) {
  const { draft } = get();
  if (!draft) return;
  set({ draft: { ...draft, to: { ...draft.to, [way]: value }, isTouched: true } });
  void follow();
}

// The sliders can have moved on while the engine looked at something else.
useJoint.subscribe((now, before) => {
  if (now.look !== before.look) void follow();
});

/** The ways that a joint of this kind can be slid now. */
export const slidable = (draft: Draft, look: Look | undefined) =>
  look && !look.problem ? waysOf(draft.kind).filter((way) => look.at?.[way] !== undefined) : [];
