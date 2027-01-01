import { create } from "zustand";

import type { EcadFile, Material } from "@/format";
import { changeMaterial } from "@/state/file";
import { lookOf, type Look, partsWith } from "@/state/materials";

type Edit = (file: EcadFile) => EcadFile;

/** A change to a material that isn't done yet. The view shows it already, and the file gets it at the end. */
interface Trying {
  edit: Edit | undefined;
  /** The material that it is about. */
  material: Material | undefined;
  /** The parts that show it: all that have the material, also the copies that follow one. */
  shown: string[];
  /** How they look with it. */
  look: Look | undefined;
}

const NONE: Trying = { edit: undefined, material: undefined, shown: [], look: undefined };

export const useTrying = create<Trying>(() => NONE);

/** Shows what an edit to this material would make of it. */
export function tryOut(file: EcadFile, material: Material, edit: Edit) {
  const shown = partsWith(file, material).map(({ part }) => part.id);
  useTrying.setState({ edit, material, shown, look: lookOf(edit(file), material) });
}

export const stopTrying = () => useTrying.setState(NONE);

/** Saves what was tried, if anything was, as one step to undo. */
export function keepTried() {
  const { edit } = useTrying.getState();
  stopTrying();
  if (edit) changeMaterial(edit);
}
