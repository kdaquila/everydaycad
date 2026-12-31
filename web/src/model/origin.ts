import type { Picked } from "./selection";

/*
 * What every document has: the point where everything starts, the axes and the planes. They aren't in the
 * file, but files and scripts use these names. Nobody can change them.
 */

export const PLANE_NAMES: readonly string[] = ["XY", "XZ", "YZ"];
export const AXIS_NAMES: readonly string[] = ["X", "Y", "Z"];
/** In the order that the list has them. */
export const ORIGIN_NAMES: readonly string[] = ["origin", ...AXIS_NAMES, ...PLANE_NAMES];

export const originThing = (name: string): Picked => ({ kind: "origin", part: "", name });

export const isOrigin = ({ kind }: Picked) => kind === "origin";

/** What to call it, such as "Z axis". */
export function originName(name: string) {
  if (name === "origin") return "Origin point";
  return `${name} ${PLANE_NAMES.includes(name) ? "plane" : "axis"}`;
}

/** Why it can't be `deleted`, `renamed` and so on. */
export function whyBuiltIn(things: Picked[], done: string) {
  const [only, ...others] = things;
  if (only && !others.length)
    return `Every document has the ${originName(only.name).replace(/^O/, "o")}. It can't be ${done}.`;
  return `Every document has its origin, axes and planes. They can't be ${done}.`;
}
