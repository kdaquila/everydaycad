// @vitest-environment node
// Looks for copies that can't be built in random files, and compares that with what the engine says.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import type { Combine, EcadDocument, EcadFile, Step } from "../format";
import { circlesIn, whyNotCopies } from "./order";

/** Numbers from 0 to 1 that are the same every time. */
function random(seed: number) {
  let now = seed;
  return () => {
    now = (now * 48_271) % 2_147_483_647;
    return now / 2_147_483_647;
  };
}

const EMPTY = { points: [], shapes: [], constraints: [], dimensions: [] };

/** Two documents, with copies that are of any part at all. */
function make(seed: number): EcadFile {
  const next = random(seed);
  const pick = <Item>(items: Item[]) => items[Math.floor(next() * items.length)]!;
  const names = ["a", "b", "c", "d", "e", "f"];
  const documents = ["one", "two"].map((home): EcadDocument => {
    const parts: string[] = [];
    const steps: Step[] = [];
    /** What can be named: something that a step of this document made. */
    const makers: string[] = [];
    const add = (step: Step) => {
      steps.push(step);
      if (step.kind !== "sketch") makers.push(step.id);
    };
    const solid = (part: string, operation: "new" | "add") => {
      const id = `${home}${steps.length}`;
      const on = makers.length && next() < 0.6 ? `${pick(makers)}/top` : "XY";
      add({ id: `${id}-outline`, name: `Outline ${id}`, kind: "sketch", part, on, ...EMPTY });
      const extent = next() < 0.15 ? ({ kind: "next" } as const) : undefined;
      add({
        id,
        name: `Step ${id}`,
        kind: "extrude",
        part,
        sketch: `${id}-outline`,
        operation,
        extent: extent ?? { kind: "distance", distance: 3 },
      });
    };
    for (const name of names) {
      const part = `${home}-${name}`;
      parts.push(part);
      if (next() < 0.45) {
        const original = `${pick(["one", "two"])}-${pick(names)}`;
        add({ id: part, name: part, kind: "insert", part, original });
      } else solid(part, "new");
      if (next() < 0.5) solid(pick(parts), "add");
      const [to, other] = [pick(parts), pick(parts)];
      if (next() < 0.3 && to !== other) {
        const id = `${home}${steps.length}`;
        const others: Combine["others"] = [{ part: other }];
        const keep = next() < 0.4 && { keep: true };
        add({ id, name: id, kind: "combine", part: to, operation: "join", others, ...keep });
        if (next() < 0.5) {
          const on = `${id}/from(${pick(makers)}/top)`;
          add({ id: `${id}-on`, name: `On ${id}`, kind: "sketch", part: to, on, ...EMPTY });
        }
      }
    }
    return {
      id: home,
      name: `Document ${home}`,
      parts: parts.map((id) => ({ id, name: id.toUpperCase() })),
      steps,
      joints: [],
    };
  });
  return { version: 1, variables: [], documents };
}

const script = `
import json, sys
from everydaycad.format_types import EcadFile
from everydaycad.order import circles, why_not_copy

for text, step, originals in json.load(sys.stdin):
    file = EcadFile.model_validate(text)
    found = {id: why for (_, id), why in circles(file).items()}
    reasons = {it: why for it in originals if (why := why_not_copy(file, step, it))}
    print(json.dumps([found, reasons]))
`;

test("the page and the engine agree about which copies can't be built, and why", () => {
  const cases = Array.from({ length: 60 }, (_, seed) => {
    const file = make(seed + 1);
    const steps = file.documents.flatMap((document) => document.steps);
    const copies = steps.filter(({ kind }) => kind === "insert");
    const step = copies[seed % copies.length]?.id ?? "";
    const originals = file.documents.flatMap(({ parts }) => parts.map(({ id }) => id));
    return [file, step, originals] as const;
  });
  const output = execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", script], {
    cwd: path.resolve(import.meta.dirname, "../../../engine"),
    input: JSON.stringify(cases),
    encoding: "utf8",
  });
  const theirs: unknown[] = output
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const ours = cases.map(([file, step, originals]) => [
    Object.fromEntries(circlesIn(file)),
    Object.fromEntries(whyNotCopies(file, step, originals)),
  ]);
  expect(ours).toEqual(theirs);
  const counts = ours.map(([circles]) => Object.keys(circles!).length);
  expect(counts.filter(Boolean).length).toBeGreaterThan(10);
  expect(counts.filter((count) => !count).length).toBeGreaterThan(10);
});
