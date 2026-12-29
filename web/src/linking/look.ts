import type { EcadDocument, EcadFile, MotionLink } from "@/format";
import { awake } from "@/state/combining";
import { isSame } from "@/isSame";
import { makeAsker } from "@/model/asking";
import { savedPlaces } from "@/model/open";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { newId, putLink } from "@/state/edits";
import * as files from "@/state/file";

import { linkOf } from "./choice";
import { type Draft, type Look, useLinking } from "./state";

/* What the engine makes of a Motion Link before it is in the file. It works out the ratio first, and
 * then says whether the joints can move like that. */

const { getState: get, setState: set } = useLinking;

/** The first of "Motion link 1", "Motion link 2" and so on that no link has yet. */
function nextName({ links = [] }: EcadDocument) {
  const taken = new Set(links.map(({ name }) => name));
  let number = 1;
  while (taken.has(`Motion link ${number}`)) number++;
  return `Motion link ${number}`;
}

/** The link of this draft, or nothing while a joint has to be picked. */
export function linkNow(draft: Draft, file: EcadFile) {
  const document = file.documents.find(({ id }) => id === draft.documentId);
  if (!document) return undefined;
  const name = nextName(document);
  return linkOf(draft, draft.id ?? newId(file, "link", name), name);
}

let last: { draft: Draft; file: EcadFile; link?: MotionLink; made?: EcadFile } | undefined;
let isReady: (draft: Draft) => boolean = () => false;
/** Set by `mode.ts`, which knows what can still be wrong. */
export const askWhen = (check: (draft: Draft) => boolean) => (isReady = check);

/** The file with this link in it. The same draft gives the same object. */
function wanted() {
  const { draft } = get();
  const file = files.openFile();
  // Before that, nobody knows where the joints have the parts.
  if (!draft || !file || useBuilt.getState().file !== file) return undefined;
  if (last?.draft === draft && last.file === file) return last.made;
  const link = isReady(draft) ? linkNow(draft, file) : undefined;
  const isKnown = last?.file === file && link !== undefined && isSame(link, last.link);
  const made = isKnown ? last?.made : link && putLink(file, draft.documentId, link);
  last = { draft, file, link, made };
  return last.made;
}

/** Whether what the engine said is about the link as it is now. */
export const isLooked = (answer: Look | undefined) =>
  answer !== undefined && answer.file === wanted();

async function ask(file: EcadFile, { joints = [], links, problems }: Solids): Promise<Look> {
  const draft = get().draft!;
  const document = file.documents.find(({ id }) => id === draft.documentId)!;
  const id = draft.id ?? document.links!.at(-1)!.id;
  const path = `documents/${document.id}/links/${id}`;
  const own = problems.find(({ where }) => `${where}/`.startsWith(`${path}/`));
  if (own) return { file, problem: own.message, canPlay: false };
  const placeOf = savedPlaces();
  const now = awake(document);
  const parts = now.parts.map((part) => ({ ...part, place: placeOf(part.id) }));
  const there = new Set(now.joints.map((joint) => joint.id));
  const reply = await useServer.getState().askJoints("try_link", {
    document: { ...now, parts, steps: [], notes: [] },
    seats: joints.filter((seat) => there.has(seat.id)),
    links: links ?? [],
    link: id,
  });
  if (typeof reply === "string") return { file, problem: reply, canPlay: false };
  return { file, problem: reply.problems[0]?.message, canPlay: reply.at !== undefined };
}

const asker = makeAsker(wanted, (file, answer) => {
  if (typeof answer === "string") {
    set({ look: { file, problem: answer, canPlay: false }, play: undefined });
    return;
  }
  void ask(file, answer).then((found) => {
    if (wanted() === file) set({ look: found, play: undefined });
  });
});

/** Nothing is shown any more once something has to be picked first. */
function look() {
  const { draft } = get();
  if (!draft) asker.forget();
  else if (last?.draft === draft && last.made === undefined && get().look)
    set({ look: undefined, play: undefined });
  asker.ask();
}

useLinking.subscribe((now, before) => {
  if (now.draft === before.draft) return;
  wanted();
  look();
});
useServer.subscribe((now, before) => {
  if (now.connection === before.connection) return;
  // Whatever was on its way when it dropped never gets an answer.
  asker.forget();
  if (get().draft) set({ look: undefined, play: undefined });
  look();
});
useBuilt.subscribe(look);
