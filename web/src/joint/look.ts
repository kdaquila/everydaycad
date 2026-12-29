import type { EcadDocument, EcadFile, Joint } from "@/format";
import { awake } from "@/state/combining";
import { makeAsker } from "@/model/asking";
import { savedPlaces } from "@/model/open";
import type { Places } from "@/move/state";
import type { PartAt, Problem } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { newId, putJoint } from "@/state/edits";
import * as files from "@/state/file";
import { isSame } from "@/isSame";

import { isOnSame, isSettled, jointOf } from "./choice";
import { isRelationship } from "./relating";
import { type Draft, type Look, useJoint } from "./state";

/*
 * What the engine makes of a joint before it is in the file. It first finds the places on the parts,
 * and then says where the parts go, or what the joint has to say so that they stay.
 */

const { getState: get, setState: set } = useJoint;

/** The first of "Joint 1", "Joint 2" and so on that nothing in the list has yet. */
function nextName({ parts, steps, joints }: EcadDocument) {
  const taken = new Set([...parts, ...steps, ...joints].map(({ name }) => name));
  let number = 1;
  while (taken.has(`Joint ${number}`)) number++;
  return `Joint ${number}`;
}

/** The joint of this draft as far as it is known, or nothing while something has to be picked. */
export function jointNow(draft: Draft, file: EcadFile) {
  const document = file.documents.find(({ id }) => id === draft.documentId);
  if (!document) return undefined;
  const name = nextName(document);
  return jointOf(draft, draft.id ?? newId(file, "joint", name), name);
}

let last: { draft: Draft; file: EcadFile; joint?: Joint; made?: EcadFile } | undefined;
let isReady: (draft: Draft) => boolean = () => false;
/** Set by `mode.ts`, which knows what can still be wrong. */
export const askWhen = (check: (draft: Draft) => boolean) => (isReady = check);

/** The file with this joint in it. The same draft gives the same object. */
function wanted() {
  const { draft } = get();
  const file = files.openFile();
  // Before that, nobody knows where the other joints have the parts.
  if (!draft || !file || useBuilt.getState().file !== file) return undefined;
  if (last?.draft === draft && last.file === file) return last.made;
  const joint = isReady(draft) ? jointNow(draft, file) : undefined;
  // Only its sliders were moved, or something was typed that says the same.
  const isKnown =
    last?.file === file &&
    joint !== undefined &&
    isSame(joint, last.joint) &&
    // These can look the same in the file, but the engine is asked for something else.
    draft.isNearest === last.draft.isNearest &&
    draft.stays === last.draft.stays;
  const made = isKnown ? last?.made : joint && putJoint(file, draft.documentId, joint);
  last = { draft, file, joint, made };
  return last.made;
}

/** Whether what the engine said is about the joint as it is now. */
export const isLooked = (answer: Look | undefined) =>
  answer !== undefined && answer.file === wanted();

const textOf = (problems: Problem[]) =>
  problems.length ? [...new Set(problems.map(({ message }) => message))].join(" ") : undefined;

async function ask(file: EcadFile, { joints: seats = [], links, problems }: Solids): Promise<Look> {
  const draft = get().draft!;
  const document = file.documents.find(({ id }) => id === draft.documentId)!;
  const joint = draft.id
    ? document.joints.find(({ id }) => id === draft.id)!
    : document.joints.at(-1)!;
  const path = `documents/${document.id}/joints`;
  const isPlaced = seats.some(({ id }) => id === joint.id);
  // One about all of it is only in the way if it has no place. Otherwise it clashes with others.
  const own = problems.filter(
    ({ where }) =>
      where.startsWith(`${path}/${joint.id}/`) || (!isPlaced && where === `${path}/${joint.id}`),
  );
  if (own.length) return { file, problem: textOf(own), warnings: [] };
  const placeOf = savedPlaces();
  const now = awake(document);
  const parts = now.parts.map((part) => ({ ...part, place: placeOf(part.id) }));
  // An align that became a joint has no places from before.
  const isSameSort = draft.before && isRelationship(draft.before) === isRelationship(joint);
  const seated = useServer.getState().solids?.joints?.find(({ id }) => id === draft.id);
  const was = isSameSort ? seated?.on : undefined;
  const there = new Set(now.joints.map(({ id }) => id));
  const { to } = draft;
  const reply = await useServer.getState().askJoints("meet_joint", {
    document: { ...now, parts, steps: [], notes: [] },
    seats: seats.filter(({ id }) => there.has(id)),
    ...(links && { links }),
    joint: joint.id,
    // One that isn't put anywhere else keeps the places that it has.
    stays: draft.stays && !isSettled(draft),
    // Which way round is nearer goes by where the parts are, and not by how it sat before.
    ...(was && isOnSame(draft) && !(draft.isNearest && !draft.stays) && { was }),
    ...(to && { to }),
    ...(draft.isNearest && !draft.stays && { nearest: true }),
  });
  if (typeof reply === "string") return { file, problem: reply, warnings: [] };
  const { turns, slides } = seats.find(({ id }) => id === joint.id) ?? {};
  return {
    file,
    places: reply.parts.length ? placesFrom(reply.parts) : undefined,
    sits: reply.places,
    warnings: reply.problems.map(({ where, message }) => {
      const other = document.joints.find(({ id }) => where === `${path}/${id}`);
      return other && other !== joint ? `${other.name}: ${message}` : message;
    }),
    at: reply.at,
    left: reply.left,
    flips: reply.flips,
    halves: reply.halves,
    turns,
    slides,
    to,
  };
}

export const placesFrom = (parts: PartAt[]): Places =>
  Object.fromEntries(parts.map(({ id, place }) => [id, place]));

const asker = makeAsker(wanted, (file, answer) => {
  if (typeof answer === "string") {
    set({ look: { file, problem: answer, warnings: [] }, slid: undefined, play: undefined });
    return;
  }
  void ask(file, answer).then((found) => {
    // It knows of the sliders as well, so what they did since the last one is in it.
    if (wanted() === file) set({ look: found, slid: undefined, play: undefined });
  });
});

/** Nothing is shown any more once something has to be picked first. */
function look() {
  const { draft } = get();
  if (!draft) asker.forget();
  else if (last?.draft === draft && last.made === undefined && get().look)
    set({ look: undefined, slid: undefined, play: undefined });
  asker.ask();
}

useJoint.subscribe((now, before) => {
  if (now.draft === before.draft) return;
  wanted();
  look();
});
useServer.subscribe((now, before) => {
  if (now.connection === before.connection) return;
  // Whatever was on its way when it dropped never gets an answer.
  asker.forget();
  if (get().draft) set({ look: undefined, slid: undefined, play: undefined });
  look();
});
useBuilt.subscribe(look);
