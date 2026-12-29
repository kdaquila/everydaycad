import { create } from "zustand";

import { NumberField } from "@/pieces/fields";

const [FEWEST, MOST] = [3, 100];

/** The number of sides of the next polygon. What is typed can be anything, so the last good one counts. */
const useSides = create(() => ({ typed: "6", sides: 6 }));

export const sidesNow = () => useSides.getState().sides;

function type(typed: string) {
  const sides = Number(typed);
  const isGood = typed.trim() !== "" && Number.isInteger(sides) && sides >= FEWEST && sides <= MOST;
  useSides.setState(isGood ? { typed, sides } : { typed });
  return isGood;
}

export function SidesField() {
  const { typed, sides } = useSides();
  const isGood = Number(typed) === sides;
  return (
    <NumberField
      label="Sides"
      unit=""
      inputMode="numeric"
      value={typed}
      onChange={type}
      onBlur={() => isGood && useSides.setState({ typed: String(sides) })}
      problem={isGood ? undefined : `Type a whole number from ${FEWEST} to ${MOST}.`}
    />
  );
}
