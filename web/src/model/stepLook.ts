import { create } from "zustand";

import { circleIn, isHolding, judge, stopHolding } from "@/extrude/look";
import type { EcadFile, Sketch } from "@/format";
import type { Problem } from "@/server/messages";
import { useServer } from "@/server/store";
import { currentDocument, useFile } from "@/state/file";
import { lastSaved } from "@/saving/made";

import { makeAsker } from "./asking";
import { isSameShape } from "./isSameShape";
import { usePreview } from "./preview";
import { useWorth } from "./worth";

/*
 * Lets the engine build what is in the panel of a quick tool, so that the view shows it before it is
 * saved, and says what is wrong with it. Such a tool leaves a sketch and a step
 * that makes something solid of it, sometimes with a plane for the sketch, and what is wrong with any
 * of them is about its panel.
 */

interface Look<Field> {
  /** What it is about. By now something else may have been typed. */
  file: EcadFile;
  problem?: string;
  /** The field that it is about, if it is about one. */
  field?: Field;
  /** Other steps that would no longer work, each with its name and why. */
  breaks: { name: string; message: string }[];
}

interface Wanted {
  file: EcadFile;
  /** The plane that the sketch is on, if that is new too. */
  plane?: string;
  sketch?: string;
  step: string;
}

export interface LookState<Field> {
  /** The version that has to be shown. */
  wanted?: Wanted;
  look?: Look<Field>;
}

interface Tool<Field> {
  isOpen: () => boolean;
  /** What the file would be with what is in the panel, and its new steps. */
  want: () => Wanted | undefined;
  /** The field that a place in the sketch is about, such as `dimensions/d1/value`. */
  inSketch: (at: string, sketch: Sketch) => Field | undefined;
  /** The same for a place in the last step, such as `extent/distance`. */
  inStep: (at: string) => Field | undefined;
  /** Puts what the engine says in the words of the panel. */
  reword?: (message: string) => string;
}

/** What is wrong in the sketch, and where in there. */
function drawnWrong(sketch: Sketch, home: string | undefined, problems: Problem[]) {
  const where = `documents/${home}/steps/${sketch.id}/`;
  const found = problems.find((each) => `${each.where}/`.startsWith(where));
  if (!found) return undefined;
  const at = found.where.slice(where.length);
  // What a formula can't work out is said about all of the sketch, after the id of the dimension.
  const [, id, message] = /^(\w+): (.+)$/s.exec(found.message) ?? [];
  if (!at && message && sketch.dimensions.some((each) => each.id === id))
    return { sketch, at: `dimensions/${id}/value`, message };
  return { sketch, at, message: found.message };
}

/** `keepUp` has to be called when the draft of the tool changes. */
export function makeLook<Field extends string>({
  isOpen,
  want,
  inSketch,
  inStep,
  reword = (message) => message,
}: Tool<Field>) {
  const useLook = create<LookState<Field>>(() => ({}));
  const { getState: get, setState: set } = useLook;

  function lookAt({ file, plane, sketch, step }: Wanted, problems: Problem[]): Look<Field> {
    const circle = circleIn(file);
    if (circle) return { file, problem: circle, breaks: [] };
    const { problem, at = "", breaks } = judge(file, problems, step);
    const home = file.documents.find(({ id }) => id === currentDocument()?.id);
    const source = home?.steps.find(({ id }) => id === sketch);
    const base = home?.steps.find(({ id }) => id === plane);
    const inPlane = `documents/${home?.id}/steps/${plane}/`;
    // What is on a plane that isn't there is wrong too, but only because of that.
    const placed = base && problems.find(({ where }) => `${where}/`.startsWith(inPlane));
    const drawn =
      !placed && source?.kind === "sketch" ? drawnWrong(source, home?.id, problems) : undefined;
    const found = placed?.message ?? drawn?.message ?? problem;
    return {
      file,
      problem: found && reword(found),
      field: placed ? undefined : drawn ? inSketch(drawn.at, drawn.sketch) : inStep(at),
      breaks: breaks.filter(({ name }) => name !== source?.name && name !== base?.name),
    };
  }

  /** With what is in the panel, or else as it was saved last. */
  const wantNow = (): Wanted | undefined => want() ?? lastSaved(undefined);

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
    () => get().wanted?.step,
  );

  function keepUp() {
    const { wanted, look } = get();
    const next = isOpen() ? wantNow() : undefined;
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
  const problemNow = ({ wanted, look }: LookState<Field> = get()) =>
    look && look.file === wanted?.file ? look.problem : undefined;

  /** What the engine found wrong with one of the fields. */
  const problemAt = (field: Field) => (get().look?.field === field ? problemNow() : undefined);

  /** What `makeSaver` has to know of it. */
  const saving = {
    want: wantNow,
    isChecked(file: EcadFile) {
      const { wanted, look } = get();
      return look !== undefined && look.file === wanted?.file && isSameShape(wanted.file, file);
    },
    problem: () => problemNow(),
    watch: useLook.subscribe,
  };

  useWorth.subscribe(keepUp);
  useFile.subscribe(keepUp);
  useServer.subscribe((now, was) => {
    if (now.connection !== was.connection) {
      forget(); // An answer that was on its way is lost.
      ask();
    }
    if (now.file !== was.file || now.solids !== was.solids) keepUp();
  });

  return { useLook, problemNow, problemAt, saving, keepUp };
}
