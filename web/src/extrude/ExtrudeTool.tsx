import { cn } from "cn";
import { useState } from "react";

import { AngleFields } from "@/revolve/AngleFields";
import { AxisRow } from "@/revolve/AxisRow";
import { SweepFields } from "@/sweep/SweepFields";
import { AreaList } from "@/area/AreaList";
import { useAreasOf, useIsUpToDate } from "@/area/areas";
import { countGone } from "@/area/mode";
import { useAreas } from "@/area/state";
import type { EcadDocument, Extrude } from "@/format";
import { describe, isKnown } from "@/model/names";
import { Icon } from "@/pieces/Icon";
import { lit } from "@/pieces/lit";
import { CheckField, LabelledRow, NumberField, SelectField } from "@/pieces/fields";
import { Tip } from "@/pieces/Tip";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useBaseDocument } from "@/saving/made";
import { sketchIn } from "@/state/file";
import { Said } from "@/pieces/Said";

import {
  canTurnRound,
  hasTarget,
  madeBefore,
  NAMES,
  type OperationDraft,
  problemsIn,
  usualReverse,
  whyNotOperation,
  whyNotReady,
} from "./choices";
import { isAboutShape, problemNow, useLook } from "./look";
import { choose, chooseGoes, chooseOperation, chooseSketch, closeExtrude } from "./mode";
import { type Draft, type Goes, useExtrude } from "./state";
import { Targets } from "./Targets";
import { Widths } from "./Widths";
import { whyNotWidths } from "./tapering";

const OPERATIONS: [Extrude["operation"], string][] = [
  ["add", "Add"],
  ["cut", "Cut"],
  ["new", "New part"],
];
const GOES: [Goes, string][] = [
  ["distance", "A distance"],
  ["face", "Up to a face"],
  ["next", "Up to the next face"],
  ["all", "Through all"],
];

