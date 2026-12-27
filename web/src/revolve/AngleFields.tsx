import { problemsIn } from "@/extrude/choices";
import { choose } from "@/extrude/mode";
import type { Draft, Turns } from "@/extrude/state";
import { CheckField, NumberField, SelectField } from "@/pieces/fields";

const TURNS: [Turns, string][] = [
  ["full", "A full turn"],
  ["angle", "An angle"],
  ["both", "Both ways"],
];

/** How far it turns. */
export function AngleFields({ draft }: { draft: Draft }) {
  return (
    <>
      <SelectField
        label="Turns"
        value={draft.turns}
        options={TURNS}
        onChange={(chosen) => {
          const found = TURNS.find(([each]) => each === chosen);
          if (found) choose({ turns: found[0] });
        }}
      />
      {draft.turns !== "full" && (
        <NumberField
          // Half of it goes each way.
          label={draft.turns === "both" ? "Angle in all" : "Angle"}
          unit="°"
          value={draft.angle}
          problem={problemsIn(draft).angle}
          onChange={(angle) => choose({ angle })}
        />
      )}
      {draft.turns === "angle" && (
        <CheckField
          label="Turn the opposite way"
          isOn={draft.reverse}
          onChange={() => choose({ reverse: !draft.reverse })}
        />
      )}
    </>
  );
}
