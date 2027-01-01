import type { EcadDocument, EcadFile, Step } from "@/format";

import { combinedIn } from "./combining";
import { insertsOf } from "./copies";
import { GEOMETRY, STEPS, stepsNamedIn, textsIn } from "./edits";
import { builds, firstPart, isArray } from "./repeating";

/*
 * Which copies of parts can't be built, as their original needs them.
 *
 * A step only uses what comes before it in the list of its document, and sees every part as it is at
 * that place in the list. A copy is the one exception: it has the shape that its original has after all
 * its steps, and those can come later, or be in another document. This goes by single steps, and not by
 * whole parts, so two parts can each use the other as long as no copy needs itself in the end.
 *
 * `order.py` has the same rules for the engine, and `order.python.test.ts` compares the two.
 */

/** What a combine brought is only looked up on the part that it brought it to, so
 * `combine-1/from(peg/top)` is about combine-1, and not about peg. */
function withoutBrought(text: string) {
  let left = text;
  for (let start = left.indexOf("/from("); start >= 0; start = left.indexOf("/from(", start)) {
    let at = start + "/from(".length;
    for (let depth = 1; at < left.length && depth; at++)
      depth += Number(left[at] === "(") - Number(left[at] === ")");
    left = left.slice(0, start + 1) + left.slice(at);
  }
  return left;
}

/** Steps are never changed in place, so this is only worked out once for each. */
const known = new WeakMap<Step, ReadonlySet<string>>();

/** The ids of the steps whose sketches, faces and so on this one goes by. */
function namedIn(step: Step): ReadonlySet<string> {
  const found = known.get(step);
  if (found) return found;
  const named = new Set(
    textsIn(step).flatMap(({ text, field }) =>
      STEPS.has(field) ? [text] : GEOMETRY.has(field) ? stepsNamedIn(withoutBrought(text)) : [],
    ),
  );
  known.set(step, named);
  return named;
}

/** A new part that ends at the next thing in its way goes by every part that is there. */
const takesAll = (step: Step) =>
  step.kind === "extrude" && step.operation === "new" && step.extent.kind === "next";

/** One step, and those that it can't be built without, straight away. */
interface Node {
  step: Step;
  home: EcadDocument;
  needs: Node[];
}

/** Every step of the file, and the last one of the original of each copy. */
function nodesOf(file: EcadFile) {
  const nodes: Node[] = [];
  const places = new Map<Node, number>();
  /** With the part whose middle says where the array of a copy starts. */
  const copies: { node: Node; original: string; beside?: string }[] = [];
  /** The last step of each part. */
  const ends = new Map<string, Node>();
  for (const home of file.documents) {
    const steps = new Map<string, Node>();
    /** The last step so far of each part. */
    const parts = new Map<string, Node>();
    /** The part that each used one is a piece of. */
    const wholes = new Map<string, string>();
    const wholeOf = (part: string) => {
      let whole = part;
      // A file by hand could go around in a circle.
      for (const seen = new Set<string>(); wholes.has(whole) && !seen.has(whole);) {
        seen.add(whole);
        whole = wholes.get(whole)!;
      }
      return whole;
    };
    for (const step of home.steps) {
      const used = builds(step) && step.part !== undefined ? [step.part, ...combinedIn(step)] : [];
      if (takesAll(step)) used.push(...[...parts.keys()].filter((part) => !wholes.has(part)));
      const needs = new Set<Node>();
      for (const id of namedIn(step)) {
        const maker = steps.get(id);
        if (!maker) continue; // It isn't there, or comes later.
        needs.add(maker);
        const { part } = maker.step;
        if (builds(maker.step) && part !== undefined) used.push(wholeOf(part));
      }
      for (const part of used) {
        const last = parts.get(part);
        if (last) needs.add(last);
      }
      const inOrder = [...needs].toSorted((a, b) => places.get(a)! - places.get(b)!);
      const node: Node = { step, home, needs: inOrder };
      places.set(node, places.size);
      nodes.push(node);
      steps.set(step.id, node);
      if (step.kind === "insert") {
        const array = steps.get(step.array ?? "")?.step;
        const before = [...steps.values()].map((it) => it.step);
        const beside = isArray(array) ? firstPart(before, array) : undefined;
        copies.push({ node, original: step.original, beside });
      }
      if (!builds(step) || step.part === undefined || wholes.has(step.part)) continue;
      parts.set(step.part, node);
      if (step.kind === "combine" && !step.keep)
        for (const part of combinedIn(step)) if (!wholes.has(part)) wholes.set(part, step.part);
    }
    for (const [part, node] of parts) ends.set(part, node);
  }
  const lasts = new Map<Node, Node>();
  for (const { node, original, beside } of copies) {
    const last = ends.get(original);
    if (!last) continue;
    lasts.set(node, last);
    node.needs.push(last);
    const first = ends.get(beside ?? "");
    if (first) node.needs.push(first);
  }
  return { nodes, ends, lasts };
}

