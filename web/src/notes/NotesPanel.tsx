import { cn } from "cn";
import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import type { EcadDocument } from "@/format";
import { describe } from "@/model/names";
import { useProblems } from "@/model/open";
import { EmptyState } from "@/pieces/EmptyState";
import { Icon, type IconName } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { usedUp } from "@/state/combining";
import { changeNote, useCurrentDocument } from "@/state/file";
import { isShown, useWindow } from "@/state/window";

import { editNote, removeNote, selectNote } from "./mode";
import { type Numbered, useNumbered } from "./open";
import { useNotes } from "./state";

/** What is wrong with each note, by its id. Only its spot can be. */
function useLost(document: EcadDocument | undefined) {
  const start = `documents/${document?.id}/notes/`;
  const lost = new Map<string, string>();
  for (const { where, message } of useProblems()) {
    const id = where.startsWith(start) && where.slice(start.length).split("/")[0];
    if (id) lost.set(id, message);
  }
  return lost;
}

function RowButton(props: { name: string; icon: IconName; text: string; onClick: () => void }) {
  const { name, icon, text, onClick } = props;
  return (
    <Tip name={name} side="bottom">
      <Button size="icon" aria-label={`${name}: ${text}`} onClick={onClick}>
        <Icon name={icon} />
      </Button>
    </Tip>
  );
}

function Row({ note, number, problem }: Numbered & { problem?: string }) {
  const document = useCurrentDocument();
  const isSelected = useNotes((state) => state.selected === note.id);
  const { id, text, done, by, spot } = note;
  const row = useRef<HTMLLIElement>(null);
  const isSeen = useWindow((state) => isShown("notes", state));
  useEffect(() => {
    if (isSelected && isSeen) row.current?.scrollIntoView({ block: "nearest" });
  }, [isSelected, isSeen]);
  const where = describe({ kind: spot.kind, part: spot.part, name: spot.on }, document);
  const isOff = document && usedUp(document).has(spot.part);
  return (
    <li
      ref={row}
      className={cn(
        "rounded-control hover:bg-raised",
        isSelected && "bg-selected-row hover:bg-selected-row",
      )}
    >
      {/* The buttons go under the words where the panel is narrow. */}
      <div className="flex flex-wrap">
        <button
          type="button"
          aria-current={isSelected}
          className="flex flex-1 basis-40 gap-2.5 rounded-control px-2 py-1.5 text-left"
          onClick={() => selectNote(id)}
          onDoubleClick={() => editNote(id)}
        >
          <span className="w-5 shrink-0 text-center text-muted tabular-nums">{number ?? "✓"}</span>
          <span className="min-w-0 flex-1 wrap-anywhere">
            <span className={cn("block whitespace-pre-line", done && "text-muted line-through")}>
              {text}
            </span>
            <span className="block text-small text-muted">
              {isOff && "Off · "}
              {where}
              {by && `, from ${by}`}
            </span>
          </span>
        </button>
        <div className="ml-auto flex">
          <RowButton name="Change or move" icon="rename" text={text} onClick={() => editNote(id)} />
          <RowButton
            name={done ? "Open again" : "Done"}
            icon={done ? "undo" : "check"}
            text={text}
            onClick={() => changeNote(id, { done: !done })}
          />
          <RowButton name="Delete" icon="delete" text={text} onClick={() => removeNote(id)} />
        </div>
      </div>
      {problem && (
        <div className="pr-2 pb-1 pl-9.5 text-small">
          <p className="text-error-text">{problem}</p>
          <Button
            variant="link"
            className="-ml-2.5"
            aria-label={`Pin again: ${text}`}
            onClick={() => editNote(id)}
          >
            Pin again
          </Button>
        </div>
      )}
    </li>
  );
}

/** Such as "Notes (3, 1 lost)", to see without opening it that there is something to do. */
export function useNotesTitle() {
  const open = useNumbered().filter(({ number }) => number).length;
  const lost = useLost(useCurrentDocument()).size;
  if (!open) return "Notes";
  return `Notes (${open}${lost ? `, ${lost} lost` : ""})`;
}

/** Every note in the open document, with the ones that are done at the end. */
export function NotesPanel() {
  const notes = useNumbered();
  const document = useCurrentDocument();
  const lost = useLost(document);
  if (!document) return null;
  if (!notes.length)
    return (
      <EmptyState title="No notes yet">
        Click a spot on a part and press T to say something about it.
      </EmptyState>
    );
  return (
    <ul className="px-1.5 pb-3">
      {notes.map(({ note, number }) => (
        <Row key={note.id} note={note} number={number} problem={lost.get(note.id)} />
      ))}
    </ul>
  );
}
