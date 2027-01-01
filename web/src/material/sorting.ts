import type { BuiltInMaterial, EcadFile, Material } from "@/format";
import {
  BUILT_IN,
  familyOf,
  isBuiltIn,
  materialName,
  materialsOn,
  ownMaterial,
} from "@/state/materials";

/** What the table can be sorted by, which are the columns with words or a number. */
export type Column = "material" | "family" | "base" | "used";

export interface Sort {
  by: Column;
  isTurned: boolean;
}

/** The most used ones come first, and turning the order round puts the least used ones there. */
export const AT_FIRST: Sort = { by: "used", isTurned: false };

/** A click on the column that it goes by already turns the order round. */
export const sortAgain = (now: Sort, by: Column): Sort => ({
  by,
  isTurned: now.by === by && !now.isTurned,
});

/** How many parts in the file have each material. Nobody has those that aren't in here. */
export function usesIn(file: EcadFile): ReadonlyMap<Material, number> {
  const uses = new Map<Material, number>();
  for (const material of materialsOn(file).values())
    uses.set(material, (uses.get(material) ?? 0) + 1);
  return uses;
}

export const baseOf = (file: EcadFile, material: Material): BuiltInMaterial | undefined =>
  ownMaterial(file, material)?.base;

export const allIn = (file: EcadFile): Material[] => [
  ...(file.materials ?? []).map(({ id }) => id),
  ...BUILT_IN,
];

const byName = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/** Every material in this order. Among equal ones, your own come first, and then it goes by name. */
export function sorted(file: EcadFile, { by, isTurned }: Sort): Material[] {
  const uses = usesIn(file);
  const name = (material: Material) => materialName(file, material);
  const compare = {
    material: (a: Material, b: Material) => byName(name(a), name(b)),
    family: (a: Material, b: Material) => byName(familyOf(a), familyOf(b)),
    base: (a: Material, b: Material) => byName(baseOf(file, a) ?? "", baseOf(file, b) ?? ""),
    used: (a: Material, b: Material) => (uses.get(b) ?? 0) - (uses.get(a) ?? 0),
  }[by];
  const isEmpty = (material: Material) => by === "base" && isBuiltIn(material);
  return allIn(file).toSorted(
    (a, b) =>
      // An empty cell says nothing, so it comes last both ways.
      Number(isEmpty(a)) - Number(isEmpty(b)) ||
      (isTurned ? -1 : 1) * compare(a, b) ||
      Number(isBuiltIn(a)) - Number(isBuiltIn(b)) ||
      byName(name(a), name(b)),
  );
}

/**
 * The materials that there are now, in the order that they were sorted in. What was made since is on top,
 * with the newest first, so that no other row moves.
 */
export function inOrder(file: EcadFile, order: Material[]): Material[] {
  const there = new Set(allIn(file));
  const known = new Set(order);
  const made = (file.materials ?? []).map(({ id }) => id).filter((id) => !known.has(id));
  return [...made.toReversed(), ...order.filter((id) => there.has(id))];
}
