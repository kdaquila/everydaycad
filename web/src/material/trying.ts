import { create } from "zustand";

import type { EcadFile } from "@/format";
import { changeMaterial } from "@/state/file";
import { lookOf, type Look, materialOn, partsWith } from "@/state/materials";

type Edit = (file: EcadFile) => EcadFile;

/** A change to a material that isn't done yet. The view shows it already, and the file gets it at the end. */
interface Trying {
  edit: Edit | undefined;
  /** The parts that show it: all that have the material, also the copies that follow one. */
  shown: string[];
  /** How they look with it. */
  look: Look | undefined;
}

const NONE: Trying = { edit: undefined, shown: [], look: undefined };

export const useTrying = create<Trying>(() => NONE);

/** Shows what an edit to the material of these parts would make of it. */
export function tryOut(file: EcadFile, parts: string[], edit: Edit) {
  const next = edit(file);
  const material = materialOn(next, parts[0] ?? "");
  const shown = partsWith(next, material).map(({ part }) => part.id);
  useTrying.setState({ edit, shown, look: lookOf(next, material) });
}

export const stopTrying = () => useTrying.setState(NONE);

/** Saves what was tried, if anything was, as one step to undo. */
export function keepTried() {
  const { edit } = useTrying.getState();
  stopTrying();
  if (edit) changeMaterial(edit);
}
