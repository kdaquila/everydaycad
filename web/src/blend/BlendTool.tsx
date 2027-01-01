import { cn } from "cn";
import { type ComponentProps, useId } from "react";

import type { EcadDocument } from "@/format";
import { describe } from "@/model/names";
import { useNote } from "@/model/open";
import { NumberField } from "@/pieces/fields";
import { Outcome, PickedRow } from "@/pieces/picked";
import { Tip } from "@/pieces/Tip";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useBaseDocument } from "@/saving/made";
import { useServer } from "@/server/store";
import { useLengths } from "@/units/now";

import { useOnCopies } from "./copies";
import { EdgeGroup } from "./EdgeGroup";
import { useLit } from "./lit";
import {
  NAMES,
  SIZE_NAMES,
  sizeProblem,
  TOOL,
  usedGroups,
  whyNotKind,
  whyNotReady,
} from "./choices";
import { edgeCalled, isFailing, type Trouble, useLook } from "./look";
import {
  addSize,
  chooseEdge,
  chooseKind,
  chooseSize,
  closeBlend,
  pickAgain,
  pickFor,
  removeEdges,
  removeSize,
} from "./mode";
import { type Draft, type Group, type Kind, useBlend } from "./state";

const KINDS: Kind[] = ["fillet", "chamfer"];

/** The switch between the two. A step that is there already only shows which one it is. */
function KindSwitch({ draft }: { draft: Draft }) {
  const whyNot = KINDS.map((each) => whyNotKind(draft, each)).find(Boolean);
  return (
    <>
      <ToolGroup label="Round or bevel">
        {KINDS.map((each) => (
          <Tip key={each} name={NAMES[each]} whyNot={whyNotKind(draft, each)} side="bottom">
            <button
              type="button"
              aria-pressed={draft.kind === each}
              className="h-control flex-1 hover:bg-raised aria-disabled:text-unavailable aria-pressed:bg-accent aria-pressed:text-on-accent"
              onClick={() => chooseKind(each)}
            >
              {NAMES[each]}
            </button>
          </Tip>
        ))}
      </ToolGroup>
      {whyNot && <p className="text-small text-muted">{whyNot}</p>}
    </>
  );
}

interface GroupProps {
  draft: Draft;
  document: EcadDocument;
  group: Group;
  at: number;
  troubles: Trouble[];
  /** The place of the edge that was picked last, while the engine looks for why it fails. */
  waiting?: number;
}

/** Wide enough for "Between Extrude 2 and Extrude 3 ×4" on one line. */
const WIDTH = 320;

/** The places of the edges with the same words, in the order of the first of each. */
function sameWords(edges: string[], describeEdge: (name: string) => string) {
  const places = new Map<string, number[]>();
  edges.forEach((name, place) => {
    const words = describeEdge(name);
    places.set(words, [...(places.get(words) ?? []), place]);
  });
  return [...places];
}

/** Which of these edges the mouse is on in the view. The file may call it something else. */
function useAimed(edges: string[], part: string | undefined) {
  const aimed = useLit((state) => state.inView);
  if (aimed === undefined || edges.includes(aimed)) return aimed;
  const edge = edgeCalled(aimed, part);
  return edge && edges.find((name) => edgeCalled(name, part) === edge);
}

const LOOKING = "This doesn't work so far. Looking for the reason…";

