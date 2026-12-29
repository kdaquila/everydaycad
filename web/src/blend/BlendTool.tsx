import { cn } from "cn";

import type { EcadDocument } from "@/format";
import { describeEdge } from "@/model/names";
import { NumberField } from "@/pieces/fields";
import { Outcome, PickedRow } from "@/pieces/picked";
import { Tip } from "@/pieces/Tip";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useServer } from "@/server/store";
import { useCurrentDocument } from "@/state/file";
import { say } from "@/state/window";

import { useOnCopies } from "./copies";
import { NAMES, SIZE_NAMES, sizeProblem, TOOL, usedGroups, whyNotKind } from "./choices";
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
                <PickedRow
                  key={name}
                  thing={{ kind: "edge", part: draft.part ?? "", name }}
                  describe={(each) => describeEdge(each, document)}
                  trouble={troubles.find(({ edge }) => edge === place)}
                  isReplacing={draft.replacing?.group === at && draft.replacing.edge === place}
                  onRemove={() => removeEdge(at, place)}
                  onPickAgain={() => pickAgain(at, place)}
                  onChoose={chooseEdge}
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

/** The panel of the fillet or chamfer that is being made or changed. */
export function BlendTool() {
  const draft = useBlend((state) => state.draft);
  const document = useCurrentDocument();
  const { look, wanted } = useLook();
  useServer((state) => state.solids);
  const copied = useOnCopies(draft?.groups.flatMap(({ edges }) => edges) ?? [], draft).length;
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
      <Outcome {...{ look, wanted }} />
    </ToolPanel>
  );
}
