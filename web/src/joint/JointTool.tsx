import { useState } from "react";

import { Button } from "@/components/ui/button";
import { NumberField, SelectField } from "@/pieces/fields";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useServer } from "@/server/store";
import { useCurrentDocument } from "@/state/file";
import { listed } from "@/deleting/words";
import { Said } from "@/pieces/Said";

import { canGoHalfway, hasTurn, warningsOf, isNamed, KINDS, saysOf } from "./choice";
import { isLooked, movedParts } from "./look";
import {
  askFor,
  change,
  chooseKind,
  chooseStays,
  closeJoint,
  flipOver,
  isLost,
  heldTogether,
  problemsIn,
  type Special,
} from "./mode";
import { Movement } from "./Movement";
import { needsX } from "./freeing";
import { canFlip, hasOffset, isRelated, leftInWords, ON_FACE } from "./relating";
import { Slot } from "./Slot";
import { type Draft, type Kind, type RelatedKind, type Side, useJoint } from "./state";
import { Segment, Switches } from "./Switches";

const isKind = (kind: string): kind is Kind | Special => kind in KINDS || kind === "on-face";
const optionOf = (kind: Kind) => [kind, KINDS[kind].name] as const;
const NAMED = Object.keys(KINDS).flatMap((kind) =>
  isKind(kind) && kind !== "on-face" && isNamed(kind) ? [optionOf(kind)] : [],
);
const SPECIAL = [
  optionOf("angle"),
  optionOf("tangent"),
  ["on-face" satisfies Special, ON_FACE.name] as const,
];

function KindField({ draft }: { draft: Draft }) {
  const { kind, onFace } = draft;
  const value = onFace ? "on-face" : kind;
  // These two are only for files that have them. Anything new is a joint with places.
  const isOld = !onFace && (kind === "align" || kind === "center");
  return (
    <SelectField
      label="Kind"
      value={value}
      options={kind === "custom" ? [...NAMED, optionOf(kind)] : NAMED}
      more={{ title: "Special", options: isOld ? [...SPECIAL, optionOf(kind)] : SPECIAL }}
      onChange={(next) => isKind(next) && chooseKind(next)}
    />
  );
}

/** What was clicked, which is what z goes by if that is the same thing. */
const clicked = (side: Side | undefined, isSecond = false) => {
  if (!side?.at) return undefined;
  const { at, z, x } = side;
  if (isSecond && x && isLost(x)) return x;
  if (z && isLost(z)) return z;
  return z?.on === at.on && !isLost(at) ? z : at;
};

const EMPTY: Record<RelatedKind | "on-face", string> = {
  align: "Click something on a part",
  angle: "Click a face or an edge",
  center: "Click a face, or something round",
  tangent: "Click a round or flat face",
  "on-face": "Click a flat face or an edge",
};

/** A place on one of the parts, and the other face if it is halfway between two. */
function PlaceSlots({ draft, index }: { draft: Draft; index: 0 | 1 }) {
  const { sides, kind, onFace, stays, plain, slot } = draft;
  const side = sides[index];
  const other = index === 0 ? 2 : 3;
  const isSlotted = kind === "pin-slot";
  const label = isSlotted ? (index === 0 ? "Slot" : "Pin") : index === 0 ? "First" : "Second";
  const joints = index === 0 ? "Click a place on a part" : "Click a place on it";
  const empty = isRelated(kind)
    ? EMPTY[onFace ? "on-face" : kind]
    : index === 1 && stays
      ? "Click the other part"
      : joints;
  const isHalfway = side?.other !== undefined || (slot === other && side?.at !== undefined);
  const canCenter = !isHalfway && (!isRelated(kind) || onFace) && canGoHalfway(side);
  return (
    <>
      <Slot
        draft={draft}
        slot={index}
        label={label}
        empty={empty}
        pick={side?.other ? faceOf(side) : isRelated(kind) ? side?.at : clicked(side, index === 1)}
        part={plain && index === 0 ? undefined : side?.part}
        onCenter={canCenter ? () => change({ slot: other }) : undefined}
      />
      {isHalfway && (
        <Slot
          draft={draft}
          slot={other}
          label={`${label} to`}
          empty="Click the face opposite"
          pick={side?.other}
          part={side?.other && side.part}
        />
      )}
    </>
  );
}

/** Halfway between two faces, it is about the first one and not about the middle of that. */
const faceOf = ({ at }: Side) => at && { ...at, as: "flat" as const, at: undefined };

function Slots({ draft }: { draft: Draft }) {
  const { sides, kind } = draft;
  const [one] = sides;
  const hasX = !isRelated(kind) && (needsX(draft) || one?.x);
  return (
    <fieldset aria-label="What the next click is for" className="-mx-1.5">
      <PlaceSlots draft={draft} index={0} />
      <PlaceSlots draft={draft} index={1} />
      {hasX && (
        <Slot
          draft={draft}
          slot="x"
          label="Red line"
          empty={one?.at ? "As in the view, or click an edge" : ""}
          pick={one?.x}
          part={undefined}
        />
      )}
    </fieldset>
  );
}

type Placed = "offset" | "turn" | "x" | "y" | "angle";
const LABELS: Record<Placed, [string, string?]> = {
  offset: ["Offset"],
  turn: ["Turned", "°"],
  x: ["Move x"],
  y: ["Move y"],
  angle: ["Angle", "°"],
};

