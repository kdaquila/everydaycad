import numbers from "../../../engine/src/everydaycad/looks.json";

/* The light for Realistic. `looks.py` reads the same numbers. How materials look is in `state/materials.ts`. */

/** A room that is far away, and so stays as it is when the view turns. */
export type RoomLight = keyof typeof numbers.lights;
/** The light box goes with the camera. It is worked out in `lightBox.ts`. */
export type BoxLight = "lightBox" | "whiteLightBox";
export type Light = RoomLight | BoxLight;
export const isBox = (light: Light): light is BoxLight =>
  light === "lightBox" || light === "whiteLightBox";
export const { exposure } = numbers;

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
export const lights: Record<RoomLight, Lighting> = numbers.lights;

/** Whether dark lines would get lost on it. They do sooner on what is see-through, as they are also beside it. */
export function isDark(color: string, opacity = 1) {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16) / 255);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! < 0.25 + 0.25 * (1 - opacity) ** 2;
}
