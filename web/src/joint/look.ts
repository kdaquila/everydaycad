import type { EcadDocument, EcadFile } from "@/format";
import { makeAsker } from "@/model/asking";
import { savedPlaces } from "@/model/open";
import type { Problem } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { newId, putJoint } from "@/state/edits";
import * as files from "@/state/file";

import { isOnSame, jointOf } from "./choice";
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

let last: { draft: Draft; file: EcadFile; made?: EcadFile } | undefined;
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
  last = { draft, file, made: joint && putJoint(file, draft.documentId, joint) };
  return last.made;
}

/** Whether what the engine said is about the joint as it is now. */
export const isLooked = (answer: Look | undefined) =>
  answer !== undefined && answer.file === wanted();

const textOf = (problems: Problem[]) =>
  problems.length ? [...new Set(problems.map(({ message }) => message))].join(" ") : undefined;

async function ask(file: EcadFile, { joints: seats = [], problems }: Solids): Promise<Look> {
  const draft = get().draft!;
  const document = file.documents.find(({ id }) => id === draft.documentId)!;
  const joint = draft.id
    ? document.joints.find(({ id }) => id === draft.id)!
    : document.joints.at(-1)!;
  const path = `documents/${document.id}/joints`;
  const own = problems.filter(({ where }) => where.startsWith(`${path}/${joint.id}/`));
  if (own.length) return { file, problem: textOf(own), warnings: [] };
  if (!joint.places) return { file, warnings: [] }; // Its line is where it was.
  const placeOf = savedPlaces();
  const parts = document.parts.map((part) => ({ ...part, place: placeOf(part.id) }));
  const was = useServer.getState().solids?.joints?.find(({ id }) => id === draft.id)?.on;
  const there = new Set(document.joints.map(({ id }) => id));
  const reply = await useServer.getState().askJoints("meet_joint", {
    document: { ...document, parts, steps: [], notes: [] },
    seats: seats.filter(({ id }) => there.has(id)),
    joint: joint.id,
    stays: draft.stays,
    ...(was && isOnSame(draft) && { was }),
  });
  if (typeof reply === "string") return { file, problem: reply, warnings: [] };
  if (draft.stays) return { file, sits: reply.places, warnings: [] };
  const places = Object.fromEntries(reply.parts.map(({ id, place }) => [id, place]));
  return { file, places, warnings: reply.problems.map(({ message }) => message) };
}

const asker = makeAsker(wanted, (file, answer) => {
  if (typeof answer === "string") {
    set({ look: { file, problem: answer, warnings: [] } });
    return;
  }
  void ask(file, answer).then((found) => {
    if (wanted() === file) set({ look: found });
  });
});

/** Nothing is shown any more once something has to be picked first. */
function look() {
  const { draft } = get();
  if (!draft) asker.forget();
  else if (last?.draft === draft && last.made === undefined && get().look) set({ look: undefined });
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
  if (get().draft) set({ look: undefined });
  look();
});
useBuilt.subscribe(look);
