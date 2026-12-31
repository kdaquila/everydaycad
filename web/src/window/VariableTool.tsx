import { NumberField, TextField } from "@/pieces/fields";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useSketch } from "@/sketch/state";
import { nameProblem } from "@/state/file";
import {
  closeVariable,
  finishVariable,
  type,
  useNewVariable,
  valueProblemIn,
  whyNotMade,
} from "@/variables/newVariable";

export function VariableTool() {
  const { draft } = useNewVariable();
  const isSketch = useSketch(({ isPicking, open }) => isPicking || open !== undefined);
  if (!draft) return null;
  const { name, value, description } = draft;
  return (
    <ToolPanel
      title="New variable"
      onClose={closeVariable}
      ok={{ run: finishVariable, whyNot: whyNotMade(draft) }}
      isSecond={isSketch}
    >
      <TextField
        label="Name"
        value={name}
        problem={name ? nameProblem(name) : undefined}
        onChange={(typed) => type({ name: typed })}
      />
      <NumberField
        label="Value"
        value={value}
        problem={value ? valueProblemIn(draft) : undefined}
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
