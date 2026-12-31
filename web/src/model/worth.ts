import { create } from "zustand";

import type { Variable } from "@/format";
import { useHole } from "@/hole/state";
import { SIZES, useQuick } from "@/quick/state";
import { useServer } from "@/server/store";
import { toSize, valueProblem } from "@/state/edits";
import { openFile, useFile } from "@/state/file";
import { plainSize } from "@/units/formula";

/*
 * What the formulas in the panel of a quick tool come to, as the engine works them out. It is needed
 * to draw them, and to compare sizes with each other: a head that is narrower than its hole can be
 * built, but is a mistake.
 */

interface Worth {
  /** The variables that the values are for. */
  variables?: Variable[];
  values: Map<string, number | undefined>;
}

export const useWorth = create<Worth>(() => ({ values: new Map() }));

const variablesNow = () => openFile()?.variables;

/** The number that was typed, or what the formula comes to. Nothing while nobody knows. */
export function valueOf(typed: string) {
  const number = plainSize(typed);
  if (number !== undefined) return number;
  const { variables, values } = useWorth.getState();
  return variables === variablesNow() ? values.get(typed.trim()) : undefined;
}

/** What is wrong with a length, or nothing. A formula that makes no sense is for the engine. */
export const lengthProblem = (typed: string) =>
  valueProblem(typed) ?? ((valueOf(typed) ?? 1) <= 0 ? "It has to be more than 0." : undefined);

/** What is typed in the panel that is open. */
function typedNow() {
  const { draft: hole } = useHole.getState();
  if (hole) return [hole.diameter, hole.headWidth, hole.headDepth, hole.angle, hole.distance];
  const { draft } = useQuick.getState();
  return draft && SIZES[draft.kind].map((name) => draft[name]);
}

let asked: { variables: Variable[]; formulas: string } | undefined;

/** Asks for the formulas that aren't known yet. */
function keepUp() {
  const typed = typedNow();
  const variables = variablesNow();
  if (!typed || !variables || useServer.getState().connection === "lost") {
    asked = undefined;
    return;
  }
  const known = useWorth.getState();
  const formulas = typed
    .map(toSize)
    .filter((size) => typeof size === "string" && size !== "")
    .map(String)
    .filter((size) => known.variables !== variables || !known.values.has(size));
  const question = { variables, formulas: JSON.stringify(formulas) };
  if (!formulas.length) return;
  if (asked?.variables === variables && asked.formulas === question.formulas) return;
  asked = question;
  void useServer
    .getState()
    .askSketch("work_out", { variables: variables.map((each) => ({ ...each })), formulas })
    .then((reply) => {
      if (asked !== question) return;
      asked = undefined;
      if (typeof reply === "string") return;
      const before = useWorth.getState();
      const values = new Map(before.variables === variables ? before.values : []);
      formulas.forEach((formula, index) => values.set(formula, reply.results[index]?.value));
      useWorth.setState({ variables, values });
    });
}

useHole.subscribe(keepUp);
useQuick.subscribe(keepUp);
useFile.subscribe(keepUp);
useServer.subscribe((now, was) => {
  if (now.file !== was.file || now.connection !== was.connection) keepUp();
});
