import { create } from "zustand";

import { isHolding, judge, stopHolding } from "@/extrude/look";
import type { EcadFile } from "@/format";
import { makeAsker } from "@/model/asking";
import { isSameShape } from "@/model/isSameShape";
import { shownNow } from "@/model/open";
import { usePreview } from "@/model/preview";
import { useServer } from "@/server/store";
import { baseDocument, baseFile, lastSaved, withMade } from "@/saving/made";
import { builtBefore } from "@/saving/solidsBefore";
import { useFile } from "@/state/file";

import { fileWith } from "./choices";
import { useInsert } from "./state";

/* Lets the engine build the copies in the panel, so that the view has them before they are saved. */

interface LookState {
  /** The version that has to be shown. */
  wanted?: { file: EcadFile; step: string };
  look?: { file: EcadFile; problem?: string; breaks: { name: string; message: string }[] };
}

export const useLook = create<LookState>(() => ({}));
const { getState: get, setState: set } = useLook;

/** The copies that the panel has made, or would make. */
let copies: string[] = [];
export const copiesMade = () => copies;

/** The file with what is in the panel, or else as it was saved last. */
function want(): LookState["wanted"] {
  const { draft } = useInsert.getState();
  const [file, document] = [baseFile(), baseDocument()];
  if (!draft || !file || document?.id !== draft.documentId) return undefined;
  const there = new Set(document.parts.map(({ id }) => id));
  const made = fileWith(draft, file, document, {
    solids: builtBefore()?.parts ?? [],
    there: shownNow().flatMap(({ solid }) => (there.has(solid.id) ? [solid] : [])),
  });
  if (!made) return lastSaved(draft.id);
  const next = withMade(made);
  const parts = next.file.documents.find(({ id }) => id === document.id)?.parts ?? [];
  copies = draft.id ? made.parts : parts.flatMap(({ id }) => (there.has(id) ? [] : [id]));
  return next;
}

const { ask, forget } = makeAsker(
  () => get().wanted?.file,
  (file, solids) => {
    const { wanted } = get();
    if (!wanted) return;
    if (typeof solids === "string") {
      set({ look: { file, problem: solids, breaks: [] } });
      return;
    }
    usePreview.setState({ preview: { file, solids } });
    const { problem, breaks } = judge(file, solids.problems, wanted.step);
    set({ look: { file, problem, breaks } });
  },
);

function keepUp() {
  const { wanted, look } = get();
  const next = want();
  if (!next) {
    if (!wanted && !look) return;
    forget();
    set({ wanted: undefined, look: undefined });
    if (!isHolding()) usePreview.setState({ preview: undefined });
    return;
  }
  stopHolding();
  if (!wanted || !isSameShape(next.file, wanted.file)) set({ wanted: next });
  ask();
}

/** What is wrong with it as it is now, once the engine has looked. */
export function problemNow({ wanted, look }: LookState = get()) {
  return look && look.file === wanted?.file ? look.problem : undefined;
}

export const saving = {
  want,
  isChecked(file: EcadFile) {
    const { wanted, look } = get();
    return look !== undefined && look.file === wanted?.file && isSameShape(wanted.file, file);
  },
  problem: () => problemNow(),
  watch: useLook.subscribe,
};

useInsert.subscribe(keepUp);
useFile.subscribe(keepUp);
useServer.subscribe((now, was) => {
  if (now.connection !== was.connection) {
    forget(); // An answer that was on its way is lost.
    ask();
  }
  if (now.file !== was.file || now.solids !== was.solids) keepUp();
});
