import { create } from "zustand";

import type { EcadFile } from "@/format";
import { before, isHolding, judge, stopHolding } from "@/extrude/look";
import { makeAsker } from "@/model/asking";
import { fits } from "@/model/fits";
import { isSameShape } from "@/model/isSameShape";
import { usePreview } from "@/model/preview";
import type { Thing } from "@/server/messages";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument, openFile, useFile } from "@/state/file";

import { fileWith, usedGroups } from "./choices";
import { type Draft, useBlend } from "./state";

/*
 * Lets the engine build what is in the panel, so that the view shows it before it is saved, and says
 * what is wrong with it. The edges that were picked are gone then. So this also keeps the solids
 * from right before the step, and those are what a click picks from.
 */

/** What is wrong with one size, or with one of the edges. */
export interface Trouble {
  /** Its place in the panel. */
  group: number;
  /** The place of the edge there, if it is about that and not about the size. */
  edge?: number;
  message: string;
  /** What to pick from instead, if the edge is lost. */
  choices: Thing[];
}

interface Look {
  /** What it is about. By now something else may have been chosen. */
  file: EcadFile;
  troubles: Trouble[];
  /** What is wrong with the step otherwise. */
  problem?: string;
  /** Other steps that would no longer work, each with its name and why. */
  breaks: { name: string; message: string }[];
}

interface LookState {
  /** The version that has to be built. Without a step, that is the one from before the step. */
  wanted?: { file: EcadFile; step?: string };
  look?: Look;
  /** What there was before a step that is in the file already. */
  base?: { file: EcadFile; solids: Solids };
}

export const useLook = create<LookState>(() => ({}));
const { getState: get, setState: set } = useLook;

/** The file as it was before the step, or nothing for a new one, as that is what is saved. */
function fileBefore({ id, documentId }: Draft, file: EcadFile) {
  if (!id) return undefined;
  const next = before(file, documentId, id);
  const known = get().base?.file ?? get().wanted?.file;
  return known && isSameShape(known, next) ? known : next;
}

function want(): LookState["wanted"] {
  const { draft } = useBlend.getState();
  const [file, document] = [openFile(), currentDocument()];
  if (!draft || !file || !document || document.id !== draft.documentId) return undefined;
  const from = fileBefore(draft, file);
  // First what there is to pick from.
  if (from && from !== get().base?.file) return { file: from };
  return fileWith(draft, file, document) ?? (from && { file: from });
}

const { ask, forget } = makeAsker(
  () => get().wanted?.file,
  (file, solids) => {
    const { wanted } = get();
    const { draft } = useBlend.getState();
    if (!wanted || !draft) return;
    if (typeof solids === "string") {
      set({ look: { file, troubles: [], problem: solids, breaks: [] } });
      return;
    }
    if (!wanted.step) {
      if (file !== wanted.file) return;
      set({ base: { file, solids } });
      const next = want();
      if (next?.file === file) usePreview.setState({ preview: { file, solids } });
      else keepUp();
      return;
    }
    usePreview.setState({ preview: { file, solids, step: wanted.step } });
    // What is typed since then can have other groups.
    if (file !== wanted.file) return;
    const { problem, breaks } = judge(file, solids.problems, wanted.step);
    const troubles = troublesIn(solids, draft, wanted.step);
    set({ look: { file, troubles, problem: troubles.length ? undefined : problem, breaks } });
  },
);

function troublesIn({ problems }: Solids, draft: Draft, step: string): Trouble[] {
  const used = usedGroups(draft);
  const at = `documents/${draft.documentId}/steps/${step}/groups/item `;
  return problems.flatMap(({ where, message, choices = [] }) => {
    if (!where.startsWith(at)) return [];
    const [group, field, item] = where.slice(at.length).split("/");
    const place = used[Number(group) - 1]?.place;
    if (place === undefined) return [];
    const edge = field === "edges" && item ? Number(item.replace("item ", "")) - 1 : undefined;
    return [{ group: place, edge, message, choices: choices ?? [] }];
  });
}

function keepUp() {
  const { wanted, look, base } = get();
  const next = want();
  if (!next) {
    if (!wanted && !look && !base) return;
    forget();
    const isOpen = useBlend.getState().draft !== undefined;
    set({ wanted: undefined, look: undefined, ...(!isOpen && { base: undefined }) });
    if (!isHolding()) usePreview.setState({ preview: undefined });
    return;
  }
  stopHolding();
  if (wanted && next.step === wanted.step && isSameShape(next.file, wanted.file)) {
    ask();
    return;
  }
  set({ wanted: next });
  if (!next.step) {
    set({ look: undefined });
    // Nothing is picked any more, and this is known already.
    if (base?.file === next.file) {
      forget();
      usePreview.setState({ preview: base });
      return;
    }
  }
  ask();
}

/** What is wrong with it as it is now, once the engine has looked. */
export function problemNow({ wanted, look }: LookState = get()) {
  if (!look || look.file !== wanted?.file) return undefined;
  return look.troubles[0]?.message ?? look.problem;
}

/** The solids to pick edges from. */
export function solidsBefore(): Solid[] {
  const { draft } = useBlend.getState();
  const solids = draft?.id ? get().base?.solids : useServer.getState().solids;
  const ids = new Set(currentDocument()?.parts.map(({ id }) => id));
  return solids?.parts.filter(({ id }) => ids.has(id)) ?? [];
}

/** The edge that a name is for, unless it is gone or there are more of them by now. */
export function edgeCalled(name: string, part: string | undefined) {
  const solid = solidsBefore().find(({ id }) => id === part);
  const [edge, ...others] = solid?.edges.filter((each) => fits(name, each, solid.faces)) ?? [];
  return others.length ? undefined : edge;
}

useBlend.subscribe(keepUp);
useFile.subscribe(keepUp);
useServer.subscribe((now, was) => {
  if (now.connection !== was.connection) {
    forget(); // An answer that was on its way is lost.
    ask();
  }
  if (now.file !== was.file || now.solids !== was.solids) keepUp();
});
