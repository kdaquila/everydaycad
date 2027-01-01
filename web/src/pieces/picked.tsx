import { cn } from "cn";
import { useEffect, useRef } from "react";

import type { EcadFile } from "@/format";
import { hover, type Picked } from "@/model/selection";
import type { Thing } from "@/server/messages";
import { Said } from "@/pieces/Said";

interface RowProps {
  thing: Picked & { kind: "face" | "edge" };
  /** What to call one, by its name. */
  describe: (name: string) => string;
  /** What to show in place of that, where the words are in the row above it. */
  label?: { text: string; detail?: string };
  /** Whether the mouse is on it in the view. Then it is scrolled to. */
  isLit?: boolean;
  /** What is wrong with it, and what to pick from instead if it is lost. */
  trouble?: { message: string; choices: Thing[] };
  /** Something to know about it, while nothing is wrong yet. */
  note?: string;
  /** Scrolls to what is said about it, for a panel with many of these. */
  comesIntoView?: boolean;
  /** Whether the next click is for this one. */
  isReplacing: boolean;
  onRemove: () => void;
  onPickAgain: () => void;
  onChoose: (thing: Thing) => void;
}

/**
 * A face or an edge in a panel. Two can have the same words, so the one under the mouse lights up in
 * the view. A lost one can be picked again, in the view or from a list.
 */
export function PickedRow(props: RowProps) {
  const { thing, describe, trouble, isReplacing, onRemove, onPickAgain, onChoose } = props;
  const { note, comesIntoView, label, isLit } = props;
  const { kind, name } = thing;
  const isLost = Boolean(trouble?.choices.length);
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (isReplacing) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [isReplacing]);
  const said = comesIntoView ? (trouble?.message ?? note) : undefined;
  useEffect(() => {
    if (said) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [said]);
  useEffect(() => {
    if (isLit) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [isLit]);
  return (
    <li ref={row} className="flex flex-col gap-1">
      <div
        className={cn(
          "flex rounded-control bg-chosen py-1 pr-1 pl-2",
          trouble && "bg-error text-on-accent",
          isLit && "outline-2 -outline-offset-2 outline-hovered",
        )}
        onPointerEnter={() => hover(thing)}
        onPointerLeave={() => hover(null)}
        onFocus={() => hover(thing)}
        onBlur={() => hover(null)}
      >
        <span className="min-w-0 flex-1 wrap-anywhere">{label?.text ?? describe(name)}</span>
        {label?.detail && (
          <span className={cn("shrink-0 pr-1", !trouble && "text-muted")}>{label.detail}</span>
        )}
        <button
          type="button"
          aria-label={`Remove ${describe(name)}${label ? `, ${label.text}` : ""}`}
          title={`Remove this ${kind}`}
          className="self-start rounded-control px-1.5 hover:bg-raised"
          onClick={onRemove}
        >
          ✕
        </button>
      </div>
      {trouble && (
        <p className="text-small wrap-anywhere text-error-text">
          <Said text={trouble.message} />
        </p>
      )}
      {note && !trouble && <p className="text-small text-muted">{note}</p>}
      {isLost && (
        <button
          type="button"
          aria-pressed={isReplacing}
          className="min-h-control rounded-control bg-well px-2 py-1 text-left hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
          onClick={onPickAgain}
        >
          {isReplacing
            ? `Click ${kind === "edge" ? "an edge" : "a face"} in the view`
            : "Pick again"}
        </button>
      )}
      {isLost && isReplacing && (
        <fieldset
          className="max-h-40 overflow-y-auto"
          aria-label={`${kind === "edge" ? "Edges" : "Faces"} to pick from`}
        >
          {trouble?.choices.map((choice) => (
            <button
              key={choice.name}
              type="button"
              className="block w-full rounded-control px-1.5 py-1 text-left hover:bg-raised"
              onPointerEnter={() => hover(choice)}
              onPointerLeave={() => hover(null)}
              onFocus={() => hover(choice)}
              onBlur={() => hover(null)}
              onClick={() => onChoose(choice)}
            >
              {describe(choice.name)}
            </button>
          ))}
        </fieldset>
      )}
    </li>
  );
}

interface OutcomeProps {
  wanted?: { file: EcadFile };
  look?: { file: EcadFile; problem?: string; breaks: { name: string; message: string }[] };
}

/** What the engine says about a step that has no place of its own in the panel. */
export const Outcome = ({ look, wanted }: OutcomeProps) => (
  // Always here, because screen readers only notice changes to something that already was.
  <output className="flex flex-col gap-1.5 text-small wrap-anywhere empty:hidden">
    {look?.problem && look.file === wanted?.file && (
      <p className="text-error-text">
        <Said text={look.problem} />
      </p>
    )}
    {look?.breaks.map(({ name, message }) => (
      <p key={name} className="text-warning">
        {name} won't work after this. <Said text={message} />
      </p>
    ))}
  </output>
);
