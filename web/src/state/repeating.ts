import type {
  Array1,
  Combine,
  EcadDocument,
  EcadFile,
  Insert,
  Mirror,
  PartPlace,
  Sketch,
  Step,
} from "@/format";
import { isSame } from "@/isSame";
import { andThen, type Placing, placingOf, undone, writtenOf } from "@/move/placing";
import type { Places } from "@/move/state";
import type { SyncedCopies } from "@/server/messages";

/*
 * What an array repeats, and what its copies are called.
 *
 * An array repeats steps of a part, or whole parts. Another array can be among those, and then all that
 * it makes is repeated too. A name on a copy says which copy it is, and then what the original calls
 * it: `row/3(peg/top)`. `repeating.py` has the same rules for the engine.
 *
 * A mirror goes by the same rules, as an array with one copy, number 2. It repeats steps of a part, or
 * else all that the part is by then.
 */

export type ArrayStep = Array1;
export type ArrayShape = ArrayStep["shape"];
export type CopyNumber = number | string;

const REPEATABLE = new Set<Step["kind"]>([
  "extrude",
  "revolve",
  "sweep",
  "loft",
  "array",
  "mirror",
]);

/** Which copy the other side of a mirror is. The original is number 1, as in an array. */
export const MIRRORED = "2";

export type Repeating = ArrayStep | Mirror;

/** What an array calls something on a copy, without its own id: `3(peg/top)`. */
export const COPY = /^([0-9]+|[a-z]+[0-9]+)\((.+\/.+)\)$/s;

/** What a copy of an array has instead of a name on the original. */
export const onRepeat = (array: string, copy: string, name: string) => `${array}/${copy}(${name})`;

export const isArray = (step: Step | undefined): step is ArrayStep => step?.kind === "array";

export const isMirror = (step: Step | undefined): step is Mirror => step?.kind === "mirror";

/** Whether this repeats other steps. */
export const isRepeating = (step: Step | undefined): step is Repeating =>
  isArray(step) || isMirror(step);

/** Whether this mirrors a whole part, and joins the two halves. */
export const isOfWhole = (step: Step | undefined): step is Mirror =>
  isMirror(step) && !step.repeats;

/** The part that is a mirror image of another one, if this step makes one. */
export const isMirrorImage = (step: Step | undefined): step is Insert & { across: string } =>
  step?.kind === "insert" && step.across !== undefined;

/** Whether this repeats whole parts. Its copies then are parts of their own. */
export const isOfParts = (step: Step | undefined): step is ArrayStep =>
  isArray(step) && step.part === undefined;

const NO_SHAPE = new Set<Step["kind"]>(["sketch", "plane", "axis", "point", "ucs"]);

/** Whether a step changes a solid. An array of whole parts doesn't, as each copy has a step of its
 * own. */
export const builds = (step: Step) => !NO_SHAPE.has(step.kind) && !isOfParts(step);

/** The steps that a part is made of where this mirrors it, also those of parts that combines have used
 * up for it. */
function allOf(steps: Step[], mirror: Mirror): Set<string> {
  const found = new Map<string, Set<string>>();
  for (const step of steps) {
    if (step.id === mirror.id) break;
    if (step.part === undefined) continue;
    const own = found.get(step.part) ?? new Set();
    found.set(step.part, own.add(step.id));
    for (const { part } of usedUpBy(step)) {
      for (const id of found.get(part) ?? []) own.add(id);
      found.delete(part);
    }
  }
  return found.get(mirror.part) ?? new Set();
}

const usedUpBy = (step: Step): Combine["others"][number][] =>
  step.kind === "combine" && !step.keep ? step.others : [];

/** The steps that an array or a mirror repeats, with those that the arrays in it repeat, and those
 * arrays. */
