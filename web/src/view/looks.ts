import type { Material, Part } from "@/format";

import numbers from "../../../engine/src/everydaycad/looks.json";
import { themeColor } from "./themeColor";

/* How each part looks. `looks.py` has the same rules, and reads the same numbers. */

/** The color is as written for a screen. The rest is as in glTF, from 0 to 1. */
export interface Look {
  color: string;
  roughness: number;
  metalness: number;
  opacity: number;
}

export type Light = keyof typeof numbers.lights;
export const { exposure } = numbers;

const known: Record<Material, Look> = numbers.materials;
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `known` has to list every one.
export const MATERIALS = Object.keys(known) as Material[];

export interface Panel {
  size: number[];
  at: number[];
  glow: number[];
}
export interface Lighting {
  around: number[];
  sun: { color: string; strength: number; from: number[] };
  panels: Panel[];
}
export const lights: Record<Light, Lighting> = numbers.lights;

const PART_COLORS = ["part-1", "part-2", "part-3", "part-4", "part-5"];

/** `place` picks the color of a part that has none of its own. */
export function lookOf({ material, color }: Pick<Part, "material" | "color">, place: number): Look {
  const look = material
    ? known[material]
    : { ...numbers.paint, color: themeColor(PART_COLORS[place % PART_COLORS.length]!) };
  return color ? { ...look, color } : look;
}

/** Whether dark lines would get lost on it. */
export function isDark({ color }: Look) {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16) / 255);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! < 0.25;
}
