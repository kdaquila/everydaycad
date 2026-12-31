import { create } from "zustand";

import { useAreas } from "@/area/state";
import type { EcadDocument, EcadFile } from "@/format";
import { isSame } from "@/isSame";
import { baseDocument, baseFile, lastSaved, madeNow, withMade } from "@/saving/made";
import { knownBefore } from "@/model/before";
import { spotOf } from "@/model/effects";
import { builtNow } from "@/model/early";
import { makeAsker } from "@/model/asking";
import { isSameShape } from "@/model/isSameShape";
import { usePreview } from "@/model/preview";
import type { Problem, Thing } from "@/server/messages";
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

/** What the file has to be with what is in the panel. */
export function wantSaved() {
  const { draft } = useExtrude.getState();
  const [file, document] = [baseFile(), baseDocument()];
  if (!draft || !file || !document || document.id !== draft.documentId) return undefined;
  const next = fileWith(draft, file, document);
  return next ? withMade(next) : lastSaved(draft.id);
}

/** What has to be in the view. What it goes up to or along is picked from what was there before it. */
function want(): LookState["wanted"] {
  const { draft } = useExtrude.getState();
  const [file, document] = [baseFile(), baseDocument()];
  if (!draft || !file || document?.id !== draft.documentId) return undefined;
  if (draft.id && (draft.isPickingTarget || draft.isPickingPath))
    return { file: before(file, document.id, draft.id) };
  // The lines for a new sweep are found without what is in the view.
  if (draft.isPickingTarget) return madeNow() ? { file } : undefined;
  return wantSaved();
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
  () => get().wanted?.step,
);

/** Whether the engine has looked at this. */
export function isChecked(file: EcadFile) {
  const { wanted, look } = get();
  return look !== undefined && look.file === wanted?.file && isSameShape(wanted.file, file);
}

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
  const known = knownBefore();
  return {
    file,
    problem: own[0]?.message,
    at: own[0]?.where.slice(`${at}${step}/`.length),
    choices: own.find(({ where }) => where.endsWith(`/${field}`) || pieceAt(where))?.choices ?? [],
    breaks: othersIn(home, step).flatMap(({ id, name }) => {
      const found = problems.find((problem) => isAt(problem, id) && !known.has(spotOf(problem)));
      return found ? [{ name, message: found.message }] : [];
    }),
  };
}

const othersIn = (home: EcadDocument | undefined, step: string) =>
  home?.steps.filter(({ id }) => id !== step) ?? [];

/** What the preview is of that is still in the view after its panel closed. */
let held: EcadFile | undefined;

/**
 * Leaves the preview in the view until this is built, as the old version would flash by otherwise.
 * Gives back what to save, which is the very file that the preview was made of if that is the same.
 * A material can have changed since the engine was asked. With a step, its panel stays open.
 */
export function holdPreview(file: EcadFile, step?: string) {
  const { preview } = usePreview.getState();
  if (!preview || !isSameShape(preview.file, file)) return file;
  const kept = isSame(preview.file, file) ? preview.file : file;
  if (step) return kept;
  if (builtNow(file)) return file;
  usePreview.setState({ preview: { ...preview, file: kept, step: undefined } });
  held = kept;
  return kept;
}

export const isHolding = () => held !== undefined;

/** For when something newer is shown instead. */
export const stopHolding = () => {
  held = undefined;
};

function letGo() {
  if (!held || (!builtNow(held) && isSameShape(useServer.getState().file, held))) return;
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
  if (now.file !== was.file || now.solids !== was.solids) keepUp();
  letGo();
});
