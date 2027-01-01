import { cn } from "cn";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { Icon } from "@/pieces/Icon";

import { light } from "./lit";

interface Props {
  /** What all of its edges are called. */
  words: string;
  /** Their names. */
  edges: string[];
  /** What there is to say at one of them, or nothing. It unfolds whenever that becomes something else. */
  said: string;
  /** Whether the mouse is on one of them in the view. */
  isLit: boolean;
  onRemove: () => void;
  /** A row for each edge. */
  children: ReactNode;
}

/** Edges with the same words, as one row that unfolds. All of them light up in the view with it. */
export function EdgeGroup({ words, edges, said, isLit, onRemove, children }: Props) {
  const [isOpen, setIsOpen] = useState(false);
  const [wasSaid, setWasSaid] = useState("");
  if (said !== wasSaid) {
    setWasSaid(said);
    // It stays like that afterwards, as messages come and go while a size is typed.
    if (said) setIsOpen(true);
  }
  const row = useRef<HTMLDivElement>(null);
  const isLitHere = isLit && !isOpen;
  useEffect(() => {
    if (isLitHere) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [isLitHere]);
  const list = useId();
  // A click takes the keyboard away from its button, and the mouse is still there then.
  const hasMouse = useRef(false);
  const [isOn, setIsOn] = useState(false);
  const point = (isThere: boolean) => {
    hasMouse.current = isThere;
    setIsOn(isThere);
  };
  const names = edges.join("\n");
  useEffect(() => {
    if (!isOn) return undefined;
    light(names.split("\n"));
    // Also when the row goes away under the mouse, as with Undo.
    return () => light();
  }, [isOn, names]);
  return (
    <li className="flex flex-col gap-1">
      <div
        ref={row}
        className={cn(
          "flex rounded-control bg-chosen pr-1",
          isLitHere && "outline-2 -outline-offset-2 outline-hovered",
        )}
        onPointerEnter={() => point(true)}
        onPointerLeave={() => point(false)}
        onFocus={() => setIsOn(true)}
        onBlur={() => setIsOn(hasMouse.current)}
      >
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={isOpen ? list : undefined}
          className="flex min-w-0 flex-1 items-start gap-1 rounded-control py-1 pl-1 text-left"
          onClick={() => setIsOpen(!isOpen)}
        >
          <span
            className={cn(
              "flex h-lh shrink-0 items-center text-muted [&_svg]:size-3.5",
              !isOpen && "-rotate-90",
            )}
          >
            <Icon name="down" />
          </span>
          <span className="min-w-0 wrap-anywhere">
            {words}
            <span aria-hidden="true" className="whitespace-nowrap text-muted">
              {` ×${edges.length}`}
            </span>
            <span className="sr-only">, {edges.length} edges</span>
          </span>
        </button>
        <button
          type="button"
          aria-label={`Remove all ${edges.length}: ${words}`}
          title="Remove these edges"
          className="my-1 self-start rounded-control px-1.5 hover:bg-raised"
          onClick={onRemove}
        >
          ✕
        </button>
      </div>
      {isOpen && (
        <ul id={list} aria-label={words} className="flex flex-col gap-1 pl-4">
          {children}
        </ul>
      )}
    </li>
  );
}
