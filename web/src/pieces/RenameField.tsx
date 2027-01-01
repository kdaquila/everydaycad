import { cn } from "cn";
import { type FocusEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";

import { Input } from "@/components/ui/input";

const FIELD =
  "w-full rounded-control border border-border bg-input px-2 text-text placeholder:text-unavailable";

function onKeyDown(event: KeyboardEvent<HTMLElement>) {
  if ((event.key !== "Enter" || event.shiftKey) && event.key !== "Escape") return;
  // Esc keeps what was typed too, and leaves the list open.
  event.stopPropagation();
  event.preventDefault();
  if (event.target instanceof HTMLElement) event.target.blur();
}

/** The name of something in a list, ready to type another one, with its description under it. */
export function RenameField({
  name,
  description,
  isDescribing = false,
  onKeep,
  onClose,
}: {
  name: string;
  /** Empty if it has none yet. Leave it out for something that can't have one. */
  description?: string;
  /** Starts in the description. */
  isDescribing?: boolean;
  /** Only called if something else was typed. What stays as it was is an empty name, or no description. */
  onKeep: (name: string, description?: string) => void;
  onClose: () => void;
}) {
  // Another program can change them meanwhile. Only typing something else overrules that.
  // The browser has one kind of line break, and the file can have another. That isn't typing.
  const [start] = useState({ name, description: description?.replace(/\r\n?/g, "\n") });
  const [startsBelow] = useState(isDescribing);
  const both = useRef<HTMLDivElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const descriptionField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    both.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    const below = startsBelow ? descriptionField.current : null;
    below?.focus();
    below?.setSelectionRange(below.value.length, below.value.length);
    if (below) return;
    nameField.current?.focus();
    nameField.current?.select();
  }, [startsBelow]);

  function keep() {
    const typed = nameField.current?.value ?? "";
    const described = descriptionField.current?.value;
    const [isRenamed, isDescribed] = [typed !== start.name, described !== start.description];
    if (isRenamed || isDescribed)
      onKeep(isRenamed ? typed : "", isDescribed ? described : undefined);
    onClose();
  }

  /** Going from one field to the other isn't leaving. */
  const onBlur = ({ relatedTarget }: FocusEvent) => both.current?.contains(relatedTarget) || keep();

  return (
    <div ref={both} className="flex flex-col gap-1">
      <Input
        ref={nameField}
        aria-label={`New name for ${name}`}
        defaultValue={start.name}
        {...{ onBlur, onKeyDown }}
      />
      {start.description !== undefined && (
        <textarea
          ref={descriptionField}
          aria-label={`Description of ${name}`}
          placeholder="Add a description"
          rows={1}
          className={cn(FIELD, "field-sizing-content max-h-40 min-h-control resize-none py-1.5")}
          defaultValue={start.description}
          {...{ onBlur, onKeyDown }}
        />
      )}
    </div>
  );
}
