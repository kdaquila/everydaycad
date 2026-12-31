import { cn } from "cn";

import { NumberField } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { ORIGIN_PLANES } from "@/sketch/plane";
import { useCurrentDocument } from "@/state/file";
import { useServer } from "@/server/store";
import { describe } from "@/model/names";
import { asShown } from "@/model/said";
import { hover } from "@/model/selection";
import { Said } from "@/pieces/Said";

import { isInView, nameOf, ORIGIN_AXES, pickOrigin, thingOf } from "./bases";
import {
  askFor,
  choose,
  chooseSide,
  closePlacing,
  fieldsOf,
  isLost,
  numberOf,
  previewOf,
  problemNow,
  problemsIn,
  type,
  unpick,
  useLook,
  wayOf,
} from "./mode";
import { directionOf, read, spotIn, type Way } from "./reading";
import { CALLED, type Draft, type Kind, type Taken, type Typed, usePlane } from "./state";

const row = "grid grid-cols-[78px_minmax(0,1fr)] items-center gap-2";

const aim = (aimed?: Taken) => usePlane.setState({ aimed });

/** What every document has, as buttons. */
function Buttons({ draft: { kind, picks }, names }: { draft: Draft; names: string[] }) {
  return (
    <ToolGroup>
      {names.map((on) => {
        const pick = pickOrigin(kind, on);
        return (
          <button
            key={on}
            type="button"
            aria-label={
              ORIGIN_PLANES[on] ? `${on} plane` : ORIGIN_AXES[on] ? `${on} axis` : "Origin 0, 0"
            }
            aria-pressed={picks.some((each) => each?.on === on)}
            className="h-control flex-1 hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
            onClick={() => choose(pick, [0, 0])}
            onFocus={() => aim(pick)}
            onBlur={() => aim()}
            onPointerEnter={() => aim(pick)}
            onPointerLeave={() => aim()}
          >
            {on === "origin" ? "0, 0" : on}
          </button>
        );
      })}
    </ToolGroup>
  );
}

const HINT: Record<Kind, string> = {
  plane:
    "Or click a face, an edge, a sketch line or another plane. Two flat faces give the plane halfway, and three points the one through them.",
  axis: "Or click an edge, a sketch line or something round. Two points work too, and so do two flat faces, or a flat face and a point.",
  point:
    "Or click a corner, an edge, a round or a flat face. A line and something flat give the point where they meet.",
  ucs: "Or click a corner, an edge, a hole or a face. Its directions come along, and you can pick others for z and x.",
};

function From({ draft }: { draft: Draft }) {
  const { kind, picks } = draft;
  const isEmpty = !picks.some(Boolean);
  return (
    <div>
      <div className={row}>
        <span className="text-muted">From</span>
        <Buttons draft={draft} names={Object.keys(ORIGIN_PLANES)} />
        <span />
        <Buttons draft={draft} names={[...Object.keys(ORIGIN_AXES), "origin"]} />
      </div>
      {isEmpty && <p className="mt-1.5 text-small text-muted">{HINT[kind]}</p>}
    </div>
  );
}

