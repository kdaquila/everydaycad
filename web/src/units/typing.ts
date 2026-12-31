import { useState } from "react";

import { useServer } from "@/server/store";
import { toSize } from "@/state/edits";

import { clearly, inchesIn, toFile, UNCLEAR, WHY_UNCLEAR } from "./formula";
import type { Lengths } from "./lengths";
import { lengthsNow, useLengths } from "./now";

const variablesNow = () => useServer.getState().file?.variables ?? [];

/** What goes into the file for a length that someone typed in the open file. */
export const forFile = (typed: string) => toFile(typed, lengthsNow().unit, variablesNow());

/** Why nobody can tell what a formula for the file means, if that is so. */
export const whyUnclear = (text: string) => (text.endsWith(UNCLEAR) ? WHY_UNCLEAR : undefined);

/** A length of the file, as a field shows it: `2 in` is just 2 where a plain number is in inches. */
export function inField(text: string, lengths: Lengths = lengthsNow()) {
  if (!lengths.isInches) return text;
  const size = toSize(text);
  if (typeof size === "number") return lengths.size(size);
  if (whyUnclear(text)) return text.slice(0, -UNCLEAR.length);
  return inchesIn(text) ?? clearly(text, variablesNow());
}

/**
 * For a field that holds a length as the file has it. It shows that in the unit of the file, and
 * gives back what goes in there. What someone types stays as it is typed.
 */
export function useLengthText(value: string, onChange: (text: string) => void, isLength = true) {
  const lengths = useLengths();
  const [last, setLast] = useState<{ typed: string; sent: string; lengths: Lengths }>();
  if (!isLength || !lengths.isInches)
    return { value, onChange, problem: undefined, unit: lengths.unit };
  const isTyped = last?.sent === value && last.lengths === lengths;
  return {
    value: isTyped ? last.typed : inField(value, lengths),
    onChange: (typed: string) => {
      const sent = forFile(typed);
      setLast({ typed, sent, lengths });
      onChange(sent);
    },
    problem: whyUnclear(value),
    unit: lengths.unit,
  };
}
