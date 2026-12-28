import type { EcadFile } from "@/format";
import { isSame } from "@/isSame";

const withoutLooks = (file: EcadFile) => ({
  ...file,
  documents: file.documents.map((document) => ({
    ...document,
    parts: document.parts.map((part) => ({
      ...part,
      name: undefined,
      material: undefined,
      color: undefined,
      place: undefined,
    })),
    steps: document.steps.map((step) => ({ ...step, name: undefined, group: undefined })),
  })),
});

/** Whether two files make the same shapes, as they differ in names, groups, looks and where parts are at most. */
export const isSameShape = (a: EcadFile | null, b: EcadFile | null) =>
  a === b || (a !== null && b !== null && isSame(withoutLooks(a), withoutLooks(b)));
