import { describe } from "@/model/names";
import { useShownParts } from "@/model/open";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useCurrentDocument } from "@/state/file";

import { cancelNote, finishNote, isSpotGone, whyNotFinish } from "./mode";
import { PICK_SPOT } from "./spots";
import { type Draft, useNotes } from "./state";
import { Theirs, WordsField } from "./WordsField";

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

/** The panel of the note that is being written or changed, unless that is done beside its pin. */
export function NoteTool() {
  const draft = useNotes((state) => state.draft);
  useShownParts(); // They say whether its spot is still there.
  if (!draft || draft.isAtPin) return null;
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
      <WordsField key={JSON.stringify(spot)} text={text} />
      {theirs !== undefined && <Theirs theirs={theirs} />}
      <Where draft={draft} />
    </ToolPanel>
  );
}
