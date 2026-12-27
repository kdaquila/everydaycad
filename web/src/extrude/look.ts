import { create } from "zustand";

import { useAreas } from "@/area/state";
import type { EcadDocument, EcadFile } from "@/format";
import { isSame } from "@/isSame";
import { isSameShape } from "@/model/isSameShape";
import { usePreview } from "@/model/preview";
import type { Problem, Thing } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { currentDocument, openFile, useFile } from "@/state/file";

import { fileWith, targetField } from "./choices";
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
const before = (file: EcadFile, home: string, id: string): EcadFile => ({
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
  if (draft.isPickingTarget)
    return draft.id ? { file: before(file, document.id, draft.id) } : undefined;
  return fileWith(draft, file, document);
}

/** How long an answer may take before something newer goes first, in milliseconds. */
const PATIENCE = 300;
let asked: { file: EcadFile; at: number } | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

/** One at a time, or nothing would be shown while something changes all the time. */
function ask() {
  clearTimeout(timer);
  const { wanted } = get();
  if (!wanted || wanted.file === asked?.file || useServer.getState().connection !== "connected")
    return;
  const left = asked ? asked.at + PATIENCE - Date.now() : 0;
  if (left > 0) {
    timer = setTimeout(ask, left);
    return;
  }
  const mine = { file: wanted.file, at: Date.now() };
  asked = mine;
  void useServer
    .getState()
    .showPreview(wanted.file)
    .then((solids) => {
      if (asked !== mine) return;
      const now = get().wanted;
      if (now && solids !== null) {
        // It may be a little old, but it is newer than what is shown.
        if (typeof solids === "string") {
          set({ look: { file: mine.file, problem: solids, choices: [], breaks: [] } });
        } else {
          usePreview.setState({ preview: { file: mine.file, solids, step: wanted.step } });
          if (wanted.step) set({ look: judge(mine.file, solids.problems, wanted.step) });
        }
      }
      // What was asked for stays, so that the same isn't asked again. Without an answer, something
      // else took over, and what comes of that asks for it again.
      const isOther = now?.file !== mine.file;
      if (isOther || solids === null) asked = undefined;
      if (isOther) ask();
      // Opening the file again after a lost connection drops the question, and changes nothing here.
      else if (solids === null) timer = setTimeout(ask, PATIENCE);
    });
}

/** What the engine found wrong, that isn't wrong already in what is saved. */
function judge(file: EcadFile, problems: Problem[], step: string): Look {
  const home = file.documents.find(({ id }) => id === currentDocument()?.id);
  const at = `documents/${home?.id}/steps/`;
  const isAt = ({ where }: Problem, id: string) => `${where}/`.startsWith(`${at}${id}/`);
  const field = targetField(useExtrude.getState().draft?.kind ?? "extrude");
  const own = problems.filter((problem) => isAt(problem, step));
  const known = new Set(useServer.getState().solids?.problems.map(({ where }) => where));
  return {
    file,
    problem: own[0]?.message,
    choices: own.find(({ where }) => where.endsWith(`/${field}`))?.choices ?? [],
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
    clearTimeout(timer);
    asked = undefined;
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

useExtrude.subscribe(keepUp);
useAreas.subscribe((now, was) => {
  if (now.picking !== was.picking) keepUp();
});
useFile.subscribe(keepUp);
useBuilt.subscribe(keepUp); // The save can come after the solids.
useServer.subscribe((now, was) => {
  if (now.connection !== was.connection) {
    asked = undefined; // An answer that was on its way is lost.
    ask();
  }
  if (now.file === was.file && now.solids === was.solids) return;
  keepUp();
  letGo();
});
