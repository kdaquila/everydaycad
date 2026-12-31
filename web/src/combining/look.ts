import { create } from "zustand";

import { isWaiting } from "@/duplicating/look";
import { circleIn, isHolding, stopHolding } from "@/extrude/look";
import type { EcadDocument, EcadFile } from "@/format";
import { isSame } from "@/isSame";
import { makeAsker } from "@/model/asking";
import { jointOf, stepOf } from "@/model/effects";
import { usePreview } from "@/model/preview";
import { baseDocument, baseFile, lastSaved, madeNow, withMade } from "@/saving/made";
import type { PlacedPart, Problem } from "@/server/messages";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { useFile } from "@/state/file";

import { fileWith } from "./choices";
import { useCombine } from "./state";

/* Lets the engine build what is in the panel, so that the view shows it before it is saved. */

interface Look {
  /** What it is about. By now something else may have been chosen. */
  file: EcadFile;
  /** What is wrong with it. */
  problem?: string;
  /** Which of the parts that is about, by its place in the panel. */
  other?: number;
  /** What would no longer work, each with its name and why. */
  breaks: { name?: string; message: string }[];
}

interface LookState {
  /** The version that has to be shown. */
  wanted?: { file: EcadFile; step: string };
  look?: Look;
}

export const useLook = create<LookState>(() => ({}));
const { getState: get, setState: set } = useLook;

/**
 * Where joints had put the parts when the engine last built them. Once the step is saved, the parts
 * that it used aren't in the model any more, so nothing newer says where they were.
 */
let placed: PlacedPart[] | undefined;

/** Until the engine is done with the open file, nobody knows where its joints put the parts. */
function notePlaces() {
  if (!useCombine.getState().draft) placed = undefined;
  else if (!isWaiting() && !madeNow()) placed = useServer.getState().solids?.placed ?? [];
}

/** Whether it isn't known yet where the parts are. */
export const isUnplaced = () => placed === undefined;

/** The file with what is in the panel, or else as it was saved last. */
function want(): LookState["wanted"] {
  const { draft } = useCombine.getState();
  const file = baseFile();
  if (!draft || !file || !placed || baseDocument()?.id !== draft.documentId) return undefined;
  const made = fileWith(draft, file, placed);
  return made ? withMade(made) : lastSaved(draft.id);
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
    set({ look: judge(file, solids.problems, wanted.step) });
  },
);

/** What is wrong with it, and what else it would break. What is wrong already isn't news. */
function judge(file: EcadFile, problems: Problem[], step: string): Look {
  const circle = circleIn(file);
  if (circle) return { file, problem: circle, breaks: [] };
  const own = problems.find((problem) => stepOf(problem) === step);
  const other = /\/others\/item (\d+)/.exec(own?.where ?? "")?.[1];
  const known = new Set(useServer.getState().solids?.problems.map(({ where }) => where));
  const news = problems.filter((it) => stepOf(it) !== step && !known.has(it.where));
  const breaks = new Map(
    news.map((problem) => {
      const home = file.documents.find(({ id }) => id === problem.where.split("/")[1]);
      const name = nameOf(problem, home);
      return [`${name} ${problem.message}`, { name, message: problem.message }];
    }),
  );
  return {
    file,
    problem: own?.message,
    ...(other !== undefined && { other: Number(other) - 1 }),
    // Without its parts it breaks a lot, which says nothing as long as it can't be done.
    breaks: own ? [] : [...breaks.values()],
  };
}

function nameOf(problem: Problem, home: EcadDocument | undefined) {
  const [step, joint] = [stepOf(problem), jointOf(problem)];
  return [
    home?.steps.find(({ id }) => id === step),
    home?.joints.find(({ id }) => id === joint),
  ].find(Boolean)?.name;
}

function keepUp() {
  const { wanted, look } = get();
  notePlaces();
  if (useCombine.getState().draft && !placed) return;
  const next = want();
  if (!next) {
    if (!wanted && !look) return;
    forget();
    set({ wanted: undefined, look: undefined });
    if (!isHolding()) usePreview.setState({ preview: undefined });
    return;
  }
  stopHolding();
  if (!wanted || !isSame(next.file, wanted.file)) set({ wanted: next });
  ask();
}

/** What came of it as it is now, once the engine has looked. */
export const lookNow = ({ wanted, look }: LookState = get()) =>
  look && look.file === wanted?.file ? look : undefined;

useCombine.subscribe(keepUp);
useFile.subscribe(keepUp);
useBuilt.subscribe(keepUp); // The save can come after the solids.
useServer.subscribe((now, was) => {
  if (now.connection !== was.connection) {
    forget(); // An answer that was on its way is lost.
    ask();
  }
  if (now.file !== was.file || now.solids !== was.solids) keepUp();
});

/** What `makeSaver` has to know of it. */
export const saving = {
  want,
  isChecked: (file: EcadFile) => {
    const look = lookNow();
    return look !== undefined && isSame(look.file, file);
  },
  problem: () => lookNow()?.problem,
  watch: useLook.subscribe,
};
