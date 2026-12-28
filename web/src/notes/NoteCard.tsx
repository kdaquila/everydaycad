import { cn } from "cn";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import type { Note } from "@/format";
import { Icon, type IconName } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { changeNote } from "@/state/file";

import { cancelNote, finishNote, moveNote, typeAtPin, whyNotFinish } from "./mode";
import { placeCard } from "./placeCard";
import type { Draft } from "./state";
import { Theirs, WordsField } from "./WordsField";

export interface Spot {
  pixel: { left: number; top: number };
  /** How big the view is. */
  view: { width: number; height: number };
  /** Whether it goes on the left of the pin if it can. */
  isLeft?: boolean;
}

/** Something beside a pin, on the side where there is room. */
export function Beside({
  pixel,
  view,
  isLeft,
  className,
  children,
}: Spot & { className?: string; children: ReactNode }) {
  const element = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // It grows while someone types.
  useLayoutEffect(() => {
    const card = element.current;
    if (!card) return undefined;
    const measure = () => setSize({ width: card.offsetWidth, height: card.offsetHeight });
    measure();
    const watching = new ResizeObserver(measure);
    watching.observe(card);
    return () => watching.disconnect();
  }, []);
  return (
    <div
      ref={element}
      className={cn("absolute rounded-control bg-float shadow-float", className)}
      style={{ ...placeCard(pixel, size, view, isLeft), maxWidth: view.width - 16 }}
    >
      {children}
    </div>
  );
}

const words = "px-2 py-1.5 text-left text-small whitespace-pre-line wrap-anywhere";

/** Not on the card, as that has the width of the view as its limit. */
const narrow = "max-w-60";

/** Only what the note says. A click on it goes on typing there. */
export function Words({ text, id, ...spot }: Spot & { text: string; id?: string }) {
  const shown = <span className="line-clamp-6">{text}</span>;
  return (
    <Beside {...spot} className="w-max">
      {id ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label="Change the words"
          className={cn(words, narrow, "pointer-events-auto block cursor-text")}
          onClick={() => typeAtPin(id)}
        >
          {shown}
        </button>
      ) : (
        <div className={cn(words, narrow)}>{shown}</div>
      )}
    </Beside>
  );
}

interface ActionProps {
  name: string;
  icon: IconName;
  help?: string;
  shortcut?: string;
  whyNot?: string;
  /** Without this, it is the OK of the form. */
  onClick?: () => void;
}

const Action = ({ name, icon, onClick, ...tip }: ActionProps) => (
  <Tip name={name} {...tip}>
    <Button
      size="icon"
      type={onClick ? "button" : "submit"}
      aria-label={name}
      // Other buttons take the place of the one that was clicked, and a double click hits both.
      onClick={onClick && (({ detail }) => detail < 2 && onClick())}
    >
      <Icon name={icon} />
    </Button>
  </Tip>
);

/** An open note beside its pin: all of what it says, who wrote it, and what can be done with it. */
export function OpenNote({
  note,
  label,
  onRemove,
  ...spot
}: Spot & { note: Note; label: string; onRemove: () => void }) {
  const { id, text, by, done } = note;
  return (
    <Beside {...spot} className="pointer-events-auto w-60">
      <fieldset aria-label={`Note ${label}`}>
        <div className="max-h-40 overflow-auto" data-scrolls>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Change the words"
            className={cn(words, "block w-full cursor-text", done && "text-muted line-through")}
            onClick={() => typeAtPin(id)}
          >
            {text}
          </button>
        </div>
        <div className="flex items-center border-t border-border">
          <span className="min-w-0 flex-1 truncate px-2 text-small text-muted">
            {by && `From ${by}`}
          </span>
          <Action name="Change" icon="rename" onClick={() => typeAtPin(id)} />
          <Action
            name="Move"
            icon="move"
            help="Click another spot for it."
            onClick={() => moveNote(id)}
          />
          <Action
            name={done ? "Open again" : "Done"}
            icon={done ? "undo" : "check"}
            onClick={() => changeNote(id, { done: !done })}
          />
          <Action name="Delete" icon="delete" onClick={onRemove} />
        </div>
      </fieldset>
    </Beside>
  );
}

/** The words of a note, being typed beside its pin. */
export function TypedNote({ draft, by, ...spot }: Spot & { draft: Draft; by?: string }) {
  const { id, text, theirs } = draft;
  const problem = whyNotFinish(draft);
  return (
    <Beside {...spot} className="pointer-events-auto w-60">
      <form
        aria-label="Change note"
        onSubmit={(event) => {
          event.preventDefault();
          finishNote();
        }}
      >
        <WordsField text={text} className="field-sizing-content max-h-40 text-small" />
        {(problem ?? theirs) !== undefined && (
          <div className="flex flex-col gap-1.5 px-2 py-1.5">
            {problem && <p className="text-small text-error-text">{problem}</p>}
            {theirs !== undefined && <Theirs theirs={theirs} />}
          </div>
        )}
        <div className="flex items-center">
          <span className="min-w-0 flex-1 truncate px-2 text-small text-muted">
            {by && `From ${by}`}
          </span>
          <Action
            name="Move"
            icon="move"
            help="Click another spot for it. What you typed stays."
            onClick={() => id && moveNote(id)}
          />
          <Action name="OK" icon="check" shortcut="Enter" whyNot={problem} />
          <Action name="Cancel" icon="close" onClick={cancelNote} />
        </div>
      </form>
    </Beside>
  );
}
