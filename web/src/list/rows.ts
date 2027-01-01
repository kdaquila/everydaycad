import type { EcadDocument, Joint, Part, RigidGroup, Step } from "@/format";
import { ORIGIN_NAMES, originThing } from "@/model/origin";
import type { Picked } from "@/model/selection";
import type { IconName } from "@/pieces/Icon";
import { usedUp } from "@/state/combining";
import { isMarker } from "@/state/edits";

/* What the Outline has in it, and in which order. `steps/rows.ts` is about the Steps panel. */

export const partKey = (id: string) => `part ${id}`;
export const stepKey = (id: string) => `step ${id}`;
export const jointKey = (id: string) => `joint ${id}`;
export const rigidGroupKey = (id: string) => `rigid_group ${id}`;
export const originKey = (name: string) => `built-in ${name}`;

export const partThing = (id: string): Picked => ({ kind: "part", part: id, name: "" });
export const stepThing = ({ id, part = "" }: Step): Picked => ({ kind: "step", part, name: id });
export const jointThing = ({ id }: Joint): Picked => ({ kind: "joint", part: "", name: id });
export const rigidGroupThing = ({ id }: RigidGroup): Picked => ({
  kind: "rigid_group",
  part: "",
  name: id,
});

/** The folders at the top level, by the keys of their rows. */
export const FOLDERS = {
  origin: { name: "Origin", icon: "ucs" },
  parts: { name: "Parts", icon: "group" },
  sketches: { name: "Sketches", icon: "group" },
  construction: { name: "Construction", icon: "group" },
  joints: { name: "Joints", icon: "group" },
} as const satisfies Record<string, { name: string; icon: IconName }>;
export type FolderKey = keyof typeof FOLDERS;
export const isFolder = (key: string): key is FolderKey => Object.hasOwn(FOLDERS, key);

/** One line of a list, with what clicking it selects. */
export interface Row {
  key: string;
  things: Picked[];
  /** The row that it is folded under. */
  parent?: string;
  canFold: boolean;
}

/** What is in each folder, in the order of the file. */
export interface Outline {
  /** Without those that a combine has used up. */
  parts: Part[];
  sketches: Step[];
  /** Planes, axes, points and coordinate systems. */
  construction: Step[];
  /** What a click on each folder selects. Joints isn't there without any. */
  things: Partial<Record<FolderKey, Picked[]>>;
  /** All rows, also those that are folded away. */
  rows: Row[];
}

/** Whether parts use each other, as they can in a file by hand. Then none of them is a piece of another. */
function isInCircle(document: EcadDocument, id: string) {
  const used = usedUp(document);
  const seen = new Set<string>();
  let whole = used.get(id)?.part;
  while (whole !== undefined && whole !== id && !seen.has(whole)) {
    seen.add(whole);
    whole = used.get(whole)?.part;
  }
  return whole === id;
}

const ofSteps = (own: Step[]) => own.map((step) => [stepKey(step.id), stepThing(step)] as const);

/** Documents are never changed in place, so this is only worked out once for each. */
const known = new WeakMap<EcadDocument, Outline>();

export function outlineOf(document: EcadDocument): Outline {
  const before = known.get(document);
  if (before) return before;
  const { steps, joints, rigid_groups: groups = [] } = document;
  const used = usedUp(document);
  const parts = document.parts.filter(({ id }) => !used.has(id) || isInCircle(document, id));
  const sketches = steps.filter(({ kind }) => kind === "sketch");
  const construction = steps.filter(isMarker);
  const inside = {
    origin: ORIGIN_NAMES.map((name) => [originKey(name), originThing(name)] as const),
    parts: parts.map(({ id }) => [partKey(id), partThing(id)] as const),
    sketches: ofSteps(sketches),
    construction: ofSteps(construction),
    ...((joints.length > 0 || groups.length > 0) && {
      joints: [
        ...joints.map((joint) => [jointKey(joint.id), jointThing(joint)] as const),
        ...groups.map((group) => [rigidGroupKey(group.id), rigidGroupThing(group)] as const),
      ],
    }),
  };
  const folders = Object.entries(inside);
  const found: Outline = {
    parts,
    sketches,
    construction,
    things: Object.fromEntries(folders.map(([key, own]) => [key, own.map(([, thing]) => thing)])),
    rows: folders.flatMap(([folder, own]): Row[] => [
      { key: folder, things: own.map(([, thing]) => thing), canFold: own.length > 0 },
      ...own.map(([key, thing]) => ({ key, things: [thing], parent: folder, canFold: false })),
    ]),
  };
  known.set(document, found);
  return found;
}

/** The rows that a row is folded under, from the nearest one. */
export function parentsOf(rows: Row[], key: string): string[] {
  const parent = rows.find((row) => row.key === key)?.parent;
  return parent === undefined ? [] : [parent, ...parentsOf(rows, parent)];
}

/** The rows that can be seen while these are folded. */
export function shownRows(rows: Row[], folded: ReadonlySet<string>) {
  const hidden = new Set(folded);
  return rows.filter(({ key, parent }) => {
    const isShown = parent === undefined || !hidden.has(parent);
    if (!isShown) hidden.add(key);
    return isShown;
  });
}
