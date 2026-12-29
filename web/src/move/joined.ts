import type { Vector3 } from "three";
import { create } from "zustand";

import type { EcadDocument, PartPlace } from "@/format";
import { awake } from "@/state/combining";
import { isSame } from "@/isSame";
import { places } from "@/model/open";
import type { JointedDocument, JointSeat, LinkRate, PartShift, PullPart } from "@/server/messages";
import { useServer } from "@/server/store";
import { stayingIn } from "@/state/bodies";
import { currentDocument, useFile } from "@/state/file";

import { type Places, useMove } from "./state";

/*
 * Parts with joints. The engine says what is loose, and where all of them go in a drag. It gets the
 * document as the page has it, and where its last build found the joints. So a drag never waits for
 * a build, and nothing is in the file until the page puts it there.
 */

// Which ones

const NONE: JointSeat[] = [];
/** Where the joints of a document sit. One that lost its face holds nothing. */
function seatsIn(document: EcadDocument | undefined, seats = NONE) {
  const ids = new Set(document?.joints.map(({ id }) => id));
  return seats.filter(({ id }) => ids.has(id));
}
const seatsNow = () => seatsIn(currentDocument(), useServer.getState().solids?.joints);

/** Whether a joint or a rigid group holds this part to another one. */
export function isJoined(part: string) {
  const held = new Set(seatsNow().map(({ id }) => id));
  const open = currentDocument();
  const document = open && awake(open);
  return Boolean(
    document?.joints.some(({ id, parts }) => held.has(id) && parts.includes(part)) ||
    document?.rigid_groups?.some(({ parts }) => parts.includes(part)),
  );
}

/** Whether a part stays when joints move the others, also if only its rigid group makes it stay. */
export const isStaying = (part: string, document = currentDocument()) =>
  document !== undefined && stayingIn(document).has(part);

/** What the engine goes by, with every part where the view has it. */
function asked(whole: EcadDocument): {
  document: JointedDocument;
  seats: JointSeat[];
  links?: LinkRate[];
} {
  const document = awake(whole);
  const { links } = useServer.getState().solids ?? {};
  const placeOf = places();
  const parts = document.parts.map((part) => ({ ...part, place: placeOf(part.id) }));
  return {
    document: { ...document, parts, steps: [], notes: [] },
    seats: seatsNow(),
    ...(links && { links }),
  };
}

// What is loose

interface Joints {
  /** In how many ways the parts can move. Nothing if there are no joints, or if it isn't known. */
  freedoms?: number;
  /** The parts that joints and rigid groups hold to others, and whether each can move. */
  isLoose: ReadonlyMap<string, boolean>;
}
const UNKNOWN: Joints = { freedoms: undefined, isLoose: new Map() };

/** Only kept up to date while Move part is on, which is when the view shows it. */
export const useJoints = create<Joints>(() => UNKNOWN);

let looks = 0;
async function look() {
  const document = currentDocument();
  const number = ++looks;
  if (
    !useMove.getState().isOn ||
    !document ||
    !(seatsNow().length || document.rigid_groups?.length)
  ) {
    useJoints.setState(UNKNOWN);
    return;
  }
  const reply = await useServer.getState().askJoints("look_joints", asked(document));
  if (number !== looks) return;
  if (typeof reply === "string") {
    useJoints.setState(UNKNOWN);
    return;
  }
  const { freedoms, loose } = reply;
  const joined = document.parts.filter(({ id }) => isJoined(id));
  useJoints.setState({
    freedoms,
    isLoose: new Map(joined.map(({ id }) => [id, loose.includes(id)])),
  });
}

/** How the edges of a part look, which is as in a sketch. Nothing if nothing holds it. */
export function useHoldLook(part: string): "held" | "loose" | "moving" | undefined {
  const isGoing = useMove(
    ({ drag, moving }) =>
      drag?.joined !== undefined &&
      moving !== undefined &&
      part in moving &&
      moving[part] !== drag.joined.from(part),
  );
  const isLoose = useJoints((state) => state.isLoose.get(part));
  if (isGoing) return "moving";
  return isLoose === undefined ? undefined : isLoose ? "loose" : "held";
}

useMove.subscribe((now, before) => {
  if (now.isOn !== before.isOn) void look();
});
useServer.subscribe((now, before) => {
  // The engine that comes back after the connection was gone knows nothing of what is held.
  const isBack = now.connection === "connected" && before.connection !== "connected";
  if (isBack) holdAgain();
  if (isBack || now.file !== before.file || now.solids !== before.solids) void look();
});
useFile.subscribe((now, before) => {
  if (now.currentId !== before.currentId) void look();
});

// Dragging

/** Where the held spot should go: under the mouse, or so far from where it was. */
export type Aim = Pick<PullPart, "ray" | "shift">;

