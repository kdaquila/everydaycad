import { NumberField, TextField } from "@/pieces/fields";
import { ToolPanel } from "@/pieces/ToolPanel";
import { nameProblem } from "@/state/file";
import {
  cancelTool,
  finishTool,
  useWindow,
  type VariableDraft,
  whyNotFinish,
} from "@/state/window";

export function VariableTool() {
  const draft = useWindow((state) => state.draft);
  if (!draft) return null;
  const type = (typed: Partial<VariableDraft>) =>
    useWindow.setState({ draft: { ...draft, ...typed }, notice: "" });
  return (
    <ToolPanel
      title="New variable"
      whyNotOk={whyNotFinish(draft)}
      onOk={finishTool}
      onCancel={cancelTool}
    >
      <TextField
        label="Name"
        value={draft.name}
        problem={draft.name ? nameProblem(draft.name) : undefined}
        onChange={(name) => type({ name })}
      />
      <NumberField label="Value" value={draft.value} onChange={(value) => type({ value })} />
      <TextField label="Note" value={draft.note} onChange={(note) => type({ note })} />
    </ToolPanel>
  );
}
