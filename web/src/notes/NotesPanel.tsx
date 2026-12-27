import { cn } from "cn";
import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { EcadDocument } from "@/format";
import { describe } from "@/model/names";
import { useProblems } from "@/model/open";
import { EmptyState } from "@/pieces/EmptyState";
import { Icon } from "@/pieces/Icon";
import { MenuAction } from "@/pieces/MenuAction";
import { Tip } from "@/pieces/Tip";
import { changeNote, useCurrentDocument } from "@/state/file";
import { SidePanel } from "@/window/SidePanel";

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

function Row({ note, number, problem }: Numbered & { problem?: string }) {
  const document = useCurrentDocument();
  const isSelected = useNotes((state) => state.selected === note.id);
  const { id, text, done, by, spot } = note;
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (isSelected) row.current?.scrollIntoView({ block: "nearest" });
  }, [isSelected]);
  const where = describe({ kind: spot.kind, part: spot.part, name: spot.on }, document);
  return (
    <li
      ref={row}
      className={cn(
        "rounded-control hover:bg-raised",
        isSelected && "bg-selected-row hover:bg-selected-row",
      )}
    >
      <div className="flex">
        <button
          type="button"
          aria-current={isSelected}
          className="flex min-w-0 flex-1 gap-2.5 rounded-control px-2 py-1.5 text-left"
          onClick={() => selectNote(id)}
          onDoubleClick={() => editNote(id)}
        >
          <span className="w-5 shrink-0 text-center text-muted tabular-nums">{number ?? "✓"}</span>
          <span className="min-w-0 flex-1 wrap-anywhere">
            <span className={cn("block whitespace-pre-line", done && "text-muted line-through")}>
              {text}
            </span>
            <span className="block text-small text-muted">
              {where}
              {by && `, from ${by}`}
            </span>
          </span>
        </button>
        <Tip name={done ? "Open again" : "Done"} side="bottom">
          <Button
            size="icon"
            aria-label={`${done ? "Open again" : "Done"}: ${text}`}
            onClick={() => changeNote(id, { done: !done })}
          >
            <Icon name={done ? "undo" : "check"} />
          </Button>
        </Tip>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="icon" aria-label={`Options for ${text}`} />}>
            <Icon name="more" />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <MenuAction icon="rename" name="Change or move" onClick={() => editNote(id)} />
            <MenuAction icon="delete" name="Delete" onClick={() => removeNote(id)} />
          </DropdownMenuContent>
        </DropdownMenu>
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

/** Such as "Notes (3, 1 lost)", to see from the folded panel that there is something to do. */
function titleOf(open: number, lost: number) {
  if (!open) return "Notes";
  return `Notes (${open}${lost ? `, ${lost} lost` : ""})`;
}

/** Every note in the open document, with the ones that are done at the end. */
export function NotesPanel() {
  const document = useCurrentDocument();
  const notes = useNumbered();
  const lost = useLost(document);
  const open = notes.filter(({ number }) => number).length;
  return (
    <SidePanel name="notes" title={titleOf(open, lost.size)} size={220} minSize={100}>
      {notes.length ? (
        <ul className="px-1.5 pb-3">
          {notes.map(({ note, number }) => (
            <Row key={note.id} note={note} number={number} problem={lost.get(note.id)} />
          ))}
        </ul>
      ) : (
        <EmptyState title="No notes yet">
          Click a spot on a part and press T to say something about it.
        </EmptyState>
      )}
    </SidePanel>
  );
}
