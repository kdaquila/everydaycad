import { problemsIn } from "@/extrude/choices";
import { choose } from "@/extrude/mode";
import type { Draft, Turns } from "@/extrude/state";
import { NumberField, SelectField } from "@/pieces/fields";

const TURNS: [Turns, string][] = [
  ["full", "All the way round"],
  ["angle", "By an angle"],
  ["both", "By an angle, half each way"],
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
          label="Angle"
          value={draft.angle}
          problem={problemsIn(draft).angle}
          onChange={(angle) => choose({ angle })}
        />
      )}
    </>
  );
}
