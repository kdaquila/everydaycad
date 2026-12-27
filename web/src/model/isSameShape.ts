import type { EcadFile } from "@/format";
import { isSame } from "@/isSame";

const withoutLooks = (file: EcadFile) => ({
  ...file,
  documents: file.documents.map((document) => ({
    ...document,
    parts: document.parts.map((part) => ({ ...part, material: undefined, color: undefined })),
  })),
});

/** Whether two files make the same shapes, as they differ in materials and colors at most. */
export const isSameShape = (a: EcadFile | null, b: EcadFile | null) =>
  a === b || (a !== null && b !== null && isSame(withoutLooks(a), withoutLooks(b)));
