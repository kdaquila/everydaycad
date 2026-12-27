import { CheckField, LabelledRow, NumberField } from "@/pieces/fields";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { nameOf } from "@/plane/bases";
import { ORIGIN_PLANES } from "@/sketch/plane";
import { useCurrentDocument } from "@/state/file";
import { say } from "@/state/window";

import { cancelSection, chooseBase, finishSection, flipSection, typeDistance } from "./mode";
import { useSection } from "./state";

/** The panel that says where the view is cut open. The view follows right away. */
export function SectionTool() {
  const { section, isOpen } = useSection();
  const document = useCurrentDocument();
  if (!isOpen || !section) return null;
  const { on, isGone, distance, problem, isFlipped } = section;
  return (
    <ToolPanel
      title="Section view"
      whyNotOk={problem}
      onOk={finishSection}
      onCancel={() => {
        say("");
        cancelSection();
      }}
    >
      <div>
        <div className="grid grid-cols-[78px_minmax(0,1fr)] items-center gap-2">
          <span className="text-muted">Cut along</span>
          <ToolGroup>
            {Object.keys(ORIGIN_PLANES).map((name) => (
              <button
                key={name}
                type="button"
                aria-label={`${name} plane`}
                aria-pressed={on === name}
                className="h-control flex-1 hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
                onClick={() => chooseBase(name)}
              >
                {name}
              </button>
            ))}
          </ToolGroup>
        </div>
        <p className="mt-1.5 text-small text-muted">Or click a flat face or another plane.</p>
      </div>
      {!ORIGIN_PLANES[on] && (
        <LabelledRow label="Picked">
          <span className="wrap-anywhere">
            {nameOf({ on }, document)}
            {isGone && (
              <span className="block text-small text-warning">
                That is gone. The cut stays where it was.
              </span>
            )}
          </span>
        </LabelledRow>
      )}
      <NumberField label="Distance" value={distance} problem={problem} onChange={typeDistance} />
      <CheckField label="Show the other side" isOn={isFlipped} onChange={flipSection} />
      <p className="text-small text-muted">Only the view is cut, never the part.</p>
    </ToolPanel>
  );
}