function SketchRow({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const sketches = document.steps.filter((step) => step.kind === "sketch");
  if (draft.id)
    return (
      <LabelledRow label="Sketch">
        <span className="wrap-anywhere">{sketchIn(document, draft.sketch)?.name}</span>
      </LabelledRow>
    );
  return (
    <SelectField
      label="Sketch"
      value={draft.sketch ?? ""}
      options={[
        ...(draft.sketch ? [] : [["", "Pick one"] as const]),
        ...sketches.map(({ id, name }) => [id, name] as const),
      ]}
      onChange={(id) => id && chooseSketch(id, undefined, true)}
    />
  );
}

/** Whether it adds, cuts or makes a part, and of which part. */
export function Operation({
  draft,
  document,
  onChoose = chooseOperation,
  onPart = (part) => choose({ part }),
}: {
  draft: OperationDraft;
  document: EcadDocument;
  onChoose?: (operation: Extrude["operation"]) => void;
  onPart?: (part: string) => void;
}) {
  const parts = madeBefore(document, draft.id);
  return (
    <>
      <ToolGroup label="What it does">
        {OPERATIONS.map(([operation, name]) => {
          const whyNot = whyNotOperation(operation, draft, document);
          return (
            <Tip key={operation} name={name} whyNot={whyNot} side="bottom">
              <button
                type="button"
                aria-pressed={draft.operation === operation}
                className="h-control flex-1 hover:bg-raised aria-disabled:text-unavailable aria-pressed:bg-accent aria-pressed:text-on-accent"
                onClick={() => onChoose(operation)}
              >
                {name}
              </button>
            </Tip>
          );
        })}
      </ToolGroup>
      {draft.operation !== "new" && parts.length > 1 && (
        <SelectField
          label={draft.operation === "cut" ? "Out of" : "To"}
          value={draft.part ?? ""}
          options={parts.map(({ id, name }) => [id, name])}
          onChange={onPart}
        />
      )}
    </>
  );
}

/** The face it goes up to, to click in the view or to pick from a list if that is hard to do. */
function FaceRow({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const { target, lost, isPickingTarget } = draft;
  const nameOf = (name: string) => describe({ kind: "face", part: "", name }, document);
  return (
    <>
      <div className="grid grid-cols-[78px_minmax(0,1fr)] items-center gap-2">
        <span id="up-to-face" className="text-muted">
          Face
        </span>
        <button
          type="button"
          id="up-to-face-button"
          aria-labelledby="up-to-face up-to-face-button"
          aria-pressed={isPickingTarget}
          className="min-h-control rounded-control bg-well px-2 py-1 text-left wrap-anywhere hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
          onClick={() => choose({ isPickingTarget: !isPickingTarget || !target })}
          {...lit(target ? { kind: "face", part: "", name: target } : undefined)}
        >
          {isPickingTarget ? "Click a face in the view" : target ? nameOf(target) : "Pick a face"}
        </button>
      </div>
      {lost && !target && (
        <p className="text-small wrap-anywhere text-error-text">
          {isKnown(lost, document) ? `${nameOf(lost)}, which it went up to,` : "What it went up to"}{" "}
          isn't there any more. Pick what it should be now.
        </p>
      )}
      <Targets draft={draft} document={document} label="Faces" />
    </>
  );
}

function Extent({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const { goes, distance, operation } = draft;
  return (
    <>
      <SelectField
        label="Goes"
        value={goes}
        // What can't be built isn't here. Adding everything would have no end.
        options={GOES.filter(([each]) => each !== "all" || operation === "cut")}
        onChange={(chosen) => {
          const found = GOES.find(([each]) => each === chosen);
          if (found) chooseGoes(found[0]);
        }}
      />
      {goes === "distance" && (
        <NumberField
          label="Distance"
          value={distance}
          problem={problemsIn(draft).distance}
          onChange={(typed) => choose({ distance: typed })}
        />
      )}
      {goes === "face" && <FaceRow draft={draft} document={document} />}
    </>
  );
}

/** What is only needed now and then. It starts open when some of it is in use. */
function More({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const { kind, operation, goes, back, reverse, keepsLines, widths } = draft;
  const sketch = sketchIn(document, draft.sketch);
  const usual = usualReverse(draft, sketch);
  const isExtrude = kind === "extrude";
  const isPushed = isExtrude && goes === "distance";
  // For a revolve or a helix that is with its size.
  const canTurn = isExtrude && canTurnRound(draft, sketch);
  const isNarrowing = Boolean(draft.narrowsBy === "taper" ? draft.taper : draft.endSize);
  const isUsed =
    Boolean(back || isNarrowing || widths.length) || (canTurn && reverse !== usual) || keepsLines;
  const [wasOpened, setIsOpen] = useState(isUsed);
  // What is wrong in it can't be hidden.
  const isOpen =
    wasOpened ||
    Boolean(problemsIn(draft).back) ||
    (isExtrude && (isAboutShape() || Boolean(whyNotWidths(draft))));
  if (!isExtrude && operation !== "add") return null;
  return (
    <div className="flex flex-col gap-2.5">
      <button
        type="button"
        aria-expanded={isOpen}
        className="-mx-1 flex items-center gap-1 self-start rounded-control px-1 text-muted hover:text-text"
        onClick={() => {
          setIsOpen(!isOpen);
          // Its button goes away with the rest.
          if (draft.isPickingAbout) choose({ isPickingAbout: false });
        }}
      >
        <span className={cn("[&_svg]:size-3.5", !isOpen && "-rotate-90")}>
          <Icon name="down" />
        </span>
        More
      </button>
      {isOpen && (
        <>
          {isPushed && (
            <NumberField
              label="Also back"
              placeholder="0"
              value={back}
              problem={problemsIn(draft).back}
              onChange={(typed) => choose({ back: typed })}
            />
          )}
          {canTurn && (
            <CheckField
              label="Go the opposite way"
              isOn={reverse !== usual}
              onChange={() => choose({ reverse: !reverse })}
            />
          )}
          {isExtrude && <Widths draft={draft} />}
          {operation === "add" && (
            <CheckField
              label="Keep the lines where it joins"
              isOn={keepsLines}
              onChange={() => choose({ keepsLines: !keepsLines })}
            />
          )}
        </>
      )}
    </div>
  );
}

/** There is only something to pick if there is more than one area, or if one is lost. */
function Areas() {
  const picking = useAreas((state) => state.picking);
  const areas = useAreasOf(picking?.sketch);
  const isNew = useIsUpToDate(picking?.sketch);
  if (!picking || (areas.length < 2 && !countGone(picking, areas, isNew))) return null;
  return (
    <div>
      <p className="mb-1 text-muted">Areas</p>
      <AreaList />
    </div>
  );
}

/** What the engine says about it. */
function Outcome() {
  const state = useLook();
  const problem = problemNow(state);
  return (
    // Always here, because screen readers only notice changes to something that already was.
    <output className="flex flex-col gap-1.5 text-small wrap-anywhere empty:hidden">
      {problem && !isAboutShape() && (
        <p className="text-error-text">
          <Said text={problem} />
        </p>
      )}
      {state.look?.breaks.map(({ name, message }) => (
        <p key={name} className="text-warning">
          {name} won't work after this. <Said text={message} />
        </p>
      ))}
    </output>
  );
}

/** The panel of the extrude, revolve, sweep or cut that is being made or changed. */
export function ExtrudeTool() {
  const draft = useExtrude((state) => state.draft);
  const document = useBaseDocument();
  // What can be picked, and what is wrong, change with these.
  const { picking } = useAreas();
  useIsUpToDate(picking?.sketch);
  useLook();
  if (!draft || !document) return null;
  const name = document.steps.find(({ id }) => id === draft.id)?.name;
  return (
    <ToolPanel
      title={name ?? NAMES[draft.kind]}
      onClose={closeExtrude}
      needs={whyNotReady(draft, document)}
      keepsFocus={!draft.sketch || hasTarget(draft) || draft.kind === "sweep"}
      scrolls={draft.kind !== "revolve"}
    >
      <SketchRow draft={draft} document={document} />
      {!draft.sketch && (
        <p className="text-small text-muted">Or click an area of a sketch in the view.</p>
      )}
      <Operation draft={draft} document={document} />
      {draft.kind === "revolve" ? (
        <>
          <AxisRow draft={draft} document={document} />
          <AngleFields draft={draft} />
        </>
      ) : draft.kind === "sweep" ? (
        <SweepFields draft={draft} document={document} />
      ) : (
        <Extent draft={draft} document={document} />
      )}
      <Areas />
      <More draft={draft} document={document} />
      <Outcome />
    </ToolPanel>
  );
}