function Fields({ draft, names }: { draft: Draft; names: Placed[] }) {
  const problems = problemsIn(draft);
  return names.map((name) => {
    const [label, unit] = LABELS[name];
    return (
      <NumberField
        key={name}
        label={name === "offset" && draft.kind === "tangent" ? "Gap" : label}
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

/** What making the joint moved. It is right below what was clicked for it, as the panel is long. */
function Moved() {
  useJoint((state) => state.look);
  useServer((state) => state.solids);
  const moved = movedParts();
  return (
    <output className="text-small wrap-anywhere text-text empty:hidden">
      {moved.length > 0 && (
        <p>
          It moved {listed(moved.map(({ name }) => name))}. Ctrl+Z puts{" "}
          {moved.length > 1 ? "them" : "it"} back.
        </p>
      )}
    </output>
  );
}

/** What the engine says, or what is still to be done. */
function Outcome({ draft }: { draft: Draft }) {
  const look = useJoint((state) => state.look);
  useServer((state) => state.solids);
  const asked = askFor(draft);
  const warnings = warningsOf(draft);
  const problem = asked
    ? undefined
    : (heldTogether(draft) ?? (isLooked(look) ? look?.problem : undefined));
  return (
    // Always here, because screen readers only notice changes to something that already was.
    <output className="flex flex-col gap-1.5 text-small wrap-anywhere text-muted empty:hidden">
      {asked && <p>{asked}</p>}
      {problem && (
        <p className="text-error-text">
          <Said text={problem} />
        </p>
      )}
      {!asked && !problem && look?.left && <p>{leftInWords(look.left)}</p>}
      {!asked &&
        look?.warnings.map((message) => (
          <p key={message} className="text-warning">
            <Said text={message} />
          </p>
        ))}
      {warnings.includes("formulas") && (
        <p className="text-warning">
          The formulas that place the second part become plain numbers with this change.
        </p>
      )}
      {warnings.includes("moved") && (
        <p className="text-warning">
          Its limits now count from where the parts are, as it sits somewhere else.
        </p>
      )}
      {warnings.includes("limits") && (
        <p className="text-warning">
          Some of its limits go, as a {KINDS[draft.kind].name.toLowerCase()} joint can't have those.
        </p>
      )}
    </output>
  );
}

/** How far off a joint sits from its places, and which way round. */
function Placing({ draft }: { draft: Draft }) {
  const { kind, stays, x, y } = draft;
  const isMoved = [x, y].some((typed) => typed.trim() !== "0");
  const [isMore, setIsMore] = useState(isMoved);
  const hasMore = isMore || isMoved;
  return (
    <>
      <Fields draft={draft} names={hasTurn(draft) ? ["offset", "turn"] : ["offset"]} />
      {hasMore && <Fields draft={draft} names={["x", "y"]} />}
      <div className="flex gap-2">
        {!stays && kind !== "ball" && draft.turns !== "free" && <Flip>Flip</Flip>}
        {!hasMore && (
          <Button variant="link" onClick={() => setIsMore(true)}>
            Move sideways
          </Button>
        )}
      </div>
    </>
  );
}

const Flip = ({ children }: { children: string }) => (
  <Button className="bg-raised text-text" onClick={flipOver}>
    {children}
  </Button>
);

/** The same for a kind that says only one thing. */
function SpecialPlacing({ draft }: { draft: Draft }) {
  const { kind, sides } = draft;
  return (
    <>
      {hasOffset(draft) && <Fields draft={draft} names={["offset"]} />}
      {kind === "angle" && <Fields draft={draft} names={["angle"]} />}
      {canFlip(draft) && sides.every((side) => side?.at) && (
        <div>
          <Flip>{kind === "tangent" ? "Other side" : "Flip"}</Flip>
        </div>
      )}
    </>
  );
}

function Panel({ draft }: { draft: Draft }) {
  const { kind, stays, plain, sides } = draft;
  // The engine can lose or find what was picked with each rebuild.
  useServer((state) => state.solids);
  // A line in numbers has nothing to measure from.
  const hasFields = !plain || Boolean(sides[0]?.at);
  const isSpecial = isRelated(kind);
  return (
    <>
      <KindField draft={draft} />
      <Switches draft={draft} />
      {/* Below the switches, or they would move away from the mouse when this gets longer. */}
      <p className="text-small text-muted">{saysOf(draft)}</p>
      <Slots draft={draft} />
      {!hasFields && (
        <p className="text-small text-muted">
          Its line is in numbers: at {plain?.at?.join(", ")}, along {plain?.direction?.join(", ")}.
          Click a place on a part to use that instead.
        </p>
      )}
      {!isSpecial && (
        <ToolGroup label="Parts">
          {WAYS.map(([each, name, help]) => (
            <Segment
              key={name}
              isOn={stays === each}
              label={name}
              help={help}
              onPick={() => chooseStays(each)}
            >
              {name}
            </Segment>
          ))}
        </ToolGroup>
      )}
      <Moved />
      {isSpecial ? <SpecialPlacing draft={draft} /> : hasFields && <Placing draft={draft} />}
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
      title={name ?? "New joint"}
      onClose={closeJoint}
      // Clicking the places comes first, and Enter works from the view too.
      keepsFocus
      scrolls
    >
      <Panel draft={draft} />
    </ToolPanel>
  );
}
