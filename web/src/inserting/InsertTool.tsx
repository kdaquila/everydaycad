import { openFile, useCurrentDocument } from "@/state/file";
import { useId } from "react";

import type { Part } from "@/format";
import { TextField } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useServer } from "@/server/store";
import { Said } from "@/pieces/Said";

import { manyProblem, type Source, sourcesFor } from "./choices";
import { problemNow, useLook } from "./look";
import { useOk, choose, closeInsert, isLosing, whyNotReady } from "./mode";
import { type Draft, useInsert } from "./state";

function Choice({ part, isOn, whyNot }: { part: Part; isOn: boolean; whyNot?: string }) {
  const reason = useId();
  const choice = (
    <label className="flex items-center gap-2 rounded-control px-2 py-1 hover:bg-raised has-checked:bg-selected-row has-disabled:text-muted has-disabled:opacity-60 has-disabled:hover:bg-transparent has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-focus">
      <input
        type="radio"
        name="original"
        className="sr-only"
        checked={isOn}
        disabled={whyNot !== undefined}
        aria-describedby={whyNot && reason}
        onChange={() => choose({ original: part.id })}
      />
      <Icon name="part" />
      <span className="min-w-0 wrap-anywhere">{part.name}</span>
    </label>
  );
  if (!whyNot) return choice;
  return (
    <>
      {choice}
      <p id={reason} className="mb-1 pr-2 pl-8 text-small wrap-anywhere text-muted">
        {whyNot}
      </p>
    </>
  );
}

/** The parts of one document. */
function PartsOf({ source, draft }: { source: Source; draft: Draft }) {
  const { document, isHere, parts } = source;
  const title = isHere ? "This document" : document.name;
  return (
    <fieldset aria-label={`Parts of ${isHere ? "this document" : title}`} className="-mx-2">
      <h3 className="mb-0.5 px-2 text-small text-muted">{title}</h3>
      {parts.map(({ part, whyNot }) => (
        <Choice key={part.id} part={part} isOn={part.id === draft.original} whyNot={whyNot} />
      ))}
    </fieldset>
  );
}

function Panel({ draft, sources }: { draft: Draft; sources: Source[] }) {
  const look = useLook();
  const problem = problemNow(look);
  return (
    <>
      <div className="-mx-2 flex max-h-[40vh] flex-col gap-2 overflow-y-auto px-2">
        {sources.map((source) => (
          <PartsOf key={source.document.id} source={source} draft={draft} />
        ))}
      </div>
      {draft.id === undefined && (
        <TextField
          label="How many"
          inputMode="numeric"
          value={draft.many}
          problem={manyProblem(draft)}
          onChange={(many) => choose({ many })}
        />
      )}
      {isLosing(draft) && (
        <p className="text-small text-muted">
          What you built on this copy goes by the faces of the old one. What has no face any more
          gets a mark in the list.
        </p>
      )}
      <output className="text-small text-error-text empty:hidden">
        {problem && <Said text={problem} />}
      </output>
      <p className="text-small text-muted">
        {draft.id === undefined ? "Copies follow the original" : "It follows the original"} when
        that changes.
      </p>
    </>
  );
}

/** The panel that puts copies of a part into this document. */
export function InsertTool() {
  const ok = useOk();
  const { draft } = useInsert();
  const file = useServer((state) => state.file);
  const document = useCurrentDocument();
  useLook(); // What the engine says can keep it from being saved.
  if (!draft || !file || !document) return null;
  return (
    <ToolPanel
      title={draft.id === undefined ? "Insert part" : "Copy of"}
      onClose={closeInsert}
      ok={ok}
      needs={whyNotReady(draft)}
    >
      <Panel draft={draft} sources={sourcesFor(openFile() ?? file, document, draft.id)} />
    </ToolPanel>
  );
}
