import { NumberField } from "@/pieces/fields";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { ORIGIN_PLANES } from "@/sketch/plane";
import { useCurrentDocument } from "@/state/file";
import { useServer } from "@/server/store";
import { describe } from "@/model/names";

import { frameOf, nameOf } from "./bases";
import {
  cancelPlane,
  chooseBase,
  finishPlane,
  isPlain,
  problemsIn,
  type,
  whyNotPlaced,
} from "./mode";
import { type Base, type Draft, usePlane } from "./state";

const aim = (aimed?: string) => usePlane.setState({ aimed });

/** The planes every document has, as buttons, and what else was picked in the view. */
function From({ base }: { base?: Base }) {
  const document = useCurrentDocument();
  return (
    <div>
      <div className="grid grid-cols-[78px_minmax(0,1fr)] items-center gap-2">
        <span className="text-muted">From</span>
        <ToolGroup>
          {Object.keys(ORIGIN_PLANES).map((on) => (
            <button
              key={on}
              type="button"
              aria-label={`${on} plane`}
              aria-pressed={base?.on === on}
              className="h-control flex-1 hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
              onClick={() => chooseBase({ on })}
              onFocus={() => aim(on)}
              onBlur={() => aim()}
              onPointerEnter={() => aim(on)}
              onPointerLeave={() => aim()}
            >
              {on}
            </button>
          ))}
        </ToolGroup>
      </div>
      {base && !ORIGIN_PLANES[base.on] && (
        <p className="mt-1.5 ml-21.5 wrap-anywhere">
          {nameOf(base, document)}
          <span className="block text-small text-muted">{base.on}</span>
        </p>
      )}
      <p className="mt-1.5 text-small text-muted">
        Or click a flat face, a straight edge, a sketch line or another plane in the view.
      </p>
    </div>
  );
}

/** An edge has a face on each side, and the leans are measured from one of them. */
function Sides({ base }: { base: Base }) {
  const document = useCurrentDocument();
  const { faces = [], face, part = "" } = base;
  return (
    <fieldset className="-mx-1.5" aria-label="Measured from which side">
      {faces.map((name) => (
        <label
          key={name}
          className="block rounded-control px-1.5 py-1 hover:bg-raised has-checked:bg-selected-row has-focus-visible:outline-2 has-focus-visible:outline-focus"
        >
          <input
            type="radio"
            name="side"
            className="sr-only"
            checked={name === face}
            onChange={() => chooseBase({ ...base, face: name })}
          />
          {describe({ kind: "face", part, name }, document)}
          <span className="block text-small wrap-anywhere text-muted">{name}</span>
        </label>
      ))}
    </fieldset>
  );
}

function Fields({ draft }: { draft: Draft }) {
  // What it is measured from can move, or go away, with each rebuild.
  useServer((state) => state.solids);
  const problems = problemsIn(draft);
  const field = (name: keyof typeof problems, label: string, unit?: string) => (
    <NumberField
      label={label}
      unit={unit}
      value={draft[name]}
      problem={problems[name]}
      onChange={(typed) => type({ [name]: typed })}
    />
  );
  return (
    <>
      {field("towardX", "Lean to x", "°")}
      {field("towardY", "Lean to y", "°")}
      {field("x", "At x")}
      {field("y", "At y")}
      {draft.base && (
        <p className="text-small text-muted">
          {!frameOf(draft.base)
            ? "What it is measured from isn't in the view now, so it can't be shown here."
            : isPlain(draft)
              ? "In the view, x is red and y is green. It leans about the dot."
              : "A formula is worked out when you press OK, and the plane is shown then."}
        </p>
      )}
    </>
  );
}

/** The panel of the plane that is being made or changed. */
export function PlaneTool() {
  const draft = usePlane((state) => state.draft);
  const document = useCurrentDocument();
  if (!draft) return null;
  const { id, base } = draft;
  const name = document?.steps.find((step) => step.id === id)?.name;
  return (
    <ToolPanel
      key={id ?? "new"}
      title={name ?? "New plane"}
      whyNotOk={whyNotPlaced(draft)}
      onOk={finishPlane}
      onCancel={cancelPlane}
      keepsFocus={!base}
    >
      <From base={base} />
      {base?.faces && base.faces.length > 1 && <Sides base={base} />}
      <Fields draft={draft} />
    </ToolPanel>
  );
}
