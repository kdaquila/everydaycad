import { cn } from "cn";
import { useEffect, useRef } from "react";

import type { EcadDocument } from "@/format";
import { describeEdge } from "@/model/names";
import { hover } from "@/model/selection";
import { NumberField } from "@/pieces/fields";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useServer } from "@/server/store";
import { useCurrentDocument } from "@/state/file";
import { say } from "@/state/window";

import { isTurned, NAMES, sitsOn, SIZE_NAMES, sizeProblem, TOOL, usedGroups } from "./choices";
import { type Trouble, useLook } from "./look";
import {
  addSize,
  cancelBlend,
  chooseEdge,
  chooseKind,
  chooseSize,
  finishBlend,
  pickAgain,
  pickFor,
  removeEdge,
  removeSize,
  whyNotDone,
} from "./mode";
import { type Draft, type Group, type Kind, useBlend } from "./state";

const KINDS: Kind[] = ["fillet", "chamfer"];

/** The switch between the two, also for a step that is there already. */
function KindSwitch({ kind }: { kind: Kind }) {
  return (
    <ToolGroup label="Round or bevel">
      {KINDS.map((each) => (
        <button
          key={each}
          type="button"
          aria-pressed={kind === each}
          className="h-control flex-1 hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
          onClick={() => chooseKind(each)}
        >
          {NAMES[each]}
        </button>
      ))}
    </ToolGroup>
  );
}

interface EdgeProps {
  draft: Draft;
  document: EcadDocument;
  name: string;
  group: number;
  place: number;
  trouble?: Trouble;
}

/** One edge that was picked. A lost one can be picked again, in the view or from a list. */
function EdgeRow({ draft, document, name, group, place, trouble }: EdgeProps) {
  const isReplacing = draft.replacing?.group === group && draft.replacing.edge === place;
  const part = draft.part ?? "";
  const isLost = Boolean(trouble?.choices.length);
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (isReplacing) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [isReplacing]);
  return (
    <li ref={row} className="flex flex-col gap-1">
      <div
        className={cn(
          "flex rounded-control bg-chosen py-1 pr-1 pl-2",
          trouble && "bg-error text-on-accent",
        )}
        onPointerEnter={() => hover({ kind: "edge", part, name })}
        onPointerLeave={() => hover(null)}
      >
        <span className="min-w-0 flex-1 wrap-anywhere">
          {describeEdge(name, document)}
          <span className={cn("block text-small", !trouble && "text-muted")}>{name}</span>
        </span>
        <button
          type="button"
          aria-label={`Remove ${name}`}
          title="Remove this edge"
          className="self-start rounded-control px-1.5 hover:bg-raised"
          onClick={() => removeEdge(group, place)}
        >
          ✕
        </button>
      </div>
      {trouble && <p className="text-small wrap-anywhere text-error-text">{trouble.message}</p>}
      {isLost && (
        <button
          type="button"
          aria-pressed={isReplacing}
          className="min-h-control rounded-control bg-well px-2 py-1 text-left hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
          onClick={() => pickAgain(group, place)}
        >
          {isReplacing ? "Click an edge in the view" : "Pick again"}
        </button>
      )}
      {isLost && isReplacing && (
        <fieldset className="max-h-40 overflow-y-auto" aria-label="Edges to pick from">
          {trouble?.choices.map((choice) => (
            <button
              key={choice.name}
              type="button"
              className="block w-full rounded-control px-1.5 py-1 text-left hover:bg-raised"
              onPointerEnter={() => hover(choice)}
              onPointerLeave={() => hover(null)}
              onFocus={() => hover(choice)}
              onBlur={() => hover(null)}
              onClick={() => chooseEdge(choice)}
            >
              {describeEdge(choice.name, document)}
              <span className="block text-small wrap-anywhere text-muted">{choice.name}</span>
            </button>
          ))}
        </fieldset>
      )}
    </li>
  );
}

interface GroupProps {
  draft: Draft;
  document: EcadDocument;
  group: Group;
  at: number;
  troubles: Trouble[];
}

