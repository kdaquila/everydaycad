import { cn } from "cn";
import { useEffect, useRef } from "react";

import { useIsUpToDate } from "@/area/areas";
import { Operation } from "@/extrude/ExtrudeTool";
import type { EcadDocument } from "@/format";
import { describe } from "@/model/names";
import { hover } from "@/model/selection";
import { CheckField, SelectField } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { Outcome } from "@/pieces/picked";
import { Tip } from "@/pieces/Tip";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { isAfter } from "@/plane/bases";
import { type LoftSection, outlinesOf } from "@/state/edits";
import { useCurrentDocument } from "@/state/file";
import { say } from "@/state/window";
import { Said } from "@/pieces/Said";

import { isResting, nameOfPlace, nameOfSection, PICK_POINT } from "./choices";
import { type Trouble, useLook, useMeeting } from "./look";
import {
  addOutline,
  cancelLoft,
  canTurn,
  choose,
  chooseOperation,
  choosePoint,
  finishLoft,
  matchAll,
  moveSection,
  pickFor,
  placeAfter,
  removeMatch,
  removeSection,
  turnBy,
  whyNotDone,
} from "./mode";
import { showMatch } from "./picking";
import { type Draft, useLoft } from "./state";

const NONE: Trouble[] = [];

const small =
  "flex size-6 shrink-0 items-center justify-center rounded-control hover:bg-raised aria-disabled:text-unavailable aria-disabled:hover:bg-transparent";
const dashed =
  "rounded-control border border-dashed border-border px-2 py-1 text-left text-muted hover:bg-raised aria-pressed:border-focus aria-pressed:text-icon-line";

interface RowProps {
  draft: Draft;
  document: EcadDocument;
  section: LoftSection;
  index: number;
  trouble?: Trouble;
}

/** An outline or a point. The order of the rows is the order that it goes through them. */
function SectionRow({ draft, document, section, index, trouble }: RowProps) {
  const name = nameOfSection(section, document);
  const isReplacing = draft.replacing === section.id;
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (isReplacing) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [isReplacing]);
  const isPoint = section.kind === "point";
  return (
    <li ref={row} className="flex flex-col gap-1">
      <div
        className={cn(
          "flex items-start rounded-control bg-chosen p-0.5 pl-2",
          trouble && "bg-error text-on-accent",
        )}
      >
        <span className="min-w-0 flex-1 py-0.5 wrap-anywhere">
          {index + 1}. {name}
          {isPoint && (
            <span className="block text-small">A point to {index ? "end" : "start"} in</span>
          )}
        </span>
        {([-1, 1] as const).map((by) => {
          const isStuck = placeAfter(draft, index, by) === undefined;
          return (
            <button
              key={by}
              type="button"
              aria-label={`Move ${name} ${by < 0 ? "up" : "down"}`}
              title={by < 0 ? "Earlier" : "Later"}
              aria-disabled={isStuck}
              className={cn(small, "[&_svg]:size-3.5")}
              onClick={() => moveSection(index, by)}
            >
              <span className={by < 0 ? "rotate-180" : undefined}>
                <Icon name="down" />
              </span>
            </button>
          );
        })}
        <button
          type="button"
          aria-label={`Remove ${name}`}
          title="Take it out"
          className={small}
          onClick={() => removeSection(section.id)}
        >
          ✕
        </button>
      </div>
      {trouble && (
        <p className="text-small wrap-anywhere text-error-text">
          <Said text={trouble.message} />
        </p>
      )}
      {isPoint && (trouble || isReplacing) && (
        <button
          type="button"
          aria-pressed={isReplacing}
          className={dashed}
          onClick={() => (isReplacing ? pickFor("outlines") : pickFor("point", section.id))}
        >
          {isReplacing ? PICK_POINT : "Pick another point"}
        </button>
      )}
      {isReplacing && Boolean(trouble?.choices.length) && (
        <fieldset className="max-h-40 overflow-y-auto" aria-label="Corners to pick from">
          {trouble!.choices.map((choice) => (
            <button
              key={choice.name}
              type="button"
              className="block w-full rounded-control px-1.5 py-1 text-left hover:bg-raised"
              onPointerEnter={() => hover(choice)}
              onPointerLeave={() => hover(null)}
              onClick={() =>
                choosePoint({
                  as: "spot",
                  at: section.kind === "point" ? section.at.kind : "corner",
                  on: choice.name,
                })
              }
            >
              {describe(choice, document)}
              <span className="block text-small wrap-anywhere text-muted">{choice.name}</span>
            </button>
          ))}
        </fieldset>
      )}
    </li>
  );
}

