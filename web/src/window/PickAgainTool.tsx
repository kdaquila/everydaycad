import { usePickAgain } from "@/model/again";
import { describe, isKnown } from "@/model/names";
import { cancelPickAgain, choose, hoverChoice, sketchAt, useChoices } from "@/model/pickAgain";
import { nameOf } from "@/plane/bases";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useCurrentDocument } from "@/state/file";

/** Asks which face a sketch goes on, when its own is lost. */
export function PickAgainTool() {
  const where = usePickAgain((state) => state.where);
  const choices = useChoices();
  const document = useCurrentDocument();
  const sketch = sketchAt(where);
  if (!sketch) return null;
  return (
    <ToolPanel title="Pick a face" onClose={cancelPickAgain}>
      <p className="wrap-anywhere">
        {isKnown(sketch.on, document)
          ? `${sketch.name} was on ${nameOf({ on: sketch.on, part: sketch.part }, document)}.`
          : `What ${sketch.name} was on is gone.`}{" "}
        Click the face it should be on, or pick it here.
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
              onFocus={() => hoverChoice(choice)}
              onBlur={() => hoverChoice(null)}
              className="sr-only"
              checked={false}
              onChange={() => choose(choice)}
            />
            {describe(choice, document)}
          </label>
        ))}
      </fieldset>
    </ToolPanel>
  );
}
