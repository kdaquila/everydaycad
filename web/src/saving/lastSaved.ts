import { openFile } from "@/state/file";

/**
 * What there is to look at while a panel holds something that can't be: the file, with what was saved
 * last. `id` is what the panel changes, if that is there already.
 */
export function lastSaved(id: string | undefined) {
  const file = openFile();
  return file && id ? { file, step: id } : undefined;
}
