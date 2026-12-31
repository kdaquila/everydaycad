import type { EcadFile, Variable } from "@/format";
import { SIZES } from "@/state/edits";

import { wantedAsLength } from "./formula";

/*
 * A variable of a file that was in mm can be only a number, such as a `width` of 600. Where it is
 * used shows whether that is a length, or how many there are of something.
 */

/** Sizes that are no length: angles, percents, and how many there are. */
const OTHERS = new Set([
  "angle",
  "turn",
  "taper",
  "toward_x",
  "toward_y",
  "end_size",
  "rho",
  "count",
  "turns",
  "limits", // How far a joint turns. How far it slides is in `slide_limits`.
]);

/** Goes through the formulas in here, with whether each one is for a length. */
function visit(data: unknown, isLength: boolean, tell: (text: string, isLength: boolean) => void) {
  if (typeof data === "string") tell(data, isLength);
  else if (Array.isArray(data)) for (const each of data) visit(each, isLength, tell);
  else if (typeof data === "object" && data !== null) {
    const kind = "kind" in data ? data.kind : undefined;
    for (const [field, value] of Object.entries(data)) {
      if (typeof value === "string" && !SIZES.has(field)) continue;
      const isFor =
        field === "min" || field === "max"
          ? isLength // As the limits say that these are in.
          : !OTHERS.has(field) && !(field === "value" && kind === "angle");
      if (SIZES.has(field) || typeof value === "object") visit(value, isFor, tell);
    }
  }
}

function findLengths({ variables, documents }: EcadFile): Variable[] {
  if (!variables.some(({ value }) => typeof value === "number")) return variables;
  const values = new Map(variables.map(({ name, value }) => [name, value]));
  const [lengths, others] = [new Set<string>(), new Set<string>()];
  /** Follows a variable to those that it is made of. */
  const tell = (text: string, isLength: boolean) => {
    const { wanted, used } = wantedAsLength(text, variables);
    const into = isLength ? lengths : others;
    for (const name of isLength ? wanted : used) {
      if (into.has(name)) continue;
      into.add(name);
      const value = values.get(name);
      if (typeof value === "string") tell(value, isLength);
    }
  };
  visit(documents, false, tell);
  return variables.map((variable) =>
    typeof variable.value === "number" && lengths.has(variable.name) && !others.has(variable.name)
      ? { ...variable, value: `${variable.value} mm` }
      : variable,
  );
}

const known = new WeakMap<EcadFile, Variable[]>();

/** The variables of a file, where a plain number that is used as a length says that it is in mm. */
export function variablesOf(file: EcadFile | null): readonly Variable[] {
  if (!file) return [];
  const found = known.get(file) ?? findLengths(file);
  known.set(file, found);
  return found;
}
