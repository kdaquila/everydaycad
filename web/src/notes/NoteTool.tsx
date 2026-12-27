import { useEffect, useRef } from "react";

import { describe } from "@/model/names";
import { useShownParts } from "@/model/open";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useCurrentDocument } from "@/state/file";

import { cancelNote, finishNote, isSpotGone, type, whyNotFinish } from "./mode";
import { PICK_SPOT } from "./spots";
import { type Draft, useNotes } from "./state";

/** What the note will be pinned to. */
function Where({ draft }: { draft: Draft }) {
  const document = useCurrentDocument();
  const { spot } = draft;
  if (!spot) return <p className="text-small text-muted">{PICK_SPOT}</p>;
  const { kind, part, on, offset } = spot;
  return (
    <div className="text-small text-muted">
      <p className="wrap-anywhere">
        On <span className="text-text">{describe({ kind, part, name: on }, document)}</span>
        <span className="block">{on}</span>
      </p>
      <p className="mt-1.5">
        {isSpotGone(draft)
          ? "That spot is gone. Click where the note belongs now."
          : kind !== "corner" && !offset
            ? `There's nothing here to measure from, so the note is about the whole ${kind}.`
            : "Click somewhere else to move it."}
      </p>
    </div>
  );
}

function Words({ text }: { text: string }) {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    field.current?.focus();
    const end = field.current?.value.length ?? 0;
    field.current?.setSelectionRange(end, end);
  }, []);
  return (
    <textarea
      ref={field}
      aria-label="Note"
      placeholder="Such as: rounder here"
      rows={3}
      value={text}
      className="w-full resize-none rounded-control border border-border bg-input px-2 py-1.5 placeholder:text-unavailable"
      onChange={(event) => type(event.target.value)}
      onKeyDown={(event) => {
        // Shift+Enter starts a new line.
        if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.currentTarget.form?.requestSubmit();
      }}
    />
  );
}

/** The panel of the note that is being written or changed. */
export function NoteTool() {
  const draft = useNotes((state) => state.draft);
  useShownParts(); // They say whether its spot is still there.
  if (!draft) return null;
  const { id, text, spot, theirs } = draft;
  return (
    <ToolPanel
      key={id ?? "new"}
      title={id ? "Change note" : "New note"}
      whyNotOk={whyNotFinish(draft)}
      onOk={finishNote}
      onCancel={cancelNote}
    >
      {/* Clicking in the view takes the keyboard away. A new spot brings it back, to type. */}
      <Words key={JSON.stringify(spot)} text={text} />
      {theirs !== undefined && (
        <p className="text-small wrap-anywhere whitespace-pre-line text-warning">
          Something else changed this note too. It now says “{theirs}”. OK puts your words there
          instead.
        </p>
      )}
      <Where draft={draft} />
    </ToolPanel>
  );
}
