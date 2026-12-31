import { Operation } from "@/extrude/ExtrudeTool";
import type { EcadDocument } from "@/format";
import { useWorth } from "@/model/worth";
import { CheckField, NumberField, SelectField } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { lit } from "@/pieces/lit";
import { Outcome } from "@/pieces/Outcome";
import { Tip } from "@/pieces/Tip";
import { ToolPanel } from "@/pieces/ToolPanel";
import { nameOf, thingOf } from "@/plane/bases";
import { useServer } from "@/server/store";
import { useBaseDocument } from "@/saving/made";
import { CORNERS, PathRow } from "@/sweep/SweepFields";
import { Said } from "@/pieces/Said";

import { askFor, asksForBase, problemsIn, whyNotReady } from "./choices";
import { problemAt, problemNow, useLook } from "./look";
import { choose, chooseOperation, chooseOtherBase, choosePath, closeQuick, isTurned } from "./mode";
import { type Guide, startOfPath } from "./pipe";
import { type Draft, type Kind, SIZES, type Sizes, useQuick } from "./state";

const TITLES: Record<Kind, string> = {
  box: "Quick box",
  cylinder: "Quick cylinder",
  sphere: "Quick sphere",
  pipe: "Quick pipe",
  coil: "Quick coil",
};
const LABELS: Record<keyof Sizes, string> = {
  width: "Width",
  depth: "Depth",
  diameter: "Diameter",
  height: "Height",
  wall: "Wall",
  wire: "Wire",
  pitch: "Pitch",
  turns: "Turns",
};

/** What is added so that a pipe can start at a curve, and what that doesn't do. */
function whatHolds({ on, edge, isCopied }: Guide, { steps }: EcadDocument) {
  const line = edge
    ? "a construction line in a sketch of its own"
    : `a construction line that is added to ${steps.find(({ id }) => id === on.split("/")[0])?.name}`;
  const what = `The pipe starts by ${line}.`;
  if (!isCopied) return what;
  return `${what} If the curve starts another way later, change that line too.`;
}

/** What it goes along, and what is wrong with that. */
function Along({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const { path, corners } = draft;
  const start = path.length ? startOfPath(path) : undefined;
  const guide = typeof start === "object" && "guide" in start.by ? start.by.guide : undefined;
  return (
    <>
      <PathRow draft={draft} document={document} onChoose={choosePath} />
      {typeof start === "string" && (
        <p className="text-small text-error-text">
          <Said text={start} />
        </p>
      )}
      {guide && <p className="text-small text-muted">{whatHolds(guide, document)}</p>}
      {path.length > 1 && (
        <SelectField
          label="Sharp turns"
          value={corners}
          options={CORNERS}
          onChange={(chosen) => {
            const found = CORNERS.find(([each]) => each === chosen);
            if (found) choose({ corners: found[0] });
          }}
        />
      )}
    </>
  );
}

/** What it is on, once that is chosen. */
function On({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const base = draft.base ?? draft.spot;
  if (!base || asksForBase(draft)) return null;
  const pick = { as: "flat", on: base.on, part: base.home } as const;
  return (
    <div className="grid grid-cols-[78px_minmax(0,1fr)] items-start gap-2">
      <span className="pt-1 text-muted">On</span>
      <span className="flex items-start gap-1" {...lit(thingOf(pick, document))}>
        <span className="min-w-0 flex-1 py-1 wrap-anywhere">{nameOf(pick, document)}</span>
        <Tip name="Choose something else">
          <button
            type="button"
            aria-label="Choose something else"
            className="flex size-control shrink-0 items-center justify-center rounded-control text-muted hover:bg-raised hover:text-text"
            onClick={chooseOtherBase}
          >
            <Icon name="close" />
          </button>
        </Tip>
      </span>
    </div>
  );
}

/** The panel of the quick solid that is being made. */
export function QuickTool() {
  const draft = useQuick((state) => state.draft);
  const document = useBaseDocument();
  const state = useLook(); // What the engine found.
  useWorth(); // And what formulas come to.
  useServer(({ solids }) => solids); // The face can be gone.
  if (!draft || !document) return null;
  const { kind } = draft;
  const ask = askFor(draft);
  return (
    <ToolPanel
      title={TITLES[kind]}
      onClose={closeQuick}
      needs={ask ?? whyNotReady(draft)}
      // The clicks in the view come first, and then the sizes.
      keepsFocus={kind === "pipe" || ask !== undefined}
      scrolls
    >
      {kind === "pipe" ? (
        <Along draft={draft} document={document} />
      ) : (
        <On draft={draft} document={document} />
      )}
      <Operation
        draft={{ ...draft, kind: "extrude" }}
        document={document}
        onChoose={chooseOperation}
        onPart={(part) => choose({ part })}
      />
      {SIZES[kind].map((name) => (
        <NumberField
          key={name}
          label={LABELS[name]}
          unit={name === "turns" ? "" : "mm"}
          value={draft[name]}
          problem={problemsIn(draft)[name] ?? problemAt(name)}
          onChange={(typed) => choose({ [name]: typed })}
        />
      ))}
      {kind === "pipe" && (
        <p className="text-small text-muted">With a wall of 0 it is a solid rod.</p>
      )}
      {kind !== "pipe" && kind !== "sphere" && (
        <CheckField
          label="Go the opposite way"
          isOn={isTurned(draft)}
          onChange={() => choose({ reverse: !draft.reverse })}
        />
      )}
      <Outcome
        problem={state.look?.field ? undefined : problemNow(state)}
        breaks={state.look?.breaks}
      />
    </ToolPanel>
  );
}
