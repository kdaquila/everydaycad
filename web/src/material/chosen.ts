import type { EcadDocument, EcadFile, Part } from "@/format";
import { homesOf, insertOf } from "@/state/copies";
import { materialOn } from "@/state/materials";

/** The parts that the Material panel is about. */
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

/** The material that the originals of these copies have, if it is the same one and all of them are copies. */
export function originalOf({ file, document, parts }: Chosen) {
  const originals = parts.map(({ id }) => insertOf(document, id)?.original);
  const isThere = originals.every((id) => id !== undefined && homesOf(file).has(id));
  return isThere ? (shared(originals.map((id) => materialOn(file, id!))) ?? undefined) : undefined;
}
