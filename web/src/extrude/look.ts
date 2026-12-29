import { create } from "zustand";

import { useAreas } from "@/area/state";
import type { EcadDocument, EcadFile } from "@/format";
import { isSame } from "@/isSame";
import { makeAsker } from "@/model/asking";
import { isSameShape } from "@/model/isSameShape";
import { usePreview } from "@/model/preview";
import type { Problem, Thing } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { currentDocument, openFile, useFile } from "@/state/file";
import { newCircle } from "@/state/order";

import { fileWith, pieceAt, targetField } from "./choices";
import { useExtrude } from "./state";

/*
 * Lets the engine build what is in the panel, so that the view shows it before it is saved. It says
 * what is wrong as well, with the extrude or revolve itself and with the steps after it.
 */

interface Look {
  /** What it is about. By now something else may have been typed. */
  file: EcadFile;
  /** What is wrong with the extrude or revolve. */
  problem?: string;
  /** The field that it is about, such as `widths/w1/out`. */
  at?: string;
  /** What to pick from instead, when it can't go up to or turn around what was picked. */
  choices: Thing[];
  /** Other steps that would no longer work, each with its name and why. */
  breaks: { name: string; message: string }[];
}

interface LookState {
  /** The version that has to be shown, unless that is what is saved. */
  wanted?: { file: EcadFile; step?: string };
  look?: Look;
}

export const useLook = create<LookState>(() => ({}));
const { getState: get, setState: set } = useLook;

/** The file as it was right before a step, to pick from what was there then. */
export const before = (file: EcadFile, home: string, id: string): EcadFile => ({
  ...file,
  documents: file.documents.map((document) => {
    if (document.id !== home) return document;
    const end = document.steps.findIndex((step) => step.id === id);
    return { ...document, steps: document.steps.slice(0, end) };
  }),
});

function want(): LookState["wanted"] {
  const { draft } = useExtrude.getState();
  const [file, document] = [openFile(), currentDocument()];
  if (!draft || !file || !document || document.id !== draft.documentId) return undefined;
  // Those of a step that is there already are picked from what was there before it.
  if (draft.isPickingTarget || (draft.isPickingPath && draft.id))
    return draft.id ? { file: before(file, document.id, draft.id) } : undefined;
  return fileWith(draft, file, document);
}

const { ask, forget } = makeAsker(
  () => get().wanted?.file,
  (file, solids) => {
    const step = get().wanted?.step;
    if (typeof solids === "string") {
      set({ look: { file, problem: solids, choices: [], breaks: [] } });
      return;
    }
    usePreview.setState({ preview: { file, solids, step } });
    if (step) set({ look: judge(file, solids.problems, step) });
  },
);

/** Why this can't be, if a part would need its own copy. Whatever else is wrong then comes from that. */
export function circleIn(file: EcadFile) {
  const saved = openFile();
  return saved ? newCircle(saved, file) : undefined;
}

/** What the engine found wrong, that isn't wrong already in what is saved. */
export function judge(file: EcadFile, problems: Problem[], step: string): Look {
  const circle = circleIn(file);
  if (circle) return { file, problem: circle, choices: [], breaks: [] };
  const home = file.documents.find(({ id }) => id === currentDocument()?.id);
  const at = `documents/${home?.id}/steps/`;
  const isAt = ({ where }: Problem, id: string) => `${where}/`.startsWith(`${at}${id}/`);
  const field = targetField(useExtrude.getState().draft?.kind ?? "extrude");
  const own = problems.filter((problem) => isAt(problem, step));
  const known = new Set(useServer.getState().solids?.problems.map(({ where }) => where));
  return {
    file,
    problem: own[0]?.message,
    at: own[0]?.where.slice(`${at}${step}/`.length),
    choices: own.find(({ where }) => where.endsWith(`/${field}`) || pieceAt(where))?.choices ?? [],
    breaks: othersIn(home, step).flatMap(({ id, name }) => {
      const found = problems.find((problem) => isAt(problem, id) && !known.has(problem.where));
      return found ? [{ name, message: found.message }] : [];
    }),
  };
}

const othersIn = (home: EcadDocument | undefined, step: string) =>
  home?.steps.filter(({ id }) => id !== step) ?? [];

/** The solids that were there when the preview was saved. */
let held: { file: EcadFile | null; solids: Solids | null } | undefined;

/**
 * Leaves the preview in the view until this is built, as the old version would flash by otherwise.
 * Gives back what to save, which is the very file that the preview was made of if that is the same.
 * A material or color can have changed since the engine was asked.
 */
export function holdPreview(file: EcadFile) {
  const { preview } = usePreview.getState();
  const { file: saved, solids } = useServer.getState();
  if (!preview || !isSameShape(preview.file, file) || isSame(saved, file)) return file;
  const kept = isSame(preview.file, file) ? preview.file : file;
  usePreview.setState({ preview: { ...preview, file: kept, step: undefined } });
  held = { file: kept, solids };
  return kept;
}

export const isHolding = () => held !== undefined;

/** For when something newer is shown instead. */
export const stopHolding = () => {
  held = undefined;
};

function letGo() {
  const { file, solids } = useServer.getState();
  if (!held || (solids === held.solids && isSameShape(file, held.file))) return;
  held = undefined;
  usePreview.setState({ preview: undefined });
}

function keepUp() {
  const { wanted, look } = get();
  const next = want();
  if (!next) {
    if (!wanted && !look) return;
    forget();
    set({ wanted: undefined, look: undefined });
    if (!held) usePreview.setState({ preview: undefined });
    return;
  }
  held = undefined;
  if (wanted && next.step === wanted.step && isSameShape(next.file, wanted.file)) {
    ask();
    return;
  }
  set({ wanted: next });
  // What stands out, and what is wrong, was about something else.
  if (next.step !== wanted?.step) set({ look: undefined });
  ask();
}

/** What is wrong with it as it is now, once the engine has looked. */
export function problemNow({ wanted, look }: LookState = get()) {
  return look && look.file === wanted?.file ? look.problem : undefined;
}

/** What the engine found wrong with one field, such as `widths/w1/out`. */
export const problemAt = (field: string) => (get().look?.at === field ? problemNow() : undefined);

/** Whether what is wrong is said at the taper, the end size or the widths, and not under everything. */
export const isAboutShape = () =>
  problemNow() !== undefined &&
  /^(?:taper|end_size|about|widths)(?:\/|$)/.test(get().look?.at ?? "");

useExtrude.subscribe(keepUp);
useAreas.subscribe((now, was) => {
  if (now.picking !== was.picking) keepUp();
});
useFile.subscribe(keepUp);
useBuilt.subscribe(keepUp); // The save can come after the solids.
useServer.subscribe((now, was) => {
  if (now.connection !== was.connection) {
    forget(); // An answer that was on its way is lost.
    ask();
  }
  if (now.file === was.file && now.solids === was.solids) return;
  keepUp();
  letGo();
});
