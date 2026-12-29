import { Choices, Problem, picker, row } from "@/array/ArrayTool";
import type { EcadDocument } from "@/format";
import { describe } from "@/model/names";
import { hover } from "@/model/selection";
import { Icon } from "@/pieces/Icon";
import { Outcome } from "@/pieces/picked";
import { iconOf } from "@/pieces/stepIcon";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { nameOf, pickOrigin } from "@/plane/bases";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { ORIGIN_PLANES } from "@/sketch/plane";
import { useCurrentDocument } from "@/state/file";
import { say } from "@/state/window";

import { hasCoil } from "./choices";
import { type Trouble, useLook } from "./look";
import {
  cancelMirror,
  chooseAcross,
  chooseNew,
  chooseOf,
  finishMirror,
  leaveOut,
  pickFor,
  whyNotDone,
} from "./mode";
import { aimAt } from "./pick";
import { type Draft, useAimedPlane, useMirroring } from "./state";

const OF = [
  ["parts", "Part"],
  ["steps", "Features"],
] as const;
const MAKES = [
  ["join", "Join"],
  ["new", "New part"],
] as const;

interface RowProps {
  draft: Draft;
  document: EcadDocument;
  trouble?: Trouble;
}

/** The part that it mirrors. */
function WhatPart({ draft, document, trouble }: RowProps) {
  const { part, picking, id, isNew } = draft;
  const isPicking = picking === "what";
  const name = document.parts.find((each) => each.id === part)?.name;
  return (
    <div className={row}>
      <span id="mirror-part" className="pt-1 text-muted">
        Mirror
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        {id !== undefined && !isNew ? (
          <span className="pt-1 wrap-anywhere">{name}</span>
        ) : (
          <button
            type="button"
            id="mirror-part-button"
            aria-labelledby="mirror-part mirror-part-button"
            aria-pressed={isPicking}
            className={picker}
            onClick={() => pickFor("what")}
          >
            {isPicking ? "Click a part" : (name ?? "Pick a part")}
          </button>
        )}
        {trouble && <Problem>{trouble.message}</Problem>}
      </div>
    </div>
  );
}

