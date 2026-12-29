import type { Combine, EcadDocument, Step } from "@/format";

import { combinedIn, within } from "./combining";

/*
 * What later steps call the faces that a combine brought to its part. While the other part is used up,
 * they keep their names: `peg/top`. If it is kept, that is its own face, and the one that was brought
 * is `combine-1/from(peg/top)`. So when that changes, the names have to follow. Otherwise they would
 * come to mean another face, without a word. `brought.py` has the same rules.
 */

/** Where what a step calls something ends, if it starts here. */
function endOf(name: string, start: number) {
  let depth = 0;
  let at = start;
  for (; at < name.length; at += 1) {
    const sign = name.charAt(at);
    if (!depth && ")&,[]+".includes(sign)) break;
    depth += Number(sign === "(") - Number(sign === ")");
  }
  return start + name.slice(start, at).trimEnd().length;
}

const BUILDS_NOTHING = new Set<Step["kind"]>(["sketch", "plane", "axis", "point", "ucs"]);

/** The steps that made what is on these parts when this step uses them, and all steps before it. */
export function makersOf(document: EcadDocument, id: string, parts: string[]) {
  const steps = document.steps.slice(
    0,
    document.steps.findIndex((step) => step.id === id),
  );
  const inside = within({ ...document, steps });
  const own = new Set(parts.flatMap((part) => [...(inside.get(part) ?? [])]));
  const made = steps.filter(({ kind, part }) => !BUILDS_NOTHING.has(kind) && own.has(part ?? ""));
  return { made: new Set(made.map((it) => it.id)), before: new Set(steps.map((it) => it.id)) };
}

type Makers = ReturnType<typeof makersOf>;

/** The same name once the part is kept. What an earlier combine brought elsewhere isn't from this
 * one. */
export function wrapped(name: string, step: string, { made, before }: Makers) {
  const maker = /(?<![a-z0-9/-])(?:[a-z0-9-]+\/)+/g;
  let found = "";
  let at = 0;
  for (let next = maker.exec(name); next; next = maker.exec(name)) {
    const start = next.index;
    const after = start + next[0].length;
    const end = endOf(name, after);
    const first = next[0].slice(0, next[0].indexOf("/"));
    found += name.slice(at, start);
    if (made.has(first)) {
      found += `${step}/from(${name.slice(start, end)})`;
      at = end;
    } else if (before.has(first) && name.startsWith("from(", after)) {
      found += name.slice(start, end);
      at = end;
    } else {
      found += next[0];
      at = after;
    }
    maker.lastIndex = at;
  }
  return found + name.slice(at);
}

/** The same name once the part is used up. */
export function unwrapped(name: string, step: string, { made }: Makers) {
  const start = `${step}/from(`;
  let found = "";
  let at = 0;
  for (let here = name.indexOf(start); here >= 0; here = name.indexOf(start, at)) {
    const inside = here + start.length;
    const end = endOf(name, here + step.length + 1);
    const isWhole = !/[a-z0-9/-]/.test(name.charAt(here - 1));
    found +=
      isWhole && made.has(name.slice(inside, name.indexOf("/", inside)))
        ? name.slice(at, here) + name.slice(inside, end - 1)
        : name.slice(at, end);
    at = end;
  }
  return found + name.slice(at);
}

/** How to change the names after a combine was changed or taken out, for later steps and for joints
 * and notes. `document` is from before. */
export function namesAfter(document: EcadDocument, was: Combine, now: Combine | undefined) {
  const there = now ? combinedIn(now) : [];
  const [still, gone] = [true, false].map((isThere) =>
    combinedIn(was).filter((id) => there.includes(id) === isThere),
  );
  const [lost, kept] = [gone, still].map((ids = []) => makersOf(document, was.id, ids));
  const back = makersOf(document, was.id, there);
  const inside = within(document);
  /** Joints and notes of these parts mean their own faces. */
  const own = new Set(still?.flatMap((id) => [...(inside.get(id) ?? [])]));
  const follow = (name: string) => {
    if (!now) return name;
    if (!was.keep && now.keep) return wrapped(name, was.id, kept!);
    return now.keep ? name : unwrapped(name, was.id, back);
  };
  return {
    own: !was.keep && now?.keep ? own : new Set<string>(),
    follow,
    inStep: (name: string) => follow(was.keep ? name : wrapped(name, was.id, lost!)),
  };
}
