import { cn } from "cn";

import type { EcadDocument } from "@/format";
import { CheckField, NumberField, SelectField } from "@/pieces/fields";
import { ToolButton } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useServer } from "@/server/store";
import { useCurrentDocument } from "@/state/file";
import { say } from "@/state/window";

import { endsIn, isMixed, meaningOf } from "./choice";
import { isLooked } from "./look";
import {
  askFor,
  cancelLink,
  change,
  chooseEnd,
  finishLink,
  ratioProblem,
  whyNotDone,
} from "./mode";
import { startPlay, stopPlay } from "./play";
import { type Draft, type End, useLinking } from "./state";

const NONE = "";
const keyOf = (end: End | undefined) => (end ? `${end.move} ${end.joint}` : NONE);

/** One of the two joints. The next click in the list or the view is for the one that is lit up. */
function Slot({ draft, slot, document }: { draft: Draft; slot: 0 | 1; document: EcadDocument }) {
  const end = draft.ends[slot];
  const isNext = draft.slot === slot;
  const joint = document.joints.find(({ id }) => id === end?.joint);
  const all = endsIn(document);
  const options = all.map((each) => {
    const name = document.joints.find(({ id }) => id === each.joint)?.name ?? each.joint;
    const isTwice = all.filter((it) => it.joint === each.joint).length > 1;
    return [keyOf(each), isTwice ? `${name}, ${each.move}` : name] as const;
  });
  const isGone = end !== undefined && !options.some(([key]) => key === keyOf(end));
  const label = slot === 0 ? "First" : "Second";
  const parts = joint?.parts.map((id) => document.parts.find((it) => it.id === id)?.name ?? id);
  return (
    <div
      className={cn("rounded-control px-1.5 py-1", isNext && "bg-selected-row")}
      onFocus={() => !isNext && change({ slot })}
    >
      <SelectField
        label={label}
        value={keyOf(end)}
        options={[
          ...(end ? [] : [[NONE, "Pick a joint"] as const]),
          ...(isGone ? [[keyOf(end), joint?.name ?? "Gone"] as const] : []),
          ...options,
        ]}
        onChange={(key) => {
          const found = all.find((each) => keyOf(each) === key);
          if (found) chooseEnd(slot, found);
        }}
      />
      {isGone ? (
        <p className="mt-1 ml-21.5 text-small text-error-text">
          {joint ? `It doesn't ${end.move}. Pick something else.` : "Gone. Pick something else."}
        </p>
      ) : (
        end && (
          <p className="mt-1 ml-21.5 text-small wrap-anywhere text-muted">
            {end.move === "turn" ? "Turns" : "Slides"} · {parts?.join(" and ")}
          </p>
        )
      )}
    </div>
  );
}

function Panel({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const look = useLinking((state) => state.look);
  const isPlaying = useLinking((state) => state.play !== undefined);
  const isFinishing = useLinking((state) => state.isFinishing);
  const nameOf = (id: string) => document.joints.find((it) => it.id === id)?.name ?? id;
  const asked = askFor(draft);
  const problem = !asked && isLooked(look) ? look?.problem : undefined;
  const meaning = asked ? undefined : meaningOf(draft, nameOf);
  const canPlay = !asked && isLooked(look) && look?.canPlay && !problem;
  return (
    <>
      <fieldset aria-label="What the next click is for" className="-mx-1.5">
        <Slot draft={draft} slot={0} document={document} />
        <Slot draft={draft} slot={1} document={document} />
      </fieldset>
      <div>
        <NumberField
          label="Ratio"
          unit={isMixed(draft) ? "mm/turn" : ""}
          value={draft.ratio}
          problem={ratioProblem(draft)}
          onChange={(ratio) => change({ ratio })}
        />
        {meaning && <p className="mt-1.5 text-small wrap-anywhere text-muted">{meaning}</p>}
      </div>
      <div className="flex items-center justify-between">
        <CheckField
          label="Opposite way"
          isOn={draft.reverse}
          onChange={() => change({ reverse: !draft.reverse })}
        />
        <ToolButton
          compact
          icon={isPlaying ? "stop" : "play"}
          name={isPlaying ? "Stop" : "Play"}
          help={
            isPlaying
              ? "Everything goes back to where it was."
              : "Shows how both move. Stopping puts everything back."
          }
          whyNot={canPlay || isPlaying ? undefined : "Pick two joints that can move first."}
          isOn={isPlaying}
          onClick={() => {
            if (isPlaying) stopPlay();
            else if (canPlay) void startPlay();
          }}
        />
      </div>
      {/* Always here, because screen readers only notice changes to something that already was. */}
      <output className="flex flex-col gap-1.5 text-small wrap-anywhere text-muted empty:hidden">
        {asked && <p>{asked}</p>}
        {isFinishing && <p>Trying the link…</p>}
        {problem && <p className="text-error-text">{problem}</p>}
      </output>
    </>
  );
}

/** The panel of the Motion Link that is being made or changed. */
export function LinkTool() {
  const draft = useLinking((state) => state.draft);
  const document = useCurrentDocument();
  useLinking((state) => state.look);
  useServer((state) => state.connection);
  useServer((state) => state.engine);
  if (!draft || !document) return null;
  const name = document.links?.find(({ id }) => id === draft.id)?.name;
  return (
    <ToolPanel
      key={draft.id ?? "new"}
      title={name ?? "New motion link"}
      whyNotOk={whyNotDone(draft)}
      onOk={finishLink}
      onCancel={() => {
        say("");
        cancelLink();
      }}
      // Clicking the joints comes first, and Enter works from the view too.
      keepsFocus
      scrolls
    >
      <Panel draft={draft} document={document} />
    </ToolPanel>
  );
}