/** The steps that it puts on the other side. A click in the view or in the list adds to them. */
function WhatSteps({ draft, document, trouble }: RowProps) {
  const { repeats, picking } = draft;
  const isPicking = picking === "what";
  const steps = repeats.flatMap((id) => document.steps.find((step) => step.id === id) ?? []);
  return (
    <section aria-label="What to mirror" className={row}>
      <span className="pt-1 text-muted">Mirror</span>
      <div className="flex min-w-0 flex-col gap-1">
        {steps.length > 0 && (
          <ul className="flex max-h-48 flex-col overflow-y-auto">
            {steps.map((step) => (
              <li
                key={step.id}
                className="flex h-control shrink-0 items-center gap-2 rounded-control pl-1.5"
                onPointerEnter={() =>
                  hover({ kind: "step", part: draft.part ?? "", name: step.id })
                }
                onPointerLeave={() => hover(null)}
              >
                <Icon name={iconOf(step)} />
                <span className="min-w-0 flex-1 truncate">{step.name}</span>
                <button
                  type="button"
                  aria-label={`Leave out ${step.name}`}
                  title="Leave out"
                  className="flex size-6 items-center justify-center rounded-control hover:bg-raised"
                  onClick={() => leaveOut(step.id)}
                >
                  <Icon name="close" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          aria-pressed={isPicking}
          className="rounded-control border border-dashed border-border px-2 py-1 text-left text-muted hover:bg-raised aria-pressed:border-focus aria-pressed:text-icon-line"
          onClick={() => pickFor("what")}
        >
          {!steps.length
            ? "Click features in the model"
            : isPicking
              ? "Click more, or here when done"
              : "Change what it mirrors"}
        </button>
        {trouble && <Problem>{trouble.message}</Problem>}
      </div>
    </section>
  );
}

/** What it goes across. */
function Across({ draft, document, trouble }: RowProps) {
  const { across, picking } = draft;
  const isPicking = picking === "across";
  return (
    <div className={row}>
      <span id="mirror-across" className="pt-1 text-muted">
        Across
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <button
          type="button"
          id="mirror-across-button"
          aria-labelledby="mirror-across mirror-across-button"
          aria-pressed={isPicking}
          className={picker}
          onClick={() => pickFor("across")}
        >
          {isPicking
            ? "Click a flat face or a plane"
            : across === undefined
              ? "Pick a flat face or a plane"
              : nameOf({ as: "flat", on: across }, document)}
          {across?.includes("/") && !isPicking && (
            <span className="block text-small text-muted">{across}</span>
          )}
        </button>
        {isPicking && (
          <ToolGroup label="Planes of the document">
            {Object.keys(ORIGIN_PLANES).map((on) => {
              const aim = () => aimAt(pickOrigin("plane", on));
              return (
                <button
                  key={on}
                  type="button"
                  aria-label={`${on} plane`}
                  aria-pressed={across === on}
                  className="h-control flex-1 hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
                  onClick={() => chooseAcross(on)}
                  onFocus={aim}
                  onBlur={() => aimAt(undefined)}
                  onPointerEnter={aim}
                  onPointerLeave={() => aimAt(undefined)}
                >
                  {on}
                </button>
              );
            })}
          </ToolGroup>
        )}
        {trouble && <Problem>{trouble.message}</Problem>}
        {trouble && trouble.choices.length > 0 && (
          <fieldset className="max-h-40 overflow-y-auto" aria-label="What to pick instead">
            {trouble.choices.map((choice) => (
              <button
                key={`${choice.part} ${choice.name}`}
                type="button"
                className="block w-full rounded-control px-1.5 py-1 text-left hover:bg-raised"
                onPointerEnter={() => hover(choice)}
                onPointerLeave={() => hover(null)}
                onClick={() => chooseAcross(choice.name)}
              >
                {describe(choice, document)}
                <span className="block text-small wrap-anywhere text-muted">{choice.name}</span>
              </button>
            ))}
          </fieldset>
        )}
      </div>
    </div>
  );
}

const SAYS = {
  steps: "A fillet or chamfer on the original goes on the other side too.",
  join: "Makes the other half, and the two are one part. What you add to the original later doesn't go along, except fillets and chamfers.",
  new: "Makes a linked part, such as a left bracket of a right one. It changes along with its original.",
};
const NONE: Trouble[] = [];

/** The panel that mirrors a part, or features of one. */
export function MirrorTool() {
  const draft = useMirroring((state) => state.draft);
  const document = useCurrentDocument();
  const { look, wanted } = useLook();
  // All that OK goes by.
  useServer((state) => state.solids);
  useAimedPlane();
  useBuilt();
  if (!draft || !document) return null;
  const { of, id, isNew } = draft;
  const name = document.steps.find((step) => step.id === id)?.name;
  const troubles = look && look.file === wanted?.file ? look.troubles : NONE;
  const isIdle = draft.before !== undefined && !draft.isTouched;
  const What = of === "steps" ? WhatSteps : WhatPart;
  return (
    <ToolPanel
      key={id ?? ""}
      title={name ?? "Mirror"}
      whyNotOk={isIdle ? undefined : whyNotDone(draft)}
      onOk={finishMirror}
      onCancel={() => {
        say("");
        cancelMirror();
      }}
      scrolls
      keepsFocus
    >
      {id === undefined && (
        <Choices label="What it mirrors" value={of} options={OF} onChange={chooseOf} />
      )}
      <What {...{ draft, document }} trouble={troubles.find(({ field }) => field === "what")} />
      <Across {...{ draft, document }} trouble={troubles.find(({ field }) => field === "across")} />
      {id === undefined && of === "parts" && (
        <Choices
          label="What it makes"
          value={isNew ? "new" : "join"}
          options={MAKES}
          onChange={(chosen) => chooseNew(chosen === "new")}
        />
      )}
      <p className="text-small text-muted">
        {SAYS[of === "steps" ? "steps" : isNew ? "new" : "join"]}
        {hasCoil(document, draft) && " A right-handed coil or thread comes out left-handed."}
      </p>
      <Outcome {...{ look, wanted }} />
    </ToolPanel>
  );
}
