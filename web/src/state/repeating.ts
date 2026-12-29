import type { Array1, EcadDocument, Insert, Sketch, Step } from "@/format";

/*
 * What an array repeats, and what its copies are called.
 *
 * An array repeats steps of a part, or whole parts. Another array can be among those, and then all that
 * it makes is repeated too. A name on a copy says which copy it is, and then what the original calls
 * it: `row/3(peg/top)`. `repeating.py` has the same rules for the engine.
 */

export type ArrayStep = Array1;
export type ArrayShape = ArrayStep["shape"];
export type CopyNumber = number | string;

const REPEATABLE = new Set<Step["kind"]>(["extrude", "revolve", "sweep", "loft", "array"]);

/** What an array calls something on a copy, without its own id: `3(peg/top)`. */
export const COPY = /^([0-9]+|[a-z]+[0-9]+)\((.+\/.+)\)$/s;

/** What a copy of an array has instead of a name on the original. */
export const onRepeat = (array: string, copy: string, name: string) => `${array}/${copy}(${name})`;

export const isArray = (step: Step | undefined): step is ArrayStep => step?.kind === "array";

/** Whether this repeats whole parts. Its copies then are parts of their own. */
export const isOfParts = (step: Step | undefined): step is ArrayStep =>
  isArray(step) && step.part === undefined;

/** The steps that an array repeats, with those that the arrays in it repeat, and those arrays. */
export function closure(steps: Step[], array: Pick<ArrayStep, "repeats">): Set<string> {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const found = new Set<string>(array.repeats);
  // It gets longer on the way.
  for (const id of found) {
    const step = byId.get(id);
    if (isArray(step)) for (const other of step.repeats ?? []) found.add(other);
  }
  return found;
}

/** The whole parts that an array repeats, with the copies that the arrays in it make, in the order of
 * the parts. */
export function originalsOf(
  { steps, parts }: EcadDocument,
  array: Pick<ArrayStep, "repeats" | "parts">,
): string[] {
  const inner = closure(steps, array);
  const found = new Set<string>(array.parts);
  for (const step of steps) {
    if (isArray(step) && inner.has(step.id)) for (const id of step.parts ?? []) found.add(id);
    if (step.kind === "insert" && step.array !== undefined && inner.has(step.array))
      found.add(step.part);
  }
  return parts.flatMap(({ id }) => (found.has(id) ? [id] : []));
}

/** The part whose middle says where the original is. */
export function firstPart(steps: Step[], array: ArrayStep): string | undefined {
  const seen = new Set<string>();
  let now = array;
  while (!now.parts?.length) {
    const inner = steps.find(({ id }) => id === now.repeats?.[0]);
    if (!isArray(inner) || seen.has(inner.id)) return undefined;
    seen.add(inner.id);
    now = inner;
  }
  return now.parts[0];
}

/** Why this can't be repeated along with other steps of its part, in the words of a panel. */
export function whyNotRepeated(step: Step | undefined): string | undefined {
  if (step?.kind === "fillet" || step?.kind === "chamfer")
    return `A ${step.kind} can't be repeated. Add it after the array. On the original, it goes on every copy.`;
  if (!step || !REPEATABLE.has(step.kind))
    return "An array repeats what adds to a part or cuts it, and other arrays.";
  if ("operation" in step && step.operation === "new")
    return "This makes the part itself. Pick the whole part to repeat that.";
  return undefined;
}

/** The points that nothing is drawn with, in the order of the sketch. */
export function loosePoints({ points, shapes }: Pick<Sketch, "points" | "shapes">): string[] {
  const drawn = new Set<string>();
  const look = (value: unknown) => {
    if (typeof value === "string") drawn.add(value);
    else if (Array.isArray(value)) value.forEach(look);
    else if (typeof value === "object" && value !== null) Object.values(value).forEach(look);
  };
  for (const { id: _id, ...rest } of shapes) look({ ...rest, name: undefined });
  return points.flatMap(({ id }) => (drawn.has(id) ? [] : [id]));
}

