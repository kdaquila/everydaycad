import { create } from "zustand";

import type { Variable } from "@/format";
import { useServer } from "@/server/store";
import { toSize } from "@/state/edits";
import { openFile, useFile } from "@/state/file";

import { useHole } from "./state";

/*
 * What the formulas in the panel come to, as the engine works them out. It is needed to compare
 * sizes with each other: a head that is narrower than its hole can be built, but is a mistake.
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
  const size = toSize(typed);
  if (typeof size === "number") return size;
  const { variables, values } = useWorth.getState();
  return variables === variablesNow() ? values.get(size) : undefined;
}

let asked: { variables: Variable[]; formulas: string } | undefined;

/** Asks for the formulas that aren't known yet. */
function keepUp() {
  const { draft } = useHole.getState();
  const variables = variablesNow();
  if (!draft || !variables || useServer.getState().connection === "lost") {
    asked = undefined;
    return;
  }
  const known = useWorth.getState();
  const { diameter, headWidth, headDepth, angle, distance } = draft;
  const formulas = [diameter, headWidth, headDepth, angle, distance]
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
useFile.subscribe(keepUp);
useServer.subscribe((now, was) => {
  if (now.file !== was.file || now.connection !== was.connection) keepUp();
});
