import { NumberField, SelectField, TextField } from "@/pieces/fields";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useSketch } from "@/sketch/state";
import {
  choosePlain,
  closeVariable,
  nameProblemIn,
  type,
  useNewVariable,
  valueProblemIn,
  whyNotMade,
} from "@/variables/newVariable";
import { useLengths } from "@/units/now";

export function VariableTool() {
  const { draft } = useNewVariable(); // All of it, as the engine's answer comes in later.
  const isSketch = useSketch(({ isPicking, open }) => isPicking || open !== undefined);
  const lengths = useLengths();
  if (!draft) return null;
  const { name, value, description, isPlain, made } = draft;
  return (
    <ToolPanel
      title="New variable"
      onClose={closeVariable}
      needs={whyNotMade(draft)}
      isSecond={isSketch}
    >
      <TextField
        label="Name"
        value={name}
        problem={name || made !== undefined ? nameProblemIn(draft) : undefined}
        onChange={(typed) => type({ name: typed })}
      />
      <NumberField
        label="Value"
        unit={lengths.isInches && isPlain ? "" : "mm"}
        value={value}
        problem={value || made !== undefined ? valueProblemIn(draft) : undefined}
        onChange={(typed) => type({ value: typed })}
      />
      {lengths.isInches && (
        <SelectField
          label="Unit"
          value={isPlain ? "none" : "in"}
          options={[
            ["in", "Inches"],
            ["none", "No unit"],
          ]}
          onChange={(picked) => choosePlain(picked === "none")}
        />
      )}
      <TextField
        label="Description"
        value={description}
        onChange={(typed) => type({ description: typed })}
      />
    </ToolPanel>
  );
}
