import { cn } from "cn";
import { useEffect, useRef } from "react";

import { type } from "./mode";

/** Where the words of a note are typed, in the panel and beside the pin. */
export function WordsField({ text, className }: { text: string; className?: string }) {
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
      className={cn(
        "w-full resize-none rounded-control border border-border bg-input px-2 py-1.5 placeholder:text-unavailable",
        className,
      )}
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

/** What to know if something else changed the words too. */
export const Theirs = ({ theirs }: { theirs: string }) => (
  <p
    className="max-h-32 overflow-auto text-small wrap-anywhere whitespace-pre-line text-warning"
    data-scrolls
  >
    Something else changed this note too. It now says “{theirs}”. OK puts your words there instead.
  </p>
);