/** From a step to another one that it needs, by the shortest way, or nothing if it doesn't. */
function wayTo(start: Node, end: Node): Node[] | undefined {
  const cameFrom = new Map<Node, Node | undefined>([[start, undefined]]);
  const waiting = [start];
  for (const node of waiting) {
    if (node === end) break;
    for (const other of node.needs) {
      if (cameFrom.has(other)) continue;
      cameFrom.set(other, node);
      waiting.push(other);
    }
  }
  if (!cameFrom.has(end)) return undefined;
  const way: Node[] = [];
  for (let node: Node | undefined = end; node; node = cameFrom.get(node)) way.unshift(node);
  return way;
}

/** What is wrong with a copy that its original needs. `way` goes from that one back to the copy. */
function inWords(way: Node[]) {
  const [first, copy] = [way[0]!, way.at(-1)!];
  if (first.step.part === copy.step.part)
    return "A part can't be a copy of itself. Pick another one.";
  const called = ({ step, home }: Node) => {
    const name = home.parts.find(({ id }) => id === step.part)?.name ?? step.part;
    return home === copy.home ? `"${name}"` : `"${name}" in "${home.name}"`;
  };
  const reasons: string[] = [];
  let by = first;
  for (const node of way.slice(1)) {
    if (!builds(node.step)) continue;
    const [one, other] = [called(by), called(node)];
    if (one !== other)
      reasons.push(
        by.step.kind === "insert"
          ? `${one} is a copy of ${other}`
          : `${one} needs ${other} for "${by.step.name}"`,
      );
    by = node;
  }
  return (
    `${called(copy)} can't be a copy of ${called(first)}, as neither could be built first: ` +
    `${reasons.join(", and ")}.`
  );
}

/** The steps of this document that a part can't be built without: its own, and those of other parts that
 * they go by. */
export function neededBy(
  file: EcadFile,
  document: EcadDocument,
  part: string,
): ReadonlySet<string> {
  const waiting = nodesOf(file).nodes.filter(
    ({ step, home }) => home.id === document.id && step.part === part,
  );
  const seen = new Set(waiting);
  for (const node of waiting)
    for (const other of node.needs)
      if (!seen.has(other)) {
        seen.add(other);
        waiting.push(other);
      }
  return new Set(waiting.flatMap(({ step, home }) => (home.id === document.id ? [step.id] : [])));
}

/** Files are never changed in place either. */
const found = new WeakMap<EcadFile, ReadonlyMap<string, string>>();

/** What is wrong with each copy that its original needs, by the id of its step. */
export function circlesIn(file: EcadFile): ReadonlyMap<string, string> {
  const before = found.get(file);
  if (before) return before;
  const circles = new Map<string, string>();
  if (file.documents.some((document) => insertsOf(document).length)) {
    const { nodes, lasts } = nodesOf(file);
    const inCircles = circling(nodes);
    for (const [node, last] of lasts) {
      const way = inCircles.has(node) ? wayTo(last, node) : undefined;
      if (way) circles.set(node.step.id, inWords(way));
    }
  }
  found.set(file, circles);
  return circles;
}

/** The steps that need themselves in the end. What is left after taking off all that needs nothing
 * more, and then all that nothing more needs, still has steps between two circles in it. `wayTo` leaves
 * those out. */
function circling(nodes: Node[]): ReadonlySet<Node> {
  const left = new Set(nodes);
  const users = new Map<Node, Node[]>(nodes.map((node) => [node, []]));
  for (const node of nodes) for (const other of node.needs) users.get(other)!.push(node);
  const peel = (from: (node: Node) => Node[], to: (node: Node) => Node[]) => {
    const count = new Map(
      [...left].map((node) => [node, from(node).filter((it) => left.has(it)).length]),
    );
    const waiting = [...left].filter((node) => !count.get(node));
    for (const node of waiting) {
      left.delete(node);
      for (const other of to(node)) {
        if (!left.has(other)) continue;
        const now = count.get(other)! - 1;
        count.set(other, now);
        if (!now) waiting.push(other);
      }
    }
  };
  const needsOf = ({ needs }: Node) => needs;
  const usersOf = (node: Node) => users.get(node)!;
  peel(needsOf, usersOf);
  peel(usersOf, needsOf);
  return left;
}

/** Why each of these parts can't be the original of a copy that is there already, for those that
 * can't. A new copy can be one of any part, as nothing needs it yet. */
export function whyNotCopies(file: EcadFile, step: string, originals: string[]) {
  const { nodes, ends } = nodesOf(file);
  const copy = nodes.find((node) => node.step.id === step && node.step.kind === "insert");
  const reasons = new Map<string, string>();
  if (!copy) return reasons;
  for (const original of originals) {
    const last = ends.get(original);
    const way = last && wayTo(last, copy);
    if (way) reasons.set(original, inWords(way));
  }
  return reasons;
}

/** What is wrong with a copy that this change brings into a circle, if it does that to any. */
export function newCircle(before: EcadFile, after: EcadFile): string | undefined {
  const old = circlesIn(before);
  return [...circlesIn(after)].find(([step]) => !old.has(step))?.[1];
}