/** One size, with the edges that get it. */
function GroupRows({ draft, document, group, at, troubles }: GroupProps) {
  const { edges, size } = group;
  const isActive = draft.active === at && !draft.replacing;
  const isAlone = draft.groups.length === 1;
  const sizeName = SIZE_NAMES[draft.kind];
  const own = troubles.find(({ edge }) => edge === undefined)?.message;
  return (
    <fieldset
      aria-label={isAlone ? "Edges" : `Size ${at + 1}`}
      className={cn("flex flex-col gap-2.5", at > 0 && "border-t border-border pt-2.5")}
    >
      <div className="grid grid-cols-[78px_minmax(0,1fr)] gap-2">
        <span className="pt-1 text-muted">Edges</span>
        <div className="flex flex-col gap-1">
          {edges.length > 0 && (
            <ul className="flex flex-col gap-1">
              {edges.map((name, place) => (
                <EdgeRow
                  key={name}
                  draft={draft}
                  document={document}
                  name={name}
                  group={at}
                  place={place}
                  trouble={troubles.find(({ edge }) => edge === place)}
                />
              ))}
            </ul>
          )}
          <button
            type="button"
            aria-pressed={isActive}
            className="rounded-control border border-dashed border-border px-2 py-1 text-left text-muted hover:bg-raised aria-pressed:border-focus aria-pressed:text-icon-line"
            onClick={() => pickFor(at)}
          >
            {edges.length ? "Click to add more" : "Click edges in the model"}
          </button>
        </div>
      </div>
      <NumberField
        label={sizeName}
        value={size}
        problem={sizeProblem(group) ?? own}
        onChange={(typed) => chooseSize(at, typed)}
      />
      {!isAlone && (
        <button
          type="button"
          className="-mx-1 self-start rounded-control px-1 text-small text-muted hover:text-text"
          onClick={() => removeSize(at)}
        >
          Remove this size
        </button>
      )}
    </fieldset>
  );
}

const NONE: Trouble[] = [];

/** What the engine says about it otherwise, and what moves without anything being wrong. */
function Outcome({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const { look, wanted } = useLook();
  const moving = isTurned(draft) ? sitsOn(draft, document) : [];
  return (
    // Always here, because screen readers only notice changes to something that already was.
    <output className="flex flex-col gap-1.5 text-small wrap-anywhere empty:hidden">
      {look?.problem && look.file === wanted?.file && (
        <p className="text-error-text">{look.problem}</p>
      )}
      {look?.breaks.map(({ name, message }) => (
        <p key={name} className="text-warning">
          {name} won't work after this. {message}
        </p>
      ))}
      {moving.map((name) => (
        <p key={name} className="text-warning">
          {name} sits on a face that this makes, and can end up somewhere else.
        </p>
      ))}
    </output>
  );
}

/** The panel of the fillet or chamfer that is being made or changed. */
export function BlendTool() {
  const draft = useBlend((state) => state.draft);
  const document = useCurrentDocument();
  const { look, wanted } = useLook();
  useServer((state) => state.solids);
  if (!draft || !document) return null;
  const name = document.steps.find(({ id }) => id === draft.id)?.name;
  const troubles = look && look.file === wanted?.file ? look.troubles : NONE;
  return (
    <ToolPanel
      key={draft.id ?? ""}
      title={name ?? TOOL}
      whyNotOk={whyNotDone(draft)}
      onOk={finishBlend}
      onCancel={() => {
        say("");
        cancelBlend();
      }}
      scrolls
      keepsFocus={!usedGroups(draft).length || draft.replacing !== undefined}
    >
      <KindSwitch kind={draft.kind} />
      {draft.groups.map((group, at) => (
        <GroupRows
          // Their order is all that tells them apart.
          // oxlint-disable-next-line react/no-array-index-key
          key={at}
          draft={draft}
          document={document}
          group={group}
          at={at}
          troubles={troubles.filter((each) => each.group === at)}
        />
      ))}
      <button
        type="button"
        className="-mx-1 self-start rounded-control px-1 text-muted hover:text-text"
        onClick={addSize}
      >
        + Another size
      </button>
      <Outcome draft={draft} document={document} />
    </ToolPanel>
  );
}
