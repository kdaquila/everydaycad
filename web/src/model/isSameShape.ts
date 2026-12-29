import type { EcadFile } from "@/format";
import { isSame } from "@/isSame";
import { isOfParts } from "@/state/repeating";

const withoutLooks = (file: EcadFile) => ({
  ...file,
  documents: file.documents.map((document) => ({
    ...document,
    parts: document.parts.map((part) => ({
      ...part,
      name: undefined,
      material: undefined,
      color: undefined,
      // An array of whole parts goes by where they are.
      place: document.steps.some(isOfParts) ? part.place : undefined,
    })),
    steps: document.steps.map((step) => ({ ...step, name: undefined, group: undefined })),
  })),
});

/** Whether two files make the same shapes, as they differ in names, groups, looks and where parts are at most. */
export const isSameShape = (a: EcadFile | null, b: EcadFile | null) =>
  a === b || (a !== null && b !== null && isSame(withoutLooks(a), withoutLooks(b)));