/** What was picked, with a button to take it out again. */
function Picked({ pick, index }: { pick: Taken; index: number }) {
  const document = useCurrentDocument();
  const name = nameOf(pick, document);
  // Two can have the same words, such as two sides of a part.
  const light = () => {
    const thing = thingOf(pick, document);
    if (thing) hover(asShown(thing));
  };
  return (
    <div
      className="flex items-start gap-1.5"
      onPointerEnter={light}
      onPointerLeave={() => hover(null)}
      onFocus={light}
      onBlur={() => hover(null)}
    >
      <p className="min-w-0 flex-1 wrap-anywhere">
        {name}
        {isLost(pick) && (
          <span className="block text-small text-error-text">Gone. Pick something else.</span>
        )}
      </p>
      <button
        type="button"
        aria-label={`Take out ${name}`}
        className="flex size-control shrink-0 items-center justify-center rounded-control text-muted hover:bg-raised hover:text-text"
        onClick={() => {
          hover(null);
          unpick(index);
        }}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}

/** Which of the ways to take each pick is meant now, such as the center of a round edge. */
function meant({ kind, picks }: Draft, pick: Taken): Taken {
  if (kind === "ucs") return pick;
  const bases = read(kind, picks)?.bases ?? [];
  const base = bases.find(({ on }) => on === pick.on);
  return base ? { ...pick, ...base, at: base.at } : pick;
}

function Picks({ draft }: { draft: Draft }) {
  return draft.picks.map(
    (pick, index) =>
      pick && <Picked key={`${pick.on} ${pick.at}`} pick={meant(draft, pick)} index={index} />,
  );
}

const SLOTS = ["At", "z", "x"] as const;

/** The place, z and x of a UCS. The next click is for the one that is lit up. */
function Slots({ draft }: { draft: Draft }) {
  const [place] = draft.picks;
  return (
    <fieldset aria-label="What the next click is for" className="-mx-1.5">
      {SLOTS.map((name, index) => {
        const pick = draft.picks[index];
        const spot = spotIn(pick);
        const shown = pick && { ...pick, ...(index ? directionOf(pick) : spot) };
        const isNext = draft.slot === index;
        return (
          <div
            key={name}
            className={cn("rounded-control px-1.5 py-1", isNext && "bg-selected-row")}
          >
            <div className="grid grid-cols-[72px_minmax(0,1fr)] items-start gap-2">
              <button
                type="button"
                aria-label={`Pick ${name}`}
                aria-pressed={isNext}
                className="flex h-control items-center rounded-control text-left text-muted hover:text-text"
                onClick={() => type({ slot: index })}
              >
                {name}
              </button>
              {shown ? (
                <Picked
                  pick={{ ...shown, at: shown.as === "spot" ? shown.at : undefined }}
                  index={index}
                />
              ) : (
                <span className="flex min-h-control items-center text-muted">
                  {index === 0 ? "Click where it goes" : place ? "By itself" : ""}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </fieldset>
  );
}

/** An edge has a face on each side, and the leans are measured from one of them. */
function Sides({ pick }: { pick: Taken }) {
  const document = useCurrentDocument();
  const { faces = [], face, part = "" } = pick;
  return (
    <fieldset className="-mx-1.5" aria-label="Measured from which side">
      {faces.map((name) => (
        <label
          key={name}
          className="block rounded-control px-1.5 py-1 hover:bg-raised has-checked:bg-selected-row has-focus-visible:outline-2 has-focus-visible:outline-focus"
          onPointerEnter={() => hover(asShown({ kind: "face", part, name }))}
          onPointerLeave={() => hover(null)}
        >
          <input
            type="radio"
            name="side"
            onFocus={() => hover(asShown({ kind: "face", part, name }))}
            onBlur={() => hover(null)}
            className="sr-only"
            checked={name === face}
            onChange={() => chooseSide(name)}
          />
          {describe({ kind: "face", part, name }, document)}
        </label>
      ))}
    </fieldset>
  );
}

const LABELS: Record<keyof Typed, [string, string?]> = {
  towardX: ["Lean to x", "°"],
  towardY: ["Lean to y", "°"],
  x: ["At x"],
  y: ["At y"],
  offset: ["Distance"],
  angle: ["Angle", "°"],
  turn: ["Turn", "°"],
};
/** A UCS moves along its own directions. */
const MOVES: Partial<typeof LABELS> = { x: ["Move x"], y: ["Move y"], offset: ["Move z"] };

const SAYS: Record<Way, string> = {
  lean: "In the view, x is red and y is green. It leans about the dot.",
  touching: "It touches the round face at this angle around its axis.",
  middle: "Halfway between the two, or halfway in the angle between them.",
  square: "Square to the line or flat face, at the point.",
  through: "Through all of these, in the order you picked them.",
  along: "It goes on past both ends.",
  meeting: "Where the two meet.",
  measured: "x is red and y is green. Distance goes straight out.",
  spot: "It stays on this when the model changes.",
  ucs: "In the view, x is red, y is green and z is blue.",
};

function Fields({ draft }: { draft: Draft }) {
  // What it is measured from can move, or go away, with each rebuild.
  useServer((state) => state.solids);
  const problems = problemsIn(draft);
  const way = wayOf(draft);
  const asked = askFor(draft);
  useLook();
  // The engine doesn't say which field it means, but with only one formula it can only be that.
  const said = problemNow();
  const formulas = fieldsOf(draft).filter((name) => numberOf(draft, name) === undefined);
  const wrong = said && formulas.length === 1 ? formulas[0] : undefined;
  const problem = previewOf(draft)?.problem ?? (wrong ? undefined : said);
  const isShown = draft.picks.every((pick) => !pick || isInView(pick));
  return (
    <>
      {fieldsOf(draft).map((name) => {
        const [label, unit] = (draft.kind === "ucs" && MOVES[name]) || LABELS[name];
        return (
          <NumberField
            key={name}
            label={label}
            unit={unit}
            value={draft[name]}
            problem={problems[name] ?? (name === wrong ? said : undefined)}
            onChange={(typed) => type({ [name]: typed })}
          />
        );
      })}
      {(draft.kind === "axis" || draft.kind === "ucs") && way && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="size-3.5 accent-accent"
            checked={draft.reverse}
            onChange={(event) => type({ reverse: event.target.checked })}
          />
          {draft.kind === "axis" ? "Point the other way" : "Turn it over"}
        </label>
      )}
      {problem ? (
        <p className="text-small text-error-text">
          <Said text={problem} />
        </p>
      ) : (
        draft.picks.some(Boolean) && (
          <p className="text-small text-muted">
            {asked ??
              (isShown
                ? way && SAYS[way]
                : "What it is measured from isn't in the view now, so it can't be shown here.")}
          </p>
        )
      )}
    </>
  );
}

/** The panel of the plane, axis, point or UCS that is being made or changed. */
export function PlaneTool() {
  const draft = usePlane((state) => state.draft);
  const document = useCurrentDocument();
  if (!draft) return null;
  const { id, kind, picks } = draft;
  const [first] = picks;
  const name = document?.steps.find((step) => step.id === id)?.name;
  const isEdge = first?.faces && first.faces.length > 1 && wayOf(draft) === "lean";
  return (
    <ToolPanel
      key={id ?? `new ${kind}`}
      title={name ?? `New ${CALLED[kind].word}`}
      onClose={closePlacing}
      keepsFocus={!picks.some(Boolean)}
    >
      <From draft={draft} />
      {kind === "ucs" ? <Slots draft={draft} /> : <Picks draft={draft} />}
      {isEdge && <Sides pick={first} />}
      <Fields draft={draft} />
    </ToolPanel>
  );
}
