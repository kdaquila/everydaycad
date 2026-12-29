import type { EcadDocument } from "@/format";
import { listed, namesOf } from "@/deleting/words";
import { compareBuilds, stepOf } from "@/model/effects";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { makesSolid, sketchesOf } from "@/state/edits";
import { currentDocument, openFile } from "@/state/file";
import { needing } from "@/state/removing";
import { say, useWindow } from "@/state/window";

import { useBuilt } from "./built";

/*
 * Taking a line out of a sketch, or making two of one, can move what is measured from it, and only the
 * engine knows what. So once it has built the change, this says what else is different. Deleting a step
 * uses it as well, for someone who doesn't wait for the engine.
 */

interface Watched {
  /** The sketch whose lines change. */
  sketch?: string;
  /** Steps that go. */
  steps?: string[];
  /** Parts that change shape because of that, on purpose. */
  parts?: string[];
  /** The ids of what the message about the change itself has named already. */
  told?: string[];
}

interface Waiting {
  document: string;
  /** How everything was before the first change that hasn't been built yet. */
  before: Solids;
  /** Whether that was how the file was then. If not, an older change can be in here too. */
  isExact: boolean;
  sketches: Set<string>;
  parts: Set<string>;
  told: Set<string>;
  /** All that needs what changes, straight away or by way of another. */
  near: Set<string>;
}

let waiting: Waiting | undefined;

/** Call it right before the change. */
export function watchOthers({ sketch, steps = [], parts = [], told = [] }: Watched) {
  const file = openFile();
  const document = currentDocument();
  const { solids } = useServer.getState();
  if (!file || !document || !solids) return;
  const about = sketch === undefined ? steps : [sketch];
  const near = needing(document, about);
  // Nothing can be different if nothing is made from a sketch.
  if (sketch !== undefined && near.size < 2) return;
  const was = waiting?.document === document.id ? waiting : undefined;
  waiting = {
    document: document.id,
    before: was?.before ?? solids,
    isExact: was?.isExact ?? useBuilt.getState().file === file,
    sketches: new Set([...(was?.sketches ?? []), ...(sketch === undefined ? [] : [sketch])]),
    parts: new Set([
      ...(was?.parts ?? []),
      ...parts,
      ...document.steps.flatMap((step) =>
        makesSolid(step) && sketchesOf(step).includes(sketch ?? "") ? [step.part] : [],
      ),
    ]),
    told: new Set([...(was?.told ?? []), ...told]),
    near: new Set([...(was?.near ?? []), ...near]),
  };
  queueMicrotask(() => {
    if (openFile() === file) waiting = was; // It changed nothing.
  });
}

function inWords(
  { before, isExact, sketches, parts, told, near }: Waiting,
  after: Solids,
  document: EcadDocument,
  documents: EcadDocument[],
) {
  const { moved, reshaped, broken } = compareBuilds(before, after, document, parts);
  const isNews = (id: string) => !told.has(id) && (isExact || near.has(id));
  const names = (ids: string[]) => namesOf(ids, [...document.parts, ...document.steps]);
  const everywhere = documents.flatMap(({ steps }) => steps);
  const lost = namesOf(
    [...new Set(broken.flatMap((it) => stepOf(it) ?? []))].filter(isNews),
    everywhere,
  );
  const away = names(moved.filter((id) => !sketches.has(id) && isNews(id)));
  const other = names(reshaped);
  const notes = broken.filter(({ where }) => where.includes("/notes/")).length;
  return [
    away.length && `${listed(away)} moved.`,
    other.length && `${listed(other)} changed shape.`,
    lost.length && `${listed(lost)} ${lost.length === 1 ? "needs" : "need"} a look.`,
    notes && (notes === 1 ? "A note lost its spot." : `${notes} notes lost their spot.`),
  ]
    .filter(Boolean)
    .join(" ");
}

useServer.subscribe((now, was) => {
  // With only another name, it is the same file.
  if (now.name !== was.name && now.file !== was.file) waiting = undefined;
});
useBuilt.subscribe(({ file }) => {
  if (!waiting) return;
  const { before, document: home } = waiting;
  const { solids } = useServer.getState();
  if (!solids) {
    waiting = undefined;
    return;
  }
  // Changes that follow quickly are built together.
  if (!file || solids === before || file !== openFile()) return;
  const done = waiting;
  waiting = undefined;
  const document = file.documents.find(({ id }) => id === home);
  const news = document && inWords(done, solids, document, file.documents);
  // The message about the change itself may be gone by now. This still has to be told.
  if (news) say([useWindow.getState().notice, news].filter(Boolean).join(" "));
});
