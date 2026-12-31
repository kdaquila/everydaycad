import { Button } from "@/components/ui/button";
import type { EcadDocument } from "@/format";
import { SelectField } from "@/pieces/fields";
import { ToolPanel } from "@/pieces/ToolPanel";
import type { FoundSolid } from "@/state/edits";
import { useCurrentDocument } from "@/state/file";
import { Said } from "@/pieces/Said";
import { useLengths } from "@/units/now";

import {
  cameAs,
  cancelImport,
  chooseReplaced,
  chooseUnit,
  finishImport,
  pickImport,
  pickSolid,
  planFor,
  replaceableIn,
  sizeIn,
  stem,
  whyNotReady,
} from "./mode";
import { type Draft, type Found, type MeshUnit, useImport } from "./state";

const MOST_LISTED = 50;

function listed(names: string[]) {
  const more = names.length - MOST_LISTED;
  return names.slice(0, MOST_LISTED).join(", ") + (more > 0 ? ` and ${more} more` : "");
}

const partName = (document: EcadDocument, id: string) =>
  document.parts.find((part) => part.id === id)?.name ?? id;

/** The files in use that this can be a newer version of, each with the parts that came from it. */
function filesIn(document: EcadDocument, found: Found | undefined) {
  const files = new Map<string, string[]>();
  for (const { file, part } of found ? replaceableIn(document, found) : [])
    files.set(file, [...(files.get(file) ?? []), partName(document, part)]);
  return [...files];
}

function NewParts({ solids, called }: { solids: FoundSolid[]; called: string }) {
  return (
    <p>
      {solids.length === 1 ? "1 new part" : `${solids.length} new parts`}:{" "}
      <span className="text-muted">{listed(solids.map(({ name }) => name || stem(called)))}</span>
    </p>
  );
}

const UNIT_NAMES: Record<MeshUnit, string> = {
  mm: "Millimeters",
  cm: "Centimeters",
  m: "Meters",
  in: "Inches",
  ft: "Feet",
};
const isUnit = (text: string): text is MeshUnit => Object.hasOwn(UNIT_NAMES, text);

/** The unit of a mesh, as its file doesn't say it, and how big that makes it. */
function MeshSize({ size, triangles, unit }: NonNullable<Found["mesh"]> & Pick<Draft, "unit">) {
  const numbers = unit ? sizeIn(size, unit) : size;
  const lengths = useLengths();
  const shown = numbers.map((value) =>
    unit && lengths.isInches
      ? lengths.size(value, true)
      : value.toLocaleString("en-US", { maximumSignificantDigits: 5 }),
  );
  return (
    <>
      <p className="text-small text-muted">
        A mesh of {triangles.toLocaleString("en-US")} triangles
      </p>
      {!unit && (
        <p className="text-small text-warning">
          The file doesn't say its unit. Pick it, and check the size.
        </p>
      )}
      <SelectField
        label="Made in"
        value={unit ?? ""}
        options={[...(unit ? [] : [["", "Choose…"] as const]), ...Object.entries(UNIT_NAMES)]}
        onChange={(chosen) => {
          if (isUnit(chosen)) chooseUnit(chosen);
        }}
      />
      <p>
        Size:{" "}
        <span className="text-muted tabular-nums">
          {shown.join(" × ")}
          {unit && ` ${lengths.unit}`}
        </span>
      </p>
    </>
  );
}

/** What happens to the parts from the older version. */
function Update({ document, draft }: { document: EcadDocument; draft: Draft }) {
  const { steps, lost, added } = planFor(document, draft);
  const all = draft.found?.solids ?? [];
  const isLost = new Set(lost.map(({ id }) => id));
  const kept = steps.filter(({ id }) => !isLost.has(id));
  // The one it was opened for can be another solid, even if its own is still there.
  const asked = steps.filter(({ id }) => isLost.has(id) || (id === draft.step && all.length > 1));
  return (
    <>
      {draft.called && kept.length > 0 && (
        <p>
          New shape:{" "}
          <span className="text-muted">
            {listed(kept.map(({ part }) => partName(document, part)))}
          </span>
        </p>
      )}
      {draft.called && added.length > 0 && <NewParts solids={added} called={draft.called} />}
      {lost.some(({ id }) => !draft.picks[id]) && (
        <p className="text-error-text">
          {lost.length === 1
            ? "The solid of 1 part isn't"
            : `The solids of ${lost.length} parts aren't`}{" "}
          in this file. Pick which one it is now, or leave it for later.
        </p>
      )}
      {asked.map(({ id, part, solid }) => (
        <SelectField
          key={id}
          label={partName(document, part)}
          value={draft.picks[id] ?? (isLost.has(id) ? "" : solid)}
          options={[
            ...(isLost.has(id) ? [["", "Not in the file"] as const] : []),
            ...all.map((each) => [each.solid, each.solid] as const),
          ]}
          onChange={(chosen) => pickSolid(id, chosen)}
        />
      ))}
    </>
  );
}

/** The panel that brings in parts from another program. */
export function ImportTool() {
  const { draft } = useImport();
  const document = useCurrentDocument();
  if (!draft || !document) return null;
  const { called, found, problem, replaces, isReading, step } = draft;
  const files = filesIn(document, found);
  return (
    <ToolPanel
      title="Import"
      action={{
        name: replaces ? "Update" : "Import",
        run: finishImport,
        whyNot: whyNotReady(draft),
      }}
      onClose={cancelImport}
      keepsFocus
      scrolls
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 wrap-anywhere">{called || (replaces ?? "")}</span>
        <Button variant="link" className="shrink-0" onClick={pickImport}>
          {step && !called ? "Newer version…" : "Other file…"}
        </Button>
      </div>
      {called && !problem && files.length > 0 && !step && (
        <SelectField
          label="This is"
          value={replaces ?? ""}
          options={[
            ["", "Something new"],
            ...files.map(
              ([file, parts]) => [file, `A newer ${cameAs(file)} (${listed(parts)})`] as const,
            ),
          ]}
          onChange={(chosen) => chooseReplaced(chosen || undefined)}
        />
      )}
      {found?.mesh && <MeshSize {...found.mesh} unit={draft.unit} />}
      {found &&
        !found.mesh &&
        (replaces ? (
          <Update document={document} draft={draft} />
        ) : (
          <NewParts solids={found.solids} called={called} />
        ))}
      {found && !found.mesh && replaces && called && (
        <p className="text-small text-muted">
          What you built on a face stays if the face is still there on the same surface. The rest
          gets a mark in the list.
        </p>
      )}
      {/* Always here, because screen readers only notice changes to something that already was. */}
      <output className="flex flex-col gap-1.5 text-small wrap-anywhere empty:hidden">
        {isReading && <p className="text-muted">Reading the file…</p>}
        {problem && (
          <p className="text-error-text">
            <Said text={problem} />
          </p>
        )}
        {!isReading && found && called && draft.compared?.problem && (
          <p className="text-error-text">
            <Said text={draft.compared.problem} />
          </p>
        )}
        {found && called && replaces && draft.isOldLost && (
          <p>
            The older file can't be read any more, so there is nothing to compare with. Look closely
            at what you built on these parts.
          </p>
        )}
        {found?.warnings.map((warning) => (
          <p key={warning}>{warning}</p>
        ))}
      </output>
    </ToolPanel>
  );
}