/** One size, with the edges that get it. */
function GroupRows({ draft, document, group, at, troubles, waiting }: GroupProps) {
  const { edges, size } = group;
  const isActive = draft.active === at && !draft.replacing;
  const isAlone = draft.groups.length === 1;
  const sizeName = SIZE_NAMES[draft.kind];
  const own = troubles.find(({ edge }) => edge === undefined)?.message;
  const part = draft.part ?? "";
  const aimed = useAimed(edges, draft.part);
  const lengths = useLengths();
  const heading = useId();
  const words = (name: string) => describe({ kind: "edge", part, name }, document);
  const saidAt = (place: number) =>
    troubles.find(({ edge }) => edge === place)?.message ?? (waiting === place ? LOOKING : "");
  const isReplacing = (place: number) =>
    draft.replacing?.group === at && draft.replacing.edge === place;

  const row = (place: number, label?: ComponentProps<typeof PickedRow>["label"]) => {
    const name = edges[place]!;
    return (
      <PickedRow
        key={name}
        thing={{ kind: "edge", part, name }}
        describe={words}
        label={label}
        isLit={name === aimed}
        trouble={troubles.find(({ edge }) => edge === place)}
        note={waiting === place ? LOOKING : undefined}
        comesIntoView
        isReplacing={isReplacing(place)}
        onRemove={() => removeEdges(at, [place])}
        onPickAgain={() => pickAgain(at, place)}
        onChoose={chooseEdge}
      />
    );
  };
  return (
    <fieldset
      aria-label={isAlone ? "Edges" : `Size ${at + 1}`}
      className={cn("flex flex-col gap-2.5", at > 0 && "border-t border-border pt-2.5")}
    >
      <NumberField
        label={sizeName}
        value={size}
        problem={sizeProblem(group) ?? own}
        isWrong={troubles.some(({ isSize }) => isSize)}
        onChange={(typed) => chooseSize(at, typed)}
      />
      <div className="flex flex-col gap-1">
        <span id={heading} className="text-muted">
          Edges
        </span>
        {edges.length > 0 && (
          <ul aria-labelledby={heading} className="flex flex-col gap-1">
            {sameWords(edges, words).map(([shared, places]) => {
              if (places.length === 1) return row(places[0]!);
              const names = places.map((place) => edges[place]!);
              return (
                <EdgeGroup
                  key={shared}
                  words={shared}
                  edges={names}
                  said={places
                    .flatMap((place) => [saidAt(place), isReplacing(place) ? `${place}` : ""])
                    .join("")}
                  isWrong={troubles.some(({ edge }) => edge !== undefined && places.includes(edge))}
                  isLit={aimed !== undefined && names.includes(aimed)}
                  onRemove={() => removeEdges(at, places)}
                >
                  {places.map((place, index) => {
                    const length = edgeCalled(edges[place]!, draft.part)?.length;
                    const detail = length === undefined ? undefined : lengths.full(length);
                    return row(place, { text: `Edge ${index + 1}`, detail });
                  })}
                </EdgeGroup>
              );
            })}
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

/** New edges go at the end of the size that is active. */
function lastPicked(draft: Draft) {
  const used = usedGroups(draft);
  const group = used.find(({ place }) => place === draft.active) ?? used.at(-1);
  return group && { group: group.place, edge: group.edges.length - 1 };
}

/** The panel of the fillet or chamfer that is being made or changed. */
export function BlendTool() {
  const draft = useBlend((state) => state.draft);
  const document = useBaseDocument();
  const now = useLook();
  const { look, wanted } = now;
  useServer((state) => state.solids);
  const note = useNote(draft?.id);
  const copied = useOnCopies(draft?.groups.flatMap(({ edges }) => edges) ?? [], draft).length;
  if (!draft || !document) return null;
  const name = document.steps.find(({ id }) => id === draft.id)?.name;
  const picked = isFailing(now) ? lastPicked(draft) : undefined;
  const troubles = look && look.file === wanted?.file ? look.troubles : NONE;
  return (
    <ToolPanel
      key={draft.id ?? ""}
      title={name ?? TOOL}
      onClose={closeBlend}
      needs={whyNotReady(draft)}
      scrolls
      width={WIDTH}
      keepsFocus={!usedGroups(draft).length || draft.replacing !== undefined}
    >
      <KindSwitch draft={draft} />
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
          waiting={picked?.group === at ? picked.edge : undefined}
        />
      ))}
      <button
        type="button"
        className="-mx-1 self-start rounded-control px-1 text-muted hover:text-text"
        onClick={addSize}
      >
        + Another size
      </button>
      {copied > 0 && (
        <p className="text-small text-muted">
          {`Also goes on ${copied} ${copied === 1 ? "edge" : "edges"} of copies, as the original leads.`}
        </p>
      )}
      {note && !troubles.length && <p className="text-small text-muted">{note}</p>}
      <Outcome {...{ look, wanted }} />
    </ToolPanel>
  );
}
