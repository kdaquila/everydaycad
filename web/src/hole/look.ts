import { create } from "zustand";

import type { EcadFile } from "@/format";
import { isHolding, judge, stopHolding } from "@/extrude/look";
import { makeAsker } from "@/model/asking";
import { isSameShape } from "@/model/isSameShape";
import { usePreview } from "@/model/preview";
import type { Problem } from "@/server/messages";
import type { Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { startOn } from "@/sketch/mode";
import type { Start } from "@/sketch/state";
import { currentDocument, openFile, useFile } from "@/state/file";

import { fileWith } from "./choices";
import { type Draft, type Sizes, useHole } from "./state";
import { useWorth } from "./worth";

/*
 * Lets the engine build what is in the panel, so that the view shows it before it is saved, and says
 * what is wrong with it. Spots are picked on the solids that are saved, as the preview has the holes
 * in it already.
 */

interface Look {
  /** What it is about. By now something else may have been typed. */
  file: EcadFile;
  problem?: string;
  /** The field that it is about, if it is about one. */
  field?: keyof Sizes;
  /** Other steps that would no longer work, each with its name and why. */
  breaks: { name: string; message: string }[];
}

interface LookState {
  /** The version that has to be shown. */
  wanted?: { file: EcadFile; sketch: string; step: string };
  look?: Look;
}

export const useLook = create<LookState>(() => ({}));
const { getState: get, setState: set } = useLook;

function want(): LookState["wanted"] {
  const { draft } = useHole.getState();
  const [file, document] = [openFile(), currentDocument()];
  if (!draft || !file || !document || document.id !== draft.documentId) return undefined;
  return fileWith(draft, file, document);
}

/** Where the engine says something about each field. */
const FIELDS: [RegExp, keyof Sizes][] = [
  [/^widths\/[^/]+\/diameter$/, "headWidth"],
  [/^widths\/[^/]+\/depth$/, "headDepth"],
  [/^widths\/[^/]+\/taper$/, "angle"],
];

/** The circles are in a sketch of their own, and what is wrong in there is about them too. */
function lookAt({ file, sketch, step }: NonNullable<LookState["wanted"]>, problems: Problem[]) {
  const { problem, at = "", breaks } = judge(file, problems, step);
  const where = `documents/${currentDocument()?.id}/steps/${sketch}/`;
  const drawn = problems.find((each) => each.where.startsWith(where));
  const home = file.documents.find(({ id }) => id === currentDocument()?.id);
  const name = home?.steps.find(({ id }) => id === sketch)?.name;
  return {
    file,
    problem: drawn?.message ?? problem,
    field: drawn
      ? drawn.where.startsWith(`${where}dimensions/`)
        ? ("diameter" as const)
        : undefined
      : FIELDS.find(([pattern]) => pattern.test(at))?.[1],
    breaks: breaks.filter((each) => each.name !== name),
  };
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
    usePreview.setState({ preview: { file, solids, step: wanted.step } });
    set({ look: lookAt({ ...wanted, file }, solids.problems) });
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
  if (!wanted || next.step !== wanted.step || !isSameShape(next.file, wanted.file))
    set({ wanted: next });
  ask();
}

/** What is wrong with it as it is now, once the engine has looked. */
export function problemNow({ wanted, look }: LookState = get()) {
  return look && look.file === wanted?.file ? look.problem : undefined;
}

/** What the engine found wrong with one of the fields. */
export const problemAt = (field: keyof Sizes) =>
  get().look?.field === field ? problemNow() : undefined;

/** The solids to pick spots on. */
export function savedSolids(): Solid[] {
  const ids = new Set(currentDocument()?.parts.map(({ id }) => id));
  return useServer.getState().solids?.parts.filter(({ id }) => ids.has(id)) ?? [];
}

/** Where the spots of a face are in the view, unless the face is gone. */
export function placeOn({ on, part }: Pick<Draft, "on" | "part">): Start | undefined {
  if (!on || !part) return undefined;
  const start = startOn({ kind: "face", part, name: on }, savedSolids());
  return typeof start === "string" ? undefined : start;
}

useHole.subscribe((now, was) => {
  if (now.draft !== was.draft) keepUp();
});
useWorth.subscribe(keepUp);
useFile.subscribe(keepUp);
useServer.subscribe((now, was) => {
  if (now.connection !== was.connection) {
    forget(); // An answer that was on its way is lost.
    ask();
  }
  if (now.file !== was.file || now.solids !== was.solids) keepUp();
});
