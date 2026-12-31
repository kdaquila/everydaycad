import { useSelection } from "@/model/selection";
import { whyNotAs } from "@/model/works";
import { SelectField } from "@/pieces/fields";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import type { EcadDocument, Part } from "@/format";
import { useCurrentDocument } from "@/state/file";
import { Said } from "@/pieces/Said";

import { describe } from "@/model/names";
import { useLengths } from "@/units/now";
import {
  cancelExport,
  choose,
  chooseOnlySelected,
  finishExport,
  inUnit,
  partsFor,
  whyNotOutline,
  whyNotReady,
} from "./mode";
import { type Draft, type Fineness, type Format, isFlat, isMesh, useExport } from "./state";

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
  [
    "3mf",
    "3MF",
    "Triangles in mm, with names, colors and materials. Each part stays a thing of its own.",
  ],
  ["glb", "glTF", "Triangles with colors, materials, names and joints. For Blender and Godot."],
  [
    "svg",
    "SVG",
    "The outline of one sketch or flat face with its holes, in its real size. For laser cutters and craft cutters.",
  ],
  [
    "dxf",
    "DXF",
    "The outline of one sketch or flat face with its holes, in mm. For laser cutters, CNC routers and other CAD programs.",
  ],
];
/** The numbers are those in `meshing.py`. */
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

/** What the outline is of, and how big it comes out. */
function Outline({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const selected = useSelection((state) => state.selected);
  const { flat } = draft;
  const [thing] = selected;
  if (!flat || !thing)
    return <p className="text-small text-muted">{whyNotOutline(draft, document, selected)}</p>;
  return (
    <div className="rounded-control bg-chosen px-2 py-1 wrap-anywhere">
      {describe(thing, document)}
      <span className="block text-small text-muted">
        {flat.made?.size &&
          inUnit(flat.made.size) +
            (flat.of.kind === "sketch" ? ", without construction lines" : "")}
        {!flat.made && !flat.refusal && "Working out the size…"}
        {flat.refusal && "No size, as it can't be exported"}
      </span>
    </div>
  );
}

/** The panel that makes a file for other programs. */
export function ExportTool() {
  const { draft, format, fineness } = useExport();
  const document = useCurrentDocument();
  const selected = useSelection((state) => state.selected);
  const lengths = useLengths();
  if (!draft || !document) return null;
  const { parts, empty } = partsFor(document, selected, draft);
  const about = FORMATS.find(([each]) => each === format)?.[2];
  const chosen = isMesh(format) ? fineness[format] : undefined;
  const [, , within, turn] = FINENESS.find(([each]) => each === chosen) ?? [];
  const { isBusy } = draft;
  const isOutline = isFlat(format);
  const refusal = isOutline ? draft.flat?.refusal : draft.refusal;
  return (
    <ToolPanel
      title="Export"
      action={{
        name: "Export",
        run: () => void finishExport(),
        whyNot: isOutline ? whyNotOutline(draft, document, selected) : whyNotReady(draft, parts),
      }}
      onClose={cancelExport}
      keepsFocus
    >
      <ToolGroup label="Format">
        <div className="grid flex-1 grid-cols-3">
          {FORMATS.map(([each, name]) => (
            <Choice
              key={each}
              name={name}
              isOn={each === format}
              onClick={() => choose({ format: each })}
            />
          ))}
        </div>
      </ToolGroup>
      <p className="text-small text-muted">{about}</p>
      {isOutline ? (
        <Outline draft={draft} document={document} />
      ) : (
        <>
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
        </>
      )}
      {isMesh(format) && chosen && (
        <div>
          <SelectField
            label="Fineness"
            value={chosen}
            options={FINENESS.map(([each, name]) => [each, name])}
            onChange={(picked) => {
              const found = FINENESS.find(([each]) => each === picked);
              if (found) choose({ fineness: { ...fineness, [format]: found[0] } });
            }}
          />
          <p className="mt-1 ml-21.5 text-small text-muted">
            At most {lengths.said(within ?? 0)} {lengths.unit} off, and {turn}° from one triangle to
            the next.
          </p>
        </div>
      )}
      {/* Always here, because screen readers only notice changes to something that already was. */}
      <output className="flex flex-col gap-1.5 text-small wrap-anywhere empty:hidden">
        {isBusy && <p className="text-muted">Making the file…</p>}
        {whyNotAs(parts, format) && <p className="text-error-text">{whyNotAs(parts, format)}</p>}
        {refusal && <p className="text-error-text">{refusal.about}</p>}
        {refusal?.problems.map(({ where, message }) => (
          <p key={`${where} ${message}`}>
            {stepAt(document, where) && (
              <span className="block text-muted">{stepAt(document, where)}</span>
            )}
            <span className="text-error-text">
              <Said text={message} />
            </span>
          </p>
        ))}
      </output>
    </ToolPanel>
  );
}
