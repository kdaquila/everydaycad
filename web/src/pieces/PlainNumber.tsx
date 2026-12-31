import { useEffect, useRef, useState } from "react";

import { plainSize } from "@/units/formula";
import { useLengths } from "@/units/now";
import { forFile } from "@/units/typing";

import { NumberField } from "./fields";

/** A number that counts once the field is left, or with Enter. One in mm is shown in the unit of the file. */
export function PlainNumber({
  label,
  unit,
  value,
  problemWith,
  onDone,
  isFirst,
  isDisabled,
}: {
  label: string;
  unit: string;
  value?: number;
  problemWith?: (value: number) => string | undefined;
  onDone: (value: number) => void;
  /** Whether to type in it right away. */
  isFirst?: boolean;
  isDisabled?: boolean;
}) {
  const [typed, setTyped] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!isFirst) return;
    field.current?.focus();
    field.current?.select();
  }, [isFirst]);
  const lengths = useLengths();
  const isInches = unit === "mm" && lengths.isInches;
  const numberIn = (text: string) =>
    isInches ? (plainSize(forFile(text)) ?? Number.NaN) : Number(text);
  const inShort = (mm: number) =>
    isInches ? lengths.size(mm) : String(Math.round(mm * 1000) / 1000);
  const shown = typed ?? (value === undefined ? "" : inShort(value));
  const isEmpty = shown.trim() === "";
  const problem = (now: number) =>
    Number.isFinite(now) ? problemWith?.(now) : "Type a plain number.";
  function finish() {
    if (typed === undefined) return;
    const now = numberIn(typed);
    if (isEmpty) setTyped(undefined);
    if (isEmpty || problem(now)) return;
    setTyped(undefined);
    if (now !== value) onDone(now);
  }
  return (
    <NumberField
      label={label}
      // It isn't the text of a file, so the field leaves it as it is.
      unit={isInches ? lengths.unit : unit}
      inputMode={isInches ? "text" : "decimal"}
      value={shown}
      ref={field}
      disabled={isDisabled}
      onChange={setTyped}
      onBlur={finish}
      problem={typed === undefined || isEmpty ? undefined : problem(numberIn(typed))}
    />
  );
}

export const aboveZero = (value: number) => (value > 0 ? undefined : "This has to be more than 0.");
