import { useState } from "react";

import { Button } from "@/components/ui/button";
import { NumberField, SelectField } from "@/pieces/fields";
import { Tip } from "@/pieces/Tip";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useServer } from "@/server/store";
import { useCurrentDocument } from "@/state/file";
import { say } from "@/state/window";

import {
  hasTurn,
  isChanged,
  isSettled,
  KINDS,
  losesFormulas,
  losesLimits,
  movesLimits,
} from "./choice";
import { isLooked } from "./look";
import {
  askFor,
  cancelJoint,
  change,
  chooseKind,
  chooseStays,
  finishJoint,
  flipOver,
  isLost,
  heldTogether,
  problemsIn,
  whyNotDone,
} from "./mode";
import { Movement } from "./Movement";
import { isRelated } from "./relating";
import { RelationshipPanel } from "./RelationshipPanel";
import { Slot } from "./Slot";
import { type Draft, type Kind, type Side, useJoint } from "./state";

const isKind = (kind: string): kind is Kind => kind in KINDS;
const KIND_OPTIONS = Object.entries(KINDS).flatMap(([kind, { name }]) =>
  isKind(kind) && !isRelated(kind) ? [[kind, name] as const] : [],
);

/** What was clicked, which is what z goes by if that is the same thing. */
const clicked = (side: Side | undefined, isSecond = false) => {
  if (!side?.at) return undefined;
  const { at, z, x } = side;
  if (isSecond && x && isLost(x)) return x;
  if (z && isLost(z)) return z;
  return z?.on === at.on && !isLost(at) ? z : at;
};

function Slots({ draft }: { draft: Draft }) {
  const { sides, kind, stays, plain } = draft;
  const [one, two] = sides;
  const isSlotted = kind === "pin-slot";
  return (
    <fieldset aria-label="What the next click is for" className="-mx-1.5">
      <Slot
        draft={draft}
        slot={0}
        label={isSlotted ? "Slot" : "First"}
        empty="Click a place on a part"
        pick={clicked(one)}
        part={plain ? undefined : one?.part}
      />
      <Slot
        draft={draft}
        slot={1}
        label={isSlotted ? "Pin" : "Second"}
        empty={stays ? "Click the other part" : "Click a place on it"}
        pick={clicked(two, true)}
        part={two?.part}
      />
      {(isSlotted || one?.x) && (
        <Slot
          draft={draft}
          slot={2}
          label={isSlotted ? "Along" : "x along"}
          empty={one?.at ? "The red line, or click an edge" : ""}
          pick={one?.x}
          part={undefined}
        />
      )}
    </fieldset>
  );
}

type Placed = "offset" | "turn" | "x" | "y";
const LABELS: Record<Placed, [string, string?]> = {
  offset: ["Offset"],
  turn: ["Turn", "°"],
  x: ["Move x"],
  y: ["Move y"],
};

function Fields({ draft, names }: { draft: Draft; names: Placed[] }) {
  const problems = problemsIn(draft);
  return names.map((name) => {
    const [label, unit] = LABELS[name];
    return (
      <NumberField
        key={name}
        label={label}
        unit={unit}
        value={draft[name]}
        problem={problems[name]}
        onChange={(typed) => change({ [name]: typed })}
      />
    );
  });
}

const WAYS = [
  [false, "Move into place", "The parts go to where the two places meet."],
  [true, "Stay", "The parts stay where they are now, and the joint goes on the first place."],
] as const;

