import { describe } from "@/model/names";
import {
  cancelPickAgain,
  choose,
  finishPickAgain,
  hoverChoice,
  sketchAt,
  useChoices,
  usePickAgain,
  whyNotPickAgain,
} from "@/model/pickAgain";
import { isSame } from "@/model/selection";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useCurrentDocument } from "@/state/file";

/** Asks which face a sketch goes on, when its own is lost. */
export function PickAgainTool() {
  const state = usePickAgain();
  const choices = useChoices();
  const document = useCurrentDocument();
  const sketch = sketchAt(state.where);
  if (!sketch) return null;
  return (
    <ToolPanel
      title="Pick a face"
      whyNotOk={whyNotPickAgain(state)}
      onOk={finishPickAgain}
      onCancel={cancelPickAgain}
    >
      <p className="wrap-anywhere">
        {sketch.name} was on <span className="text-muted">{sketch.on}</span>. Click the face it
        should be on, or pick it here.
      </p>
      <fieldset className="-mx-1.5 max-h-60 overflow-y-auto" aria-label="Faces">
        {choices.map((choice) => (
          <label
            key={`${choice.part} ${choice.name}`}
            className="block rounded-control px-1.5 py-1 hover:bg-raised has-checked:bg-selected-row has-focus-visible:outline-2 has-focus-visible:outline-focus"
            onPointerEnter={() => hoverChoice(choice)}
            onPointerLeave={() => hoverChoice(null)}
          >
            <input
              type="radio"
              name="face"
              className="sr-only"
              checked={isSame(choice, state.chosen)}
              onChange={() => choose(choice)}
            />
            {describe(choice, document)}
            <span className="block text-small wrap-anywhere text-muted">{choice.name}</span>
          </label>
        ))}
      </fieldset>
    </ToolPanel>
  );
}
