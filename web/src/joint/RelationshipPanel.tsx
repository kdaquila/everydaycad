import { Button } from "@/components/ui/button";
import { NumberField, SelectField } from "@/pieces/fields";
import { useServer } from "@/server/store";

import { KINDS } from "./choice";
import { isLooked } from "./look";
import { askFor, change, chooseKind, flipOver, heldTogether, problemsIn } from "./mode";
import { canFlip, hasOffset, isRelated, leftInWords, RELATIONSHIPS } from "./relating";
import { Slot } from "./Slot";
import { type Draft, type Kind, useJoint } from "./state";

const KIND_OPTIONS = Object.entries(RELATIONSHIPS).map(([kind, { name }]) => [kind, name] as const);
const isKind = (kind: string): kind is Kind => kind in RELATIONSHIPS;

const EMPTY = {
  align: ["Click something on a part", "Click something on it"],
  angle: ["Click a face or an edge", "Click a face or an edge"],
  center: ["Click a face, or something round", "Click a face, or something round"],
  tangent: ["Click a round or flat face", "Click a round or flat face"],
};

function Slots({ draft }: { draft: Draft }) {
  const { sides, kind, slot } = draft;
  if (!isRelated(kind)) return null;
  return (
    <fieldset aria-label="What the next click is for" className="-mx-1.5">
      {([0, 1] as const).map((index) => {
        const side = sides[index];
        const other = index === 0 ? 2 : 3;
        // Two faces make a middle. Something round has one of its own.
        const hasOther = kind === "center" && (side?.other !== undefined || slot === other);
        const label = index === 0 ? "First" : "Second";
        return (
          <div key={label}>
            <Slot
              draft={draft}
              slot={index}
              label={label}
              empty={EMPTY[kind][index]!}
              pick={side?.at}
              part={side?.part}
            />
            {hasOther && (
              <Slot
                draft={draft}
                slot={other}
                label={`${label} to`}
                empty="Click the face opposite"
                pick={side?.other}
                part={side?.part}
              />
            )}
          </div>
        );
      })}
    </fieldset>
  );
}

/** What the engine says, or what is still to be done. */
function Outcome({ draft }: { draft: Draft }) {
  const look = useJoint((state) => state.look);
  const isFinishing = useJoint((state) => state.isFinishing);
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
      {!asked && !problem && look?.left && <p>{leftInWords(look.left)}</p>}
      {!asked &&
        look?.warnings.map((message) => (
          <p key={message} className="text-warning">
            {message}
          </p>
        ))}
    </output>
  );
}

/** The panel of a relationship that is being made or changed. */
export function RelationshipPanel({ draft }: { draft: Draft }) {
  const { kind, offset, angle } = draft;
  // The engine can lose or find what was picked with each rebuild.
  useServer((state) => state.solids);
  const problems = problemsIn(draft);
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
      {hasOffset(draft) && (
        <NumberField
          label={kind === "tangent" ? "Gap" : "Offset"}
          value={offset}
          problem={problems.offset}
          onChange={(typed) => change({ offset: typed })}
        />
      )}
      {kind === "angle" && (
        <NumberField
          label="Angle"
          unit="°"
          value={angle}
          problem={problems.angle}
          onChange={(typed) => change({ angle: typed })}
        />
      )}
      {canFlip(draft) && draft.sides.every((side) => side?.at) && (
        <div>
          <Button className="bg-raised text-text" onClick={flipOver}>
            {kind === "tangent" ? "Other side" : "Flip"}
          </Button>
        </div>
      )}
      <Outcome draft={draft} />
    </>
  );
}
