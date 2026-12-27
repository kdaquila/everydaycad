import { useEffect, useRef, useState } from "react";

import { Input } from "@/components/ui/input";

/** The name of something in a list, ready to type another one. */
export function RenameField({
  name,
  onKeep,
  onClose,
}: {
  name: string;
  /** Only called if something else was typed. */
  onKeep: (typed: string) => void;
  onClose: () => void;
}) {
  // Another program can rename it meanwhile. Only typing something else overrules that.
  const [start] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  return (
    <Input
      ref={input}
      aria-label={`New name for ${name}`}
      defaultValue={start}
      onBlur={(event) => {
        if (event.target.value !== start) onKeep(event.target.value);
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== "Escape") return;
        // Esc keeps the new name too, and leaves the list open.
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.blur();
      }}
    />
  );
}
