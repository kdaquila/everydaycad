import { useNotes } from "@/notes/state";
import { NumberField, TextField } from "@/pieces/fields";
import { ToolPanel } from "@/pieces/ToolPanel";
import { usePlane } from "@/plane/state";
import { useSketch } from "@/sketch/state";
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
  const isPlane = usePlane((state) => state.draft !== undefined);
  const isSketch = useSketch(({ isPicking, open }) => isPicking || open !== undefined);
  const isNote = useNotes((state) => state.draft !== undefined);
  if (!draft) return null;
  const type = (typed: Partial<VariableDraft>) =>
    useWindow.setState({ draft: { ...draft, ...typed } });
  return (
    <ToolPanel
      title="New variable"
      whyNotOk={whyNotFinish(draft)}
      onOk={finishTool}
      onCancel={cancelTool}
      isSecond={isSketch || isPlane || isNote}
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