export const skippedIn = (array: Pick<ArrayStep, "skip">) => new Set(array.skip?.map(String));

/** Numbers of copies from low to high, and those at points by their ids. */
export function inCopyOrder(copies: Iterable<CopyNumber>): CopyNumber[] {
  const all = [...new Set(copies)];
  const numbers = all.filter((each) => typeof each === "number").toSorted((a, b) => a - b);
  const points = all.filter((each) => typeof each === "string").toSorted((a, b) => (a < b ? -1 : 1));
  return [...numbers, ...points];
}

/** The number of a copy as the file has it, from the text that it is in names. */
export const toCopyNumber = (copy: string): CopyNumber =>
  /^[0-9]+$/.test(copy) ? Number(copy) : copy;

export const withSkip = <Own extends Pick<ArrayStep, "skip">>(array: Own, skip: CopyNumber[]) => {
  const { skip: _skip, ...rest } = array;
  const [first, ...others] = inCopyOrder(skip);
  return first === undefined ? rest : { ...rest, skip: [first, ...others] };
};

/** Whether this is a copy that an array made of a whole part. */
export const isArrayCopy = (step: Step | undefined): step is Insert & { array: string } =>
  step?.kind === "insert" && step.array !== undefined;

// Names

const STEP = /(?<![a-z0-9/-])(?:[a-z0-9-]+\/)+/g;
const AROUND = /(?:side|corner|inside|outside)\(/y;

/**
 * A name on an original as a copy has it, or nothing if nothing in it is on what is repeated.
 * `inside` is what `closure` gives. What a fillet made says which edge it went on, so that is looked
 * into. What an array or a combine calls something is taken as a whole.
 */
export function renamedOn(
  text: string,
  inside: ReadonlySet<string>,
  array: string,
  copy: string,
): string | undefined {
  let [found, at, isChanged] = ["", 0, false];
  for (;;) {
    STEP.lastIndex = at;
    const step = STEP.exec(text);
    if (!step) break;
    const start = step.index;
    const after = start + step[0].length;
    found += text.slice(at, start);
    AROUND.lastIndex = after;
    const around = AROUND.exec(text);
    const isOn = inside.has(step[0].slice(0, -1));
    if (!isOn && around) {
      const from = after + around[0].length;
      const end = endOf(text, from);
      const own = renamedOn(text.slice(from, end), inside, array, copy);
      isChanged ||= own !== undefined;
      found += text.slice(start, from) + (own ?? text.slice(from, end));
      at = end;
      continue;
    }
    const end = endOf(text, after);
    const name = text.slice(start, end);
    found += isOn ? onRepeat(array, copy, name) : name;
    isChanged ||= isOn;
    at = end;
  }
  return isChanged ? found + text.slice(at) : undefined;
}

/** Where the name that this is in the middle of ends. */
function endOf(text: string, from: number) {
  let [at, depth] = [from, 0];
  for (; at < text.length; at++) {
    const sign = text[at]!;
    if (!depth && (")]+,[".includes(sign) || [" & ", " ["].some((it) => text.startsWith(it, at))))
      break;
    depth += Number(sign === "(") - Number(sign === ")");
  }
  return at;
}

/** An array that a fillet goes by: what `closure` gives, and the copies that are there. */
export interface Spreading {
  id: string;
  inside: ReadonlySet<string>;
  copies: string[];
}

/** All that an edge on an original stands for: the edges by these names, and those on every copy, each
 * with the one of `names` that it comes from. The arrays go from old to new. */
export function spread(names: string[], arrays: Spreading[]): Map<string, string> {
  const found = new Map(names.map((name) => [name, name]));
  for (const { id, inside, copies } of arrays)
    for (const [name, source] of [...found])
      for (const copy of copies) {
        const other = renamedOn(name, inside, id, copy);
        if (other === undefined) break;
        if (!found.has(other)) found.set(other, source);
      }
  return found;
}