/** What the engine says, or what is still to be done. */
function Outcome({ draft }: { draft: Draft }) {
  const look = useJoint((state) => state.look);
  const isFinishing = useJoint((state) => state.isFinishing);
  useServer((state) => state.solids);
  const asked = askFor(draft);
  const problem = asked
    ? undefined
    : (heldTogether(draft) ?? (isLooked(look) ? look?.problem : undefined));
  return (
    // Always here, because screen readers only notice changes to something that already was.
    <output className="flex flex-col gap-1.5 text-small wrap-anywhere text-muted empty:hidden">
      {asked && <p>{asked}</p>}
      {isFinishing && <p>Working out where the parts go…</p>}
      {problem && <p className="text-error-text">{problem}</p>}
      {!asked &&
        look?.warnings.map((message) => (
          <p key={message} className="text-warning">
            {message}
          </p>
        ))}
      {isChanged(draft) && !isSettled(draft) && losesFormulas(draft) && (
        <p className="text-warning">
          The formulas that place the second part become plain numbers with this change.
        </p>
      )}
      {movesLimits(draft) && (
        <p className="text-warning">
          Its limits now count from where the parts are, as it sits somewhere else.
        </p>
      )}
      {losesLimits(draft) && (
        <p className="text-warning">
          Some of its limits go, as a {KINDS[draft.kind].name.toLowerCase()} joint can't have those.
        </p>
      )}
    </output>
  );
}

function Panel({ draft }: { draft: Draft }) {
  const { kind, stays, x, y, plain, sides } = draft;
  const isMoved = [x, y].some((typed) => typed.trim() !== "0");
  const [isMore, setIsMore] = useState(isMoved);
  // The engine can lose or find what was picked with each rebuild.
  useServer((state) => state.solids);
  // A line in numbers has nothing to measure from.
  const hasFields = !plain || Boolean(sides[0]?.at);
  return (
    <>
      <div>
        <SelectField
          label="Kind"
          value={kind}
          options={KIND_OPTIONS}
          onChange={(next) => isKind(next) && chooseKind(next)}
        />
        <p className="mt-1.5 text-small text-muted">{KINDS[kind].says}</p>
      </div>
      <Slots draft={draft} />
      {!hasFields && (
        <p className="text-small text-muted">
          Its line is in numbers: at {plain?.at?.join(", ")}, along {plain?.direction?.join(", ")}.
          Click a place on a part to use that instead.
        </p>
      )}
      <ToolGroup label="Parts">
        {WAYS.map(([each, name, help]) => (
          <Tip key={name} name={name} help={help} side="bottom">
            <button
              type="button"
              aria-pressed={stays === each}
              className="h-control flex-auto px-1 text-small hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
              onClick={() => chooseStays(each)}
            >
              {name}
            </button>
          </Tip>
        ))}
      </ToolGroup>
      {hasFields && (
        <>
          <Fields draft={draft} names={hasTurn(draft) ? ["offset", "turn"] : ["offset"]} />
          {(isMore || isMoved) && <Fields draft={draft} names={["x", "y"]} />}
          <div className="flex gap-2">
            {!stays && kind !== "ball" && (
              <Button className="bg-raised text-text" onClick={flipOver}>
                Flip
              </Button>
            )}
            {!(isMore || isMoved) && (
              <Button variant="link" onClick={() => setIsMore(true)}>
                Move sideways
              </Button>
            )}
          </div>
        </>
      )}
      <Movement draft={draft} />
      <Outcome draft={draft} />
    </>
  );
}

/** The panel of the joint that is being made or changed. */
export function JointTool() {
  const draft = useJoint((state) => state.draft);
  const document = useCurrentDocument();
  useJoint((state) => state.look);
  useServer((state) => state.connection);
  useServer((state) => state.engine);
  if (!draft || !document) return null;
  const name = document.joints.find(({ id }) => id === draft.id)?.name;
  return (
    <ToolPanel
      key={draft.id ?? "new"}
      title={name ?? (isRelated(draft.kind) ? "New relationship" : "New joint")}
      whyNotOk={whyNotDone(draft)}
      onOk={finishJoint}
      onCancel={() => {
        say("");
        cancelJoint();
      }}
      // Clicking the places comes first, and Enter works from the view too.
      keepsFocus
      scrolls
    >
      {isRelated(draft.kind) ? <RelationshipPanel draft={draft} /> : <Panel draft={draft} />}
    </ToolPanel>
  );
}
