import { inchesIn, plainSize } from "@/units/formula";
import { lengthsNow } from "@/units/now";
import { inField } from "@/units/typing";

import { type Draft, short } from "./geometry";

const BEFORE: Partial<Record<Draft["kind"], string>> = { radius: "R ", diameter: "⌀ " };

/** Such as "R 12", "40°" or "width = 40". `size` is how big it is, for a formula. */
export function labelText(kind: Draft["kind"], value: number | string, size: number | undefined) {
  const lengths = lengthsNow();
  const isInches = kind !== "angle" && lengths.isInches;
  // Where plain numbers are in inches, "2 in" is one too.
  const isNumber = typeof value === "number" || (isInches && inchesIn(value) !== undefined);
  const number = isNumber ? (plainSize(value) ?? size) : size;
  const inShort = (each: number) => (isInches ? lengths.size(each) : short(each));
  const shown = number === undefined ? "?" : `${inShort(number)}${kind === "angle" ? "°" : ""}`;
  const formula = isInches ? inField(String(value), lengths) : value;
  const text = isNumber ? shown : `${formula} = ${shown}`;
  return `${BEFORE[kind] ?? ""}${text}`;
}
