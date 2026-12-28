import { useEffect, useRef, useState } from "react";

import { NumberField } from "./fields";

/** A number that counts once the field is left, or with Enter. */
export function PlainNumber({
  label,
  unit,
  value,
  problemWith,
  onDone,
  isFirst,
}: {
  label: string;
  unit: string;
  value?: number;
  problemWith?: (value: number) => string | undefined;
  onDone: (value: number) => void;
  /** Whether to type in it right away. */
  isFirst?: boolean;
}) {
  const [typed, setTyped] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (isFirst) field.current?.focus();
  }, [isFirst]);
  const shown = typed ?? (value === undefined ? "" : String(Math.round(value * 1000) / 1000));
  const isEmpty = shown.trim() === "";
  const problem = (now: number) =>
    Number.isFinite(now) ? problemWith?.(now) : "Type a plain number.";
  function finish() {
    if (typed === undefined) return;
    const now = Number(typed);
    if (isEmpty) setTyped(undefined);
    if (isEmpty || problem(now)) return;
    setTyped(undefined);
    if (now !== value) onDone(now);
  }
  return (
    <NumberField
      label={label}
      unit={unit}
      inputMode="decimal"
      value={shown}
      ref={field}
      onChange={setTyped}
      onBlur={finish}
      problem={typed === undefined || isEmpty ? undefined : problem(Number(typed))}
    />
  );
}

export const aboveZero = (value: number) => (value > 0 ? undefined : "This has to be more than 0.");
