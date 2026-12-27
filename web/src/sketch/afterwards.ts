import type { EcadDocument, EcadFile } from "@/format";
import { listed, namesOf } from "@/deleting/words";
import { compareBuilds, stepOf } from "@/model/effects";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument, openFile } from "@/state/file";
import { needing } from "@/state/removing";
import { say, useWindow } from "@/state/window";

import { useBuilt } from "./built";

/*
 * Taking a line out of a sketch, or making two of one, can move what is measured from it, and only the
 * engine knows what. So once it has built the change, this says what else is different.
 */

interface Waiting {
  sketch: string;
  /** How everything was before the first change that hasn't been built yet. */
  before: Solids;
  file: EcadFile;
  document: string;
}

let waiting: Waiting | undefined;

/** Call it right before changing the lines of a sketch. */
export function watchOthers(sketch: string) {
  const file = openFile();
  const document = currentDocument();
  const { solids } = useServer.getState();
  if (!file || !document || !solids || waiting?.sketch === sketch) return;
  // Without this, what an older change did would be taken for this one's.
  if (useBuilt.getState().file !== file) return;
  if (needing(document, [sketch]).size < 2) return;
  waiting = { sketch, before: solids, file, document: document.id };
  queueMicrotask(() => {
    if (openFile() === file) waiting = undefined; // It changed nothing.
  });
}

/** What to say, without what `said` has in it already. */
function inWords({ sketch, before }: Waiting, after: Solids, document: EcadDocument, said: string) {
  const parts = new Set(
    document.steps.flatMap((step) =>
      step.kind === "extrude" && step.sketch === sketch ? [step.part] : [],
    ),
  );
  const { moved, reshaped, broken } = compareBuilds(before, after, document, parts);
  const names = (ids: string[]) =>
    namesOf(ids, [...document.parts, ...document.steps]).filter((name) => !said.includes(name));
  const lost = names([...new Set(broken.flatMap((problem) => stepOf(problem) ?? []))]);
  const [away, other] = [names(moved.filter((id) => id !== sketch)), names(reshaped)];
  return [
    away.length &&
      `${listed(away)} moved, as ${away.length === 1 ? "it is" : "they are"} measured from ${namesOf([sketch], document.steps)[0]}.`,
    other.length && `${listed(other)} changed shape.`,
    lost.length && `${listed(lost)} ${lost.length === 1 ? "needs" : "need"} a look.`,
  ]
    .filter(Boolean)
    .join(" ");
}

useBuilt.subscribe(({ file }) => {
  if (!waiting) return;
  const { before, document: home } = waiting;
  const { solids, name } = useServer.getState();
  if (!solids || name !== before.name) {
    waiting = undefined;
    return;
  }
  // Changes that follow quickly are built together.
  if (!file || solids === before || file !== openFile()) return;
  const done = waiting;
  waiting = undefined;
  const document = file.documents.find(({ id }) => id === home);
  if (!document) return;
  const { notice } = useWindow.getState();
  const news = inWords(done, solids, document, notice);
  // The message about the change itself may be gone by now. This still has to be told.
  if (news) say([notice, news].filter(Boolean).join(" "));
});
