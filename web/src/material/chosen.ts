import type { EcadDocument, EcadFile, Material, Part } from "@/format";
import { homesOf, insertOf } from "@/state/copies";
import { isShaping } from "@/hiding/steps";
import type { Picked } from "@/model/selection";
import { materialOn } from "@/state/materials";

/** What counts for a material among what is selected: parts, all that is on one, and the steps that shape one. */
export function onParts(document: EcadDocument | undefined, selected: Picked[]): Picked[] {
  if (!document || !selected.length) return [];
  const steps = new Map(document.steps.map((step) => [step.id, step]));
  const parts = new Set(document.parts.map(({ id }) => id));
  return selected.filter(
    ({ kind, part, name }) =>
      parts.has(part) &&
      (kind === "step"
        ? isShaping(steps.get(name))
        : kind !== "joint" && kind !== "rigid_group" && kind !== "origin"),
  );
}

/** The whole parts that those are on, as a material always covers all of a part. */
export function chosenParts(document: EcadDocument | undefined, selected: Picked[]): Part[] {
  const ids = new Set(onParts(document, selected).map(({ part }) => part));
  return ids.size ? document!.parts.filter(({ id }) => ids.has(id)) : [];
}

export const count = (number: number) => `${number} ${number === 1 ? "part" : "parts"}`;

const CALLED: Partial<Record<Picked["kind"], [one: string, more: string]>> = {
  part: ["part", "parts"],
  face: ["face", "faces"],
  edge: ["edge", "edges"],
  corner: ["corner", "corners"],
  spot: ["point", "points"],
  step: ["step", "steps"],
};

/** What is selected, and on which parts. */
export function titleOf(things: Picked[], parts: Part[]) {
  const whole = parts.length === 1 ? parts[0]!.name : count(parts.length);
  const others = things.filter(({ kind }) => kind !== "part");
  const [first] = others;
  if (!first) return whole;
  const isOneKind = things.every(({ kind }) => kind === first.kind);
  const [one, more] = (isOneKind && CALLED[first.kind]) || ["thing", "things"];
  const isOne = things.length === 1;
  return `${isOne ? `${one[0]!.toUpperCase()}${one.slice(1)}` : `${things.length} ${more}`} of ${whole}`;
}

/** What a material is picked for. */
export interface Chosen {
  file: EcadFile;
  document: EcadDocument;
  parts: Part[];
}

/** What all of them have in common, or null if they differ. */
export function shared<Value>(values: Value[]) {
  return values.every((value) => value === values[0]) ? values[0] : null;
}

/** Whether all of them are copies that have the material of their original. */
export const areFollowing = (parts: Part[]) =>
  parts.every(({ material }) => material === undefined);

/** The material that the originals of these copies have, or null if they differ. Undefined if not all are copies. */
export function originalOf({ file, document, parts }: Chosen): Material | null | undefined {
  const originals = parts.map(({ id }) => insertOf(document, id)?.original);
  const isThere = originals.every((id) => id !== undefined && homesOf(file).has(id));
  return isThere ? shared(originals.map((id) => materialOn(file, id!))) : undefined;
}