export function closure(
  steps: Step[],
  array: Mirror | { repeats?: string[] },
): Set<string> {
  if ("kind" in array && !array.repeats) return allOf(steps, array);
  const byId = new Map(steps.map((step) => [step.id, step]));
  const found = new Set<string>(array.repeats);
  // It gets longer on the way.
  for (const id of found) {
    const step = byId.get(id);
    if (isRepeating(step)) for (const other of step.repeats ?? []) found.add(other);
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

/** Why this can't be repeated or mirrored along with other steps of its part, in the words of a
 * panel. */
export function whyNotRepeated(
  step: Step | undefined,
  by: Repeating["kind"] = "array",
): string | undefined {
  const isByMirror = by === "mirror";
  if (step?.kind === "fillet" || step?.kind === "chamfer")
    return isByMirror
      ? `A ${step.kind} can't be mirrored by itself. On the original, it goes on the other side too.`
      : `A ${step.kind} can't be repeated. Add it after the array. On the original, it goes on every copy.`;
  if (!step || !REPEATABLE.has(step.kind))
    return `${isByMirror ? "A mirror" : "An array"} repeats what adds to a part or cuts it, and arrays and mirrors of that.`;
  if (isOfWhole(step))
    return `That makes the other half of the whole part, so it can't be ${isByMirror ? "mirrored" : "repeated"} by itself.`;
  if ("operation" in step && step.operation === "new")
    return `This makes the part itself. Pick the whole part to ${isByMirror ? "mirror" : "repeat"} that.`;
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
  const points = all
    .filter((each) => typeof each === "string")
    .toSorted((a, b) => (a < b ? -1 : 1));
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

/**
 * These places, with those of the copies that arrays make of the parts. The original leads, so its
 * copies go along with it, and one that was moved by itself stays off by as much.
 */
export function withArrayCopies({ parts, steps }: EcadDocument, places: Places): Places {
  const own = new Map(steps.flatMap((it) => (isArrayCopy(it) ? [[it.part, it.original]] : [])));
  if (!own.size) return places;
  const before = new Map(parts.map(({ id, place }) => [id, place]));
  const were = new Map(parts.map(({ id, place }) => [id, placingOf(place)]));
  const now = new Map<string, Placing>();
  const found: Record<string, PartPlace | undefined> = { ...places };
  const look = (id: string): Placing => {
    const done = now.get(id);
    if (done) return done;
    const was = were.get(id)!;
    now.set(id, was); // A file by hand could go around in a circle.
    const source = own.get(id);
    if (id in places && !isSame(writtenOf(placingOf(places[id])), writtenOf(was)))
      now.set(id, placingOf(places[id])); // It goes somewhere by itself.
    else if (source !== undefined && were.has(source)) {
      const [lead, start] = [look(source), were.get(source)!];
      if (lead !== start) {
        const isAlong = isSame(before.get(id), before.get(source));
        now.set(id, isAlong ? lead : andThen(andThen(lead, undone(start)), was));
        found[id] = writtenOf(now.get(id)!);
      }
    }
    return now.get(id)!;
  };
  for (const { id } of parts) look(id);
  return found;
}

/** The document with these parts in other places, and the copies that go along. */
export function placedIn(document: EcadDocument, places: Places): EcadDocument {
  const all = withArrayCopies(document, places);
  const parts = document.parts.map((part) => {
    if (!(part.id in all)) return part;
    const { place: _place, ...rest } = part;
    const place = all[part.id];
    return place ? { ...rest, place } : rest;
  });
  return { ...document, parts };
}

/** The file with as many copies of whole parts as their arrays make, which the engine worked out. */
export const withSynced = (file: EcadFile, synced: SyncedCopies[]): EcadFile => ({
  ...file,
  documents: file.documents.map((document) => {
    const news = synced.find((each) => each.document === document.id);
    if (!news) return document;
    const removed = new Set(news.removed);
    const parts = document.parts.filter(({ id }) => !removed.has(id));
    const steps = document.steps.filter((it) => !(isArrayCopy(it) && removed.has(it.part)));
    for (const { id, name, original, array, number, place, after_part, after_step } of news.added) {
      const [part, step] = [
        parts.findIndex((it) => it.id === after_part),
        steps.findIndex((it) => it.id === after_step),
      ];
      parts.splice(part < 0 ? parts.length : part + 1, 0, { id, name, ...(place && { place }) });
      steps.splice(step < 0 ? steps.length : step + 1, 0, {
        id,
        name,
        kind: "insert",
        part: id,
        original,
        array,
        number,
      });
    }
    return { ...document, parts, steps };
  }),
});

// Names

/** The name on the original, and which copies it is on, from the inside out. */
export function offArrays(name: string) {
  const copies: { array: string; copy: string }[] = [];
  const strip = (text: string): string => {
    const start = /(?<![a-z0-9/-])([a-z0-9-]+)\/([0-9]+|[a-z]+[0-9]+)\((?=[a-z0-9-]+\/)/.exec(text);
    if (!start) return text;
    const from = start.index + start[0].length;
    const end = endOf(text, from);
    const inner = strip(text.slice(from, end));
    const [, array = "", copy = ""] = start;
    if (!copies.some((it) => it.array === array && it.copy === copy)) copies.push({ array, copy });
    return text.slice(0, start.index) + inner + strip(text.slice(end + 1));
  };
  return { name: strip(name), copies };
}

const STEP = /(?<![a-z0-9/-])(?:[a-z0-9-]+\/)+/g;
const AROUND = /(?:side|corner|inside|outside)\(/y;
const ON_COPY = /[a-z]*[0-9]+\(/y;

/**
 * A name on an original as a copy has it, or nothing if nothing in it is on what is repeated.
 * `inside` is what `closure` gives. What a fillet made says which edge it went on, so that is looked
 * into. What an array or a combine calls something is taken as a whole. An edge where a copy meets
 * something is only there, so that has no other one either.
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
    // After the step of a copied part come those of its original.
    const isOn = inside.has(step[0].split("/")[0]!);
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
    ON_COPY.lastIndex = after;
    const own = isOn ? null : ON_COPY.exec(text);
    if (own && renamedOn(text.slice(after + own[0].length, end - 1), inside, array, copy))
      return undefined;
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
  for (const { id, inside, copies } of arrays) {
    const before = [...found]; // What this array adds isn't repeated by it once more.
    for (const [name, source] of before)
      for (const copy of copies) {
        const other = renamedOn(name, inside, id, copy);
        if (other === undefined) break;
        if (!found.has(other)) found.set(other, source);
      }
  }
  return found;
}