/** What it goes through, and how to add more. */
function Sections({
  draft,
  document,
  troubles,
}: {
  draft: Draft;
  document: EcadDocument;
  troubles: Trouble[];
}) {
  const { sections, active, replacing } = draft;
  const used = new Set(outlinesOf(draft).map(({ sketch }) => sketch));
  const free = document.steps.filter(
    ({ id, kind }) => kind === "sketch" && !used.has(id) && !isAfter({ on: `${id}/` }, draft.id),
  );
  const isPicking = active === "point" && replacing === undefined;
  const hasEnd = sections.length > 1 && sections.at(-1)?.kind === "point";
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-muted">Goes through</span>
      {sections.length > 0 && (
        <ol className="flex flex-col gap-1" aria-label="Goes through">
          {sections.map((section, index) => (
            <SectionRow
              key={section.id}
              draft={draft}
              document={document}
              section={section}
              index={index}
              trouble={troubles.find((each) => each.section === section.id)}
            />
          ))}
        </ol>
      )}
      {active === "outlines" ? (
        <p className="text-small text-muted">
          {sections.length
            ? "Click the area of another sketch to add it."
            : "Click an area of a sketch in the view, or pick one here."}
        </p>
      ) : (
        <button type="button" className={dashed} onClick={() => pickFor("outlines")}>
          Click areas to add outlines
        </button>
      )}
      {free.length > 0 && (
        <SelectField
          label="Add"
          value=""
          options={[["", "A sketch…"], ...free.map(({ id, name }) => [id, name] as const)]}
          onChange={(id) => id && addOutline(id)}
        />
      )}
      <button
        type="button"
        aria-pressed={isPicking}
        className={dashed}
        onClick={() => pickFor(isPicking ? "outlines" : "point")}
      >
        {isPicking ? PICK_POINT : hasEnd ? "End in another point" : "End in a point"}
      </button>
    </div>
  );
}

const TWO = "This only makes a difference with three or more.";

function Way({ draft }: { draft: Draft }) {
  const ways = [
    [false, "Straight", "Goes straight from each one to the next."],
    [true, "Smooth", "One smooth surface through all of them."],
  ] as const;
  return (
    <ToolGroup label="How it goes">
      {ways.map(([smooth, name, help]) => {
        const whyNot = smooth && !draft.smooth && draft.sections.length < 3 ? TWO : undefined;
        return (
          <Tip key={name} name={name} help={help} whyNot={whyNot} side="bottom">
            <button
              type="button"
              aria-pressed={draft.smooth === smooth}
              className="h-control flex-1 hover:bg-raised aria-disabled:text-unavailable aria-pressed:bg-accent aria-pressed:text-on-accent"
              onClick={() => (whyNot ? say(whyNot) : choose({ smooth }))}
            >
              {name}
            </button>
          </Tip>
        );
      })}
    </ToolGroup>
  );
}

