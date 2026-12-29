import { useSelection } from "@/model/selection";
import { SelectField } from "@/pieces/fields";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import type { EcadDocument, Part } from "@/format";
import { useCurrentDocument } from "@/state/file";

import {
  cancelExport,
  choose,
  chooseOnlySelected,
  finishExport,
  partsFor,
  whyNotReady,
} from "./mode";
import { whyNoMotion } from "./motion";
import { MotionFields } from "./MotionFields";
import { type Fineness, type Format, useExport } from "./state";

const FORMATS: [Format, string, string][] = [
  [
    "step",
    "STEP",
    "Exact solids in mm, with names, colors and materials. For other CAD and FEA programs.",
  ],
  [
    "stl",
    "STL",
    "Only triangles, in mm. It has no names, colors or materials, and the file can't say its units, so pick mm where you open it.",
  ],
  ["glb", "glTF", "Triangles with colors, materials, names and joints. For Blender and Godot."],
];
/** The numbers are those in `stl.py`. */
const FINENESS: [Fineness, string, number, number][] = [
  ["coarse", "Coarse", 0.5, 30],
  ["normal", "Normal", 0.1, 15],
  ["fine", "Fine", 0.01, 5],
];

const listed = (parts: Part[]) => parts.map(({ name }) => name).join(", ");

/** The name of the step that a problem is about, if it is about one. */
function stepAt(document: EcadDocument, where: string) {
  const id = /\/steps\/([^/]+)/.exec(where)?.[1];
  return document.steps.find((step) => step.id === id)?.name;
}

function Choice({ name, isOn, onClick }: { name: string; isOn: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={isOn}
      className="h-control flex-1 hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
      onClick={onClick}
    >
      {name}
    </button>
  );
}

/** The panel that makes a file for other programs. */
export function ExportTool() {
  const { draft, format, fineness } = useExport();
  const document = useCurrentDocument();
  const selected = useSelection((state) => state.selected);
  if (!draft || !document) return null;
  const { parts, empty } = partsFor(document, selected, draft);
  const about = FORMATS.find(([each]) => each === format)?.[2];
  const [, , within, turn] = FINENESS.find(([each]) => each === fineness) ?? [];
  const { refusal, isBusy } = draft;
  return (
    <ToolPanel
      title="Export"
      whyNotOk={whyNotReady(draft, parts) ?? whyNoMotion(document)}
      onOk={() => void finishExport()}
      onCancel={cancelExport}
      keepsFocus
    >
      <ToolGroup label="Format">
        {FORMATS.map(([each, name]) => (
          <Choice
            key={each}
            name={name}
            isOn={each === format}
            onClick={() => choose({ format: each })}
          />
        ))}
      </ToolGroup>
      <p className="text-small text-muted">{about}</p>
      <ToolGroup label="Which parts">
        <Choice
          name="All parts"
          isOn={!draft.isOnlySelected}
          onClick={() => chooseOnlySelected(false)}
        />
        <Choice
          name="Selected"
          isOn={draft.isOnlySelected}
          onClick={() => chooseOnlySelected(true)}
        />
      </ToolGroup>
      <div className="max-h-40 overflow-y-auto text-small wrap-anywhere text-muted">
        <p>
          {parts.length
            ? `${parts.length === 1 ? "1 part" : `${parts.length} parts`}: ${listed(parts)}`
            : whyNotReady({ ...draft, isBusy: false }, parts)}
        </p>
        {empty.length > 0 && (
          <p className="mt-1">
            Not {listed(empty)}, as nothing makes {empty.length > 1 ? "them" : "it"} yet.
          </p>
        )}
      </div>
      {format === "stl" && (
        <div>
          <SelectField
            label="Fineness"
            value={fineness}
            options={FINENESS.map(([each, name]) => [each, name])}
            onChange={(chosen) => {
              const found = FINENESS.find(([each]) => each === chosen);
              if (found) choose({ fineness: found[0] });
            }}
          />
          <p className="mt-1 ml-21.5 text-small text-muted">
            At most {within} mm off, and {turn}° from one triangle to the next.
          </p>
        </div>
      )}
      {format === "glb" && <MotionFields document={document} />}
      {/* Always here, because screen readers only notice changes to something that already was. */}
      <output className="flex flex-col gap-1.5 text-small wrap-anywhere empty:hidden">
        {isBusy && <p className="text-muted">Making the file…</p>}
        {refusal && <p className="text-error-text">{refusal.about}</p>}
        {refusal?.problems.map(({ where, message }) => (
          <p key={`${where} ${message}`}>
            {stepAt(document, where) && (
              <span className="block text-muted">{stepAt(document, where)}</span>
            )}
            <span className="text-error-text">{message}</span>
          </p>
        ))}
      </output>
    </ToolPanel>
  );
}
