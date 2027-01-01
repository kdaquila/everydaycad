import { create } from "zustand";

import type { Material } from "@/format";
import { useServer } from "@/server/store";
import { showPanel } from "@/state/window";

import { AT_FIRST, type Sort } from "./sorting";

interface MaterialsState {
  /** What the table goes by. It keeps that when it is closed. */
  sort: Sort;
  /** What the table is searched for. */
  typed: string;
  /** The one that is about to get a name, in its row. */
  naming: Material | undefined;
  /** The one to delete, while parts have it and nobody said yes. */
  doomed: Material | undefined;
  /** Where in the window the materials show, to pick one for what is selected. */
  picking: { x: number; y: number } | undefined;
}

export const useMaterials = create<MaterialsState>(() => ({
  sort: AT_FIRST,
  typed: "",
  naming: undefined,
  doomed: undefined,
  picking: undefined,
}));
const { setState: set } = useMaterials;

useServer.subscribe((now, was) => {
  if (now.name !== was.name && now.file !== was.file)
    set({ typed: "", naming: undefined, doomed: undefined, picking: undefined });
});

/** Shows the row of a material, with its name ready to change. */
export function startNaming(material: Material | undefined) {
  if (material === undefined) return;
  showPanel("materials");
  set({ naming: material, typed: "" });
}

/** Shows all materials at a place in the window, to pick one for the selected parts. */
export const pickMaterial = (x: number, y: number) => set({ picking: { x, y } });