/** Which corners meet, and how to change that when it comes out twisted. */
function Corners({
  draft,
  document,
  troubles,
}: {
  draft: Draft;
  document: EcadDocument;
  troubles: Trouble[];
}) {
  useMeeting(); // What there is to turn changes with these.
  const { sections, matches, active } = draft;
  const pairs = sections.slice(1).flatMap((to, index) => {
    const from = sections[index]!;
    return from.kind === "outline" && to.kind === "outline" ? [{ from, to }] : [];
  });
  if (!pairs.length) return null;
  const nameOf = (section: LoftSection) => nameOfSection(section, document);
  return (
    <div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
      <span className="text-muted">Corners that meet</span>
      {pairs.map(({ from, to }) => {
        const isStuck = !canTurn(draft, from.id, to.id);
        const names = `${nameOf(from)} to ${nameOf(to)}`;
        return (
          <div key={`${from.id} ${to.id}`} className="flex items-center">
            <span className="min-w-0 flex-1 wrap-anywhere">{names}</span>
            {([-1, 1] as const).map((by) => (
              <button
                key={by}
                type="button"
                aria-label={`Turn ${names} one corner ${by < 0 ? "back" : "on"}`}
                title={`Turn it one corner ${by < 0 ? "back" : "on"}`}
                aria-disabled={isStuck}
                className={cn(small, "text-base")}
                onClick={() => turnBy(from.id, to.id, by)}
              >
                {by < 0 ? "↺" : "↻"}
              </button>
            ))}
          </div>
        );
      })}
      {matches.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label="Corners that you matched">
          {matches.map((match) => {
            const [one, other] = match.places.map((place) => nameOfPlace(place, draft, document));
            const trouble = troubles.find((each) => each.match === match.id);
            return (
              <li key={match.id} className="flex flex-col gap-1">
                <div
                  className={cn(
                    "flex items-start rounded-control bg-chosen p-0.5 pl-2",
                    trouble && "bg-error text-on-accent",
                  )}
                  onPointerEnter={() => showMatch(match.id)}
                  onPointerLeave={() => showMatch(undefined)}
                >
                  <span className="min-w-0 flex-1 py-0.5 wrap-anywhere">
                    {one}
                    <span className="block">meets {other}</span>
                    {isResting(match, draft) && (
                      <span className="block text-small">
                        Not used now, as these two aren't next to each other.
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${one} meets ${other}`}
                    title="Leave this to EverydayCAD"
                    className={small}
                    onClick={() => {
                      showMatch(undefined);
                      removeMatch(match.id);
                    }}
                  >
                    ✕
                  </button>
                </div>
                {trouble && (
                  <p className="text-small wrap-anywhere text-error-text">
                    <Said text={trouble.message} />
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <button
        type="button"
        aria-pressed={active === "corners"}
        className={dashed}
        onClick={() => pickFor(active === "corners" ? "outlines" : "corners")}
      >
        {active !== "corners"
          ? "Match two places"
          : draft.first
            ? "Click the place that it meets"
            : "Click the first place"}
      </button>
      {matches.length > 0 ? (
        <button
          type="button"
          className="-mx-1 self-start rounded-control px-1 text-muted hover:text-text"
          onClick={matchAll}
        >
          Match them all automatically
        </button>
      ) : (
        <p className="text-small text-muted">
          Matched automatically. If it comes out twisted, turn it or match two places.
        </p>
      )}
    </div>
  );
}

/** The panel of the loft that is being made or changed. */
export function LoftTool() {
  const draft = useLoft((state) => state.draft);
  const document = useCurrentDocument();
  const { look, wanted } = useLook();
  useIsUpToDate(undefined); // Whether a sketch has areas changes with this.
  if (!draft || !document) return null;
  const name = document.steps.find(({ id }) => id === draft.id)?.name;
  const troubles = look && look.file === wanted?.file ? look.troubles : NONE;
  return (
    <ToolPanel
      key={draft.id ?? ""}
      title={name ?? "Loft"}
      whyNotOk={whyNotDone(draft)}
      onOk={finishLoft}
      onCancel={() => {
        say("");
        cancelLoft();
      }}
      scrolls
      keepsFocus
    >
      <Sections draft={draft} document={document} troubles={troubles} />
      <Operation
        draft={draft}
        document={document}
        onChoose={chooseOperation}
        onPart={(part) => choose({ part })}
      />
      <Way draft={draft} />
      <Corners draft={draft} document={document} troubles={troubles} />
      {draft.operation === "add" && (
        <CheckField
          label="Keep the lines where it joins"
          isOn={draft.keepsLines}
          onChange={() => choose({ keepsLines: !draft.keepsLines })}
        />
      )}
      <Outcome {...{ look, wanted }} />
    </ToolPanel>
  );
}
