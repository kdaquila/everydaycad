import { NumberField, TextField } from "@/pieces/fields";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useSketch } from "@/sketch/state";
import {
  closeVariable,
  nameProblemIn,
  type,
  useNewVariable,
  valueProblemIn,
  whyNotMade,
} from "@/variables/newVariable";

export function VariableTool() {
  const { draft } = useNewVariable(); // All of it, as the engine's answer comes in later.
  const isSketch = useSketch(({ isPicking, open }) => isPicking || open !== undefined);
  if (!draft) return null;
  const { name, value, description, made } = draft;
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
        value={value}
        problem={value || made !== undefined ? valueProblemIn(draft) : undefined}
        onChange={(typed) => type({ value: typed })}
      />
      <TextField
        label="Description"
        value={description}
        onChange={(typed) => type({ description: typed })}
      />
    </ToolPanel>
  );
}