export interface Reached {
  /** Of all parts that hang together with the held one. */
  places: Places;
  /** How far it still is from where it should be, in mm. */
  off: number;
}

interface Held {
  part: string;
  /** What is held, on the part as it was drawn. */
  at: Vector3;
  start: PartPlace | undefined;
  see: (reached: Reached) => void;
  /** Hears why it can't go on. */
  lose: (why: string) => void;
  aim?: Aim;
  /** The last aim that it came as near to as it can. */
  done?: Aim;
  reached?: Reached;
  /** Whether the engine still has to hear of it, or of what has changed since. */
  isNew: boolean;
  isBusy: boolean;
  /** How many there were for this aim. */
  pulls: number;
  waiting: (() => void)[];
  /** Who waits for the next place on the way to the newest aim. */
  watching: (() => void)[];
}

let held: Held | undefined;
/** The engine says when it can't get nearer. This is only so that nothing goes on for ever. */
const MOST_PULLS = 500;

/** Takes hold of a part. `see` hears where all of them are, after every pull. */
export function hold(what: Pick<Held, "part" | "at" | "start" | "see" | "lose">) {
  release();
  held = { ...what, isNew: true, isBusy: false, pulls: 0, waiting: [], watching: [] };
  void follow(held);
}

function tellAll({ waiting, watching }: Held) {
  for (const resolve of [...waiting.splice(0), ...watching.splice(0)]) resolve();
}

export function release() {
  const last = held;
  held = undefined;
  if (last) tellAll(last);
}

/** Goes on with the drag after something else changed the joints or the parts. */
export function holdAgain() {
  if (!held) return;
  held.isNew = true;
  held.done = undefined;
  void follow(held);
}

/** Only the newest aim counts. One that comes while the engine is at work waits, and may be skipped. */
export function pullTo(aim: Aim) {
  if (!held || isSame(aim, held.aim)) return;
  held.aim = aim;
  void follow(held);
}

/** Waits until it is as near as it gets. Nothing if something else took over. */
export async function arrived(): Promise<Reached | undefined> {
  const it = held;
  if (it?.isBusy) await new Promise<void>((resolve) => it.waiting.push(resolve));
  return held === it ? it?.reached : undefined;
}

/** The same, but only for so many milliseconds. It waits for one place on the way in any case, or
 * a quick flick on a busy computer would go nowhere. */
export async function arrivedWithin(longest: number) {
  const it = held;
  if (!it?.isBusy) return;
  const late = new Promise((resolve) => setTimeout(resolve, longest));
  const next = new Promise<void>((resolve) => it.watching.push(resolve));
  await Promise.race([arrived(), Promise.all([late, next])]);
}

/** Whether it is still held, and has somewhere to go. */
const isGoing = (it: Held) => held === it && (it.isNew || it.aim !== it.done);

/** One question at a time, and the next one goes to where the mouse is by then. */
async function follow(it: Held) {
  if (it.isBusy) return;
  it.isBusy = true;
  while (isGoing(it)) {
    const problem = await (it.isNew ? tell(it) : pull(it));
    if (problem === undefined || held !== it) continue;
    release();
    it.lose(problem);
  }
  it.isBusy = false;
  tellAll(it);
}

/** Tells the engine what is held. Gives back why it can't be, if it can't. */
async function tell(it: Held) {
  const document = currentDocument();
  if (!document) return "The part isn't there any more.";
  it.isNew = false;
  it.pulls = 0;
  const { part, at, start } = it;
  const question = { ...asked(document), part, at: at.toArray(), ...(start && { start }) };
  const reply = await useServer.getState().askJoints("hold_part", question);
  return typeof reply === "string" ? reply : undefined;
}

async function pull(it: Held) {
  const { aim } = it;
  const reply = await useServer.getState().askJoints("pull_part", { ...aim });
  if (typeof reply === "string") return reply;
  if (held !== it) return undefined;
  it.pulls = reply.is_there || aim !== it.aim ? 0 : it.pulls + 1;
  // What came in meanwhile has to be heard first.
  if ((reply.is_there || it.pulls > MOST_PULLS) && !it.isNew) it.done = aim;
  it.reached = {
    places: Object.fromEntries(reply.places.map(({ id, place }) => [id, place])),
    off: reply.off,
  };
  it.see(it.reached);
  if (aim === it.aim) it.watching.splice(0).forEach((resolve) => resolve());
  return undefined;
}

/** One that is typed: moves a part by so much, as far as the joints let it. Nothing is saved. */
export async function tryShift(
  what: Pick<Held, "part" | "at" | "start">,
  shift: PartShift,
): Promise<Reached | string> {
  let problem = "The part was changed meanwhile. Try that again.";
  hold({ ...what, see: () => {}, lose: (why) => (problem = why) });
  pullTo({ shift });
  const reached = await arrived();
  if (reached) release();
  return reached ?? problem;
}
