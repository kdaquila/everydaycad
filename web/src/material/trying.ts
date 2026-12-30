import { create } from "zustand";

import type { EcadFile } from "@/format";
import {
  lookOf,
  type Look,
  materialOn,
  ownMaterial,
  partsAlong,
  partsWith,
  type Section,
} from "@/state/materials";

/** A color that is being picked. The view shows it already, and the file gets it at the end. */
interface Trying {
  /** The parts it was picked for. */
  parts: string[];
  section: Section;
  color: string | undefined;
  /** The parts that show it: all that have the material if it is one that changes, or else the copies too. */
  shown: string[];
  /** What it changes about how they look. */
  look: Partial<Look> | undefined;
}

const NONE: Trying = {
  parts: [],
  section: "shaded",
  color: undefined,
  shown: [],
  look: undefined,
};

export const useTrying = create<Trying>(() => NONE);

export function tryColor(file: EcadFile, parts: string[], section: Section, color: string) {
  const material = materialOn(file, parts[0] ?? "");
  const own = ownMaterial(file, material);
  const shown = (own ? partsWith(file, material) : partsAlong(file, parts)).map(
    ({ part }) => part.id,
  );
  // The shaded color is the same as in Realistic until it has one of its own.
  const shaded = own?.shaded ? lookOf(file, material).shaded : color;
  const look = section === "shaded" ? { shaded: color } : { color, shaded };
  useTrying.setState({ parts, section, color, shown, look });
}

export const stopTrying = () => useTrying.setState(NONE);
